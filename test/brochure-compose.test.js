// POST /api/brochure/compose and lib/brochure/compose.js. The Claude client and validate() are stubbed.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { compose } = require('../lib/brochure/compose');

before(t.ready);

const okValidate = (doc) => ({ ok: true, errors: [], doc });
const fakeClient = (input) => ({ messages: { create: async () => ({ content: [{ type: 'tool_use', name: 'compose_patch', input }] }) } });
const run = (facts, instruction, patch, validate = okValidate) => compose({ facts, instruction, client: fakeClient(patch), validate });

const commercial = () => ({
  property: {
    address: '500 Dock Rd', kind: 'commercial',
    listing: { sale: { price: 2400000, display: 'show' }, lease: { rate: 14, per: 'sf_yr', display: 'show' } },
    facts: { buildingSf: { value: 12000, source: 'measured' }, ceilingFt: { value: 24, source: 'agent' }, yearBuilt: 1998 },
  },
  photos: [{ id: 'p1', url: 'u1', caption: 'Front' }, { id: 'p2', url: 'u2', caption: 'Kitchen' }],
  floorplans: [{ floor: 1, rooms: [{ name: 'Bay', widthFt: 100, lengthFt: 120, sf: 12000, source: 'measured' }] }],
  agent: { name: 'Sam Lee', brokerage: 'Acme', phone: '555-0100' },
  disclaimer: 'Measured by LiDAR; verify.',
});

test('measured facts, floorplans and agent contact survive a hostile patch', async () => {
  const facts = commercial();
  const r = await run(facts, 'make a flyer', {
    property: { facts: { buildingSf: { value: 99999, source: 'agent' } } },
    floorplans: [], agent: { phone: '000' },
    headline: 'Big dock building',
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.doc.property.facts.buildingSf, { value: 12000, source: 'measured' });
  assert.deepEqual(r.doc.floorplans, facts.floorplans);
  assert.equal(r.doc.agent.phone, '555-0100');
  assert.equal(r.doc.headline, 'Big dock building');
});

test('disclaimer is locked', async () => {
  const r = await run(commercial(), 'x', { disclaimer: 'No warranty at all' });
  assert.equal(r.doc.disclaimer, 'Measured by LiDAR; verify.');
});

test('"hide the price" sets display hide and keeps the number', async () => {
  const r = await run(commercial(), 'hide the price', { listing: { sale: { display: 'hide', price: 1 } } });
  assert.equal(r.doc.property.listing.sale.display, 'hide');
  assert.equal(r.doc.property.listing.sale.price, 2400000);
  assert.ok(r.changes.includes('Hid the sale price'));
});

test('a number the instruction literally states is set, with no source on the price', async () => {
  const r = await run(commercial(), 'set the lease rate to 16 a foot', { listing: { lease: { rate: 16 } } });
  assert.equal(r.doc.property.listing.lease.rate, 16);
  assert.equal('source' in r.doc.property.listing.lease, false);
  assert.equal('source' in r.doc.property.listing.sale, false);
});

test('a highlight with an invented number is dropped', async () => {
  const r = await run(commercial(), 'x', { highlights: ['24 ft clear ceilings', '8 dock doors', 'Built in 1998'] });
  assert.deepEqual(r.doc.highlights, ['24 ft clear ceilings', 'Built in 1998']);
  assert.ok(r.changes.some((c) => /Dropped a highlight/.test(c)));
});

test('an intro sentence with an invented number is stripped', async () => {
  const r = await run(commercial(), 'x', { intro: 'Warehouse space with room to grow. Only 3 miles from the port.' });
  assert.equal(r.doc.intro, 'Warehouse space with room to grow.');
});

test('ambiguous instruction returns questions', async () => {
  const r = await run(commercial(), 'make it pop', { questions: ['Sale flyer or lease flyer?'] });
  assert.deepEqual(r.questions, ['Sale flyer or lease flyer?']);
});

test('cover photo moves to the front and captions update', async () => {
  const r = await run(commercial(), 'use the kitchen photo as the cover', { coverPhotoId: 'p2', captions: { p1: 'Street view' } });
  assert.equal(r.doc.photos[0].id, 'p2');
  assert.equal(r.doc.photos[1].caption, 'Street view');
  assert.ok(r.changes.includes('Cover photo: Kitchen'));
});

test('default template follows property kind', async () => {
  const res = await run({ ...commercial(), property: { ...commercial().property, kind: 'residential' } }, 'x', {});
  assert.equal(res.doc.template, 'residential-leave-behind');
  const com = await run(commercial(), 'x', {});
  assert.equal(com.doc.template, 'commercial-flyer');
  const pick = await run(commercial(), 'x', { template: 'commercial-om-lite' });
  assert.equal(pick.doc.template, 'commercial-om-lite');
});

test('validation failure returns 422 with errors', async () => {
  const r = await run(commercial(), 'x', {}, () => ({ ok: false, errors: ['photos[0].url required'] }));
  assert.equal(r.status, 422);
  assert.deepEqual(r.errors, ['photos[0].url required']);
});

test('route: 401 without auth', async () => {
  const r = await t.request(t.app).post('/api/brochure/compose').send({ facts: {}, instruction: 'x' });
  assert.equal(r.status, 401);
});

test('route: happy path with a fake client, and 400 on a bad body', async () => {
  const me = await t.signIn('agent@brochure.test');
  t.app.locals.brochure = { client: fakeClient({ headline: 'Dock-high warehouse' }), validate: okValidate };
  const ok = await t.request(t.app).post('/api/brochure/compose').set(t.auth(me.session)).send({ facts: commercial(), instruction: 'lead with the dock' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.doc.headline, 'Dock-high warehouse');
  assert.ok(Array.isArray(ok.body.changes) && Array.isArray(ok.body.questions));
  const bad = await t.request(t.app).post('/api/brochure/compose').set(t.auth(me.session)).send({ facts: commercial() });
  assert.equal(bad.status, 400);
});
