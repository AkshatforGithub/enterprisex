import { createGroq } from "@ai-sdk/groq";
import { streamText } from "ai";
import { z } from "zod";
import { query } from "../db";
import { AppError, currentRequestId, log, notFound } from "../errors";
import { INJECTION_PATTERNS, PROMPT_VERSION, SYSTEM_PROMPT, userPrompt } from "../ai/prompts";
import { retrieve, templateAnswer, type Source } from "../ai/retrieval";
import { parse } from "../validate";
import type { User } from "../user";

export const Ask = z.object({ question: z.string().trim().min(2).max(500) });
export const Feedback = z.object({ id: z.number().int().positive(), feedback: z.enum(["up", "down"]), correction: z.string().trim().max(1000).optional() });

const RATE_PER_MINUTE = 10;

export const aiEnabled = () => process.env.AI_ENABLED !== "false";
export const modelName = () => process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const hasKey = () => !!process.env.GROQ_API_KEY;

/** Model factory; tests swap this for a fake stream. */
export const provider = {
  stream(system: string, prompt: string, signal: AbortSignal): AsyncIterable<string> {
    const groq = createGroq({ apiKey: process.env.GROQ_API_KEY });
    const r = streamText({ model: groq(modelName()), system, prompt, maxOutputTokens: 1200, temperature: 0.2, maxRetries: 2, abortSignal: signal,
      providerOptions: { groq: { reasoningEffort: "low" } } });
    return r.textStream;
  },
};

export type Answer = { requestId: number; mode: "llm" | "template" | "blocked"; sources: Source[]; tools: string[]; stream: AsyncIterable<string> };

async function* once(text: string) { yield text; }

/**
 * Grounded Q&A. Order of checks: feature flag, rate limit, input validation, injection screen,
 * scoped retrieval, then the model (or the template answer when there is no key or the model fails).
 */
export async function ask(user: User, raw: unknown, signal?: AbortSignal): Promise<Answer> {
  if (!aiEnabled()) throw new AppError(503, "AI_DISABLED", "The assistant is turned off");
  const { question } = parse(Ask, raw);
  const [{ n }] = await query<{ n: number }>("SELECT COUNT(*)::int AS n FROM ai_requests WHERE user_id = $1 AND created_at > now() - interval '1 minute'", [user.id]);
  if (n >= RATE_PER_MINUTE) throw new AppError(429, "RATE_LIMITED", "Too many questions, wait a minute");

  const started = Date.now();
  const record = async (mode: string, sources: Source[], model: string | null) => {
    const [row] = await query<{ id: number }>(
      "INSERT INTO ai_requests (user_id, prompt_version, model, mode, question_chars, sources, latency_ms, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
      [user.id, PROMPT_VERSION, model, mode, question.length, JSON.stringify(sources.map((s) => s.id)), Date.now() - started, currentRequestId()],
    );
    return row.id;
  };

  if (INJECTION_PATTERNS.some((p) => p.test(question))) {
    const id = await record("blocked", [], null);
    return { requestId: id, mode: "blocked", sources: [], tools: [], stream: once("I can only answer questions about your ERP records, and I can't change rules, approve or pay anything. Please rephrase.") };
  }

  const { tools, sources } = await retrieve(user, question);
  const fallback = templateAnswer(tools, sources);
  if (!hasKey()) {
    const id = await record("template", sources, null);
    return { requestId: id, mode: "template", sources, tools, stream: once(fallback) };
  }

  const id = await record("llm", sources, modelName());
  const timeout = AbortSignal.timeout(20000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const records = sources.map((s) => ({ ...s.data, id: s.id, type: s.type }));
  const upstream = provider.stream(SYSTEM_PROMPT, userPrompt(question, user, records), combined);

  async function* guarded() {
    let sent = false;
    try {
      for await (const chunk of upstream) {
        sent = true;
        yield chunk.replace(/<[^>]*>/g, "").replace(/【/g, "[").replace(/】/g, "]"); // the UI renders text only; strip any markup anyway
      }
      if (!sent) throw new Error("empty response");
    } catch (e) {
      if (signal?.aborted) return;
      log("warn", "assistant model failed", { error: e instanceof Error ? e.message : String(e), ai_request_id: id });
      await query("UPDATE ai_requests SET mode = 'error' WHERE id = $1", [id]);
      yield sent ? "\n\n(The answer was cut off. Records used are listed below.)" : fallback;
    } finally {
      await query("UPDATE ai_requests SET latency_ms = $2 WHERE id = $1", [id, Date.now() - started]).catch(() => {});
    }
  }
  return { requestId: id, mode: "llm", sources, tools, stream: guarded() };
}

export async function feedback(user: User, raw: unknown) {
  const input = parse(Feedback, raw);
  const rows = await query("UPDATE ai_requests SET feedback = $3, correction = $4 WHERE id = $1 AND user_id = $2 RETURNING id", [input.id, user.id, input.feedback, input.correction ?? null]);
  if (!rows.length) throw notFound("Answer not found");
  return { ok: true };
}

export async function stats() {
  const [s] = await query<Record<"total" | "llm" | "template" | "blocked" | "errors" | "thumbs_up" | "thumbs_down" | "p50_ms", number>>(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE mode = 'llm')::int AS llm, COUNT(*) FILTER (WHERE mode = 'template')::int AS template,
            COUNT(*) FILTER (WHERE mode = 'blocked')::int AS blocked, COUNT(*) FILTER (WHERE mode = 'error')::int AS errors,
            COUNT(*) FILTER (WHERE feedback = 'up')::int AS thumbs_up, COUNT(*) FILTER (WHERE feedback = 'down')::int AS thumbs_down,
            COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms), 0)::int AS p50_ms
       FROM ai_requests`,
  );
  return { ...s, enabled: aiEnabled(), model: hasKey() ? modelName() : null, prompt_version: PROMPT_VERSION };
}
