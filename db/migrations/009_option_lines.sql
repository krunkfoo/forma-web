-- MakeTurn: option lines (scope contract v1.2). Nullable columns only. Idempotent.

ALTER TABLE bid_responses ADD COLUMN IF NOT EXISTS option_prices JSONB;
ALTER TABLE approval_responses ADD COLUMN IF NOT EXISTS chosen_options JSONB;
ALTER TABLE approval_responses ADD COLUMN IF NOT EXISTS colour_choice TEXT;
