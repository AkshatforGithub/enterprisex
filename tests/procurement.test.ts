import { beforeAll, describe, expect, it } from "vitest";
import { page, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as po from "@/lib/services/procurement";

beforeAll(resetDb);

describe("purchase orders and approvals", () => {
  let id: number;

  it("procurement creates and submits a PO priced from standard cost", async () => {
    const r = await po.create(users.asha, { vendor_id: 1, warehouse_id: "MUM-WH1", lines: [{ item_id: 1, qty: 1 }, { item_id: 7, qty: 10, unit_cost: 240 }] });
    expect(r.subtotal).toBe(52000 + 2400);
    id = r.id;
    expect((await po.submit(users.asha, id)).status).toBe("pending_approval");
    await rejects(po.submit(users.asha, id), 409, "BAD_STATUS");
  });

  it("validates input and scope", async () => {
    await rejects(po.create(users.asha, { vendor_id: 1, warehouse_id: "MUM-WH1", lines: [] }), 400);
    await rejects(po.create(users.asha, { vendor_id: 1, warehouse_id: "MUM-WH1", lines: [{ item_id: 1, qty: -2 }] }), 400);
    await rejects(po.create(users.asha, { vendor_id: 1, warehouse_id: "BLR-WH1", lines: [{ item_id: 1, qty: 1 }] }), 403);
    await rejects(po.create(users.sana, { vendor_id: 1, warehouse_id: "MUM-WH1", lines: [{ item_id: 1, qty: 1 }] }), 403);
    await rejects(po.create(users.asha, { vendor_id: 99, warehouse_id: "MUM-WH1", lines: [{ item_id: 1, qty: 1 }] }), 400);
  });

  it("another branch's manager can't approve, and over-limit approval is refused", async () => {
    await rejects(po.decide(users.vikas, id, "approved"), 403);
    const big = await po.create(users.asha, { vendor_id: 1, warehouse_id: "MUM-WH1", submit: true, lines: [{ item_id: 1, qty: 3 }] });
    const err = await rejects(po.decide(users.arjun, big.id, "approved"), 403);
    expect(err.message).toMatch(/approval limit/);
    expect((await po.decide(users.neha, big.id, "approved")).status).toBe("approved");
  });

  it("manager approves within limit; the approval and vendor email are recorded", async () => {
    expect((await po.decide(users.arjun, id, "approved", "ok")).status).toBe("approved");
    const [a] = await query("SELECT user_id, limit_used::float8 AS limit_used FROM approvals WHERE entity_id = $1 AND entity_type = 'purchase_order'", [id]);
    expect(a).toMatchObject({ user_id: "arjun", limit_used: 100000 });
    const mail = await query("SELECT recipient FROM outbox WHERE subject = $1", [`Purchase order PO-${id}`]);
    expect(mail.length).toBe(1);
    await rejects(po.decide(users.arjun, id, "approved"), 409, "BAD_STATUS");
  });

  it("two approvers racing: exactly one wins", async () => {
    const r = await po.create(users.asha, { vendor_id: 2, warehouse_id: "MUM-WH1", submit: true, lines: [{ item_id: 8, qty: 10 }] });
    const results = await Promise.allSettled([po.decide(users.arjun, r.id, "approved"), po.decide(users.neha, r.id, "rejected")]);
    expect(results.filter((x) => x.status === "fulfilled").length).toBe(1);
  });

  it("lists are scoped to the branch", async () => {
    const blr = await po.list(users.vikas, page);
    expect(blr.items.every((p) => p.branch_id === "BLR")).toBe(true);
    const all = await po.list(users.neha, page, { status: "pending_approval" });
    expect(all.items.length).toBeGreaterThan(0);
    await rejects(po.get(users.pooja, id), 403);
    const detail = await po.get(users.asha, id);
    expect(detail.lines.length).toBe(2);
    expect(detail.approvals.length).toBe(1);
  });
});
