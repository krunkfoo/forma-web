const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, db, mt, request, rec, push, pull, pullAll, uuid, at, stableId, auth } = t;

before(t.ready);

const statuses = (res) => res.body.results.map((r) => r.status);

test('team records are unavailable while team sync is disabled', async () => {
  const previous = process.env.TEAM_SYNC_ENABLED;
  delete process.env.TEAM_SYNC_ENABLED;
  try {
    const team = await t.makeTeam('team-off');
    const result = await push(team.manager, team.companyId, [rec('job', uuid(), uuid(), { kind: 'quote', status: 'scanned' }, 1)]);
    assert.deepEqual([result.body.results[0].status, result.body.results[0].error], ['rejected', 'team_sync_disabled']);
  } finally {
    if (previous === undefined) delete process.env.TEAM_SYNC_ENABLED;
    else process.env.TEAM_SYNC_ENABLED = previous;
  }
});

test('StableID matches the spec vectors', () => {
  assert.equal(stableId('11111111-1111-1111-1111-111111111111', 'maria@example.com'), '25d91d2b-cb0f-39af-2caf-1f1503400cc0');
  assert.equal(stableId('turn', '22222222-2222-2222-2222-222222222222', '2'), '0096240c-42d6-9ecd-4686-7063c00fa0c9');
});

test('push then pull round-trips envelopes, with server-set updatedBy', async () => {
  const team = await t.makeTeam('rt');
  const { property, unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const all = await pullAll(team.walker, team.companyId);
  const u = all.get(unit);
  assert.deepEqual(Object.keys(u).sort(), ['data', 'deletedAt', 'id', 'parentId', 'type', 'updatedAt', 'updatedBy']);
  assert.equal(u.type, 'unit');
  assert.equal(u.parentId, property);
  assert.equal(u.updatedAt, at(1));
  assert.equal(u.updatedBy, team.manager.user.id, 'updatedBy comes from the session, not the body');
  assert.deepEqual(u.data, { name: '4B' });
  assert.equal(all.get(turn).parentId, unit);
  const res = await pull(team.walker, team.companyId);
  assert.ok(res.body.serverTime && res.body.cursor > 0 && res.body.more === false);
});

test('last-write-wins on updatedAt: newer wins, a tie and older are stale, the future is clamped', async () => {
  const team = await t.makeTeam('lww');
  const { unit, property } = await t.makeTurn(team.manager, team.companyId, 10);
  const edit = (sec, name) => push(team.manager, team.companyId, [rec('unit', unit, property, { name }, sec)]);
  let res = await edit(20, 'newer');
  assert.deepEqual(statuses(res), ['applied']);
  res = await edit(20, 'tie');
  assert.equal(res.body.results[0].status, 'stale');
  assert.equal(res.body.results[0].record.data.name, 'newer', 'the server copy comes back');
  res = await edit(15, 'older');
  assert.equal(res.body.results[0].status, 'stale');
  assert.equal((await pullAll(team.manager, team.companyId)).get(unit).data.name, 'newer');

  const future = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  res = await push(team.manager, team.companyId, [{ ...rec('unit', uuid(), property, { name: 'future' }), updatedAt: future }]);
  assert.equal(res.body.results[0].status, 'applied');
  assert.ok(new Date(res.body.results[0].record.updatedAt).getTime() < Date.now() + 60 * 1000, 'clamped to server now');
  assert.equal(res.body.results[0].record.data.name, 'future');
});

test('a soft delete is a write under the same rule, and the tombstone is pulled', async () => {
  const team = await t.makeTeam('del');
  const { unit, property } = await t.makeTurn(team.manager, team.companyId, 1);
  await push(team.manager, team.companyId, [rec('unit', unit, property, { name: '4B' }, 5, { deletedAt: at(5) })]);
  const u = (await pullAll(team.manager, team.companyId)).get(unit);
  assert.equal(u.deletedAt, at(5));
  const old = await push(team.manager, team.companyId, [rec('unit', unit, property, { name: 'back' }, 3)]);
  assert.equal(old.body.results[0].status, 'stale');
});

test('bad parents, wrong types and invalid records are rejected', async () => {
  const team = await t.makeTeam('rej');
  const { property, unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const res = await push(team.manager, team.companyId, [
    rec('unit', uuid(), uuid(), { name: 'x' }, 2),                 // parent missing
    rec('turn', uuid(), property, { number: 2 }, 2),               // parent is a property, not a unit
    rec('turn', unit, unit, { number: 1 }, 2),                     // id already belongs to a unit
    rec('roomDecision', uuid(), turn, {}, 2),                      // fine
    rec('photo', uuid(), unit, {}, 2),                             // a photo's parent is a turn or floor plan
    rec('nope', uuid(), null, {}, 2),                              // unknown type
    { ...rec('unit', 'not-a-uuid', property, {}, 2) },             // bad id
    { ...rec('unit', uuid(), property, {}, 2), updatedAt: 'yesterday' },
    rec('unit', uuid(), property, [1], 2),                         // data must be an object
    rec('unit', uuid(), property, { blob: 'x'.repeat(257 * 1024) }, 2),
  ]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.results.map((r) => r.status === 'rejected' ? r.error : r.status),
    ['parent_missing', 'wrong_type', 'wrong_type', 'applied', 'wrong_type', 'invalid', 'invalid', 'invalid', 'invalid', 'too_large']);
  assert.equal(res.body.results[2].record.type, 'unit', 'the server copy comes back with a rejection');
});

test('a batch over 200 records is refused', async () => {
  const team = await t.makeTeam('big');
  const records = Array.from({ length: 201 }, () => rec('property', uuid(), null, { name: 'p' }, 1));
  assert.equal((await push(team.manager, team.companyId, records)).status, 413);
  assert.equal((await push(team.manager, team.companyId, records.slice(0, 200))).status, 200);
});

test('the role table: every role against every type', async () => {
  const team = await t.makeTeam('roles');
  const { property, unit, turn } = await t.makeTurn(team.regional, team.companyId, 1);
  const floorPlan = uuid();
  await push(team.regional, team.companyId, [rec('floorPlan', floorPlan, property, { name: 'A' }, 1)]);
  const makers = {
    settingsCompany: (s) => rec('settings', stableId('settings', 'company', team.companyId), null, { scope: 'company', scopeId: team.companyId, values: {} }, s),
    settingsProperty: (s) => rec('settings', stableId('settings', 'property', property), null, { scope: 'property', scopeId: property, values: {} }, s),
    property: (s) => rec('property', uuid(), null, { name: 'P' }, s),
    owner: (s) => rec('owner', uuid(), null, { name: 'O' }, s),
    floorPlan: (s) => rec('floorPlan', uuid(), property, { name: 'F' }, s),
    unit: (s) => rec('unit', uuid(), property, { name: 'U' }, s),
    turn: (s) => rec('turn', uuid(), unit, { number: 9 }, s),
    roomDecision: (s) => rec('roomDecision', uuid(), turn, {}, s),
    damagePin: (s) => rec('damagePin', uuid(), turn, {}, s),
    tag: (s) => rec('tag', uuid(), turn, { kind: 'fridge', note: 'Stays' }, s),
    checkAnswer: (s) => rec('checkAnswer', uuid(), turn, {}, s),
    photo: (s) => rec('photo', uuid(), turn, {}, s),
    bid: (s) => rec('bid', uuid(), turn, { trade: 'painting', source: 'manual', chosen: false }, s),
    approval: (s) => rec('approval', uuid(), turn, {}, s),
    link: (s) => rec('link', uuid(), turn, {}, s),
    rateSample: (s) => rec('rateSample', uuid(), turn, {}, s),
  };
  const walker = ['floorPlan', 'unit', 'turn', 'roomDecision', 'damagePin', 'checkAnswer', 'photo', 'tag'];
  const allowed = {
    walker,
    manager: Object.keys(makers).filter((k) => k !== 'settingsCompany'),
    regional: Object.keys(makers),
  };
  let sec = 50;
  for (const role of ['walker', 'manager', 'regional']) {
    for (const [name, make] of Object.entries(makers)) {
      const res = await push(team[role], team.companyId, [await t.base(team.companyId, make(sec++))]);
      assert.equal(res.status, 200);
      const r = res.body.results[0];
      if (allowed[role].includes(name)) assert.equal(r.status, 'applied', `${role} ${name}: ${JSON.stringify(r)}`);
      else assert.deepEqual([r.status, r.error], ['rejected', 'forbidden'], `${role} ${name}`);
    }
  }
});

test('company settings cannot be reached by relabelling a property-scope record', async () => {
  const team = await t.makeTeam('set');
  const id = stableId('settings', 'company', team.companyId);
  const res = await push(team.manager, team.companyId, [
    rec('settings', id, null, { scope: 'property', scopeId: team.companyId, values: { photos: { consent: {} } } }, 50),
    rec('settings', uuid(), null, { scope: 'company', scopeId: team.companyId, values: {} }, 50),
  ]);
  assert.deepEqual(res.body.results.map((r) => r.error), ['invalid', 'invalid']);
});

test('choosing a bid unchooses the others of that turn and trade, and nothing else', async () => {
  const team = await t.makeTeam('choose');
  const a = await t.makeTurn(team.manager, team.companyId, 1);
  const b = await t.makeTurn(team.manager, team.companyId, 1);
  const bid = (turn, trade, chosen, sec) => rec('bid', uuid(), turn, { trade, source: 'manual', bidder: 'x', totalCents: 100, chosen }, sec);
  const [b1, b2, b3, b4] = [bid(a.turn, 'painting', true, 2), bid(a.turn, 'painting', false, 2), bid(a.turn, 'flooring', true, 2), bid(b.turn, 'painting', true, 2)];
  await push(team.manager, team.companyId, [b1, b2, b3, b4]);
  const cursor = (await pull(team.manager, team.companyId)).body.cursor;
  const res = await push(team.manager, team.companyId, [await t.base(team.companyId, { ...b2, updatedAt: at(5), data: { ...b2.data, chosen: true } })]);
  assert.deepEqual(statuses(res), ['applied']);
  const all = await pullAll(team.manager, team.companyId);
  assert.deepEqual([b1, b2, b3, b4].map((x) => all.get(x.id).data.chosen), [false, true, true, true]);
  const changed = (await pull(team.manager, team.companyId, cursor)).body.records.map((r) => r.id).sort();
  assert.deepEqual(changed, [b1.id, b2.id].sort(), 'the unchosen bid is re-sent with a new seq');
});

test('server-owned fields: approval decisions, link bid prices, link urls and the photo stored flag', async () => {
  const team = await t.makeTeam('own');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const cid = team.companyId;
  const get = async (id) => (await pullAll(team.manager, cid)).get(id);

  // approval: a client cannot set a decision, on create or later
  const ap = uuid();
  let res = await push(team.manager, cid, [rec('approval', ap, turn, { channel: 'pdf', sentAt: at(1), decision: 'approved', decidedByName: 'Me', comment: 'hi' }, 2)]);
  assert.equal(res.body.results[0].status, 'applied');
  assert.equal(res.body.results[0].record.data.decision, undefined, 'server copy returned without the forged decision');
  assert.equal((await get(ap)).data.channel, 'pdf');
  await mt.putRecord(null, cid, { id: ap, type: 'approval', parentId: turn, updatedAt: new Date(), updatedBy: null, deletedAt: null,
    data: { channel: 'link', sentAt: at(1), decision: 'approved', decidedAt: at(3), decidedByName: 'Olive', decidedVia: 'link', comment: 'ok' } });
  await push(team.manager, cid, [await t.base(cid, rec('approval', ap, turn, { channel: 'link', sentAt: at(1), totalCents: 5, decision: 'changes', decidedByName: 'Me', comment: 'forged' }, 30))]);
  const apNow = (await get(ap)).data;
  assert.deepEqual([apNow.decision, apNow.decidedByName, apNow.comment, apNow.decidedVia, apNow.totalCents], ['approved', 'Olive', 'ok', 'link', 5]);

  // link bid: only chosen is the client's
  const lb = uuid();
  await mt.putRecord(null, cid, { id: lb, type: 'bid', parentId: turn, updatedAt: new Date(), updatedBy: null, deletedAt: null,
    data: { trade: 'painting', source: 'link', bidder: 'Pat', totalCents: 50000, chosen: false, lines: [] } });
  res = await push(team.manager, cid, [await t.base(cid, rec('bid', lb, turn, { trade: 'painting', source: 'link', bidder: 'Pat', totalCents: 1, chosen: true, lines: [] }, 40))]);
  assert.equal(res.body.results[0].status, 'applied');
  const lbNow = (await get(lb)).data;
  assert.deepEqual([lbNow.totalCents, lbNow.chosen], [50000, true]);

  // a client cannot mint a link bid
  const fake = uuid();
  await push(team.manager, cid, [rec('bid', fake, turn, { trade: 'painting', source: 'link', bidder: 'Fake', totalCents: 1, chosen: false }, 41)]);
  assert.equal((await get(fake)).data.source, 'manual');

  // link: url and createdAt are fixed once the record exists, revokedAt is the client's
  const lk = uuid();
  await push(team.manager, cid, [rec('link', lk, turn, { kind: 'bid', url: 'https://maketurn.ai/b/real', createdAt: at(1) }, 42)]);
  await push(team.manager, cid, [rec('link', lk, turn, { kind: 'bid', url: 'https://evil.example', createdAt: at(99), revokedAt: at(50) }, 43)]);
  const lkNow = (await get(lk)).data;
  assert.deepEqual([lkNow.url, lkNow.createdAt, lkNow.revokedAt], ['https://maketurn.ai/b/real', at(1), at(50)]);

  // photo: stored and storedAt belong to the server
  const ph = uuid();
  await push(team.walker, cid, [rec('photo', ph, turn, { kind: 'damage', stored: true, storedAt: at(1) }, 44)]);
  assert.deepEqual([(await get(ph)).data.stored, (await get(ph)).data.storedAt], [false, undefined]);
  await mt.putRecord(null, cid, { id: ph, type: 'photo', parentId: turn, updatedAt: new Date(), updatedBy: null, deletedAt: null,
    data: { kind: 'damage', stored: true, storedAt: at(2) } });
  await push(team.walker, cid, [rec('photo', ph, turn, { kind: 'damage', caption: 'wall', stored: false }, 60)]);
  const phNow = (await get(ph)).data;
  assert.deepEqual([phNow.stored, phNow.storedAt, phNow.caption], [true, at(2), 'wall']);
});

test('two companies are isolated: no reads, no writes, no shared parents', async () => {
  const a = await t.makeTeam('isoa');
  const b = await t.makeTeam('isob');
  const ta = await t.makeTurn(a.manager, a.companyId, 1);
  const idA = (await pull(a.manager, a.companyId)).body.records.length;

  // B cannot use A's company id
  assert.equal((await pull(b.manager, a.companyId)).status, 403);
  assert.equal((await push(b.manager, a.companyId, [rec('property', uuid(), null, {}, 2)])).status, 403);

  // B cannot hang a child under A's parent
  let res = await push(b.manager, b.companyId, [rec('turn', uuid(), ta.unit, { number: 1 }, 2)]);
  assert.equal(res.body.results[0].error, 'parent_missing');

  // B pushing A's ids makes separate rows; A's copy is untouched
  res = await push(b.manager, b.companyId, [rec('property', ta.property, null, { name: 'B version' }, 2)]);
  assert.equal(res.body.results[0].status, 'applied');
  assert.equal((await pullAll(a.manager, a.companyId)).get(ta.property).data.name, 'Maple Court');
  assert.equal((await pullAll(b.manager, b.companyId)).get(ta.property).data.name, 'B version');
  assert.equal((await pull(a.manager, a.companyId)).body.records.length, idA);
  const bIds = [...(await pullAll(b.manager, b.companyId)).keys()];
  assert.ok(!bIds.includes(ta.unit) && !bIds.includes(ta.turn));

  // the db layer itself is scoped
  assert.equal(await mt.getRecord(null, b.companyId, ta.unit), null);
  assert.equal((await mt.getRecord(null, a.companyId, ta.unit)).id, ta.unit);
});

test('seq strictly increases and pagination returns every row exactly once', async () => {
  const team = await t.makeTeam('page');
  const ids = Array.from({ length: 7 }, () => uuid());
  await push(team.manager, team.companyId, ids.slice(0, 4).map((id) => rec('property', id, null, { name: id }, 1)));
  await push(team.manager, team.companyId, ids.slice(4).map((id) => rec('property', id, null, { name: id }, 1)));
  const seen = [];
  let since = 0;
  for (let i = 0; i < 20; i++) {
    const res = await pull(team.manager, team.companyId, since, 2);
    assert.ok(res.body.records.length <= 2);
    seen.push(...res.body.records);
    assert.ok(res.body.cursor >= since);
    since = res.body.cursor;
    if (!res.body.more) break;
  }
  const props = seen.filter((r) => r.type === 'property').map((r) => r.id);
  assert.deepEqual(props.sort(), [...ids].sort());
  assert.equal(new Set(seen.map((r) => r.id)).size, seen.length, 'no row twice');
  const { rows } = await db.query('SELECT seq FROM mt_records WHERE company_id=$1', [team.companyId]);
  const seqs = rows.map((r) => Number(r.seq)).sort((x, y) => x - y);
  assert.ok(seqs.every((s, i) => i === 0 || s > seqs[i - 1]), 'unique and increasing');
});

// ── baseUpdatedAt: web-owned fields ─────────────────────────
test('a stale assigneeId push is rejected with the server copy, and the server value is kept', async () => {
  const team = await t.makeTeam('base1');
  const { unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const web = uuid(), phone = uuid();
  const mine = await t.base(team.companyId, rec('turn', turn, unit, { number: 1, assigneeId: web }, 5));
  assert.equal((await push(team.manager, team.companyId, [mine])).body.results[0].status, 'applied');
  for (const stale of [rec('turn', turn, unit, { number: 1, assigneeId: phone }, 9),
    rec('turn', turn, unit, { number: 1, assigneeId: phone }, 9, { baseUpdatedAt: at(1) })]) {
    const r = (await push(team.walker, team.companyId, [stale])).body.results[0];
    assert.equal(r.status, 'stale', JSON.stringify(r));
    assert.equal(r.record.data.assigneeId, web, 'the server copy comes back');
  }
  assert.equal((await pullAll(team.walker, team.companyId)).get(turn).data.assigneeId, web);
});

test('a phone-only edit of a turn keeps the web assigneeId and chosen bid', async () => {
  const team = await t.makeTeam('base2');
  const cid = team.companyId;
  const { unit, turn } = await t.makeTurn(team.manager, cid, 1);
  const web = uuid(), bid = uuid();
  await push(team.manager, cid, [rec('bid', bid, turn, { trade: 'painting', source: 'manual', chosen: true }, 2)]);
  await push(team.manager, cid, [await t.base(cid, rec('turn', turn, unit, { number: 1, assigneeId: web, startedWorkAt: at(3) }, 5))]);
  // the phone never saw the web's fields: it sends the turn without them, and the bid with chosen false
  const res = await push(team.walker, cid, [rec('turn', turn, unit, { number: 2 }, 9)]);
  assert.equal(res.body.results[0].status, 'applied', JSON.stringify(res.body));
  const resBid = await push(team.manager, cid, [rec('bid', bid, turn, { trade: 'painting', source: 'manual', bidder: 'Ace' }, 9)]);
  assert.equal(resBid.body.results[0].status, 'applied');
  const all = await pullAll(team.walker, cid);
  assert.deepEqual([all.get(turn).data.number, all.get(turn).data.assigneeId, all.get(turn).data.startedWorkAt], [2, web, at(3)]);
  assert.deepEqual([all.get(bid).data.bidder, all.get(bid).data.chosen], ['Ace', true]);
  // a phone push that sends the old web values back unchanged is also a phone-only edit
  const same = await push(team.walker, cid, [rec('turn', turn, unit, { number: 3, assigneeId: web, startedWorkAt: at(3) }, 10)]);
  assert.equal(same.body.results[0].status, 'applied');
});

test('a correct baseUpdatedAt lets a web-owned change through; a stale one does not', async () => {
  const team = await t.makeTeam('base3');
  const cid = team.companyId;
  const { unit, turn } = await t.makeTurn(team.manager, cid, 1);
  const first = (await pullAll(team.walker, cid)).get(turn);
  const who = uuid();
  let r = (await push(team.walker, cid, [rec('turn', turn, unit, { number: 1, doneAt: at(4), doneBy: who }, 5, { baseUpdatedAt: first.updatedAt })])).body.results[0];
  assert.equal(r.status, 'applied', JSON.stringify(r));
  assert.equal((await pullAll(team.walker, cid)).get(turn).data.doneBy, who);
  r = (await push(team.walker, cid, [rec('turn', turn, unit, { number: 1, doneAt: at(6), doneBy: who }, 7, { baseUpdatedAt: first.updatedAt })])).body.results[0];
  assert.equal(r.status, 'stale', 'the base is now an old copy');
  // null clears a web-owned field
  const now = (await pullAll(team.walker, cid)).get(turn);
  r = (await push(team.walker, cid, [rec('turn', turn, unit, { number: 1, doneAt: null, doneBy: null }, 8, { baseUpdatedAt: now.updatedAt })])).body.results[0];
  assert.equal(r.status, 'applied');
});
