const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, request, rec, push, uuid, sent } = t;
const { summarize, daysVacant, buildEmail } = require('../db/mtPortfolio');

before(t.ready);
const cookie = (who, company) => ({ Cookie: `mt_session=${who.session}; mt_company=${company}` });

function rows(ownerId) {
  const property = uuid(), unit = uuid(), turn = uuid();
  return { property, unit, turn, records: [
    rec('owner', ownerId, null, { name: 'Avery', email: 'avery@example.test' }),
    rec('property', property, null, { name: 'Maple', ownerId }),
    rec('unit', unit, property, { name: '4B' }),
    rec('turn', turn, unit, { number: 1, openedAt: '2026-11-28T00:00:00Z', doneAt: '2026-12-02T00:00:00Z' }),
    rec('bid', uuid(), turn, { trade: 'painting', chosen: true, totalCents: 12000 }),
    rec('approval', uuid(), turn, { decision: 'approved', decidedAt: '2026-12-01T00:00:00Z', totalCents: 15000 }),
  ] };
}

test('vacancy days and approved spend use turn dates and count a turn once', () => {
  assert.equal(daysVacant('2026-11-28T00:00:00Z', '2026-12-02T00:00:00Z'), 4);
  assert.equal(daysVacant('2026-12-01T00:00:00Z', null, '2026-12-03T00:00:00Z'), 2);
  const ownerId = uuid(), seeded = rows(ownerId);
  const report = summarize(seeded.records, ownerId, new Date('2026-12-03T00:00:00Z'));
  assert.equal(report.units[0].daysVacant, 4);
  assert.equal(report.units[0].monthCents, 15000);
  assert.equal(report.units[0].yearCents, 15000);
  assert.equal(report.units[0].turnsInProgress, 0);
  assert.match(buildEmail(report), /Maple · 4B/);
});

test('portfolio routes need a manager session, keep owners apart, and send the summary', async () => {
  const team = await t.makeTeam('portfolio');
  const ownerId = uuid(), otherId = uuid();
  const mine = rows(ownerId), other = rows(otherId);
  other.records[0].data.name = 'Other owner';
  other.records[1].data.name = 'Secret property';
  assert.ok((await push(team.manager, team.companyId, [...mine.records, ...other.records])).body.results.every((r) => r.status === 'applied'));
  assert.equal((await request(app).get('/app/portfolio')).status, 302);
  const page = await request(app).get(`/app/portfolio?ownerId=${ownerId}`).set(cookie(team.manager, team.companyId));
  assert.equal(page.status, 200, page.text);
  assert.match(page.text, /Maple/);
  assert.doesNotMatch(page.text, /Secret property/);
  const link = await request(app).post(`/api/mt/portfolio/${ownerId}/link`).set(t.auth(team.manager.session, team.companyId));
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const shared = await request(app).get(new URL(link.body.url).pathname);
  assert.equal(shared.status, 200);
  assert.match(shared.text, /Maple/);
  assert.doesNotMatch(shared.text, /Secret property/);
  assert.equal((await request(app).get(new URL(link.body.url).pathname + 'bad')).status, 404);
  const before = sent.length;
  const send = await request(app).post(`/api/mt/portfolio/${ownerId}/send`).set(t.auth(team.manager.session, team.companyId));
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).to, 'avery@example.test');
  assert.equal((await request(app).post(`/api/mt/portfolio/${ownerId}/send`).set(t.auth(team.viewer.session, team.companyId))).status, 403);
});

test('approval lines show matching before and after photos and live option controls', async () => {
  const payload = { property: 'Maple', unit: '4B', total: 100, images: [
    { ref: 'P1', kind: 'before', caption: 'Hall before', data_url: 'data:image/jpeg;base64,/9j/4AAQ' },
    { ref: 'P1', kind: 'after', caption: 'Hall preview', data_url: 'data:image/jpeg;base64,/9j/4AAQ' },
  ], optionLines: [{ ref: 'P1', room: 'Hall', work: 'Paint', options: [{ id: 'A', label: 'Touch up', price: 20 }, { id: 'B', label: 'Repaint', price: 50 }] }] };
  const link = await request(app).post('/api/links').set('X-App-Key', process.env.MAKETURN_APP_KEY).send({ kind: 'approval', title: 'Hall', payload });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const page = await request(app).get(new URL(link.body.url).pathname);
  assert.equal(page.status, 200);
  assert.match(page.text, /Hall before/);
  assert.match(page.text, /Hall preview/);
  assert.match(page.text, /data-line-ref="P1"/);
  assert.match(page.text, /function update\(\)/);
});

test('open turns use today and awarded bids count when no approval exists', () => {
  const ownerId = uuid(), seeded = rows(ownerId);
  const turn = seeded.records.find((r) => r.type === 'turn');
  turn.data.doneAt = null;
  turn.data.openedAt = '2026-12-01T00:00:00Z';
  seeded.records = seeded.records.filter((r) => r.type !== 'approval');
  const bid = seeded.records.find((r) => r.type === 'bid');
  bid.updatedAt = '2026-12-02T00:00:00Z';
  const report = summarize(seeded.records, ownerId, new Date('2026-12-03T00:00:00Z'));
  assert.equal(report.units[0].daysVacant, 2);
  assert.equal(report.units[0].turnsInProgress, 1);
  assert.equal(report.units[0].monthCents, 12000);
  assert.equal(report.units[0].yearCents, 12000);
});
