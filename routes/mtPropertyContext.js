const express = require('express');
const { requireAppKey } = require('./maketurn');
const { createService } = require('../lib/propertyContext');
function createRouter(service = createService()) {
  const router = express.Router();
  router.get('/property-context', requireAppKey, async (req, res) => {
    if (process.env.PROPERTY_CONTEXT_ENABLED !== '1') return res.status(503).json({ error: 'property_context_off' });
    const { lat, lon } = req.query;
    if (typeof lat !== 'string' || typeof lon !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(lat) || !/^-?\d+(?:\.\d+)?$/.test(lon)
      || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) return res.status(400).json({ error: 'invalid_coordinates' });
    const result = await service.get(Number(lat), Number(lon));
    res.set('Cache-Control', 'no-store').json(result);
  });
  return router;
}
module.exports = { createRouter };
