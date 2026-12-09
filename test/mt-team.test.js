const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, request, rec, push, pullAll, uuid, auth } = t;

before(t.ready);

test('team job handoff preserves the job and rejects a foreign member', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('job');
    const other = await t.makeTeam('other-job');
    const { unit } = await t.makeTurn(team.manager, team.companyId, 1);
    const id = uuid();
    const created = await push(team.walker, team.companyId, [rec('job', id, unit,
      { kind: 'quote', status: 'scanned', nextStep: 'Check the plan' }, 3)]);
    assert.equal(created.body.results[0].status, 'applied');
    const before = (await pullAll(team.manager, team.companyId)).get(id);
    assert.equal(before.data.kind, 'quote');
    const foreign = await request(app).post(`/api/mt/team/jobs/${id}/handoff`).set(auth(team.manager.session, team.companyId))
      .send({ ownerId: other.walker.user.id });
    assert.equal(foreign.status, 404);
    const handed = await request(app).post(`/api/mt/team/jobs/${id}/handoff`).set(auth(team.manager.session, team.companyId))
      .send({ ownerId: team.walker.user.id });
    assert.equal(handed.status, 200);
    const after = (await pullAll(team.walker, team.companyId)).get(id);
    assert.equal(after.data.ownerId, team.walker.user.id);
    assert.equal(after.data.status, 'scanned');
    assert.equal(after.parentId, before.parentId);
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});

test('team job rejects personal data and invalid transitions', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('privacy-job');
    const { unit } = await t.makeTurn(team.manager, team.companyId, 1);
    const bad = await push(team.walker, team.companyId, [rec('job', uuid(), unit,
      { kind: 'quote', status: 'scanned', tenantName: 'Private' }, 3)]);
    assert.equal(bad.body.results[0].error, 'personal_data');
    const invalid = await push(team.walker, team.companyId, [rec('job', uuid(), unit,
      { kind: 'quote', status: 'unknown' }, 3)]);
    assert.equal(invalid.body.results[0].error, 'invalid');
    const id = uuid();
    await push(team.walker, team.companyId, [rec('job', id, unit, { kind: 'quote', status: 'scanned' }, 3)]);
    const jump = await push(team.walker, team.companyId, [rec('job', id, unit, { kind: 'quote', status: 'done' }, 4)]);
    assert.equal(jump.body.results[0].error, 'invalid_status_transition');
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});

test('property delete removes its tree, links, bidder contacts, files and brochure immediately', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('property-delete');
    const { property, unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
    const scan = uuid();
    await push(team.walker, team.companyId, [rec('scan', scan, unit, { kind: 'home', name: 'Main', createdAt: t.at(1) }, 3)]);
    const link = await request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId)).send({ turnId: turn, kind: 'bid', title: 'Bid', trade: 'painting', payload: { property: 'Maple Court', unit: '4B', trade: 'painting', lines: [{ ref: 'P1', room: 'Living', work: 'Walls', qty: 1, rate_key: 'painting.walls' }] } });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const answer = await request(app).post('/b/' + link.body.url.split('/').pop()).type('form').send({ bidder_name: 'Pat', email: 'pat@example.org', phone: '5555551212', price_0: '450' });
    assert.equal(answer.status, 200);
    const approval = await request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId)).send({
      turnId: turn, kind: 'approval', title: 'Approval', payload: { property: 'Maple Court', unit: '4B', total: 450, optionLines: [] },
      approval: { totalCents: 45000, summary: {} },
    });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const fileId = uuid();
    await push(team.walker, team.companyId, [rec('scan', scan, unit, { kind: 'home', fileId, createdAt: t.at(1) }, 4)]);
    await t.db.query("INSERT INTO mt_files (company_id,id,kind,size_bytes,sha256,content_type,created_by) VALUES ($1,$2,'scan',3,'abc','application/json',$3)", [team.companyId, fileId, team.walker.user.id]);
    await t.db.query('INSERT INTO mt_file_parts (company_id,file_id,offset_bytes,data) VALUES ($1,$2,0,$3)', [team.companyId, fileId, Buffer.from('abc')]);
    await t.db.query('INSERT INTO brochures (id, company_id, doc) VALUES ($1,$2,$3)', [property, team.companyId, JSON.stringify({ property: { address: 'Private address' } })]);
    const result = await request(app).delete(`/api/mt/team/properties/${property}`).set(auth(team.manager.session, team.companyId));
    assert.equal(result.status, 200);
    assert.ok(result.body.records >= 4);
    assert.ok(result.body.links >= 2);
    assert.ok(result.body.bids >= 1);
    assert.equal(result.body.files, 1);
    assert.equal(result.body.fileParts, 1);
    for (const id of [property, unit, scan]) assert.equal((await t.db.query('SELECT id FROM mt_records WHERE company_id=$1 AND id=$2', [team.companyId, id])).rows.length, 0);
    for (const table of ['mt_link_bindings', 'brochures']) assert.equal((await t.db.query(`SELECT * FROM ${table} WHERE company_id=$1`, [team.companyId])).rows.length, 0, table);
    for (const table of ['share_links', 'bid_responses']) assert.equal((await t.db.query(`SELECT * FROM ${table} WHERE ${table === 'share_links' ? 'id' : 'link_id'}=$1`, [link.body.link.id])).rows.length, 0);
    assert.equal((await t.db.query('SELECT * FROM share_links WHERE id=$1', [approval.body.link.id])).rows.length, 0);
    assert.equal((await t.db.query('SELECT * FROM mt_property_purges WHERE company_id=$1 AND property_id=$2', [team.companyId, property])).rows.length, 0);
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});

test('whole-team delete blocks access and schedules a 30-day purge', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('team-delete');
    await t.db.query('INSERT INTO brochures (id, company_id, doc) VALUES ($1,$2,$3)', [uuid(), team.companyId, JSON.stringify({ property: { address: 'Private address' } })]);
    const result = await request(app).delete('/api/mt/team').set(auth(team.regional.session, team.companyId));
    assert.equal(result.status, 200);
    const due = await t.db.query(`SELECT purge_at FROM mt_team_purges WHERE company_id = $1`, [team.companyId]);
    assert.equal(due.rows.length, 1);
    assert.ok(new Date(due.rows[0].purge_at).getTime() > Date.now() + 29 * 86400000);
    assert.equal((await t.pull(team.walker, team.companyId)).status, 403);
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});

test('unit delete removes only that unit tree and its bound links', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('unit-delete');
    const { property, unit, turn } = await t.makeTurn(team.manager, team.companyId, 1);
    const other = uuid();
    await push(team.manager, team.companyId, [rec('unit', other, property, { name: '5A' }, 2)]);
    assert.equal((await request(app).delete(`/api/mt/team/units/${unit}`).set(auth(team.walker.session, team.companyId))).status, 403);
    const result = await request(app).delete(`/api/mt/team/units/${unit}`).set(auth(team.manager.session, team.companyId));
    assert.equal(result.status, 200);
    assert.ok(result.body.records >= 2);
    for (const id of [unit, turn]) assert.equal((await t.db.query('SELECT id FROM mt_records WHERE company_id=$1 AND id=$2', [team.companyId, id])).rows.length, 0);
    for (const id of [property, other]) assert.equal((await t.db.query('SELECT id FROM mt_records WHERE company_id=$1 AND id=$2', [team.companyId, id])).rows.length, 1);
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});

test('file delete removes bytes and its photo record with uploader and manager permissions', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  try {
    const team = await t.makeTeam('file-delete');
    const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
    const id = uuid();
    await push(team.walker, team.companyId, [rec('photo', id, turn, { caption: 'Photo' }, 2)]);
    await t.db.query("INSERT INTO mt_files (company_id,id,kind,size_bytes,sha256,content_type,created_by) VALUES ($1,$2,'photo',3,'abc','image/jpeg',$3)", [team.companyId, id, team.walker.user.id]);
    await t.db.query('INSERT INTO mt_file_parts (company_id,file_id,offset_bytes,data) VALUES ($1,$2,0,$3)', [team.companyId, id, Buffer.from('abc')]);
    assert.equal((await request(app).delete(`/api/mt/files/${id}`).set(auth(team.viewer.session, team.companyId))).status, 403);
    const other = await t.addMember(team.companyId, 'other-walker@file-delete.test', 'walker');
    assert.equal((await request(app).delete(`/api/mt/files/${id}`).set(auth(other.session, team.companyId))).status, 403);
    assert.equal((await request(app).delete(`/api/mt/files/${id}`).set(auth(team.manager.session, team.companyId))).status, 200);
    assert.equal((await t.db.query('SELECT * FROM mt_files WHERE company_id=$1 AND id=$2', [team.companyId, id])).rows.length, 0);
    assert.equal((await t.db.query('SELECT * FROM mt_file_parts WHERE company_id=$1 AND file_id=$2', [team.companyId, id])).rows.length, 0);
    assert.equal((await t.db.query('SELECT * FROM mt_records WHERE company_id=$1 AND id=$2', [team.companyId, id])).rows.length, 0);
    const own = uuid();
    await push(team.walker, team.companyId, [rec('photo', own, turn, { caption: 'Own photo' }, 3)]);
    await t.db.query("INSERT INTO mt_files (company_id,id,kind,size_bytes,sha256,content_type,created_by) VALUES ($1,$2,'photo',3,'abc','image/jpeg',$3)", [team.companyId, own, team.walker.user.id]);
    const ownResult = await request(app).delete(`/api/mt/files/${own}`).set(auth(team.walker.session, team.companyId));
    assert.equal(ownResult.status, 200);
    assert.equal(ownResult.body.records, 1);
  } finally { delete process.env.TEAM_SYNC_ENABLED; }
});
