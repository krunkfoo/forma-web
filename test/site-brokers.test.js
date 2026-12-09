// The MakeTurn brokers page (public/brokers.html): copy, real images, shared shell, signup form.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/brokers.html'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'public/maketurn/_shell.html'), 'utf8');

test('uses the shared header and footer exactly, and the MakeTurn stylesheet', () => {
  const [header, footer] = shell.split(/(?<=<\/header>\n)/);
  assert.ok(html.includes(header.trim()));
  assert.ok(html.includes(footer.trim()));
  assert.match(html, /href="\/maketurn\/site\.css"/);
  assert.doesNotMatch(html, /noindex|From the makers of MakeTurn/);
});

test('hero and sections carry the agreed copy', () => {
  assert.match(html, /<h1>Market a property\.<\/h1>/);
  assert.match(html, /One walk gives you a floor plan with sizes and a brochure\./);
  assert.match(html, /About this property/);
  for (const field of ['Year built', 'Units', 'Property type']) assert.ok(html.includes(field), field);
  assert.match(html, /county source/);
  assert.match(html, /where the county publishes it/);
  assert.doesNotMatch(html, /parcel|zoning|appraisal.grade|ANSI|listing photos/i);
  assert.match(html, /Say how you want it, and it's rebuilt\./);
  for (const s of ['How it works', 'Residential and commercial', 'Measurements are locked', 'Edit on the phone or at your desk', 'Two-page lease flyer, hide the price', 'iPhone 12 Pro or newer Pro']) assert.ok(html.includes(s), s);
  assert.match(html, /<figcaption[^>]*>Preview<\/figcaption>/);
});

test('brochure images exist and are under 150KB', () => {
  const srcs = [...html.matchAll(/src="(\/maketurn\/img\/brokers\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(srcs.length, 5);
  for (const s of srcs) assert.ok(fs.statSync(path.join(root, 'public', s)).size < 150 * 1024, s);
  assert.ok(fs.existsSync(path.join(root, 'public/brokers/demo.gif')));
});

test('broker calls to action open the broker early access form', () => {
  assert.ok((html.match(/href="\/pilot\.html\?source=brokers"[^>]*>Get early access<\/a>/g) || []).length >= 2);
  assert.match(html, /href="\/accuracy">How accurate is it\?<\/a>/);
});
