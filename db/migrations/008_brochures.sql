-- Saved listing brochures. One row per brochure, scoped to a company like the other mt_ tables.
-- id is a lower-case UUID the phone makes. doc is the brochure document (lib/brochure/schema.js); history is the
-- list of { instruction, changes, at } the agent has asked for. Additive and idempotent.

CREATE TABLE IF NOT EXISTS brochures (
  id TEXT PRIMARY KEY, company_id UUID NOT NULL REFERENCES mt_companies(id),
  doc JSONB NOT NULL, history JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_by UUID);
CREATE INDEX IF NOT EXISTS brochures_company ON brochures (company_id, updated_at);
