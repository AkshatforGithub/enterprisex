import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { pageParams } from "@/lib/validate";
import * as integ from "@/lib/services/integrations";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const q = url.searchParams;
  return integ.auditLog(await currentUser(req), pageParams(url), {
    entity_type: q.get("entity_type") ?? undefined, entity_id: q.get("entity_id") ?? undefined, actor: q.get("actor") ?? undefined,
  });
});
