import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import * as reports from "@/lib/services/reports";

export const GET = handle(async (req) => ({ items: await reports.stock(await currentUser(req)) }));
