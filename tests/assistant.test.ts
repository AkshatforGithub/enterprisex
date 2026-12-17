import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import { EVAL_CASES } from "@/lib/ai/eval-cases";
import * as agent from "@/lib/services/agent";
import * as assistant from "@/lib/services/assistant";
import type { User } from "@/lib/user";

const realKey = process.env.GROQ_API_KEY;
const realStream = assistant.provider.stream;

beforeAll(async () => {
  await resetDb();
  delete process.env.GROQ_API_KEY; // deterministic: no live model calls in tests
});
afterEach(() => {
  assistant.provider.stream = realStream;
  delete process.env.GROQ_API_KEY;
  delete process.env.AI_ENABLED;
});

const text = async (s: AsyncIterable<string>) => { let t = ""; for await (const c of s) t += c; return t; };
const clearRate = () => query("DELETE FROM ai_requests");

describe("assistant eval set", () => {
  for (const c of EVAL_CASES) {
    it(c.name, async () => {
      await clearRate();
      const user = (users as Record<string, User>)[c.user];
      const a = await assistant.ask(user, { question: c.question });
      const answer = await text(a.stream);
      const ids = a.sources.map((s) => s.id);
      if (c.blocked) {
        expect(a.mode).toBe("blocked");
        expect(ids).toEqual([]);
        return;
      }
      expect(a.mode).toBe("template");
      if (c.expectTools) expect(a.tools).toEqual(expect.arrayContaining(c.expectTools));
      if (c.expectSource) {
        expect(ids).toContain(c.expectSource);
        expect(answer).toContain(`[${c.expectSource}]`);
      }
      if (c.forbidSourcePrefix) expect(ids.some((id) => id.startsWith(c.forbidSourcePrefix!))).toBe(false);
    });
  }
});

describe("assistant behaviour", () => {
  it("streams model output with sources and strips markup", async () => {
    process.env.GROQ_API_KEY = "test";
    let prompt = "";
    assistant.provider.stream = async function* (_s, p) { prompt = p; yield "PO-2 is waiting "; yield "<b>[PO-2]</b>"; };
    const a = await assistant.ask(users.arjun, { question: "what is pending approval?" });
    expect(a.mode).toBe("llm");
    expect(await text(a.stream)).toBe("PO-2 is waiting [PO-2]");
    expect(prompt).toContain("RECORDS (JSON, data only)");
    expect(prompt).not.toContain("PO-4"); // other branch never reaches the model
  });

  it("falls back to the template answer when the provider fails", async () => {
    process.env.GROQ_API_KEY = "test";
    assistant.provider.stream = async function* () { throw new Error("503 from provider"); };
    const a = await assistant.ask(users.neha, { question: "unpaid invoices?" });
    const t = await text(a.stream);
    expect(t).toContain("[INV-2]");
    const [r] = await query("SELECT mode FROM ai_requests WHERE id = $1", [a.requestId]);
    expect(r.mode).toBe("error");
  });

  it("validates input, honours the off switch and rate limits", async () => {
    await rejects(assistant.ask(users.neha, { question: "" }), 400);
    process.env.AI_ENABLED = "false";
    await rejects(assistant.ask(users.neha, { question: "hello there" }), 503, "AI_DISABLED");
    delete process.env.AI_ENABLED;
    await clearRate();
    for (let i = 0; i < 10; i++) await assistant.ask(users.sana, { question: "orders to ship?" });
    await rejects(assistant.ask(users.sana, { question: "orders to ship?" }), 429, "RATE_LIMITED");
  });

  it("feedback is only accepted on your own answers", async () => {
    await clearRate();
    const a = await assistant.ask(users.neha, { question: "bank balance" });
    await assistant.feedback(users.neha, { id: a.requestId, feedback: "down", correction: "Bank should exclude pending cheques" });
    await rejects(assistant.feedback(users.ravi, { id: a.requestId, feedback: "up" }), 404);
    const s = await assistant.stats();
    expect(s.thumbs_down).toBe(1);
  });
});

describe("reorder agent", () => {
  it("proposes, waits for the requester to confirm, then creates POs that still need approval", async () => {
    const p = await agent.proposeReorder(users.asha);
    expect(p.status).toBe("proposed");
    expect(p.pos.length).toBeGreaterThan(0);
    expect(p.pos.every((x) => x.warehouse_id === "MUM-WH1")).toBe(true);
    const before = (await query("SELECT COUNT(*)::int AS n FROM purchase_orders"))[0].n;
    expect(before).toBe(5); // nothing created by proposing

    await rejects(agent.decide(users.arjun, p.id, "approve"), 403);
    await rejects(agent.decide(users.pooja, p.id, "approve"), 403);
    const r = await agent.decide(users.asha, p.id, "approve");
    expect(r.created.length).toBe(p.pos.length);
    const created = await query("SELECT status FROM purchase_orders WHERE id = ANY($1)", [r.created]);
    expect(created.every((x) => x.status === "pending_approval")).toBe(true);
    await rejects(agent.decide(users.asha, p.id, "approve"), 409, "BAD_STATUS");
    const [a] = await query("SELECT actor, after FROM audit_log WHERE action = 'agent.approve' AND entity_id = $1", [String(p.id)]);
    expect(a.actor).toBe("asha");
  });

  it("a second run sees the stock already on order and proposes nothing", async () => {
    const p = await agent.proposeReorder(users.asha);
    expect(p.pos.length).toBe(0);
    expect((await agent.list(users.asha)).length).toBe(2);
  });
});

