import { beforeAll, describe, expect, it } from "vitest";
import { books, page, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as finance from "@/lib/services/finance";
import * as rcv from "@/lib/services/receiving";

beforeAll(resetDb);

const level = async (item: number, wh = "MUM-WH1") =>
  (await query<{ qty: number; value: number }>("SELECT qty, value::float8 AS value FROM stock_levels WHERE item_id = $1 AND warehouse_id = $2", [item, wh]))[0];

describe("goods receipt", () => {
  // seed PO-3: 30 wireless mice @ 900, approved, MUM-WH1, po_line 3
  it("partial receipt posts stock, valuation and journal together", async () => {
    const before = await level(4);
    const r = await rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 3, qty: 10 }] });
    expect(r).toMatchObject({ po_status: "partially_received", value: 9000 });
    const after = await level(4);
    expect(after.qty).toBe(before.qty + 10);
    expect(after.value).toBe(before.value + 9000);
    const b = await books();
    expect(b.diff).toBe(0);
    expect(b.gl).toBe(b.stock);
  });

  it("can't receive more than is open, into another warehouse, or by the wrong role", async () => {
    await rejects(rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 3, qty: 21 }] }), 409, "OVER_RECEIPT");
    await rejects(rcv.receive(users.karan, { po_id: 3, lines: [{ po_line_id: 3, qty: 1 }] }), 403);
    await rejects(rcv.receive(users.asha, { po_id: 3, lines: [{ po_line_id: 3, qty: 1 }] }), 403);
    await rejects(rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 1, qty: 1 }] }), 400);
    await rejects(rcv.receive(users.ravi, { po_id: 2, lines: [{ po_line_id: 2, qty: 1 }] }), 409, "BAD_STATUS");
  });

  it("a failure at the journal step leaves no stock move or receipt behind", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const movesBefore = (await query("SELECT COUNT(*)::int AS n FROM stock_moves"))[0].n;
    const before = await level(4);
    await finance.setPeriodStatus(users.neha, month, "closed");
    await rejects(rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 3, qty: 5 }] }), 409, "PERIOD_CLOSED");
    await finance.setPeriodStatus(users.zoya, month, "open");
    expect((await query("SELECT COUNT(*)::int AS n FROM stock_moves"))[0].n).toBe(movesBefore);
    expect(await level(4)).toEqual(before);
    const [line] = await query<{ received_qty: number }>("SELECT received_qty FROM po_lines WHERE id = 3");
    expect(line.received_qty).toBe(10);
  });

  it("receiving the rest completes the PO; concurrent duplicate receipts can't over-receive", async () => {
    const results = await Promise.allSettled([
      rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 3, qty: 20 }] }),
      rcv.receive(users.ravi, { po_id: 3, lines: [{ po_line_id: 3, qty: 20 }] }),
    ]);
    expect(results.filter((x) => x.status === "fulfilled").length).toBe(1);
    const [line] = await query<{ received_qty: number }>("SELECT received_qty FROM po_lines WHERE id = 3");
    expect(line.received_qty).toBe(30);
  });

  it("reversal compensates stock and journal instead of deleting", async () => {
    const { items } = await rcv.list(users.ravi, page);
    const last = items.find((g) => g.po_id === 3 && g.status === "posted")!;
    const before = await level(4);
    const r = await rcv.reverse(users.ravi, last.id as number, "wrong count");
    expect(r.po_status).toBe("partially_received");
    const after = await level(4);
    expect(before.qty - after.qty).toBe(last.qty);
    await rejects(rcv.reverse(users.ravi, last.id as number), 409, "BAD_STATUS");
    const [j] = await query("SELECT reverses_id FROM journal_entries WHERE source_type = 'gr_reversal' AND source_id = $1", [last.id]);
    expect(j.reverses_id).not.toBeNull();
    const b = await books();
    expect(b.diff).toBe(0);
    expect(b.gl).toBe(b.stock);
  });
});
