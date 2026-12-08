const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createShopCatalog, parseDimensions } = require('../lib/shopCatalog');
const { createRouter } = require('../routes/mtProducts');

const sse = fs.readFileSync(path.join(__dirname, 'fixtures/shop-search.sse'), 'utf8');
const response = (body, ok = true) => ({ ok, text: async () => body, json: async () => JSON.parse(body) });
function callRoute(router, query = {}, key) {
  const handlers = router.stack.find((layer) => layer.route?.path === '/products').route.stack;
  const req = { query, get: (name) => name === 'X-App-Key' ? key : undefined };
  const res = { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; } };
  return new Promise((resolve, reject) => {
    res.json = (body) => resolve({ status: res.statusCode, body, headers: res.headers });
    let index = 0;
    const next = (error) => {
      if (error) return reject(error);
      const layer = handlers[index++];
      if (!layer) return reject(new Error('route did not respond'));
      Promise.resolve(layer.handle(req, res, next)).catch(reject);
    };
    next();
  });
}

test('search sends Shop MCP JSON-RPC, normalizes fixture products, and caches by query', async () => {
  const calls = [];
  const catalog = createShopCatalog({ fetchImpl: async (url, options) => { calls.push({ url, options }); return response(sse); }, logger: { error() {} } });
  const first = await catalog.search('mid century modern 3 seat sofa');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://shop.app/mcp');
  assert.equal(JSON.parse(calls[0].options.body).params.name, 'search');
  assert.equal(calls[0].options.headers.Accept, 'application/json, text/event-stream');
  assert.equal(first.length, 10);
  assert.deepEqual(first[0], {
    source: 'shop', id: '8009857564859', title: 'Jersey White Boucle Sofa',
    url: 'https://midinmod.com/products/jersey-sofa-white-boucle', price: 1629.99,
    originalPrice: 1919.99, currency: 'USD',
    image: { url: 'https://cdn.shopify.com/s/files/1/1010/2666/files/midinmod-jersey-white-boucle-sofa-silo-front.jpg?v=1794221252', alt: 'Jersey Mid-Century Modern Channel Tufted Sofa in White Boucle | MidinMod', w: 1807, h: 1807 },
    shopName: 'MidinMod',
  });
  assert.deepEqual(await catalog.search('mid century modern 3 seat sofa'), first);
  assert.equal(calls.length, 1);
});

test('search returns empty results on transport and malformed SSE failures', async () => {
  const errors = [];
  const bad = createShopCatalog({ fetchImpl: async () => response('event: message\ndata: {bad}'), logger: { error: (...args) => errors.push(args) } });
  assert.deepEqual(await bad.search('sofa'), []);
  const failed = createShopCatalog({ fetchImpl: async () => { throw new Error('offline'); }, logger: { error: (...args) => errors.push(args) } });
  assert.deepEqual(await failed.search('sofa'), []);
  assert.equal(errors.length, 2);
});

test('search cache expires after 15 minutes and dimensions cache after 24 hours', async () => {
  let time = 0;
  let searchCalls = 0;
  let productCalls = 0;
  const catalog = createShopCatalog({ now: () => time, fetchImpl: async (url) => {
    if (url === 'https://shop.app/mcp') { searchCalls++; return response(sse); }
    productCalls++;
    return response(JSON.stringify({ product: { body_html: 'Dimensions: 84 x 36 x 33' } }));
  }, logger: { error() {} } });
  await catalog.search('sofa');
  await catalog.search('sofa');
  assert.equal(searchCalls, 1);
  await catalog.dimensions({ url: 'https://example.com/products/sofa' });
  await catalog.dimensions({ url: 'https://example.com/products/sofa' });
  assert.equal(productCalls, 1);
  time = 15 * 60 * 1000 + 1;
  await catalog.search('sofa');
  assert.equal(searchCalls, 2);
  await catalog.dimensions({ url: 'https://example.com/products/sofa' });
  assert.equal(productCalls, 1);
  time = 24 * 60 * 60 * 1000 + 1;
  await catalog.dimensions({ url: 'https://example.com/products/sofa' });
  assert.equal(productCalls, 2);
});

test('dimensions parse labeled inches, width labels, ordered triples, and centimeters', () => {
  const cases = [
    ['84"W x 36"D x 33"H', 84, 36, 33, 'high'],
    ['84 in. W x 36 in. D x 33 in. H', 84, 36, 33, 'high'],
    ['Width: 84"; Depth: 36"; Height: 33"', 84, 36, 33, 'high'],
    ['Dimensions: 84 x 36 x 33', 84, 36, 33, 'low'],
    ['Dimensions: 213 cm W x 91 cm D x 84 cm H', 83.86, 35.83, 33.07, 'high'],
  ];
  for (const [text, w, d, h, confidence] of cases) {
    const found = parseDimensions(text);
    assert.ok(found, text);
    assert.equal(found.width, w);
    assert.equal(found.depth, d);
    assert.equal(found.height, h);
    assert.equal(found.confidence, confidence);
    assert.equal(found.source, 'product page');
  }
  assert.equal(parseDimensions('Beautiful three seat sofa'), null);
});

test('product dimensions use public product JSON and cache per product', async () => {
  let calls = 0;
  const catalog = createShopCatalog({ fetchImpl: async (url) => {
    calls++;
    assert.equal(url, 'https://example.com/products/sofa.json');
    return response(JSON.stringify({ product: { body_html: '<p>Width: 84"; Depth: 36"; Height: 33"</p>', variants: [], tags: [] } }));
  }, logger: { error() {} } });
  const product = { url: 'https://example.com/products/sofa?utm_source=shop_app' };
  assert.equal((await catalog.dimensions(product)).width, 84);
  assert.equal((await catalog.dimensions(product)).width, 84);
  assert.equal(calls, 1);
});

test('route checks key and flag, filters known oversize products, and marks unknown sizes', async () => {
  const oldKey = process.env.MAKETURN_APP_KEY;
  const oldFlag = process.env.SHOP_CATALOG_ENABLED;
  process.env.MAKETURN_APP_KEY = 'test-app-key';
  process.env.SHOP_CATALOG_ENABLED = '1';
  try {
    let query;
    let active = 0;
    let peak = 0;
    const products = Array.from({ length: 12 }, (_, i) => ({ id: String(i), title: `Sofa ${i}`, price: 100 + i, url: `https://example.com/products/${i}` }));
    const router = createRouter({ search: async (q) => { query = q; return products; }, dimensions: async (p) => {
      active++; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      if (p.id === '0') return { width: 95, depth: 36, height: 30, source: 'product page', confidence: 'high' };
      if (p.id === '1') return null;
      return { width: 80, depth: 36, height: 30, source: 'product page', confidence: 'high' };
    } });
    assert.equal((await callRoute(router)).status, 401);
    const result = await callRoute(router, { category: 'sofa', style: 'scandinavian', maxWidth: '90', maxDepth: '40', budget: '1500' }, 'test-app-key');
    assert.equal(result.status, 200);
    assert.match(query, /scandinavian/i);
    assert.equal(result.body.products.length, 9);
    assert.equal(result.body.products[0].id, '2');
    assert.equal(result.body.products.at(-1).sizeStatus, 'check size');
    assert.equal(result.body.products.at(-1).id, '1');
    assert.ok(peak <= 4);
    assert.match(result.body.note, /^Prices and stock from the store, checked /);
    assert.ok(result.body.fetchedAt);
    process.env.SHOP_CATALOG_ENABLED = '0';
    assert.deepEqual((await callRoute(router, { category: 'sofa' }, 'test-app-key')).body, { error: 'catalog_off' });
  } finally {
    if (oldKey === undefined) delete process.env.MAKETURN_APP_KEY; else process.env.MAKETURN_APP_KEY = oldKey;
    if (oldFlag === undefined) delete process.env.SHOP_CATALOG_ENABLED; else process.env.SHOP_CATALOG_ENABLED = oldFlag;
  }
});
