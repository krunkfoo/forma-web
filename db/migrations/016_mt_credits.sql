CREATE TABLE IF NOT EXISTS mt_credit_balances (
  company_id UUID PRIMARY KEY REFERENCES mt_companies(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0));

CREATE TABLE IF NOT EXISTS mt_credit_ledger (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES mt_companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('purchase', 'render', 'refund', 'admin_grant')),
  amount INTEGER NOT NULL CHECK (amount <> 0),
  reference TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, reference),
  CHECK ((kind = 'render' AND amount < 0) OR (kind <> 'render' AND amount > 0)));

CREATE INDEX IF NOT EXISTS mt_credit_ledger_company_created ON mt_credit_ledger (company_id, created_at);
