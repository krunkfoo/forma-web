// MakeTurn sync: pull since a cursor, push batches of records. Mounted at /api/mt.
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const mt = require('../db/mt');
const auth = require('./mtAuth');
const email = require('../lib/email');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');

const router = express.Router();
const MAX_BATCH = 200;
const MAX_PAGE = 500;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const enabled = (req, res, next) => process.env.TEAM_SYNC_ENABLED === 'true' ? next() : res.status(404).json({ error: 'team_sync_disabled' });

router.get('/sync', requireMtSession, requireMember(), wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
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

router.post('/team/jobs/:id/handoff', enabled, requireMtSession, requireMember(), wrap(async (req, res) => {
  const id = req.params.id;
  const ownerId = req.body && req.body.ownerId;
  const people = await mt.listPeople(req.companyId);
  const person = people.find((p) => p.userId === ownerId && p.status === 'active');
  const job = await mt.getRecord(null, req.companyId, id);
  if (!person || !job || job.type !== 'job' || job.deleted_at) return res.status(404).json({ error: 'not_found' });
  const now = new Date();
  const changed = await mt.putRecord(null, req.companyId, { id, type: 'job', parentId: job.parent_id,
    data: { ...job.data, ownerId }, updatedAt: now, updatedBy: req.mtUser.id, deletedAt: null });
  let emailed = true;
  try {
    await email.sendEmail({ to: person.email, subject: 'A Forma job is ready for you',
      text: `${req.mtUser.name || req.mtUser.email} handed you a job.\n\nOpen it: https://maketurn.ai/team/jobs/${id}` });
  } catch (err) { emailed = false; console.error('Team handoff email failed'); }
  res.json({ job: changed, emailed });
}));

router.post('/team/invite', enabled, requireMtSession, requireMember(), wrap(async (req, res) => {
  const addr = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || addr.length > 320) return res.status(400).json({ error: 'invalid_email' });
  const existing = await mt.getMemberByEmail(req.companyId, addr);
  if (existing && !existing.deleted_at) return res.status(409).json({ error: 'already_a_member' });
  const member = { id: crypto.randomUUID(), email: addr, role: 'walker', status: 'invited', actorId: req.mtUser.id };
  if (existing) await mt.reviveMember(req.companyId, existing.id, member);
  else await mt.addMember(null, req.companyId, member);
  let emailed = true;
  try { await auth.issueSignin(addr); } catch (err) { emailed = false; console.error('Team invite email failed'); }
  res.status(201).json({ emailed });
}));

const deleteRecordTree = (type) => wrap(async (req, res) => {
  const counts = await db.tx(async (c) => {
    await mt.bumpSeq(c, req.companyId, 0);
    const root = await mt.getRecord(c, req.companyId, req.params.id);
    if (!root || root.type !== type || root.deleted_at) return null;
    const removed = await mt.hardDeleteTree(c, req.companyId, root.id);
    if (type === 'property') {
      removed.brochures = (await c.query(`DELETE FROM brochures WHERE company_id = $1 AND id = $2`, [req.companyId, root.id])).rowCount || 0;
      await c.query(`DELETE FROM mt_property_purges WHERE company_id = $1 AND property_id = $2`, [req.companyId, root.id]);
    }
    return removed;
  });
  if (!counts) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, ...counts });
});

router.delete('/team/properties/:id', enabled, requireMtSession, requireMember('manager', 'regional'), deleteRecordTree('property'));
router.delete('/team/units/:id', enabled, requireMtSession, requireMember('manager', 'regional'), deleteRecordTree('unit'));

router.delete('/team', enabled, requireMtSession, requireMember('regional'), wrap(async (req, res) => {
  await db.tx(async (c) => {
    const at = new Date();
    await mt.requestTeamPurge(c, req.companyId, req.mtUser.id, at);
    await mt.softDeleteTeamRows(c, req.companyId, at, req.mtUser.id);
  });
  res.json({ ok: true, purgeAfterDays: 30 });
}));

module.exports = router;
