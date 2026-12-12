const test = require('node:test');
const assert = require('node:assert/strict');
const { app, db, ready, uuid, request, signIn, auth } = require('./_mt');
const rules = require('../lib/telemetryRules');

const payload = (install = uuid(), events = [{ id: uuid(), t: new Date().toISOString(), type: 'scan_started', scan_id: uuid(), props: {} }]) =>
  ({ install_id: install, app_build: '66', ios: '26.1', device: 'iPhone17,1', sent_at: new Date().toISOString(), events });

test('telemetry accepts anonymous batches once and rejects location and unknown properties', async () => {
  await ready();
  const body = payload();
  assert.equal((await request(app).post('/api/mt/telemetry').send(body)).status, 202);
  assert.equal((await request(app).post('/api/mt/telemetry').send(body)).status, 202);
  const rows = await db.query('SELECT * FROM telemetry_events WHERE install_id=$1', [body.install_id]);
  assert.equal(rows.rowCount, 1);
  for (const props of [{ lat: 1 }, { longitude: 1 }, { address: 'x' }, { room_name: 'Bedroom' }]) {
    const r = await request(app).post('/api/mt/telemetry').send(payload(uuid(), [{ ...body.events[0], id: uuid(), props }]));
    assert.equal(r.status, 400);
  }
  assert.equal((await request(app).post('/api/mt/telemetry').send(payload(uuid(), Array.from({ length: 101 }, () => body.events[0])))).status, 413);
});

test('admin requires a MakeTurn session and allowlisted email', async () => {
  const r = await request(app).get('/admin');
  assert.equal(r.status, 404);
  const account = await signIn('obs-admin@example.test');
  assert.equal((await request(app).get('/admin').set(auth(account.session))).status, 404);
  process.env.ADMIN_EMAILS = 'obs-admin@example.test';
  try { assert.equal((await request(app).get('/admin').set(auth(account.session))).status, 200); }
  finally { delete process.env.ADMIN_EMAILS; }
});

test('size, rate, config and signed-in attachment', async () => {
  const body = payload();
  assert.equal((await request(app).post('/api/mt/telemetry').set('Content-Type', 'application/json').send(JSON.stringify({ ...body, pad: 'x'.repeat(66000) }))).status, 413);
  const old = rules.rateLimitEventsPerHour;
  rules.rateLimitEventsPerHour = 1;
  try {
    const account = await signIn('obs-user@example.test');
    assert.equal((await request(app).post('/api/mt/telemetry').set(auth(account.session)).send(body)).status, 202);
    assert.equal((await request(app).post('/api/mt/telemetry').set(auth(account.session)).send(body)).status, 202);
    assert.equal((await request(app).post('/api/mt/telemetry').send(payload(body.install_id))).status, 429);
    const row = (await db.query('SELECT user_id FROM telemetry_installs WHERE install_id=$1', [body.install_id])).rows[0];
    assert.equal(row.user_id, account.user.id);
  } finally { rules.rateLimitEventsPerHour = old; }
  process.env.TELEMETRY_ENABLED = 'false';
  try {
    assert.equal((await request(app).get('/api/mt/telemetry/config')).body.enabled, false);
    assert.equal((await request(app).post('/api/mt/telemetry').send(payload())).status, 202);
  } finally { delete process.env.TELEMETRY_ENABLED; }
});

test('problem alert is grouped and email failure is visible', async () => {
  const install = uuid(), scan = uuid();
  const body = payload(install, [{ id: uuid(), t: new Date().toISOString(), type: 'scan_stalled', scan_id: scan, props: { walls: 3, seconds_without_new_wall: 40 } }]);
  const email = require('../lib/email');
  const previous = email.sendEmail;
  email.sendEmail = async () => { throw new Error('synthetic delivery failure'); };
  process.env.ADMIN_ALERT_EMAIL = 'alerts@example.test';
  try {
    assert.equal((await request(app).post('/api/mt/telemetry').send(body)).status, 202);
    for (let i = 0; i < 30; i++) {
      const rows = (await db.query('SELECT * FROM telemetry_alerts WHERE install_id=$1', [install])).rows;
      if (rows.length && rows[0].email_state === 'failed') break;
      await new Promise(r => setTimeout(r, 10));
    }
    const rows = (await db.query('SELECT * FROM telemetry_alerts WHERE install_id=$1', [install])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].email_state, 'failed');
    assert.equal((await request(app).post('/api/mt/telemetry').send(body)).status, 202);
    assert.equal((await db.query('SELECT * FROM telemetry_alerts WHERE install_id=$1', [install])).rowCount, 1);
  } finally { delete process.env.ADMIN_ALERT_EMAIL; email.sendEmail = previous; }
});

test('admin user detail is audited and alerts can be resolved', async () => {
  const admin = await signIn('obs-auditor@example.test');
  const install = uuid(), scan = uuid();
  const e = { id: uuid(), t: new Date().toISOString(), type: 'scan_finished', scan_id: scan,
    props: { walls: 4, floors: 2, seconds: 92, area_sqft: 330 } };
  assert.equal((await request(app).post('/api/mt/telemetry').send(payload(install, [e]))).status, 202);
  process.env.ADMIN_EMAILS = 'obs-auditor@example.test';
  try {
    const detail = await request(app).get(`/admin/users/${install}`).set(auth(admin.session));
    assert.equal(detail.status, 200);
    assert.match(detail.text, /330 sq ft/);
    assert.equal((await db.query('SELECT * FROM telemetry_admin_audit WHERE target_install_id=$1', [install])).rowCount, 1);
    const alertId = uuid();
    await db.query('INSERT INTO telemetry_alerts (id,alert_key,install_id,kind,detail) VALUES ($1,$2,$3,$4,$5)',
      [alertId, 'test:' + alertId, install, 'save_failed', 'Synthetic alert']);
    const updated = await request(app).post(`/admin/alerts/${alertId}`).set(auth(admin.session)).type('form').send({ status: 'resolved', notes: 'Reviewed' });
    assert.equal(updated.status, 302);
    assert.equal((await db.query('SELECT status FROM telemetry_alerts WHERE id=$1', [alertId])).rows[0].status, 'resolved');
  } finally { delete process.env.ADMIN_EMAILS; }
});
