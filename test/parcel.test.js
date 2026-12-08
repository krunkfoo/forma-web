const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/parcel.json');
const { createService } = require('../lib/parcel');

function response(body, type = 'application/json') {
  return { ok: true, headers: { get: () => type }, json: async () => body, arrayBuffer: async () => Buffer.from('png') };
}

test('Sonoma parcel gives county ring, measured area, ordered facts and private field requests', async () => {
  const calls = [];
  const service = createService({ fetchImpl: async url => {
    calls.push(String(url));
    return response(String(url).includes('CRAPublic') ? fixtures.sonomaLot : String(url).includes('exportImage') ? null : fixtures.sonoma,
      String(url).includes('exportImage') ? 'image/png' : 'application/json');
  }});
  const result = await service.get(38.495, -122.65);
  assert.equal(result.parcel.apn, '028-340-030');
  assert.deepEqual(result.parcel.ring, fixtures.sonoma.features[0].geometry.rings[0]);
  assert.ok(result.parcel.areaAcres > 0);
  assert.equal(result.parcel.recordedAcres, 10.48);
  assert.deepEqual(result.facts.map(f => f.id), ['propertyType', 'zoning', 'landUse', 'yearBuilt', 'jurisdiction', 'fireAgency']);
  assert.match(result.roofImage.url, /^\/api\/mt\/parcel\/roof\//);
  assert.ok(calls.every(u => !/Owner|Mailing|outFields=\*/i.test(u)));
  const png = await service.getRoof(result.roofImage.url.split('/').pop());
  assert.equal(png.toString(), 'png');
});

test('San Francisco active parcel joins zoning and latest assessor facts without owner fields', async () => {
  const calls = [];
  const service = createService({ fetchImpl: async url => {
    calls.push(String(url));
    const u = String(url);
    return response(u.includes('acdm-wktn') ? fixtures.sfParcels : u.includes('3i4a-hu95') ? fixtures.sfZoning : u.includes('wv5m-vpq2') ? fixtures.sfRoll : null,
      u.includes('exportImage') ? 'image/png' : 'application/json');
  }});
  const result = await service.get(37.7805, -122.4195);
  assert.equal(result.parcel.apn, '1234001');
  assert.equal(result.facts.find(f => f.id === 'yearBuilt').value, 1925);
  assert.equal(result.facts.find(f => f.id === 'units').value, 2);
  assert.ok(calls.every(u => !/owner|mailing/i.test(u)));
});

test('unsupported location and provider failures fail closed', async () => {
  const offline = createService({ fetchImpl: async () => { throw Error('private data'); } });
  assert.deepEqual(await offline.get(40, -120), { available: false, message: "Parcel lines aren't available for this county yet." });
  const failed = await offline.get(38.5, -122.65);
  assert.equal(failed.available, false);
  assert.ok(!JSON.stringify(failed).includes('private data'));
  const stalled = createService({ fetchImpl: () => new Promise(() => {}), timeoutMs: 5 });
  assert.equal((await stalled.get(38.5, -122.65)).available, false);
});

test('parcel and roof routes require app key and property flag', async () => {
  const { createRouter } = require('../routes/mtParcel');
  const previous = { key: process.env.MAKETURN_APP_KEY, flag: process.env.PROPERTY_CONTEXT_ENABLED };
  process.env.MAKETURN_APP_KEY = 'parcel-test-key';
  process.env.PROPERTY_CONTEXT_ENABLED = '1';
  const router = createRouter({ get: async () => ({ available: false }), getRoof: () => Buffer.from('png') });
  async function call(path, query, key) {
    const handlers = router.stack.find(x => x.route?.path === path).route.stack;
    return new Promise((resolve, reject) => {
      const req = { query, params: { key: 'a'.repeat(64) }, get: () => key };
      const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, set() { return this; }, json(body) { resolve({ status: this.statusCode, body }); }, send(body) { resolve({ status: this.statusCode, body }); }, sendStatus(n) { resolve({ status: n }); } };
      let i = 0; const next = e => { if (e) return reject(e); Promise.resolve(handlers[i++].handle(req, res, next)).catch(reject); };
      next();
    });
  }
  try {
    assert.equal((await call('/parcel', { lat: '37', lon: '-122' })).status, 401);
    assert.equal((await call('/parcel', { lat: 'bad', lon: '-122' }, 'parcel-test-key')).status, 400);
    assert.equal((await call('/parcel', { lat: '37', lon: '-122' }, 'parcel-test-key')).status, 200);
    assert.equal((await call('/parcel/roof/:key', {}, 'parcel-test-key')).status, 200);
    process.env.PROPERTY_CONTEXT_ENABLED = '0';
    assert.equal((await call('/parcel', { lat: '37', lon: '-122' }, 'parcel-test-key')).status, 503);
    assert.equal((await call('/parcel/roof/:key', {}, 'parcel-test-key')).status, 503);
  } finally {
    if (previous.key === undefined) delete process.env.MAKETURN_APP_KEY; else process.env.MAKETURN_APP_KEY = previous.key;
    if (previous.flag === undefined) delete process.env.PROPERTY_CONTEXT_ENABLED; else process.env.PROPERTY_CONTEXT_ENABLED = previous.flag;
  }
});
