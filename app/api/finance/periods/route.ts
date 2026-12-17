import { z } from "zod";
import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body, parse } from "@/lib/validate";
import * as finance from "@/lib/services/finance";

export const GET = handle(async (req) => ({ items: await finance.periods(await currentUser(req)) }));

const Input = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), status: z.enum(["open", "closed"]) });

export const POST = handle(async (req) => {
  const user = await currentUser(req);
  const input = parse(Input, await body(req));
  return finance.setPeriodStatus(user, input.month, input.status);
});
