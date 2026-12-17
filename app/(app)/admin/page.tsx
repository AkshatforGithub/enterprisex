"use client";

import { useState } from "react";
import { api, useData } from "@/components/api";
import { Empty, Kpi, KpiRow, Loading, Scroll, Status, Tabs, useAction } from "@/components/ui";

type Audit = { id: number; actor: string | null; actor_name: string | null; action: string; entity_type: string; entity_id: string; before: unknown; after: unknown; request_id: string | null; at: string };
type Mail = { id: number; recipient: string; subject: string; status: string; attempts: number; created_at: string };
type Stats = { total: number; llm: number; template: number; blocked: number; errors: number; thumbs_up: number; thumbs_down: number; p50_ms: number; enabled: boolean; model: string | null; prompt_version: string };
type Tab = "audit" | "outbox" | "assistant";

export default function Admin() {
  const [tab, setTab] = useState<Tab>("audit");
  const [entity, setEntity] = useState("");
  const [page, setPage] = useState(1);
  const audit = useData<{ items: Audit[]; pages: number }>(`/api/audit?limit=25&page=${page}${entity ? `&entity_type=${entity}` : ""}`);
  const outbox = useData<{ items: Mail[] }>("/api/outbox?limit=50");
  const stats = useData<Stats>("/api/assistant");
  const { busy, run, notice } = useAction();

  return (
    <div>
      <h1 className="page mb-4">Audit & operations</h1>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[["audit", "Audit trail"], ["outbox", "Email outbox"], ["assistant", "Assistant usage"]]} />
      {notice}
      {tab === "audit" && (
        <>
          <label className="font-sans text-sm flex items-center gap-2 mb-3">Record type
            <select className="input !w-52" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {["purchase_order", "goods_receipt", "vendor_bill", "payment", "sales_order", "receipt", "period", "agent_proposal"].map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}
            </select>
          </label>
          {!audit.data ? <Loading error={audit.error} /> : audit.data.items.length === 0 ? <Empty>No activity.</Empty> : (
            <>
              <Scroll><table className="ledger">
                <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Change</th></tr></thead>
                <tbody>{audit.data.items.map((a) => (
                  <tr key={a.id}>
                    <td className="font-sans text-sm whitespace-nowrap">{new Date(a.at).toLocaleString("en-IN")}</td>
                    <td>{a.actor_name ?? a.actor ?? "system"}</td><td className="num text-sm">{a.action}</td>
                    <td className="num text-sm whitespace-nowrap">{a.entity_type} #{a.entity_id}</td>
                    <td className="font-mono text-xs max-w-md break-all text-muted">{a.after ? JSON.stringify(a.after).slice(0, 160) : ""}</td>
                  </tr>
                ))}</tbody>
              </table></Scroll>
              <div className="flex gap-3 items-center font-sans text-sm mt-3">
                <button className="btn ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Newer</button>
                <span>Page {page} of {audit.data.pages}</span>
                <button className="btn ghost" disabled={page >= audit.data.pages} onClick={() => setPage(page + 1)}>Older →</button>
              </div>
            </>
          )}
        </>
      )}
      {tab === "outbox" && (
        <>
          <button className="btn mb-3" disabled={busy} onClick={async () => { if (await run(() => api<{ sent: number; failed: number }>("/api/outbox", { method: "POST" }), (r) => `Sent ${r.sent}, failed ${r.failed}`)) outbox.reload(); }}>Send queued emails</button>
          {!outbox.data ? <Loading error={outbox.error} /> : outbox.data.items.length === 0 ? <Empty>No emails.</Empty> : (
            <Scroll><table className="ledger">
              <thead><tr><th>Queued</th><th>To</th><th>Subject</th><th>Status</th><th className="r">Attempts</th></tr></thead>
              <tbody>{outbox.data.items.map((m) => (
                <tr key={m.id}><td className="font-sans text-sm whitespace-nowrap">{new Date(m.created_at).toLocaleString("en-IN")}</td><td className="font-sans text-sm">{m.recipient}</td><td>{m.subject}</td><td><Status s={m.status} /></td><td className="r num">{m.attempts}</td></tr>
              ))}</tbody>
            </table></Scroll>
          )}
        </>
      )}
      {tab === "assistant" && (!stats.data ? <Loading error={stats.error} /> : (
        <>
          <KpiRow>
            <Kpi label="Questions" value={stats.data.total} hint={`${stats.data.llm} generated · ${stats.data.template} from records`} />
            <Kpi label="Refused" value={stats.data.blocked} hint="injection / out of scope" />
            <Kpi label="Model errors" value={stats.data.errors} hint="fell back to records" />
            <Kpi label="Feedback" value={`${stats.data.thumbs_up} / ${stats.data.thumbs_down}`} hint={`👍 / 👎 · median ${stats.data.p50_ms} ms`} />
          </KpiRow>
          <p className="font-sans text-sm text-muted mt-3">Status: {stats.data.enabled ? "on" : "off"} · model {stats.data.model ?? "none (answers list records directly)"} · prompt {stats.data.prompt_version}</p>
        </>
      ))}
    </div>
  );
}
