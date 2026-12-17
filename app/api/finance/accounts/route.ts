import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import * as finance from "@/lib/services/finance";

export const GET = handle(async (req) => ({ items: await finance.accounts(await currentUser(req)) }));
