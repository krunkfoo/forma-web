-- MakeTurn: extra pilot sign-up answers. Nullable columns only. Idempotent.

ALTER TABLE pilot_signups ADD COLUMN IF NOT EXISTS next_turn_date TEXT;
ALTER TABLE pilot_signups ADD COLUMN IF NOT EXISTS turns_per_year TEXT;
ALTER TABLE pilot_signups ADD COLUMN IF NOT EXISTS contractor_workflow TEXT;
