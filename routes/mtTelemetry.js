const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const accounts = require('../db/mtAccounts');
const { sha256 } = require('../middleware/mtAuth');
const rules = require('../lib/telemetryRules');
const email = require('../lib/email');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = {
  app_open: [], scan_started: [],
  scan_finished: ['walls', 'doors', 'windows', 'objects', 'floors', 'rooms', 'seconds', 'area_sqft'],
  scan_stalled: ['seconds_without_new_wall', 'walls', 'tracking', 'thermal'],
  tracking_limited: ['seconds', 'reason'], area_prompt: ['kind', 'dismissed'],
  floor_changed: ['from', 'to'], capture_error: ['code'], save_failed: ['where'],
  memory_warning: [], thermal_serious: [], recovery_used: ['kind'], share_sent: ['kind'],
  credits_event: [], crash: ['signature'], user_feedback: ['text'],
};
const types = new Set(Object.keys(fields));
const problemTypes = new Set(rules.immediateProblemTypes);
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const keysOnly = (x, keys) => Object.keys(x).every(k => keys.includes(k));
const iso = x => typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) && Number.isFinite(Date.parse(x));
const short = (x, n) => typeof x === 'string' && x.length > 0 && x.length <= n;
const enabled = () => process.env.TELEMETRY_ENABLED !== 'false';

function validate(b) {
  if (!object(b) || !keysOnly(b, ['install_id', 'app_build', 'ios', 'device', 'sent_at', 'events']) || !UUID.test(b.install_id || '')
      || !short(b.app_build, 32) || !short(b.ios, 32) || !short(b.device, 64) || !iso(b.sent_at) || !Array.isArray(b.events)) return 'invalid_batch';
  if (b.events.length > 100) return 'too_many_events';
  for (const e of b.events) {
    if (!object(e) || !keysOnly(e, ['id', 't', 'type', 'scan_id', 'props']) || !UUID.test(e.id || '') || !iso(e.t)
        || !types.has(e.type) || !(e.scan_id == null || UUID.test(e.scan_id)) || !object(e.props)) return 'invalid_event';
    if (Object.keys(e.props).length > 16 || !keysOnly(e.props, fields[e.type])) return 'invalid_props';
    for (const [k, v] of Object.entries(e.props)) {
      if (!(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= (k === 'text' && e.type === 'user_feedback' ? 500 : 100)))) return 'invalid_props';
    }
    if (e.type === 'area_prompt' && e.props.kind != null && !['suggest', 'urgent'].includes(e.props.kind)) return 'invalid_props';
  }
  return null;
}

function config() {
  let messages = [];
  try { const v = JSON.parse(process.env.TELEMETRY_MESSAGES || '[]'); if (Array.isArray(v)) messages = v.filter(x => typeof x === 'string' && x.length <= 500).slice(0, 5); } catch (_) { /* invalid notice config is empty */ }
  return { enabled: enabled(), min_app_build: process.env.TELEMETRY_MIN_APP_BUILD || '66', messages };
}
router.get('/telemetry/config', (req, res) => res.json(config()));

async function identity(req) {
  const h = req.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.cookies && req.cookies.mt_session;
  if (!token) return {};
  const u = await accounts.sessionByHash(sha256(token), new Date());
  if (!u) return {};
  const memberships = await accounts.membershipsOf(u.id);
  const wanted = req.get('X-Company-Id');
  const m = memberships.find(x => x.companyId === wanted) || memberships[0];
  return { userId: u.id, companyId: m ? m.companyId : null };
}

async function addAlert(key, installId, scanId, kind, detail) {
  const r = await db.query(`INSERT INTO telemetry_alerts (id, alert_key, install_id, scan_id, kind, detail)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (alert_key) DO NOTHING RETURNING id`,
  [crypto.randomUUID(), key, installId, scanId, kind, detail]);
  return r.rows[0] && r.rows[0].id;
}

async function evaluate(installId, events) {
  const inserted = events.filter(e => e.inserted);
  if (!inserted.length) return;
  const alertIds = [];
  for (const e of inserted) {
    if (!problemTypes.has(e.type) && !(e.type === 'tracking_limited' && e.props.seconds > rules.trackingLimitedSeconds)) continue;
    const key = e.type === 'crash' ? `crash:${e.id}` : `scan:${e.scan_id || e.id}`;
    const id = await addAlert(key, installId, e.scan_id || null, e.type, e.type === 'crash' ? 'App crash' : `Scan problem: ${e.type}`);
    if (id) alertIds.push(id);
  }
  const day = new Date(Date.now() - 86400000);
  const hour = new Date(Date.now() - 3600000);
  const rows = (await db.query('SELECT install_id, scan_id, type, props FROM telemetry_events WHERE received_at >= $1', [day])).rows;
  const problem = r => problemTypes.has(r.type) || (r.type === 'tracking_limited' && Number(r.props.seconds) > rules.trackingLimitedSeconds);
  const mine = new Set(rows.filter(r => r.install_id === installId && r.scan_id && problem(r)).map(r => r.scan_id));
  if (mine.size >= rules.problemScansPerInstallPerDay) {
    const id = await addAlert(`repeat:${installId}:${new Date().toISOString().slice(0,10)}`, installId, null, 'repeated_problems', `${mine.size} problem scans in a day`);
    if (id) alertIds.push(id);
  }
  const recent = (await db.query('SELECT install_id, scan_id, type, props FROM telemetry_events WHERE received_at >= $1', [hour])).rows;
  const global = new Set(recent.filter(r => r.scan_id && problem(r)).map(r => `${r.install_id}:${r.scan_id}`));
  if (global.size > rules.problemScansGlobalPerHour) {
    const id = await addAlert(`spike:${new Date().toISOString().slice(0,13)}`, null, null, 'spike', `${global.size} problem scans in an hour`);
    if (id) alertIds.push(id);
  }
  if (alertIds.length) queueAlerts(alertIds);
}

let deliveryQueue = Promise.resolve();
function queueAlerts(ids) {
  deliveryQueue = deliveryQueue.then(() => sendAlerts(ids)).catch(err => console.error('Telemetry alert delivery failed:', err.message));
}
async function sendAlerts(ids) {
  for (const id of ids) {
    const alert = (await db.query('SELECT * FROM telemetry_alerts WHERE id=$1', [id])).rows[0];
    if (!alert || alert.email_state !== 'pending') continue;
    if (!process.env.ADMIN_ALERT_EMAIL) {
      await db.query("UPDATE telemetry_alerts SET email_state='not_configured' WHERE id=$1", [id]);
      continue;
    }
    if (alert.install_id) {
      const since = new Date(Date.now() - rules.emailCooldownHours * 3600000);
      const claimed = await db.query(`UPDATE telemetry_installs SET last_alert_email_at=$2 WHERE install_id=$1
        AND (last_alert_email_at IS NULL OR last_alert_email_at < $3) RETURNING install_id`, [alert.install_id, new Date(), since]);
      if (!claimed.rowCount) {
        await db.query("UPDATE telemetry_alerts SET email_state='grouped' WHERE id=$1", [id]);
        continue;
      }
    }
    try {
      const path = alert.install_id ? `/admin/users/${alert.install_id}` : '/admin/alerts';
      await email.sendEmail({ to: process.env.ADMIN_ALERT_EMAIL, subject: `MakeTurn alert: ${alert.kind}`,
        text: `${alert.detail}\n\n${(process.env.PUBLIC_BASE_URL || 'https://maketurn.ai') + path}` });
      await db.query("UPDATE telemetry_alerts SET email_state='sent', email_sent_at=$2 WHERE id=$1", [id, new Date()]);
    } catch (err) {
      await db.query("UPDATE telemetry_alerts SET email_state='failed', email_error=$2 WHERE id=$1", [id, String(err.code || err.message).slice(0, 160)]);
    }
  }
}

router.post('/telemetry', express.json({ limit: '64kb' }), async (req, res, next) => {
  try {
    const error = validate(req.body);
    if (error) return res.status(error === 'too_many_events' ? 413 : 400).json({ error });
    if (!enabled()) return res.sendStatus(202);
    const b = req.body;
    const cutoff = new Date(Date.now() - 3600000);
    const count = await db.query('SELECT id FROM telemetry_events WHERE install_id=$1 AND received_at >= $2', [b.install_id, cutoff]);
    const existing = new Set(count.rows.map(r => r.id));
    const incoming = new Set(b.events.map(e => e.id));
    const newCount = [...incoming].filter(id => !existing.has(id)).length;
    if (count.rows.length + newCount > rules.rateLimitEventsPerHour) return res.status(429).json({ error: 'rate_limited' });
    const who = await identity(req);
    await db.query(`INSERT INTO telemetry_installs (install_id, app_build, ios, device, company_id, user_id)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (install_id) DO UPDATE SET
      last_seen=NOW(), app_build=$2, ios=$3, device=$4,
      company_id=COALESCE($5,telemetry_installs.company_id), user_id=COALESCE($6,telemetry_installs.user_id)`,
    [b.install_id, b.app_build, b.ios, b.device, who.companyId || null, who.userId || null]);
    const inserted = [];
    for (const e of b.events) {
      const r = await db.query(`INSERT INTO telemetry_events (id, install_id, scan_id, type, t, props)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [e.id, b.install_id, e.scan_id || null, e.type, new Date(e.t), JSON.stringify(e.props)]);
      inserted.push({ ...e, inserted: !!r.rowCount });
    }
    res.sendStatus(202);
    setImmediate(() => evaluate(b.install_id, inserted).catch(err => console.error('Telemetry alert evaluation failed:', err.message)));
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.validate = validate;
