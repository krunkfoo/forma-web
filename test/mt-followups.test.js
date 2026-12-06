// Follow-ups to the first server and web pass: link bid fields, lower-case ids, assigneeId, sign-in by link,
// the app-site-association file, the stuck flag and the file size cap.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const B = require('../lib/mtBoard');
const RL = require('../lib/rateLearning');
const { app, mt, request, rec, push, pullAll, uuid, stableId, auth } = t;

before(t.ready);

const jar = (who, companyId) => ({ Cookie: `mt_session=${who.session}` + (companyId ? `; mt_company=${companyId}` : '') });
const get = (who, url, companyId) => request(app).get(url).set(jar(who, companyId));
const post = (who, url, body, companyId) => request(app).post(url).set(jar(who, companyId)).type('form').send(body);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const tokenOf = (url) => url.split('/').pop();

// ── 1. Link bids ────────────────────────────────────────────
const scopePayload = () => ({
  property: 'Maple Court', unit: '4B', trade: 'painting',
  scope: {
    revision: 3, revisionId: 'r3-7f2a9c', inclusions: [], exclusions: [],
    lines: [
      { ref: 'P1', room: 'Bedroom', work: 'Repaint walls', quantity: 312, unit: 'sq ft', confidence: 'measured', rateKey: 'wall', qty: 312 },
      { ref: 'P2', room: 'Hall', work: 'Trim', quantity: 40, unit: 'ft', confidence: 'about', rateKey: 'trim', qty: 40 },
      { ref: 'F1', room: 'Hall', work: 'Vinyl', quantity: 100, unit: 'sq ft', confidence: 'measured', rateKey: 'floor.vinyl', qty: 100 },
    ],
  },
});

async function boundBidLink(tag, payload = scopePayload()) {
  const team = await t.makeTeam(tag);
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const res = await request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId))
    .send({ turnId: turn, kind: 'bid', trade: 'painting', title: '4B painting', payload });
  return { team, turn, res, linkId: res.body.link && res.body.link.id, token: res.body.url && tokenOf(res.body.url) };
}

test('a bound link bid carries excluded refs, revision, line notes, exclusions, and the rate keys and quantities', async () => {
  const { team, turn, token, linkId, res } = await boundBidLink('f1');
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const sent = await request(app).post('/b/' + token).send({
    revisionId: 'r3-7f2a9c', bidder_name: 'Pat', email: 'Pat@Example.org',
    lines: [{ ref: 'P1', price: 468 }, { ref: 'P2', excluded: true, note: 'Needs a ladder' }, { ref: 'F1', price: 90, note: 'Ready Monday' }],
    exclusions: ['Moving furniture'],
  });
  assert.equal(sent.status, 200, sent.text);
  const bid = (await pullAll(team.walker, team.companyId)).get(stableId(linkId, 'pat@example.org'));
  assert.equal(bid.parentId, turn);
  assert.deepEqual(
    [bid.data.revisionId, bid.data.excludedRefs, bid.data.lineNotes, bid.data.exclusions, bid.data.totalCents],
    ['r3-7f2a9c', ['P2'], { P2: 'Needs a ladder', F1: 'Ready Monday' }, ['Moving furniture'], 55800]);
  assert.deepEqual(bid.data.linePricesCents, { P1: 46800, F1: 9000 });
  assert.deepEqual(bid.data.lines, [{ ref: 'P1', rateKey: 'wall', quantity: 312 }, { ref: 'F1', rateKey: 'floor.vinyl', quantity: 100 }]);
  assert.deepEqual(RL.implied(bid.data, {}), { wall: 1.5, 'floor.vinyl': 0.9 }, 'rate learning reads the stored rate keys and quantities');
});

test('a bound bid with nothing excluded or noted has none of the optional fields except the revision', async () => {
  const { team, token, linkId } = await boundBidLink('f2');
  await request(app).post('/b/' + token).send({ revisionId: 'r3-7f2a9c', bidder_name: 'Pat', email: 'pat@example.org', lines: [{ ref: 'P1', price: 100 }] });
  const bid = (await pullAll(team.walker, team.companyId)).get(stableId(linkId, 'pat@example.org'));
  assert.equal(bid.data.revisionId, 'r3-7f2a9c');
  for (const k of ['excludedRefs', 'lineNotes', 'exclusions']) assert.equal(k in bid.data, false, k);
});

test('a link bid answered again replaces the exclusions, and a legacy bind backfills them', async () => {
  const { team, token, linkId } = await boundBidLink('f3');
  const answer = (body) => request(app).post('/b/' + token).send({ revisionId: 'r3-7f2a9c', bidder_name: 'Pat', email: 'pat@example.org', ...body });
  await answer({ lines: [{ ref: 'P1', price: 100 }, { ref: 'P2', excluded: true }], exclusions: ['A'] });
  await answer({ lines: [{ ref: 'P1', price: 120 }] });
  const bid = (await pullAll(team.walker, team.companyId)).get(stableId(linkId, 'pat@example.org'));
  assert.equal(bid.data.totalCents, 12000);
  assert.equal('excludedRefs' in bid.data || 'exclusions' in bid.data, false);

  const KEY = { 'X-App-Key': 'test-app-key' };
  const old = (await request(app).post('/api/links').set(KEY).send({ kind: 'bid', title: 'old', payload: scopePayload() })).body;
  await request(app).post('/b/' + tokenOf(old.url)).send({ revisionId: 'r3-7f2a9c', bidder_name: 'Sam', email: 'sam@example.org', lines: [{ ref: 'P1', price: 50 }, { ref: 'P2', excluded: true, note: 'No access' }], exclusions: ['Stairs'] });
  const { turn } = await t.makeTurn(team.manager, team.companyId, 5);
  const bound = await request(app).post('/api/mt/links/bind').set(auth(team.manager.session, team.companyId)).send({ linkId: old.id, secret: old.secret, turnId: turn });
  assert.equal(bound.status, 200);
  const sam = (await pullAll(team.walker, team.companyId)).get(stableId(old.id, 'sam@example.org'));
  assert.deepEqual([sam.data.excludedRefs, sam.data.lineNotes, sam.data.exclusions, sam.data.revisionId], [['P2'], { P2: 'No access' }, ['Stairs'], 'r3-7f2a9c']);
});

test('a line with a rateKey that is not text, or a qty that is not a number, is refused', async () => {
  const bad = (line) => ({ ...scopePayload(), scope: { ...scopePayload().scope, lines: [{ ref: 'P1', ...line }] } });
  const { team, turn } = await boundBidLink('f4');
  const make = (payload) => request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId)).send({ turnId: turn, kind: 'bid', title: 'x', payload });
  assert.equal((await make(bad({ rateKey: 5 }))).status, 400);
  assert.equal((await make(bad({ qty: 'lots' }))).status, 400);
  assert.equal((await make(bad({ rateKey: 'wall', qty: 10 }))).status, 201);
  assert.equal((await make(bad({ qty: null }))).status, 201, 'null means not sent');
});

test('rate learning prefers qty, and ignores a line the bidder left out', () => {
  assert.deepEqual(RL.implied({ lines: [{ ref: 'A', rateKey: 'wall', qty: 100, quantity: 5 }], linePricesCents: { A: 20000 } }, {}), { wall: 2 });
  const two = { lines: [{ ref: 'A', rateKey: 'wall', quantity: 50 }, { ref: 'B', rateKey: 'trim', quantity: 50 }], totalCents: 10000, excludedRefs: ['B'] };
  assert.deepEqual(RL.implied(two, { wall: 1, trim: 1 }), { wall: 2 }, 'the total covers only the lines not left out');
  assert.deepEqual(RL.implied({ ...two, excludedRefs: [] }, { wall: 1, trim: 1 }), { wall: 1, trim: 1 }, 'older bids behave as before');
});

// ── 3. Lower-case ids ───────────────────────────────────────
test('every incoming UUID is stored and compared in lower case, including data.scopeId', async () => {
  const team = await t.makeTeam('lc');
  const cid = team.companyId;
  const [property, unit, floorPlan, turn] = [uuid(), uuid(), uuid(), uuid()];
  const up = (id) => id.toUpperCase();
  const res = await push(team.manager, cid.toUpperCase(), [
    rec('property', up(property), null, { name: 'Maple', ownerId: up(uuid()) }, 1),
    rec('unit', up(unit), up(property), { name: '4B', floorPlanId: up(floorPlan) }, 1),
    rec('turn', up(turn), up(unit), { number: 1 }, 1),
  ]);
  assert.deepEqual(res.body.results.map((r) => r.status), ['applied', 'applied', 'applied'], JSON.stringify(res.body));
  assert.equal(res.body.results[0].id, property, 'the result names the lower-case id');
  assert.ok(res.body.results[0].record, 'a record the server changed goes back');
  const all = await pullAll(team.manager, cid);
  assert.equal(all.get(unit).parentId, property);
  assert.equal(all.get(unit).data.floorPlanId, floorPlan);
  assert.equal(all.get(property).data.ownerId, all.get(property).data.ownerId.toLowerCase());
  assert.equal([...all.keys()].some((k) => k !== k.toLowerCase()), false);

  const same = await push(team.manager, cid, [rec('unit', unit, property, { name: '4B', floorPlanId: floorPlan }, 9)]);
  assert.equal(same.body.results[0].record, undefined, 'lower-case input needs no correction');

  const sid = stableId('settings', 'company', cid);
  const s = await push(team.regional, cid, [await t.base(cid, rec('settings', up(sid), null, { scope: 'company', scopeId: up(cid), values: { learnedRates: true } }, 20))]);
  assert.equal(s.body.results[0].status, 'applied', JSON.stringify(s.body));
  assert.equal(s.body.results[0].record.data.scopeId, cid);
  const ps = await push(team.manager, cid, [rec('settings', stableId('settings', 'property', property), null, { scope: 'property', scopeId: up(property), values: {} }, 21)]);
  assert.equal(ps.body.results[0].status, 'applied', JSON.stringify(ps.body));
});

test('a chosen bid pushed with an upper-case id still unchooses the other bid and keeps itself', async () => {
  const team = await t.makeTeam('lb');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const bid = (chosen) => ({ trade: 'painting', source: 'manual', bidder: 'X', totalCents: 100, submittedAt: t.at(1), chosen, lines: [] });
  const [a, b] = [uuid(), uuid()];
  await push(team.manager, team.companyId, [rec('bid', a, turn, bid(true), 2)]);
  await push(team.manager, team.companyId, [rec('bid', b.toUpperCase(), turn.toUpperCase(), bid(true), 3)]);
  const all = await pullAll(team.manager, team.companyId);
  assert.deepEqual([all.get(a).data.chosen, all.get(b).data.chosen], [false, true]);
});

// ── 4. assigneeId ───────────────────────────────────────────
async function board(team) {
  return B.build(await mt.listRecords(team.companyId), await mt.listPeople(team.companyId));
}

test('assigneeId passes through a push and must be a UUID', async () => {
  const team = await t.makeTeam('as');
  const { unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const who = team.walker.user.id;
  let r = await push(team.manager, team.companyId, [await t.base(team.companyId, rec('turn', turn, unit, { number: 1, assigneeId: who.toUpperCase() }, 5))]);
  assert.equal(r.body.results[0].status, 'applied');
  assert.equal((await pullAll(team.walker, team.companyId)).get(turn).data.assigneeId, who);
  r = await push(team.manager, team.companyId, [rec('turn', turn, unit, { number: 1, assigneeId: 'nobody' }, 6)]);
  assert.deepEqual([r.body.results[0].status, r.body.results[0].error], ['rejected', 'invalid']);
});

test('Assign walker sets assigneeId, the board and avatar use it, and without it the last writer is used', async () => {
  const team = await t.makeTeam('aw');
  const walker2 = await t.addMember(team.companyId, 'walker2@aw.test', 'walker');
  const { property, unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const other = uuid();
  await push(team.manager, team.companyId, [rec('unit', other, property, { name: '5C' }, 1), rec('turn', uuid(), other, { number: 1 }, 1)]);
  const pin = (sec) => rec('damagePin', uuid(), turn, { kind: 'scuff' }, sec, { updatedBy: null });
  assert.equal((await push(team.walker, team.companyId, [pin(3)])).body.results[0].status, 'applied');

  const current = async () => (await board(team)).info((await board(team)).turnById.get(turn)).assignee;
  assert.equal(await current(), team.walker.user.id, 'derived from the last writer');

  const assign = (id) => post(team.manager, `/app/turns/${turn}/assignee`, { assigneeId: id }, team.companyId);
  let r = await assign(walker2.user.id);
  assert.equal(r.status, 303, r.text);
  assert.match(r.headers.location, /m=assigned/);
  assert.equal(await current(), walker2.user.id);
  assert.equal((await pullAll(team.walker, team.companyId)).get(turn).data.assigneeId, walker2.user.id, 'the phone gets it on pull');

  const filtered = async (q) => (await get(team.manager, '/app/board?' + q, team.companyId)).text;
  assert.ok((await filtered('assignee=' + walker2.user.id)).includes(`/app/turns/${turn}/scope`));
  assert.ok(!(await filtered('assignee=' + team.walker.user.id)).includes(`/app/turns/${turn}/scope`), 'no longer the last writer\'s');
  assert.match((await get(team.manager, `/app/turns/${turn}/scope`, team.companyId)).text, /Assign walker/);

  assert.match((await assign(team.manager.user.id)).headers.location, /e=invalid/, 'only company walkers');
  assert.equal(await current(), walker2.user.id);
  r = await assign('');
  assert.match(r.headers.location, /m=unassigned/);
  assert.equal(await current(), team.walker.user.id, 'back to the derived walker');
  assert.equal((await post(team.viewer, `/app/turns/${turn}/assignee`, { assigneeId: '' }, team.companyId)).status, 403);
});

// ── 5. Sign-in by link ──────────────────────────────────────
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
async function emailedLink(addr) {
  const r = await request(app).post('/api/mt/auth/start').set('X-Forwarded-For', t.ip()).send({ email: addr });
  assert.equal(r.status, 200);
  const mail = t.sent[t.sent.length - 1];
  return { token: mail.text.match(/\/signin\/([\w-]+)/)[1], code: mail.text.match(/code: (\d{6})/)[1], mail };
}

test('the emailed link signs a desktop browser in to the web and redirects to /app', async () => {
  const team = await t.makeTeam('sl');
  const { token, mail } = await emailedLink('manager@sl.test');
  assert.match(mail.text, /signin\/[\w-]+/);
  const r = await request(app).get('/signin/' + token).set('User-Agent', DESKTOP);
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/app');
  const cookie = r.headers['set-cookie'].join(';');
  assert.match(cookie, /mt_session=/);
  assert.match(cookie, /HttpOnly/i);
  const session = cookie.match(/mt_session=([^;]+)/)[1];
  const board = await request(app).get('/app/board').set('Cookie', `mt_session=${session}; mt_company=${team.companyId}`);
  assert.equal(board.status, 200);

  const again = await request(app).get('/signin/' + token).set('User-Agent', DESKTOP);
  assert.equal(again.status, 302);
  assert.equal(again.headers.location, '/app/signin?e=link', 'a used link goes to sign-in');
  assert.match((await request(app).get(again.headers.location)).text, /used or has expired/);
});

test('on a phone the link is left alone (the app takes it, or the notice shows) and the code still works', async () => {
  await t.makeTeam('sp');
  const { token, code } = await emailedLink('manager@sp.test');
  const r = await request(app).get('/signin/' + token).set('User-Agent', IPHONE);
  assert.equal(r.status, 200);
  assert.match(r.text, /Open MakeTurn on your phone/);
  assert.equal(r.headers['set-cookie'], undefined);
  const v = await request(app).post('/api/mt/auth/verify').send({ email: 'manager@sp.test', code });
  assert.equal(v.status, 200, 'the code fallback is unchanged');
  const { token: t2 } = await emailedLink('manager@sp.test');
  assert.equal((await request(app).post('/api/mt/auth/verify').send({ token: t2 })).status, 200, 'the token API is unchanged');
});

// ── 6. apple-app-site-association ───────────────────────────
test('the app-site-association file is plain JSON for the app id, with no redirect', async () => {
  for (const host of ['maketurn.ai', '127.0.0.1']) {
    const r = await request(app).get('/.well-known/apple-app-site-association').set('Host', host);
    assert.equal(r.status, 200, host);
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.deepEqual(r.body.applinks.details, [{ appID: '24UFTRG8C3.com.raj.LandscapeAR', paths: ['/signin/*'] }]);
  }
});

// ── 7. Stuck flag ───────────────────────────────────────────
async function twoTurns(team) {
  const property = uuid(), oldUnit = uuid(), newUnit = uuid(), oldTurn = uuid(), newTurn = uuid();
  const turn = (n, opened) => ({ number: 1, openedAt: opened, quote: {}, showMarkup: false });
  const res = await push(team.manager, team.companyId, [
    rec('property', property, null, { name: 'Maple' }, 1),
    rec('unit', oldUnit, property, { name: '4B' }, 1), rec('unit', newUnit, property, { name: '5C' }, 1),
    rec('turn', oldTurn, oldUnit, turn(1, daysAgo(10)), 1), rec('turn', newTurn, newUnit, turn(1, daysAgo(1)), 1),
  ]);
  assert.ok(res.body.results.every((r) => r.status === 'applied'), JSON.stringify(res.body));
  return { oldTurn, newTurn };
}

test('stuck is off until the company sets stuckAfterDays, then it is days in stage over the limit', async () => {
  const team = await t.makeTeam('st');
  const { oldTurn, newTurn } = await twoTurns(team);
  const stuck = async () => { const M = await board(team); return [oldTurn, newTurn].map((id) => M.info(M.turnById.get(id)).stuck); };
  assert.deepEqual(await stuck(), [false, false], 'blank means off');
  const save = (days) => post(team.regional, '/app/settings/rules', { stuckAfterDays: days }, team.companyId);
  assert.equal((await save('5')).status, 303);
  assert.deepEqual(await stuck(), [true, false]);
  assert.deepEqual((await pullAll(team.manager, team.companyId)).get(stableId('settings', 'company', team.companyId)).data.values.stuckAfterDays, 5);
  assert.deepEqual(await (async () => { await save('10'); return stuck(); })(), [false, false], 'exactly at the limit is not over it');
  assert.match((await save('x')).headers.location, /e=invalid/);
  assert.match((await get(team.regional, '/app/settings/rules', team.companyId)).text, /stuck after this many days/);
  await save('');
  assert.equal('stuckAfterDays' in (await pullAll(team.manager, team.companyId)).get(stableId('settings', 'company', team.companyId)).data.values, false);
  assert.deepEqual(await stuck(), [false, false], 'blank turns it off again');
});

test('a done turn is never stuck', async () => {
  const team = await t.makeTeam('sd');
  const { oldTurn } = await twoTurns(team);
  const rows = await mt.listRecords(team.companyId);
  const turn = rows.find((r) => r.id === oldTurn);
  await push(team.manager, team.companyId, [await t.base(team.companyId, rec('turn', oldTurn, turn.parentId, { ...turn.data, doneAt: daysAgo(9) }, 30))]);
  await post(team.regional, '/app/settings/rules', { stuckAfterDays: '1' }, team.companyId);
  const M = await board(team);
  const info = M.info(M.turnById.get(oldTurn));
  assert.equal(info.status, 'done');
  assert.equal(info.stuck, false);
});

test('the board shows a Stuck badge and a "Stuck only" filter', async () => {
  const team = await t.makeTeam('sb');
  const { oldTurn, newTurn } = await twoTurns(team);
  const page = (q = '') => get(team.manager, '/app/board' + q, team.companyId).then((r) => r.text);
  assert.doesNotMatch(await page(), />Stuck</);
  await post(team.regional, '/app/settings/rules', { stuckAfterDays: '5' }, team.companyId);
  let html = await page();
  assert.equal((html.match(/b-warn"[^>]*>Stuck</g) || []).length, 1);
  assert.match(html, /Stuck only/);
  assert.ok(html.includes(`/app/turns/${newTurn}/scope`));
  html = await page('?stuck=1');
  assert.ok(html.includes(`/app/turns/${oldTurn}/scope`) && !html.includes(`/app/turns/${newTurn}/scope`));
  html = await page('?stuck=1&view=table');
  assert.ok(html.includes(`/app/turns/${oldTurn}/scope`) && />Stuck</.test(html));
});

// ── 8. File size cap ────────────────────────────────────────
test('a declared file size over 25 MB gets a clear 413 and nothing is stored', async () => {
  const team = await t.makeTeam('cap');
  const consent = await push(team.regional, team.companyId, [await t.base(team.companyId, rec('settings', stableId('settings', 'company', team.companyId), null,
    { scope: 'company', scopeId: team.companyId, values: { photos: { consent: { policyVersion: 'draft', acceptedAt: t.at(1), acceptedBy: team.regional.user.id } } } }, 0, { updatedAt: new Date(Date.now() + 1000).toISOString() }))]);
  assert.equal(consent.body.results[0].status, 'applied');
  const id = uuid(), hash = 'a'.repeat(64);
  const put = (size) => request(app).put(`/api/mt/files/${id}?kind=photo&size=${size}&sha256=${hash}&offset=0`)
    .set(auth(team.walker.session, team.companyId)).set('Content-Type', 'application/octet-stream').send(Buffer.from('abc'));
  const over = await put(25 * 1024 * 1024 + 1);
  assert.equal(over.status, 413);
  assert.equal(over.body.error, 'file_too_large');
  assert.match(over.body.message, /at most 25 MB/);
  assert.equal((await request(app).get(`/api/mt/files/${id}/status`).set(auth(team.walker.session, team.companyId))).status, 404, 'no file was created');
  const ok = await put(25 * 1024 * 1024);
  assert.equal(ok.status, 200, 'exactly 25 MB is allowed');
});
