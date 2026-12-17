import { beforeAll, describe, expect, it } from "vitest";
import { books, rejects, resetDb, users } from "./helpers";
import { tx } from "@/lib/db";
import { ACC, postJournal, today } from "@/lib/ledger";
import * as finance from "@/lib/services/finance";

beforeAll(resetDb);

describe("ledger", () => {
  it("seed data balances and inventory GL equals stock valuation", async () => {
    const b = await books();
    expect(b.diff).toBe(0);
    expect(b.gl).toBe(b.stock);
    expect(b.stock).toBe(b.moves);
  });

  it("rejects an unbalanced journal before touching the db", async () => {
    await rejects(tx((c) => postJournal(c, { memo: "bad", sourceType: "test", sourceId: 1, userId: "neha", lines: [{ account: ACC.bank, debit: 100 }, { account: ACC.equity, credit: 50 }] })), 422, "UNBALANCED");
  });

  it("the database trigger also refuses an unbalanced entry", async () => {
    const err = await tx(async (c) => {
      const { rows: [e] } = await c.query("INSERT INTO journal_entries (entry_date, period, memo, source_type, source_id) VALUES (current_date, to_char(current_date, 'YYYY-MM'), 'x', 'raw', 1) RETURNING id");
      await c.query("INSERT INTO journal_lines (entry_id, account_code, debit) VALUES ($1, '1000', 10)", [e.id]);
    }).catch((e) => e);
    expect(String(err.message)).toMatch(/unbalanced/);
  });

  it("a document can only post once", async () => {
    const post = () => tx((c) => postJournal(c, { memo: "once", sourceType: "test", sourceId: 2, userId: "neha", lines: [{ account: ACC.bank, debit: 100 }, { account: ACC.equity, credit: 100 }] }));
    await post();
    await rejects(post(), 409, "ALREADY_POSTED");
  });

  it("posting into a closed period is refused, and only admin can reopen", async () => {
    await rejects(tx((c) => postJournal(c, { date: "2026-10-15", memo: "late", sourceType: "test", sourceId: 3, userId: "neha", lines: [{ account: ACC.bank, debit: 1 }, { account: ACC.equity, credit: 1 }] })), 409, "PERIOD_CLOSED");
    await rejects(finance.setPeriodStatus(users.neha, "2026-10", "open"), 403);
    await rejects(finance.setPeriodStatus(users.sana, "2026-11", "closed"), 403);
    const closed = await finance.setPeriodStatus(users.neha, "2026-11", "closed");
    expect(closed.status).toBe("closed");
    await finance.setPeriodStatus(users.zoya, "2026-11", "open");
  });

  it("account balances and journal listing", async () => {
    const accts = await finance.accounts(users.neha);
    expect(accts.find((a) => a.code === "1200")).toBeTruthy();
    const j = await finance.journals(users.neha, { page: 1, limit: 5, offset: 0 }, { account: "1200" });
    expect(j.items.length).toBeGreaterThan(0);
    await rejects(finance.accounts(users.ravi), 403);
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
