import { beforeAll, describe, expect, it } from "vitest";
import { books, page, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as sales from "@/lib/services/sales";

beforeAll(resetDb);

describe("order to cash", () => {
  let soId: number;

  it("sales creates and confirms an order with tax from the item", async () => {
    const r = await sales.create(users.sana, { customer_id: 4, warehouse_id: "MUM-WH1", lines: [{ item_id: 7, qty: 10 }, { item_id: 3, qty: 2 }] });
    expect(r).toMatchObject({ status: "draft", subtotal: 4500 + 9000, tax: 225 + 1620 });
    soId = r.id;
    expect((await sales.confirm(users.sana, soId)).status).toBe("confirmed");
  });

  it("refuses orders beyond available stock, counting other confirmed orders", async () => {
    // MUM monitors: 16 on hand, 3 reserved by seed SO-2
    await rejects(sales.create(users.sana, { customer_id: 1, warehouse_id: "MUM-WH1", confirm: true, lines: [{ item_id: 2, qty: 14 }] }), 409, "INSUFFICIENT_STOCK");
    const ok = await sales.create(users.sana, { customer_id: 1, warehouse_id: "MUM-WH1", confirm: true, lines: [{ item_id: 2, qty: 13 }] });
    expect(ok.status).toBe("confirmed");
    await sales.cancel(users.sana, ok.id);
    await rejects(sales.create(users.sana, { customer_id: 1, warehouse_id: "BLR-WH1", lines: [{ item_id: 2, qty: 1 }] }), 403);
    await rejects(sales.create(users.asha, { customer_id: 1, warehouse_id: "MUM-WH1", lines: [{ item_id: 2, qty: 1 }] }), 403);
  });

  it("shipping moves stock at average cost and posts revenue, tax, AR and COGS together", async () => {
    await rejects(sales.ship(users.karan, soId), 403);
    const r = await sales.ship(users.ravi, soId);
    expect(r.status).toBe("invoiced");
    expect(r.cogs).toBe(10 * 250 + 2 * 3200);
    await rejects(sales.ship(users.ravi, soId), 409, "BAD_STATUS");
    const b = await books();
    expect(b.diff).toBe(0);
    expect(b.gl).toBe(b.stock);
  });

  it("customer receipt is idempotent and closes the order", async () => {
    const so = await sales.get(users.sana, soId);
    const inv = so.invoice!;
    const body = { invoice_id: inv.id, amount: inv.total, method: "bank_transfer" } as const;
    const a = await sales.receive(users.neha, "r-1", body);
    const b = await sales.receive(users.neha, "r-1", body);
    expect(b.result.id).toBe(a.result.id);
    expect(a.result.invoice_status).toBe("paid");
    await rejects(sales.receive(users.neha, "r-2", body), 409, "BAD_STATUS");
    const [o] = await query("SELECT status FROM sales_orders WHERE id = $1", [soId]);
    expect(o.status).toBe("paid");
  });

  it("two shipments racing for the last units: one fails, stock never goes negative", async () => {
    // BLR desks: 2 on hand
    const blr = { ...users.sana, branch_id: "BLR" };
    const a = await sales.create(blr, { customer_id: 2, warehouse_id: "BLR-WH1", lines: [{ item_id: 6, qty: 2 }] });
    const b = await sales.create(blr, { customer_id: 3, warehouse_id: "BLR-WH1", lines: [{ item_id: 6, qty: 2 }] });
    const confirms = await Promise.allSettled([sales.confirm(blr, a.id), sales.confirm(blr, b.id)]);
    expect(confirms.filter((x) => x.status === "fulfilled").length).toBe(1);
    const [lvl] = await query<{ qty: number }>("SELECT qty FROM stock_levels WHERE item_id = 6 AND warehouse_id = 'BLR-WH1'");
    expect(lvl.qty).toBe(2);
    expect((await sales.list(users.sana, page)).items.every((o) => o.branch_id === "MUM")).toBe(true);
    expect((await sales.invoices(users.neha, page)).total).toBeGreaterThan(2);
  });
});
