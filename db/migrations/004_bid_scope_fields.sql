-- MakeTurn: scope revision, excluded lines and notes on bid responses (scope contract v1).
-- Nullable columns only. Idempotent.

ALTER TABLE bid_responses ADD COLUMN IF NOT EXISTS revision_id TEXT;
ALTER TABLE bid_responses ADD COLUMN IF NOT EXISTS excluded_refs JSONB;
ALTER TABLE bid_responses ADD COLUMN IF NOT EXISTS line_notes JSONB;
ALTER TABLE bid_responses ADD COLUMN IF NOT EXISTS exclusions JSONB;
