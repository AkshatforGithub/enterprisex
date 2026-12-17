import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import * as assistant from "@/lib/services/assistant";

export const POST = handle(async (req) => assistant.feedback(await currentUser(req), await body(req)));
