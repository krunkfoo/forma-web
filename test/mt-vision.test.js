const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const t = require('./_mt');
const { createRouter } = require('../routes/mtVision');

before(t.ready);

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
const frame = (id, roomId) => ({ id, roomId, jpegBase64: jpeg, camera: { x: 0, y: 1, z: 2, yaw: 0 }, kind: 'wall' });
const body = (scanId, roomId, frameId) => ({ scanId, rooms: [{ id: roomId, name: 'Kitchen' }], frames: [frame(frameId, roomId)] });
const fixture = (frameId, confidence) => ({ type: 'outlet', frameId, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, confidence });

function harness(client) {
  const app = express();
  app.use(express.json({ limit: '24mb' }));
  app.use('/api/mt', createRouter(client));
  return app;
}
const post = (app, who, companyId, payload) => t.request(app).post('/api/mt/vision/frames').set(t.auth(who.session, companyId)).send(payload);

async function consent(team) {
  const id = t.stableId('settings', 'company', team.companyId);
  const r = await t.push(team.regional, team.companyId, [await t.base(team.companyId, t.rec('settings', id, null,
    { scope: 'company', scopeId: team.companyId, values: { photos: { consent: { acceptedBy: team.regional.user.id } } } }, 5))]);
  assert.equal(r.body.results[0].status, 'applied');
}

test('requires MT auth, company membership, and existing photo consent', async () => {
  const team = await t.makeTeam('vision-auth');
  const calls = [];
  const app = harness({ messages: { create: async (x) => { calls.push(x); return {}; } } });
  const payload = body(t.uuid(), t.uuid(), t.uuid());
  assert.equal((await t.request(app).post('/api/mt/vision/frames').send(payload)).status, 401);
  assert.equal((await post(app, team.viewer, team.companyId, payload)).status, 403);
  const denied = await post(app, team.walker, team.companyId, payload);
  assert.deepEqual([denied.status, denied.body], [403, { error: 'consent_missing' }]);
  assert.equal((await post(t.app, team.walker, team.companyId, payload)).status, 403, 'production app mounts the route');
  assert.equal(calls.length, 0);
});

test('calls Claude once per room, filters weak or unsupported observations, and returns unknowns as null', async () => {
  const team = await t.makeTeam('vision-ok');
  await consent(team);
  const ids = [t.uuid(), t.uuid()];
  const frames = [t.uuid(), t.uuid()];
  const calls = [];
  const app = harness({ messages: { create: async (args) => {
    calls.push(args);
    const frameId = calls.length === 1 ? frames[0] : frames[1];
    return { content: [{ type: 'text', text: JSON.stringify({
      fixtures: [fixture(frameId, 0.9), fixture(frameId, 0.49), fixture(t.uuid(), 0.9)],
      materials: { floor: { name: 'oak laminate', confidence: 0.8 }, walls: { name: 'guess', confidence: 0.3 } },
      conditionNotes: ['Scuffed paint'],
    }) }], usage: { input_tokens: 12, output_tokens: 8 } };
  } } });
  const payload = { scanId: t.uuid(), rooms: ids.map((id, i) => ({ id, name: `Room ${i}` })), frames: frames.map((id, i) => frame(id, ids[i])) };
  const res = await post(app, team.walker, team.companyId, payload);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, 'claude-sonnet-5-5');
  assert.equal(calls[0].messages[0].content.filter((x) => x.type === 'image').length, 1);
  assert.equal(calls[1].messages[0].content.filter((x) => x.type === 'image').length, 1);
  assert.deepEqual(res.body, { scanId: payload.scanId, rooms: ids.map((id, i) => ({
    id, fixtures: [fixture(frames[i], 0.9)],
    materials: { floor: { name: 'oak laminate', confidence: 0.8 }, walls: null, ceiling: null, counters: null, trim: null },
    conditionNotes: ['Scuffed paint'],
  })) });
});

test('rejects invalid frames and limits before calling the model', async () => {
  const team = await t.makeTeam('vision-limits');
  await consent(team);
  let calls = 0;
  const app = harness({ messages: { create: async () => { calls++; return {}; } } });
  const payload = body(t.uuid(), t.uuid(), t.uuid());
  for (const bad of [
    { ...payload, frames: Array.from({ length: 41 }, (_, i) => frame(t.uuid(), payload.rooms[0].id)) },
    { ...payload, frames: [{ ...payload.frames[0], jpegBase64: Buffer.alloc(400 * 1024 + 1, 1).toString('base64') }] },
    { ...payload, frames: [{ ...payload.frames[0], roomId: t.uuid() }] },
    { ...payload, rooms: [...payload.rooms, { id: t.uuid(), name: 'Empty' }] },
    { ...payload, frames: [{ ...payload.frames[0], jpegBase64: 'not jpeg' }] },
  ]) assert.ok([400, 413].includes((await post(app, team.walker, team.companyId, bad)).status));
  assert.equal(calls, 0);
});

test('returns only photo-linked condition findings with valid crops', async () => {
  const team = await t.makeTeam('vision-findings');
  await consent(team);
  const payload = body(t.uuid(), t.uuid(), t.uuid());
  const app = harness({ messages: { create: async () => ({ content: [{ type: 'text', text: JSON.stringify({
    fixtures: [], materials: {}, conditionNotes: [], findings: [
      { note: 'Scuffed paint', frameId: payload.frames[0].id, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, confidence: 0.8 },
      { note: 'Guess', frameId: t.uuid(), box: { x: 0, y: 0, w: 1, h: 1 }, confidence: 0.9 },
    ],
  }) }] }) } });
  const res = await post(app, team.walker, team.companyId, payload);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.rooms[0].findings, [
    { note: 'Scuffed paint', frameId: payload.frames[0].id, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, confidence: 0.8 },
  ]);
});
