import type { PoolClient } from "pg";
import { z } from "zod";
import { query, tx } from "../db";
import { branchFilter, requireBranch, requirePerm, requireWarehouse } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, notFound } from "../errors";
import { ACC, postJournal, today } from "../ledger";
import { toCents } from "../money";
import { stockIn, stockOut } from "../stock";
import { paged, parse, type Page } from "../validate";
import type { User } from "../user";

export const NewReceipt = z.object({
  po_id: z.number().int().positive(),
  lines: z.array(z.object({ po_line_id: z.number().int().positive(), qty: z.number().int().positive() })).min(1).max(50),
});

async function refreshPOStatus(c: PoolClient, poId: number) {
  const { rows: [t] } = await c.query("SELECT SUM(qty)::int AS qty, SUM(received_qty)::int AS rec FROM po_lines WHERE po_id = $1", [poId]);
  const status = t.rec === 0 ? "approved" : t.rec < t.qty ? "partially_received" : "received";
  await c.query("UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1", [poId, status]);
  return status;
}

/**
 * Goods receipt: one transaction writes the receipt, the stock moves, the moving-average
 * valuation, the PO received quantities and the Inventory/GRNI journal. Any failure rolls all of it back.
 */
export async function receive(user: User, raw: unknown) {
  requirePerm(user, "receipt.create");
  const input = parse(NewReceipt, raw);
  return tx(async (c) => {
    const { rows: [po] } = await c.query("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [input.po_id]);
    if (!po) throw notFound("Purchase order not found");
    requireWarehouse(user, po.warehouse_id);
    if (!["approved", "partially_received"].includes(po.status)) throw conflict("BAD_STATUS", `PO is ${po.status}; only approved POs can be received`);

    const { rows: poLines } = await c.query("SELECT * FROM po_lines WHERE po_id = $1 ORDER BY id FOR UPDATE", [po.id]);
    const byId = new Map(poLines.map((l) => [l.id as number, l]));
    const seen = new Set<number>();
    for (const l of input.lines) {
      const pl = byId.get(l.po_line_id);
      if (!pl) throw badRequest(`Line ${l.po_line_id} is not on PO-${po.id}`);
      if (seen.has(l.po_line_id)) throw badRequest("Each PO line can appear once per receipt");
      seen.add(l.po_line_id);
      const open = pl.qty - pl.received_qty;
      if (l.qty > open) throw conflict("OVER_RECEIPT", `Line ${pl.id}: receiving ${l.qty} but only ${open} still open`);
    }

    const date = today();
    const { rows: [gr] } = await c.query("INSERT INTO goods_receipts (po_id, warehouse_id, received_by, received_on) VALUES ($1, $2, $3, $4) RETURNING id", [po.id, po.warehouse_id, user.id, date]);
    let total = 0;
    for (const l of input.lines) {
      const pl = byId.get(l.po_line_id);
      await c.query("INSERT INTO gr_lines (gr_id, po_line_id, item_id, qty, unit_cost) VALUES ($1, $2, $3, $4, $5)", [gr.id, pl.id, pl.item_id, l.qty, pl.unit_cost]);
      await c.query("UPDATE po_lines SET received_qty = received_qty + $2 WHERE id = $1", [pl.id, l.qty]);
      total += await stockIn(c, pl.item_id, po.warehouse_id, l.qty, toCents(pl.unit_cost), { type: "goods_receipt", id: gr.id, date });
    }
    const journalId = await postJournal(c, {
      date, memo: `Goods receipt GR-${gr.id} for PO-${po.id}`, sourceType: "goods_receipt", sourceId: gr.id, userId: user.id,
      lines: [{ account: ACC.inventory, debit: total }, { account: ACC.grni, credit: total }],
    });
    const status = await refreshPOStatus(c, po.id);
    await audit(c, user.id, "receipt.post", "goods_receipt", gr.id, null, { po_id: po.id, lines: input.lines, value: total / 100, po_status: status });
    return { id: gr.id as number, po_id: po.id as number, po_status: status, value: total / 100, journal_id: journalId };
  });
}

/**
 * Compensation for a posted receipt that turned out wrong: instead of deleting rows it posts a
 * negative stock move and a reversing journal. Refused once the goods are billed or already sold.
 */
export async function reverse(user: User, grId: number, reason?: string) {
  requirePerm(user, "receipt.reverse");
  return tx(async (c) => {
    const { rows: [gr] } = await c.query("SELECT * FROM goods_receipts WHERE id = $1 FOR UPDATE", [grId]);
    if (!gr) throw notFound("Goods receipt not found");
    requireWarehouse(user, gr.warehouse_id);
    if (gr.status !== "posted") throw conflict("BAD_STATUS", "This receipt is already reversed");
    const { rows: [po] } = await c.query("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [gr.po_id]);
    requireBranch(user, po.branch_id);
    const { rows: lines } = await c.query(
      "SELECT g.*, l.received_qty, l.billed_qty FROM gr_lines g JOIN po_lines l ON l.id = g.po_line_id WHERE g.gr_id = $1 FOR UPDATE OF l",
      [grId],
    );
    const date = today();
    let total = 0;
    for (const l of lines) {
      if (l.received_qty - l.qty < l.billed_qty) throw conflict("ALREADY_BILLED", `Line ${l.po_line_id} is already billed; reverse the bill first`);
      total += await stockOut(c, l.item_id, gr.warehouse_id, l.qty, { type: "gr_reversal", id: grId, date }, l.qty * toCents(l.unit_cost));
      await c.query("UPDATE po_lines SET received_qty = received_qty - $2 WHERE id = $1", [l.po_line_id, l.qty]);
    }
    const { rows: [orig] } = await c.query("SELECT id FROM journal_entries WHERE source_type = 'goods_receipt' AND source_id = $1", [grId]);
    const journalId = await postJournal(c, {
      date, memo: `Reversal of GR-${grId}${reason ? `: ${reason}` : ""}`, sourceType: "gr_reversal", sourceId: grId, userId: user.id, reversesId: orig?.id,
      lines: [{ account: ACC.grni, debit: total }, { account: ACC.inventory, credit: total }],
    });
    await c.query("UPDATE goods_receipts SET status = 'reversed' WHERE id = $1", [grId]);
    const status = await refreshPOStatus(c, po.id);
    await audit(c, user.id, "receipt.reverse", "goods_receipt", grId, { status: "posted" }, { status: "reversed", reason, po_status: status });
    return { id: grId, status: "reversed", po_status: status, journal_id: journalId };
  });
}

export async function list(user: User, p: Page) {
  requirePerm(user, "po.view");
  const params: unknown[] = [];
  const where = [branchFilter(user, "w.branch_id", params)];
  if (user.role === "warehouse") { params.push(user.warehouse_id); where.push(`g.warehouse_id = $${params.length}`); }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM goods_receipts g JOIN warehouses w ON w.id = g.warehouse_id WHERE ${w}`, params);
  const items = await query(
    `SELECT g.id, g.po_id, g.warehouse_id, g.status, g.received_by, g.received_on, v.name AS vendor,
            (SELECT SUM(qty)::int FROM gr_lines WHERE gr_id = g.id) AS qty,
            (SELECT SUM(qty * unit_cost)::float8 FROM gr_lines WHERE gr_id = g.id) AS value
       FROM goods_receipts g JOIN warehouses w ON w.id = g.warehouse_id JOIN purchase_orders po ON po.id = g.po_id JOIN vendors v ON v.id = po.vendor_id
      WHERE ${w} ORDER BY g.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}
