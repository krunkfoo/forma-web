const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { slugFromAddress } = require('../lib/share/listing');
const furniture = require('../public/share/furniture.json');

before(t.ready);
const scan = { floors: [], rooms: [], walls: [], faces: [], closedWalls: [], completionOpenings: [], fixesToCheck: [], openings: [], objects: [], electrical: [] };
const listing = (extra = {}) => ({ kind: 'listing', version: 1, title: 'Home', address: '8033 118th Ave NE, Kirkland', publish: true, consentAccepted: true, scan,
  listing: { status: 'For rent', price: '$3,200 / mo', beds: 3, baths: 2, measuredInteriorSqFt: 1420,
    rooms: [{ name: 'Bedroom', widthInches: 144, depthInches: 156 }], propertyType: 'SingleFamilyResidence',
    facts: [{ label: 'Built', value: '1978', source: 'King County record' }],
    agent: { name: 'Alex Agent', email: 'alex@example.com', brokerage: 'North Homes', licenseNumber: '12345' } }, ...extra });
const auth = team => ({ ...t.auth(team.walker.session, team.companyId), 'X-App-Key': 'test-app-key' });
const make = (team, body) => t.request(t.app).post('/api/mt/shares').set(auth(team)).send(body);

test('slug generation, collision, indexability, and redacted ordinary shares', async () => {
  assert.equal(slugFromAddress('8033 118th Ave NE, Kirkland, WA'), '8033-118th-ave-ne-kirkland');
  const team = await t.makeTeam('listing1');
  assert.equal((await make(team, listing({ publish: false }))).status, 400);
  assert.equal((await make(team, listing({ address: '' }))).status, 400);
  const a = await make(team, listing());
  const b = await make(team, listing());
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.url, '/homes/8033-118th-ave-ne-kirkland');
  assert.match(b.body.url, /^\/homes\/8033-118th-ave-ne-kirkland-[a-z0-9]+$/);
  const page = await t.request(t.app).get(a.body.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers['x-robots-tag'], 'index, follow');
  assert.match(page.text, /8033 118th Ave NE, Kirkland · 3 bed · For rent/);
  const ordinary = await make(team, { kind: 'floorPlan', version: 1, title: 'Private', address: 'Secret address', consentAccepted: true, scan });
  const privatePage = await t.request(t.app).get(ordinary.body.url);
  assert.match(privatePage.headers['x-robots-tag'], /noindex/);
  assert.doesNotMatch(privatePage.text, /Secret address/);
  const shares = await t.request(t.app).get('/api/mt/shares').set(auth(team));
  assert.equal(shares.body.shares.find(s => s.id === ordinary.body.id).address, null);
});

test('listing metadata, QR, badge, lifecycle, and public copy deletion', async () => {
  const team = await t.makeTeam('listing2');
  const made = await make(team, listing());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const page = await t.request(t.app).get(made.body.url);
  const json = JSON.parse(page.text.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.equal(json['@type'], 'SingleFamilyResidence');
  assert.equal(json.numberOfBedrooms, 3);
  assert.equal(json.floorSize.value, 1420);
  assert.equal(json.image, undefined);
  assert.equal(json.yearBuilt, undefined);
  assert.match(page.text, /King County record/);
  assert.match(page.text, /property="og:image" content="https:\/\/maketurn.ai\/homes\/[^\"]+\/floor-plan.png"/);
  assert.equal((await t.request(t.app).get(`${made.body.url}/floor-plan.png`)).status, 200);
  assert.equal((await t.db.query('SELECT unpublish_after_days FROM mt_shares WHERE id=$1', [made.body.id])).rows[0].unpublish_after_days, 30);
  const qr = await t.request(t.app).get(`${made.body.url}/qr.png`);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers['content-type'], 'image/png');
  assert.equal(qr.body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const changed = await t.request(t.app).patch(`/api/mt/shares/${made.body.id}/listing`).set(auth(team)).send({ status: 'Rented', unpublishAfterDays: 2 });
  assert.equal(changed.status, 200);
  assert.match((await t.request(t.app).get(made.body.url)).text, /class="status rented">Rented/);
  await t.db.query("UPDATE mt_shares SET status_changed_at = NOW() - INTERVAL '3 days' WHERE id=$1", [made.body.id]);
  const expired = await t.request(t.app).get(made.body.url);
  assert.equal(expired.status, 410);
  assert.match(expired.text, /This listing is no longer available/);
  assert.equal((await t.db.query('SELECT * FROM mt_shares WHERE id=$1', [made.body.id])).rows.length, 0);
  const other = await make(team, listing({ address: '100 Main St, Seattle' }));
  const deleted = await t.request(t.app).delete(`/api/mt/shares/${other.body.id}`).set(auth(team));
  assert.equal(deleted.status, 200);
  assert.equal((await t.db.query('SELECT * FROM mt_shares WHERE id=$1', [other.body.id])).rows.length, 0);
  assert.equal((await t.request(t.app).get(other.body.url)).status, 410);
});

test('common item sizes document their source', () => {
  assert.ok(furniture.sourceNote);
  assert.deepEqual(Object.keys(furniture.items), ['kingBed', 'queenBed', 'sectional', 'diningTableFor6']);
});

test('missing share and listing links show a useful page', async () => {
  for (const url of ['/homes/123-nowhere', '/s/123-nowhere']) {
    const page = await t.request(t.app).get(url);
    assert.equal(page.status, 404);
    assert.match(page.text, /This listing isn&#39;t here|This listing isn't here/);
    assert.match(page.text, /It may have been taken down by the agent, or the link has a typo/);
    assert.match(page.text, /Go to maketurn.ai/);
    assert.match(page.text, /Listing a home\?/);
    assert.match(page.headers['x-robots-tag'], /noindex/);
  }
});

test('listing leads with photos, home facts, plan, and agent contact', async () => {
  const team = await t.makeTeam('listing-layout');
  const made = await make(team, listing({ address: '482 Alder St, San Francisco' }));
  const page = await t.request(t.app).get(made.body.url);
  assert.equal(page.status, 200);
  assert.match(page.text, /3 bed, 2 bath on Alder Street/);
  assert.match(page.text, /sq ft, measured/);
  assert.match(page.text, /Photos/);
  assert.match(page.text, /Floor plan/);
  assert.match(page.text, /Ask about this home/);
  assert.match(page.text, /Make yours/);
  assert.ok(page.text.indexOf('Floor plan') < page.text.indexOf('Listing agent'));
});

test('sample listing is public, fictional, and has no live agent action', async () => {
  const page = await t.request(t.app).get('/homes/sample');
  assert.equal(page.status, 200);
  assert.match(page.text, /3 bed, 2 bath on Alder Street/);
  assert.match(page.text, /Sample listing/);
  assert.match(page.headers['x-robots-tag'], /noindex/);
  assert.doesNotMatch(page.text, /href="tel:/);
});
