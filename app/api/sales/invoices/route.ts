import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { pageParams } from "@/lib/validate";
import * as sales from "@/lib/services/sales";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return sales.invoices(await currentUser(req), pageParams(url), { status: url.searchParams.get("status") ?? undefined });
});
