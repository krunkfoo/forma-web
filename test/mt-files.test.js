const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const t = require('./_mt');
const { app, db, request, rec, push, pull, pullAll, auth, uuid, stableId } = t;

before(t.ready);

// pg-mem's bytea cannot round-trip arbitrary bytes, so the tests upload letters and digits. Real Postgres is binary-safe.
const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const bytes = (n) => Buffer.from(Array.from({ length: n }, () => ALNUM[crypto.randomInt(ALNUM.length)]).join(''));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const put = (who, cid, id, { kind = 'photo', size, hash, offset = 0 }, body) =>
  request(app).put(`/api/mt/files/${id}?kind=${kind}&size=${size}&sha256=${hash}&offset=${offset}`)
    .set(auth(who.session, cid)).set('Content-Type', 'application/octet-stream').send(body);

async function consented(tag) {
  const team = await t.makeTeam(tag);
  const id = stableId('settings', 'company', team.companyId);
  const res = await push(team.regional, team.companyId, [await t.base(team.companyId, rec('settings', id, null,
    { scope: 'company', scopeId: team.companyId, values: { learnedRates: true, photos: { consent: { policyVersion: 'draft', acceptedAt: t.at(1), acceptedBy: team.regional.user.id } } } }, 5))]);
  assert.equal(res.body.results[0].status, 'applied');
  return team;
}

test('an upload in 3 chunks completes, is hash-checked, and can be downloaded', async () => {
  const team = await consented('f1');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const cid = team.companyId;
  const file = bytes(3000);
  const id = uuid();
  await push(team.walker, cid, [rec('photo', id, turn, { kind: 'damage', caption: 'crack', sha256: sha(file), byteSize: 3000 }, 2)]);
  const meta = { size: 3000, hash: sha(file) };
  let r = await put(team.walker, cid, id, { ...meta, offset: 0 }, file.subarray(0, 1000));
  assert.deepEqual([r.status, r.body.received, r.body.complete], [200, 1000, false]);
  r = await put(team.walker, cid, id, { ...meta, offset: 1000 }, file.subarray(1000, 2200));
  assert.equal(r.body.received, 2200);
  const before = (await pull(team.manager, cid)).body.cursor;
  r = await put(team.walker, cid, id, { ...meta, offset: 2200 }, file.subarray(2200));
  assert.deepEqual([r.status, r.body.received, r.body.complete], [200, 3000, true]);

  const st = await request(app).get(`/api/mt/files/${id}/status`).set(auth(team.manager.session, cid));
  assert.deepEqual(st.body, { received: 3000, size: 3000, complete: true });
  const got = await request(app).get(`/api/mt/files/${id}`).set(auth(team.manager.session, cid)).buffer(true).parse((res, cb) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  assert.equal(got.status, 200);
  assert.ok(Buffer.compare(got.body, file) === 0);

  const photo = (await pullAll(team.manager, cid)).get(id);
  assert.deepEqual([photo.data.stored, !!photo.data.storedAt, photo.data.caption], [true, true, 'crack']);
  const changed = (await pull(team.manager, cid, before)).body.records.map((x) => x.id);
  assert.deepEqual(changed, [id], 'completion bumps the photo seq');
});

test('a wrong offset gives 409 with received, and a resume after a drop completes', async () => {
  const team = await consented('f2');
  const cid = team.companyId;
  const file = bytes(2500);
  const id = uuid();
  const meta = { size: 2500, hash: sha(file) };
  await put(team.walker, cid, id, { ...meta, offset: 0 }, file.subarray(0, 1000));
  let r = await put(team.walker, cid, id, { ...meta, offset: 500 }, file.subarray(500, 1500));
  assert.deepEqual([r.status, r.body.received], [409, 1000]);
  r = await put(team.walker, cid, id, { ...meta, offset: 1500 }, file.subarray(1500));
  assert.deepEqual([r.status, r.body.received], [409, 1000]);
  const st = await request(app).get(`/api/mt/files/${id}/status`).set(auth(team.walker.session, cid));
  assert.deepEqual(st.body, { received: 1000, size: 2500, complete: false });
  assert.equal((await request(app).get(`/api/mt/files/${id}`).set(auth(team.walker.session, cid))).status, 409, 'not downloadable until complete');
  r = await put(team.walker, cid, id, { ...meta, offset: st.body.received }, file.subarray(1000));
  assert.deepEqual([r.status, r.body.complete], [200, true]);
  r = await put(team.walker, cid, id, { ...meta, offset: 2500 }, Buffer.from('x'));
  assert.equal(r.status, 409, 'a finished file takes no more');
});

test('a bad hash gives 422 and resets the file', async () => {
  const team = await consented('f3');
  const cid = team.companyId;
  const file = bytes(1200);
  const id = uuid();
  const meta = { size: 1200, hash: sha(Buffer.from('something else')) };
  await put(team.walker, cid, id, { ...meta, offset: 0 }, file.subarray(0, 600));
  const r = await put(team.walker, cid, id, { ...meta, offset: 600 }, file.subarray(600));
  assert.equal(r.status, 422);
  const st = await request(app).get(`/api/mt/files/${id}/status`).set(auth(team.walker.session, cid));
  assert.deepEqual(st.body, { received: 0, size: 1200, complete: false });
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM mt_file_parts WHERE company_id=$1 AND file_id=$2', [cid, id]);
  assert.equal(Number(rows[0].n), 0);
  const again = await put(team.walker, cid, id, { size: 1200, hash: sha(file), offset: 0 }, file.subarray(0, 600));
  assert.equal(again.status, 409, 'the stored size and hash are fixed once the upload has started');
});

test('no recorded consent gives 403 consent_missing', async () => {
  const team = await t.makeTeam('f4');
  const r = await put(team.walker, team.companyId, uuid(), { size: 3, hash: sha(Buffer.from('abc')) }, Buffer.from('abc'));
  assert.deepEqual([r.status, r.body.error], [403, 'consent_missing']);
});

test('another company gets 404, and the same id there is a separate file', async () => {
  const a = await consented('f5');
  const b = await consented('f6');
  const file = bytes(500);
  const id = uuid();
  await put(a.walker, a.companyId, id, { size: 500, hash: sha(file) }, file);
  assert.equal((await request(app).get(`/api/mt/files/${id}/status`).set(auth(b.walker.session, b.companyId))).status, 404);
  assert.equal((await request(app).get(`/api/mt/files/${id}`).set(auth(b.walker.session, b.companyId))).status, 404);
  assert.equal((await request(app).get(`/api/mt/files/${id}/status`).set(auth(b.walker.session, a.companyId))).status, 403);
  const other = bytes(700);
  const r = await put(b.walker, b.companyId, id, { size: 700, hash: sha(other) }, other);
  assert.deepEqual([r.status, r.body.complete], [200, true]);
  const stA = await request(app).get(`/api/mt/files/${id}/status`).set(auth(a.walker.session, a.companyId));
  assert.equal(stA.body.size, 500);
});

test('a chunk over 1 MB gives 413, and bad parameters give 400', async () => {
  const team = await consented('f7');
  const cid = team.companyId;
  const big = Buffer.alloc(1024 * 1024 + 1, 1);
  assert.equal((await put(team.walker, cid, uuid(), { size: big.length, hash: sha(big) }, big)).status, 413);
  const ok = Buffer.alloc(1024 * 1024, 2);
  assert.equal((await put(team.walker, cid, uuid(), { size: ok.length, hash: sha(ok) }, ok)).status, 200);
  assert.equal((await put(team.walker, cid, 'nope', { size: 3, hash: sha(Buffer.from('abc')) }, Buffer.from('abc'))).status, 400);
  assert.equal((await put(team.walker, cid, uuid(), { kind: 'video', size: 3, hash: sha(Buffer.from('abc')) }, Buffer.from('abc'))).status, 400);
  assert.equal((await put(team.walker, cid, uuid(), { size: 3, hash: 'zz' }, Buffer.from('abc'))).status, 400);
  assert.equal((await put(team.walker, cid, uuid(), { size: 2, hash: sha(Buffer.from('abc')) }, Buffer.from('abc'))).status, 400, 'more bytes than declared');
});

test('team storage cap rejects a new file with a clear error', async () => {
  const team = await consented('quota');
  process.env.TEAM_STORAGE_CAP_MB = '0.001';
  try {
    const data = bytes(1200);
    const result = await put(team.walker, team.companyId, uuid(), { size: data.length, hash: sha(data) }, data);
    assert.deepEqual([result.status, result.body.error], [413, 'team_storage_full']);
    assert.match(result.body.message, /storage is full/i);
  } finally { delete process.env.TEAM_STORAGE_CAP_MB; }
});

test('scan upload requires a company-scoped signature and resumes by offset', async () => {
  process.env.TEAM_SYNC_ENABLED = 'true';
  process.env.TEAM_UPLOAD_SIGNING_KEY = 'test-only-signing-key';
  try {
    const team = await consented('signed-scan');
    const data = bytes(1500), id = uuid(), digest = sha(data);
    const unsigned = await put(team.walker, team.companyId, id, { kind: 'scan', size: data.length, hash: digest }, data.subarray(0, 500));
    assert.deepEqual([unsigned.status, unsigned.body.error], [403, 'invalid_upload_signature']);
    const signed = await request(app).post(`/api/mt/files/${id}/sign`).set(auth(team.walker.session, team.companyId))
      .send({ kind: 'scan', size: data.length, sha256: digest });
    assert.equal(signed.status, 200);
    const send = (offset, part) => request(app).put(`/api/mt/files/${id}?kind=scan&size=${data.length}&sha256=${digest}&offset=${offset}`)
      .set(auth(team.walker.session, team.companyId)).set('Content-Type', 'application/octet-stream')
      .set('X-Upload-Signature', signed.body.signature).set('X-Upload-Expires', String(signed.body.expires)).send(part);
    assert.equal((await send(0, data.subarray(0, 500))).body.received, 500);
    assert.equal((await send(500, data.subarray(500))).body.complete, true);
  } finally { delete process.env.TEAM_SYNC_ENABLED; delete process.env.TEAM_UPLOAD_SIGNING_KEY; }
});
