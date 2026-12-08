const express = require('express');
const queries = require('../data/product-queries.json');
const defaultCatalog = require('../lib/shopCatalog');
const { requireAppKey } = require('./maketurn');

const parseLimit = (value) => {
  if (value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : NaN;
};

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      results[current] = await fn(items[current]);
    }
  }));
  return results;
}

function createRouter(catalog = defaultCatalog) {
  const router = express.Router();
  router.get('/products', requireAppKey, async (req, res, next) => {
    if (process.env.SHOP_CATALOG_ENABLED !== '1') return res.status(503).json({ error: 'catalog_off' });
    const { category, style } = req.query;
    const maxWidth = parseLimit(req.query.maxWidth);
    const maxDepth = parseLimit(req.query.maxDepth);
    const budget = parseLimit(req.query.budget);
    if (typeof category !== 'string' || !Object.hasOwn(queries.categories, category)
        || (style !== undefined && (typeof style !== 'string' || !Object.hasOwn(queries.styles, style)))
        || [maxWidth, maxDepth, budget].some(Number.isNaN)) return res.status(400).json({ error: 'invalid_query' });
    try {
      const query = [style && queries.styles[style], queries.categories[category]].filter(Boolean).join(' ');
      const results = await catalog.search(query);
      const candidates = results.filter((product) => budget === null || product.price <= budget).slice(0, 10);
      const products = (await mapLimit(candidates, 4, async (product) => {
        const dimensions = await catalog.dimensions(product);
        if (dimensions && ((maxWidth !== null && dimensions.width > maxWidth)
            || (maxDepth !== null && dimensions.depth > maxDepth))) return null;
        return { ...product, dimensions, sizeStatus: dimensions ? 'fits' : 'check size' };
      })).filter(Boolean).sort((a, b) => Number(!a.dimensions) - Number(!b.dimensions) || a.price - b.price);
      const fetchedAt = new Date().toISOString();
      res.set('Cache-Control', 'no-store').json({ products, fetchedAt, note: `Prices and stock from the store, checked ${fetchedAt}.` });
    } catch (error) { next(error); }
  });
  return router;
}

module.exports = { createRouter };
