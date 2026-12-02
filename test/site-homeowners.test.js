// The MakeTurn homeowners page: headline, one call to action, real images under 150KB, FAQ.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../public/maketurn');
const html = fs.readFileSync(path.join(dir, 'homeowners.html'), 'utf8');

test('hero headline and subhead', () => {
  assert.match(html, /<h1>See your room redone\. Then get it quoted\.<\/h1>/);
  assert.match(html, /Scan a room or your yard with an iPhone Pro\. Try colours, floors and furniture on your own space, then send real measurements to a painter, flooring installer or gardener\./);
});

test('every call to action reads "Get the MakeTurn app" and goes to the pilot with the homeowners source', () => {
  const ctas = [...html.matchAll(/<a class="btn[^"]*" href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].filter((m) => !/sm/.test(m[0]));
  assert.ok(ctas.length >= 2);
  for (const [, href, label] of ctas) {
    assert.equal(href, '/pilot.html?source=homeowners');
    assert.equal(label, 'Get the MakeTurn app');
  }
  assert.match(html, /Free while in testing\. We'll send you the TestFlight link\./);
});

test('has the planned sections and FAQ', () => {
  for (const h of ['Inside', 'Outside', 'How quotes work']) assert.ok(html.includes(`>${h}</p>`), h);
  for (const q of ['Which phone do I need?', 'Is it free?', 'Who sees my photos?']) assert.ok(html.includes(q), q);
  assert.ok(html.includes('Photos stay on your phone until you choose to share them.'));
});

test('images exist, are WebP under 150KB, and have alt text', () => {
  const imgs = [...html.matchAll(/<img src="(img\/homeowners\/[^"]+)"[^>]*alt="([^"]+)"/g)];
  assert.ok(imgs.length >= 6);
  for (const [, src] of imgs) {
    const f = path.join(dir, src);
    assert.ok(src.endsWith('.webp'), src);
    assert.ok(fs.statSync(f).size < 150 * 1024, src);
  }
  assert.equal([...html.matchAll(/<img /g)].length - imgs.length, 1, 'only the brand mark lacks the homeowners path');
});

test('uses site.css and has a mobile viewport', () => {
  assert.match(html, /<link rel="stylesheet" href="site\.css">/);
  assert.match(html, /name="viewport"/);
});
