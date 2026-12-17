import type { PoolClient } from "pg";
import { z } from "zod";
import { query, tx } from "../db";
import { requireBranch, requirePerm } from "../access";
import { audit } from "../audit";
import { conflict, notFound } from "../errors";
import { once } from "../idempotency";
import { ACC, postJournal } from "../ledger";
import { fromCents, toCents } from "../money";
import { queueEmail } from "../outbox";
import { pgCode, UNIQUE } from "../pg-errors";
import { paged, parse, type Page } from "../validate";
import type { User } from "../user";

/** A vendor bill may differ from PO price x received qty by at most this share before it goes on hold. */
export const MATCH_TOLERANCE = 0.01;

export const NewBill = z.object({
  po_id: z.number().int().positive(),
  vendor_invoice_no: z.string().trim().min(1).max(60),
  subtotal: z.number().positive().max(100_000_000),
});

export const NewPayment = z.object({
  bill_id: z.number().int().positive(),
  amount: z.number().positive().max(100_000_000),
  method: z.enum(["bank_transfer", "card", "cheque"]),
  reference: z.string().trim().max(60).optional(),
});

/** What is received but not billed yet on a PO: expected subtotal and tax, in cents. */
async function unbilled(c: PoolClient, poId: number) {
  const { rows } = await c.query(
    `SELECT l.id, l.received_qty - l.billed_qty AS open_qty, l.unit_cost, t.rate
       FROM po_lines l JOIN items i ON i.id = l.item_id JOIN tax_rates t ON t.code = i.tax_code
      WHERE l.po_id = $1 AND l.received_qty > l.billed_qty FOR UPDATE OF l`,
    [poId],
  );
  let expected = 0;
  let tax = 0;
  for (const r of rows) {
    const v = r.open_qty * toCents(r.unit_cost);
    expected += v;
    tax += Math.round(v * Number(r.rate));
  }
  return { lines: rows, expected, tax };
}

async function postBill(c: PoolClient, user: User, bill: { id: number; po_id: number; vendor_invoice_no: string; subtotal: string; expected_subtotal: string; tax: string; total: string }) {
  const expected = toCents(bill.expected_subtotal);
  const variance = toCents(bill.subtotal) - expected;
  const journalId = await postJournal(c, {
    memo: `Vendor bill ${bill.vendor_invoice_no} (PO-${bill.po_id})`, sourceType: "vendor_bill", sourceId: bill.id, userId: user.id,
    lines: [
      { account: ACC.grni, debit: expected },
      { account: ACC.ppv, debit: Math.max(variance, 0), credit: Math.max(-variance, 0) },
      { account: ACC.inputTax, debit: toCents(bill.tax) },
      { account: ACC.ap, credit: toCents(bill.total) },
    ],
  });
  await c.query("UPDATE po_lines SET billed_qty = received_qty WHERE po_id = $1", [bill.po_id]);
  const { rows: [t] } = await c.query("SELECT bool_and(billed_qty = qty) AS done FROM po_lines WHERE po_id = $1", [bill.po_id]);
  if (t.done) await c.query("UPDATE purchase_orders SET status = 'billed', updated_at = now() WHERE id = $1", [bill.po_id]);
  return journalId;
}

/**
 * Three-way match: PO price x received quantity vs. the vendor's bill. Within tolerance it posts
 * GRNI/variance/tax against Accounts Payable; outside it the bill is saved on hold and nothing posts.
 * A vendor invoice number can only be entered once.
 */
export async function createBill(user: User, raw: unknown) {
  requirePerm(user, "bill.create");
  const input = parse(NewBill, raw);
  try {
    return await tx(async (c) => {
      const { rows: [po] } = await c.query("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [input.po_id]);
      if (!po) throw notFound("Purchase order not found");
      requireBranch(user, po.branch_id);
      const { rows: [dup] } = await c.query(
        "SELECT id FROM vendor_bills WHERE vendor_id = $1 AND lower(vendor_invoice_no) = lower($2) AND status <> 'rejected'",
        [po.vendor_id, input.vendor_invoice_no],
      );
      if (dup) throw conflict("DUPLICATE_INVOICE", `Invoice ${input.vendor_invoice_no} from this vendor is already entered (bill ${dup.id})`);
      if (!["partially_received", "received"].includes(po.status)) throw conflict("BAD_STATUS", `PO is ${po.status}; bill it after goods are received`);
      const { rows: [held] } = await c.query("SELECT id FROM vendor_bills WHERE po_id = $1 AND status = 'hold'", [po.id]);
      if (held) throw conflict("BILL_ON_HOLD", `Bill ${held.id} for this PO is on hold; resolve it first`);
      const open = await unbilled(c, po.id);
      if (open.expected === 0) throw conflict("NOTHING_TO_BILL", "Everything received on this PO is already billed");

      const subtotal = toCents(input.subtotal);
      const diff = Math.abs(subtotal - open.expected);
      const matched = diff <= Math.round(open.expected * MATCH_TOLERANCE);
      const status = matched ? "posted" : "hold";
      const holdReason = matched ? null : `Billed ${fromCents(subtotal)} but PO price x received qty is ${fromCents(open.expected)}`;
      const { rows: [bill] } = await c.query(
        `INSERT INTO vendor_bills (po_id, vendor_id, vendor_invoice_no, expected_subtotal, subtotal, tax, total, status, hold_reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [po.id, po.vendor_id, input.vendor_invoice_no, fromCents(open.expected), fromCents(subtotal), fromCents(open.tax), fromCents(subtotal + open.tax), status, holdReason, user.id],
      );
      const journalId = matched ? await postBill(c, user, bill) : null;
      await audit(c, user.id, matched ? "bill.post" : "bill.hold", "vendor_bill", bill.id, null, { po_id: po.id, subtotal: input.subtotal, expected: open.expected / 100, status });
      return { id: bill.id as number, status, hold_reason: holdReason, total: (subtotal + open.tax) / 100, tax: open.tax / 100, journal_id: journalId };
    });
  } catch (e) {
    if (pgCode(e) === UNIQUE) throw conflict("DUPLICATE_INVOICE", `Invoice ${input.vendor_invoice_no} from this vendor is already entered`);
    throw e;
  }
}

/** Finance resolves a held bill: accept the variance (posts it) or reject it (vendor must re-issue). */
export async function resolveHold(user: User, billId: number, decision: "accept" | "reject") {
  requirePerm(user, "bill.create");
  return tx(async (c) => {
    const { rows: [bill] } = await c.query("SELECT * FROM vendor_bills WHERE id = $1 FOR UPDATE", [billId]);
    if (!bill) throw notFound("Bill not found");
    if (bill.status !== "hold") throw conflict("BAD_STATUS", `Bill is ${bill.status}, not on hold`);
    await c.query("SELECT id FROM purchase_orders WHERE id = $1 FOR UPDATE", [bill.po_id]);
    if (decision === "reject") {
      await c.query("UPDATE vendor_bills SET status = 'rejected' WHERE id = $1", [billId]);
      await audit(c, user.id, "bill.reject", "vendor_bill", billId, { status: "hold" }, { status: "rejected" });
      return { id: billId, status: "rejected" };
    }
    const open = await unbilled(c, bill.po_id);
    if (open.expected !== toCents(bill.expected_subtotal)) throw conflict("STALE_BILL", "Received quantities changed since this bill was entered; reject it and enter it again");
    if (Number(bill.total) > user.approval_limit) throw conflict("OVER_LIMIT", "Bill total is above your approval limit");
    await c.query("UPDATE vendor_bills SET status = 'posted', hold_reason = hold_reason || ' (variance accepted by ' || $2 || ')' WHERE id = $1", [billId, user.id]);
    const journalId = await postBill(c, user, bill);
    await audit(c, user.id, "bill.accept_variance", "vendor_bill", billId, { status: "hold" }, { status: "posted" });
    return { id: billId, status: "posted", journal_id: journalId };
  });
}

/** Pays a posted bill. Needs an Idempotency-Key so a retried click never pays twice. */
export async function pay(user: User, key: string, raw: unknown) {
  requirePerm(user, "payment.create");
  const input = parse(NewPayment, raw);
  return tx(async (c) =>
    once(c, "payment", key, user.id, input, async () => {
      const { rows: [bill] } = await c.query("SELECT b.*, v.name AS vendor, v.email FROM vendor_bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.id = $1 FOR UPDATE OF b", [input.bill_id]);
      if (!bill) throw notFound("Bill not found");
      if (bill.status !== "posted") throw conflict("BAD_STATUS", `Bill is ${bill.status}; only posted bills can be paid`);
      const amount = toCents(input.amount);
      const due = toCents(bill.total) - toCents(bill.paid_amount);
      if (amount > due) throw conflict("OVERPAYMENT", `Only ${fromCents(due)} is due on this bill`);
      const { rows: [p] } = await c.query(
        "INSERT INTO payments (bill_id, amount, method, reference, paid_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, paid_on",
        [bill.id, fromCents(amount), input.method, input.reference ?? null, user.id],
      );
      const journalId = await postJournal(c, {
        memo: `Payment for bill ${bill.vendor_invoice_no}`, sourceType: "payment", sourceId: p.id, userId: user.id,
        lines: [{ account: ACC.ap, debit: amount }, { account: ACC.bank, credit: amount }],
      });
      const fully = amount === due;
      await c.query("UPDATE vendor_bills SET paid_amount = paid_amount + $2, status = $3 WHERE id = $1", [bill.id, fromCents(amount), fully ? "paid" : "posted"]);
      if (fully) {
        await c.query(
          `UPDATE purchase_orders SET status = 'paid', updated_at = now() WHERE id = $1 AND status = 'billed'
             AND NOT EXISTS (SELECT 1 FROM vendor_bills WHERE po_id = $1 AND status IN ('posted', 'hold'))`,
          [bill.po_id],
        );
      }
      await queueEmail(c, bill.email, `Remittance for ${bill.vendor_invoice_no}`, `Dear ${bill.vendor}, we have paid ${fromCents(amount)} against invoice ${bill.vendor_invoice_no}.`);
      await audit(c, user.id, "payment.post", "payment", p.id, null, { bill_id: bill.id, amount: input.amount, method: input.method });
      return { id: p.id as number, bill_id: bill.id as number, amount: amount / 100, bill_status: fully ? "paid" : "posted", journal_id: journalId };
    }),
  );
}

export async function bills(user: User, p: Page, f: { status?: string } = {}) {
  requirePerm(user, "bill.view");
  const params: unknown[] = [];
  const where = ["TRUE"];
  if (user.branch_id) { params.push(user.branch_id); where.push(`po.branch_id = $${params.length}`); }
  if (f.status) { params.push(f.status.split(",")); where.push(`b.status = ANY($${params.length})`); }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM vendor_bills b JOIN purchase_orders po ON po.id = b.po_id WHERE ${w}`, params);
  const items = await query(
    `SELECT b.id, b.po_id, b.vendor_invoice_no, b.bill_date, b.status, b.hold_reason, v.name AS vendor,
            b.expected_subtotal::float8 AS expected_subtotal, b.subtotal::float8 AS subtotal, b.tax::float8 AS tax,
            b.total::float8 AS total, b.paid_amount::float8 AS paid_amount
       FROM vendor_bills b JOIN purchase_orders po ON po.id = b.po_id JOIN vendors v ON v.id = b.vendor_id
      WHERE ${w} ORDER BY b.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}

export async function payments(user: User, p: Page) {
  requirePerm(user, "bill.view");
  const [{ total }] = await query<{ total: number }>("SELECT COUNT(*)::int AS total FROM payments");
  const items = await query(
    `SELECT p.id, p.bill_id, b.vendor_invoice_no, v.name AS vendor, p.amount::float8 AS amount, p.method, p.reference, p.paid_on, p.paid_by
       FROM payments p JOIN vendor_bills b ON b.id = p.bill_id JOIN vendors v ON v.id = b.vendor_id
      ORDER BY p.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
  );
  return paged(items, total, p);
}

