const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');

before(t.ready);

const scan = {
  floors: [{ id: 'f', outline: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }], mark: 'measured', source: 'roomPlan' }],
  rooms: [], walls: [{ id: 'w', centre: { x: 2, y: 0 }, centreHeight: 0, axis: { x: 1, y: 0 }, length: 4, height: 2.5, mark: 'measured', source: 'roomPlan' }],
  faces: [], closedWalls: [], completionOpenings: [], fixesToCheck: [], openings: [], objects: [], electrical: [], secret: 'drop me',
};
const body = (extra = {}) => ({ kind: 'floorPlan', version: 3, title: 'Living room', scan, consentAccepted: true, ...extra });
const send = (team, extra) => t.request(t.app).post('/api/mt/shares').set(t.auth(team.walker.session, team.companyId)).set('X-App-Key', 'test-app-key').send(body(extra));

test('create, view, list, revoke, and delete scan and PDF bytes', async () => {
  const team = await t.makeTeam('share1');
  const made = await send(team, { pdfBase64: Buffer.from('%PDF-1.4\nshare test').toString('base64') });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.id, /^[A-Za-z0-9_-]{22,}$/);
  assert.equal(Buffer.from(made.body.id, 'base64url').length >= 16, true);
  const page = await t.request(t.app).get(made.body.url);
  assert.equal(page.status, 200);
  assert.match(page.text, /noindex/);
  assert.doesNotMatch(page.text, /Private address/);
  assert.doesNotMatch(page.text, /class="address"/);
  assert.match(page.text, /Made with MakeTurn/);
  assert.match(page.text, /Version 3/);
  const pdf = await t.request(t.app).get(`/s/${made.body.id}/pdf`);
  assert.equal(pdf.status, 200);
  const list = await t.request(t.app).get('/api/mt/shares').set(t.auth(team.walker.session, team.companyId)).set('X-App-Key', 'test-app-key');
  assert.equal(list.status, 200);
  assert.equal(list.body.shares[0].openCount, 1);
  const gone = await t.request(t.app).delete(`/api/mt/shares/${made.body.id}`).set(t.auth(team.walker.session, team.companyId)).set('X-App-Key', 'test-app-key');
  assert.equal(gone.status, 200);
  assert.equal((await t.db.query('SELECT * FROM mt_shares WHERE id=$1', [made.body.id])).rows.length, 0);
  assert.equal((await t.request(t.app).get(made.body.url)).status, 404);
  assert.equal((await t.request(t.app).get(`/s/${made.body.id}/pdf`)).status, 404);
});

test('another company cannot revoke a share', async () => {
  const a = await t.makeTeam('share2a'), b = await t.makeTeam('share2b');
  const made = await send(a);
  assert.equal(made.status, 201);
  const response = await t.request(t.app).delete(`/api/mt/shares/${made.body.id}`).set(t.auth(b.walker.session, b.companyId)).set('X-App-Key', 'test-app-key');
  assert.equal(response.status, 404);
  assert.equal((await t.request(t.app).get(made.body.url)).status, 200);
});

test('consent is required, scan fields are allowlisted, and non-listing shares stay noindex', async () => {
  const team = await t.makeTeam('share3');
  const missingConsent = await send(team, { consentAccepted: false });
  assert.equal(missingConsent.status, 400);
  const made = await send(team, { kind: 'brochure', indexable: true, address: '123 Main St' });
  assert.equal(made.status, 201);
  const page = await t.request(t.app).get(made.body.url);
  assert.equal(page.status, 200);
  assert.match(page.headers['x-robots-tag'], /noindex/);
  assert.doesNotMatch(page.text, /123 Main St/);
  const row = (await t.db.query('SELECT scan FROM mt_shares WHERE id=$1', [made.body.id])).rows[0];
  assert.equal((typeof row.scan === 'string' ? JSON.parse(row.scan) : row.scan).secret, undefined);
  const regular = await send(team, { indexable: true });
  const regularPage = await t.request(t.app).get(regular.body.url);
  assert.match(regularPage.headers['x-robots-tag'], /noindex/);
});

test('work-list page shows the sent room scope, doubtful amount, and both plan links', async () => {
  const team = await t.makeTeam('share-scope');
  const lines = ['Living room', 'Walls: price both, patch and paint spots, and paint the whole room.', 'Walls: about 400 sq ft (ceiling height not confirmed, assumed 8′ 0″). Please confirm on site.', 'Floor: leave as is.'];
  const made = await send(team, { kind: 'workList', scopeLines: lines });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const page = await t.request(t.app).get(made.body.url);
  assert.equal(page.status, 200);
  for (const line of lines) assert.ok(page.text.includes(line), line);
  assert.match(page.text, /id="view3d"/);
  assert.match(page.text, /id="view2d"/);
  assert.match(page.text, /Made with MakeTurn/);
  const bad = await send(team, { kind: 'workList', scopeLines: ['<script>alert(1)</script>'] });
  assert.equal(bad.status, 201);
  assert.doesNotMatch((await t.request(t.app).get(bad.body.url)).text, /<script>alert\(1\)<\/script>/);
});

test('share email validates ownership and address, limits each sender, and reports provider failure', async () => {
  const a = await t.makeTeam('share-mail-a'), b = await t.makeTeam('share-mail-b');
  const made = await send(a);
  const email = (who, id, to) => t.request(t.app).post(`/api/mt/shares/${id}/email`).set(t.auth(who.walker.session, who.companyId)).set('X-App-Key', 'test-app-key').send({ to });
  assert.equal((await email(a, made.body.id, 'bad address')).status, 400);
  assert.equal((await email(b, made.body.id, 'recipient@example.org')).status, 403);
  assert.equal((await email(a, 'x'.repeat(32), 'recipient@example.org')).status, 404);
  assert.equal((await t.request(t.app).post(`/api/mt/shares/${made.body.id}/email`).send({ to: 'recipient@example.org' })).status, 401);
  const before = t.sent.length;
  for (let i = 0; i < 10; i++) assert.deepEqual((await email(a, made.body.id, 'recipient@example.org')).body, { sent: true });
  assert.equal((await email(a, made.body.id, 'recipient@example.org')).status, 429);
  assert.equal(t.sent.length, before + 10);
  assert.match(t.sent.at(-1).text, new RegExp(`/s/${made.body.id}`));
  assert.match(t.sent.at(-1).text, /Measured with MakeTurn/);
  const other = await email({ ...a, walker: a.manager }, made.body.id, 'recipient@example.org');
  assert.equal(other.status, 200);
  const mail = require('../lib/email');
  const original = mail.sendEmail;
  mail.sendEmail = async () => { throw new Error('upstream detail'); };
  try {
    const failed = await email({ ...a, walker: a.regional }, made.body.id, 'recipient@example.org');
    assert.equal(failed.status, 502);
    assert.deepEqual(failed.body, { error: 'email_failed' });
  } finally { mail.sendEmail = original; }
});
