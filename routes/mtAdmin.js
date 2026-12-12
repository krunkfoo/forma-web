const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const accounts = require('../db/mtAccounts');
const { sha256 } = require('../middleware/mtAuth');
const rules = require('../lib/telemetryRules');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = f => (req, res, next) => Promise.resolve(f(req, res)).catch(next);
const count = (rows, pred) => rows.filter(pred).length;
const daysAgo = n => Date.now() - n * 86400000;
const seen = (d, n) => new Date(d).getTime() >= daysAgo(n);
const problem = e => rules.immediateProblemTypes.includes(e.type) ||
  (e.type === 'tracking_limited' && Number(e.props.seconds) > rules.trackingLimitedSeconds);
const scanKey = e => e.scan_id && `${e.install_id}:${e.scan_id}`;
const scanSet = (events, pred) => new Set(events.filter(e => e.scan_id && pred(e)).map(scanKey));
const label = i => i.email || `Anonymous install ${String(i.install_id).slice(0, 4)}`;

router.use((req, res, next) => Promise.resolve().then(async () => {
  res.set('Cache-Control', 'private, no-store');
  const allow = new Set((process.env.ADMIN_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  const h = req.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.cookies && req.cookies.mt_session;
  const user = token && await accounts.sessionByHash(sha256(token), new Date());
  if (!user || !allow.has(user.email.toLowerCase())) return res.status(404).send('Not found');
  if (req.method === 'POST' && !h.startsWith('Bearer ')) {
    const origin = req.get('Origin');
    if (!origin || origin !== `${req.protocol}://${req.get('Host')}`) return res.status(403).send('Forbidden');
  }
  req.admin = user;
  next();
}).catch(next));

async function data() {
  const [installs, events, alerts, sessions] = await Promise.all([
    db.query(`SELECT i.*, u.email, u.name, c.name AS company_name
      FROM telemetry_installs i LEFT JOIN mt_users u ON u.id=i.user_id
      LEFT JOIN mt_companies c ON c.id=i.company_id`),
    db.query('SELECT * FROM telemetry_events ORDER BY t DESC'),
    db.query('SELECT * FROM telemetry_alerts ORDER BY created_at DESC'),
    db.query('SELECT user_id FROM mt_sessions'),
  ]);
  return { installs: installs.rows.map(i => ({ ...i, sessions: sessions.rows.filter(s => s.user_id === i.user_id).length })), events: events.rows, alerts: alerts.rows };
}
function page(res, title, section, locals = {}) { res.render('admin/index', { title, section, ...locals }); }
async function audit(admin, action, installId, alertId) {
  await db.query('INSERT INTO telemetry_admin_audit (id,admin_user_id,action,target_install_id,target_alert_id) VALUES ($1,$2,$3,$4,$5)',
    [crypto.randomUUID(), admin.id, action, installId || null, alertId || null]);
}

router.get('/', wrap(async (req, res) => {
  const d = await data();
  const scans = scanSet(d.events, () => true);
  const problems = scanSet(d.events, problem);
  const scanStats = [0, 7, 30].map(n => {
    const cutoff = n === 0 ? daysAgo(1) : daysAgo(n);
    const all = scanSet(d.events, e => new Date(e.t).getTime() >= cutoff);
    const bad = scanSet(d.events, e => new Date(e.t).getTime() >= cutoff && problem(e));
    return { period: n === 0 ? 'Today' : `${n} days`, scans: all.size, problems: bad.size,
      rate: all.size ? Math.round(bad.size / all.size * 100) : 0 };
  });
  const builds = {};
  for (const i of d.installs) builds[i.app_build] = (builds[i.app_build] || 0) + 1;
  page(res, 'Overview', 'overview', { d, builds, scanStats, totals: {
    users: new Set(d.installs.filter(i => i.user_id).map(i => i.user_id)).size,
    installs: d.installs.length, newToday: count(d.installs, i => seen(i.first_seen, 1)), new7: count(d.installs, i => seen(i.first_seen, 7)),
    activeToday: count(d.installs, i => seen(i.last_seen, 1)), active7: count(d.installs, i => seen(i.last_seen, 7)), active30: count(d.installs, i => seen(i.last_seen, 30)),
    open: count(d.alerts, a => a.status !== 'resolved'), allScans: scans.size, allProblems: problems.size,
  } });
}));

router.get('/users', wrap(async (req, res) => {
  const d = await data();
  const q = String(req.query.q || '').toLowerCase().slice(0, 100);
  const sort = ['last_seen', 'scans', 'problems'].includes(req.query.sort) ? req.query.sort : 'last_seen';
  const rows = d.installs.map(i => ({ ...i, scans: scanSet(d.events.filter(e => e.install_id === i.install_id), () => true).size,
    problems: scanSet(d.events.filter(e => e.install_id === i.install_id), problem).size }))
    .filter(i => !q || `${i.name || ''} ${i.email || ''} ${i.install_id} ${i.device}`.toLowerCase().includes(q))
    .sort((a,b) => sort === 'last_seen' ? new Date(b.last_seen) - new Date(a.last_seen) : b[sort] - a[sort]);
  page(res, 'Users and installs', 'users', { rows, q, sort, label });
}));

router.get('/users/:id', wrap(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).send('Not found');
  const d = await data();
  const install = d.installs.find(i => i.install_id === req.params.id);
  if (!install) return res.status(404).send('Not found');
  await audit(req.admin, 'view_user', install.install_id);
  const devices = d.installs.filter(i => install.user_id ? i.user_id === install.user_id : i.install_id === install.install_id);
  const ids = new Set(devices.map(i => i.install_id));
  const timeline = d.events.filter(e => ids.has(e.install_id));
  const scans = [...scanSet(timeline, () => true)].map(key => {
    const id = key.split(':')[1];
    const events = timeline.filter(e => e.scan_id === id);
    const start = events.find(e => e.type === 'scan_started');
    const finish = events.find(e => e.type === 'scan_finished');
    const bad = events.some(problem);
    return { id, events, duration: finish?.props?.seconds ?? (start && finish ? Math.round((new Date(finish.t)-new Date(start.t))/1000) : null),
      walls: finish?.props?.walls, floors: finish?.props?.floors, area: finish?.props?.area_sqft,
      outcome: bad ? (events.some(e => rules.errorOutcomeTypes.includes(e.type)) ? 'error' : 'stalled') : finish ? 'ok' : 'in progress' };
  });
  const membership = install.user_id ? await accounts.activeMembershipsOf(install.user_id) : [];
  page(res, label(install), 'detail', { install, devices, timeline, scans, membership, label,
    alerts: d.alerts.filter(a => ids.has(a.install_id)),
    shares: timeline.filter(e => e.type === 'share_sent').length,
    credits: timeline.filter(e => e.type === 'credits_event').length });
}));

router.get('/alerts', wrap(async (req, res) => page(res, 'Alerts', 'alerts', { alerts: (await db.query('SELECT * FROM telemetry_alerts ORDER BY created_at DESC')).rows })));
router.post('/alerts/:id', wrap(async (req, res) => {
  if (!UUID.test(req.params.id) || !['acknowledged', 'resolved', 'open'].includes(req.body.status) || typeof req.body.notes !== 'string' || req.body.notes.length > 1000)
    return res.status(400).send('Invalid alert update');
  const r = await db.query('UPDATE telemetry_alerts SET status=$2, notes=$3, updated_at=NOW() WHERE id=$1 RETURNING id',
    [req.params.id, req.body.status, req.body.notes]);
  if (!r.rowCount) return res.status(404).send('Not found');
  await audit(req.admin, 'update_alert', null, req.params.id);
  res.redirect('/admin/alerts');
}));

router.get('/problems', wrap(async (req, res) => {
  const d = await data();
  const groups = {};
  for (const e of d.events.filter(problem)) {
    const i = d.installs.find(x => x.install_id === e.install_id);
    const key = `${e.type}:${i?.app_build || 'unknown'}`;
    const g = groups[key] ||= { type: e.type, build: i?.app_build || 'unknown', count: 0, users: new Set() };
    g.count++;
    g.users.add(i?.user_id || e.install_id);
  }
  page(res, 'Problems', 'problems', { groups: Object.values(groups).sort((a,b) => b.count-a.count) });
}));

module.exports = router;
