import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, pageParams } from "@/lib/validate";
import * as pay from "@/lib/services/payables";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return pay.bills(await currentUser(req), pageParams(url), { status: url.searchParams.get("status") ?? undefined });
});

export const POST = handle(async (req) => {
  const user = await currentUser(req);
  return Response.json(await pay.createBill(user, await body(req)), { status: 201 });
});
