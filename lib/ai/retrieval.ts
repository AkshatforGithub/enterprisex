import { query } from "../db";
import { can, type Permission } from "../access";
import * as reports from "../services/reports";
import type { User } from "../user";

export type Source = { id: string; type: string; label: string; data: Record<string, unknown> };

type Tool = { name: string; perm: Permission; words: RegExp; run: (u: User) => Promise<Source[]> };

const inr = (n: unknown) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const clip = (s: unknown, n = 160) => (typeof s === "string" ? s.slice(0, n) : s);

/**
 * Read-only retrieval tools. Each one has an explicit permission and applies the same branch and
 * warehouse scoping as the normal APIs, so the assistant can never see more than the user can.
 */
export const TOOLS: Tool[] = [
  {
    name: "pending_approvals", perm: "po.view", words: /approv|pending|waiting|queue|purchase order|\bpos?\b/i,
    run: async (u) => {
      const params: unknown[] = ["pending_approval"];
      let w = "po.status = $1";
      if (u.branch_id) { params.push(u.branch_id); w += ` AND po.branch_id = $2`; }
      const rows = await query(`SELECT po.id, po.branch_id, po.subtotal::float8 AS subtotal, po.notes, po.created_by, v.name AS vendor FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id WHERE ${w} ORDER BY po.id`, params);
      return rows.map((r) => ({ id: `PO-${r.id}`, type: "purchase_order", label: `PO-${r.id} ${r.vendor} ${inr(r.subtotal)} awaiting approval`, data: { ...r, notes: clip(r.notes), within_my_limit: u.approval_limit >= Number(r.subtotal) } }));
    },
  },
  {
    name: "low_stock", perm: "stock.view", words: /stock|low|reorder|inventory|run(ning)? out|available/i,
    run: async (u) => (await reports.stock(u)).filter((s) => s.low).map((s) => ({
      id: `STK-${s.sku}@${s.warehouse_id}`, type: "stock", label: `${s.sku} at ${s.warehouse_id}: ${s.available} available (reorder at ${s.reorder_level})`,
      data: { sku: s.sku, name: s.name, warehouse: s.warehouse_id, on_hand: s.on_hand, reserved: s.reserved, available: s.available, incoming: s.incoming, reorder_level: s.reorder_level },
    })),
  },
  {
    name: "open_bills", perm: "bill.view", words: /bill|payable|owe|vendor|supplier|hold|pay\b|due/i,
    run: async () => (await query(`SELECT b.id, b.vendor_invoice_no, v.name AS vendor, b.status, (b.total - b.paid_amount)::float8 AS due, b.bill_date, b.hold_reason FROM vendor_bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.status IN ('posted', 'hold') ORDER BY b.bill_date`))
      .map((r) => ({ id: `BILL-${r.id}`, type: "vendor_bill", label: `${r.vendor} ${r.vendor_invoice_no}: ${inr(r.due)} ${r.status}`, data: r })),
  },
  {
    name: "open_invoices", perm: "invoice.view", words: /invoice|receivable|customer|unpaid|collect|outstanding/i,
    run: async (u) => {
      const params: unknown[] = [];
      const w = u.branch_id ? (params.push(u.branch_id), "AND o.branch_id = $1") : "";
      const rows = await query(`SELECT i.id, c.name AS customer, (i.total - i.paid_amount)::float8 AS due, i.invoice_date FROM invoices i JOIN sales_orders o ON o.id = i.so_id JOIN customers c ON c.id = i.customer_id WHERE i.status = 'open' ${w} ORDER BY i.invoice_date`, params);
      return rows.map((r) => ({ id: `INV-${r.id}`, type: "invoice", label: `INV-${r.id} ${r.customer}: ${inr(r.due)} due`, data: r }));
    },
  },
  {
    name: "orders_to_ship", perm: "so.view", words: /ship|sales order|deliver|dispatch|\bsos?\b|order/i,
    run: async (u) => {
      const params: unknown[] = ["confirmed"];
      let w = "o.status = $1";
      if (u.branch_id) { params.push(u.branch_id); w += " AND o.branch_id = $2"; }
      if (u.role === "warehouse") { params.push(u.warehouse_id); w += ` AND o.warehouse_id = $${params.length}`; }
      const rows = await query(`SELECT o.id, c.name AS customer, o.total::float8 AS total, o.warehouse_id FROM sales_orders o JOIN customers c ON c.id = o.customer_id WHERE ${w} ORDER BY o.id`, params);
      return rows.map((r) => ({ id: `SO-${r.id}`, type: "sales_order", label: `SO-${r.id} ${r.customer} ${inr(r.total)} ready to ship`, data: r }));
    },
  },
  {
    name: "balances", perm: "finance.view", words: /cash|bank|balance|revenue|profit|ledger|account|gl\b|money/i,
    run: async () => (await query(`SELECT a.code, a.name, a.type, (CASE WHEN a.type IN ('asset','expense') THEN COALESCE(SUM(l.debit - l.credit),0) ELSE COALESCE(SUM(l.credit - l.debit),0) END)::float8 AS balance FROM accounts a LEFT JOIN journal_lines l ON l.account_code = a.code GROUP BY a.code ORDER BY a.code`))
      .map((r) => ({ id: `ACC-${r.code}`, type: "account", label: `${r.code} ${r.name}: ${inr(r.balance)}`, data: r })),
  },
];

/** Picks tools by keywords, keeps only those the user is allowed to use, and returns their records. */
export async function retrieve(user: User, question: string) {
  const allowed = TOOLS.filter((t) => can(user, t.perm));
  let picked = allowed.filter((t) => t.words.test(question));
  if (!picked.length) picked = allowed.slice(0, 2);
  const results = await Promise.all(picked.map((t) => t.run(user)));
  return { tools: picked.map((t) => t.name), sources: results.flat().slice(0, 25) };
}

/** Deterministic answer straight from the records; used when the model is off or fails. */
export function templateAnswer(tools: string[], sources: Source[]) {
  if (!sources.length) return `I found no matching records for you (${tools.join(", ") || "no tools allowed for your role"}). Try the module screens in the menu.`;
  const lines = sources.slice(0, 8).map((s) => `- ${s.label} [${s.id}]`);
  const more = sources.length > 8 ? `\n…and ${sources.length - 8} more.` : "";
  return `Here is what the records show:\n${lines.join("\n")}${more}`;
}
