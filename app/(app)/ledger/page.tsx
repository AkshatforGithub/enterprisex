"use client";

import { useState } from "react";
import { api, inr, useData, useMe } from "@/components/api";
import { Empty, Loading, Scroll, Status, Tabs, useAction } from "@/components/ui";
import { can } from "@/lib/permissions";

type Account = { code: string; name: string; type: string; debit: number; credit: number; balance: number };
type Entry = { id: number; entry_date: string; period: string; memo: string; source_type: string; source_id: number; reverses_id: number | null; created_by: string; lines: { account: string; name: string; debit: number; credit: number }[] };
type Period = { month: string; status: string; closed_by: string | null; closed_at: string | null; entries: number };
type Tab = "accounts" | "journal" | "periods";

export default function Ledger() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>("accounts");
  const [account, setAccount] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const accounts = useData<{ items: Account[] }>("/api/finance/accounts");
  const journal = useData<{ items: Entry[]; pages: number; total: number }>(`/api/finance/journals?limit=15&page=${page}${account ? `&account=${account}` : ""}`);
  const periods = useData<{ items: Period[] }>("/api/finance/periods");
  const { busy, run, notice } = useAction();
  if (!me) return null;

  async function setStatus(month: string, status: "open" | "closed") {
    if (status === "closed" && !window.confirm(`Close ${month}? Nothing can be posted into it afterwards.`)) return;
    if (await run(() => api("/api/finance/periods", { method: "POST", json: { month, status } }), `${month} is now ${status}`)) periods.reload();
  }
  const nextMonth = (() => { const d = new Date(); d.setMonth(d.getMonth() + 1); return d.toISOString().slice(0, 7); })();

  return (
    <div>
      <h1 className="page mb-4">General ledger</h1>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[["accounts", "Chart of accounts"], ["journal", "Journal"], ["periods", "Periods"]]} />
      {notice}
      {tab === "accounts" && (!accounts.data ? <Loading error={accounts.error} /> : (
        <Scroll><table className="ledger">
          <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="r">Debits</th><th className="r">Credits</th><th className="r">Balance</th></tr></thead>
          <tbody>{accounts.data.items.map((a) => (
            <tr key={a.code} className="cursor-pointer" onClick={() => { setAccount(a.code); setPage(1); setTab("journal"); }}>
              <td className="num">{a.code}</td><td className="text-accent">{a.name}</td><td className="font-sans text-sm capitalize">{a.type}</td>
              <td className="r num">{inr(a.debit)}</td><td className="r num">{inr(a.credit)}</td><td className="r num font-semibold">{inr(a.balance)}</td></tr>
          ))}</tbody>
        </table></Scroll>
      ))}
      {tab === "journal" && (
        <div>
          {account && <p className="font-sans text-sm mb-2">Showing entries touching account <span className="num">{account}</span> · <button className="text-accent underline" onClick={() => setAccount(null)}>show all</button></p>}
          {!journal.data ? <Loading error={journal.error} /> : journal.data.items.length === 0 ? <Empty>No entries.</Empty> : (
            <>
              <Scroll><table className="ledger">
                <thead><tr><th>Entry</th><th>Date</th><th>Particulars</th><th>Account</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead>
                <tbody>{journal.data.items.flatMap((e) => e.lines.map((l, i) => (
                  <tr key={`${e.id}-${i}`} className={i === e.lines.length - 1 ? "[&>td]:border-b-ink/40" : "[&>td]:border-b-transparent"}>
                    <td className="num text-sm">{i === 0 && `JE-${e.id}`}</td>
                    <td className="font-sans text-sm whitespace-nowrap">{i === 0 && new Date(e.entry_date).toLocaleDateString("en-IN")}</td>
                    <td className="text-sm">{i === 0 && <>{e.memo}{e.reverses_id && <span className="font-sans text-xs text-credit"> (reverses JE-{e.reverses_id})</span>}</>}</td>
                    <td className={`text-sm ${l.credit ? "pl-8" : ""}`}><span className="num">{l.account}</span> {l.name}</td>
                    <td className="r num">{l.debit ? inr(l.debit) : ""}</td><td className="r num">{l.credit ? inr(l.credit) : ""}</td>
                  </tr>
                )))}</tbody>
              </table></Scroll>
              <div className="flex items-center gap-3 font-sans text-sm mt-3">
                <button className="btn ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Newer</button>
                <span>Page {page} of {journal.data.pages} · {journal.data.total} entries</span>
                <button className="btn ghost" disabled={page >= journal.data.pages} onClick={() => setPage(page + 1)}>Older →</button>
              </div>
            </>
          )}
        </div>
      )}
      {tab === "periods" && (!periods.data ? <Loading error={periods.error} /> : (
        <>
          <Scroll><table className="ledger">
            <thead><tr><th>Month</th><th>Status</th><th className="r">Entries</th><th>Closed by</th><th></th></tr></thead>
            <tbody>{periods.data.items.map((p) => (
              <tr key={p.month}><td className="num">{p.month}</td><td><Status s={p.status} /></td><td className="r num">{p.entries}</td>
                <td className="font-sans text-sm">{p.closed_by ? `${p.closed_by}, ${new Date(p.closed_at!).toLocaleDateString("en-IN")}` : "—"}</td>
                <td className="r">
                  {p.status === "open" && can(me, "period.manage") && <button className="btn danger" disabled={busy} onClick={() => setStatus(p.month, "closed")}>Close period</button>}
                  {p.status === "closed" && me.role === "admin" && <button className="btn ghost" disabled={busy} onClick={() => setStatus(p.month, "open")}>Reopen</button>}
                </td></tr>
            ))}</tbody>
          </table></Scroll>
          <p className="font-sans text-xs text-muted mt-2">Posting into a closed month is refused for every module. Only the ERP administrator can reopen one. Next month ({nextMonth}) opens automatically on first posting.</p>
        </>
      ))}
    </div>
  );
}
