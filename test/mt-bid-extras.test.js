const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, db, request, ready, makeTeam, makeTurn, auth, sent, mt, stableId } = t;

before(ready);

async function setup() {
  const team = await makeTeam('bidextras' + Math.random().toString(36).slice(2));
  const { turn } = await makeTurn(team.manager, team.companyId);
  const payload = { property: 'Maple Court', trade: 'paint', planPng: 'data:image/png;base64,iVBORw0KGgo=', marks: [{ n: 1, x: 25, y: 40, label: 'Wall' }], lines: [{ ref: 'P1', work: 'Paint wall' }] };
  const made = await request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId)).send({ turnId: turn, kind: 'bid', title: 'Paint', payload });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return { team, turn, link: made.body, token: made.body.url.split('/').pop() };
}

test('plan marks render; line question is stored, emailed and answered by manager', async () => {
  const s = await setup();
  const page = await request(app).get('/b/' + s.token);
  assert.equal(page.status, 200);
  assert.match(page.text, /planPng|iVBORw0KGgo=/);
  assert.match(page.text, /Wall/);
  const q = await request(app).post(`/b/${s.token}/questions`).type('form').send({ ref: 'P1', name: 'Pat', email: 'pat@example.org', question: 'Which wall?' });
  assert.equal(q.status, 303);
  const rows = (await db.query('SELECT * FROM mt_bid_questions WHERE link_id=$1', [s.link.link.id])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ref, 'P1');
  assert.match(sent.at(-1).text, /Which wall\?/);
  const listed = await request(app).get(`/api/mt/bids/${s.link.link.id}/questions`).set(auth(s.team.manager.session, s.team.companyId));
  assert.equal(listed.status, 200);
  assert.equal(listed.body.questions[0].id, rows[0].id);
  const no = await request(app).post(`/api/mt/bids/${s.link.link.id}/questions/${rows[0].id}/answer`).set(auth(s.team.walker.session, s.team.companyId)).send({ answer: 'North wall' });
  assert.equal(no.status, 403);
  const yes = await request(app).post(`/api/mt/bids/${s.link.link.id}/questions/${rows[0].id}/answer`).set(auth(s.team.manager.session, s.team.companyId)).send({ answer: 'North wall' });
  assert.equal(yes.status, 200);
  assert.match((await request(app).get('/b/' + s.token)).text, /North wall/);
});

test('site visit takes two or three times and emails manager', async () => {
  const s = await setup();
  const bad = await request(app).post(`/b/${s.token}/visits`).type('form').send({ name: 'Pat', email: 'pat@example.org', times: ['tomorrow'] });
  assert.equal(bad.status, 400);
  const ok = await request(app).post(`/b/${s.token}/visits`).type('form').send({ name: 'Pat', email: 'pat@example.org', times: ['Mon 9am', 'Tue 1pm'] });
  assert.equal(ok.status, 303);
  const rows = (await db.query('SELECT * FROM mt_bid_visits WHERE link_id=$1', [s.link.link.id])).rows;
  assert.deepEqual(rows[0].times, ['Mon 9am', 'Tue 1pm']);
  assert.match(sent.at(-1).text, /Tue 1pm/);
});

test('only awarded bidder can upload done photo; manager can list and fetch it', async () => {
  const s = await setup();
  const bid = await request(app).post(`/b/${s.token}`).type('form').send({ bidder_name: 'Pat', email: 'pat@example.org', price_0: '50' });
  assert.equal(bid.status, 200);
  const id = stableId(s.link.link.id, 'pat@example.org');
  const row = await mt.getRecord(null, s.team.companyId, id);
  await mt.putRecord(null, s.team.companyId, { id, type: 'bid', parentId: s.turn, data: { ...row.data, chosen: true }, updatedAt: new Date(), updatedBy: s.team.manager.user.id, deletedAt: null });
  const wrong = await request(app).post(`/b/${s.token}/completion`).field('ref', 'P1').field('email', 'other@example.org').attach('photo', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'done.jpg');
  assert.equal(wrong.status, 403);
  const ok = await request(app).post(`/b/${s.token}/completion`).field('ref', 'P1').field('email', 'pat@example.org').attach('photo', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'done.jpg');
  assert.equal(ok.status, 303);
  const list = await request(app).get(`/api/mt/bids/${s.link.link.id}/completion`).set(auth(s.team.manager.session, s.team.companyId));
  assert.equal(list.status, 200);
  assert.equal(list.body.photos[0].ref, 'P1');
  const byBid = await request(app).get(`/api/mt/bids/${id}/completion`).set(auth(s.team.manager.session, s.team.companyId));
  assert.equal(byBid.status, 200);
  assert.equal(byBid.body.photos[0].bidId, id);
  const img = await request(app).get(list.body.photos[0].url).set(auth(s.team.manager.session, s.team.companyId));
  assert.equal(img.status, 200);
  assert.equal(img.headers['content-type'], 'image/jpeg');
});
