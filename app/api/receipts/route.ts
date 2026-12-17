import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, pageParams } from "@/lib/validate";
import * as rcv from "@/lib/services/receiving";

export const GET = handle(async (req) => rcv.list(await currentUser(req), pageParams(new URL(req.url))));

export const POST = handle(async (req) => {
  const user = await currentUser(req);
  return Response.json(await rcv.receive(user, await body(req)), { status: 201 });
});
