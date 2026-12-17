import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam } from "@/lib/validate";
import * as integ from "@/lib/services/integrations";

/** GET /api/integrations/vendor-prices?vendor_id=1 */
export const GET = handle(async (req) => {
  const vendorId = idParam(new URL(req.url).searchParams.get("vendor_id") ?? "");
  return integ.priceCheck(await currentUser(req), vendorId);
});
