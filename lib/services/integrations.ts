import { query, tx } from "../db";
import { can, requirePerm } from "../access";
import { AppError, forbidden, log, notFound } from "../errors";
import { withRetry } from "../retry";
import { paged, type Page } from "../validate";
import type { User } from "../user";

type Quote = { sku: string; unit_cost: number; lead_days: number };

/**
 * Vendor catalog client. Vendors publish price lists keyed by their catalog id; this client
 * answers from the built-in price feed, with a small delay like a network call.
 */
export const vendorApi = {
  async quotes(catalogId: string, skus: string[]): Promise<Quote[]> {
    await new Promise((r) => setTimeout(r, 30));
    const items = await query<{ sku: string; standard_cost: string }>("SELECT sku, standard_cost FROM items WHERE sku = ANY($1)", [skus]);
    return items.map((i) => {
      const h = [...(catalogId + i.sku)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 1000, 7);
      return { sku: i.sku, unit_cost: Math.round(Number(i.standard_cost) * (0.95 + (h % 11) / 100)), lead_days: 2 + (h % 6) };
    });
  },
};

/** Compares a vendor's current prices with our standard costs (timeout + retries around the vendor call). */
export async function priceCheck(user: User, vendorId: number) {
  if (!can(user, "po.create") && !can(user, "bill.create")) throw forbidden();
  const [vendor] = await query<{ id: number; name: string; catalog_id: string | null }>("SELECT id, name, catalog_id FROM vendors WHERE id = $1", [vendorId]);
  if (!vendor) throw notFound("Vendor not found");
  if (!vendor.catalog_id) throw new AppError(422, "NO_CATALOG", "This vendor has no online catalog");
  const items = await query<{ sku: string; name: string; standard_cost: number }>("SELECT sku, name, standard_cost::float8 AS standard_cost FROM items ORDER BY sku");
  try {
    const quotes = await withRetry(() => vendorApi.quotes(vendor.catalog_id!, items.map((i) => i.sku)), { attempts: 3, timeoutMs: 3000 });
    const bySku = new Map(quotes.map((q) => [q.sku, q]));
    return {
      vendor: vendor.name,
      items: items.map((i) => ({ ...i, vendor_cost: bySku.get(i.sku)?.unit_cost ?? null, lead_days: bySku.get(i.sku)?.lead_days ?? null })),
    };
  } catch (e) {
    log("warn", "vendor catalog unavailable", { vendor_id: vendorId, error: e instanceof Error ? e.message : String(e) });
    throw new AppError(503, "VENDOR_UNAVAILABLE", "The vendor catalog did not answer; try again shortly");
  }
}

export async function outbox(user: User, p: Page) {
  requirePerm(user, "audit.view");
  const [{ total }] = await query<{ total: number }>("SELECT COUNT(*)::int AS total FROM outbox");
  const items = await query(`SELECT id, kind, recipient, subject, body, status, attempts, created_at FROM outbox ORDER BY id DESC LIMIT ${p.limit} OFFSET ${p.offset}`);
  return paged(items, total, p);
}

/** Sends queued emails. Each row is claimed with SKIP LOCKED so two dispatchers never send the same one. */
export async function dispatchOutbox(user: User, send: (m: { recipient: string; subject: string; body: string }) => Promise<void> = async () => {}) {
  requirePerm(user, "audit.view");
  return tx(async (c) => {
    const { rows } = await c.query("SELECT * FROM outbox WHERE status = 'queued' AND attempts < 5 ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED");
    let sent = 0;
    let failed = 0;
    for (const m of rows) {
      try {
        await send(m);
        await c.query("UPDATE outbox SET status = 'sent', attempts = attempts + 1 WHERE id = $1", [m.id]);
        sent++;
      } catch {
        await c.query("UPDATE outbox SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'queued' END WHERE id = $1", [m.id]);
        failed++;
      }
    }
    return { sent, failed };
  });
}

export async function auditLog(user: User, p: Page, f: { entity_type?: string; entity_id?: string; actor?: string } = {}) {
  requirePerm(user, "audit.view");
  const params: unknown[] = [];
  const where: string[] = ["TRUE"];
  for (const k of ["entity_type", "entity_id", "actor"] as const) {
    if (f[k]) { params.push(f[k]); where.push(`a.${k} = $${params.length}`); }
  }
  const w = where.join(" AND ");
  const [{ total }] = await query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM audit_log a WHERE ${w}`, params);
  const items = await query(
    `SELECT a.id, a.actor, u.name AS actor_name, a.action, a.entity_type, a.entity_id, a.before, a.after, a.request_id, a.at
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor WHERE ${w} ORDER BY a.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(items, total, p);
}
