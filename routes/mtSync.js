// MakeTurn sync: pull since a cursor, push batches of records. Mounted at /api/mt.
const express = require('express');
const mt = require('../db/mt');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');

const router = express.Router();
const MAX_BATCH = 200;
const MAX_PAGE = 500;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.get('/sync', requireMtSession, requireMember(), wrap(async (req, res) => {
  const since = Math.max(0, parseInt(req.query.since, 10) || 0);
  const limit = Math.min(MAX_PAGE, Math.max(1, parseInt(req.query.limit, 10) || MAX_PAGE));
  res.json({ ...(await mt.pull(req.companyId, since, limit)), serverTime: new Date().toISOString() });
}));

router.post('/sync', requireMtSession, requireMember(), wrap(async (req, res) => {
  const records = req.body && req.body.records;
  if (!Array.isArray(records)) return res.status(400).json({ error: 'records[] required' });
  if (records.length > MAX_BATCH) return res.status(413).json({ error: `at most ${MAX_BATCH} records` });
  res.json({ results: await mt.applyRecords(req.companyId, req.mtUser, req.role, records) });
}));

module.exports = router;
