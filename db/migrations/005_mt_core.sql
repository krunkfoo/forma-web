-- MakeTurn phase 1: accounts, companies, synced records, files and link bindings.
-- Additive only: new tables, no changes to existing ones. Idempotent (runs on every boot). pg-mem compatible.
-- mt_users is separate from Forma's users table.

CREATE TABLE IF NOT EXISTS mt_users (
  id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID, deleted_at TIMESTAMPTZ);

CREATE TABLE IF NOT EXISTS mt_signins (
  id UUID PRIMARY KEY, email TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, code_hash TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS mt_sessions (
  id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES mt_users(id), token_hash TEXT UNIQUE NOT NULL,
  device TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ);

-- seq is the company's change counter (see db/mt.js).
CREATE TABLE IF NOT EXISTS mt_companies (
  id UUID PRIMARY KEY, name TEXT NOT NULL, seq BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID, deleted_at TIMESTAMPTZ);

CREATE TABLE IF NOT EXISTS mt_memberships (
  id UUID PRIMARY KEY, company_id UUID NOT NULL REFERENCES mt_companies(id), user_id UUID REFERENCES mt_users(id),
  email TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('walker','manager','regional','owner_viewer')),
  owner_id UUID, status TEXT NOT NULL CHECK (status IN ('invited','active')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID, deleted_at TIMESTAMPTZ, UNIQUE (company_id, email));

CREATE TABLE IF NOT EXISTS mt_records (
  company_id UUID NOT NULL REFERENCES mt_companies(id), id UUID NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('settings','owner','property','floorPlan','unit','turn','roomDecision',
    'damagePin','checkAnswer','bid','approval','link','photo','rateSample')),
  parent_id UUID, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL, updated_by UUID,
  deleted_at TIMESTAMPTZ, seq BIGINT NOT NULL, PRIMARY KEY (company_id, id));
CREATE INDEX IF NOT EXISTS mt_records_seq ON mt_records (company_id, seq);
CREATE INDEX IF NOT EXISTS mt_records_parent ON mt_records (company_id, parent_id);

CREATE TABLE IF NOT EXISTS mt_files (
  company_id UUID NOT NULL REFERENCES mt_companies(id), id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('photo','scan')), size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL,
  content_type TEXT NOT NULL, received_bytes BIGINT NOT NULL DEFAULT 0, completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID, deleted_at TIMESTAMPTZ, PRIMARY KEY (company_id, id));

CREATE TABLE IF NOT EXISTS mt_file_parts (
  company_id UUID NOT NULL, file_id UUID NOT NULL, offset_bytes BIGINT NOT NULL, data BYTEA NOT NULL,
  PRIMARY KEY (company_id, file_id, offset_bytes));

-- Binds a share link (002) to a company and turn without altering share_links.
CREATE TABLE IF NOT EXISTS mt_link_bindings (
  link_id UUID PRIMARY KEY REFERENCES share_links(id), company_id UUID NOT NULL REFERENCES mt_companies(id),
  turn_id UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by UUID);
