import type { PoolClient } from "pg";
import { z } from "zod";
import { query, tx } from "../db";
import { branchFilter, requireBranch, requirePerm, requireWarehouse } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { once } from "../idempotency";
import { ACC, postJournal, today } from "../ledger";
import { fromCents, toCents } from "../money";
import { queueEmail } from "../outbox";
import { stockOut } from "../stock";
import { paged, parse, type Page } from "../validate";
import type { User } from "../user";

export const NewSO = z.object({
  customer_id: z.number().int().positive(),
  warehouse_id: z.string().min(1),
  confirm: z.boolean().optional(),
  lines: z
    .array(z.object({ item_id: z.number().int().positive(), qty: z.number().int().positive().max(100000), unit_price: z.number().nonnegative().max(10_000_000).optional() }))
    .min(1)
    .max(50),
});

export const NewReceipt = z.object({
  invoice_id: z.number().int().positive(),
  amount: z.number().positive().max(100_000_000),
  method: z.enum(["bank_transfer", "card", "cheque"]),
  reference: z.string().trim().max(60).optional(),
});

/** Stock that is on hand minus what other confirmed orders in the warehouse have reserved. Locks the stock rows. */
async function checkAvailable(c: PoolClient, soId: number, warehouseId: string) {
  const { rows } = await c.query(
    `SELECT l.item_id, i.sku, SUM(l.qty)::int AS need, COALESCE(s.qty, 0) AS on_hand,
            COALESCE((SELECT SUM(ol.qty) FROM so_lines ol JOIN sales_orders o ON o.id = ol.so_id
                       WHERE o.status = 'confirmed' AND o.warehouse_id = $2 AND ol.item_id = l.item_id AND o.id <> $1), 0)::int AS reserved
       FROM so_lines l JOIN items i ON i.id = l.item_id
       LEFT JOIN stock_levels s ON s.item_id = l.item_id AND s.warehouse_id = $2
      WHERE l.so_id = $1 GROUP BY l.item_id, i.sku, s.qty`,
    [soId, warehouseId],
  );
  await c.query("SELECT 1 FROM stock_levels WHERE warehouse_id = $1 AND item_id = ANY($2) FOR UPDATE", [warehouseId, rows.map((r) => r.item_id)]);
  const short = rows.filter((r) => r.on_hand - r.reserved < r.need);
  if (short.length) {
    throw conflict("INSUFFICIENT_STOCK", `Not enough stock: ${short.map((r) => `${r.sku} (need ${r.need}, available ${r.on_hand - r.reserved})`).join(", ")}`);
  }
}

export async function create(user: User, raw: unknown) {
  requirePerm(user, "so.create");
  const input = parse(NewSO, raw);
  return tx(async (c) => {
    const { rows: [wh] } = await c.query("SELECT id, branch_id FROM warehouses WHERE id = $1", [input.warehouse_id]);
    if (!wh) throw badRequest("Unknown warehouse");
    requireBranch(user, wh.branch_id);
    const { rows: [cust] } = await c.query("SELECT id FROM customers WHERE id = $1", [input.customer_id]);
    if (!cust) throw badRequest("Unknown customer");
    const ids = input.lines.map((l) => l.item_id);
    if (new Set(ids).size !== ids.length) throw badRequest("Each item can appear only once per order");
    const { rows: items } = await c.query("SELECT i.id, i.unit_price, t.rate FROM items i JOIN tax_rates t ON t.code = i.tax_code WHERE i.id = ANY($1)", [ids]);
    if (items.length !== ids.length) throw badRequest("Unknown item in lines");
    const byId = new Map(items.map((i) => [i.id as number, i]));
    let subtotal = 0;
    let tax = 0;
    const lines = input.lines.map((l) => {
      const item = byId.get(l.item_id)!;
      const price = l.unit_price !== undefined ? toCents(l.unit_price) : toCents(item.unit_price);
      const value = price * l.qty;
      subtotal += value;
      tax += Math.round(value * Number(item.rate));
      return { ...l, price, rate: item.rate };
    });
    const { rows: [so] } = await c.query(
      "INSERT INTO sales_orders (branch_id, warehouse_id, customer_id, subtotal, tax, total, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [wh.branch_id, wh.id, input.customer_id, fromCents(subtotal), fromCents(tax), fromCents(subtotal + tax), user.id],
    );
    for (const l of lines) {
      await c.query("INSERT INTO so_lines (so_id, item_id, qty, unit_price, tax_rate) VALUES ($1, $2, $3, $4, $5)", [so.id, l.item_id, l.qty, fromCents(l.price), l.rate]);
    }
    let status = "draft";
    if (input.confirm) {
      await checkAvailable(c, so.id, wh.id);
      await c.query("UPDATE sales_orders SET status = 'confirmed' WHERE id = $1", [so.id]);
      status = "confirmed";
    }
    await audit(c, user.id, "so.create", "sales_order", so.id, null, { status, total: (subtotal + tax) / 100, lines: input.lines });
    return { id: so.id as number, status, subtotal: subtotal / 100, tax: tax / 100, total: (subtotal + tax) / 100 };
  });
}

async function lockSO(c: PoolClient, id: number) {
  const { rows: [so] } = await c.query("SELECT * FROM sales_orders WHERE id = $1 FOR UPDATE", [id]);
  if (!so) throw notFound("Sales order not found");
  return so;
}

export async function confirm(user: User, id: number) {
  requirePerm(user, "so.create");
  return tx(async (c) => {
    const so = await lockSO(c, id);
    requireBranch(user, so.branch_id);
    if (so.status !== "draft") throw conflict("BAD_STATUS", `Order is ${so.status}, only drafts can be confirmed`);
    await checkAvailable(c, id, so.warehouse_id);
    await c.query("UPDATE sales_orders SET status = 'confirmed', updated_at = now() WHERE id = $1", [id]);
    await audit(c, user.id, "so.confirm", "sales_order", id, { status: "draft" }, { status: "confirmed" });
    return { id, status: "confirmed" };
  });
}

export async function cancel(user: User, id: number) {
  requirePerm(user, "so.create");
  return tx(async (c) => {
    const so = await lockSO(c, id);
    requireBranch(user, so.branch_id);
    if (!["draft", "confirmed"].includes(so.status)) throw conflict("BAD_STATUS", `A ${so.status} order can't be cancelled`);
    await c.query("UPDATE sales_orders SET status = 'cancelled', updated_at = now() WHERE id = $1", [id]);
    await audit(c, user.id, "so.cancel", "sales_order", id, { status: so.status }, { status: "cancelled" });
    return { id, status: "cancelled" };
  });
}

/**
 * Ship and invoice in one transaction: stock leaves at moving-average cost (COGS / Inventory),
 * the invoice is raised (AR / Revenue + Output tax), and the order becomes invoiced.
 */
export async function ship(user: User, id: number) {
  requirePerm(user, "so.ship");
  return tx(async (c) => {
    const so = await lockSO(c, id);
    requireWarehouse(user, so.warehouse_id);
    if (so.status !== "confirmed") throw conflict("BAD_STATUS", `Order is ${so.status}; only confirmed orders can ship`);
    const { rows: lines } = await c.query("SELECT * FROM so_lines WHERE so_id = $1 ORDER BY item_id", [id]);
    const { rows: [inv] } = await c.query(
      "INSERT INTO invoices (so_id, customer_id, subtotal, tax, total, cogs, created_by) VALUES ($1, $2, $3, $4, $5, 0, $6) RETURNING id",
      [id, so.customer_id, so.subtotal, so.tax, so.total, user.id],
    );
    const date = today();
    let cogs = 0;
    for (const l of lines) cogs += await stockOut(c, l.item_id, so.warehouse_id, l.qty, { type: "invoice", id: inv.id, date });
    await c.query("UPDATE invoices SET cogs = $2 WHERE id = $1", [inv.id, fromCents(cogs)]);
    const journalId = await postJournal(c, {
      date, memo: `Shipment and invoice INV-${inv.id} (SO-${id})`, sourceType: "invoice", sourceId: inv.id, userId: user.id,
      lines: [
        { account: ACC.ar, debit: toCents(so.total) },
        { account: ACC.revenue, credit: toCents(so.subtotal) },
        { account: ACC.outputTax, credit: toCents(so.tax) },
        { account: ACC.cogs, debit: cogs },
        { account: ACC.inventory, credit: cogs },
      ],
    });
    await c.query("UPDATE sales_orders SET status = 'invoiced', updated_at = now() WHERE id = $1", [id]);
    const { rows: [cust] } = await c.query("SELECT name, email FROM customers WHERE id = $1", [so.customer_id]);
    await queueEmail(c, cust.email, `Invoice INV-${inv.id}`, `Dear ${cust.name}, your order SO-${id} has shipped. Invoice INV-${inv.id} total ${so.total}.`);
    await audit(c, user.id, "so.ship", "sales_order", id, { status: "confirmed" }, { status: "invoiced", invoice_id: inv.id, cogs: cogs / 100 });
    return { id, status: "invoiced", invoice_id: inv.id as number, cogs: cogs / 100, journal_id: journalId };
  });
}

/** Customer payment against an invoice; idempotent like vendor payments. */
export async function receive(user: User, key: string, raw: unknown) {
  requirePerm(user, "receipt_in.create");
  const input = parse(NewReceipt, raw);
  return tx(async (c) =>
    once(c, "receipt", key, user.id, input, async () => {
      const { rows: [inv] } = await c.query("SELECT * FROM invoices WHERE id = $1 FOR UPDATE", [input.invoice_id]);
      if (!inv) throw notFound("Invoice not found");
      if (inv.status !== "open") throw conflict("BAD_STATUS", "Invoice is already paid");
      const amount = toCents(input.amount);
      const due = toCents(inv.total) - toCents(inv.paid_amount);
      if (amount > due) throw conflict("OVERPAYMENT", `Only ${fromCents(due)} is due on this invoice`);
      const { rows: [r] } = await c.query(
        "INSERT INTO receipts (invoice_id, amount, method, reference, received_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [inv.id, fromCents(amount), input.method, input.reference ?? null, user.id],
      );
      const journalId = await postJournal(c, {
        memo: `Receipt for INV-${inv.id}`, sourceType: "receipt", sourceId: r.id, userId: user.id,
        lines: [{ account: ACC.bank, debit: amount }, { account: ACC.ar, credit: amount }],
      });
      const fully = amount === due;
      await c.query("UPDATE invoices SET paid_amount = paid_amount + $2, status = $3 WHERE id = $1", [inv.id, fromCents(amount), fully ? "paid" : "open"]);
      if (fully) await c.query("UPDATE sales_orders SET status = 'paid', updated_at = now() WHERE id = $1", [inv.so_id]);
      await audit(c, user.id, "receipt_in.post", "receipt", r.id, null, { invoice_id: inv.id, amount: input.amount, method: input.method });
      return { id: r.id as number, invoice_id: inv.id as number, amount: amount / 100, invoice_status: fully ? "paid" : "open", journal_id: journalId };
    }),
  );
}

export async function list(user: User, p: Page, f: { status?: string } = {}) {
  requirePerm(user, "so.view");
  const params: unknown[] = [];
  const where = [branchFilter(user, "o.branch_id", params)];
  if (f.status) { params.push(f.status.split(",")); where.push(`o.status = ANY($${params.length})`); }
  if (user.role === "warehouse") { params.push(user.warehouse_id); where.push(`o.warehouse_id = $${params.length}`); }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM sales_orders o WHERE ${w}`, params);
  const items = await query(
    `SELECT o.id, o.status, o.branch_id, o.warehouse_id, cu.name AS customer, o.subtotal::float8 AS subtotal, o.tax::float8 AS tax, o.total::float8 AS total,
            o.created_by, o.created_at, inv.id AS invoice_id,
            (SELECT string_agg(i.sku || ' x' || l.qty, ', ') FROM so_lines l JOIN items i ON i.id = l.item_id WHERE l.so_id = o.id) AS summary
       FROM sales_orders o JOIN customers cu ON cu.id = o.customer_id LEFT JOIN invoices inv ON inv.so_id = o.id
      WHERE ${w} ORDER BY o.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}

export async function get(user: User, id: number) {
  requirePerm(user, "so.view");
  const [so] = await query(`SELECT o.*, o.total::float8 AS total, o.subtotal::float8 AS subtotal, o.tax::float8 AS tax, cu.name AS customer FROM sales_orders o JOIN customers cu ON cu.id = o.customer_id WHERE o.id = $1`, [id]);
  if (!so) throw notFound("Sales order not found");
  requireBranch(user, so.branch_id as string);
  if (user.role === "warehouse" && so.warehouse_id !== user.warehouse_id) throw forbidden("That order ships from another warehouse");
  const lines = await query(`SELECT l.item_id, i.sku, i.name, l.qty, l.unit_price::float8 AS unit_price, l.tax_rate::float8 AS tax_rate FROM so_lines l JOIN items i ON i.id = l.item_id WHERE l.so_id = $1`, [id]);
  const [invoice] = await query(`SELECT id, invoice_date, total::float8 AS total, paid_amount::float8 AS paid_amount, cogs::float8 AS cogs, status FROM invoices WHERE so_id = $1`, [id]);
  return { ...so, lines, invoice: invoice ?? null };
}

export async function invoices(user: User, p: Page, f: { status?: string } = {}) {
  requirePerm(user, "invoice.view");
  const params: unknown[] = [];
  const where = [branchFilter(user, "o.branch_id", params)];
  if (f.status) { params.push(f.status); where.push(`i.status = $${params.length}`); }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM invoices i JOIN sales_orders o ON o.id = i.so_id WHERE ${w}`, params);
  const items = await query(
    `SELECT i.id, i.so_id, cu.name AS customer, i.invoice_date, i.subtotal::float8 AS subtotal, i.tax::float8 AS tax, i.total::float8 AS total,
            i.paid_amount::float8 AS paid_amount, i.status
       FROM invoices i JOIN sales_orders o ON o.id = i.so_id JOIN customers cu ON cu.id = i.customer_id
      WHERE ${w} ORDER BY i.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}
