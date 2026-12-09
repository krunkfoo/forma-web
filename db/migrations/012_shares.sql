-- Public MakeTurn output snapshots. Deleting the row removes the scan and PDF bytes.
CREATE TABLE IF NOT EXISTS mt_shares (
  id TEXT PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES mt_companies(id) ON DELETE CASCADE,
  created_by UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('workList','brochure','redesign','floorPlan','listing')),
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL,
  address TEXT,
  scan JSONB NOT NULL,
  pdf_base64 TEXT,
  indexable BOOLEAN NOT NULL DEFAULT FALSE,
  open_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mt_shares_company_created ON mt_shares (company_id, created_at DESC);
