const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseElevation } = require('../lib/propertyContext/usgsElevation');
const { parseCoverage } = require('../lib/propertyContext/usgsLidarCoverage');
const { parseFlood } = require('../lib/propertyContext/femaFloodZone');
const { parseFire } = require('../lib/propertyContext/calFireFhsz');
const { parseSoils } = require('../lib/propertyContext/usdaSoils');
const { parseBuildings } = require('../lib/propertyContext/buildingFootprints');
const { createService } = require('../lib/propertyContext');
const fixtures = require('./fixtures/property-context.json');

test('provider parsers normalize documented response shapes', () => {
  assert.equal(parseElevation(fixtures.elevation), 112.4);
  assert.equal(parseCoverage(fixtures.tnm).value.dem1m, true);
  assert.equal(parseFlood(fixtures.fema).value.zone, 'AE');
  assert.equal(parseFire(fixtures.fire).value, 'High');
  assert.equal(parseSoils(fixtures.soils).value.drainageClass, 'Well drained');
  assert.equal(parseBuildings(fixtures.buildings).value.count, 2);
});

test('provider failures and timeouts return errors without throwing', async () => {
  const service = createService({ fetchImpl: async () => { throw new Error('private secret'); }, timeoutMs: 5 });
  const result = await service.get(37, -122);
  assert.equal(result.layers.length, 0);
  assert.ok(result.errors.length >= 4);
  assert.ok(result.errors.every(e => !e.message.includes('secret')));
  const stalled = createService({ fetchImpl: () => new Promise(() => {}), timeoutMs: 5 });
  const timed = await stalled.get(37, -122);
  assert.ok(timed.errors.some(e => /timed out/.test(e.message)));
});

test('service sends only coordinates, caches rounded coordinates for 30 days, and retries after expiry', async () => {
  let time = 0;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const u = String(url);
    const body = u.includes('epqs.') ? fixtures.elevation : u.includes('tnmaccess.') ? fixtures.tnm
      : u.includes('hazards.fema.') ? fixtures.fema : u.includes('services.gis.') ? fixtures.fire : fixtures.soils;
    return { ok: true, json: async () => body };
  };
  const service = createService({ fetchImpl, now: () => time });
  const first = await service.get(37.123456, -122.123456);
  assert.equal(first.errors.length, 0);
  assert.equal(first.layers.length, 5);
  assert.equal(first.layers.find(l => l.id === 'usgs_elevation').value.maxFallFeet, 0);
  assert.ok(first.layers.every(l => l.license && l.fetchedAt && l.confidence));
  assert.equal(calls.length, 29);
  await service.get(37.123457, -122.123457);
  assert.equal(calls.length, 29);
  assert.ok(calls.every(c => !/address|user_id|userid/i.test(c.url + JSON.stringify(c.options))));
  time = 30 * 24 * 60 * 60 * 1000 + 1;
  await service.get(37.123456, -122.123456);
  assert.equal(calls.length, 58);
});

test('route requires app key, flag, and valid coordinate query', async () => {
  const { createRouter } = require('../routes/mtPropertyContext');
  const previous = { key: process.env.MAKETURN_APP_KEY, flag: process.env.PROPERTY_CONTEXT_ENABLED };
  process.env.MAKETURN_APP_KEY = 'test-app-key';
  process.env.PROPERTY_CONTEXT_ENABLED = '1';
  const router = createRouter({ get: async () => ({ layers: [], errors: [] }) });
  const handlers = router.stack.find(x => x.route?.path === '/property-context').route.stack;
  async function call(query, key) {
    return new Promise((resolve, reject) => {
      const req = { query, get: name => name === 'X-App-Key' ? key : undefined };
      const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, set() { return this; }, json(body) { resolve({ status: this.statusCode, body }); } };
      let i = 0; const next = e => { if (e) return reject(e); Promise.resolve(handlers[i++].handle(req, res, next)).catch(reject); };
      next();
    });
  }
  try {
    assert.equal((await call({ lat: '37', lon: '-122' })).status, 401);
    assert.equal((await call({ lat: 'oops', lon: '-122' }, 'test-app-key')).status, 400);
    assert.equal((await call({ lat: '37', lon: '-122' }, 'test-app-key')).status, 200);
    process.env.PROPERTY_CONTEXT_ENABLED = '0';
    assert.equal((await call({ lat: '37', lon: '-122' }, 'test-app-key')).status, 503);
  } finally {
    if (previous.key === undefined) delete process.env.MAKETURN_APP_KEY; else process.env.MAKETURN_APP_KEY = previous.key;
    if (previous.flag === undefined) delete process.env.PROPERTY_CONTEXT_ENABLED; else process.env.PROPERTY_CONTEXT_ENABLED = previous.flag;
  }
});

test('malformed provider payloads fail parsing rather than inventing values', () => {
  for (const parse of [parseElevation, parseCoverage, parseFlood, parseFire, parseSoils, parseBuildings]) {
    assert.throws(() => parse({}));
  }
});
