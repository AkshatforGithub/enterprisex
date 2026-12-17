import { query } from "../db";
import { branchFilter, requirePerm } from "../access";
import type { User } from "../user";

export async function trialBalance(user: User) {
  requirePerm(user, "report.view");
  const rows = await query<{ code: string; name: string; type: string; debit: number; credit: number }>(
    `SELECT a.code, a.name, a.type, COALESCE(SUM(l.debit), 0)::float8 AS debit, COALESCE(SUM(l.credit), 0)::float8 AS credit
       FROM accounts a LEFT JOIN journal_lines l ON l.account_code = a.code GROUP BY a.code ORDER BY a.code`,
  );
  const debit = rows.reduce((s, r) => s + Math.round(r.debit * 100), 0) / 100;
  const credit = rows.reduce((s, r) => s + Math.round(r.credit * 100), 0) / 100;
  return { rows, debit, credit, balanced: debit === credit };
}

/** Stock value per item/warehouse, checked against the stock ledger and the Inventory account. */
export async function stockValuation(user: User) {
  requirePerm(user, "report.view");
  const rows = await query<{ sku: string; name: string; warehouse_id: string; qty: number; value: number; ledger_value: number; ledger_qty: number }>(
    `SELECT i.sku, i.name, s.warehouse_id, s.qty, s.value::float8 AS value,
            CASE WHEN s.qty > 0 THEN round(s.value / s.qty, 2)::float8 ELSE 0 END AS avg_cost,
            COALESCE(m.qty, 0)::int AS ledger_qty, COALESCE(m.value, 0)::float8 AS ledger_value
       FROM stock_levels s JOIN items i ON i.id = s.item_id
       LEFT JOIN (SELECT item_id, warehouse_id, SUM(qty) AS qty, SUM(value) AS value FROM stock_moves GROUP BY 1, 2) m
              ON m.item_id = s.item_id AND m.warehouse_id = s.warehouse_id
      ORDER BY s.warehouse_id, i.sku`,
  );
  const [gl] = await query<{ gl: number }>("SELECT COALESCE(SUM(debit - credit), 0)::float8 AS gl FROM journal_lines WHERE account_code = '1200'");
  const total = rows.reduce((s, r) => s + Math.round(r.value * 100), 0) / 100;
  const mismatches = rows.filter((r) => r.qty !== r.ledger_qty || r.value !== r.ledger_value);
  return { rows, total, gl: gl.gl, reconciled: total === gl.gl && mismatches.length === 0, mismatches };
}

const bucket = (col: string) => `CASE WHEN current_date - ${col} <= 30 THEN '0-30' WHEN current_date - ${col} <= 60 THEN '31-60' ELSE '60+' END`;

export async function aging(user: User) {
  requirePerm(user, "report.view");
  const payables = await query(
    `SELECT b.id, v.name AS party, b.vendor_invoice_no AS ref, b.bill_date AS date, (b.total - b.paid_amount)::float8 AS due,
            ${bucket("b.bill_date")} AS bucket
       FROM vendor_bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.status = 'posted' ORDER BY b.bill_date`,
  );
  const receivables = await query(
    `SELECT i.id, c.name AS party, 'INV-' || i.id AS ref, i.invoice_date AS date, (i.total - i.paid_amount)::float8 AS due,
            ${bucket("i.invoice_date")} AS bucket
       FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'open' ORDER BY i.invoice_date`,
  );
  return { payables, receivables };
}

/** Counts and value per status for POs and SOs, scoped to the user's branch. */
export async function pipeline(user: User) {
  const params: unknown[] = [];
  const poWhere = branchFilter(user, "branch_id", params);
  const [purchase, sales] = await Promise.all([
    query(`SELECT status, COUNT(*)::int AS count, SUM(subtotal)::float8 AS value FROM purchase_orders WHERE ${poWhere} GROUP BY status`, params),
    query(`SELECT status, COUNT(*)::int AS count, SUM(total)::float8 AS value FROM sales_orders WHERE ${poWhere} GROUP BY status`, params),
  ]);
  return { purchase, sales };
}

/** Accounting export: one CSV row per journal line, ready for import into another ledger. */
export async function journalCsv(user: User, from?: string, to?: string) {
  requirePerm(user, "export.run");
  const rows = await query<Record<string, string | number>>(
    `SELECT e.id AS entry_id, to_char(e.entry_date, 'YYYY-MM-DD') AS date, e.period, e.source_type, e.source_id, l.account_code, a.name AS account_name,
            l.debit::text AS debit, l.credit::text AS credit, e.memo
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
      WHERE ($1::date IS NULL OR e.entry_date >= $1) AND ($2::date IS NULL OR e.entry_date <= $2)
      ORDER BY e.entry_date, e.id, l.id`,
    [from ?? null, to ?? null],
  );
  const cols = ["entry_id", "date", "period", "source_type", "source_id", "account_code", "account_name", "debit", "credit", "memo"];
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

export type StockRow = {
  item_id: number; sku: string; name: string; warehouse_id: string; on_hand: number; reorder_level: number;
  reserved: number; available: number; value: number; incoming: number; low: boolean;
};

/** Stock per warehouse with what confirmed orders have reserved; low = available below reorder level. */
export async function stock(user: User) {
  requirePerm(user, "stock.view");
  const params: unknown[] = [];
  const where = [branchFilter(user, "w.branch_id", params)];
  if (user.role === "warehouse") { params.push(user.warehouse_id); where.push(`w.id = $${params.length}`); }
  return query<StockRow>(
    `SELECT i.id AS item_id, i.sku, i.name, w.id AS warehouse_id, COALESCE(s.qty, 0) AS on_hand, i.reorder_level,
            COALESCE(r.reserved, 0)::int AS reserved, COALESCE(s.qty, 0) - COALESCE(r.reserved, 0)::int AS available,
            COALESCE(s.value, 0)::float8 AS value,
            COALESCE(inc.incoming, 0)::int AS incoming,
            (COALESCE(s.qty, 0) - COALESCE(r.reserved, 0) < i.reorder_level) AS low
       FROM items i CROSS JOIN warehouses w
       LEFT JOIN stock_levels s ON s.item_id = i.id AND s.warehouse_id = w.id
       LEFT JOIN (SELECT o.warehouse_id, l.item_id, SUM(l.qty) AS reserved FROM so_lines l JOIN sales_orders o ON o.id = l.so_id
                   WHERE o.status = 'confirmed' GROUP BY 1, 2) r ON r.item_id = i.id AND r.warehouse_id = w.id
       LEFT JOIN (SELECT p.warehouse_id, l.item_id, SUM(l.qty - l.received_qty) AS incoming FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id
                   WHERE p.status IN ('pending_approval', 'approved', 'partially_received') GROUP BY 1, 2) inc ON inc.item_id = i.id AND inc.warehouse_id = w.id
      WHERE ${where.join(" AND ")}
      ORDER BY w.id, i.sku`,
    params,
  );
}

/** Lists for forms: vendors, customers, items and the warehouses the user may use. */
export async function master(user: User) {
  const params: unknown[] = [];
  const whWhere = branchFilter(user, "branch_id", params);
  const [vendors, customers, items, warehouses] = await Promise.all([
    query("SELECT id, name, email FROM vendors ORDER BY name"),
    query("SELECT id, name, email FROM customers ORDER BY name"),
    query("SELECT i.id, i.sku, i.name, i.unit_price::float8 AS unit_price, i.standard_cost::float8 AS standard_cost, i.tax_code, t.rate::float8 AS tax_rate, i.reorder_level FROM items i JOIN tax_rates t ON t.code = i.tax_code ORDER BY i.sku"),
    query(`SELECT id, name, branch_id FROM warehouses WHERE ${whWhere} ORDER BY id`, params),
  ]);
  return { vendors, customers, items, warehouses };
}
