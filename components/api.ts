"use client";

import { useCallback, useEffect, useState } from "react";
import type { Role } from "@/lib/user";

export type DemoUser = { id: string; name: string; title: string; role: Role; branch_id: string | null; warehouse_id: string | null; approval_limit: number };

const KEY = "enterprisex-user";

export function getUser(): DemoUser | null {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
export const setUser = (u: DemoUser | null) => (u ? localStorage.setItem(KEY, JSON.stringify(u)) : localStorage.removeItem(KEY));

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** fetch with the demo user header; throws ApiError with the server's safe message. */
export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const u = getUser();
  if (u) headers.set("x-demo-user", u.id);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  if (init.idempotencyKey) headers.set("idempotency-key", init.idempotencyKey);
  const res = await fetch(path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  if (res.status === 401) {
    setUser(null);
    window.location.assign("/login"); // eslint-disable-line @next/next/no-location-assign-relative-destination -- hard reset after the user is cleared
  }
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "ERROR", data?.error?.message ?? "Request failed");
  return data as T;
}

/** Loads a GET endpoint; reload() refetches. */
export function useData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path)
      .then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading: !data && !error, reload };
}

export const inr = (n: number | string | null | undefined) =>
  n === null || n === undefined ? "—" : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const inr0 = (n: number | string) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
export const day = (d: string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

/** The signed-in demo user, read after mount (localStorage isn't available during SSR). */
export function useMe() {
  const [u, setU] = useState<DemoUser | null>(null);
  useEffect(() => setU(getUser()), []); // eslint-disable-line react-hooks/set-state-in-effect -- read once from localStorage
  return u;
}

export type Master = {
  vendors: { id: number; name: string }[];
  customers: { id: number; name: string }[];
  items: { id: number; sku: string; name: string; unit_price: number; standard_cost: number; tax_rate: number }[];
  warehouses: { id: string; name: string; branch_id: string }[];
};
