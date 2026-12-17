import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import * as po from "@/lib/services/procurement";

export const GET = handle(async (req, ctx: RouteContext<"/api/procurement/pos/[id]">) => {
  const { id } = await ctx.params;
  return po.get(await currentUser(req), idParam(id));
});
