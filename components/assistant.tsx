"use client";

import { useRef, useState } from "react";
import { api, inr0, type DemoUser } from "./api";
import { Notice } from "./ui";

type Source = { id: string; type: string; label: string };
type Turn = { q: string; a: string; mode?: string; sources: Source[]; requestId?: number; done: boolean; feedback?: "up" | "down"; error?: string };
type Proposal = {
  id: number; status: string; rationale: string;
  steps: { step: string; detail: string }[];
  pos: { vendor: string; warehouse_id: string; total: number; lines: { sku: string; qty: number; unit_cost: number }[] }[];
};

const SUGGESTIONS: Record<string, string[]> = {
  manager: ["Which purchase orders are waiting for my approval?", "What is running low in stock?"],
  procurement: ["What is running low in stock?", "Which purchase orders are pending?"],
  warehouse: ["Which orders should I ship?", "What is running low in stock?"],
  sales: ["Which orders are ready to ship?", "Which customer invoices are unpaid?"],
  finance: ["Which vendor bills are due?", "What is our bank balance?"],
  admin: ["Which purchase orders are pending?", "Which invoices are unpaid?"],
};

export function Assistant({ user }: { user: DemoUser }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [agentMsg, setAgentMsg] = useState<{ text: string; kind: "ok" | "error" } | null>(null);
  const abort = useRef<AbortController | null>(null);

  const update = (i: number, patch: Partial<Turn>) => setTurns((t) => t.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    const idx = turns.length;
    setTurns((t) => [...t, { q: question, a: "", sources: [], done: false }]);
    setQ("");
    setBusy(true);
    abort.current = new AbortController();
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json", "x-demo-user": user.id },
        body: JSON.stringify({ question }),
        signal: abort.current.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        update(idx, { done: true, error: err?.error?.message ?? "The assistant is unavailable right now. Everything else keeps working." });
        return;
      }
      const sources: Source[] = JSON.parse(decodeURIComponent(res.headers.get("x-ai-sources") ?? "%5B%5D"));
      update(idx, { sources, mode: res.headers.get("x-ai-mode") ?? undefined, requestId: Number(res.headers.get("x-ai-request-id")) });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
        update(idx, { a: text });
      }
      update(idx, { done: true });
    } catch (e) {
      update(idx, { done: true, error: (e as Error).name === "AbortError" ? "Stopped." : "Network error, try again." });
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }

  async function feedback(i: number, kind: "up" | "down") {
    const t = turns[i];
    if (!t.requestId) return;
    let correction: string | undefined;
    if (kind === "down") correction = window.prompt("What should the answer have said? (optional)") ?? undefined;
    await api("/api/assistant/feedback", { method: "POST", json: { id: t.requestId, feedback: kind, correction: correction || undefined } }).catch(() => {});
    update(i, { feedback: kind });
  }

  async function draftReorder() {
    setAgentMsg(null);
    setBusy(true);
    try {
      const p = await api<Proposal>("/api/assistant/proposals", { method: "POST" });
      setProposal(p);
      if (!p.pos.length) setAgentMsg({ text: p.rationale, kind: "ok" });
    } catch (e) {
      setAgentMsg({ text: (e as Error).message, kind: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision: "approve" | "reject") {
    if (!proposal) return;
    setBusy(true);
    try {
      const r = await api<{ created: number[] }>(`/api/assistant/proposals/${proposal.id}`, { method: "POST", json: { decision } });
      setAgentMsg({
        text: decision === "approve" ? `Created ${r.created.map((id) => `PO-${id}`).join(", ")}; they now wait for manager approval.` : "Proposal discarded.",
        kind: "ok",
      });
      setProposal(null);
    } catch (e) {
      setAgentMsg({ text: (e as Error).message, kind: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button className="btn fixed bottom-4 right-4 z-30 shadow-md !px-4 !py-2" onClick={() => setOpen(true)} aria-label="Open assistant">
        Ask the ledger
      </button>
    );
  }

  return (
    <aside aria-label="Assistant" className="fixed z-30 bottom-0 right-0 md:bottom-4 md:right-4 w-full md:w-[420px] h-[80vh] md:h-[600px] sheet shadow-xl flex flex-col">
      <div className="flex items-baseline justify-between px-4 py-2 border-b-2 border-ink">
        <h2 className="italic text-lg">Assistant</h2>
        <span className="font-sans text-xs text-muted">reads only what your role can see</span>
        <button className="font-sans text-xl text-muted" onClick={() => setOpen(false)} aria-label="Close assistant">×</button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4" aria-live="polite">
        {turns.length === 0 && (
          <div className="font-sans text-sm">
            <p className="text-muted mb-2">Ask about approvals, stock, orders, bills or balances. Answers cite the records they use.</p>
            {(SUGGESTIONS[user.role] ?? []).map((s) => (
              <button key={s} className="block text-left text-accent hover:underline mb-1" onClick={() => ask(s)}>{s}</button>
            ))}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i}>
            <p className="font-sans text-sm font-semibold">{t.q}</p>
            {t.error ? <Notice msg={t.error} /> : (
              <>
                <p className="whitespace-pre-wrap text-[15px] mt-1">{t.a || (t.done ? "" : "…")}</p>
                {t.sources.length > 0 && (
                  <details className="mt-2 font-sans text-xs">
                    <summary className="cursor-pointer text-muted">Records used ({t.sources.length})</summary>
                    <ul className="mt-1 space-y-0.5">{t.sources.map((s) => <li key={s.id}><span className="num">[{s.id}]</span> {s.label}</li>)}</ul>
                  </details>
                )}
                {t.done && t.requestId ? (
                  <div className="mt-1 flex gap-3 items-center font-sans text-xs text-muted">
                    <span>{t.mode === "llm" ? "Generated answer, check the cited records" : t.mode === "blocked" ? "Request refused" : "Listed straight from records"}</span>
                    {t.feedback ? <span>Thanks for the feedback</span> : (
                      <>
                        <button onClick={() => feedback(i, "up")} aria-label="Helpful">👍</button>
                        <button onClick={() => feedback(i, "down")} aria-label="Not helpful, correct it">👎</button>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ))}

        {proposal && proposal.pos.length > 0 && (
          <div className="border border-accent p-3 font-sans text-sm">
            <div className="label mb-1">Reorder proposal #{proposal.id} — needs your confirmation</div>
            <ol className="text-xs text-muted list-decimal ml-4 mb-2">{proposal.steps.map((s, i) => <li key={i}>{s.detail}</li>)}</ol>
            {proposal.pos.map((p, i) => (
              <div key={i} className="mb-2">
                <div className="font-semibold">{p.vendor} → {p.warehouse_id} <span className="num">{inr0(p.total)}</span></div>
                <div className="text-xs">{p.lines.map((l) => `${l.sku} × ${l.qty} @ ${inr0(l.unit_cost)}`).join(", ")}</div>
              </div>
            ))}
            <div className="flex gap-2 mt-2">
              <button className="btn" disabled={busy} onClick={() => decide("approve")}>Create these POs</button>
              <button className="btn ghost" disabled={busy} onClick={() => decide("reject")}>Discard</button>
            </div>
          </div>
        )}
        {agentMsg && <Notice msg={agentMsg.text} kind={agentMsg.kind} onClose={() => setAgentMsg(null)} />}
      </div>

      <form className="border-t border-rule p-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        <label className="sr-only" htmlFor="ask">Question</label>
        <input id="ask" className="input" value={q} maxLength={500} placeholder="Ask about your records…" onChange={(e) => setQ(e.target.value)} />
        {busy && abort.current ? (
          <button type="button" className="btn danger" onClick={() => abort.current?.abort()}>Stop</button>
        ) : (
          <button className="btn" disabled={busy || !q.trim()}>Ask</button>
        )}
      </form>
      {user.role === "procurement" && (
        <div className="px-3 pb-3 -mt-1">
          <button className="btn ghost w-full" disabled={busy} onClick={draftReorder}>Draft reorder for low stock</button>
        </div>
      )}
    </aside>
  );
}
