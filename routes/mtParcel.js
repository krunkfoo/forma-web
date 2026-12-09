const express = require('express');
const { requireAppKey } = require('./maketurn');
const { createService } = require('../lib/parcel');

function createRouter(service = createService()) {
  const router = express.Router();
  const parcel = async (req, res) => {
    if (process.env.PROPERTY_CONTEXT_ENABLED !== '1') return res.status(503).json({ error: 'property_context_off' });
    const { lat, lon } = req.method === 'POST' ? req.body || {} : req.query;
    if (!['string', 'number'].includes(typeof lat) || !['string', 'number'].includes(typeof lon)
      || !/^-?\d+(?:\.\d+)?$/.test(String(lat)) || !/^-?\d+(?:\.\d+)?$/.test(String(lon))
      || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) return res.status(400).json({ error: 'invalid_coordinates' });
    res.set('Cache-Control', 'no-store').json(await service.get(Number(lat), Number(lon)));
  };
  router.post('/parcel', requireAppKey, parcel);
  // Deprecated: shipped app builds still send coordinates in the URL.
  router.get('/parcel', requireAppKey, parcel);
  router.get('/parcel/roof/:key', requireAppKey, (req, res) => {
    if (process.env.PROPERTY_CONTEXT_ENABLED !== '1') return res.status(503).json({ error: 'property_context_off' });
    if (!/^[a-f0-9]{64}$/.test(req.params.key)) return res.sendStatus(404);
    const bytes = service.getRoof(req.params.key);
    if (!bytes) return res.sendStatus(404);
    res.set('Content-Type', 'image/png').set('Cache-Control', 'private, max-age=86400').send(bytes);
  });
  return router;
}
module.exports = { createRouter };
