"use client";

import { useState } from "react";
import { inr, useData } from "@/components/api";
import { Loading, Scroll } from "@/components/ui";

type Row = { item_id: number; sku: string; name: string; warehouse_id: string; on_hand: number; reserved: number; available: number; incoming: number; reorder_level: number; value: number; low: boolean };

export default function Stock() {
  const { data, error } = useData<{ items: Row[] }>("/api/stock");
  const [lowOnly, setLowOnly] = useState(false);
  const rows = (data?.items ?? []).filter((r) => !lowOnly || r.low);
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-3 mb-4">
        <h1 className="page flex-1">Stock</h1>
        <label className="font-sans text-sm flex items-center gap-2"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Below reorder level only</label>
      </div>
      {!data ? <Loading error={error} /> : (
        <Scroll>
          <table className="ledger">
            <thead><tr><th>Item</th><th>Warehouse</th><th className="r">On hand</th><th className="r">Reserved</th><th className="r">Available</th><th className="r">On order</th><th className="r">Reorder at</th><th className="r">Avg cost</th><th className="r">Value</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={`${r.item_id}-${r.warehouse_id}`}>
                <td>{r.sku} <span className="font-sans text-xs text-muted">{r.name}</span></td>
                <td className="font-sans text-sm">{r.warehouse_id}</td>
                <td className="r num">{r.on_hand}</td><td className="r num">{r.reserved}</td>
                <td className={`r num ${r.low ? "text-credit font-semibold" : ""}`}>{r.available}{r.low && " ▼"}</td>
                <td className="r num">{r.incoming || ""}</td><td className="r num">{r.reorder_level}</td>
                <td className="r num">{r.on_hand ? inr(r.value / r.on_hand) : "—"}</td><td className="r num">{inr(r.value)}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr><td colSpan={8}>Total value</td><td className="r num">{inr(rows.reduce((s, r) => s + r.value, 0))}</td></tr></tfoot>
          </table>
        </Scroll>
      )}
    </div>
  );
}
