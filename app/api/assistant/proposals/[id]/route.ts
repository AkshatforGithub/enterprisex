import { z } from "zod";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, idParam, parse } from "@/lib/validate";
import * as agent from "@/lib/services/agent";

const Input = z.object({ decision: z.enum(["approve", "reject"]) });

export const POST = handle(async (req, ctx: RouteContext<"/api/assistant/proposals/[id]">) => {
  const { id } = await ctx.params;
  const user = await currentUser(req);
  return agent.decide(user, idParam(id), parse(Input, await body(req)).decision);
});
