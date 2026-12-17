import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import type { User } from "@/lib/user";

dotenv.config({ path: [".env.local", ".env"], quiet: true });
export const hasDb = !!process.env.DATABASE_URL;

export async function resetDb() {
  const { pool } = await import("@/lib/db");
  for (const file of ["db/schema.sql", "db/seed.sql"]) await pool.query(readFileSync(file, "utf8"));
}

const u = (id: string, name: string, role: User["role"], department_id: string, manager_id: string | null): User => ({ id, name, role, department_id, manager_id });
export const users = {
  rohan: u("rohan", "Rohan Mehta", "employee", "eng", "anita"),
  priya: u("priya", "Priya Menon", "employee", "eng", "anita"),
  dev: u("dev", "Dev Malhotra", "employee", "eng", "anita"),
  leo: u("leo", "Leo Fernandes", "employee", "ops", "farhan"),
  tara: u("tara", "Tara Singh", "employee", "ops", "farhan"),
  omar: u("omar", "Omar Siddiqui", "employee", "ops", "farhan"),
  isha: u("isha", "Isha Gupta", "employee", "eng", "anita"),
  anita: u("anita", "Anita Desai", "manager", "eng", "vikram"),
  farhan: u("farhan", "Farhan Ali", "manager", "ops", "vikram"),
  meera: u("meera", "Meera Iyer", "hr", "people", "vikram"),
  kabir: u("kabir", "Kabir Shah", "payroll", "people", "meera"),
  vikram: u("vikram", "Vikram Rao", "admin", "people", null),
};

export const url = (path: string) => new URL(`http://test${path}`);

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
