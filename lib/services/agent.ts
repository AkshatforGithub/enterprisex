import { query, tx } from "../db";
import { requireBranch, requirePerm } from "../access";
import { audit } from "../audit";
import { conflict, forbidden, notFound } from "../errors";
import { vendorApi } from "./integrations";
import * as procurement from "./procurement";
import * as reports from "./reports";
import type { User } from "../user";

type Step = { step: string; detail: string };
type DraftPO = { vendor_id: number; vendor: string; warehouse_id: string; lines: { item_id: number; sku: string; qty: number; unit_cost: number }[]; total: number };

const MAX_POS = 5;

/**
 * Bounded reorder agent. It plans with read-only tools (stock levels, vendor quotes) and
 * produces a proposal; nothing is created until a person confirms it. Confirmed POs still go
 * through normal approval with limits.
 */
export async function proposeReorder(user: User) {
  requirePerm(user, "po.create");
  const steps: Step[] = [];
  const low = (await reports.stock(user)).filter((s) => s.low);
  steps.push({ step: "check_stock", detail: `${low.length} item/warehouse pairs below reorder level` });
  const needs = low
    .map((s) => ({ ...s, qty: Math.max(0, Number(s.reorder_level) * 2 - Number(s.available) - Number(s.incoming)) }))
    .filter((s) => s.qty > 0);
  steps.push({ step: "size_orders", detail: `${needs.length} need ordering after counting stock already on order` });
  if (!needs.length) {
    const [row] = await query<{ id: number }>("INSERT INTO agent_proposals (kind, requested_by, payload, rationale, status) VALUES ('reorder', $1, $2, $3, 'rejected') RETURNING id",
      [user.id, JSON.stringify({ steps, pos: [] }), "Nothing to reorder: stock already on order covers every low item."]);
    return { id: row.id, status: "rejected", rationale: "Nothing to reorder: stock already on order covers every low item.", steps, pos: [] as DraftPO[] };
  }

  const vendors = await query<{ id: number; name: string; catalog_id: string }>("SELECT id, name, catalog_id FROM vendors WHERE catalog_id IS NOT NULL ORDER BY id");
  const skus = [...new Set(needs.map((n) => n.sku as string))];
  const quotes = new Map<string, { vendor_id: number; vendor: string; cost: number }>();
  for (const v of vendors) {
    try {
      for (const q of await vendorApi.quotes(v.catalog_id, skus)) {
        const best = quotes.get(q.sku);
        if (!best || q.unit_cost < best.cost) quotes.set(q.sku, { vendor_id: v.id, vendor: v.name, cost: q.unit_cost });
      }
      steps.push({ step: "quote", detail: `got prices from ${v.name}` });
    } catch {
      steps.push({ step: "quote", detail: `${v.name} catalog unavailable, skipped` });
    }
  }

  const groups = new Map<string, DraftPO>();
  for (const n of needs) {
    const q = quotes.get(n.sku as string);
    if (!q) continue;
    const key = `${q.vendor_id}|${n.warehouse_id}`;
    const g = groups.get(key) ?? { vendor_id: q.vendor_id, vendor: q.vendor, warehouse_id: n.warehouse_id as string, lines: [], total: 0 };
    g.lines.push({ item_id: n.item_id as number, sku: n.sku as string, qty: n.qty, unit_cost: q.cost });
    g.total += n.qty * q.cost;
    groups.set(key, g);
  }
  const pos = [...groups.values()].slice(0, MAX_POS);
  const rationale = pos.map((p) => `${p.vendor} → ${p.warehouse_id}: ${p.lines.map((l) => `${l.sku} x${l.qty} @ ${l.unit_cost}`).join(", ")} (₹${p.total.toLocaleString("en-IN")})`).join("; ");
  steps.push({ step: "propose", detail: `${pos.length} draft purchase orders, cheapest vendor per item` });
  const [row] = await query<{ id: number }>(
    "INSERT INTO agent_proposals (kind, requested_by, payload, rationale) VALUES ('reorder', $1, $2, $3) RETURNING id",
    [user.id, JSON.stringify({ steps, pos }), rationale],
  );
  return { id: row.id, status: "proposed", rationale, steps, pos };
}

/** The person confirms or rejects. Confirming creates the POs (submitted for approval) in one transaction. */
export async function decide(user: User, id: number, decision: "approve" | "reject") {
  requirePerm(user, "proposal.decide");
  return tx(async (c) => {
    const { rows: [p] } = await c.query("SELECT * FROM agent_proposals WHERE id = $1 FOR UPDATE", [id]);
    if (!p) throw notFound("Proposal not found");
    if (p.requested_by !== user.id) throw forbidden("Only the person who asked for this proposal can confirm it");
    if (p.status !== "proposed") throw conflict("BAD_STATUS", `Proposal is already ${p.status}`);
    if (decision === "reject") {
      await c.query("UPDATE agent_proposals SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1", [id, user.id]);
      await audit(c, user.id, "agent.reject", "agent_proposal", id, { status: "proposed" }, { status: "rejected" });
      return { id, status: "rejected", created: [] };
    }
    const created: number[] = [];
    for (const po of p.payload.pos as DraftPO[]) {
      const { rows: [wh] } = await c.query("SELECT branch_id FROM warehouses WHERE id = $1", [po.warehouse_id]);
      requireBranch(user, wh.branch_id);
      const r = await procurement.createIn(c, user, {
        vendor_id: po.vendor_id, warehouse_id: po.warehouse_id, submit: true, notes: `Reorder suggested by assistant (proposal ${id}), confirmed by ${user.name}`,
        lines: po.lines.map((l) => ({ item_id: l.item_id, qty: l.qty, unit_cost: l.unit_cost })),
      });
      created.push(r.id);
    }
    await c.query("UPDATE agent_proposals SET status = 'approved', decided_by = $2, decided_at = now(), result = $3 WHERE id = $1", [id, user.id, JSON.stringify({ purchase_orders: created })]);
    await audit(c, user.id, "agent.approve", "agent_proposal", id, { status: "proposed", proposal: p.payload.pos }, { status: "approved", purchase_orders: created });
    return { id, status: "approved", created };
  });
}

export async function list(user: User) {
  return query(
    "SELECT id, kind, status, rationale, payload, result, decided_by, decided_at, created_at FROM agent_proposals WHERE requested_by = $1 ORDER BY id DESC LIMIT 20",
    [user.id],
  );
}
