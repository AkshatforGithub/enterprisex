import { beforeAll, describe, expect, it } from "vitest";
import { books, page, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as pay from "@/lib/services/payables";
import * as po from "@/lib/services/procurement";
import * as rcv from "@/lib/services/receiving";

beforeAll(resetDb);

describe("vendor bills and payments", () => {
  // seed PO-5: 4 chairs @ 9500 received, not billed; chairs are GST 18%
  let billId: number;

  it("matching bill posts GRNI, input tax and AP", async () => {
    const r = await pay.createBill(users.neha, { po_id: 5, vendor_invoice_no: "UF-2201", subtotal: 38000 });
    expect(r).toMatchObject({ status: "posted", tax: 6840, total: 44840 });
    billId = r.id;
    const [p] = await query("SELECT status FROM purchase_orders WHERE id = 5");
    expect(p.status).toBe("billed");
    const [grni] = await query<{ bal: number }>("SELECT SUM(credit - debit)::float8 AS bal FROM journal_lines WHERE account_code = '2100'");
    expect(grni.bal).toBe(0); // everything received is now billed
  });

  it("the same vendor invoice can't be entered twice", async () => {
    await rejects(pay.createBill(users.neha, { po_id: 5, vendor_invoice_no: "uf-2201", subtotal: 38000 }), 409, "DUPLICATE_INVOICE");
    await rejects(pay.createBill(users.sana, { po_id: 5, vendor_invoice_no: "X", subtotal: 1 }), 403);
    await rejects(pay.createBill(users.neha, { po_id: 5, vendor_invoice_no: "", subtotal: 1 }), 400);
  });

  it("a mismatched bill goes on hold and posts nothing until finance accepts it", async () => {
    const created = await po.create(users.asha, { vendor_id: 3, warehouse_id: "MUM-WH1", submit: true, lines: [{ item_id: 7, qty: 100, unit_cost: 250 }] });
    await po.decide(users.arjun, created.id, "approved");
    const detail = await po.get(users.asha, created.id);
    await rcv.receive(users.ravi, { po_id: created.id, lines: [{ po_line_id: detail.lines[0].id as number, qty: 100 }] });
    const entriesBefore = (await query("SELECT COUNT(*)::int AS n FROM journal_entries"))[0].n;
    const held = await pay.createBill(users.neha, { po_id: created.id, vendor_invoice_no: "PH-77", subtotal: 26000 });
    expect(held.status).toBe("hold");
    expect((await query("SELECT COUNT(*)::int AS n FROM journal_entries"))[0].n).toBe(entriesBefore);
    await rejects(pay.pay(users.neha, "k-hold", { bill_id: held.id, amount: 10, method: "card" }), 409, "BAD_STATUS");
    const ok = await pay.resolveHold(users.neha, held.id, "accept");
    expect(ok.status).toBe("posted");
    const [ppv] = await query<{ bal: number }>("SELECT SUM(debit - credit)::float8 AS bal FROM journal_lines WHERE account_code = '5100'");
    expect(ppv.bal).toBe(1000);
  });

  it("a payment replayed with the same key pays once", async () => {
    const body = { bill_id: billId, amount: 20000, method: "bank_transfer", reference: "UTR-1" } as const;
    const a = await pay.pay(users.neha, "key-1", body);
    const b = await pay.pay(users.neha, "key-1", body);
    expect(b.replayed).toBe(true);
    expect(b.result.id).toBe(a.result.id);
    await rejects(pay.pay(users.neha, "key-1", { ...body, amount: 1 }), 422, "KEY_REUSED");
    const [{ n }] = await query("SELECT COUNT(*)::int AS n FROM payments WHERE bill_id = $1", [billId]);
    expect(n).toBe(1);
  });

  it("parallel retries with one key still pay once; overpayment is refused", async () => {
    const body = { bill_id: billId, amount: 24840, method: "bank_transfer" } as const;
    const rs = await Promise.allSettled([pay.pay(users.neha, "key-2", body), pay.pay(users.neha, "key-2", body)]);
    expect(rs.every((r) => r.status === "fulfilled")).toBe(true);
    await rejects(pay.pay(users.neha, "key-3", { bill_id: billId, amount: 1, method: "card" }), 409);
    const [p] = await query("SELECT status FROM purchase_orders WHERE id = 5");
    expect(p.status).toBe("paid");
    const b = await books();
    expect(b.diff).toBe(0);
    expect((await pay.bills(users.neha, page)).items.length).toBeGreaterThan(0);
    expect((await pay.payments(users.neha, page)).total).toBe(3);
  });
});
