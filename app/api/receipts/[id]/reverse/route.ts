import { z } from "zod";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam, parse } from "@/lib/validate";
import * as rcv from "@/lib/services/receiving";

const Input = z.object({ reason: z.string().max(300).optional() });

export const POST = handle(async (req, ctx: RouteContext<"/api/receipts/[id]/reverse">) => {
  const { id } = await ctx.params;
  const user = await currentUser(req);
  const { reason } = parse(Input, await req.json().catch(() => ({})));
  return rcv.reverse(user, idParam(id), reason);
});
