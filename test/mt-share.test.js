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
