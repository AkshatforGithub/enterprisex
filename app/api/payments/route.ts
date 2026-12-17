import { handle } from "@/lib/errors";
import { idempotencyKey } from "@/lib/idempotency";
import { currentUser } from "@/lib/user";
import { body, pageParams } from "@/lib/validate";
import * as pay from "@/lib/services/payables";

export const GET = handle(async (req) => pay.payments(await currentUser(req), pageParams(new URL(req.url))));

/** Needs an Idempotency-Key header; a replay returns the first result with replayed: true. */
export const POST = handle(async (req) => {
  const user = await currentUser(req);
  const { replayed, result } = await pay.pay(user, idempotencyKey(req), await body(req));
  return Response.json({ ...result, replayed }, { status: replayed ? 200 : 201 });
});
