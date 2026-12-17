import { z } from "zod";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam, parse } from "@/lib/validate";
import * as pay from "@/lib/services/payables";

const Input = z.object({ decision: z.enum(["accept", "reject"]) });

export const POST = handle(async (req, ctx: RouteContext<"/api/bills/[id]/resolve">) => {
  const { id } = await ctx.params;
  const user = await currentUser(req);
  return pay.resolveHold(user, idParam(id), parse(Input, await body(req)).decision);
});
