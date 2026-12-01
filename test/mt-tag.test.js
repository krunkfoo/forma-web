const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const t = require('./_mt');
const { app, db, mt, request, rec, push, uuid } = t;

before(t.ready);

const SWIFT = path.join(__dirname, '../../LandscapeAR/FormaCore/Sources/FormaCore/MakeTurn/Records.swift');

test('a tag push succeeds, and an unknown type is still rejected', async () => {
  const team = await t.makeTeam('tag');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const res = await push(team.walker, team.companyId, [
    rec('tag', uuid(), turn, { kind: 'fridge', note: 'Stays' }, 5),
    rec('nope', uuid(), turn, {}, 5),
  ]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.results.map((r) => r.status), ['applied', 'rejected']);
  assert.equal(res.body.results[1].error, 'invalid');
});

test('the database accepts a tag row, and migration 007 can run twice', async () => {
  const sql = fs.readFileSync(path.join(__dirname, '../db/migrations/007_tag_records.sql'), 'utf8');
  await db.query(sql);
  const team = await t.makeTeam('tag2');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const id = uuid();
  await push(team.manager, team.companyId, [rec('tag', id, turn, { kind: 'fridge' }, 6)]);
  assert.equal((await mt.getRecord(null, team.companyId, id)).type, 'tag');
});

test('the type list matches the Swift RecordType list', () => {
  const src = fs.readFileSync(SWIFT, 'utf8');
  const body = src.match(/enum RecordType[^{]*\{([\s\S]*?)\n\}/)[1];
  const swift = body.match(/case\s+([^\n]+)/)[1].split(',').map((s) => s.trim());
  assert.deepEqual([...mt.RECORD_TYPES].sort(), swift.sort());
});

test('the turn Photos & damage tab lists tags under Items and fixtures', async () => {
  const team = await t.makeTeam('tag3');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  await push(team.manager, team.companyId, [rec('tag', uuid(), turn, { kind: 'Range hood', note: 'Replace filter' }, 7)]);
  const res = await request(app).get(`/app/turns/${turn}/photos`).set({ Cookie: `mt_session=${team.manager.session}; mt_company=${team.companyId}` });
  assert.equal(res.status, 200, res.text.slice(0, 200));
  assert.match(res.text, /Items and fixtures/);
  assert.match(res.text, /Range hood/);
  assert.match(res.text, /Replace filter/);
});
