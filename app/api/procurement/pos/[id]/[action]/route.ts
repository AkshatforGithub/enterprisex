import { z } from "zod";
import { handle, notFound } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { idParam, parse } from "@/lib/validate";
import * as po from "@/lib/services/procurement";

const Note = z.object({ note: z.string().max(500).optional() });

/** POST /api/procurement/pos/:id/{submit|approve|reject|cancel} */
export const POST = handle(async (req, ctx: RouteContext<"/api/procurement/pos/[id]/[action]">) => {
  const { id, action } = await ctx.params;
  const user = await currentUser(req);
  const poId = idParam(id);
  const { note } = parse(Note, await req.json().catch(() => ({})));
  switch (action) {
    case "submit": return po.submit(user, poId);
    case "approve": return po.decide(user, poId, "approved", note);
    case "reject": return po.decide(user, poId, "rejected", note);
    case "cancel": return po.cancel(user, poId);
    default: throw notFound("Unknown action");
  }
});
