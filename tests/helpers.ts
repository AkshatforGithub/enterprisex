import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import type { User } from "@/lib/user";

dotenv.config({ path: [".env.local", ".env"], quiet: true });

export async function resetDb() {
  const { pool } = await import("@/lib/db");
  for (const file of ["db/schema.sql", "db/seed.sql"]) await pool.query(readFileSync(file, "utf8"));
}

const u = (id: string, name: string, role: User["role"], branch_id: string | null, warehouse_id: string | null, approval_limit = 0): User =>
  ({ id, name, role, branch_id, warehouse_id, approval_limit });
export const users = {
  asha: u("asha", "Asha Kapoor", "procurement", "MUM", null),
  pooja: u("pooja", "Pooja Reddy", "procurement", "BLR", null),
  ravi: u("ravi", "Ravi Kumar", "warehouse", "MUM", "MUM-WH1"),
  karan: u("karan", "Karan Das", "warehouse", "BLR", "BLR-WH1"),
  sana: u("sana", "Sana Sheikh", "sales", "MUM", null),
  arjun: u("arjun", "Arjun Nair", "manager", "MUM", null, 100000),
  vikas: u("vikas", "Vikas Menon", "manager", "BLR", null, 50000),
  neha: u("neha", "Neha Joshi", "finance", null, null, 500000),
  zoya: u("zoya", "Zoya Khan", "admin", null, null),
};

export const page = { page: 1, limit: 50, offset: 0 };

/** Expect a promise to reject with an AppError of this status (and code). */
export async function rejects(p: Promise<unknown>, status: number, code?: string) {
  try {
    await p;
  } catch (e) {
    const err = e as { status?: number; code?: string; message: string };
    if (err.status !== status || (code && err.code !== code)) throw new Error(`expected ${status} ${code ?? ""}, got ${err.status} ${err.code}: ${err.message}`);
    return err;
  }
  throw new Error(`expected ${status} ${code ?? ""}, but it succeeded`);
}

/** Sum of all debits minus credits (must be 0) and inventory GL vs. stock valuation. */
export async function books() {
  const { query } = await import("@/lib/db");
  const [r] = await query<{ diff: number; gl: number; stock: number; moves: number }>(
    `SELECT (SELECT COALESCE(SUM(debit - credit), 0) FROM journal_lines)::float8 AS diff,
            (SELECT COALESCE(SUM(debit - credit), 0) FROM journal_lines WHERE account_code = '1200')::float8 AS gl,
            (SELECT COALESCE(SUM(value), 0) FROM stock_levels)::float8 AS stock,
            (SELECT COALESCE(SUM(value), 0) FROM stock_moves)::float8 AS moves`,
  );
  return r;
}
