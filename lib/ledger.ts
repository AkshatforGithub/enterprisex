import type { PoolClient } from "pg";
import { conflict, unprocessable } from "./errors";
import { fromCents } from "./money";

export type JournalLine = { account: string; debit?: number; credit?: number }; // amounts in cents

export const today = () => new Date().toISOString().slice(0, 10);

/**
 * Posts one balanced journal entry inside the caller's transaction.
 * Rejects a closed period, an unbalanced entry, or a document that already posted.
 */
export async function postJournal(
  client: PoolClient,
  e: { date?: string; memo: string; sourceType: string; sourceId: number; userId: string; lines: JournalLine[]; reversesId?: number },
) {
  const date = e.date ?? today();
  const period = date.slice(0, 7);
  const lines = e.lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
  const dr = lines.reduce((s, l) => s + (l.debit ?? 0), 0);
  const cr = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
  if (dr !== cr || dr === 0) throw unprocessable("UNBALANCED", `Journal does not balance (debit ${fromCents(dr)}, credit ${fromCents(cr)})`);
  if (lines.some((l) => (l.debit ?? 0) < 0 || (l.credit ?? 0) < 0)) throw unprocessable("NEGATIVE_LINE", "Journal lines can't be negative");

  await client.query("INSERT INTO periods (month) VALUES ($1) ON CONFLICT DO NOTHING", [period]);
  const { rows: [p] } = await client.query("SELECT status FROM periods WHERE month = $1 FOR SHARE", [period]);
  if (p.status === "closed") throw conflict("PERIOD_CLOSED", `Period ${period} is closed for posting`);

  const { rows } = await client.query(
    `INSERT INTO journal_entries (entry_date, period, memo, source_type, source_id, created_by, reverses_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (source_type, source_id) DO NOTHING RETURNING id`,
    [date, period, e.memo, e.sourceType, e.sourceId, e.userId, e.reversesId ?? null],
  );
  if (!rows[0]) throw conflict("ALREADY_POSTED", `${e.sourceType} ${e.sourceId} is already posted`);
  const entryId: number = rows[0].id;
  for (const l of lines) {
    await client.query("INSERT INTO journal_lines (entry_id, account_code, debit, credit) VALUES ($1, $2, $3, $4)", [
      entryId, l.account, fromCents(l.debit ?? 0), fromCents(l.credit ?? 0),
    ]);
  }
  return entryId;
}

export const ACC = {
  bank: "1000",
  ar: "1100",
  inventory: "1200",
  inputTax: "1300",
  ap: "2000",
  grni: "2100",
  outputTax: "2200",
  equity: "3000",
  revenue: "4000",
  cogs: "5000",
  ppv: "5100",
} as const;
