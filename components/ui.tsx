"use client";

import { useState, type ReactNode } from "react";

const STATUS_STYLE: Record<string, string> = {
  draft: "text-muted", pending_approval: "text-credit", approved: "text-accent", partially_received: "text-accent",
  received: "text-ink", billed: "text-ink", paid: "text-debit", rejected: "text-muted line-through", cancelled: "text-muted line-through",
  confirmed: "text-accent", invoiced: "text-ink", open: "text-credit", posted: "text-ink", hold: "text-credit", reversed: "text-muted line-through",
  proposed: "text-accent", closed: "text-muted", queued: "text-credit", sent: "text-debit", failed: "text-credit",
};

export function Status({ s }: { s: string }) {
  return <span className={`font-sans text-xs font-semibold uppercase tracking-wide ${STATUS_STYLE[s] ?? ""}`}>{s.replace(/_/g, " ")}</span>;
}

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="px-4 py-3 border-r border-rule-dark last:border-r-0">
      <div className="label">{label}</div>
      <div className="num text-xl font-semibold">{value}</div>
      {hint && <div className="font-sans text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="sheet grid grid-cols-2 md:grid-cols-4 [&>*:nth-child(2)]:max-md:border-r-0 [&>*]:max-md:border-b [&>*]:max-md:border-rule-dark">{children}</div>;
}

export function Notice({ msg, kind = "error", onClose }: { msg: string | null; kind?: "error" | "ok"; onClose?: () => void }) {
  if (!msg) return null;
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`font-sans text-sm my-3 px-3 py-2 border-l-4 bg-sheet flex gap-3 ${kind === "error" ? "border-credit text-credit" : "border-debit text-debit"}`}>
      <span className="flex-1">{msg}</span>
      {onClose && <button className="text-muted" onClick={onClose} aria-label="Dismiss">×</button>}
    </div>
  );
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <Notice msg={error} />;
  return <p className="font-sans text-sm text-muted py-6">Loading…</p>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="font-sans text-sm text-muted italic py-4">{children}</p>;
}

/** Wraps a mutation with busy state and a result message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: "error" | "ok" } | null>(null);
  async function run<T>(fn: () => Promise<T>, ok?: string | ((r: T) => string)) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      if (ok) setMsg({ text: typeof ok === "function" ? ok(r) : ok, kind: "ok" });
      return r;
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), kind: "error" });
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  const notice = msg ? <Notice msg={msg.text} kind={msg.kind} onClose={() => setMsg(null)} /> : null;
  return { busy, run, notice, setMsg };
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 bg-ink/30 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="sheet w-full max-w-2xl mt-10 p-5 shadow-lg" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="flex items-baseline justify-between border-b-2 border-ink pb-2 mb-4">
          <h2 className="text-lg italic">{title}</h2>
          <button className="font-sans text-muted text-xl leading-none" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block mb-3">
      <span className="label block mb-1">{label}</span>
      {children}
    </label>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div role="tablist" className="border-b border-rule mb-4 flex flex-wrap">
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className={`tab ${value === k ? "on" : ""}`} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  );
}

/** Horizontal scroll wrapper so wide ledgers stay readable on phones. */
export function Scroll({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto border border-rule-dark">{children}</div>;
}
