import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import * as agent from "@/lib/services/agent";

export const GET = handle(async (req) => ({ items: await agent.list(await currentUser(req)) }));

/** Runs the reorder agent and returns its proposal; nothing is created until it is confirmed. */
export const POST = handle(async (req) => Response.json(await agent.proposeReorder(await currentUser(req)), { status: 201 }));
