import { query } from "@/lib/db";
import { handle } from "@/lib/errors";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const started = Date.now();
  try {
    await query("SELECT 1");
    return { status: "ok", db: "ok", db_ms: Date.now() - started };
  } catch {
    return Response.json({ status: "degraded", db: "down" }, { status: 503 });
  }
});
