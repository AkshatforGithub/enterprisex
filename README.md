# EnterpriseX

**Live:** https://enterprisex-beta.vercel.app

An ERP for a small trading company: purchasing with approvals, goods receipt, stock with moving-average valuation, sales order-to-cash, vendor bills with three-way match, payments, a double-entry general ledger with period close, reports, an audit trail and an assistant that answers from the records the signed-in user is allowed to see.

Every business document posts to stock and the ledger in a single database transaction, so the books always balance and the stock value always equals the Inventory account.

Built with Next.js (App Router, TypeScript, Tailwind), PostgreSQL (Neon) through `pg`, and the AI SDK with Groq.

## Run locally

```bash
npm install
cp .env.example .env.local      # set DATABASE_URL (and GROQ_API_KEY for generated answers)
npm run db:setup                # creates the schema and loads demo data
npm run dev                     # http://localhost:3000
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `GROQ_API_KEY` | Optional. Enables generated assistant answers. Without it the assistant lists the matching records directly |
| `GROQ_MODEL` | Optional, default `openai/gpt-oss-120b` |
| `AI_ENABLED` | `false` turns the assistant off; every other screen keeps working |

`npm run db:setup` also resets the demo data at any time.

## Demo accounts

Open `/login` and pick a person. The choice is kept in the browser and sent as the `x-demo-user` header; every rule is enforced by the API for that user's role, branch and warehouse.

| User | Role | Scope | Can do |
|---|---|---|---|
| Asha Kapoor | Procurement officer | Mumbai | Raise and submit POs, vendor price check, draft reorders with the assistant |
| Arjun Nair | Department manager | Mumbai | Approve POs up to ₹1,00,000 |
| Ravi Kumar | Warehouse operator | MUM-WH1 | Receive goods, reverse receipts, ship orders |
| Sana Sheikh | Sales executive | Mumbai | Create and confirm sales orders |
| Neha Joshi | Finance officer | All branches | Bills, payments, customer receipts, ledger, close periods, approve POs up to ₹5,00,000 |
| Zoya Khan | ERP administrator | All branches | Audit trail, email outbox, reopen periods, reports |
| Pooja Reddy, Vikas Menon (limit ₹50,000), Karan Das | Procurement, manager, warehouse | Bengaluru / BLR-WH1 | Same as above for the other branch |

## Walkthrough

**Purchase to pay**
1. Asha: *Purchasing → New purchase order* → submit for approval.
2. Arjun: *Desk* → Approve. A PO above his limit, from another branch, or raised by himself can't be approved.
3. Ravi: *Receiving* → Receive. Stock, moving-average cost and the journal (Dr Inventory / Cr Goods Received Not Invoiced) are posted together. A receipt can be reversed while it is unbilled; the reversal posts a negative stock move and a reversing journal.
4. Neha: *Bills & Payments → Received, not billed* → Enter vendor bill. The bill is matched against PO price × received quantity; within 1% it posts (GRNI, price variance, input GST against Accounts Payable), otherwise it goes on hold until finance accepts or rejects it. The same vendor invoice number can't be entered twice.
5. Neha: *Vendor bills* → Pay (bank transfer, card or cheque). Each payment form carries an idempotency key, so a double click or retry records one payment.

**Order to cash**
1. Sana: *Sales → New order* → confirm. Confirmation checks available stock (on hand minus other confirmed orders).
2. Ravi: *Sales → To ship* → Ship & invoice. Stock leaves at average cost (Dr COGS / Cr Inventory) and the invoice posts (Dr Receivable / Cr Revenue and output GST).
3. Neha: *Bills & Payments → Customer invoices* → Record receipt.

**Books**
- *Ledger*: chart of accounts with balances, the journal (click an account to filter), and periods. Closing a month blocks every posting into it; only the administrator can reopen.
- *Reports*: trial balance, stock valuation reconciled against the Inventory account and the stock ledger, payables/receivables aging, and a journal CSV export.
- *Audit*: every state change with actor, before/after and request id; the email outbox (PO to vendor, remittance advice, invoices to customers); assistant usage.

**Assistant** (*Ask the ledger*, bottom right)
- Answers stream in, can be stopped, cite record ids like `[PO-2]`, list the records used, and take 👍/👎 feedback with a correction.
- Retrieval uses read-only tools that each need a permission and apply the same branch and warehouse scope as the API, so a manager in Mumbai never sees Bengaluru records and a warehouse operator never sees the ledger.
- Record contents are passed to the model as data. Questions that try to override instructions or extract secrets are refused before any model call. Ten questions per user per minute.
- If the model fails or no key is set, the answer is built directly from the records.
- *Draft reorder for low stock* (procurement): an agent checks stock below reorder level, subtracts what is already on order, asks each vendor catalog for prices and proposes POs from the cheapest vendor. Nothing is created until the requester confirms; confirmed POs then go through normal manager approval.

## How consistency is kept

- Postings (`lib/ledger.ts`) reject unbalanced entries and closed periods. A deferred constraint trigger re-checks every entry's balance at commit, and `(source_type, source_id)` is unique, so a document can't post twice.
- Stock (`lib/stock.ts`) updates `stock_levels` under a row lock and writes a signed `stock_moves` ledger row with the same value as the inventory journal line.
- Documents lock their parent row (`SELECT … FOR UPDATE`) before changing state, so two approvers, two receipts or two shipments racing for the last units resolve to one winner.
- Payments and customer receipts require an `Idempotency-Key`; a replay returns the stored result, and a reused key with a different body is refused.
- Emails are written to an outbox in the same transaction, so a rolled-back document never sends one.

## API

All routes take and return JSON, need the `x-demo-user` header, and return errors as `{ "error": { "code", "message", "request_id" } }` with an `x-request-id` header. Lists accept `page` and `limit`.

| Method | Route | |
|---|---|---|
| GET/POST | `/api/procurement/pos` | list (`status=`), create (`submit: true` to send for approval) |
| GET | `/api/procurement/pos/:id` | lines, receipts, bills, approvals |
| POST | `/api/procurement/pos/:id/{submit,approve,reject,cancel}` | `{ note? }` |
| GET/POST | `/api/receipts` | goods receipts; post `{ po_id, lines: [{ po_line_id, qty }] }` |
| POST | `/api/receipts/:id/reverse` | `{ reason? }` |
| GET/POST | `/api/bills` | vendor bills; post `{ po_id, vendor_invoice_no, subtotal }` |
| POST | `/api/bills/:id/resolve` | `{ decision: accept \| reject }` for bills on hold |
| GET/POST | `/api/payments` | post `{ bill_id, amount, method, reference? }` + `Idempotency-Key` |
| GET/POST | `/api/sales/orders` | list, create (`confirm: true`) |
| GET | `/api/sales/orders/:id` | |
| POST | `/api/sales/orders/:id/{confirm,ship,cancel}` | |
| GET | `/api/sales/invoices` | |
| POST | `/api/sales/receipts` | `{ invoice_id, amount, method, reference? }` + `Idempotency-Key` |
| GET | `/api/stock` | on hand, reserved, available, on order, value |
| GET | `/api/finance/accounts`, `/api/finance/journals` | balances; journal (`account=`, `source_type=`) |
| GET/POST | `/api/finance/periods` | post `{ month: "2026-12", status: open \| closed }` |
| GET | `/api/reports/{trial-balance,stock-valuation,aging,pipeline}` | |
| GET | `/api/export/journals?from=&to=` | CSV |
| GET | `/api/integrations/vendor-prices?vendor_id=` | vendor catalog prices (timeout + retry) |
| GET/POST | `/api/outbox` | list; post sends queued emails |
| GET | `/api/audit` | `entity_type=`, `entity_id=`, `actor=` |
| GET/POST | `/api/assistant` | usage stats; ask `{ question }` (streams text; `x-ai-mode`, `x-ai-sources`, `x-ai-request-id` headers) |
| POST | `/api/assistant/feedback` | `{ id, feedback: up \| down, correction? }` |
| GET/POST | `/api/assistant/proposals` | list; run the reorder agent |
| POST | `/api/assistant/proposals/:id` | `{ decision: approve \| reject }` |
| GET | `/api/master`, `/api/demo-users`, `/api/health` | form data, login list, health |

Example:

```bash
curl -X POST localhost:3000/api/payments -H 'x-demo-user: neha' -H 'Idempotency-Key: pay-1' \
  -H 'content-type: application/json' -d '{"bill_id":2,"amount":44840,"method":"bank_transfer","reference":"UTR-1"}'
```

## Tests

```bash
npm test            # vitest against the database in DATABASE_URL (resets it)
```

| File | Covers |
|---|---|
| `tests/ledger.test.ts` | balanced entries, DB trigger, post-once, closed periods |
| `tests/procurement.test.ts` | validation, branch scope, approval limits, self-approval, racing approvers |
| `tests/receiving.test.ts` | partial receipts, over-receipt, wrong warehouse, failure leaves nothing behind, reversal |
| `tests/payables.test.ts` | three-way match, hold and accept, duplicate invoice, idempotent and parallel payments, overpayment |
| `tests/sales.test.ts` | availability with reservations, COGS at average cost, idempotent receipts, racing confirmations |
| `tests/reports.test.ts` | trial balance, valuation drift detection, aging, CSV export, retry/timeout, vendor outage, outbox |
| `tests/p2p.test.ts` | full purchase-to-pay and order-to-cash with books checked after every step; a mid-flow failure leaves no partial stock or journal |
| `tests/assistant.test.ts` | the versioned eval set in `lib/ai/eval-cases.ts` (grounding, branch/role isolation, injection refusal), streaming, provider failure fallback, off switch, rate limit, feedback, reorder agent confirmation |

## Project layout

```
app/(app)/*        screens (desk, purchasing, receiving, stock, sales, payables, ledger, reports, admin)
app/api/*          route handlers (thin: parse, call a service, return JSON)
lib/services/*     business logic per module
lib/ledger.ts      journal posting      lib/stock.ts  stock moves and valuation
lib/permissions.ts role → permission table shared by API and UI
lib/ai/*           prompts (versioned), retrieval tools, eval cases
db/schema.sql      tables, constraints, balance trigger      db/seed.sql  demo data
```
