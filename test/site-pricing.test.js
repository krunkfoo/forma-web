// The MakeTurn pricing page draft (public/maketurn/pricing.html): two columns, placeholders, shared shell, plain copy.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../public/maketurn');
const file = path.join(dir, 'pricing.html');
const shell = fs.readFileSync(path.join(dir, '_shell.html'), 'utf8');

test('pricing page exists and uses the shared header, footer and stylesheet', () => {
  assert.ok(fs.existsSync(file));
  const html = fs.readFileSync(file, 'utf8');
  const [header, footer] = shell.split(/(?<=<\/header>\n)/);
  assert.ok(html.includes(header.trim()));
  assert.ok(html.includes(footer.trim()));
  assert.match(html, /href="site\.css"/);
});

test('pricing page has the two columns, the placeholders and the plain promise', () => {
  const html = fs.readFileSync(file, 'utf8');
  for (const s of ['Free for your home', 'MakeTurn for business', 'Cancel anytime', 'Monthly. Cancel anytime. Your data stays yours.']) assert.ok(html.includes(s), s);
  assert.ok(html.includes('[price] / month'));
  assert.ok(html.includes('[N]'));
  for (const q of ['Why is it free for homeowners?', 'What counts as business use?', 'Can I cancel?', 'What happens to my scans if I cancel?', 'Do you sell my data or show ads?']) assert.ok(html.includes(q), q);
});

test('pricing page has no em dashes and is not linked from the nav yet', () => {
  const html = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(html, /—|&mdash;|&#8212;/);
  for (const page of fs.readdirSync(dir).filter((f) => f.endsWith('.html') && f !== 'pricing.html')) {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, page), 'utf8'), /href="\/(maketurn\/)?pricing/, page);
  }
});
