import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import * as sales from "@/lib/services/sales";

export const GET = handle(async (req, ctx: RouteContext<"/api/sales/orders/[id]">) => {
  const { id } = await ctx.params;
  return sales.get(await currentUser(req), idParam(id));
});
