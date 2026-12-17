import type { PoolClient } from "pg";
import { conflict } from "./errors";
import { fromCents, toCents } from "./money";

type Source = { type: string; id: number; date?: string };

/** Adds stock at a known cost and updates the moving-average value. Returns the value added (cents). */
export async function stockIn(client: PoolClient, itemId: number, warehouseId: string, qty: number, unitCostCents: number, src: Source) {
  const value = qty * unitCostCents;
  await client.query(
    `INSERT INTO stock_levels (item_id, warehouse_id, qty, value) VALUES ($1, $2, $3, $4)
     ON CONFLICT (item_id, warehouse_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty, value = stock_levels.value + EXCLUDED.value`,
    [itemId, warehouseId, qty, fromCents(value)],
  );
  await move(client, itemId, warehouseId, qty, value, src);
  return value;
}

/**
 * Takes stock out at the current average cost (row locked, so two shipments can't oversell).
 * Pass exactValueCents to remove a specific value instead, e.g. when reversing a receipt.
 */
export async function stockOut(client: PoolClient, itemId: number, warehouseId: string, qty: number, src: Source, exactValueCents?: number) {
  const { rows: [lvl] } = await client.query(
    "SELECT qty, value FROM stock_levels WHERE item_id = $1 AND warehouse_id = $2 FOR UPDATE",
    [itemId, warehouseId],
  );
  const have = lvl ? Number(lvl.qty) : 0;
  if (have < qty) throw conflict("INSUFFICIENT_STOCK", `Only ${have} in stock for item ${itemId} at ${warehouseId}, need ${qty}`);
  const levelValue = toCents(lvl.value);
  let value = exactValueCents ?? (qty === have ? levelValue : Math.round((levelValue * qty) / have));
  if (qty === have) value = levelValue; // last unit takes whatever value is left
  if (value > levelValue) throw conflict("INSUFFICIENT_VALUE", "Stock value would go negative");
  await client.query("UPDATE stock_levels SET qty = qty - $3, value = value - $4 WHERE item_id = $1 AND warehouse_id = $2", [
    itemId, warehouseId, qty, fromCents(value),
  ]);
  await move(client, itemId, warehouseId, -qty, -value, src);
  return value;
}

async function move(client: PoolClient, itemId: number, warehouseId: string, qty: number, valueCents: number, src: Source) {
  await client.query(
    "INSERT INTO stock_moves (item_id, warehouse_id, qty, value, source_type, source_id, moved_on) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::date, current_date))",
    [itemId, warehouseId, qty, fromCents(valueCents), src.type, src.id, src.date ?? null],
  );
}
