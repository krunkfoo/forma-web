// The MakeTurn homeowners page: headline, one call to action, real images under 150KB, FAQ.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../public/maketurn');
const html = fs.readFileSync(path.join(dir, 'homeowners.html'), 'utf8');

test('hero headline and subhead', () => {
  assert.match(html, /<h1>Improve a space\.<\/h1>/);
  assert.match(html, /See paint, floors and furniture that fit your room\. Redesign with real furniture from IKEA, Article and Shopify stores, with list prices and links\. Then get it priced by your own contractor\./);
  assert.doesNotMatch(html, /colour(?!s\.webp)|labou?r|compare prices/i);
});

test('every call to action reads "Get early access" and goes to the pilot with the homeowners source', () => {
  const ctas = [...html.matchAll(/<a class="btn[^"]*" href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].filter((m) => !/sm/.test(m[0]));
  assert.ok(ctas.length >= 2);
  for (const [, href, label] of ctas) {
    assert.equal(href, '/pilot.html?source=homeowners');
    assert.equal(label, 'Get early access');
  }
  assert.match(html, /Free while in testing\. We'll send you the TestFlight link\./);
});

test('has the planned sections and FAQ', () => {
  for (const h of ['Inside', 'Outside', 'How quotes work']) assert.ok(html.includes(`>${h}</p>`), h);
  for (const q of ['Which phone do I need?', 'Is it free?', 'Who sees my photos?']) assert.ok(html.includes(q), q);
  assert.ok(html.includes('Photos stay on your phone until you choose to share them.'));
});

test('property managers page leads with its job name and makes no speed or bid claims', () => {
  const pm = fs.readFileSync(path.join(dir, 'property-managers.html'), 'utf8');
  assert.match(pm, /<h1>Get work quoted\.<\/h1>/);
  assert.match(pm, /Email your painter and flooring vendor a measured work list to price\. You also get a floor plan and a history for every unit\./);
  assert.doesNotMatch(pm, /same day|same-day|no site visit|faster|minutes|\bbids?\b/i);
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
