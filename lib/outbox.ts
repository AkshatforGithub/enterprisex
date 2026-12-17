import type { PoolClient } from "pg";

/** Emails are written in the same transaction as the change, so a rollback never sends one. */
export async function queueEmail(client: PoolClient, recipient: string, subject: string, body: string) {
  await client.query("INSERT INTO outbox (recipient, subject, body) VALUES ($1, $2, $3)", [recipient, subject, body]);
}
