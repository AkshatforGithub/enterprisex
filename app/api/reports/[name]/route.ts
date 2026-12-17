import { handle, notFound } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import * as reports from "@/lib/services/reports";

/** GET /api/reports/{trial-balance|stock-valuation|aging|pipeline} */
export const GET = handle(async (req, ctx: RouteContext<"/api/reports/[name]">) => {
  const { name } = await ctx.params;
  const user = await currentUser(req);
  switch (name) {
    case "trial-balance": return reports.trialBalance(user);
    case "stock-valuation": return reports.stockValuation(user);
    case "aging": return reports.aging(user);
    case "pipeline": return reports.pipeline(user);
    default: throw notFound("Unknown report");
  }
});
