// Saved brochures: facts.keys, the company-scoped /api/brochure/:id routes, render, and the /app/brochures editor.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/brochure/schema');
const samples = require('../lib/brochure/samples');
const { renderBrochure } = require('../lib/brochure/render');
const t = require('./_mt');
const { app, request } = t;

before(t.ready);

const clone = (o) => JSON.parse(JSON.stringify(o));
const com = () => clone(samples.commercial);
// The commercial sample with a shown sale price and a scanned building area.
const scanned = () => {
  const d = com();
  d.property.listing.sale = { price: 2125000, display: 'show' };
  d.property.facts.buildingSf.source = 'measured';
  return d;
};
const fakeClient = (input) => ({ messages: { create: async () => ({ content: [{ type: 'tool_use', name: 'compose_patch', input }] }) } });
const jar = (who, companyId) => ({ Cookie: `mt_session=${who.session}; mt_company=${companyId}` });
const api = (who, companyId) => t.auth(who.session, companyId);

test('keys: optional whole number, shown as a tile and a summary row in commercial templates', () => {
  const d = com();
  d.property.facts.keys = 18;
  assert.deepEqual(S.validate(d), { ok: true, errors: [] });
  assert.equal(S.normalise(d).property.facts.keys, 18);
  for (const bad of [0, 1.5, -2, '18']) {
    const x = com();
    x.property.facts.keys = bad;
    assert.ok(S.validate(x).errors.some((e) => e.path === 'property.facts.keys'), String(bad));
  }
  const flyer = renderBrochure({ ...d, template: 'commercial-flyer' });
  assert.match(flyer, /<span class="v">18<\/span><span class="lbl">Keys/);
  assert.match(flyer, /<th>Keys<\/th><td>18/);
  assert.match(renderBrochure({ ...d, template: 'commercial-om-lite' }), /<th>Keys<\/th><td>18/);
  assert.doesNotMatch(renderBrochure({ ...com(), template: 'commercial-flyer' }), /lbl">Keys|<th>Keys/);
});

test('saved brochures: auth, company scope, validation, history', async () => {
  const team = await t.makeTeam('bro1');
  const other = await t.makeTeam('bro2');
  const id = t.uuid();
  const url = `/api/brochure/${id}`;

  assert.equal((await request(app).get(url)).status, 401);
  assert.equal((await request(app).get(url).set(t.auth(team.manager.session))).status, 400, 'a company is required');
  assert.equal((await request(app).get(url).set(api(team.manager, team.companyId))).status, 404);

  const bad = com();
  delete bad.headline;
  const refused = await request(app).put(url).set(api(team.manager, team.companyId)).send({ doc: bad });
  assert.equal(refused.status, 422);
  assert.ok(refused.body.errors.some((e) => e.path === 'headline'));

  const saved = await request(app).put(`/api/brochure/${id.toUpperCase()}`).set(api(team.manager, team.companyId)).send({ doc: scanned() });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const got = await request(app).get(url).set(api(team.walker, team.companyId));
  assert.equal(got.status, 200);
  assert.equal(got.body.doc.property.address, samples.commercial.property.address);
  assert.deepEqual(got.body.history, []);

  assert.equal((await request(app).get(url).set(api(other.manager, other.companyId))).status, 404, 'another company cannot read it');
  const steal = await request(app).put(url).set(api(other.manager, other.companyId)).send({ doc: com() });
  assert.equal(steal.status, 404, 'another company cannot overwrite it');

  const edited = scanned();
  edited.headline = 'Edited at the desk';
  assert.equal((await request(app).put(url).set(api(team.manager, team.companyId)).send({ doc: edited })).status, 200);
  assert.equal((await request(app).get(url).set(api(team.manager, team.companyId))).body.doc.headline, 'Edited at the desk');

  t.app.locals.brochure = { client: fakeClient({ headline: 'Rail-served warehouse', listing: { sale: { display: 'on_request' } } }),
    validate: (doc) => { const v = S.validate(doc); return v.ok ? { ok: true, errors: [], doc: S.normalise(doc) } : v; } };
  const composed = await request(app).post(url + '/compose').set(api(team.manager, team.companyId)).send({ instruction: 'lead with the rail, price on request' });
  assert.equal(composed.status, 200, JSON.stringify(composed.body));
  assert.equal(composed.body.doc.headline, 'Rail-served warehouse');
  assert.equal(composed.body.doc.property.listing.sale.display, 'on_request');
  assert.ok(composed.body.changes.length >= 2 && Array.isArray(composed.body.questions));
  const after = await request(app).get(url).set(api(team.manager, team.companyId));
  assert.equal(after.body.doc.headline, 'Rail-served warehouse');
  assert.equal(after.body.history.length, 1);
  assert.equal(after.body.history[0].instruction, 'lead with the rail, price on request');
  assert.deepEqual(after.body.history[0].changes, composed.body.changes);
  assert.ok(!Number.isNaN(Date.parse(after.body.history[0].at)));

  assert.equal((await request(app).post(url + '/compose').set(api(team.manager, team.companyId)).send({})).status, 400);
  assert.equal((await request(app).post(url + '/compose').set(api(other.manager, other.companyId)).send({ instruction: 'x' })).status, 404);
  assert.equal((await request(app).post(`/api/brochure/${t.uuid()}/compose`).set(api(team.manager, team.companyId)).send({ instruction: 'x' })).status, 404);
});

test('render: posts a doc, gets a full html page back', async () => {
  const me = await t.signIn('render@brochure.test');
  assert.equal((await request(app).post('/api/brochure/render').send({ doc: com() })).status, 401);
  const ok = await request(app).post('/api/brochure/render').set(t.auth(me.session)).send({ doc: com() });
  assert.equal(ok.status, 200);
  assert.match(ok.headers['content-type'], /text\/html/);
  assert.match(ok.text, /^\s*<!DOCTYPE html>/i);
  assert.match(ok.text, /1220 Howard/);
  const bad = await request(app).post('/api/brochure/render').set(t.auth(me.session)).send({ doc: { template: 'nope' } });
  assert.equal(bad.status, 422);
  assert.ok(bad.body.errors.length > 0);
  assert.equal((await request(app).post('/api/brochure/render').set(t.auth(me.session)).send({})).status, 400);
});

test('web: list, editor, print, and company scope', async () => {
  const team = await t.makeTeam('bro3');
  const other = await t.makeTeam('bro4');
  const id = t.uuid();
  const doc = scanned();
  assert.equal((await request(app).put(`/api/brochure/${id}`).set(api(team.manager, team.companyId)).send({ doc })).status, 200);

  assert.equal((await request(app).get('/app/brochures')).headers.location, '/app/signin');
  const list = await request(app).get('/app/brochures').set(jar(team.manager, team.companyId));
  assert.equal(list.status, 200);
  assert.ok(list.text.includes(`/app/brochures/${id}`) && list.text.includes('1220 Howard'));
  assert.ok(!(await request(app).get('/app/brochures').set(jar(other.manager, other.companyId))).text.includes(id));
  assert.equal((await request(app).get('/app/brochures').set(jar(team.viewer, team.companyId))).status, 403);

  const page = await request(app).get(`/app/brochures/${id}`).set(jar(team.manager, team.companyId));
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`<iframe[^>]+/app/brochures/${id}/print`));
  assert.match(page.text, /Tell us how to build it/);
  assert.match(page.text, /<textarea/);
  assert.match(page.text, /measured by scan/);
  assert.match(page.text, /Download PDF/);
  assert.doesNotMatch(page.text, /edited by agent/i);
  assert.equal((await request(app).get(`/app/brochures/${id}`).set(jar(other.manager, other.companyId))).status, 404);

  const print = await request(app).get(`/app/brochures/${id}/print`).set(jar(team.manager, team.companyId));
  assert.equal(print.status, 200);
  assert.match(print.text, /<!DOCTYPE html>/i);
  assert.match(print.text, /1220 Howard/);
  assert.doesNotMatch(print.text, /window\.print/);
  assert.match((await request(app).get(`/app/brochures/${id}/print?print=1`).set(jar(team.manager, team.companyId))).text, /window\.print/);
  assert.equal((await request(app).get(`/app/brochures/${id}/print`).set(jar(other.manager, other.companyId))).status, 404);
});

test('brochures page for brokers is served at /brokers', async () => {
  const r = await request(app).get('/brokers/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Forma/);
  assert.doesNotMatch(r.text.replace('From the makers of MakeTurn', ''), /MakeTurn|mailto:/);
  assert.match(r.text, /From the makers of MakeTurn/);
  assert.match(r.text, /<meta name="robots" content="noindex">/);
  assert.match(r.text, /<figcaption[^>]*>Preview<\/figcaption>/);
  assert.match(r.text, /action="\/pilot"/);
  assert.match(r.text, /name="source" value="brokers"/);
  assert.match(r.text, /\/brokers\/demo\.gif/);
  assert.equal((await request(app).get('/brokers/demo.gif')).status, 200);
  for (const f of ['/robots.txt', '/sitemap.xml']) assert.doesNotMatch((await request(app).get(f)).text, /brokers/);
});
