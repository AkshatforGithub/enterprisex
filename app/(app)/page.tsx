"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, getUser, inr, inr0, useData, type DemoUser } from "@/components/api";
import { Empty, Kpi, KpiRow, Loading, Scroll, Status, useAction } from "@/components/ui";
import { can } from "@/lib/permissions";

type Row = Record<string, unknown> & { id: number; status: string };
type Pipeline = { purchase: { status: string; count: number; value: number }[]; sales: { status: string; count: number; value: number }[] };
type Paged = { items: Row[] };

const sum = (rows: Pipeline["purchase"] | undefined, statuses: string[]) => (rows ?? []).filter((r) => statuses.includes(r.status));

export default function Desk() {
  const [user, setU] = useState<DemoUser | null>(null);
  useEffect(() => setU(getUser()), []); // eslint-disable-line react-hooks/set-state-in-effect -- read once from localStorage
  const pipe = useData<Pipeline>("/api/reports/pipeline");
  if (!user) return null;

  const pendingPO = sum(pipe.data?.purchase, ["pending_approval"]);
  const toReceive = sum(pipe.data?.purchase, ["approved", "partially_received"]);
  const toShip = sum(pipe.data?.sales, ["confirmed"]);
  const invoiced = sum(pipe.data?.sales, ["invoiced"]);
  const agg = (r: Pipeline["purchase"]) => ({ n: r.reduce((s, x) => s + x.count, 0), v: r.reduce((s, x) => s + x.value, 0) });

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <h1 className="page">Good day, {user.name.split(" ")[0]}</h1>
        <span className="label">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
      </div>
      {!pipe.data ? <Loading error={pipe.error} /> : (
        <KpiRow>
          <Kpi label="Awaiting approval" value={agg(pendingPO).n} hint={inr0(agg(pendingPO).v)} />
          <Kpi label="Awaiting goods" value={agg(toReceive).n} hint={inr0(agg(toReceive).v)} />
          <Kpi label="Orders to ship" value={agg(toShip).n} hint={inr0(agg(toShip).v)} />
          <Kpi label="Invoiced, unpaid" value={agg(invoiced).n} hint={inr0(agg(invoiced).v)} />
        </KpiRow>
      )}
      {can(user, "po.approve") && <Approvals user={user} onChange={pipe.reload} />}
      {user.role === "warehouse" && <WarehouseQueue />}
      {user.role === "procurement" && <MyPOs />}
      {user.role === "sales" && <SalesQueue />}
      {user.role === "finance" && <FinanceQueue />}
      {user.role === "admin" && <AdminDesk />}
    </div>
  );
}

function Approvals({ user, onChange }: { user: DemoUser; onChange: () => void }) {
  const { data, error, reload } = useData<Paged>("/api/procurement/pos?status=pending_approval");
  const { busy, run, notice } = useAction();
  async function decide(id: number, action: "approve" | "reject") {
    const note = action === "reject" ? window.prompt("Reason for rejecting?") ?? undefined : undefined;
    const r = await run(() => api(`/api/procurement/pos/${id}/${action}`, { method: "POST", json: { note } }), `PO-${id} ${action === "approve" ? "approved" : "rejected"}`);
    if (r) { reload(); onChange(); }
  }
  return (
    <section>
      <h2 className="section">Waiting for your approval <span className="font-sans text-xs not-italic text-muted">limit {inr0(user.approval_limit)}</span></h2>
      {notice}
      {!data ? <Loading error={error} /> : data.items.length === 0 ? <Empty>Nothing to approve.</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>PO</th><th>Vendor</th><th>Raised by</th><th>Branch</th><th className="r">Amount</th><th></th></tr></thead>
            <tbody>
              {data.items.map((p) => {
                const over = Number(p.subtotal) > user.approval_limit;
                const mine = p.created_by === user.id;
                return (
                  <tr key={p.id}>
                    <td className="num"><Link className="text-accent hover:underline" href={`/purchasing?po=${p.id}`}>PO-{p.id}</Link></td>
                    <td>{String(p.vendor)}</td><td>{String(p.created_by_name)}</td><td>{String(p.branch_id)}</td>
                    <td className="r num">{inr(p.subtotal as number)}</td>
                    <td className="r whitespace-nowrap">
                      {over ? <span className="font-sans text-xs text-credit">above your limit</span> : mine ? <span className="font-sans text-xs text-muted">your own PO</span> : (
                        <>
                          <button className="btn mr-2" disabled={busy} onClick={() => decide(p.id, "approve")}>Approve</button>
                          <button className="btn danger" disabled={busy} onClick={() => decide(p.id, "reject")}>Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Scroll>
      )}
    </section>
  );
}

function SimpleList({ title, path, cols, empty, link }: { title: string; path: string; cols: [string, (r: Row) => React.ReactNode, boolean?][]; empty: string; link: string }) {
  const { data, error } = useData<Paged>(path);
  return (
    <section>
      <h2 className="section">{title} <Link href={link} className="font-sans text-xs not-italic text-accent hover:underline">open →</Link></h2>
      {!data ? <Loading error={error} /> : data.items.length === 0 ? <Empty>{empty}</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr>{cols.map(([h, , r]) => <th key={h} className={r ? "r" : ""}>{h}</th>)}</tr></thead>
            <tbody>{data.items.slice(0, 8).map((row) => <tr key={row.id}>{cols.map(([h, f, r]) => <td key={h} className={r ? "r num" : ""}>{f(row)}</td>)}</tr>)}</tbody>
          </table>
        </Scroll>
      )}
    </section>
  );
}

const poCols: [string, (r: Row) => React.ReactNode, boolean?][] = [
  ["PO", (r) => <span className="num">PO-{r.id}</span>], ["Vendor", (r) => String(r.vendor)], ["Status", (r) => <Status s={r.status} />],
  ["Received", (r) => `${r.received_qty} / ${r.qty}`, true], ["Amount", (r) => inr(r.subtotal as number), true],
];
const soCols: [string, (r: Row) => React.ReactNode, boolean?][] = [
  ["SO", (r) => <span className="num">SO-{r.id}</span>], ["Customer", (r) => String(r.customer)], ["Items", (r) => <span className="font-sans text-sm">{String(r.summary)}</span>],
  ["Status", (r) => <Status s={r.status} />], ["Total", (r) => inr(r.total as number), true],
];

const WarehouseQueue = () => (
  <>
    <SimpleList title="Goods to receive" path="/api/procurement/pos?status=approved,partially_received" cols={poCols} empty="No deliveries expected." link="/receiving" />
    <SimpleList title="Orders to ship" path="/api/sales/orders?status=confirmed" cols={soCols} empty="Nothing to ship." link="/sales" />
  </>
);
const MyPOs = () => <SimpleList title="Recent purchase orders" path="/api/procurement/pos" cols={poCols} empty="No purchase orders yet." link="/purchasing" />;
const SalesQueue = () => <SimpleList title="Recent sales orders" path="/api/sales/orders" cols={soCols} empty="No orders yet." link="/sales" />;
const FinanceQueue = () => (
  <>
    <SimpleList title="Received, waiting for the vendor bill" path="/api/procurement/pos?status=received,partially_received" cols={poCols} empty="Nothing to bill." link="/payables" />
    <SimpleList title="Bills to pay or resolve" path="/api/bills?status=posted,hold" empty="No open bills." link="/payables" cols={[
      ["Bill", (r) => <span className="num">{String(r.vendor_invoice_no)}</span>], ["Vendor", (r) => String(r.vendor)], ["Status", (r) => <Status s={r.status} />],
      ["Due", (r) => inr(Number(r.total) - Number(r.paid_amount)), true],
    ]} />
    <SimpleList title="Customer invoices open" path="/api/sales/invoices?status=open" empty="All invoices are paid." link="/payables" cols={[
      ["Invoice", (r) => <span className="num">INV-{r.id}</span>], ["Customer", (r) => String(r.customer)], ["Due", (r) => inr(Number(r.total) - Number(r.paid_amount)), true],
    ]} />
  </>
);
const AdminDesk = () => (
  <SimpleList title="Latest activity" path="/api/audit?limit=8" empty="No activity yet." link="/admin" cols={[
    ["When", (r) => <span className="font-sans text-sm">{new Date(String(r.at)).toLocaleString("en-IN")}</span>], ["Who", (r) => String(r.actor_name ?? r.actor)],
    ["Action", (r) => <span className="num text-sm">{String(r.action)}</span>], ["Record", (r) => <span className="num text-sm">{String(r.entity_type)} {String(r.entity_id)}</span>],
  ]} />
);
