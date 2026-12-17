import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { pageParams } from "@/lib/validate";
import * as finance from "@/lib/services/finance";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return finance.journals(await currentUser(req), pageParams(url), {
    source_type: url.searchParams.get("source_type") ?? undefined,
    account: url.searchParams.get("account") ?? undefined,
  });
});
