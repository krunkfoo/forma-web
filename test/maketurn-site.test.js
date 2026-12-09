// The static MakeTurn site (public/maketurn): the property-managers page and the pilot page, one offer, one call to action, real images. The home page is in site-home.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../public/maketurn');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const text = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&middot;/g, '.').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const LIVE = ['property-managers.html', 'pilot.html'];
const PM = 'property-managers.html';
const main = (html) => html.match(/<main[\s\S]*<\/main>/)[0];
const RETIRED = ['contractors.html', 'sample.html'];

test('hero: headline, subhead, one primary button to the pilot and one text link to the scope', () => {
  const home = read(PM);
  assert.match(home, /<h1>Get work quoted\.<\/h1>/);
  assert.match(home, /Walk the vacant unit\. Email your painter and flooring vendor a measured work list to price\./);
  assert.match(home, /<a class="btn" href="pilot\.html\?source=pm">Get early access<\/a>/);
  assert.match(home, /<a class="text-link" href="#scope">See how the work list works<\/a>/);
  assert.match(home, /id="scope"/);
});

test('on each page every call to action has the same label; property managers go to the pilot page', () => {
  const pages = { [PM]: ['pilot.html?source=pm', 'Get early access'], 'pilot.html': [null, null], 'homeowners.html': ['/pilot.html?source=homeowners', 'Get early access'] };
  for (const [f, [want, wantLabel]] of Object.entries(pages)) {
    const ctas = [...main(read(f)).matchAll(/<a class="btn[^"]*" href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    if (!want) { assert.equal(ctas.length, 0, f); continue; }  // the pilot page's button is the form submit
    assert.ok(ctas.length >= 1, f);
    for (const [, href, label] of ctas) {
      assert.equal(href, want, f);
      assert.equal(label, wantLabel, f);
    }
  }
  assert.ok((main(read(PM)).match(/class="btn[^"]*" href="pilot\.html\?source=pm"/g) || []).length >= 3, 'hero, pilot offer and final call to action');
});

test('the page has the planned sections and no hedging copy', () => {
  const home = read(PM);
  for (const id of ['how', 'scope', 'plan', 'pilot', 'faq']) assert.match(home, new RegExp(`<section[^>]* id="${id}"`), id);
  for (const bit of ['Walk the unit', "Decide (or don't)", 'Email the work list', 'Not sure? Ask for both prices.', 'Touch up', 'Repaint']) assert.ok(home.includes(bit), bit);
  const t = text(home);
  assert.ok((t.match(/\bsample\b/gi) || []).length <= 1, 'only the "See a sample scope" link says sample');
  assert.doesNotMatch(t, /approximate|\babout\b|illustration/i);
  assert.equal((t.match(/iPhone Pro with LiDAR/g) || []).length, 2, 'stated in the pilot offer, repeated once in the FAQ');
});

test('one offer everywhere: one upcoming turn, not three', () => {
  for (const f of LIVE) {
    const t = text(read(f));
    assert.doesNotMatch(t, /three turns|next three|3 turns|next 3/i, f);
  }
  assert.match(text(read(PM)), /One upcoming vacant unit\./);
  assert.match(text(read(PM)), /You use your own contractors\./);
  assert.match(text(read('pilot.html')), /Bring one upcoming vacant unit\./);
  assert.match(read('pilot.html'), /What happens next/);
  assert.equal((read('pilot.html').match(/<li><strong>/g) || []).length, 3);
});

test('footer is one short line with the persona links, Pilot and Sign in; retired pages are not linked', () => {
  for (const f of LIVE) {
    const html = read(f);
    assert.match(html, /<p>MakeTurn is in pilot\. Sizes are measured by phone; contractors confirm on site\.<\/p>/);
    assert.match(html, /<li><a href="\/pilot\.html">Pilot<\/a><\/li>\s*<li><a href="\/app\/signin">Sign in<\/a><\/li>/);
    for (const r of RETIRED) assert.ok(!html.includes(r), `${f} links to ${r}`);
  }
});

test('retired pages are tiny stubs that send people to the home page', () => {
  for (const f of RETIRED) {
    const html = read(f);
    assert.match(html, /http-equiv="refresh" content="0; url=\/"/, f);
    assert.match(html, /<a href="\/">/, f);
    assert.ok(html.length < 600, f);
  }
});

test('every image and file a page points to exists; images are real, small, and have alt text', () => {
  for (const f of LIVE) {
    const html = read(f);
    for (const [, src] of html.matchAll(/(?:src|href)="((?:img\/|[\w-]+\.(?:js|css|svg|png))[^"#]*)"/g)) {
      assert.ok(fs.existsSync(path.join(dir, src)), `${f}: ${src}`);
    }
    for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
      if (/src="\/maketurn\/mark-dark\.svg"/.test(tag)) continue;  // the logo sits beside the word "maketurn"
      assert.match(tag, /alt="[^"]{20,}"/, `alt text: ${tag.slice(0, 60)}`);
      assert.match(tag, /width="\d+" height="\d+"/, tag.slice(0, 60));
      const src = tag.match(/src="([^"]+)"/)[1];
      assert.match(src, /\.webp$/);
      assert.ok(fs.statSync(path.join(dir, src)).size < 250 * 1024, `${src} is under 250 KB`);
    }
    assert.doesNotMatch(html, /grid-bg|damage-sheet|try-colours|decide\.png|forma-loop/, f);
  }
  const imgs = (read(PM).match(/<img\b/g) || []).length;
  assert.ok(imgs >= 5, 'phone screens are all real images');
  assert.doesNotMatch(text(read(PM)), /compare bids|approv/i, 'MakeTurn stops at sending: no bid comparison or approval copy');
});

test('pilot page changes questions for each persona and preserves the POST fields', () => {
  const html = read('pilot.html');
  assert.match(html, /<input type="hidden" name="source" value="pilot" id="source">/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const [search, want, question] of [
    ['', 'pilot', 'When is your next turn?'],
    ['?source=pm', 'pilot', 'When is your next turn?'],
    ['?source=brokers', 'brokers', 'What is your next listing?'],
    ['?source=homeowners', 'homeowners', 'Which room or project are you planning?'],
    ['?source=evil', 'pilot', 'When is your next turn?']
  ]) {
    const fields = Object.fromEntries(['source', 'pilot-title', 'pilot-lede', 'project-label', 'pilot-note'].map(id => [id, { value: 'pilot', textContent: id === 'project-label' ? 'When is your next turn?' : '' }]));
    const spans = Array.from({ length: 3 }, () => ({ textContent: '' }));
    const headings = Array.from({ length: 3 }, () => ({ textContent: '' }));
    new Function('location', 'URLSearchParams', 'document', script)({ search }, URLSearchParams, {
      getElementById: id => fields[id], querySelectorAll: selector => selector.endsWith('strong') ? headings : spans
    });
    assert.equal(fields.source.value, want, search);
    assert.equal(fields['project-label'].textContent, question, search);
    if (want !== 'pilot') {
      assert.ok(spans.every(span => span.textContent), search);
      assert.doesNotMatch(headings.map(heading => heading.textContent).join(' '), /contractor|turn/i);
    }
  }
});

test('pilot form asks only for email, name and the next turn, and posts with source=pilot', () => {
  const form = read('pilot.html').match(/<form[\s\S]*?<\/form>/)[0];
  assert.match(form, /action="\/pilot" method="post"/);
  assert.match(form, /<input type="hidden" name="source" value="pilot" id="source">/);
  const names = [...form.matchAll(/<(?:input|select)[^>]*name="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['email', 'name', 'next_turn_date', 'source', 'website'].sort());
  assert.match(form, /We'll email you to plan your first turn\./);
});

test('privacy, support and terms pages are public and linked in every live footer', () => {
  const priv = read('privacy.html');
  assert.doesNotMatch(priv, /DRAFT|Draft, not yet approved|class="confirm"|privacy contact address to be added|noindex/);
  for (const bit of ['Effective December 2026', 'hello@maketurn.ai', 'Apple speech recognition', 'compass heading', 'Anthropic', 'Claude', 'under 13', 'Changes']) assert.match(priv, new RegExp(bit, 'i'), bit);
  for (const f of ['index.html', 'property-managers.html', 'homeowners.html', 'pilot.html', 'privacy.html', 'support.html', 'terms.html', '_shell.html']) {
    const html = read(f);
    for (const path of ['/accuracy', '/privacy', '/support', '/terms']) assert.match(html, new RegExp(`href="${path}"`), `${f}: ${path}`);
  }
  for (const bit of ['Render', 'Postgres', 'United States', 'Resend', 'do not sell', 'older bid links', 'consent', 'delet', 'do not request owner names', 'limited period set by our hosting provider', 'Google Maps', 'USGS', 'USDA', 'San Francisco', 'Sonoma', 'when team sharing is available', 'do not share data across teams']) assert.match(priv, new RegExp(bit, 'i'), bit);
  assert.doesNotMatch(priv, /approval|5 December/i);
});

test('copy uses no dashes as punctuation', () => {
  for (const f of LIVE) assert.doesNotMatch(text(read(f)), / [—–-] |[—–]/, f);
});

test('text and button colours are at least WCAG AA', () => {
  const css = read('site.css').split('/* Shared MakeTurn blue tokens')[0];
  const vars = Object.fromEntries([...css.matchAll(/--(\w+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [fg, bg] of [['ink', 'bg'], ['muted', 'bg'], ['green', 'bg'], ['muted', '#FFFFFF'], ['#FFFFFF', 'green'], ['ink', 'lime'], ['lime', 'green']]) {
    const a = vars[fg] || fg, b = vars[bg] || bg;
    assert.ok(ratio(a, b) >= 4.5, `${fg} on ${bg}: ${ratio(a, b).toFixed(2)}`);
  }
  assert.match(css, /:focus-visible/);
  assert.match(css, /max-width: 860px/);
});
