-- Contractor questions, visit requests and done photos. Idempotent and pg-mem compatible.
CREATE TABLE IF NOT EXISTS mt_bid_questions (
  id UUID PRIMARY KEY, company_id UUID NOT NULL, link_id UUID NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  ref TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, question TEXT NOT NULL,
  answer TEXT, answered_at TIMESTAMPTZ, answered_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mt_bid_questions_link ON mt_bid_questions (company_id, link_id);

CREATE TABLE IF NOT EXISTS mt_bid_visits (
  id UUID PRIMARY KEY, company_id UUID NOT NULL, link_id UUID NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL, times JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mt_bid_visits_link ON mt_bid_visits (company_id, link_id);

CREATE TABLE IF NOT EXISTS mt_bid_completion (
  id UUID PRIMARY KEY, company_id UUID NOT NULL, link_id UUID NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  bid_id UUID NOT NULL, ref TEXT NOT NULL, email TEXT NOT NULL,
  content_type TEXT NOT NULL, photo BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mt_bid_completion_link ON mt_bid_completion (company_id, link_id);
