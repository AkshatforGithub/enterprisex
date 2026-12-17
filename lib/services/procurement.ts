import type { PoolClient } from "pg";
import { z } from "zod";
import { query, tx } from "../db";
import { branchFilter, requireBranch, requirePerm } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { fromCents, toCents } from "../money";
import { queueEmail } from "../outbox";
import { paged, parse, type Page } from "../validate";
import type { User } from "../user";

export const NewPO = z.object({
  vendor_id: z.number().int().positive(),
  warehouse_id: z.string().min(1),
  notes: z.string().max(500).optional(),
  submit: z.boolean().optional(),
  lines: z
    .array(z.object({ item_id: z.number().int().positive(), qty: z.number().int().positive().max(100000), unit_cost: z.number().nonnegative().max(10_000_000).optional() }))
    .min(1)
    .max(50),
});

export async function list(user: User, p: Page, f: { status?: string } = {}) {
  requirePerm(user, "po.view");
  const params: unknown[] = [];
  const where = [branchFilter(user, "po.branch_id", params)];
  if (f.status) { params.push(f.status.split(",")); where.push(`po.status = ANY($${params.length})`); }
  if (user.role === "warehouse") { params.push(user.warehouse_id); where.push(`po.warehouse_id = $${params.length}`); }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM purchase_orders po WHERE ${w}`, params);
  const items = await query(
    `SELECT po.id, po.status, po.branch_id, po.warehouse_id, po.subtotal::float8 AS subtotal, po.created_by, po.approved_by, po.created_at,
            v.name AS vendor, u.name AS created_by_name,
            (SELECT COALESCE(SUM(qty), 0)::int FROM po_lines WHERE po_id = po.id) AS qty,
            (SELECT COALESCE(SUM(received_qty), 0)::int FROM po_lines WHERE po_id = po.id) AS received_qty
       FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id JOIN users u ON u.id = po.created_by
      WHERE ${w} ORDER BY po.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}

export async function get(user: User, id: number) {
  requirePerm(user, "po.view");
  const [po] = await query(
    `SELECT po.*, po.subtotal::float8 AS subtotal, v.name AS vendor, v.email AS vendor_email FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id WHERE po.id = $1`,
    [id],
  );
  if (!po) throw notFound("Purchase order not found");
  requireBranch(user, po.branch_id as string);
  const [lines, receipts, bills, approvals] = await Promise.all([
    query(`SELECT l.id, l.item_id, i.sku, i.name, l.qty, l.unit_cost::float8 AS unit_cost, l.received_qty, l.billed_qty FROM po_lines l JOIN items i ON i.id = l.item_id WHERE l.po_id = $1 ORDER BY l.id`, [id]),
    query(`SELECT g.id, g.status, g.received_by, g.received_on, (SELECT SUM(qty)::int FROM gr_lines WHERE gr_id = g.id) AS qty FROM goods_receipts g WHERE g.po_id = $1 ORDER BY g.id`, [id]),
    query(`SELECT id, vendor_invoice_no, status, subtotal::float8 AS subtotal, tax::float8 AS tax, total::float8 AS total, paid_amount::float8 AS paid_amount, hold_reason FROM vendor_bills WHERE po_id = $1 ORDER BY id`, [id]),
    query(`SELECT a.user_id, u.name, a.decision, a.amount::float8 AS amount, a.limit_used::float8 AS limit_used, a.note, a.created_at FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.entity_type = 'purchase_order' AND a.entity_id = $1 ORDER BY a.id`, [id]),
  ]);
  return { ...po, lines, receipts, bills, approvals };
}

/** Creates a PO in the caller's transaction (used by the API and by approved agent proposals). */
export async function createIn(c: PoolClient, user: User, raw: unknown) {
  requirePerm(user, "po.create");
  const input = parse(NewPO, raw);
  const { rows: [wh] } = await c.query("SELECT id, branch_id FROM warehouses WHERE id = $1", [input.warehouse_id]);
  if (!wh) throw badRequest("Unknown warehouse");
  requireBranch(user, wh.branch_id);
  const { rows: [vendor] } = await c.query("SELECT id FROM vendors WHERE id = $1", [input.vendor_id]);
  if (!vendor) throw badRequest("Unknown vendor");
  const ids = input.lines.map((l) => l.item_id);
  if (new Set(ids).size !== ids.length) throw badRequest("Each item can appear only once per PO");
  const { rows: items } = await c.query("SELECT id, standard_cost FROM items WHERE id = ANY($1)", [ids]);
  if (items.length !== ids.length) throw badRequest("Unknown item in lines");
  const cost = new Map(items.map((i) => [i.id as number, toCents(i.standard_cost)]));
  const lines = input.lines.map((l) => ({ ...l, cents: l.unit_cost !== undefined ? toCents(l.unit_cost) : cost.get(l.item_id)! }));
  const subtotal = lines.reduce((s, l) => s + l.qty * l.cents, 0);

  const status = input.submit ? "pending_approval" : "draft";
  const { rows: [po] } = await c.query(
    "INSERT INTO purchase_orders (branch_id, warehouse_id, vendor_id, status, subtotal, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status",
    [wh.branch_id, wh.id, input.vendor_id, status, fromCents(subtotal), input.notes ?? null, user.id],
  );
  for (const l of lines) {
    await c.query("INSERT INTO po_lines (po_id, item_id, qty, unit_cost) VALUES ($1, $2, $3, $4)", [po.id, l.item_id, l.qty, fromCents(l.cents)]);
  }
  await audit(c, user.id, "po.create", "purchase_order", po.id, null, { status, subtotal: fromCents(subtotal), lines: input.lines });
  return { id: po.id as number, status, subtotal: subtotal / 100 };
}

export const create = (user: User, raw: unknown) => tx((c) => createIn(c, user, raw));

async function lockPO(c: PoolClient, id: number) {
  const { rows: [po] } = await c.query("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [id]);
  if (!po) throw notFound("Purchase order not found");
  return po;
}

export async function submit(user: User, id: number) {
  requirePerm(user, "po.create");
  return tx(async (c) => {
    const po = await lockPO(c, id);
    requireBranch(user, po.branch_id);
    if (po.created_by !== user.id) throw forbidden("Only the PO's creator can submit it");
    if (po.status !== "draft") throw conflict("BAD_STATUS", `PO is ${po.status}, only drafts can be submitted`);
    await c.query("UPDATE purchase_orders SET status = 'pending_approval', updated_at = now() WHERE id = $1", [id]);
    await audit(c, user.id, "po.submit", "purchase_order", id, { status: po.status }, { status: "pending_approval" });
    return { id, status: "pending_approval" };
  });
}

/**
 * Approve or reject. Managers act on their own branch only, nobody approves their own PO,
 * and approving needs a limit at least the PO total. The decision is recorded with the limit used.
 */
export async function decide(user: User, id: number, decision: "approved" | "rejected", note?: string) {
  requirePerm(user, "po.approve");
  return tx(async (c) => {
    const po = await lockPO(c, id);
    requireBranch(user, po.branch_id);
    if (po.created_by === user.id) throw forbidden("You can't approve your own purchase order");
    if (po.status !== "pending_approval") throw conflict("BAD_STATUS", `PO is ${po.status}, not waiting for approval`);
    const amount = Number(po.subtotal);
    if (decision === "approved" && amount > user.approval_limit) {
      throw forbidden(`PO total ${amount.toFixed(2)} is above your approval limit of ${user.approval_limit.toFixed(2)}`);
    }
    await c.query("UPDATE purchase_orders SET status = $2, approved_by = $3, updated_at = now() WHERE id = $1", [id, decision, decision === "approved" ? user.id : null]);
    await c.query(
      "INSERT INTO approvals (entity_type, entity_id, user_id, decision, amount, limit_used, note) VALUES ('purchase_order', $1, $2, $3, $4, $5, $6)",
      [id, user.id, decision, po.subtotal, user.approval_limit, note ?? null],
    );
    await audit(c, user.id, `po.${decision === "approved" ? "approve" : "reject"}`, "purchase_order", id, { status: po.status }, { status: decision, note });
    if (decision === "approved") {
      const { rows: [v] } = await c.query("SELECT name, email FROM vendors WHERE id = $1", [po.vendor_id]);
      await queueEmail(c, v.email, `Purchase order PO-${id}`, `Dear ${v.name}, please find purchase order PO-${id} for ${amount.toFixed(2)}. Deliver to ${po.warehouse_id}.`);
    }
    return { id, status: decision };
  });
}

export async function cancel(user: User, id: number) {
  requirePerm(user, "po.create");
  return tx(async (c) => {
    const po = await lockPO(c, id);
    requireBranch(user, po.branch_id);
    if (!["draft", "pending_approval", "approved"].includes(po.status)) throw conflict("BAD_STATUS", `A ${po.status} PO can't be cancelled`);
    await c.query("UPDATE purchase_orders SET status = 'cancelled', updated_at = now() WHERE id = $1", [id]);
    await audit(c, user.id, "po.cancel", "purchase_order", id, { status: po.status }, { status: "cancelled" });
    return { id, status: "cancelled" };
  });
}
