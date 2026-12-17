import { query, tx } from "../db";
import { requirePerm } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { paged, type Page } from "../validate";
import type { User } from "../user";

export async function accounts(user: User) {
  requirePerm(user, "finance.view");
  return query(
    `SELECT a.code, a.name, a.type,
            COALESCE(SUM(l.debit), 0)::float8 AS debit, COALESCE(SUM(l.credit), 0)::float8 AS credit,
            (CASE WHEN a.type IN ('asset', 'expense') THEN COALESCE(SUM(l.debit - l.credit), 0)
                  ELSE COALESCE(SUM(l.credit - l.debit), 0) END)::float8 AS balance
       FROM accounts a LEFT JOIN journal_lines l ON l.account_code = a.code
      GROUP BY a.code ORDER BY a.code`,
  );
}

export async function journals(user: User, p: Page, f: { source_type?: string; account?: string } = {}) {
  requirePerm(user, "finance.view");
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.source_type) { params.push(f.source_type); where.push(`e.source_type = $${params.length}`); }
  if (f.account) { params.push(f.account); where.push(`EXISTS (SELECT 1 FROM journal_lines x WHERE x.entry_id = e.id AND x.account_code = $${params.length})`); }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM journal_entries e ${w}`, params);
  const items = await query(
    `SELECT e.id, e.entry_date, e.period, e.memo, e.source_type, e.source_id, e.reverses_id, e.created_by,
            json_agg(json_build_object('account', l.account_code, 'name', a.name, 'debit', l.debit::float8, 'credit', l.credit::float8) ORDER BY l.id) AS lines
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
       ${w} GROUP BY e.id ORDER BY e.entry_date DESC, e.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}

export async function periods(user: User) {
  requirePerm(user, "finance.view");
  return query("SELECT p.month, p.status, p.closed_by, p.closed_at, (SELECT COUNT(*)::int FROM journal_entries e WHERE e.period = p.month) AS entries FROM periods p ORDER BY month DESC");
}

/** Closing a month blocks every later posting into it. Only admin can reopen. */
export async function setPeriodStatus(user: User, month: string, status: "open" | "closed") {
  requirePerm(user, "period.manage");
  if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest("month must look like 2026-12");
  if (status === "open" && user.role !== "admin") throw forbidden("Only the ERP administrator can reopen a period");
  return tx(async (c) => {
    await c.query("INSERT INTO periods (month) VALUES ($1) ON CONFLICT DO NOTHING", [month]);
    const { rows: [p] } = await c.query("SELECT * FROM periods WHERE month = $1 FOR UPDATE", [month]);
    if (!p) throw notFound();
    if (p.status === status) throw conflict("NO_CHANGE", `Period ${month} is already ${status}`);
    const { rows: [after] } = await c.query(
      "UPDATE periods SET status = $2, closed_by = $3, closed_at = $4 WHERE month = $1 RETURNING *",
      [month, status, status === "closed" ? user.id : null, status === "closed" ? new Date() : null],
    );
    await audit(c, user.id, `period.${status === "closed" ? "close" : "reopen"}`, "period", month, p, after);
    return after;
  });
}
