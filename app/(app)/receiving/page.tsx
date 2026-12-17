"use client";

import { useState } from "react";
import { api, inr, useData, useMe } from "@/components/api";
import { Empty, Loading, Modal, Scroll, Status, useAction } from "@/components/ui";

type PO = { id: number; vendor: string; warehouse_id: string; status: string; qty: number; received_qty: number; subtotal: number };
type GR = { id: number; po_id: number; vendor: string; warehouse_id: string; status: string; received_by: string; received_on: string; qty: number; value: number };
type Line = { id: number; sku: string; name: string; qty: number; received_qty: number; unit_cost: number };

export default function Receiving() {
  const me = useMe();
  const pos = useData<{ items: PO[] }>("/api/procurement/pos?status=approved,partially_received&limit=100");
  const grs = useData<{ items: GR[] }>("/api/receipts?limit=50");
  const [open, setOpen] = useState<number | null>(null);
  const { busy, run, notice } = useAction();
  if (!me) return null;
  const reload = () => { pos.reload(); grs.reload(); };

  async function reverse(id: number) {
    const reason = window.prompt("Why reverse this receipt? Stock and the journal will be reversed.");
    if (reason === null) return;
    if (await run(() => api(`/api/receipts/${id}/reverse`, { method: "POST", json: { reason: reason || undefined } }), `GR-${id} reversed`)) reload();
  }

  return (
    <div>
      <h1 className="page mb-1">Receiving</h1>
      <p className="font-sans text-sm text-muted mb-4">{me.warehouse_id}: book deliveries against approved purchase orders. Each receipt updates stock, valuation and the ledger together.</p>
      {notice}
      <h2 className="section">Expected deliveries</h2>
      {!pos.data ? <Loading error={pos.error} /> : pos.data.items.length === 0 ? <Empty>No approved purchase orders waiting for goods.</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>PO</th><th>Vendor</th><th>Status</th><th className="r">Received</th><th className="r">Value</th><th></th></tr></thead>
            <tbody>{pos.data.items.map((p) => (
              <tr key={p.id}><td className="num">PO-{p.id}</td><td>{p.vendor}</td><td><Status s={p.status} /></td><td className="r num">{p.received_qty}/{p.qty}</td><td className="r num">{inr(p.subtotal)}</td>
                <td className="r"><button className="btn" onClick={() => setOpen(p.id)}>Receive</button></td></tr>
            ))}</tbody>
          </table>
        </Scroll>
      )}
      <h2 className="section">Receipts</h2>
      {!grs.data ? <Loading error={grs.error} /> : grs.data.items.length === 0 ? <Empty>No receipts yet.</Empty> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>Receipt</th><th>Date</th><th>PO</th><th>Vendor</th><th>By</th><th>Status</th><th className="r">Qty</th><th className="r">Value</th><th></th></tr></thead>
            <tbody>{grs.data.items.map((g) => (
              <tr key={g.id}><td className="num">GR-{g.id}</td><td className="font-sans text-sm">{new Date(g.received_on).toLocaleDateString("en-IN")}</td><td className="num">PO-{g.po_id}</td><td>{g.vendor}</td><td>{g.received_by}</td>
                <td><Status s={g.status} /></td><td className="r num">{g.qty}</td><td className="r num">{inr(g.value)}</td>
                <td className="r">{g.status === "posted" && <button className="btn danger" disabled={busy} onClick={() => reverse(g.id)}>Reverse</button>}</td></tr>
            ))}</tbody>
          </table>
        </Scroll>
      )}
      {open && <ReceiveForm poId={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); reload(); }} />}
    </div>
  );
}

function ReceiveForm({ poId, onClose, onDone }: { poId: number; onClose: () => void; onDone: () => void }) {
  const { data, error } = useData<{ vendor: string; lines: Line[] }>(`/api/procurement/pos/${poId}`);
  const [qty, setQty] = useState<Record<number, number>>({});
  const { busy, run, notice } = useAction();
  const get = (l: Line) => qty[l.id] ?? l.qty - l.received_qty;

  async function save() {
    const lines = data!.lines.filter((l) => get(l) > 0).map((l) => ({ po_line_id: l.id, qty: get(l) }));
    if (await run(() => api("/api/receipts", { method: "POST", json: { po_id: poId, lines } }))) onDone();
  }

  return (
    <Modal title={`Receive PO-${poId}`} onClose={onClose}>
      {!data ? <Loading error={error} /> : (
        <form onSubmit={(e) => { e.preventDefault(); save(); }}>
          <p className="font-sans text-sm mb-2">From {data.vendor}. Enter what actually arrived.</p>
          <Scroll>
            <table className="ledger">
              <thead><tr><th>Item</th><th className="r">Ordered</th><th className="r">Already in</th><th className="r">Receiving now</th></tr></thead>
              <tbody>{data.lines.map((l) => (
                <tr key={l.id}><td>{l.sku} <span className="font-sans text-xs text-muted">{l.name}</span></td><td className="r num">{l.qty}</td><td className="r num">{l.received_qty}</td>
                  <td className="r"><input aria-label={`Quantity of ${l.sku}`} className="input num w-24 text-right" type="number" min={0} max={l.qty - l.received_qty} value={get(l)}
                    onChange={(e) => setQty({ ...qty, [l.id]: Number(e.target.value) })} /></td></tr>
              ))}</tbody>
            </table>
          </Scroll>
          {notice}
          <div className="flex justify-end gap-2 mt-4"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy}>Post receipt</button></div>
        </form>
      )}
    </Modal>
  );
}
