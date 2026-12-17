-- EnterpriseX schema. Running this file drops and recreates everything.
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;

-- ---------- organization ----------
CREATE TABLE branches (
  id   text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE warehouses (
  id        text PRIMARY KEY,
  branch_id text NOT NULL REFERENCES branches(id),
  name      text NOT NULL
);

CREATE TABLE users (
  id             text PRIMARY KEY,
  name           text NOT NULL,
  title          text NOT NULL,
  role           text NOT NULL CHECK (role IN ('procurement', 'warehouse', 'sales', 'finance', 'manager', 'admin')),
  branch_id      text REFERENCES branches(id),        -- null = all branches
  warehouse_id   text REFERENCES warehouses(id),
  approval_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (approval_limit >= 0),
  active         boolean NOT NULL DEFAULT true
);

-- ---------- finance ----------
CREATE TABLE accounts (
  code text PRIMARY KEY,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense'))
);

CREATE TABLE periods (
  month     text PRIMARY KEY CHECK (month ~ '^\d{4}-\d{2}$'),
  status    text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by text REFERENCES users(id),
  closed_at timestamptz
);

CREATE TABLE journal_entries (
  id          serial PRIMARY KEY,
  entry_date  date NOT NULL,
  period      text NOT NULL REFERENCES periods(month),
  memo        text NOT NULL,
  source_type text NOT NULL,
  source_id   int  NOT NULL,
  reverses_id int REFERENCES journal_entries(id),
  created_by  text REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id)                     -- a document posts once
);

CREATE TABLE journal_lines (
  id           serial PRIMARY KEY,
  entry_id     int NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_code text NOT NULL REFERENCES accounts(code),
  debit        numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit       numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0))                  -- exactly one side
);
CREATE INDEX journal_lines_entry_idx ON journal_lines(entry_id);
CREATE INDEX journal_lines_account_idx ON journal_lines(account_code);

-- every entry must balance, checked at commit so all lines can be inserted first
CREATE FUNCTION check_entry_balanced() RETURNS trigger AS $$
DECLARE d numeric; c numeric; eid int;
BEGIN
  eid := COALESCE(NEW.entry_id, OLD.entry_id);
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) INTO d, c FROM journal_lines WHERE entry_id = eid;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced (debit %, credit %)', eid, d, c USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER journal_balanced
  AFTER INSERT OR UPDATE OR DELETE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

-- ---------- master data ----------
CREATE TABLE tax_rates (
  code text PRIMARY KEY,
  name text NOT NULL,
  rate numeric(5,4) NOT NULL CHECK (rate >= 0 AND rate < 1)
);

CREATE TABLE vendors (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  email      text NOT NULL,
  catalog_id text                                       -- id in the vendor's own catalog API
);

CREATE TABLE customers (
  id    serial PRIMARY KEY,
  name  text NOT NULL,
  email text NOT NULL
);

CREATE TABLE items (
  id            serial PRIMARY KEY,
  sku           text NOT NULL UNIQUE,
  name          text NOT NULL,
  unit_price    numeric(14,2) NOT NULL CHECK (unit_price >= 0),  -- selling price
  standard_cost numeric(14,2) NOT NULL CHECK (standard_cost >= 0),
  tax_code      text NOT NULL REFERENCES tax_rates(code),
  reorder_level int NOT NULL DEFAULT 0
);

-- ---------- procurement ----------
CREATE TABLE purchase_orders (
  id           serial PRIMARY KEY,
  branch_id    text NOT NULL REFERENCES branches(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  vendor_id    int  NOT NULL REFERENCES vendors(id),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN
                 ('draft', 'pending_approval', 'approved', 'partially_received', 'received', 'billed', 'paid', 'rejected', 'cancelled')),
  subtotal     numeric(14,2) NOT NULL DEFAULT 0,
  notes        text,
  created_by   text NOT NULL REFERENCES users(id),
  approved_by  text REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX purchase_orders_status_idx ON purchase_orders(branch_id, status);

CREATE TABLE po_lines (
  id           serial PRIMARY KEY,
  po_id        int NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id      int NOT NULL REFERENCES items(id),
  qty          int NOT NULL CHECK (qty > 0),
  unit_cost    numeric(14,2) NOT NULL CHECK (unit_cost >= 0),
  received_qty int NOT NULL DEFAULT 0 CHECK (received_qty >= 0 AND received_qty <= qty),
  billed_qty   int NOT NULL DEFAULT 0 CHECK (billed_qty >= 0 AND billed_qty <= received_qty)
);
CREATE INDEX po_lines_po_idx ON po_lines(po_id);

CREATE TABLE approvals (
  id          serial PRIMARY KEY,
  entity_type text NOT NULL,
  entity_id   int  NOT NULL,
  user_id     text NOT NULL REFERENCES users(id),
  decision    text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  amount      numeric(14,2) NOT NULL,
  limit_used  numeric(14,2) NOT NULL,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE goods_receipts (
  id           serial PRIMARY KEY,
  po_id        int  NOT NULL REFERENCES purchase_orders(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  status       text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  received_by  text NOT NULL REFERENCES users(id),
  received_on  date NOT NULL DEFAULT current_date,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gr_lines (
  id         serial PRIMARY KEY,
  gr_id      int NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  po_line_id int NOT NULL REFERENCES po_lines(id),
  item_id    int NOT NULL REFERENCES items(id),
  qty        int NOT NULL CHECK (qty > 0),
  unit_cost  numeric(14,2) NOT NULL
);

CREATE TABLE vendor_bills (
  id                serial PRIMARY KEY,
  po_id             int  NOT NULL REFERENCES purchase_orders(id),
  vendor_id         int  NOT NULL REFERENCES vendors(id),
  vendor_invoice_no text NOT NULL,
  bill_date         date NOT NULL DEFAULT current_date,
  expected_subtotal numeric(14,2) NOT NULL,           -- PO price x received qty
  subtotal          numeric(14,2) NOT NULL,           -- what the vendor billed
  tax               numeric(14,2) NOT NULL,
  total             numeric(14,2) NOT NULL,
  paid_amount       numeric(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= total),
  status            text NOT NULL CHECK (status IN ('posted', 'hold', 'paid', 'rejected')),
  hold_reason       text,
  created_by        text NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
-- the same vendor invoice can't be entered twice (a rejected one can be re-entered)
CREATE UNIQUE INDEX vendor_bills_no_dup ON vendor_bills(vendor_id, lower(vendor_invoice_no)) WHERE status <> 'rejected';

CREATE TABLE payments (
  id        serial PRIMARY KEY,
  bill_id   int NOT NULL REFERENCES vendor_bills(id),
  amount    numeric(14,2) NOT NULL CHECK (amount > 0),
  method    text NOT NULL CHECK (method IN ('bank_transfer', 'card', 'cheque')),
  reference text,
  paid_on   date NOT NULL DEFAULT current_date,
  paid_by   text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- inventory ----------
CREATE TABLE stock_levels (
  item_id      int  NOT NULL REFERENCES items(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  qty          int  NOT NULL DEFAULT 0 CHECK (qty >= 0),
  value        numeric(14,2) NOT NULL DEFAULT 0 CHECK (value >= 0),   -- moving-average valuation
  PRIMARY KEY (item_id, warehouse_id)
);

CREATE TABLE stock_moves (
  id           serial PRIMARY KEY,
  item_id      int  NOT NULL REFERENCES items(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  qty          int  NOT NULL CHECK (qty <> 0),        -- + in, - out
  value        numeric(14,2) NOT NULL,                -- signed, matches the inventory journal
  source_type  text NOT NULL,
  source_id    int  NOT NULL,
  moved_on     date NOT NULL DEFAULT current_date,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_moves_item_idx ON stock_moves(item_id, warehouse_id);

-- ---------- sales ----------
CREATE TABLE sales_orders (
  id           serial PRIMARY KEY,
  branch_id    text NOT NULL REFERENCES branches(id),
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  customer_id  int  NOT NULL REFERENCES customers(id),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'invoiced', 'paid', 'cancelled')),
  subtotal     numeric(14,2) NOT NULL DEFAULT 0,
  tax          numeric(14,2) NOT NULL DEFAULT 0,
  total        numeric(14,2) NOT NULL DEFAULT 0,
  created_by   text NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_orders_status_idx ON sales_orders(branch_id, status);

CREATE TABLE so_lines (
  id         serial PRIMARY KEY,
  so_id      int NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  item_id    int NOT NULL REFERENCES items(id),
  qty        int NOT NULL CHECK (qty > 0),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate   numeric(5,4) NOT NULL
);

CREATE TABLE invoices (
  id           serial PRIMARY KEY,
  so_id        int  NOT NULL UNIQUE REFERENCES sales_orders(id),
  customer_id  int  NOT NULL REFERENCES customers(id),
  invoice_date date NOT NULL DEFAULT current_date,
  subtotal     numeric(14,2) NOT NULL,
  tax          numeric(14,2) NOT NULL,
  total        numeric(14,2) NOT NULL,
  cogs         numeric(14,2) NOT NULL,
  paid_amount  numeric(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= total),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid')),
  created_by   text NOT NULL REFERENCES users(id)
);

CREATE TABLE receipts (
  id          serial PRIMARY KEY,
  invoice_id  int NOT NULL REFERENCES invoices(id),
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  method      text NOT NULL CHECK (method IN ('bank_transfer', 'card', 'cheque')),
  reference   text,
  received_on date NOT NULL DEFAULT current_date,
  received_by text NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- cross-cutting ----------
CREATE TABLE idempotency_keys (
  scope      text NOT NULL,
  key        text NOT NULL,
  user_id    text NOT NULL,
  request    jsonb NOT NULL,
  response   jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor       text,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  before      jsonb,
  after       jsonb,
  request_id  text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log(entity_type, entity_id);

CREATE TABLE outbox (
  id         serial PRIMARY KEY,
  kind       text NOT NULL DEFAULT 'email',
  recipient  text NOT NULL,
  subject    text NOT NULL,
  body       text NOT NULL,
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts   int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_requests (
  id             serial PRIMARY KEY,
  user_id        text NOT NULL REFERENCES users(id),
  prompt_version text NOT NULL,
  model          text,
  mode           text NOT NULL CHECK (mode IN ('llm', 'template', 'blocked', 'error')),
  question_chars int NOT NULL,
  sources        jsonb NOT NULL DEFAULT '[]',
  latency_ms     int,
  feedback       text CHECK (feedback IN ('up', 'down')),
  correction     text,
  request_id     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_proposals (
  id           serial PRIMARY KEY,
  kind         text NOT NULL,
  requested_by text NOT NULL REFERENCES users(id),
  payload      jsonb NOT NULL,
  rationale    text NOT NULL,
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  decided_by   text REFERENCES users(id),
  decided_at   timestamptz,
  result       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
