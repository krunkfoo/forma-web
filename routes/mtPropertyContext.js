const express = require('express');
const { requireAppKey } = require('./maketurn');
const { createService } = require('../lib/propertyContext');
function createRouter(service = createService()) {
  const router = express.Router();
  const propertyContext = async (req, res) => {
    if (process.env.PROPERTY_CONTEXT_ENABLED !== '1') return res.status(503).json({ error: 'property_context_off' });
    const { lat, lon } = req.method === 'POST' ? req.body || {} : req.query;
    if (!['string', 'number'].includes(typeof lat) || !['string', 'number'].includes(typeof lon)
      || !/^-?\d+(?:\.\d+)?$/.test(String(lat)) || !/^-?\d+(?:\.\d+)?$/.test(String(lon))
      || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) return res.status(400).json({ error: 'invalid_coordinates' });
    const result = await service.get(Number(lat), Number(lon));
    res.set('Cache-Control', 'no-store').json(result);
  };
  router.post('/property-context', requireAppKey, propertyContext);
  // Deprecated: shipped app builds still send coordinates in the URL.
  router.get('/property-context', requireAppKey, propertyContext);
  return router;
}
module.exports = { createRouter };
