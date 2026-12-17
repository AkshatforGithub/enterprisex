import type { PoolClient } from "pg";
import { badRequest, conflict, unprocessable } from "./errors";

/** Reads the Idempotency-Key header; money-moving endpoints require it. */
export function idempotencyKey(req: Request): string {
  const key = req.headers.get("idempotency-key")?.trim();
  if (!key || key.length > 100) throw badRequest("Idempotency-Key header is required (max 100 chars)");
  return key;
}

/**
 * Runs fn once per (scope, key) inside the caller's transaction. A replay with the same body gets the
 * stored response; a replay with a different body is refused. A concurrent duplicate waits on the
 * primary key and then sees the stored response.
 */
export async function once<T>(client: PoolClient, scope: string, key: string, userId: string, request: unknown, fn: () => Promise<T>) {
  const reqJson = JSON.stringify(request);
  const { rows } = await client.query(
    "INSERT INTO idempotency_keys (scope, key, user_id, request) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING key",
    [scope, key, userId, reqJson],
  );
  if (!rows[0]) {
    const { rows: [prev] } = await client.query("SELECT request, response FROM idempotency_keys WHERE scope = $1 AND key = $2", [scope, key]);
    if (JSON.stringify(prev.request) !== JSON.stringify(JSON.parse(reqJson))) throw unprocessable("KEY_REUSED", "This Idempotency-Key was used for a different request");
    if (!prev.response) throw conflict("IN_PROGRESS", "The original request is still running");
    return { replayed: true, result: prev.response as T };
  }
  const result = await fn();
  await client.query("UPDATE idempotency_keys SET response = $3 WHERE scope = $1 AND key = $2", [scope, key, JSON.stringify(result)]);
  return { replayed: false, result };
}
