// The static MakeTurn site (public/maketurn): one set of sample numbers everywhere, hero copy, the draft privacy page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../public/maketurn');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
const text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&middot;/g, '.').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const ctx = { window: {} };
vm.runInNewContext(read('sample-data.js'), ctx);
const SAMPLE = ctx.window.SAMPLE;
const DEFAULTS = ['repaint', 'touchup', 'repaint'];  // what the homepage shows selected

test('hero copy, calls to action and the replaced contractor line', () => {
  const home = read('index.html');
  assert.match(home, /<h1>Walk the unit\. Define the work\. Get comparable quotes\.<\/h1>/);
  assert.match(home, /Turn a walkthrough into a room-by-room paint and flooring scope\. Share it with your existing contractors, then prepare one clear packet for the owner\./);
  assert.match(home, />Plan my first turn<\/a>\s*<p class="small">No compatible iPhone\? We can help during the pilot\.<\/p>/);
  assert.match(home, /href="sample\.html">Explore a sample turn<\/a>/);
  for (const f of pages) assert.doesNotMatch(read(f), /Quote from the scope|Visit only to confirm/, f);
  assert.match(home, /Give contractors the details before they visit\./);
  assert.match(read('contractors.html'), /<h1>Give contractors the details before they visit\.<\/h1>/);
});

test('every sample line on the homepage matches the sample data, with its own inclusions and exclusions', () => {
  const home = text(read('index.html'));
  const lower = home.toLowerCase();
  SAMPLE.pins.forEach((p, i) => {
    const o = p[DEFAULTS[i]];
    for (const bit of [`${p.id} . ${p.room}`, o.qty, o.action, `Prep: ${o.prep}. Coats: ${o.coats}. ${o.finish}.`, ...o.included, ...o.excluded]) {
      assert.ok(lower.includes(bit.toLowerCase()), `${p.id}: "${bit}" is missing from the homepage`);
    }
  });
  const total = DEFAULTS.reduce((n, c, i) => n + SAMPLE.pins[i][c].price, 0);
  assert.equal(total, 2100);
  assert.ok(home.includes('$2,100'));
});

test('the bedroom line says one coat everywhere and no general inclusions list is left', () => {
  const index = read('index.html');
  const n = (re) => (index.match(re) || []).length;
  assert.equal(n(/class="incl"/g), n(/<li class="ln">/g), 'every Included and Not included block sits inside its own line');
  const bedroomLines = index.match(/<strong>P2 &middot; Bedroom<\/strong>[\s\S]*?<\/li>\s*(?=<li class="ln">|<\/ol>)/g) || [];
  assert.ok(bedroomLines.length >= 2, 'hero and sample scope both show P2');
  for (const l of bedroomLines) assert.match(l, /Coats: 1\./);
  const contractors = text(read('contractors.html'));
  assert.match(contractors, /Living room Repaint walls about 320 sq ft/);
  assert.match(contractors, /Bedroom Touch up walls about 40 sq ft/);
  assert.match(contractors, /Hallway Repaint ceiling Measure on site/);
});

test('sample data stays labelled Sample', () => {
  const home = read('index.html');
  assert.ok((home.match(/<span class="tag">Sample<\/span>/g) || []).length >= 3);
  assert.match(read('contractors.html'), /<span class="tag">Sample<\/span>/);
  const demo = read('sample.html');
  assert.match(demo, /Demo with sample data/);
  assert.match(demo, /<span class="tag">Sample<\/span>/);
  assert.match(read('sample.js'), /Sample photo/);
  assert.match(read('sample.js'), /Sample preview/);
});

test('every image and script a page points to exists', () => {
  for (const f of ['index.html', 'sample.html', 'privacy.html', 'pilot.html']) {
    for (const [, src] of read(f).matchAll(/(?:src|href)="((?:img\/|[\w-]+\.(?:js|css|svg|png))[^"#]*)"/g)) {
      assert.ok(fs.existsSync(path.join(dir, src)), `${f}: ${src}`);
    }
  }
  for (const p of SAMPLE.pins) for (const st of ['before', 'touchup', 'repaint']) assert.ok(fs.existsSync(path.join(dir, `img/sample-${p.img}-${st}.svg`)));
});

test('pilot form asks only for email, name and the next turn', () => {
  const form = read('pilot.html').match(/<form[\s\S]*?<\/form>/)[0];
  const names = [...form.matchAll(/<(?:input|select)[^>]*name="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['email', 'name', 'next_turn_date', 'source', 'website'].sort());
  assert.match(form, /We'll email you to plan your first turn\./);
});

test('privacy page is a draft and is not linked from anywhere yet; the FAQ answer is unchanged', () => {
  const priv = read('privacy.html');
  assert.match(priv, /<body>\s*<p class="draft-bar">DRAFT — pending review<\/p>/);
  assert.match(priv, /name="robots" content="noindex"/);
  for (const f of pages.filter((p) => p !== 'privacy.html')) assert.doesNotMatch(read(f), /privacy\.html/, f);
  assert.match(read('index.html'), /Full privacy details aren't published yet\. Every pilot manager gets them before their first scan\./);
  for (const bit of ['Render', 'Postgres', 'United States', 'Resend', 'do not sell', 'bid', 'approval', 'consent', 'delet']) assert.match(priv, new RegExp(bit, 'i'), bit);
});

test('new copy uses no dashes as punctuation', () => {
  for (const f of ['index.html', 'sample.html', 'pilot.html', 'privacy.html']) {
    const t = text(read(f).replace('DRAFT — pending review', 'DRAFT'));
    assert.doesNotMatch(t, / [—–-] |[—–]/, f);
  }
  assert.doesNotMatch(read('sample.js') + read('sample-data.js'), /[—–]/);
});

test('the Unit 04 Rev 1 label on the dark band is at least WCAG AA', () => {
  const css = read('styles.css');
  const vars = Object.fromEntries([...css.matchAll(/--(\w+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));
  const rule = css.match(/\.dark \.scope \.eyebrow \{ color: var\(--(\w+)\); \}/);
  assert.ok(rule, 'rule for the label is missing');
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [a, b] = [lum(vars[rule[1]]), lum('#FFFFFF')].sort((x, y) => y - x);
  assert.ok((a + 0.05) / (b + 0.05) >= 4.5);
});
