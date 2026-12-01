// Brochure templates: one JSON document (lib/brochure/schema.js) rendered by lib/brochure/render.js into fixed-size
// HTML pages. Rules under test: bad documents are refused, price display states, no empty gaps, nothing invented.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/brochure/schema');
const samples = require('../lib/brochure/samples');
const { renderBrochure } = require('../lib/brochure/render');
const t = require('./_mt');
const { app, request } = t;

before(t.ready);

const TEMPLATES = ['residential-leave-behind', 'commercial-flyer', 'commercial-om-lite'];
const clone = (o) => JSON.parse(JSON.stringify(o));
const res = () => clone(samples.residential);
const com = () => clone(samples.commercial);
const render = (doc, template, opts) => renderBrochure({ ...doc, template: template || doc.template }, opts);

test('schema: both samples are valid', () => {
  assert.deepEqual(S.validate(samples.residential), { ok: true, errors: [] });
  assert.deepEqual(S.validate(samples.commercial), { ok: true, errors: [] });
});

test('schema: a bad template or kind is refused, and the error names the path', () => {
  const badTemplate = { ...res(), template: 'brochure-xl' };
  const r = S.validate(badTemplate);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.path === 'template'), JSON.stringify(r.errors));
  const badKind = res();
  badKind.property.kind = 'industrial';
  assert.ok(S.validate(badKind).errors.some((e) => e.path === 'property.kind'));
  assert.throws(() => renderBrochure(badTemplate), (e) => e instanceof S.BrochureError && e.errors.length > 0);
  assert.equal(S.validate(null).ok, false);
  assert.equal(S.validate('x').ok, false);
});

test('schema: required parts, enums and numbers are checked', () => {
  const d = res();
  delete d.property.address;
  d.property.listing.sale.display = 'maybe';
  d.property.facts.beds = -1;
  d.property.facts.buildingSf = { value: 1640, source: 'guess' };
  d.agent = { brokerage: 'Northgate' };
  d.style = { accent: 'blue', display: 'cursive' };
  d.floorplans = [{ floor: 'Main', rooms: [{ name: 'Hall', widthFt: 'wide', source: 'agent' }] }];
  const paths = S.validate(d).errors.map((e) => e.path);
  for (const p of ['property.address', 'property.listing.sale.display', 'property.facts.beds', 'property.facts.buildingSf.source',
    'agent.name', 'style.accent', 'style.display', 'floorplans[0].rooms[0].widthFt']) assert.ok(paths.includes(p), `${p} in ${paths}`);
});

test('schema: urls, svg and section names cannot carry script', () => {
  const d = res();
  d.photos[0].url = 'javascript:alert(1)';
  d.agent.logoUrl = 'ftp://x/y.png';
  d.floorplans[0].svg = '<svg><script>alert(1)</script></svg>';
  d.sectionOrder = ['photos', 'nonsense'];
  const paths = S.validate(d).errors.map((e) => e.path);
  for (const p of ['photos[0].url', 'agent.logoUrl', 'floorplans[0].svg', 'sectionOrder[1]']) assert.ok(paths.includes(p), `${p} in ${paths}`);
  d.floorplans[0].svg = '<svg viewBox="0 0 1 1" onload="x()"></svg>';
  assert.ok(S.validate(d).errors.some((e) => e.path === 'floorplans[0].svg'));
  d.floorplans[0].svg = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  assert.ok(!S.validate(d).errors.some((e) => e.path === 'floorplans[0].svg'));
});

test('schema: normalise fills defaults, trims, drops unknown keys and works out a missing room SF', () => {
  const n = S.normalise({
    template: 'commercial-flyer',
    property: { address: '  1 Main St ', kind: 'commercial', listing: {}, facts: {}, layout: 'wide' },
    headline: ' Hello ', agent: { name: 'A', brokerage: 'B', phone: '  ' },
    floorplans: [{ floor: 'Ground', rooms: [{ name: 'Shop', widthFt: 10, lengthFt: 12.5, source: 'measured' }] }],
  });
  assert.equal(n.property.address, '1 Main St');
  assert.equal(n.headline, 'Hello');
  assert.equal(n.intro, '');
  assert.deepEqual(n.highlights, []);
  assert.deepEqual(n.photos, []);
  assert.equal(n.style.display, 'serif');
  assert.match(n.style.accent, /^#[0-9a-f]{6}$/i);
  assert.ok(n.disclaimer.length > 40, 'a default disclaimer is supplied');
  assert.equal(n.agent.phone, undefined);
  assert.equal(n.property.layout, undefined);
  assert.equal(n.floorplans[0].rooms[0].sf, 125);
});

test('price: show formats the price, on_request says so, hide leaves the line out', () => {
  for (const template of TEMPLATES) {
    const d = res();
    d.property.listing.sale = { price: 1795000, display: 'show' };
    const shown = render(d, template);
    assert.match(shown, /\$1,795,000/, template);
    d.property.listing.sale.display = 'on_request';
    const asked = render(d, template);
    assert.match(asked, /Price on request/, template);
    assert.doesNotMatch(asked, /1,795,000|1795000/, template);
    d.property.listing.sale.display = 'hide';
    const hidden = render(d, template);
    assert.doesNotMatch(hidden, /1,795,000|1795000|on request/i, template);
  }
});

test('price: lease shows per month or per SF a year, on_request says Rate on request, and sale and lease sit together', () => {
  const d = com();
  d.property.listing.sale = { price: 2125000, display: 'show' };
  d.property.listing.lease = { rate: 32.5, per: 'sf_yr', leaseType: 'NNN', term: '3 to 5 years', display: 'show' };
  const both = render(d, 'commercial-flyer');
  assert.match(both, /\$2,125,000/);
  assert.match(both, /\$32\.50 \/ SF \/ yr/);
  assert.match(both, /NNN/);
  assert.match(both, /For Sale or Lease/);
  d.property.listing.lease = { rate: 4500, per: 'month', display: 'show' };
  assert.match(render(d, 'commercial-flyer'), /\$4,500 \/ month/);
  d.property.listing.lease.display = 'on_request';
  const asked = render(d, 'commercial-flyer');
  assert.match(asked, /Rate on request/);
  assert.doesNotMatch(asked, /4,500/);
  delete d.property.listing.sale;
  const lease = render(d, 'commercial-flyer');
  assert.match(lease, /For Lease/);
  assert.doesNotMatch(lease, /For Sale/);
});

test('price: a hidden price leaves no price element at all', () => {
  for (const template of TEMPLATES) {
    const d = res();
    assert.match(render(d, template), /class="price"/, `${template} has the element while the price is shown`);
    d.property.listing.sale.display = 'hide';
    assert.doesNotMatch(render(d, template), /class="price/, template);
    const c = com();
    c.property.listing.sale.display = 'hide';
    c.property.listing.lease.display = 'hide';
    assert.doesNotMatch(render(c, template), /class="price/, template);
  }
});

test('price: shown with no number renders nothing, or an Add prompt in a draft', () => {
  const d = res();
  delete d.property.listing.sale.price;
  assert.doesNotMatch(render(d, 'residential-leave-behind'), /class="price/);
  assert.match(render(d, 'residential-leave-behind', { draft: true }), /Add price/);
});

test('measured values carry a tiny mark, agent values do not', () => {
  const d = res();
  assert.match(render(d, 'residential-leave-behind'), /class="mk"/);
  d.property.facts.buildingSf.source = 'agent';
  d.property.facts.ceilingFt.source = 'agent';
  for (const fp of d.floorplans) for (const r of fp.rooms) r.source = 'agent';
  for (const template of TEMPLATES) assert.doesNotMatch(render(d, template), /class="mk"/, template);
  d.property.facts.buildingSf.source = 'measured';
  assert.match(render(d, 'residential-leave-behind'), /class="mk"/);
});

test('a missing fact renders no tile and no gap, and an Add prompt only in a draft', () => {
  const d = res();
  assert.match(render(d, 'residential-leave-behind'), />Beds</);
  delete d.property.facts.beds;
  const plain = render(d, 'residential-leave-behind');
  assert.doesNotMatch(plain, />Beds</);
  assert.doesNotMatch(plain, /Add beds/);
  assert.match(plain, />Baths</);
  const draft = render(d, 'residential-leave-behind', { draft: true });
  assert.match(draft, /Add beds/);
  const c = com();
  delete c.property.facts.zoning;
  delete c.property.facts.yearBuilt;
  for (const template of ['commercial-flyer', 'commercial-om-lite']) {
    const html = render(c, template);
    assert.doesNotMatch(html, />Zoning</, template);
    assert.doesNotMatch(html, />Year built</, template);
  }
});

test('every template renders both samples, in draft and not, with no undefined or NaN', () => {
  for (const doc of [samples.residential, samples.commercial]) {
    for (const template of TEMPLATES) {
      for (const draft of [false, true]) {
        const html = render(doc, template, { draft });
        assert.match(html, /^<!DOCTYPE html>/);
        assert.doesNotMatch(html.replace(/data:image[^"']+/g, ''), /undefined|NaN|\[object|null/, `${doc.property.address} in ${template}`);
        assert.match(html, new RegExp(`@page\\s*{\\s*size:\\s*(8\\.5in 11in|11in 8\\.5in)`));
        assert.ok(!/(src|href)="https?:/.test(html), 'self-contained: no external urls');
      }
    }
  }
});

test('page counts: letter portrait for the leave-behind, letter landscape for the commercial two', () => {
  const pages = (html) => (html.match(/<section class="page/g) || []).length;
  const r = render(res(), 'residential-leave-behind');
  assert.equal(pages(r), 2);
  assert.match(r, /size: 8\.5in 11in/);
  const c = com();
  const fly = render(c, 'commercial-flyer');
  assert.equal(pages(fly), 3);
  assert.match(fly, /size: 11in 8\.5in/);
  c.floorplans = [];
  assert.equal(pages(render(c, 'commercial-flyer')), 2);
  const om = render(com(), 'commercial-om-lite');
  const n = pages(om);
  assert.ok(n >= 5 && n <= 6, `om-lite has ${n} pages`);
});

test('a floor plan with no svg gets a schematic drawn from its rooms, and a supplied svg is used as it is', () => {
  const html = render(res(), 'residential-leave-behind');
  assert.match(html, /<svg[^>]*class="plan"/);
  for (const room of samples.residential.floorplans[0].rooms) assert.ok(html.includes(`>${room.name}<`), room.name);
  assert.match(html, /12′ × 13′/, 'dimensions are labelled W × L');
  const d = res();
  d.floorplans[0].svg = '<svg class="plan" viewBox="0 0 10 10" data-mine="1"><rect width="10" height="10"/></svg>';
  const own = render(d, 'residential-leave-behind');
  assert.match(own, /data-mine="1"/);
  assert.doesNotMatch(own, /Schematic floor plan/);
});

test('sectionOrder reorders the blocks of the second page', () => {
  const d = res();
  const at = (html, s) => html.indexOf(`<div data-section="${s}"`);
  const normal = render(d, 'residential-leave-behind');
  assert.ok(at(normal, 'floorplan') < at(normal, 'photos') && at(normal, 'photos') < at(normal, 'highlights'));
  d.sectionOrder = ['highlights', 'photos', 'floorplan'];
  const flipped = render(d, 'residential-leave-behind');
  assert.ok(at(flipped, 'highlights') < at(flipped, 'photos') && at(flipped, 'photos') < at(flipped, 'floorplan'));
});

test('the agent block, the locked disclaimer and the footer are on the page, and text is escaped', () => {
  const d = res();
  d.headline = 'Fish <b>& chips</b>';
  const html = render(d, 'residential-leave-behind');
  assert.match(html, /Dana Reyes/);
  assert.match(html, /Northgate Realty/);
  assert.ok(html.includes(samples.residential.disclaimer.slice(0, 40)));
  assert.match(html, /class="foot"[\s\S]*482 Alder Street/);
  assert.doesNotMatch(html, /<b>& chips/);
  assert.match(html, /Fish &lt;b&gt;&amp; chips&lt;\/b&gt;/);
});

test('the sample route needs a session, then serves each template, and refuses an unknown one', async () => {
  const anon = await request(app).get('/app/brochure/sample/commercial-flyer');
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.location, '/app/signin');
  const team = await t.makeTeam('brochure');
  const jar = { Cookie: `mt_session=${team.manager.session}` };
  for (const template of TEMPLATES) {
    const r = await request(app).get('/app/brochure/sample/' + template).set(jar);
    assert.equal(r.status, 200, template);
    assert.match(r.headers['content-type'], /html/);
    assert.match(r.text, /<section class="page/);
  }
  assert.equal((await request(app).get('/app/brochure/sample/nope').set(jar)).status, 404);
  const draft = await request(app).get('/app/brochure/sample/residential-leave-behind?draft=1').set(jar);
  assert.equal(draft.status, 200);
});
