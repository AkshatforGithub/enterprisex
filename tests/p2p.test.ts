import { beforeAll, describe, expect, it } from "vitest";
import { books, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as finance from "@/lib/services/finance";
import * as pay from "@/lib/services/payables";
import * as po from "@/lib/services/procurement";
import * as rcv from "@/lib/services/receiving";
import * as reports from "@/lib/services/reports";
import * as sales from "@/lib/services/sales";

beforeAll(resetDb);

const balanced = async () => {
  const b = await books();
  expect(b.diff).toBe(0);
  expect(b.gl).toBe(b.stock);
  expect(b.stock).toBe(b.moves);
};

describe("purchase-to-pay and order-to-cash end to end", () => {
  it("runs the whole cycle with books balanced after every step", async () => {
    const order = await po.create(users.asha, { vendor_id: 1, warehouse_id: "MUM-WH1", submit: true, lines: [{ item_id: 1, qty: 4, unit_cost: 50000 }] });
    await po.decide(users.neha, order.id, "approved");
    const line = (await po.get(users.asha, order.id)).lines[0].id as number;

    await rcv.receive(users.ravi, { po_id: order.id, lines: [{ po_line_id: line, qty: 4 }] });
    await balanced();

    // moving average: 10 laptops @ 52000 + 4 @ 50000 = 720000 / 14
    const [lvl] = await query<{ qty: number; value: number }>("SELECT qty, value::float8 AS value FROM stock_levels WHERE item_id = 1 AND warehouse_id = 'MUM-WH1'");
    expect(lvl).toEqual({ qty: 14, value: 720000 });

    const bill = await pay.createBill(users.neha, { po_id: order.id, vendor_invoice_no: "NW-2001", subtotal: 200000 });
    expect(bill.status).toBe("posted");
    await rejects(pay.createBill(users.neha, { po_id: order.id, vendor_invoice_no: "NW-2001", subtotal: 200000 }), 409, "DUPLICATE_INVOICE");
    const paid = await pay.pay(users.neha, "p2p-1", { bill_id: bill.id, amount: bill.total, method: "bank_transfer" });
    expect(paid.result.bill_status).toBe("paid");
    expect((await query("SELECT status FROM purchase_orders WHERE id = $1", [order.id]))[0].status).toBe("paid");
    await balanced();

    const so = await sales.create(users.sana, { customer_id: 1, warehouse_id: "MUM-WH1", confirm: true, lines: [{ item_id: 1, qty: 7 }] });
    const shipped = await sales.ship(users.ravi, so.id);
    expect(shipped.cogs).toBe(360000); // 7/14 of 720000
    await sales.receive(users.neha, "o2c-1", { invoice_id: shipped.invoice_id, amount: so.total, method: "card" });
    await balanced();

    expect((await reports.trialBalance(users.neha)).balanced).toBe(true);
    expect((await reports.stockValuation(users.neha)).reconciled).toBe(true);
  });

  it("a failure at any posting step leaves no partial stock or accounting changes", async () => {
    const order = await po.create(users.asha, { vendor_id: 2, warehouse_id: "MUM-WH1", submit: true, lines: [{ item_id: 8, qty: 50 }] });
    await po.decide(users.arjun, order.id, "approved");
    const line = (await po.get(users.asha, order.id)).lines[0].id as number;
    await rcv.receive(users.ravi, { po_id: order.id, lines: [{ po_line_id: line, qty: 50 }] });

    const count = async () => (await query<{ j: number; m: number; b: number; p: number }>(
      "SELECT (SELECT COUNT(*) FROM journal_entries)::int AS j, (SELECT COUNT(*) FROM stock_moves)::int AS m, (SELECT COUNT(*) FROM vendor_bills)::int AS b, (SELECT COUNT(*) FROM payments)::int AS p",
    ))[0];
    const before = await count();
    const month = new Date().toISOString().slice(0, 7);
    await finance.setPeriodStatus(users.neha, month, "closed");
    await rejects(pay.createBill(users.neha, { po_id: order.id, vendor_invoice_no: "OE-9", subtotal: 14000 }), 409, "PERIOD_CLOSED");
    await rejects(sales.ship(users.ravi, 2), 409, "PERIOD_CLOSED");
    expect(await count()).toEqual(before);
    expect((await query("SELECT billed_qty FROM po_lines WHERE id = $1", [line]))[0].billed_qty).toBe(0);
    expect((await query("SELECT status FROM sales_orders WHERE id = 2"))[0].status).toBe("confirmed");
    await finance.setPeriodStatus(users.zoya, month, "open");

    // once the period reopens the same bill goes through (the invoice number was never consumed)
    expect((await pay.createBill(users.neha, { po_id: order.id, vendor_invoice_no: "OE-9", subtotal: 14000 })).status).toBe("posted");
    await balanced();
  });
});
