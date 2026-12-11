const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const t = require('./_mt');
const { createRouter } = require('../routes/mtRedesignRender');
const redesign = require('../lib/redesignRender');
const credits = require('../lib/mtCredits');

before(t.ready);

const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8, 69, 120, 105, 102, 0, 0, 0xff, 0xd9]);
const spec = { wallColor: { name: 'Warm White', hex: '#f5f0e8', brandCode: 'WW-1' }, floor: { name: 'Oak', swatch: '#b18b61' }, products: [{ name: 'Sofa', store: 'Example', description: 'Blue linen sofa', footprintFeet: { width: 6, depth: 3 } }], keep: ['Fireplace'], visibleWalls: 'North wall and west wall' };

test('render default is the released image model', () => {
  assert.equal(redesign.DEFAULT_MODEL, 'gemini-3.1-flash-image');
});
function harness(client) { const app = express(); app.use('/api/mt', createRouter(client)); return app; }
function post(app, team, body = spec) { return t.request(app).post('/api/mt/redesign-render').set(t.auth(team.walker.session, team.companyId)).set('X-App-Key', 'test-app-key').field('spec', JSON.stringify(body)).attach('photo', photo, { filename: 'room.jpg', contentType: 'image/jpeg' }); }

test('flag off returns 503', async () => {
  const team = await t.makeTeam('render-off');
  delete process.env.REDESIGN_RENDER_ENABLED;
  assert.equal((await post(harness({ render: async () => { throw Error('called'); } }), team)).status, 503);
});

test('daily company cap returns 429 before another model call', async () => {
  const team = await t.makeTeam('render-cap');
  process.env.REDESIGN_RENDER_ENABLED = '1';
  process.env.CREDITS_ENABLED = '1';
  await credits.grant(team.companyId, 2, 'render-cap-test');
  process.env.REDESIGN_RENDER_DAILY_CAP = '1';
  let calls = 0;
  const app = harness({ render: async () => { calls++; return { bytes: photo, mimeType: 'image/jpeg' }; } });
  assert.equal((await post(app, team)).status, 200);
  assert.equal(Number((await t.db.query('SELECT count FROM mt_redesign_render_counts WHERE company_id=$1', [team.companyId])).rows[0].count), 1);
  assert.equal((await post(app, team)).status, 429);
  assert.equal(calls, 1);
  assert.equal(await credits.balance(team.companyId), 1);
  delete process.env.REDESIGN_RENDER_ENABLED;
  delete process.env.CREDITS_ENABLED;
  delete process.env.REDESIGN_RENDER_DAILY_CAP;
});

test('prompt is grounded, excludes address, strips EXIF, and response is labeled', async () => {
  const team = await t.makeTeam('render-prompt');
  process.env.REDESIGN_RENDER_ENABLED = '1';
  process.env.CREDITS_ENABLED = '1';
  await credits.grant(team.companyId, 1, 'render-prompt-test');
  let input;
  const app = harness({ render: async (args) => { input = args; return { bytes: photo, mimeType: 'image/jpeg' }; } });
  const res = await post(app, team, { ...spec, address: '123 Private Street' }).buffer(true).parse((response, done) => { const chunks = []; response.on('data', (c) => chunks.push(c)); response.on('end', () => done(null, Buffer.concat(chunks))); });
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-digitally-altered'], 'true');
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.deepEqual(res.body, photo);
  for (const word of ['geometry', 'windows', 'doors', 'camera']) assert.match(input.prompt, new RegExp(word, 'i'));
  assert.match(input.prompt, /North wall and west wall/);
  assert.match(input.prompt, /6.*3/);
  assert.doesNotMatch(input.prompt, /123 Private Street/);
  assert.equal(input.photo.includes(Buffer.from('Exif')), false);
  delete process.env.REDESIGN_RENDER_ENABLED;
  delete process.env.CREDITS_ENABLED;
});

test('timeout returns a clean error', async () => {
  const team = await t.makeTeam('render-timeout');
  process.env.REDESIGN_RENDER_ENABLED = '1';
  process.env.CREDITS_ENABLED = '1';
  await credits.grant(team.companyId, 1, 'render-timeout-test');
  const app = harness({ render: async () => { const error = new Error('private upstream detail'); error.name = 'AbortError'; throw error; } });
  const res = await post(app, team);
  assert.equal(res.status, 504);
  assert.deepEqual(res.body, { error: 'render_timeout', message: "Couldn't make a photo preview. Try again." });
  assert.equal(await credits.balance(team.companyId), 1);
  delete process.env.REDESIGN_RENDER_ENABLED;
  delete process.env.CREDITS_ENABLED;
});

test('empty balance returns 402 before calling Google', async () => {
  const team = await t.makeTeam('render-empty');
  process.env.REDESIGN_RENDER_ENABLED = '1';
  process.env.CREDITS_ENABLED = '1';
  let calls = 0;
  const res = await post(harness({ render: async () => { calls++; throw Error('called'); } }), team);
  assert.equal(res.status, 402);
  assert.deepEqual(res.body, { error: 'no_credits', balance: 0 });
  assert.equal(calls, 0);
  delete process.env.REDESIGN_RENDER_ENABLED;
  delete process.env.CREDITS_ENABLED;
});
