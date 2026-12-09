ALTER TABLE mt_shares ADD COLUMN IF NOT EXISTS slug TEXT;
ALTER TABLE mt_shares ADD COLUMN IF NOT EXISTS listing JSONB;
ALTER TABLE mt_shares ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
ALTER TABLE mt_shares ADD COLUMN IF NOT EXISTS unpublish_after_days INTEGER;
ALTER TABLE mt_shares DROP CONSTRAINT IF EXISTS mt_shares_kind_check;
ALTER TABLE mt_shares ADD CONSTRAINT mt_shares_kind_check CHECK (kind IN ('workList','brochure','redesign','floorPlan','listing'));
CREATE UNIQUE INDEX IF NOT EXISTS mt_shares_slug_unique ON mt_shares (slug);
CREATE TABLE IF NOT EXISTS mt_listing_tombstones (slug_hash TEXT PRIMARY KEY, unpublished_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
