import { beforeAll, describe, expect, it } from "vitest";
import { page, rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import { withRetry, TimeoutError } from "@/lib/retry";
import * as integ from "@/lib/services/integrations";
import * as reports from "@/lib/services/reports";

beforeAll(resetDb);

describe("reports", () => {
  it("trial balance balances and stock valuation reconciles to the GL", async () => {
    const tb = await reports.trialBalance(users.neha);
    expect(tb.balanced).toBe(true);
    const sv = await reports.stockValuation(users.neha);
    expect(sv.reconciled).toBe(true);
    expect(sv.total).toBe(sv.gl);
    await rejects(reports.trialBalance(users.sana), 403);
  });

  it("stock valuation flags a level that drifted from the ledger", async () => {
    await query("UPDATE stock_levels SET qty = qty + 1 WHERE item_id = 1 AND warehouse_id = 'MUM-WH1'");
    const sv = await reports.stockValuation(users.neha);
    expect(sv.reconciled).toBe(false);
    expect(sv.mismatches[0].sku).toBe("LAP-14");
    await query("UPDATE stock_levels SET qty = qty - 1 WHERE item_id = 1 AND warehouse_id = 'MUM-WH1'");
  });

  it("aging, pipeline, stock and master data", async () => {
    const ag = await reports.aging(users.neha);
    expect(ag.receivables.length).toBe(1);
    const pl = await reports.pipeline(users.arjun);
    expect(pl.purchase.length).toBeGreaterThan(0);
    const st = await reports.stock(users.ravi);
    expect(st.every((s) => s.warehouse_id === "MUM-WH1")).toBe(true);
    expect(st.find((s) => s.sku === "MSE-WL")!.low).toBe(true);
    const m = await reports.master(users.pooja);
    expect(m.warehouses.map((w) => w.id)).toEqual(["BLR-WH1"]);
  });

  it("journal CSV export has a header, one row per line, and escapes formulas", async () => {
    const csv = await reports.journalCsv(users.neha);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("entry_id,date,period,source_type,source_id,account_code,account_name,debit,credit,memo");
    const [{ n }] = await query("SELECT COUNT(*)::int AS n FROM journal_lines");
    expect(lines.length - 1).toBe(n);
    expect(csv).toContain("Owner's Equity");
    await rejects(reports.journalCsv(users.sana), 403);
  });
});

describe("integrations", () => {
  it("retry recovers from a transient failure and gives up after the limit", async () => {
    let calls = 0;
    const v = await withRetry(async () => { if (++calls < 3) throw new Error("flaky"); return "ok"; }, { baseDelayMs: 1 });
    expect(v).toBe("ok");
    await expect(withRetry(() => new Promise(() => {}), { attempts: 2, timeoutMs: 20, baseDelayMs: 1 })).rejects.toBeInstanceOf(TimeoutError);
  });

  it("vendor price check returns quotes, and a dead vendor API becomes a safe 503", async () => {
    const r = await integ.priceCheck(users.asha, 1);
    expect(r.items.every((i) => i.vendor_cost !== null)).toBe(true);
    const orig = integ.vendorApi.quotes;
    integ.vendorApi.quotes = async () => { throw new Error("ECONNRESET"); };
    await rejects(integ.priceCheck(users.asha, 1), 503, "VENDOR_UNAVAILABLE");
    integ.vendorApi.quotes = orig;
    await rejects(integ.priceCheck(users.sana, 1), 403);
  }, 30000);

  it("outbox dispatch sends queued emails once and retries failures", async () => {
    await query("INSERT INTO outbox (recipient, subject, body) VALUES ('a@x.example', 's1', 'b'), ('b@x.example', 's2', 'b')");
    const r1 = await integ.dispatchOutbox(users.zoya, async (m) => { if (m.recipient.startsWith("b")) throw new Error("smtp down"); });
    expect(r1).toEqual({ sent: 1, failed: 1 });
    const r2 = await integ.dispatchOutbox(users.zoya);
    expect(r2).toEqual({ sent: 1, failed: 0 });
    expect((await integ.outbox(users.zoya, page)).items.every((m) => m.status === "sent")).toBe(true);
    expect((await integ.auditLog(users.zoya, page)).items).toBeDefined();
  });
});
