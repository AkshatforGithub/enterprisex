"use client";

import { useEffect, useState } from "react";
import { api, inr, inr0, useData, useMe, type DemoUser, type Master } from "@/components/api";
import { LineEditor, lineTotal, type Line } from "@/components/lines";
import { Empty, Field, Loading, Modal, Scroll, Status, Tabs, useAction } from "@/components/ui";
import { can } from "@/lib/permissions";

type PO = { id: number; status: string; vendor: string; branch_id: string; warehouse_id: string; subtotal: number; created_by: string; created_by_name: string; qty: number; received_qty: number; created_at: string };
type Filter = "all" | "draft" | "pending_approval" | "approved,partially_received" | "received,billed" | "paid";

export default function Purchasing() {
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [prices, setPrices] = useState(false);
  const list = useData<{ items: PO[]; total: number }>(`/api/procurement/pos?limit=100${filter === "all" ? "" : `&status=${filter}`}`);

  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("po"));
    if (id) setOpen(id); // eslint-disable-line react-hooks/set-state-in-effect -- deep link from the desk
  }, []);
  if (!me) return null;

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-3 mb-4">
        <h1 className="page flex-1">Purchasing</h1>
        {(can(me, "po.create") || can(me, "bill.create")) && <button className="btn ghost" onClick={() => setPrices(true)}>Vendor price check</button>}
        {can(me, "po.create") && <button className="btn" onClick={() => setCreating(true)}>New purchase order</button>}
      </div>
      <Tabs<Filter> value={filter} onChange={setFilter} tabs={[["all", "All"], ["draft", "Drafts"], ["pending_approval", "Awaiting approval"], ["approved,partially_received", "Awaiting goods"], ["received,billed", "Received / billed"], ["paid", "Paid"]]} />
      {!list.data ? <Loading error={list.error} /> : list.data.items.length === 0 ? <Empty>No purchase orders here.</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>PO</th><th>Date</th><th>Vendor</th><th>Warehouse</th><th>Raised by</th><th>Status</th><th className="r">Received</th><th className="r">Amount</th></tr></thead>
            <tbody>
              {list.data.items.map((p) => (
                <tr key={p.id} className="cursor-pointer" onClick={() => setOpen(p.id)}>
                  <td className="num"><button className="text-accent hover:underline">PO-{p.id}</button></td>
                  <td className="font-sans text-sm whitespace-nowrap">{new Date(p.created_at).toLocaleDateString("en-IN")}</td>
                  <td>{p.vendor}</td><td className="font-sans text-sm">{p.warehouse_id}</td><td>{p.created_by_name}</td>
                  <td><Status s={p.status} /></td>
                  <td className="r num">{p.received_qty}/{p.qty}</td>
                  <td className="r num">{inr(p.subtotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
      {open && <PODetail id={open} me={me} onClose={() => setOpen(null)} onChange={list.reload} />}
      {creating && <NewPO onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); list.reload(); setOpen(id); }} />}
      {prices && <PriceCheck onClose={() => setPrices(false)} />}
    </div>
  );
}

type Detail = PO & {
  notes: string | null; vendor_email: string; approved_by: string | null;
  lines: { id: number; sku: string; name: string; qty: number; unit_cost: number; received_qty: number; billed_qty: number }[];
  receipts: { id: number; status: string; received_by: string; received_on: string; qty: number }[];
  bills: { id: number; vendor_invoice_no: string; status: string; total: number; paid_amount: number; hold_reason: string | null }[];
  approvals: { name: string; decision: string; amount: number; limit_used: number; note: string | null; created_at: string }[];
};

function PODetail({ id, me, onClose, onChange }: { id: number; me: DemoUser; onClose: () => void; onChange: () => void }) {
  const { data, error, reload } = useData<Detail>(`/api/procurement/pos/${id}`);
  const { busy, run, notice } = useAction();
  async function act(action: string) {
    const note = action === "reject" ? window.prompt("Reason for rejecting?") ?? undefined : undefined;
    const r = await run(() => api(`/api/procurement/pos/${id}/${action}`, { method: "POST", json: { note } }), `Done: ${action}`);
    if (r) { reload(); onChange(); }
  }
  return (
    <Modal title={`Purchase order PO-${id}`} onClose={onClose}>
      {!data ? <Loading error={error} /> : (
        <div>
          <div className="grid grid-cols-2 gap-2 font-sans text-sm mb-3">
            <div><span className="label block">Vendor</span>{data.vendor}</div>
            <div><span className="label block">Status</span><Status s={data.status} /></div>
            <div><span className="label block">Deliver to</span>{data.warehouse_id}</div>
            <div><span className="label block">Raised by</span>{data.created_by}</div>
          </div>
          {data.notes && <p className="font-sans text-sm italic mb-3 border-l-2 border-rule-dark pl-2">{data.notes}</p>}
          <Scroll>
            <table className="ledger">
              <thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Received</th><th className="r">Billed</th><th className="r">Unit cost</th><th className="r">Amount</th></tr></thead>
              <tbody>{data.lines.map((l) => (
                <tr key={l.id}><td>{l.sku} <span className="font-sans text-xs text-muted">{l.name}</span></td><td className="r num">{l.qty}</td><td className="r num">{l.received_qty}</td><td className="r num">{l.billed_qty}</td><td className="r num">{inr(l.unit_cost)}</td><td className="r num">{inr(l.qty * l.unit_cost)}</td></tr>
              ))}</tbody>
              <tfoot><tr><td colSpan={5}>Total</td><td className="r num">{inr(data.subtotal)}</td></tr></tfoot>
            </table>
          </Scroll>
          {data.approvals.length > 0 && <History title="Approvals" rows={data.approvals.map((a) => `${a.name} ${a.decision} ${inr0(a.amount)} (limit ${inr0(a.limit_used)})${a.note ? ` — ${a.note}` : ""}`)} />}
          {data.receipts.length > 0 && <History title="Goods receipts" rows={data.receipts.map((g) => `GR-${g.id}: ${g.qty} units by ${g.received_by} on ${new Date(g.received_on).toLocaleDateString("en-IN")} (${g.status})`)} />}
          {data.bills.length > 0 && <History title="Vendor bills" rows={data.bills.map((b) => `${b.vendor_invoice_no}: ${inr(b.total)} ${b.status}${b.hold_reason ? ` — ${b.hold_reason}` : ""}`)} />}
          {notice}
          <div className="flex flex-wrap gap-2 mt-4">
            {data.status === "draft" && data.created_by === me.id && <button className="btn" disabled={busy} onClick={() => act("submit")}>Submit for approval</button>}
            {data.status === "pending_approval" && can(me, "po.approve") && data.created_by !== me.id && (
              <>
                <button className="btn" disabled={busy || data.subtotal > me.approval_limit} onClick={() => act("approve")}>Approve</button>
                <button className="btn danger" disabled={busy} onClick={() => act("reject")}>Reject</button>
                {data.subtotal > me.approval_limit && <span className="font-sans text-xs text-credit self-center">Above your limit of {inr0(me.approval_limit)}</span>}
              </>
            )}
            {["draft", "pending_approval", "approved"].includes(data.status) && can(me, "po.create") && <button className="btn ghost" disabled={busy} onClick={() => act("cancel")}>Cancel PO</button>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function History({ title, rows }: { title: string; rows: string[] }) {
  return (
    <div className="mt-3">
      <div className="label">{title}</div>
      <ul className="font-sans text-sm">{rows.map((r, i) => <li key={i}>{r}</li>)}</ul>
    </div>
  );
}

function NewPO({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const { data, error } = useData<Master>("/api/master");
  return (
    <Modal title="New purchase order" onClose={onClose}>
      {!data ? <Loading error={error} /> : <NewPOForm data={data} onDone={onDone} />}
    </Modal>
  );
}

function NewPOForm({ data, onDone }: { data: Master; onDone: (id: number) => void }) {
  const [vendor, setVendor] = useState(data.vendors[0]?.id ?? 1);
  const [wh, setWh] = useState(data.warehouses[0]?.id ?? "");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([{ item_id: data.items[0].id, qty: 1, price: String(data.items[0].standard_cost) }]);
  const { busy, run, notice } = useAction();

  async function save(submit: boolean) {
    const r = await run(() => api<{ id: number }>("/api/procurement/pos", {
      method: "POST",
      json: { vendor_id: vendor, warehouse_id: wh, notes: notes || undefined, submit, lines: lines.map((l) => ({ item_id: l.item_id, qty: l.qty, unit_cost: Number(l.price) })) },
    }));
    if (r) onDone(r.id);
  }

  return (
        <form onSubmit={(e) => { e.preventDefault(); save(true); }}>
          <div className="grid sm:grid-cols-2 gap-x-4">
            <Field label="Vendor"><select className="input" value={vendor} onChange={(e) => setVendor(Number(e.target.value))}>{data.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
            <Field label="Deliver to"><select className="input" value={wh} onChange={(e) => setWh(e.target.value)}>{data.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
          </div>
          <LineEditor items={data.items} lines={lines} setLines={setLines} priceLabel="Unit cost" priceOf={(i) => i.standard_cost} />
          <Field label="Notes"><input className="input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <div className="flex items-center justify-between border-t-[3px] border-double border-ink pt-3">
            <span>Total <span className="num font-semibold">{inr(lineTotal(lines))}</span></span>
            <span className="flex gap-2">
              <button type="button" className="btn ghost" disabled={busy} onClick={() => save(false)}>Save draft</button>
              <button className="btn" disabled={busy}>Submit for approval</button>
            </span>
          </div>
          {notice}
        </form>
  );
}

function PriceCheck({ onClose }: { onClose: () => void }) {
  const master = useData<Master>("/api/master");
  const [vendor, setVendor] = useState(1);
  const q = useData<{ vendor: string; items: { sku: string; name: string; standard_cost: number; vendor_cost: number | null; lead_days: number | null }[] }>(`/api/integrations/vendor-prices?vendor_id=${vendor}`);
  return (
    <Modal title="Vendor price check" onClose={onClose}>
      <Field label="Vendor">
        <select className="input" value={vendor} onChange={(e) => setVendor(Number(e.target.value))}>{master.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
      </Field>
      {!q.data ? <Loading error={q.error} /> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>Item</th><th className="r">Our cost</th><th className="r">Vendor price</th><th className="r">Diff</th><th className="r">Lead time</th></tr></thead>
            <tbody>{q.data.items.map((i) => {
              const d = i.vendor_cost === null ? null : i.vendor_cost - i.standard_cost;
              return (
                <tr key={i.sku}><td>{i.sku} <span className="font-sans text-xs text-muted">{i.name}</span></td><td className="r num">{inr0(i.standard_cost)}</td><td className="r num">{i.vendor_cost === null ? "—" : inr0(i.vendor_cost)}</td>
                  <td className={`r num ${d && d > 0 ? "text-credit" : "text-debit"}`}>{d === null ? "—" : `${d > 0 ? "+" : ""}${inr0(d)}`}</td><td className="r num">{i.lead_days ?? "—"} d</td></tr>
              );
            })}</tbody>
          </table>
        </Scroll>
      )}
    </Modal>
  );
}
