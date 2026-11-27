const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const t = require('./_mt');
const { app, db, request, rec, push, pullAll, uuid, stableId } = t;

before(t.ready);

const jar = (who, companyId) => ({ Cookie: `mt_session=${who.session}` + (companyId ? `; mt_company=${companyId}` : '') });
const get = (who, url, companyId) => request(app).get(url).set(jar(who, companyId));
const post = (who, url, body, companyId) => request(app).post(url).set(jar(who, companyId)).type('form').send(body);

// property (with an owner), unit, turn with a budget, and a manual bid for each trade.
async function seed(team, tag) {
  const ownerId = uuid(), property = uuid(), unit = uuid(), turn = uuid();
  const bid = (trade, bidder, cents) => ({ id: uuid(), trade, bidder, cents });
  const bids = [bid('painting', 'Ridge ' + tag, 90000), bid('painting', 'Clear ' + tag, 95000), bid('flooring', 'Floor ' + tag, 80000)];
  const line = (ref, trade) => ({ ref, trade, room: 'Hall', title: 'Work', quantity: 10, unit: 'sq ft', rateKey: 'wall', rate: 10, totalCents: 100000 });
  const res = await push(team.manager, team.companyId, [
    rec('owner', ownerId, null, { name: 'Owner ' + tag, email: `owner@${tag}.test` }, 1),
    rec('property', property, null, { name: 'Maple ' + tag, ownerId }, 1),
    rec('unit', unit, property, { name: '4B' }, 1),
    rec('turn', turn, unit, { number: 1, openedAt: new Date().toISOString(), quote: {}, showMarkup: false,
      budget: { lines: [line('P1', 'painting'), line('F1', 'flooring')], subtotalCents: 200000, totalCents: 200000, builtAt: new Date().toISOString() } }, 1),
    ...bids.map((b) => rec('bid', b.id, turn, { trade: b.trade, source: 'manual', bidder: b.bidder, totalCents: b.cents, submittedAt: new Date().toISOString(), chosen: false, lines: [] }, 2)),
  ]);
  assert.ok(res.body.results.every((r) => r.status === 'applied'), JSON.stringify(res.body));
  return { ownerId, property, unit, turn, bids };
}

test('the web app needs a session', async () => {
  for (const url of ['/app/board', '/app/properties', '/app/settings/company', `/app/turns/${uuid()}/scope`]) {
    const r = await request(app).get(url);
    assert.equal(r.status, 302, url);
    assert.equal(r.headers.location, '/app/signin');
  }
  const w = await request(app).post(`/app/turns/${uuid()}/bids/${uuid()}/choose`).type('form').send({ chosen: '1' });
  assert.equal(w.status, 302);
  assert.equal((await request(app).get('/app/signin')).status, 200);
});

test('sign-in asks for an email, then says check your email', async () => {
  const before = t.sent.length;
  const r = await request(app).post('/app/signin').set('X-Forwarded-For', t.ip()).type('form').send({ email: 'new@web.test' });
  assert.equal(r.status, 200);
  assert.match(r.text, /Check your email/);
  assert.equal(t.sent.length, before + 1);
  const bad = await request(app).post('/app/signin').set('X-Forwarded-For', t.ip()).type('form').send({ email: 'nope' });
  assert.equal(bad.status, 400);
});

test('a manager in company A cannot see company B', async () => {
  const a = await t.makeTeam('wa'), b = await t.makeTeam('wb');
  const sa = await seed(a, 'A'), sb = await seed(b, 'B');
  const board = await get(a.manager, '/app/board', a.companyId);
  assert.equal(board.status, 200);
  assert.match(board.text, /Maple A/);
  assert.doesNotMatch(board.text, /Maple B/);
  assert.equal((await get(a.manager, `/app/turns/${sb.turn}/scope`, a.companyId)).status, 404);
  assert.equal((await get(a.manager, `/app/properties/${sb.property}`, a.companyId)).status, 404);
  // A cookie naming B's company does nothing for someone who is not a member.
  const sneaky = await get(a.manager, '/app/board', b.companyId);
  assert.doesNotMatch(sneaky.text, /Maple B/);
  const w = await post(a.manager, `/app/turns/${sb.turn}/bids/${sb.bids[0].id}/choose`, { chosen: '1' }, a.companyId);
  assert.equal(w.status, 404);
  const stored = await pullAll(b.manager, b.companyId);
  assert.equal(stored.get(sb.bids[0].id).data.chosen, false);
  assert.ok(sa.turn);
});

test('a walker gets no web access', async () => {
  const team = await t.makeTeam('ww');
  const r = await get(team.walker, '/app/board', team.companyId);
  assert.equal(r.status, 403);
  assert.match(r.text, /managers and owners/);
});

test('owner_viewer reads only their own properties and cannot write', async () => {
  const team = await t.makeTeam('wv');
  const mine = await seed(team, 'Mine');
  const other = await seed(team, 'Other');
  await db.query(`UPDATE mt_memberships SET owner_id = $1 WHERE company_id = $2 AND email = $3`, [mine.ownerId, team.companyId, 'viewer@wv.test']);
  const board = await get(team.viewer, '/app/board', team.companyId);
  assert.equal(board.status, 200);
  assert.match(board.text, /Maple Mine/);
  assert.doesNotMatch(board.text, /Maple Other/);
  assert.equal((await get(team.viewer, `/app/turns/${other.turn}/bids`, team.companyId)).status, 404);
  const page = await get(team.viewer, `/app/turns/${mine.turn}/bids`, team.companyId);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /action="\/app\/turns\/[^"]*\/choose"/);
  for (const [url, body] of [[`/app/turns/${mine.turn}/bids/${mine.bids[0].id}/choose`, { chosen: '1' }], [`/app/turns/${mine.turn}/approval/record`, { who: 'x' }],
    ['/app/owners', { name: 'x' }], ['/app/settings/approvals', {}]]) {
    assert.equal((await post(team.viewer, url, body, team.companyId)).status, 403, url);
  }
  assert.equal((await get(team.viewer, '/app/settings/company', team.companyId)).status, 403);
  assert.equal((await pullAll(team.manager, team.companyId)).get(mine.bids[0].id).data.chosen, false);
});

test('choosing a bid keeps one chosen bid for each trade of the turn', async () => {
  const team = await t.makeTeam('wc');
  const s = await seed(team, 'C');
  const choose = (id, chosen = '1') => post(team.manager, `/app/turns/${s.turn}/bids/${id}/choose`, { chosen }, team.companyId);
  let r = await choose(s.bids[0].id);
  assert.equal(r.status, 303);
  r = await choose(s.bids[1].id);
  assert.equal(r.status, 303);
  await choose(s.bids[2].id);
  const all = await pullAll(team.manager, team.companyId);
  const chosen = s.bids.filter((b) => all.get(b.id).data.chosen).map((b) => b.id);
  assert.deepEqual(chosen.sort(), [s.bids[1].id, s.bids[2].id].sort(), 'one painting bid and the flooring bid');
  await choose(s.bids[1].id, '0');
  assert.equal((await pullAll(team.manager, team.companyId)).get(s.bids[1].id).data.chosen, false);
  assert.match((await get(team.manager, `/app/turns/${s.turn}/bids`, team.companyId)).text, /Bids required/);
});

test('recording an approval sets Approved, labelled with who recorded it', async () => {
  const team = await t.makeTeam('wr');
  const s = await seed(team, 'R');
  assert.match((await get(team.manager, '/app/board', team.companyId)).text, /Vacant/);
  const r = await post(team.manager, `/app/turns/${s.turn}/approval/record`, { who: 'Owner R', how: 'Phone call', note: 'Said yes' }, team.companyId);
  assert.equal(r.status, 303, r.text);
  const all = await pullAll(team.manager, team.companyId);
  const approval = [...all.values()].find((x) => x.type === 'approval');
  assert.equal(approval.data.decision, 'approved');
  assert.equal(approval.data.decidedVia, 'recorded');
  assert.equal(approval.parentId, s.turn);
  const page = await get(team.manager, `/app/turns/${s.turn}/owner`, team.companyId);
  assert.match(page.text, /Recorded by/);
  assert.match(page.text, /Approved/);
  const board = await get(team.manager, '/app/board', team.companyId);
  assert.match(board.text, /Approved/);
  assert.match(board.text, /Recorded by/);
  assert.equal((await post(team.manager, `/app/turns/${s.turn}/approval/record`, { who: 'again' }, team.companyId)).headers.location.includes('e=invalid'), true);
});

test('settings: money starts blank, a regional saves, a manager cannot', async () => {
  const team = await t.makeTeam('ws');
  const page = await get(team.regional, '/app/settings/approvals', team.companyId);
  assert.equal(page.status, 200);
  assert.match(page.text, /name="approvalThresholdCents"[^>]*value=""/);
  const rates = await get(team.regional, '/app/settings/rates', team.companyId);
  assert.doesNotMatch(rates.text, /name="rate_wall"[^>]*value="[0-9]/);
  const ok = await post(team.regional, '/app/settings/approvals', { approvalThresholdCents: '2500', bidsRequiredCount: '2' }, team.companyId);
  assert.match(ok.headers.location, /m=saved/);
  const rec1 = (await pullAll(team.regional, team.companyId)).get(stableId('settings', 'company', team.companyId));
  assert.equal(rec1.data.values.approvalThresholdCents, 250000);
  assert.equal(rec1.data.values.learnedRates, true, 'other values are kept');
  assert.equal((await post(team.manager, '/app/settings/approvals', { approvalThresholdCents: '1' }, team.companyId)).status, 403);
  assert.equal((await post(team.regional, '/app/settings/approvals', { approvalThresholdCents: 'abc' }, team.companyId)).headers.location.includes('e=invalid'), true);
  assert.equal((await get(team.manager, '/app/settings/rates', team.companyId)).status, 200);
});

test('team invite by email, and the last regional stays', async () => {
  const team = await t.makeTeam('wt');
  const before = t.sent.length;
  const r = await post(team.regional, '/app/settings/team/invite', { email: 'new@wt.test', role: 'manager' }, team.companyId);
  assert.match(r.headers.location, /m=invited/);
  assert.equal(t.sent.length, before + 1);
  const dup = await post(team.regional, '/app/settings/team/invite', { email: 'new@wt.test', role: 'manager' }, team.companyId);
  assert.match(dup.headers.location, /e=already/);
  const people = await db.query(`SELECT id FROM mt_memberships WHERE company_id = $1 AND role = 'regional'`, [team.companyId]);
  const last = await post(team.regional, `/app/settings/team/${people.rows[0].id}`, { remove: '1' }, team.companyId);
  assert.match(last.headers.location, /e=lastRegional/);
});

test('the empty pages say something plain', async () => {
  const team = await t.makeTeam('we');
  for (const [url, text] of [['/app/board', /No turns on the board yet/], ['/app/properties', /No properties yet/], ['/app/contractors', /No contractors/],
    ['/app/owners', /No owners yet/], ['/app/reports', /Not enough dates yet/], ['/app/settings/finishes', /No finish packages yet/], ['/app/settings/integrations', /CSV unit import/]]) {
    const r = await get(team.regional, url, team.companyId);
    assert.equal(r.status, 200, url);
    assert.match(r.text, text, url);
  }
});

test('the CSV import answers 501 for now', async () => {
  const team = await t.makeTeam('wi');
  const r = await post(team.manager, '/app/import/units', {}, team.companyId);
  assert.equal(r.status, 501);
  assert.equal((await request(app).post('/app/import/units')).status, 302);
});

test('app copy has no dashes as punctuation', () => {
  const root = path.join(__dirname, '..');
  const files = fs.readdirSync(path.join(root, 'views/app')).map((f) => 'views/app/' + f).concat(['public/app/app.js', 'lib/mtView.js', 'lib/mtCharts.js', 'routes/mtWeb.js']);
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /[–—]/, f);
    if (f.endsWith('.ejs')) assert.doesNotMatch(src.replace(/<!--[\s\S]*?-->|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, ''), /\s-\s/, f);
  }
});
