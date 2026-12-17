"use client";

import type { Master } from "./api";

export type Line = { item_id: number; qty: number; price: string };

/** Editable item lines for PO and SO forms. */
export function LineEditor({ items, lines, setLines, priceLabel, priceOf }: {
  items: Master["items"]; lines: Line[]; setLines: (l: Line[]) => void; priceLabel: string; priceOf: (i: Master["items"][number]) => number;
}) {
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="mb-3">
      <div className="label mb-1">Lines</div>
      {lines.map((l, i) => (
        <div key={i} className="grid grid-cols-[1fr_70px_110px_28px] gap-2 mb-2">
          <select aria-label="Item" className="input" value={l.item_id} onChange={(e) => {
            const it = items.find((x) => x.id === Number(e.target.value))!;
            set(i, { item_id: it.id, price: String(priceOf(it)) });
          }}>
            {items.map((it) => <option key={it.id} value={it.id}>{it.sku} · {it.name}</option>)}
          </select>
          <input aria-label="Quantity" className="input num" type="number" min={1} value={l.qty} onChange={(e) => set(i, { qty: Number(e.target.value) })} />
          <input aria-label={priceLabel} className="input num" type="number" min={0} step="0.01" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
          <button type="button" aria-label="Remove line" className="text-credit" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <button type="button" className="btn ghost" onClick={() => {
        const it = items.find((x) => !lines.some((l) => l.item_id === x.id)) ?? items[0];
        setLines([...lines, { item_id: it.id, qty: 1, price: String(priceOf(it)) }]);
      }}>+ Add line</button>
      <div className="font-sans text-xs text-muted mt-1 grid grid-cols-[1fr_70px_110px_28px] gap-2"><span>Item</span><span>Qty</span><span>{priceLabel}</span></div>
    </div>
  );
}

export const lineTotal = (lines: Line[]) => lines.reduce((s, l) => s + l.qty * Number(l.price || 0), 0);
