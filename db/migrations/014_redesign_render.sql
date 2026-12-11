-- Counts render attempts by company and UTC day. No photo, prompt, or output is stored.
CREATE TABLE IF NOT EXISTS mt_redesign_render_counts (
  company_id UUID NOT NULL REFERENCES mt_companies(id),
  day DATE NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, day));
