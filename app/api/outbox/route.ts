import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { pageParams } from "@/lib/validate";
import * as integ from "@/lib/services/integrations";

export const GET = handle(async (req) => integ.outbox(await currentUser(req), pageParams(new URL(req.url))));

/** Sends the queued emails. */
export const POST = handle(async (req) => integ.dispatchOutbox(await currentUser(req)));
