import type { PoolClient } from "pg";
import { currentRequestId } from "./errors";

export async function audit(
  client: PoolClient,
  actor: string | null,
  action: string,
  entityType: string,
  entityId: string | number,
  before: unknown = null,
  after: unknown = null,
) {
  await client.query(
    "INSERT INTO audit_log (actor, action, entity_type, entity_id, before, after, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [actor, action, entityType, String(entityId), before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), currentRequestId()],
  );
}
