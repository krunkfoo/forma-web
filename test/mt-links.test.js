const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, db, request, rec, push, pullAll, stableId, auth, uuid } = t;

before(t.ready);

const KEY = { 'X-App-Key': 'test-app-key' };
const tokenOf = (url) => url.split('/').pop();
const bidPayload = () => ({
  property: 'Maple Court', unit: '4B', trade: 'painting',
  lines: [
    { ref: 'P1', room: 'Living', work: 'Walls', quantity: 'about 300 sq ft', rate_key: 'painting.walls', qty: 300 },
    { ref: 'P2', room: 'Hall', work: 'Trim', quantity: 'about 40 ft', rate_key: 'painting.trim', qty: 40 },
  ],
});
const approvalPayload = () => ({ property: 'Maple Court', unit: '4B', rooms: [], bids: [], total: 900, completion_date: '2026-12-20', images: [] });
const createLink = (who, cid, body) => request(app).post('/api/mt/links').set(auth(who.session, cid)).send(body);
const answerBid = (token, email, p1, p2) =>
  request(app).post('/b/' + token).type('form').send({ bidder_name: 'Pat', email, price_0: p1, price_1: p2 });

async function setup(tag) {
  const team = await t.makeTeam(tag);
  const ids = await t.makeTurn(team.manager, team.companyId, 1);
  return { team, ...ids, cid: team.companyId };
}

test('a bound bid link: the response appears as a bid record, answering again keeps chosen', async () => {
  const { team, turn, cid } = await setup('lb');
  const res = await createLink(team.manager, cid, { turnId: turn, kind: 'bid', trade: 'painting', title: '4B painting', payload: bidPayload() });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.url, /\/b\/[\w-]+$/);
  assert.equal(res.body.secret, undefined, 'no secret is returned');
  const linkId = res.body.link.id;
  assert.deepEqual([res.body.link.type, res.body.link.parentId, res.body.link.data.kind, res.body.link.data.url], ['link', turn, 'bid', res.body.url]);
  assert.equal(res.body.approval, undefined);

  const token = tokenOf(res.body.url);
  assert.equal((await answerBid(token, 'Pat@Example.org', '450', '120.5')).status, 200);
  const bidId = stableId(linkId, 'pat@example.org');
  let bid = (await pullAll(team.walker, cid)).get(bidId);
  assert.equal(bid.parentId, turn);
  assert.deepEqual(
    [bid.data.source, bid.data.linkId, bid.data.trade, bid.data.bidder, bid.data.totalCents, bid.data.chosen, bid.updatedBy],
    ['link', linkId, 'painting', 'Pat', 57050, false, null]);
  assert.deepEqual(bid.data.linePricesCents, { P1: 45000, P2: 12050 });
  assert.deepEqual(bid.data.lines, [{ ref: 'P1', rateKey: 'painting.walls', quantity: 300 }, { ref: 'P2', rateKey: 'painting.trim', quantity: 40 }]);

  await push(team.manager, cid, [await t.base(cid, rec('bid', bidId, turn, { ...bid.data, chosen: true, totalCents: 1 }, 20))]);
  assert.equal((await answerBid(token, 'pat@example.org', '400', '100')).status, 200);
  bid = (await pullAll(team.walker, cid)).get(bidId);
  assert.deepEqual([bid.data.totalCents, bid.data.chosen], [50000, true]);
});

test('a bound approval link: the owner decision lands on the approval record', async () => {
  const { team, turn, cid } = await setup('la');
  const body = { turnId: turn, kind: 'approval', title: '4B approval', payload: approvalPayload(),
    approval: { totalCents: 90000, completionDate: '2026-12-20', showMarkup: false, summary: { property: 'Maple Court', unit: '4B', rooms: [], bids: [], total: 900, completion_date: '2026-12-20' } } };
  const res = await createLink(team.manager, cid, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const linkId = res.body.link.id;
  const apId = stableId('approval', linkId);
  assert.equal(res.body.approval.id, apId);
  let ap = (await pullAll(team.manager, cid)).get(apId);
  assert.deepEqual([ap.parentId, ap.data.channel, ap.data.linkId, ap.data.totalCents, ap.data.decision, ap.data.sentBy], [turn, 'link', linkId, 90000, undefined, team.manager.user.id]);

  const token = tokenOf(res.body.url);
  const ok = await request(app).post('/a/' + token).type('form').send({ name: 'Olive', decision: 'approved', comment: 'Go ahead' });
  assert.equal(ok.status, 200);
  ap = (await pullAll(team.manager, cid)).get(apId);
  assert.deepEqual([ap.data.decision, ap.data.decidedByName, ap.data.decidedVia, ap.data.comment, ap.updatedBy], ['approved', 'Olive', 'link', 'Go ahead', null]);
  assert.ok(ap.data.decidedAt);
  await request(app).post('/a/' + token).type('form').send({ name: 'Olive', decision: 'changes', comment: 'Wait' });
  assert.equal((await pullAll(team.manager, cid)).get(apId).data.decision, 'changes');

  const missing = await createLink(team.manager, cid, { turnId: turn, kind: 'approval', title: 'x', payload: approvalPayload() });
  assert.equal(missing.status, 400, 'an approval link needs its approval block');
});

test('binding needs a manager, a turn in the same company, and a valid link', async () => {
  const a = await setup('lx');
  const b = await setup('ly');
  assert.equal((await createLink(a.team.walker, a.cid, { turnId: a.turn, kind: 'bid', title: 't', payload: bidPayload() })).status, 403);
  assert.equal((await createLink(a.team.manager, a.cid, { turnId: b.turn, kind: 'bid', title: 't', payload: bidPayload() })).status, 404);
  assert.equal((await createLink(a.team.manager, a.cid, { turnId: a.unit, kind: 'bid', title: 't', payload: bidPayload() })).status, 404, 'must be a turn');
  assert.equal((await createLink(a.team.manager, a.cid, { turnId: a.turn, kind: 'bid', title: 't', payload: { lines: [] } })).status, 400);
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM share_links WHERE title=$1', ['t']);
  assert.equal(Number(rows[0].n), 0, 'a refused request leaves no link behind');
});

test('legacy links: bind backfills earlier answers, refuses a wrong secret and a second bind', async () => {
  const { team, turn, cid } = await setup('lg');
  const bidLink = (await request(app).post('/api/links').set(KEY).send({ kind: 'bid', title: 'old', payload: bidPayload() })).body;
  await answerBid(tokenOf(bidLink.url), 'sam@example.org', '100', '50');
  const apLink = (await request(app).post('/api/links').set(KEY).send({ kind: 'approval', title: 'old', payload: approvalPayload() })).body;
  await request(app).post('/a/' + tokenOf(apLink.url)).type('form').send({ name: 'Olive', decision: 'approved' });
  const bind = (who, c, body) => request(app).post('/api/mt/links/bind').set(auth(who.session, c)).send(body);

  assert.equal((await bind(team.manager, cid, { linkId: bidLink.id, secret: 'wrong', turnId: turn })).status, 404);
  assert.equal((await bind(team.walker, cid, { linkId: bidLink.id, secret: bidLink.secret, turnId: turn })).status, 403);
  const stranger = await setup('lh');
  assert.equal((await bind(stranger.team.manager, stranger.cid, { linkId: bidLink.id, secret: bidLink.secret, turnId: turn })).status, 404, 'turn of another company');
  const ok = await bind(team.manager, cid, { linkId: bidLink.id, secret: bidLink.secret, turnId: turn });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await bind(team.manager, cid, { linkId: bidLink.id, secret: bidLink.secret, turnId: turn })).status, 409);
  assert.equal((await bind(stranger.team.manager, stranger.cid, { linkId: bidLink.id, secret: bidLink.secret, turnId: stranger.turn })).status, 409, 'bound in another company');

  assert.equal((await bind(team.manager, cid, { linkId: apLink.id, secret: apLink.secret, turnId: turn })).status, 200);
  const all = await pullAll(team.manager, cid);
  const bid = all.get(stableId(bidLink.id, 'sam@example.org'));
  assert.deepEqual([bid.data.source, bid.data.totalCents, bid.data.trade, bid.parentId], ['link', 15000, 'painting', turn]);
  assert.equal(bid.data.lines.length, 2);
  assert.equal(all.get(bidLink.id).type, 'link');
  const ap = all.get(stableId('approval', apLink.id));
  assert.deepEqual([ap.data.decision, ap.data.decidedByName, ap.data.channel], ['approved', 'Olive', 'link']);
  assert.ok(ap.data.sentAt);

  // from now on new answers flow in
  await answerBid(tokenOf(bidLink.url), 'sam@example.org', '90', '40');
  assert.equal((await pullAll(team.manager, cid)).get(stableId(bidLink.id, 'sam@example.org')).data.totalCents, 13000);
});

test('an unbound link behaves exactly as before and writes no records', async () => {
  const link = (await request(app).post('/api/links').set(KEY).send({ kind: 'bid', title: 'plain', payload: bidPayload() })).body;
  assert.equal((await answerBid(tokenOf(link.url), 'zed@example.org', '10', '20')).status, 200);
  const got = await request(app).get('/api/links/' + link.id).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(got.body.responses[0].total, 30);
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM mt_link_bindings WHERE link_id=$1', [link.id]);
  assert.equal(Number(rows[0].n), 0);
  const { rows: bids } = await db.query(`SELECT COUNT(*) AS n FROM mt_records WHERE id=$1`, [stableId(link.id, 'zed@example.org')]);
  assert.equal(Number(bids[0].n), 0);
});

test('recording an owner approval is manager-only and shows decidedVia "recorded"', async () => {
  const { team, turn, cid } = await setup('rc');
  const ap = uuid();
  await push(team.manager, cid, [rec('approval', ap, turn, { channel: 'pdf', sentAt: t.at(1), totalCents: 100, showMarkup: false, summary: {} }, 2)]);
  const call = (who, id, body, c = cid) => request(app).post(`/api/mt/approvals/${id}/record`).set(auth(who.session, c)).send(body);
  assert.equal((await call(team.walker, ap, { decision: 'approved', name: 'Olive' })).status, 403);
  assert.equal((await call(team.manager, ap, { decision: 'maybe', name: 'Olive' })).status, 400);
  assert.equal((await call(team.manager, ap, { decision: 'approved', name: '' })).status, 400);
  assert.equal((await call(team.manager, uuid(), { decision: 'approved', name: 'Olive' })).status, 404);
  const other = await setup('rd');
  assert.equal((await call(other.team.manager, ap, { decision: 'approved', name: 'Olive' }, other.cid)).status, 404, 'another company');
  const ok = await call(team.manager, ap, { decision: 'approved', name: 'Olive Owner', comment: 'Signed PDF' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const got = (await pullAll(team.manager, cid)).get(ap);
  assert.deepEqual([got.data.decision, got.data.decidedVia, got.data.decidedByName, got.data.comment], ['approved', 'recorded', 'Olive Owner', 'Signed PDF']);
  assert.ok(got.data.decidedAt);
});
