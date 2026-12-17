"use client";

import { useState } from "react";
import { api, inr, newKey, useData, useMe } from "@/components/api";
import { Empty, Field, Loading, Modal, Scroll, Status, Tabs, useAction } from "@/components/ui";
import { can } from "@/lib/permissions";

type PO = { id: number; vendor: string; status: string; subtotal: number };
type Bill = { id: number; po_id: number; vendor: string; vendor_invoice_no: string; bill_date: string; status: string; hold_reason: string | null; expected_subtotal: number; subtotal: number; tax: number; total: number; paid_amount: number };
type Invoice = { id: number; so_id: number; customer: string; invoice_date: string; total: number; paid_amount: number; status: string };
type Payment = { id: number; bill_id: number; vendor_invoice_no: string; vendor: string; amount: number; method: string; reference: string | null; paid_on: string; paid_by: string };
type Tab = "tobill" | "bills" | "invoices" | "payments";

export default function Payables() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>("bills");
  const [billFor, setBillFor] = useState<PO | null>(null);
  const [paying, setPaying] = useState<Bill | null>(null);
  const [collecting, setCollecting] = useState<Invoice | null>(null);
  const tobill = useData<{ items: PO[] }>("/api/procurement/pos?status=received,partially_received&limit=100");
  const bills = useData<{ items: Bill[] }>("/api/bills?limit=100");
  const invoices = useData<{ items: Invoice[] }>("/api/sales/invoices?limit=100");
  const payments = useData<{ items: Payment[] }>("/api/payments?limit=100");
  const { busy, run, notice } = useAction();
  if (!me) return null;
  const edit = can(me, "bill.create");
  const reload = () => { tobill.reload(); bills.reload(); invoices.reload(); payments.reload(); };

  async function resolve(b: Bill, decision: "accept" | "reject") {
    if (await run(() => api(`/api/bills/${b.id}/resolve`, { method: "POST", json: { decision } }), decision === "accept" ? `Bill ${b.vendor_invoice_no} posted with the variance` : `Bill ${b.vendor_invoice_no} rejected`)) reload();
  }

  return (
    <div>
      <h1 className="page mb-4">Bills & Payments</h1>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[["tobill", "Received, not billed"], ["bills", "Vendor bills"], ["invoices", "Customer invoices"], ["payments", "Payments made"]]} />
      {notice}
      {tab === "tobill" && (!tobill.data ? <Loading error={tobill.error} /> : tobill.data.items.length === 0 ? <Empty>Every receipt has been billed.</Empty> : (
        <Scroll><table className="ledger">
          <thead><tr><th>PO</th><th>Vendor</th><th>Status</th><th className="r">PO value</th><th></th></tr></thead>
          <tbody>{tobill.data.items.map((p) => (
            <tr key={p.id}><td className="num">PO-{p.id}</td><td>{p.vendor}</td><td><Status s={p.status} /></td><td className="r num">{inr(p.subtotal)}</td>
              <td className="r">{edit && <button className="btn" onClick={() => setBillFor(p)}>Enter vendor bill</button>}</td></tr>
          ))}</tbody>
        </table></Scroll>
      ))}
      {tab === "bills" && (!bills.data ? <Loading error={bills.error} /> : bills.data.items.length === 0 ? <Empty>No vendor bills yet.</Empty> : (
        <Scroll><table className="ledger">
          <thead><tr><th>Invoice no.</th><th>Date</th><th>Vendor</th><th>PO</th><th>Status</th><th className="r">Total</th><th className="r">Paid</th><th className="r">Due</th><th></th></tr></thead>
          <tbody>{bills.data.items.map((b) => (
            <tr key={b.id}>
              <td className="num">{b.vendor_invoice_no}</td><td className="font-sans text-sm whitespace-nowrap">{new Date(b.bill_date).toLocaleDateString("en-IN")}</td>
              <td>{b.vendor}</td><td className="num">PO-{b.po_id}</td>
              <td><Status s={b.status} />{b.hold_reason && <div className="font-sans text-xs text-credit max-w-56">{b.hold_reason}</div>}</td>
              <td className="r num">{inr(b.total)}</td><td className="r num">{inr(b.paid_amount)}</td><td className="r num">{inr(b.total - b.paid_amount)}</td>
              <td className="r whitespace-nowrap">
                {edit && b.status === "posted" && <button className="btn" onClick={() => setPaying(b)}>Pay</button>}
                {edit && b.status === "hold" && <>
                  <button className="btn mr-2" disabled={busy} onClick={() => resolve(b, "accept")}>Accept variance</button>
                  <button className="btn danger" disabled={busy} onClick={() => resolve(b, "reject")}>Reject</button>
                </>}
              </td>
            </tr>
          ))}</tbody>
        </table></Scroll>
      ))}
      {tab === "invoices" && (!invoices.data ? <Loading error={invoices.error} /> : invoices.data.items.length === 0 ? <Empty>No customer invoices yet.</Empty> : (
        <Scroll><table className="ledger">
          <thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Order</th><th>Status</th><th className="r">Total</th><th className="r">Due</th><th></th></tr></thead>
          <tbody>{invoices.data.items.map((i) => (
            <tr key={i.id}><td className="num">INV-{i.id}</td><td className="font-sans text-sm">{new Date(i.invoice_date).toLocaleDateString("en-IN")}</td><td>{i.customer}</td><td className="num">SO-{i.so_id}</td>
              <td><Status s={i.status} /></td><td className="r num">{inr(i.total)}</td><td className="r num">{inr(i.total - i.paid_amount)}</td>
              <td className="r">{can(me, "receipt_in.create") && i.status === "open" && <button className="btn" onClick={() => setCollecting(i)}>Record receipt</button>}</td></tr>
          ))}</tbody>
        </table></Scroll>
      ))}
      {tab === "payments" && (!payments.data ? <Loading error={payments.error} /> : payments.data.items.length === 0 ? <Empty>No payments yet.</Empty> : (
        <Scroll><table className="ledger">
          <thead><tr><th>Payment</th><th>Date</th><th>Vendor</th><th>Bill</th><th>Method</th><th>Reference</th><th className="r">Amount</th></tr></thead>
          <tbody>{payments.data.items.map((p) => (
            <tr key={p.id}><td className="num">PAY-{p.id}</td><td className="font-sans text-sm">{new Date(p.paid_on).toLocaleDateString("en-IN")}</td><td>{p.vendor}</td><td className="num">{p.vendor_invoice_no}</td>
              <td className="font-sans text-sm">{p.method.replace("_", " ")}</td><td className="num text-sm">{p.reference ?? "—"}</td><td className="r num">{inr(p.amount)}</td></tr>
          ))}</tbody>
        </table></Scroll>
      ))}
      {billFor && <BillForm po={billFor} onClose={() => setBillFor(null)} onDone={() => { setBillFor(null); reload(); setTab("bills"); }} />}
      {paying && <PayForm title={`Pay ${paying.vendor} · ${paying.vendor_invoice_no}`} due={paying.total - paying.paid_amount} path="/api/payments" idField={{ bill_id: paying.id }}
        onClose={() => setPaying(null)} onDone={() => { setPaying(null); reload(); }} />}
      {collecting && <PayForm title={`Receipt from ${collecting.customer} · INV-${collecting.id}`} due={collecting.total - collecting.paid_amount} path="/api/sales/receipts" idField={{ invoice_id: collecting.id }}
        onClose={() => setCollecting(null)} onDone={() => { setCollecting(null); reload(); }} />}
    </div>
  );
}

function BillForm({ po, onClose, onDone }: { po: PO; onClose: () => void; onDone: () => void }) {
  const detail = useData<{ lines: { sku: string; received_qty: number; billed_qty: number; unit_cost: number }[] }>(`/api/procurement/pos/${po.id}`);
  const [no, setNo] = useState("");
  const [amount, setAmount] = useState<string | null>(null);
  const { busy, run, notice } = useAction();
  const expected = (detail.data?.lines ?? []).reduce((s, l) => s + (l.received_qty - l.billed_qty) * l.unit_cost, 0);
  const value = amount ?? (detail.data ? String(expected) : "");

  async function save() {
    const r = await run(() => api<{ status: string }>("/api/bills", { method: "POST", json: { po_id: po.id, vendor_invoice_no: no, subtotal: Number(value) } }));
    if (r) onDone();
  }
  return (
    <Modal title={`Vendor bill for PO-${po.id} (${po.vendor})`} onClose={onClose}>
      {!detail.data ? <Loading error={detail.error} /> : (
        <form onSubmit={(e) => { e.preventDefault(); save(); }}>
          <p className="font-sans text-sm mb-3">Received but not billed: <span className="num font-semibold">{inr(expected)}</span> before tax. A bill more than 1% away from this goes on hold for review; GST is added from the item tax codes.</p>
          <Field label="Vendor invoice number"><input className="input" required maxLength={60} value={no} onChange={(e) => setNo(e.target.value)} /></Field>
          <Field label="Amount billed (before tax)"><input className="input num" required type="number" min={0.01} step="0.01" value={value} onChange={(e) => setAmount(e.target.value)} /></Field>
          {notice}
          <div className="flex justify-end gap-2"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy}>Post bill</button></div>
        </form>
      )}
    </Modal>
  );
}

/** Payment form; one idempotency key per form, so a double click or retry records a single payment. */
function PayForm({ title, due, path, idField, onClose, onDone }: { title: string; due: number; path: string; idField: Record<string, number>; onClose: () => void; onDone: () => void }) {
  const [key] = useState(newKey);
  const [amount, setAmount] = useState(String(due));
  const [method, setMethod] = useState("bank_transfer");
  const [ref, setRef] = useState("");
  const { busy, run, notice } = useAction();
  async function save() {
    const r = await run(() => api(path, { method: "POST", idempotencyKey: key, json: { ...idField, amount: Number(amount), method, reference: ref || undefined } }));
    if (r) onDone();
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p className="font-sans text-sm mb-3">Outstanding <span className="num font-semibold">{inr(due)}</span></p>
        <div className="grid sm:grid-cols-3 gap-x-4">
          <Field label="Amount"><input className="input num" type="number" min={0.01} max={due} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Method">
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="bank_transfer">Bank transfer</option><option value="card">Card</option><option value="cheque">Cheque</option>
            </select>
          </Field>
          <Field label="Reference"><input className="input" maxLength={60} placeholder="UTR / cheque no." value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
        </div>
        {notice}
        <div className="flex justify-end gap-2"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy}>Record payment</button></div>
      </form>
    </Modal>
  );
}
