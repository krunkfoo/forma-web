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
  for (const bit of ['MakeTurn measures a property', 'and plans the work on it.', 'No tape measure. No laptop.', 'Walk. It measures.', 'The plan is drawn for you', 'Pick what to make', 'Pick the job you have today.', 'Walk, tap, send.', 'You scan on the phone. Everyone else gets a link.']) assert.ok(html.includes(bit), bit);
  for (const href of ['/property-managers', '/brokers', '/homeowners', '/pilot.html', '/app/signin']) assert.ok(html.includes(`href="${href}"`), href);
  assert.equal((html.match(/<details><summary>/g) || []).length, 4);
  assert.doesNotMatch(html, /TODO: App Store URL from Raj|Free on the App Store/);
  assert.ok(html.includes("Free while in early access. Needs an iPhone Pro or iPad Pro."));
  assert.ok(html.includes("<h2>Made with MakeTurn</h2>"));
  assert.ok(html.includes('href="/homes/sample"'));
  assert.ok(html.includes('3 bed, 2 bath on Alder Street'));
  assert.ok((html.match(/href="\/pilot\.html\?source=homeowners"/g) || []).length >= 4);
  assert.doesNotMatch(html, /Headline options for review|class="review"|privacy\.html|Scan any space\. Get it quoted/);
});

test('home: three doors sit right under the hero with the job names and persona links', () => {
  const html = home();
  const doors = html.slice(html.indexOf('</dialog>'), html.indexOf('id="how"'));
  const cards = [
    ['/property-managers', 'Get work quoted', 'Walk the vacant unit. Send your painter and flooring vendor a measured work list to price.'],
    ['/brokers', 'Market a property', 'One walk gives you a floor plan with sizes and a brochure.'],
    ['/homeowners', 'Improve a space', 'See paint, floors and furniture that fit your room, with prices.'],
  ];
  for (const [href, name, line] of cards) {
    assert.ok(doors.includes(`<a class="card" href="${href}"><h3>${name}</h3><p>${line}</p>`), name);
  }
  assert.ok(html.includes('MakeTurn measures a property<br>and plans the work on it.'));
});

test('home: property managers card lists the true items', () => {
  const html = home();
  for (const item of ['Paint, flooring and repairs with measured quantities', 'Email the work list to your own vendors', "Every unit's history in one place"]) assert.ok(html.includes(`<li>${item}</li>`), item);
});

test('public pages promise no bid comparison, owner approval or contractor bid links', () => {
  const pages = ['index', 'property-managers', 'homeowners', 'accuracy', 'pilot', 'support', 'terms'].map((n) => fs.readFileSync(path.join(dir, `${n}.html`), 'utf8'));
  pages.push(fs.readFileSync(path.join(dir, '../brokers.html'), 'utf8'));
  for (const html of pages) {
    const text = html.replace(/<[^>]*>/g, ' ');
    assert.doesNotMatch(text, /compare bids|bids you can compare|bid link|approval|approves|approve\b|bid sheet|compare line by line/i);
  }
});

test('accuracy page: plain limits, no numbers, linked from the footer', () => {
  const html = fs.readFileSync(path.join(dir, 'accuracy.html'), 'utf8');
  assert.match(html, /<h1>How accurate is it\?<\/h1>/);
  assert.match(html, /LiDAR measurements can be off by a few inches/);
  assert.match(html, /closes it automatically and marks it on the plan/);
  assert.ok(html.includes("We're running a tape-measure check on real units and will publish the results here."));
  const body = html.slice(html.indexOf('<main'), html.indexOf('</main>')).replace(/<[^>]*>/g, ' ');
  assert.doesNotMatch(body, /\d/);
  assert.ok(home().includes('<a href="/accuracy">How accurate is it?</a>'));
  for (const n of ['property-managers', 'homeowners']) assert.ok(fs.readFileSync(path.join(dir, `${n}.html`), 'utf8').includes('href="/accuracy"'), n);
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
  for (const file of ['bg-16x9.mp4', 'bg-9x16.mp4', 'bg-poster-16x9.jpg', 'bg-poster-9x16.jpg', 'film-16x9-sound.mp4', 'film-9x16-sound.mp4', 'scr-3d.jpg', 'scr-2d.jpg', 'scr-make.jpg', 'person-quote.jpg', 'person-brochure.jpg', 'person-scan.jpg', 'person-plan.jpg']) {
    assert.ok(fs.statSync(path.join(dir, 'media', file)).size > 0, file);
    assert.ok(html.includes(`media/${file}`), file);
  }
  assert.ok(fs.existsSync(path.join(dir, 'logo', 'maketurn-icon-blue.svg')));
  assert.equal(fs.existsSync(path.join(dir, 'media', 'hero-16x9.mp4')), false);
  assert.equal(fs.existsSync(path.join(__dirname, '../design-inbox')), false);
});

test('maketurn.ai serves home, personas and immutable local media', async () => {
  const get = (p) => request(app).get(p).set('Host', 'maketurn.ai');
  assert.match((await get('/')).text, /MakeTurn measures a property<br>and plans the work on it\./);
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
