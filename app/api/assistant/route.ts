import { handle } from "@/lib/errors";
import { currentUser } from "@/lib/user";
import { body } from "@/lib/validate";
import * as assistant from "@/lib/services/assistant";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  await currentUser(req);
  return assistant.stats();
});

/**
 * Streams the answer as plain text. Metadata travels in headers:
 * x-ai-request-id (for feedback), x-ai-mode (llm | template | blocked) and x-ai-sources (URI-encoded JSON).
 */
export const POST = handle(async (req) => {
  const user = await currentUser(req);
  const a = await assistant.ask(user, await body(req), req.signal);
  const enc = new TextEncoder();
  const iterator = a.stream[Symbol.asyncIterator]();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(enc.encode(value));
    },
    async cancel() {
      await iterator.return?.();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-ai-request-id": String(a.requestId),
      "x-ai-mode": a.mode,
      "x-ai-sources": encodeURIComponent(JSON.stringify(a.sources.map((s) => ({ id: s.id, type: s.type, label: s.label })))),
    },
  });
});
