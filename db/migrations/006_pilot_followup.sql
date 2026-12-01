-- MakeTurn: hash of the random token that lets step 2 of the pilot sign-up update its own row. Nullable. Idempotent.

ALTER TABLE pilot_signups ADD COLUMN IF NOT EXISTS followup_token_hash TEXT;
