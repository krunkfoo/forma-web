-- Private diagnostic metadata. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS telemetry_installs (
  install_id UUID PRIMARY KEY,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_alert_email_at TIMESTAMPTZ,
  app_build TEXT NOT NULL, ios TEXT NOT NULL, device TEXT NOT NULL,
  company_id UUID REFERENCES mt_companies(id) ON DELETE SET NULL,
  user_id UUID REFERENCES mt_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS telemetry_installs_last_seen ON telemetry_installs (last_seen);
CREATE TABLE IF NOT EXISTS telemetry_events (
  id UUID PRIMARY KEY, install_id UUID NOT NULL REFERENCES telemetry_installs(install_id) ON DELETE CASCADE,
  scan_id UUID, type TEXT NOT NULL, t TIMESTAMPTZ NOT NULL,
  props JSONB NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS telemetry_events_install_t ON telemetry_events (install_id, t);
CREATE INDEX IF NOT EXISTS telemetry_events_type_t ON telemetry_events (type, t);
CREATE INDEX IF NOT EXISTS telemetry_events_scan ON telemetry_events (scan_id);
CREATE TABLE IF NOT EXISTS telemetry_alerts (
  id UUID PRIMARY KEY, alert_key TEXT NOT NULL UNIQUE, install_id UUID REFERENCES telemetry_installs(install_id) ON DELETE SET NULL,
  scan_id UUID, kind TEXT NOT NULL, detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  email_state TEXT NOT NULL DEFAULT 'pending', email_error TEXT,
  email_sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS telemetry_alerts_status_created ON telemetry_alerts (status, created_at);
CREATE TABLE IF NOT EXISTS telemetry_admin_audit (
  id UUID PRIMARY KEY, admin_user_id UUID REFERENCES mt_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL, target_install_id UUID,
  target_alert_id UUID, at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
