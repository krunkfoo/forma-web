// DELETE /api/mt/me: account deletion (App Store Guideline 5.1.1(v)), and the fixed-code App Review sign-in.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const t = require('./_mt');
const { app, db, mt, sent, request, pullAll, auth, uuid, ip } = t;

before(t.ready);

const del = (who) => request(app).delete('/api/mt/me').set('X-Forwarded-For', ip()).set(auth(who.session));
const count = async (sql, params) => Number((await db.query(sql, params)).rows[0].n);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const bidLink = (who, cid, turn) => request(app).post('/api/mt/links').set(auth(who.session, cid)).send({
  turnId: turn, kind: 'bid', trade: 'painting', title: 'Painting',
  payload: { property: 'Maple Court', unit: '4B', trade: 'painting', lines: [{ ref: 'P1', room: 'Living', work: 'Walls', quantity: 'about 300 sq ft', rate_key: 'painting.walls', qty: 300 }] },
});

// A company with one member (a regional) and a turn, a stored photo file and a bound bid link with an answer.
async function soloCompany(tag) {
  const me = await t.signIn(`solo@${tag}.test`);
  const cid = await t.makeCompany(me.session);
  const { turn } = await t.makeTurn(me, cid, 1);
  const fileId = uuid();
  await db.query(`INSERT INTO mt_files (company_id, id, kind, size_bytes, sha256, content_type, completed_at, created_by) VALUES ($1,$2,'photo',3,$3,'image/jpeg',NOW(),$4)`,
    [cid, fileId, sha('abc'), me.user.id]);
  await db.query(`INSERT INTO mt_file_parts (company_id, file_id, offset_bytes, data) VALUES ($1,$2,0,$3)`, [cid, fileId, Buffer.from('abc')]);
  const link = await bidLink(me, cid, turn);
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const token = link.body.url.split('/').pop();
  const answer = await request(app).post('/b/' + token).type('form').send({ bidder_name: 'Pat', email: 'pat@example.org', price_0: '450' });
  assert.equal(answer.status, 200);
  return { me, cid, fileId, token, linkId: link.body.link.id };
}

test('deleting removes the user, sessions, sign-in rows and memberships, and answers 204', async () => {
  const me = await t.signIn('gone@me.test');
  const second = await t.signIn('gone@me.test');  // a second session (phone and web)
  await t.makeCompany(me.session);
  const logs = [];
  const log = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  let res;
  try { res = await del(me); } finally { console.log = log; }
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_users WHERE email = 'gone@me.test'`), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_sessions WHERE user_id = $1`, [me.user.id]), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_signins WHERE email = 'gone@me.test'`), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_memberships WHERE user_id = $1`, [me.user.id]), 0);
  assert.equal((await request(app).get('/api/mt/me').set(auth(me.session))).status, 401);
  assert.equal((await request(app).get('/api/mt/me').set(auth(second.session))).status, 401);
  assert.equal((await del(me)).status, 401, 'a repeat call finds no session');
  const audit = logs.filter((l) => /account/i.test(l));
  assert.equal(audit.length, 1, 'one audit line');
  assert.doesNotMatch(audit[0], /gone@me\.test|gone/);

  // The same email starts again with nothing.
  const again = await t.signIn('gone@me.test');
  assert.notEqual(again.user.id, me.user.id);
  assert.deepEqual(again.memberships, []);
});

test('a cookie session can delete the account too', async () => {
  const me = await t.signIn('cookie@me.test');
  const res = await request(app).delete('/api/mt/me').set('X-Forwarded-For', ip()).set('Cookie', 'mt_session=' + me.session);
  assert.equal(res.status, 204);
  assert.match((res.headers['set-cookie'] || []).join(';'), /mt_session=;/);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_users WHERE email = 'cookie@me.test'`), 0);
});

test('the last member deletes the company: records, files, links and responses go, public links 404', async () => {
  const s = await soloCompany('last');
  const other = await soloCompany('other');  // a second company that must not be touched
  assert.equal((await request(app).get('/b/' + s.token)).status, 200);
  assert.equal((await del(s.me)).status, 204);

  const c = [s.cid];
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_companies WHERE id = $1', c), 0);
  for (const table of ['mt_records', 'mt_files', 'mt_file_parts', 'mt_memberships', 'mt_link_bindings']) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = $1`, c), 0, table);
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM share_links WHERE id = $1', [s.linkId]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM bid_responses WHERE link_id = $1', [s.linkId]), 0);
  assert.equal((await request(app).get('/b/' + s.token)).status, 404);

  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_companies WHERE id = $1', [other.cid]), 1);
  assert.ok(await count('SELECT COUNT(*) AS n FROM mt_records WHERE company_id = $1', [other.cid]) >= 3);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_file_parts WHERE company_id = $1', [other.cid]), 1);
  assert.equal((await request(app).get('/b/' + other.token)).status, 200);
});

test('last-member account deletion removes a saved brochure before its company', async () => {
  const s = await soloCompany('brochure-last');
  await db.query('INSERT INTO brochures (id, company_id, doc) VALUES ($1,$2,$3)', [uuid(), s.cid, JSON.stringify({ property: { address: 'Private address' } })]);
  assert.equal((await del(s.me)).status, 204);
  assert.equal(await count('SELECT COUNT(*) AS n FROM brochures WHERE company_id = $1', [s.cid]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_companies WHERE id = $1', [s.cid]), 0);
});

test('a shared company survives with its records, and nothing points at the deleted user', async () => {
  const team = await t.makeTeam('shared');
  const cid = team.companyId;
  const { turn } = await t.makeTurn(team.manager, cid, 1);
  const fileId = uuid();
  await db.query(`INSERT INTO mt_files (company_id, id, kind, size_bytes, sha256, content_type, created_by, updated_by) VALUES ($1,$2,'photo',3,$3,'image/jpeg',$4,$4)`,
    [cid, fileId, sha('abc'), team.manager.user.id]);
  assert.equal((await bidLink(team.manager, cid, turn)).status, 201);
  const manager = team.manager.user.id;
  assert.ok(await count('SELECT COUNT(*) AS n FROM mt_records WHERE company_id = $1 AND updated_by = $2', [cid, manager]) >= 3);
  // A pending invite for the deleted user's email, in the same company, must stay valid.
  await db.query(`INSERT INTO mt_memberships (id, company_id, email, role, status) VALUES ($1,$2,'invitee@shared.test','walker','invited')`, [uuid(), cid]);
  const before = await pullAll(team.regional, cid);

  assert.equal((await del(team.manager)).status, 204);

  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_companies WHERE id = $1', [cid]), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_records WHERE company_id = $1 AND updated_by = $2', [cid, manager]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_files WHERE company_id = $1 AND (created_by = $2 OR updated_by = $2)', [cid, manager]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_files WHERE company_id = $1', [cid]), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_link_bindings WHERE company_id = $1', [cid]), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM mt_memberships WHERE company_id = $1 AND user_id = $2', [cid, manager]), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_memberships WHERE company_id = $1 AND email = 'invitee@shared.test'`, [cid]), 1);

  const after = await pullAll(team.walker, cid);  // another member can still sync
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (const [id, r] of after) assert.deepEqual({ ...r, updatedBy: null }, { ...before.get(id), updatedBy: null }, id);
  assert.equal((await request(app).get('/api/mt/members').set(auth(team.regional.session, cid))).status, 200);
  assert.equal((await request(app).get('/api/mt/sync?since=0').set(auth(team.manager.session, cid))).status, 401);
});

// pg-mem ignores ROLLBACK on a pooled client, so this checks the transaction statements instead of the data:
// every statement runs on one client, between BEGIN and ROLLBACK, with no COMMIT.
test('a failure halfway rolls the whole deletion back', async () => {
  const s = await soloCompany('fail');
  const log = [];
  const connect = db.pool.connect;
  db.pool.connect = async function (...a) {
    const client = await connect.apply(this, a);
    const query = client.query;
    client.query = function (sql, ...rest) { log.push(String(sql).trim().split(/\s+/)[0].toUpperCase()); return query.call(this, sql, ...rest); };
    return client;
  };
  const original = mt.deleteCompany;
  mt.deleteCompany = async (c, companyId) => {
    await original(c, companyId);
    throw new Error('boom');
  };
  const err = console.error;
  console.error = () => {};
  let res;
  try { res = await del(s.me); } finally { db.pool.connect = connect; mt.deleteCompany = original; console.error = err; }
  assert.equal(res.status, 500);
  assert.equal(log[0], 'BEGIN');
  assert.equal(log[log.length - 1], 'ROLLBACK');
  assert.ok(log.includes('DELETE'), 'the deletes ran inside the transaction');
  assert.ok(!log.includes('COMMIT'));
});

test('no session gets 401 and nothing is deleted', async () => {
  const me = await t.signIn('anon@me.test');
  const none = await request(app).delete('/api/mt/me').set('X-Forwarded-For', ip());
  assert.equal(none.status, 401);
  assert.deepEqual(none.body, { error: 'unauthorized' });
  const bad = await request(app).delete('/api/mt/me').set('X-Forwarded-For', ip()).set('Authorization', 'Bearer nope');
  assert.equal(bad.status, 401);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM mt_users WHERE email = 'anon@me.test'`), 1);
  assert.equal((await request(app).get('/api/mt/me').set(auth(me.session))).status, 200);
});

// ── App Review account ──────────────────────────────────────
const startFor = (addr) => request(app).post('/api/mt/auth/start').set('X-Forwarded-For', ip()).send({ email: addr });
const verify = (addr, code) => request(app).post('/api/mt/auth/verify').send({ email: addr, code });
const setReview = (e, c) => {
  for (const [k, v] of [['MT_REVIEW_EMAIL', e], ['MT_REVIEW_CODE', c]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
};

test('the review code works only when both env vars are set, and sends no email', async () => {
  const addr = 'review@apple.test';
  try {
    // Unset: a normal sign-in. The email is sent and 424242 is not accepted.
    setReview(undefined, undefined);
    let n = sent.length;
    assert.equal((await startFor(addr)).status, 200);
    assert.equal(sent.length, n + 1);
    assert.equal((await verify(addr, '424242')).status, 401);

    // Only one of the two set: still off.
    setReview(addr, undefined);
    n = sent.length;
    await startFor(addr);
    assert.equal(sent.length, n + 1);
    assert.equal((await verify(addr, '424242')).status, 401);
    setReview(undefined, '424242');
    n = sent.length;
    await startFor(addr);
    assert.equal(sent.length, n + 1);
    assert.equal((await verify(addr, '424242')).status, 401);

    // A code that is not 6 digits is off.
    setReview(addr, '4242');
    n = sent.length;
    await startFor(addr);
    assert.equal(sent.length, n + 1);

    // Both set: no email, the fixed code signs in (any case of the email), a wrong code does not.
    setReview(addr.toUpperCase(), '424242');
    n = sent.length;
    assert.equal((await startFor(addr)).status, 200);
    assert.equal(sent.length, n, 'no email sent');
    assert.equal((await verify(addr, '424243')).status, 401);
    const ok = await verify(addr, '424242');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, addr);

    // Other emails are unaffected.
    n = sent.length;
    await startFor('someone@else.test');
    assert.equal(sent.length, n + 1);
    assert.equal((await verify('someone@else.test', '424242')).status, 401);

    // The review account can delete itself, and sign in again afterwards.
    assert.equal((await del(ok.body)).status, 204);
    await startFor(addr);
    assert.equal((await verify(addr, '424242')).status, 200);
  } finally {
    setReview(undefined, undefined);
  }
});

test('the fixed review code locks after 5 wrong tries like any code', async () => {
  const addr = 'review2@apple.test';
  try {
    setReview(addr, '424242');
    await startFor(addr);
    for (let i = 0; i < 5; i++) assert.equal((await verify(addr, '111111')).status, 401);
    assert.equal((await verify(addr, '424242')).status, 401);
  } finally {
    setReview(undefined, undefined);
  }
});
