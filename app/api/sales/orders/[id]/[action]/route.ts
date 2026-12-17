import { handle, notFound } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import * as sales from "@/lib/services/sales";

/** POST /api/sales/orders/:id/{confirm|ship|cancel} */
export const POST = handle(async (req, ctx: RouteContext<"/api/sales/orders/[id]/[action]">) => {
  const { id, action } = await ctx.params;
  const user = await currentUser(req);
  const soId = idParam(id);
  switch (action) {
    case "confirm": return sales.confirm(user, soId);
    case "ship": return sales.ship(user, soId);
    case "cancel": return sales.cancel(user, soId);
    default: throw notFound("Unknown action");
  }
});
