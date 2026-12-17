import { handle } from "@/lib/errors";
import { idempotencyKey } from "@/lib/idempotency";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import * as sales from "@/lib/services/sales";

/** Customer payment against an invoice. Needs an Idempotency-Key header. */
export const POST = handle(async (req) => {
  const user = await currentUser(req);
  const { replayed, result } = await sales.receive(user, idempotencyKey(req), await body(req));
  return Response.json({ ...result, replayed }, { status: replayed ? 200 : 201 });
});
