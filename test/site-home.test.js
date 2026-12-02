// The MakeTurn home page (public/maketurn/index.html), the shared header/footer, and the site routes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

process.env.JWT_SECRET = 'x'.repeat(40);
const app = require('../server');

const dir = path.join(__dirname, '../public/maketurn');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const shell = read('_shell.html');
const home = read('index.html');

test('home: headline, subhead, hero phones and one button to the persona cards', () => {
  assert.match(home, /<h1>Scan any space\. Get it quoted, planned and shown\.<\/h1>/);
  assert.match(home, /Walk a room or a yard with an iPhone Pro\. Then choose what to make: quotes, a redesign, a floor plan or a brochure\./);
  assert.match(home, /<a class="btn" href="#who">Get started<\/a>/);
  for (const f of ['img/home-landing.webp', 'img/home-hub.webp']) {
    assert.match(home, new RegExp(`src="${f}" width="600" height="1304" alt="[^"]{20,}"`));
    assert.ok(fs.statSync(path.join(dir, f)).size < 150 * 1024, `${f} is under 150 KB`);
  }
});

test('home: who it is for, five outputs, three steps, three questions', () => {
  assert.match(home, /<section id="who"/);
  for (const href of ['/property-managers', '/brokers', '/homeowners']) assert.match(home, new RegExp(`<a class="card" href="${href}"`), href);
  for (const bit of ['Turn units faster. One scope, comparable bids, owner sign-off.', 'Walk it once. Hand over a measured floor plan and a brochure.', 'See your room redone, then get it quoted.']) assert.ok(home.includes(bit), bit);
  for (const bit of ['Paint quote', 'Flooring quote', 'Redesign', 'Floor plan', 'Brochure', 'Yard plan']) assert.ok(home.includes(`<h3>${bit}</h3>`), bit);
  for (const bit of ['Scan', 'Choose what to make', 'Share or send']) assert.ok(home.includes(`<h3>${bit}</h3>`), bit);
  assert.equal((home.match(/<details>/g) || []).length, 3);
  for (const bit of ['iPhone 12 Pro or newer Pro, or an iPad Pro', 'Editing works on the web', 'Photos stay on your phone until you choose to share them', 'No. They get a link.']) assert.ok(home.includes(bit), bit);
});

test('the shared header and footer in _shell.html are the ones on every page, with no comments', () => {
  assert.doesNotMatch(shell, /<!--/);
  const i = shell.indexOf('<footer');
  const head = shell.slice(0, i).trim(), foot = shell.slice(i).trim();
  for (const f of ['index.html', 'property-managers.html', 'pilot.html']) {
    const html = read(f);
    assert.ok(html.includes(head), `${f} header`);
    assert.ok(html.includes(foot), `${f} footer`);
  }
  for (const href of ['/property-managers', '/brokers', '/homeowners', '/app/signin', '/#who']) assert.ok(head.includes(`href="${href}"`), href);
  assert.match(head, /<details class="menu">/);
});

test('mobile: nav collapses into the menu and nothing overflows sideways', () => {
  const css = read('site.css');
  assert.match(css, /@media \(max-width: 860px\)[\s\S]*\.nav \{ display: none; \}[\s\S]*\.menu \{ display: block; \}/);
  assert.match(css, /\.menu \{ display: none;/);
  assert.match(css, /img \{ display: block; max-width: 100%/);
  assert.match(read('index.html'), /<meta name="viewport" content="width=device-width, initial-scale=1">/);
});

test('home copy uses no dashes as punctuation', () => {
  assert.doesNotMatch(text(home), / [—–-] |[—–]/);
});

test('maketurn.ai serves the home and persona pages; retired pages still 301 to /', async () => {
  const get = (p) => request(app).get(p).set('Host', 'maketurn.ai');
  assert.match((await get('/')).text, /Scan any space/);
  const pm = await get('/property-managers');
  assert.equal(pm.status, 200);
  assert.match(pm.text, /One walkthrough\. One scope\. Bids you can compare\./);
  assert.equal((await get('/property-managers.html')).status, 200);
  assert.equal((await get('/pilot.html')).status, 200);
  for (const p of ['/contractors', '/contractors.html', '/sample', '/sample.html']) {
    const r = await get(p);
    assert.equal(r.status, 301, p);
    assert.equal(r.headers.location, '/', p);
  }
});
