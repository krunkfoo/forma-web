// The film-led MakeTurn homepage, its local assets and live routes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

process.env.JWT_SECRET = 'x'.repeat(40);
const app = require('../server');
const dir = path.join(__dirname, '../public/maketurn');
const home = () => fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

test('home: approved headline, sections, persona routes and app fallback', () => {
  const html = home();
  for (const bit of ['Walk it once.', 'Finish on your <span class="roller"', 'phone.', 'No tape measure. No laptop.', 'Walk. It measures.', 'The plan is drawn for you', 'Bids side by side', 'Pick what to make', 'Pick the job you have today.', 'Walk, tap, send.', 'You scan on the phone. Everyone else gets a link.']) assert.ok(html.includes(bit), bit);
  for (const href of ['/property-managers', '/brokers', '/homeowners', '/pilot.html', '/app/signin']) assert.ok(html.includes(`href="${href}"`), href);
  assert.equal((html.match(/<details><summary>/g) || []).length, 4);
  assert.match(html, /TODO: App Store URL from Raj/);
  assert.ok((html.match(/href="\/pilot\.html\?source=homeowners"/g) || []).length >= 4);
  assert.doesNotMatch(html, /Headline options for review|class="review"|privacy\.html|Scan any space\. Get it quoted/);
});

test('home: film hero, reduced motion, chapter cuts and deferred sound', () => {
  const html = home();
  const css = fs.readFileSync(path.join(dir, 'home.css'), 'utf8');
  assert.match(html, /<video class="bg"[^>]+muted autoplay loop playsinline[^>]+aria-hidden="true"/);
  assert.match(html, /\[0, 3\.74, 7\.18, 10\.62, 14\.375\]/);
  assert.match(html, /id="pauseBtn"[^>]+aria-label="Pause background video"/);
  assert.match(html, /id="filmFull" controls playsinline preload="none"/);
  assert.match(html, /document\.getElementById\('watch'\)\.addEventListener\('click'/);
  assert.match(html, /if \(!reduce\) \{\s*bg\.src/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /header\.solid/);
  assert.match(css, /:focus-visible/);
  for (const file of ['bg-16x9.mp4', 'bg-9x16.mp4', 'bg-poster-16x9.jpg', 'bg-poster-9x16.jpg', 'film-16x9-sound.mp4', 'film-9x16-sound.mp4', 'scr-3d.jpg', 'scr-2d.jpg', 'scr-bids.jpg', 'scr-make.jpg', 'person-quote.jpg', 'person-brochure.jpg', 'person-scan.jpg', 'person-plan.jpg']) {
    assert.ok(fs.statSync(path.join(dir, 'media', file)).size > 0, file);
    assert.ok(html.includes(`media/${file}`), file);
  }
  assert.ok(fs.existsSync(path.join(dir, 'logo', 'maketurn-icon-blue.svg')));
  assert.equal(fs.existsSync(path.join(dir, 'media', 'hero-16x9.mp4')), false);
  assert.equal(fs.existsSync(path.join(__dirname, '../design-inbox')), false);
});

test('maketurn.ai serves home, personas and immutable local media', async () => {
  const get = (p) => request(app).get(p).set('Host', 'maketurn.ai');
  assert.match((await get('/')).text, /Finish on your <span class="roller" aria-live="off"><span id="roll">phone\.<\/span>/);
  for (const p of ['/property-managers', '/brokers', '/homeowners', '/pilot.html', '/app/signin']) assert.equal((await get(p)).status, 200, p);
  for (const p of ['/media/bg-16x9.mp4', '/maketurn/media/bg-16x9.mp4']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable', p);
  }
  for (const p of ['/contractors', '/contractors.html', '/sample', '/sample.html']) {
    const r = await get(p);
    assert.equal(r.status, 301, p);
    assert.equal(r.headers.location, '/', p);
  }
});
