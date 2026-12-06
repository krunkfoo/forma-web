const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { newDb } = require('pg-mem');

process.env.MAKETURN_APP_KEY = 'test-app-key';
process.env.JWT_SECRET = 'x'.repeat(40);
delete process.env.RESEND_API_KEY;
delete process.env.NOTIFY_EMAIL;
delete process.env.PUBLIC_BASE_URL;

// Inject an in-memory Postgres before the app loads.
const db = require('../db');
const { Pool } = newDb().adapters.createPg();
const pool = new Pool();
db.query = (text, params) => pool.query(text, params);

const app = require('../server');
const { applyMigrations } = require('../db/migrate');

const KEY = { 'X-App-Key': 'test-app-key' };
const tokenOf = (url) => url.split('/').pop();

before(async () => {
  const log = console.log;
  console.log = () => {};  // keep app logging out of the test runner's stdout
  try { await applyMigrations(); } finally { console.log = log; }
});

async function makeLink(kind, payload, title = 'Test link') {
  const res = await request(app).post('/api/links').set(KEY).send({ kind, title, payload });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const bidPayload = {
  property: 'Maple <b>Court</b>', unit: '4B', trade: 'painting',
  lines: [
    { ref: 'P1', room: 'Living room', work: 'Repaint walls', quantity: 'about 320 sq ft', spec: 'Eggshell' },
    { ref: 'P2', room: 'Hall', work: 'Repaint trim', quantity: 'about 40 ft', spec: 'Semi-gloss' },
  ],
  notes: ['Lockbox access'], checks: ['Confirm ceiling height'],
};

test('site is served only on maketurn.ai; other hosts keep today\'s behaviour', async () => {
  const mt = await request(app).get('/').set('Host', 'maketurn.ai');
  assert.equal(mt.status, 200);
  assert.match(mt.text, /maketurn/i);
  const css = await request(app).get('/styles.css').set('Host', 'maketurn.ai');
  assert.equal(css.status, 200);
  for (const f of ['/site.css', '/pilot.html', '/privacy', '/support', '/terms', '/privacy.html', '/img/app-scope.webp', '/property-managers', '/property-managers.html', '/homeowners', '/homeowners.html', '/img/home-hub.webp']) {
    assert.equal((await request(app).get(f).set('Host', 'maketurn.ai')).status, 200, f);
  }
  for (const f of ['/contractors.html', '/sample.html', '/contractors', '/sample']) {
    const r = await request(app).get(f).set('Host', 'maketurn.ai');
    assert.equal(r.status, 301, f);
    assert.equal(r.headers.location, '/', f);
  }
  const other = await request(app).get('/').set('Host', 'forma-web-edud.onrender.com');
  assert.equal(other.status, 200);
  assert.doesNotMatch(other.text, /maketurn/i);
  for (const f of ['/styles.css', '/site.css']) {
    assert.equal((await request(app).get(f).set('Host', 'forma-web-edud.onrender.com')).status, 404, f);
  }
});

test('other maketurn hosts 301 to https://maketurn.ai with the same path', async () => {
  for (const host of ['maketurn.app', 'maketurn.io', 'www.maketurn.ai']) {
    const res = await request(app).get('/pilot.html?x=1').set('Host', host);
    assert.equal(res.status, 301, host);
    assert.equal(res.headers.location, 'https://maketurn.ai/pilot.html?x=1');
  }
});

test('/pilot stores a sign-up and ignores honeypot submissions', async () => {
  const form = {
    email: 'dana@example.org', name: 'Dana Lee', role: 'Owner', company: 'Lee PM', next_turn_date: '2026-12-15',
    turns_per_year: '30', contractor_workflow: 'Get several bids', phone_model: 'iPhone 15 Pro',
  };
  const ok = await request(app).post('/pilot').type('form').send(form);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Thank you/);
  const { rows } = await db.query('SELECT * FROM pilot_signups');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, 'dana@example.org');
  assert.equal(rows[0].phone_model, 'iPhone 15 Pro');
  assert.equal(rows[0].next_turn_date, '2026-12-15');
  assert.equal(rows[0].turns_per_year, '30');
  assert.equal(rows[0].contractor_workflow, 'Get several bids');

  const bot = await request(app).post('/pilot').type('form').send({ ...form, email: 'bot@example.org', website: 'http://spam' });
  assert.equal(bot.status, 200);
  const after = await db.query('SELECT * FROM pilot_signups');
  assert.equal(after.rows.length, 1);
});

const tokenIn = (html) => (html.match(/name="token" value="([^"]+)"/) || [])[1];

test('/pilot step 1 asks for three things, says what happens next and returns a token, not a row id', async () => {
  const ok = await request(app).post('/pilot').type('form').send({ email: 'sam@example.org', name: 'Sam Roe', next_turn_date: 'early January', source: 'pilot' });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /We'll email you to plan your first turn\./);
  const token = tokenIn(ok.text);
  assert.ok(token && token.length >= 32);
  const { rows } = await db.query("SELECT * FROM pilot_signups WHERE email='sam@example.org'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].next_turn_date, 'early January');
  for (const col of ['company', 'role', 'turns_per_year', 'contractor_workflow', 'phone_model']) assert.equal(rows[0][col], null, col);
  assert.notEqual(rows[0].followup_token_hash, token);  // only the hash is stored
  assert.doesNotMatch(ok.text, new RegExp(`value="${rows[0].id}"`));
  assert.doesNotMatch(ok.text, /name="id"/);
});

test('/pilot/details updates the same row from the token, only that row, and expires', async () => {
  const a = await request(app).post('/pilot').type('form').send({ email: 'a@example.org', name: 'Ann A' });
  const b = await request(app).post('/pilot').type('form').send({ email: 'b@example.org', name: 'Bo B' });
  const [ta, tb] = [tokenIn(a.text), tokenIn(b.text)];
  assert.notEqual(ta, tb);
  const before = (await db.query('SELECT COUNT(*) AS n FROM pilot_signups')).rows[0].n;

  const more = { company: 'Ann PM', turns_per_year: '24', contractor_workflow: 'A mix of both', phone_model: 'iPhone 16 Pro' };
  const ok = await request(app).post('/pilot/details').type('form').send({ token: ta, ...more });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Thanks/);
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM pilot_signups')).rows[0].n, before);  // updated, not inserted
  const rowA = (await db.query("SELECT * FROM pilot_signups WHERE email='a@example.org'")).rows[0];
  assert.equal(rowA.company, 'Ann PM');
  assert.equal(rowA.turns_per_year, '24');
  assert.equal(rowA.contractor_workflow, 'A mix of both');
  assert.equal(rowA.phone_model, 'iPhone 16 Pro');
  const rowB = (await db.query("SELECT * FROM pilot_signups WHERE email='b@example.org'")).rows[0];
  assert.equal(rowB.company, null);

  // A blank step 2 keeps what is there; an unknown or missing token changes nothing.
  await request(app).post('/pilot/details').type('form').send({ token: ta });
  assert.equal((await db.query("SELECT company FROM pilot_signups WHERE email='a@example.org'")).rows[0].company, 'Ann PM');
  for (const token of ['nope', '']) {
    const bad = await request(app).post('/pilot/details').type('form').send({ token, company: 'Hacked' });
    assert.equal(bad.status, 400);
  }
  assert.equal((await db.query("SELECT COUNT(*) AS n FROM pilot_signups WHERE company='Hacked'")).rows[0].n, 0);

  // Step 2 only works for a day after step 1.
  await db.query("UPDATE pilot_signups SET created_at = NOW() - INTERVAL '2 days' WHERE email='b@example.org'");
  const late = await request(app).post('/pilot/details').type('form').send({ token: tb, company: 'Too late' });
  assert.equal(late.status, 400);
  assert.equal((await db.query("SELECT company FROM pilot_signups WHERE email='b@example.org'")).rows[0].company, null);
});

test('/pilot: step 1 shows the optional step 2 form with a skip; honeypot gets none', async () => {
  const ok = await request(app).post('/pilot').type('form').send({ email: 'cy@example.org', name: 'Cy C' });
  for (const name of ['company', 'turns_per_year', 'contractor_workflow', 'phone_model']) assert.match(ok.text, new RegExp(`name="${name}"`));
  assert.match(ok.text, /Skip for now/);

  const bot = await request(app).post('/pilot').type('form').send({ email: 'bot2@example.org', name: 'Bot', website: 'http://spam' });
  assert.equal(bot.status, 200);
  assert.equal(tokenIn(bot.text), undefined);
  assert.equal((await db.query("SELECT COUNT(*) AS n FROM pilot_signups WHERE email='bot2@example.org'")).rows[0].n, 0);

  const odd = await request(app).post('/pilot').type('form').send({ email: 'pat@example.org', name: 'Pat P', source: 'contractors' });
  assert.equal(odd.status, 200);
  assert.equal((await db.query("SELECT source FROM pilot_signups WHERE email='pat@example.org'")).rows[0].source, 'pilot', 'a source outside pilot, brokers, homeowners is stored as pilot');
});

test('/pilot: broker sign-ups are stored by source, get a neutral thank-you and a "Broker signup" email subject', async () => {
  const sent = [];
  const realFetch = global.fetch;
  process.env.RESEND_API_KEY = 'k'; process.env.NOTIFY_EMAIL = 'me@example.org';
  global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body).subject); return { ok: true }; };
  try {
    const r = await request(app).post('/pilot').type('form').send({ email: 'bo@example.org', name: 'Bo Broker', company: 'Acme Realty', source: 'brokers' });
    assert.equal(r.status, 200);
    assert.match(r.text, /Thanks — we'll be in touch about getting you set up to scan and build brochures\./);
    assert.doesNotMatch(r.text.replace(/\/maketurn\//g, ""), /MakeTurn|turn|pilot/i);
    assert.equal(tokenIn(r.text), undefined);
    assert.equal((await db.query("SELECT source FROM pilot_signups WHERE email='bo@example.org'")).rows[0].source, 'brokers');
    assert.deepEqual(sent, ['Broker signup: Bo Broker']);
    sent.length = 0;
    await request(app).post('/pilot').type('form').send({ email: 'pm@example.org', name: 'Pam M', source: 'homeowners' });
    assert.deepEqual(sent, ['MakeTurn pilot sign-up: Pam M']);
    assert.equal((await db.query("SELECT source FROM pilot_signups WHERE email='pm@example.org'")).rows[0].source, 'homeowners');
  } finally {
    global.fetch = realFetch; delete process.env.RESEND_API_KEY; delete process.env.NOTIFY_EMAIL;
  }
});

test('links API: auth and secret checks', async () => {
  process.env.MAKETURN_APP_KEY = '';
  assert.equal((await request(app).post('/api/links').send({})).status, 503);
  process.env.MAKETURN_APP_KEY = 'test-app-key';

  assert.equal((await request(app).post('/api/links').send({})).status, 401);
  assert.equal((await request(app).post('/api/links').set('X-App-Key', 'nope').send({})).status, 401);

  const link = await makeLink('bid', bidPayload);
  assert.match(link.url, /^https:\/\/maketurn\.ai\/b\/[\w-]+$/);
  const bad = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', 'wrong');
  assert.equal(bad.status, 404);
  const unknown = await request(app).get('/api/links/00000000-0000-4000-8000-000000000000').set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(unknown.status, 404);
  const wrongDelete = await request(app).delete(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', 'wrong');
  assert.equal(wrongDelete.status, 404);
  const good = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(good.status, 200);
  assert.deepEqual(good.body, { kind: 'bid', status: 'active', responses: [] });
});

test('bid round trip: server computes the total; latest per email wins', async () => {
  const link = await makeLink('bid', bidPayload);
  const token = tokenOf(link.url);

  const page = await request(app).get(`/b/${token}`);
  assert.equal(page.status, 200);
  assert.match(page.headers['cache-control'], /no-store/);
  assert.match(page.text, /Price this job/);
  assert.match(page.text, /Contractor to check/);
  assert.match(page.text, /Sizes are measured by phone/);
  assert.match(page.text, /Maple &lt;b&gt;Court&lt;\/b&gt;/);  // escaped
  assert.doesNotMatch(page.text, /Maple <b>Court/);

  const send = (fields) => request(app).post(`/b/${token}`).type('form').send({
    bidder_name: 'Pat Painter', company: 'Pat Co', phone: '555-0100', notes: 'Can start Monday', ...fields,
  });
  const first = await send({ email: 'pat@example.org', price_0: '$1,200.50', price_1: '99.50', total: '1' });
  assert.equal(first.status, 200);
  assert.match(first.text, /\$1,300\.00/);

  const bad = await send({ email: 'pat@example.org', price_0: 'abc' });
  assert.equal(bad.status, 400);

  await send({ email: 'PAT@example.org', price_0: '1000', price_1: '' });  // update, different case
  await send({ email: 'sam@example.org', bidder_name: 'Sam', price_0: '900', price_1: '50' });

  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(api.body.responses.length, 2);
  const pat = api.body.responses.find((r) => r.email.toLowerCase() === 'pat@example.org');
  assert.equal(pat.total, 1000);
  assert.deepEqual(pat.line_prices, { P1: 1000 });
  const sam = api.body.responses.find((r) => r.email === 'sam@example.org');
  assert.equal(sam.total, 950);
  assert.deepEqual(sam.line_prices, { P1: 900, P2: 50 });
});

test('approval round trip', async () => {
  const link = await makeLink('approval', {
    property: 'Maple Court', unit: '4B',
    rooms: [{ name: 'Living <script>alert(1)</script>', decision: 'Repaint', finish: 'Eggshell' }],
    bids: [{ trade: 'painting', bidder: 'Pat Co', total: 1000 }],
    total: 3200, completion_date: '2026-12-20',
    images: [{ caption: 'Before', data_url: 'data:image/jpeg;base64,/9j/4AAQ' }],
  });
  assert.match(link.url, /\/a\/[\w-]+$/);
  const token = tokenOf(link.url);

  const page = await request(app).get(`/a/${token}`);
  assert.equal(page.status, 200);
  assert.match(page.headers['cache-control'], /no-store/);
  assert.match(page.text, /id="total">\$3,200</);
  assert.match(page.text, />Ask a question</);
  assert.match(page.text, /Bid by Pat Co · valid until [A-Z][a-z]{2} \d{1,2}/);
  assert.match(page.text, /<img src="data:image\/jpeg;base64,\/9j\/4AAQ"/);
  assert.doesNotMatch(page.text, /<script>alert/);

  const bad = await request(app).post(`/a/${token}`).type('form').send({ name: 'Owen', decision: 'maybe' });
  assert.equal(bad.status, 400);
  const ok = await request(app).post(`/a/${token}`).type('form').send({ name: 'Owen Owner', decision: 'changes', comment: 'Pick a lighter colour' });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Thank you/);

  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(api.body.kind, 'approval');
  assert.equal(api.body.responses.length, 1);
  assert.equal(api.body.responses[0].decision, 'changes');
  assert.equal(api.body.responses[0].comment, 'Pick a lighter colour');
});

test('approval payload rejects non-jpeg images', async () => {
  const res = await request(app).post('/api/links').set(KEY).send({
    kind: 'approval', title: 't', payload: { images: [{ caption: 'x', data_url: 'javascript:alert(1)' }] },
  });
  assert.equal(res.status, 400);
});

test('expired and revoked links show a polite page and refuse submissions', async () => {
  const link = await makeLink('bid', bidPayload);
  const token = tokenOf(link.url);
  await db.query('UPDATE share_links SET expires_at=$1 WHERE id=$2', [new Date(Date.now() - 1000), link.id]);

  const page = await request(app).get(`/b/${token}`);
  assert.equal(page.status, 410);
  assert.match(page.text, /no longer active/);
  const post = await request(app).post(`/b/${token}`).type('form').send({ bidder_name: 'A', email: 'a@example.org', price_0: '5' });
  assert.equal(post.status, 410);
  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(api.body.status, 'expired');

  const fresh = await makeLink('bid', bidPayload);
  const del = await request(app).delete(`/api/links/${fresh.id}`).set(KEY).set('X-Link-Secret', fresh.secret);
  assert.equal(del.status, 200);
  assert.equal((await request(app).get(`/b/${tokenOf(fresh.url)}`)).status, 410);
  assert.equal((await request(app).get('/b/not-a-token')).status, 404);
});

const scopePayload = {
  ...bidPayload,
  scope: {
    revision: 3, revisionId: 'r3-7f2a9c',
    inclusions: ['Patch nail holes'], exclusions: ['Ceiling repairs <i>'],
    lines: [
      { ref: 'P1', room: 'Bedroom', work: 'Repaint walls', quantity: 312, unit: 'sq ft', confidence: 'measured', prep: 'light', coats: 2, material: 'Eggshell', note: 'Scuffs behind door' },
      { ref: 'P2', room: 'Hall', work: 'Repaint ceiling', quantity: null, confidence: 'missing', prep: 'none', coats: 2 },
      { ref: 'F1', room: 'Hall', work: 'Replace carpet', quantity: 40, unit: 'sq ft', confidence: 'about' },
    ],
  },
};

test('bid page shows scope revision, line details and "Measure on site" for missing quantities', async () => {
  const link = await makeLink('bid', scopePayload);
  const page = await request(app).get(`/b/${tokenOf(link.url)}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Rev 3/);
  assert.match(page.text, /Patch nail holes/);
  assert.match(page.text, /Ceiling repairs &lt;i&gt;/);
  assert.match(page.text, /Prep: light/);
  assert.match(page.text, /Coats: 2/);
  assert.match(page.text, /Confidence: measured/);
  assert.match(page.text, /Note: Scuffs behind door/);
  assert.match(page.text, /312 sq ft/);
  assert.match(page.text, /about 40 sq ft/);
  assert.match(page.text, /Measure on site/);
  assert.match(page.text, /name="revisionId" value="r3-7f2a9c"/);
});

test('old payloads with no scope fields still work end to end', async () => {
  const link = await makeLink('bid', bidPayload);  // no scope
  const token = tokenOf(link.url);
  const res = await request(app).post(`/b/${token}`).type('form').send({
    bidder_name: 'Old Timer', email: 'old@example.org', price_0: '100', price_1: '50',
  });
  assert.equal(res.status, 200);
  assert.match(res.text, /\$150\.00/);
  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  const r = api.body.responses[0];
  assert.equal(r.total, 150);
  assert.deepEqual(r.line_prices, { P1: 100, P2: 50 });
  assert.equal(r.revision_id, null);
  assert.deepEqual(r.excluded, []);
  assert.deepEqual(r.exclusions, []);
});

test('excluded lines do not count toward the total; notes and exclusions are stored', async () => {
  const link = await makeLink('bid', scopePayload);
  const token = tokenOf(link.url);
  const res = await request(app).post(`/b/${token}`).type('form').send({
    bidder_name: 'Pat', email: 'pat@example.org', revisionId: 'r3-7f2a9c',
    price_0: '500', price_1: '200', note_1: 'Needs a ladder', excluded_1: 'on', price_2: '300.50',
    exclusions: 'Moving furniture\n\nHauling away debris',
  });
  assert.equal(res.status, 200);
  assert.match(res.text, /\$800\.50/);
  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  const r = api.body.responses[0];
  assert.equal(r.total, 800.5);
  assert.deepEqual(r.line_prices, { P1: 500, F1: 300.5 });
  assert.deepEqual(r.excluded, ['P2']);
  assert.deepEqual(r.line_notes, { P2: 'Needs a ladder' });
  assert.deepEqual(r.exclusions, ['Moving furniture', 'Hauling away debris']);
  assert.equal(r.revision_id, 'r3-7f2a9c');

  // The JSON shape from the contract works too.
  const json = await request(app).post(`/b/${token}`).send({
    bidder_name: 'Jo', email: 'jo@example.org', revisionId: 'r3-7f2a9c',
    lines: [{ ref: 'P1', price: 100, excluded: false, note: '' }, { ref: 'P2', price: 999, excluded: true, note: 'No' }, { ref: 'F1', price: 25 }],
    exclusions: ['Does not include moving furniture'],
  });
  assert.equal(json.status, 200);
  assert.match(json.text, /\$125\.00/);
});

test('a stale or missing revisionId is rejected politely and nothing is stored', async () => {
  const link = await makeLink('bid', scopePayload);
  const token = tokenOf(link.url);
  const base = { bidder_name: 'Pat', email: 'pat@example.org', price_0: '500' };
  const stale = await request(app).post(`/b/${token}`).type('form').send({ ...base, revisionId: 'r2-000000' });
  assert.equal(stale.status, 409);
  assert.match(stale.text, /This scope was updated\. Please refresh\./);
  const missing = await request(app).post(`/b/${token}`).type('form').send(base);
  assert.equal(missing.status, 409);
  const api = await request(app).get(`/api/links/${link.id}`).set(KEY).set('X-Link-Secret', link.secret);
  assert.equal(api.body.responses.length, 0);
});
