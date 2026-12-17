"use client";

import { useState } from "react";
import { api, inr, useData } from "@/components/api";
import { Loading, Notice, Scroll, Tabs } from "@/components/ui";

type TB = { rows: { code: string; name: string; type: string; debit: number; credit: number }[]; debit: number; credit: number; balanced: boolean };
type SV = { rows: { sku: string; name: string; warehouse_id: string; qty: number; value: number; avg_cost: number }[]; total: number; gl: number; reconciled: boolean; mismatches: { sku: string; warehouse_id: string }[] };
type Aging = { payables: AgeRow[]; receivables: AgeRow[] };
type AgeRow = { id: number; party: string; ref: string; date: string; due: number; bucket: string };
type Tab = "tb" | "stock" | "aging" | "export";

export default function Reports() {
  const [tab, setTab] = useState<Tab>("tb");
  return (
    <div>
      <h1 className="page mb-4">Reports</h1>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[["tb", "Trial balance"], ["stock", "Stock valuation"], ["aging", "Aging"], ["export", "Export"]]} />
      {tab === "tb" && <TrialBalance />}
      {tab === "stock" && <StockValuation />}
      {tab === "aging" && <AgingReport />}
      {tab === "export" && <Export />}
    </div>
  );
}

function TrialBalance() {
  const { data, error } = useData<TB>("/api/reports/trial-balance");
  if (!data) return <Loading error={error} />;
  return (
    <>
      <Notice msg={data.balanced ? "Debits equal credits. The books balance." : "The trial balance does not balance. Investigate the journal."} kind={data.balanced ? "ok" : "error"} />
      <Scroll><table className="ledger">
        <thead><tr><th>Code</th><th>Account</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead>
        <tbody>{data.rows.map((r) => {
          const net = r.debit - r.credit;
          return <tr key={r.code}><td className="num">{r.code}</td><td>{r.name}</td><td className="r num">{net > 0 ? inr(net) : ""}</td><td className="r num">{net < 0 ? inr(-net) : ""}</td></tr>;
        })}</tbody>
        <tfoot><tr><td colSpan={2}>Totals (gross)</td><td className="r num">{inr(data.debit)}</td><td className="r num">{inr(data.credit)}</td></tr></tfoot>
      </table></Scroll>
    </>
  );
}

function StockValuation() {
  const { data, error } = useData<SV>("/api/reports/stock-valuation");
  if (!data) return <Loading error={error} />;
  return (
    <>
      <Notice kind={data.reconciled ? "ok" : "error"} msg={data.reconciled
        ? `Stock value ${inr(data.total)} matches the Inventory account and the stock ledger.`
        : `Stock value ${inr(data.total)} vs Inventory account ${inr(data.gl)}. Out of line: ${data.mismatches.map((m) => `${m.sku}@${m.warehouse_id}`).join(", ") || "totals only"}.`} />
      <Scroll><table className="ledger">
        <thead><tr><th>Item</th><th>Warehouse</th><th className="r">Qty</th><th className="r">Avg cost</th><th className="r">Value</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={`${r.sku}${r.warehouse_id}`}><td>{r.sku} <span className="font-sans text-xs text-muted">{r.name}</span></td><td className="font-sans text-sm">{r.warehouse_id}</td><td className="r num">{r.qty}</td><td className="r num">{inr(r.avg_cost)}</td><td className="r num">{inr(r.value)}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan={4}>Total</td><td className="r num">{inr(data.total)}</td></tr></tfoot>
      </table></Scroll>
    </>
  );
}

function AgingReport() {
  const { data, error } = useData<Aging>("/api/reports/aging");
  if (!data) return <Loading error={error} />;
  const block = (title: string, rows: AgeRow[]) => {
    const buckets = ["0-30", "31-60", "60+"].map((b) => rows.filter((r) => r.bucket === b).reduce((s, r) => s + r.due, 0));
    return (
      <section>
        <h2 className="section">{title}</h2>
        <Scroll><table className="ledger">
          <thead><tr><th>Party</th><th>Ref</th><th>Date</th><th className="r">0–30 days</th><th className="r">31–60</th><th className="r">60+</th></tr></thead>
          <tbody>{rows.length === 0 ? <tr><td colSpan={6} className="italic text-muted">Nothing outstanding.</td></tr> : rows.map((r) => (
            <tr key={r.id}><td>{r.party}</td><td className="num">{r.ref}</td><td className="font-sans text-sm">{new Date(r.date).toLocaleDateString("en-IN")}</td>
              {["0-30", "31-60", "60+"].map((b) => <td key={b} className="r num">{r.bucket === b ? inr(r.due) : ""}</td>)}</tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={3}>Total</td>{buckets.map((v, i) => <td key={i} className="r num">{inr(v)}</td>)}</tr></tfoot>
        </table></Scroll>
      </section>
    );
  };
  return <>{block("Payables (we owe)", data.payables)}{block("Receivables (owed to us)", data.receivables)}</>;
}

function Export() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function download() {
    setErr(null);
    try {
      const qs = new URLSearchParams({ ...(from && { from }), ...(to && { to }) });
      const csv = await api<string>(`/api/export/journals?${qs}`);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `journals${from ? `-${from}` : ""}${to ? `-to-${to}` : ""}.csv` });
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  return (
    <div className="sheet p-4 max-w-xl">
      <p className="mb-3">Journal export for your accountant or another ledger: one CSV row per journal line with entry, date, period, source document, account, debit, credit and memo.</p>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <label><span className="label block">From</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span className="label block">To</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <button className="btn" onClick={download}>Download CSV</button>
      <Notice msg={err} />
    </div>
  );
}
