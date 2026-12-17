"use client";

import { useState } from "react";
import { api, inr, useData, useMe, type Master } from "@/components/api";
import { LineEditor, type Line } from "@/components/lines";
import { Empty, Field, Loading, Modal, Scroll, Status, Tabs, useAction } from "@/components/ui";
import { can } from "@/lib/permissions";

type SO = { id: number; status: string; customer: string; warehouse_id: string; subtotal: number; tax: number; total: number; summary: string; invoice_id: number | null; created_at: string };
type Filter = "all" | "draft" | "confirmed" | "invoiced" | "paid";

export default function Sales() {
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const list = useData<{ items: SO[] }>(`/api/sales/orders?limit=100${filter === "all" ? "" : `&status=${filter}`}`);
  const { busy, run, notice } = useAction();
  if (!me) return null;

  async function act(id: number, action: "confirm" | "ship" | "cancel") {
    const ok = { confirm: `SO-${id} confirmed, stock reserved`, ship: `SO-${id} shipped and invoiced`, cancel: `SO-${id} cancelled` }[action];
    if (await run(() => api(`/api/sales/orders/${id}/${action}`, { method: "POST" }), ok)) list.reload();
  }

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-3 mb-4">
        <h1 className="page flex-1">Sales orders</h1>
        {can(me, "so.create") && <button className="btn" onClick={() => setCreating(true)}>New order</button>}
      </div>
      <Tabs<Filter> value={filter} onChange={setFilter} tabs={[["all", "All"], ["draft", "Drafts"], ["confirmed", "To ship"], ["invoiced", "Invoiced"], ["paid", "Paid"]]} />
      {notice}
      {!list.data ? <Loading error={list.error} /> : list.data.items.length === 0 ? <Empty>No orders here.</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>SO</th><th>Date</th><th>Customer</th><th>Items</th><th>From</th><th>Status</th><th className="r">Tax</th><th className="r">Total</th><th></th></tr></thead>
            <tbody>{list.data.items.map((o) => (
              <tr key={o.id}>
                <td className="num">SO-{o.id}</td>
                <td className="font-sans text-sm whitespace-nowrap">{new Date(o.created_at).toLocaleDateString("en-IN")}</td>
                <td>{o.customer}</td><td className="font-sans text-sm">{o.summary}</td><td className="font-sans text-sm">{o.warehouse_id}</td>
                <td><Status s={o.status} />{o.invoice_id && <div className="num text-xs text-muted">INV-{o.invoice_id}</div>}</td>
                <td className="r num">{inr(o.tax)}</td><td className="r num">{inr(o.total)}</td>
                <td className="r whitespace-nowrap">
                  {o.status === "draft" && can(me, "so.create") && <button className="btn mr-2" disabled={busy} onClick={() => act(o.id, "confirm")}>Confirm</button>}
                  {o.status === "confirmed" && can(me, "so.ship") && <button className="btn mr-2" disabled={busy} onClick={() => act(o.id, "ship")}>Ship & invoice</button>}
                  {["draft", "confirmed"].includes(o.status) && can(me, "so.create") && <button className="btn ghost" disabled={busy} onClick={() => act(o.id, "cancel")}>Cancel</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </Scroll>
      )}
      {creating && <NewSO onClose={() => setCreating(false)} onDone={() => { setCreating(false); list.reload(); }} />}
    </div>
  );
}

function NewSO({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { data, error } = useData<Master>("/api/master");
  return (
    <Modal title="New sales order" onClose={onClose}>
      {!data ? <Loading error={error} /> : <NewSOForm data={data} onDone={onDone} />}
    </Modal>
  );
}

function NewSOForm({ data, onDone }: { data: Master; onDone: () => void }) {
  const [customer, setCustomer] = useState(data.customers[0]?.id ?? 1);
  const [wh, setWh] = useState(data.warehouses[0]?.id ?? "");
  const [lines, setLines] = useState<Line[]>([{ item_id: data.items[0].id, qty: 1, price: String(data.items[0].unit_price) }]);
  const { busy, run, notice } = useAction();
  const items = data.items;
  const totals = lines.reduce((t, l) => {
    const v = l.qty * Number(l.price || 0);
    const rate = items.find((i) => i.id === l.item_id)?.tax_rate ?? 0;
    return { sub: t.sub + v, tax: t.tax + Math.round(v * rate * 100) / 100 };
  }, { sub: 0, tax: 0 });

  async function save(confirm: boolean) {
    const r = await run(() => api("/api/sales/orders", {
      method: "POST",
      json: { customer_id: customer, warehouse_id: wh, confirm, lines: lines.map((l) => ({ item_id: l.item_id, qty: l.qty, unit_price: Number(l.price) })) },
    }));
    if (r) onDone();
  }

  return (
        <form onSubmit={(e) => { e.preventDefault(); save(true); }}>
          <div className="grid sm:grid-cols-2 gap-x-4">
            <Field label="Customer"><select className="input" value={customer} onChange={(e) => setCustomer(Number(e.target.value))}>{data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Ship from"><select className="input" value={wh} onChange={(e) => setWh(e.target.value)}>{data.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
          </div>
          <LineEditor items={data.items} lines={lines} setLines={setLines} priceLabel="Unit price" priceOf={(i) => i.unit_price} />
          <div className="border-t-[3px] border-double border-ink pt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="font-sans text-sm">Subtotal <span className="num">{inr(totals.sub)}</span> · GST <span className="num">{inr(totals.tax)}</span> · <b>Total <span className="num">{inr(totals.sub + totals.tax)}</span></b></span>
            <span className="flex gap-2">
              <button type="button" className="btn ghost" disabled={busy} onClick={() => save(false)}>Save draft</button>
              <button className="btn" disabled={busy}>Confirm order</button>
            </span>
          </div>
          {notice}
        </form>
  );
}
