const SHOP_MCP = 'https://shop.app/mcp';
const SEARCH_TTL = 15 * 60 * 1000;
const DIMENSION_TTL = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10 * 1000;
const MAX_CACHE = 100;

function cleanUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.toString();
  } catch { return null; }
}

function productJsonUrl(value) {
  const clean = cleanUrl(value);
  if (!clean) return null;
  const url = new URL(clean);
  if (!/^\/products\/[^/]+\/?$/.test(url.pathname)) return null;
  url.pathname = url.pathname.replace(/\/$/, '') + '.json';
  url.search = '';
  return url.toString();
}

function parseSse(body) {
  if (body.trimStart().startsWith('{')) return JSON.parse(body);
  const events = body.split(/\r?\n\r?\n/);
  for (const event of events) {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (data && data !== '[DONE]') {
      const parsed = JSON.parse(data);
      if (parsed.result || parsed.error) return parsed;
    }
  }
  throw new Error('Shop MCP returned no result');
}

function normalize(product) {
  const url = cleanUrl(product?.url);
  const price = Number(product?.price?.amount);
  if (!url || !product?.id || !product?.title || !Number.isFinite(price)) return null;
  const image = product.images?.[0];
  const original = Number(product.originalPrice?.amount);
  const rating = Number(product.reviewAnalytics?.rating ?? product.reviewAnalytics?.averageRating);
  return {
    source: 'shop', id: String(product.id), title: product.title, url, price,
    ...(Number.isFinite(original) && product.originalPrice ? { originalPrice: original } : {}),
    currency: product.price.currencyCode,
    image: image ? { url: image.url, alt: image.altText || '', w: image.width, h: image.height } : null,
    shopName: product.shop?.name || '',
    ...(Number.isFinite(rating) && rating >= 0 && rating <= 5 && product.reviewAnalytics ? { rating } : {}),
  };
}

const rounded = (number, unit) => Math.round((unit === 'cm' ? number / 2.54 : number) * 100) / 100;
const result = (w, d, h, confidence) => {
  if (![w, d, h].every((n) => Number.isFinite(n) && n > 0 && n < 1000)) return null;
  return { width: w, depth: d, height: h, source: 'product page', confidence };
};

function parseDimensions(value) {
  const text = String(value || '').replace(/<[^>]*>/g, ' ').replace(/&quot;|&#34;/gi, '"').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ');
  const number = '(\\d+(?:\\.\\d+)?)';
  const unit = '(cm|in(?:ches)?\\.?|["″])?';
  const labeled = new RegExp(`${number}\\s*${unit}\\s*W(?:idth)?\\s*[x×,;]\\s*${number}\\s*${unit}\\s*D(?:epth)?\\s*[x×,;]\\s*${number}\\s*${unit}\\s*H(?:eight)?`, 'i');
  const match = text.match(labeled);
  if (match) {
    const shared = [match[2], match[4], match[6]].find((x) => x && /cm/i.test(x)) ? 'cm' : 'in';
    return result(rounded(+match[1], match[2] || shared), rounded(+match[3], match[4] || shared), rounded(+match[5], match[6] || shared), 'high');
  }
  const label = (name) => text.match(new RegExp(`\\b${name}\\s*[:=]\\s*${number}\\s*${unit}`, 'i'));
  const width = label('Width'), depth = label('Depth'), height = label('Height');
  if (width && depth && height) {
    const shared = [width[2], depth[2], height[2]].find((x) => x && /cm/i.test(x)) ? 'cm' : 'in';
    return result(rounded(+width[1], width[2] || shared), rounded(+depth[1], depth[2] || shared), rounded(+height[1], height[2] || shared), 'high');
  }
  const triple = text.match(new RegExp(`\\bDimensions?\\s*[:=]\\s*${number}\\s*[x×]\\s*${number}\\s*[x×]\\s*${number}\\s*(cm|in(?:ches)?\\.?)?`, 'i'));
  return triple ? result(rounded(+triple[1], triple[4] || 'in'), rounded(+triple[2], triple[4] || 'in'), rounded(+triple[3], triple[4] || 'in'), 'low') : null;
}

function createShopCatalog({ fetchImpl = (...args) => fetch(...args), now = () => Date.now(), logger = console } = {}) {
  const searches = new Map();
  const sizes = new Map();
  let nextId = 1;
  const cached = (cache, key) => {
    const entry = cache.get(key);
    if (entry && entry.expires > now()) return entry.value;
    cache.delete(key);
    return undefined;
  };
  const save = (cache, key, value, ttl) => {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, { value, expires: now() + ttl });
  };
  const timedRead = async (url, options = {}, format = 'text') => {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Catalog request timed out')); }, TIMEOUT_MS);
    });
    const read = (async () => {
      const response = await fetchImpl(url, { ...options, signal: controller.signal });
      if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
      return format === 'json' ? response.json() : response.text();
    })();
    try { return await Promise.race([read, timeout]); }
    finally { clearTimeout(timer); }
  };
  return {
    async search(query) {
      const key = String(query || '').trim().toLowerCase();
      if (!key) return [];
      const hit = cached(searches, key);
      if (hit) return hit;
      try {
        const body = await timedRead(SHOP_MCP, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: 'search', arguments: { query: key } } }),
        });
        const rpc = parseSse(body);
        if (rpc.error) throw new Error(`Shop MCP error: ${rpc.error.message || 'unknown'}`);
        const content = rpc.result?.content?.[1]?.text;
        const shelves = JSON.parse(content)?.shelves;
        if (!Array.isArray(shelves)) throw new Error('Shop MCP missing shelves');
        const products = shelves.flatMap((shelf) => shelf.products || []).map(normalize).filter(Boolean);
        save(searches, key, products, SEARCH_TTL);
        return products;
      } catch (error) {
        logger.error('Shop catalog search failed', error);
        return [];
      }
    },
    async dimensions(product) {
      const url = productJsonUrl(product?.url);
      if (!url) return null;
      const hit = cached(sizes, url);
      if (hit !== undefined) return hit;
      try {
        const data = (await timedRead(url, {}, 'json')).product;
        if (!data) throw new Error('Product JSON missing product');
        const text = [data.body_html, ...(data.variants || []).flatMap((v) => [v.title, v.option1, v.option2, v.option3]),
          ...(Array.isArray(data.tags) ? data.tags : String(data.tags || '').split(','))].filter(Boolean).join(' ');
        const dimensions = parseDimensions(text);
        save(sizes, url, dimensions, DIMENSION_TTL);
        return dimensions;
      } catch (error) {
        logger.error('Shop product dimensions failed', error);
        return null;
      }
    },
  };
}

const catalog = createShopCatalog();
module.exports = { ...catalog, createShopCatalog, parseDimensions };
