const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const t = require('./_mt');
const { app, db, sent, request, auth } = t;

before(t.ready);

const start = (addr, forwardedFor) =>
  request(app).post('/api/mt/auth/start').set('X-Forwarded-For', forwardedFor || t.ip()).send({ email: addr });
const lastMail = () => sent[sent.length - 1];
const tokenOf = (mail) => mail.text.match(/\/signin\/([\w-]+)/)[1];
const codeOf = (mail) => mail.text.match(/code: (\d{6})/)[1];

test('005 is additive and idempotent, and creates the MakeTurn tables', async () => {
  // pg-mem cannot re-run any CREATE TABLE IF NOT EXISTS that has constraints (002 included), so the
  // idempotency check is structural: every statement is IF NOT EXISTS and nothing alters or drops.
  const sql = fs.readFileSync(path.join(__dirname, '../db/migrations/005_mt_core.sql'), 'utf8').replace(/--.*$/gm, '');
  const statements = sql.split(';').map((x) => x.trim()).filter(Boolean);
  assert.ok(statements.length >= 10);
  for (const st of statements) assert.match(st, /^CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS /i, st.slice(0, 60));
  assert.doesNotMatch(sql, /\b(ALTER|DROP|DELETE|TRUNCATE)\b/i);
  for (const table of ['mt_users', 'mt_signins', 'mt_sessions', 'mt_companies', 'mt_memberships', 'mt_records', 'mt_files', 'mt_file_parts', 'mt_link_bindings']) {
    await db.query(`SELECT 1 FROM ${table} LIMIT 1`);
  }
});

test('start answers the same for known and unknown emails, and emails a link and a code', async () => {
  await t.signIn('known@auth.test');
  const known = await start('known@auth.test');
  const unknown = await start('nobody@auth.test');
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.body, { ok: true });
  assert.deepEqual(unknown.body, { ok: true });
  const mail = lastMail();
  assert.equal(mail.to, 'nobody@auth.test');
  assert.match(mail.text, /https:\/\/maketurn\.ai\/signin\/[\w-]+/);
  assert.match(mail.text, /code: \d{6}/);
  assert.match(mail.text, /If you didn't ask for this, ignore it\./);
  const bad = await start('not-an-email');
  assert.equal(bad.status, 400);
});

test('the token works once, gives a bearer session and an httpOnly cookie, and works from GET too', async () => {
  await start('tok@auth.test');
  const token = tokenOf(lastMail());
  const v = await request(app).post('/api/mt/auth/verify').send({ token });
  assert.equal(v.status, 200);
  assert.ok(v.body.session && v.body.user.email === 'tok@auth.test' && Array.isArray(v.body.memberships));
  const cookie = v.headers['set-cookie'].join(';');
  assert.match(cookie, /mt_session=/);
  assert.match(cookie, /HttpOnly/i);
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ token })).status, 401);
  assert.equal((await request(app).get('/api/mt/me').set(auth(v.body.session))).status, 200);
  assert.equal((await request(app).get('/api/mt/me').set('Cookie', 'mt_session=' + v.body.session)).status, 200);

  await start('tok2@auth.test');
  const token2 = tokenOf(lastMail());
  const g = await request(app).get('/api/mt/auth/verify').query({ token: token2 });
  assert.equal(g.status, 200);
  assert.ok(g.body.session);
  assert.match(g.headers['set-cookie'].join(';'), /HttpOnly/i);
  assert.equal((await request(app).get('/api/mt/auth/verify').query({ token: token2 })).status, 401);
});

test('the code works once and locks after 5 wrong tries', async () => {
  await start('code@auth.test');
  const code = codeOf(lastMail());
  const wrong = code === '000000' ? '111111' : '000000';
  const ok = await request(app).post('/api/mt/auth/verify').send({ email: 'code@auth.test', code });
  assert.equal(ok.status, 200);
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ email: 'code@auth.test', code })).status, 401);

  await start('lock@auth.test');
  const real = codeOf(lastMail());
  for (let i = 0; i < 5; i++) {
    assert.equal((await request(app).post('/api/mt/auth/verify').send({ email: 'lock@auth.test', code: wrong })).status, 401);
  }
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ email: 'lock@auth.test', code: real })).status, 401);
});

test('an expired token and code are refused', async () => {
  await start('old@auth.test');
  const mail = lastMail();
  await db.query('UPDATE mt_signins SET expires_at=$1 WHERE email=$2', [new Date(Date.now() - 1000), 'old@auth.test']);
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ token: tokenOf(mail) })).status, 401);
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ email: 'old@auth.test', code: codeOf(mail) })).status, 401);
});

test('start is limited to 5 an hour per email and 20 an hour per IP', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await start('busy@auth.test')).status, 200);
  assert.equal((await start('busy@auth.test')).status, 429);
  const ipAddr = '203.0.113.9';
  for (let i = 0; i < 20; i++) assert.equal((await start(`ip${i}@auth.test`, ipAddr)).status, 200, 'request ' + i);
  assert.equal((await start('ip-extra@auth.test', ipAddr)).status, 429);
});

test('the session slides on use, and sign out revokes it', async () => {
  const { session, user } = await t.signIn('slide@auth.test');
  await db.query('UPDATE mt_sessions SET expires_at=$1 WHERE user_id=$2', [new Date(Date.now() + 86400000), user.id]);
  assert.equal((await request(app).get('/api/mt/me').set(auth(session))).status, 200);
  const { rows } = await db.query('SELECT expires_at FROM mt_sessions WHERE user_id=$1', [user.id]);
  assert.ok(rows.every((r) => new Date(r.expires_at).getTime() > Date.now() + 170 * 86400000));
  assert.equal((await request(app).post('/api/mt/auth/signout').set(auth(session))).status, 200);
  assert.equal((await request(app).get('/api/mt/me').set(auth(session))).status, 401);
  assert.equal((await request(app).get('/api/mt/me')).status, 401);
});

test('creating a company makes the caller regional and writes company settings with learnedRates on', async () => {
  const reg = await t.signIn('founder@auth.test');
  const cid = await t.makeCompany(reg.session, 'Founders PM');
  const me = await request(app).get('/api/mt/me').set(auth(reg.session));
  assert.deepEqual(me.body.memberships.map((m) => [m.companyId, m.companyName, m.role]), [[cid, 'Founders PM', 'regional']]);
  const records = [...(await t.pullAll(reg, cid)).values()];
  assert.equal(records.length, 1);
  assert.equal(records[0].type, 'settings');
  assert.equal(records[0].id, t.stableId('settings', 'company', cid));
  assert.deepEqual(records[0].data, { scope: 'company', scopeId: cid, values: { learnedRates: true } });
  assert.equal((await request(app).get('/api/mt/members').set(auth(reg.session))).status, 400, 'X-Company-Id is required');
});

test('an invite is activated when the invitee verifies; only a regional can invite', async () => {
  const team = await t.makeTeam('inv');
  const mgr = (await request(app).post('/api/mt/members').set(auth(team.manager.session, team.companyId)).send({ email: 'x@inv.test', role: 'walker' }));
  assert.equal(mgr.status, 403);
  const res = await request(app).post('/api/mt/members').set(auth(team.regional.session, team.companyId)).send({ email: 'Newbie@Inv.test', role: 'walker' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(lastMail().to, 'newbie@inv.test');
  const before = (await request(app).get('/api/mt/members').set(auth(team.regional.session, team.companyId))).body.members;
  assert.equal(before.find((m) => m.email === 'newbie@inv.test').status, 'invited');
  const v = await t.signIn('newbie@inv.test');
  assert.deepEqual(v.memberships.map((m) => m.role), ['walker']);
  const after = (await request(app).get('/api/mt/members').set(auth(team.walker.session, team.companyId))).body.members;
  assert.equal(after.find((m) => m.email === 'newbie@inv.test').status, 'active');
  const bad = await request(app).post('/api/mt/members').set(auth(team.regional.session, team.companyId)).send({ email: 'y@inv.test', role: 'boss' });
  assert.equal(bad.status, 400);
});

test('the last regional cannot be removed or demoted', async () => {
  const team = await t.makeTeam('last');
  const members = (await request(app).get('/api/mt/members').set(auth(team.regional.session, team.companyId))).body.members;
  const reg = members.find((m) => m.role === 'regional');
  const patch = (who, id, body) => request(app).patch('/api/mt/members/' + id).set(auth(who.session, team.companyId)).send(body);
  assert.equal((await patch(team.regional, reg.id, { deleted: true })).status, 409);
  assert.equal((await patch(team.regional, reg.id, { role: 'manager' })).status, 409);
  const mgr = members.find((m) => m.role === 'manager');
  assert.equal((await patch(team.manager, mgr.id, { role: 'regional' })).status, 403);
  assert.equal((await patch(team.regional, mgr.id, { role: 'regional' })).status, 200);
  assert.equal((await patch(team.regional, reg.id, { role: 'manager' })).status, 200, 'a second regional exists now');
  assert.equal((await patch(team.regional, mgr.id, { deleted: true })).status, 403, 'demoted, no longer an admin');
});

test('owner_viewer gets 403 on every data route', async () => {
  const team = await t.makeTeam('view');
  const h = auth(team.viewer.session, team.companyId);
  assert.equal((await request(app).get('/api/mt/members').set(h)).status, 403);
  assert.equal((await request(app).get('/api/mt/sync?since=0').set(h)).status, 403);
  assert.equal((await request(app).post('/api/mt/sync').set(h).send({ records: [] })).status, 403);
  assert.equal((await request(app).put(`/api/mt/files/${t.uuid()}?kind=photo&size=1&sha256=${'0'.repeat(64)}&offset=0`).set(h).send('x')).status, 403);
  assert.equal((await request(app).post('/api/mt/links').set(h).send({})).status, 403);
  assert.equal((await request(app).get('/api/mt/me').set(h)).status, 200, '/me is not a data route');
});

// ── Tenancy guard ───────────────────────────────────────────
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const SQL_WORD = /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i;
const sqlStrings = (src) => [...src.matchAll(/`([^`]*)`|'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)]
  .map((m) => m[1] ?? m[2] ?? m[3]).filter((s) => SQL_WORD.test(s));
// Two statements have no company in hand by design: the change counter (mt_companies is keyed by id) and the
// lookup that finds a link's company from the public link id.
const ALLOWED = [/UPDATE mt_companies SET seq = seq \+ \$2 WHERE id = \$1/, /UPDATE mt_companies SET deleted_at = \$2 WHERE id = \$1/, /FROM mt_link_bindings WHERE link_id = \$1/];
const unscoped = (sqls) => sqls.filter((s) =>
  !/company_id\s*=\s*\$\d/.test(s) && !(/INSERT\s+INTO/i.test(s) && /\([^)]*\bcompany_id\b/.test(s)) && !ALLOWED.some((r) => r.test(s)));

test('every query in db/mt.js carries company_id', () => {
  const sqls = sqlStrings(read('db/mt.js'));
  assert.ok(sqls.length >= 20, 'found ' + sqls.length + ' statements; is the extractor broken?');
  assert.deepEqual(unscoped(sqls), []);
  assert.equal(unscoped(['SELECT * FROM mt_records WHERE id = $1']).length, 1, 'the checker flags a missing company_id');
  assert.equal(unscoped(['UPDATE mt_records SET data = $2 WHERE id = $1']).length, 1);
});

test('no other file touches the company tables directly', () => {
  const files = ['server.js'];
  for (const dir of ['routes', 'lib', 'middleware', 'db']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith('.js'))) files.push(dir + '/' + f);
  }
  for (const f of files.filter((f) => f !== 'db/mt.js' && f !== 'db/mtAccounts.js')) {
    assert.doesNotMatch(read(f), /mt_(records|files|file_parts|memberships|link_bindings)/, f);
  }
  assert.doesNotMatch(read('db/mtAccounts.js'), /mt_(records|files|file_parts|link_bindings)/, 'db/mtAccounts.js may only list memberships across companies');
});
