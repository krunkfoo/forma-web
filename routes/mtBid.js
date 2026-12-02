// Contractor follow-up actions on a bid link, and manager read/answer APIs.
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const mt = require('../db/mt');
const email = require('../lib/email');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const linesOf = (p) => p.scope && Array.isArray(p.scope.lines) && p.scope.lines.length ? p.scope.lines : Array.isArray(p.lines) ? p.lines : [];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('photo');

async function publicLink(req, res) {
  const { rows } = await db.query(`SELECT * FROM share_links WHERE token_hash = $1 AND kind = 'bid'`, [hash(req.params.token)]);
  const link = rows[0];
  if (!link || link.revoked || new Date(link.expires_at) < new Date()) {
    res.status(link ? 410 : 404).render('maketurn/notice', { title: 'Link not available', message: 'Ask the manager for a new link.' });
    return null;
  }
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  return link;
}
async function managerFor(linkId) {
  const binding = await mt.bindingFor(linkId);
  if (!binding) return null;
  return mt.linkCreatorEmail(binding.company_id, linkId);
}
async function notifyManager(linkId, subject, body) {
  const to = await managerFor(linkId);
  if (!to) return;
  try { await email.sendEmail({ to, subject, text: body }); }
  catch (err) { console.error('MakeTurn bid email failed', err.message); }
}
async function awarded(link) {
  const binding = await mt.bindingFor(link.id);
  if (!binding) return null;
  return mt.awardedBidForLink(binding.company_id, binding.turn_id, link.id);
}
async function pageData(link) {
  const binding = await mt.bindingFor(link.id);
  const questions = binding ? await mt.bidQuestions(binding.company_id, link.id) : [];
  const winner = await awarded(link);
  return { questions, awardedEmail: winner ? winner.data.email : null };
}

router.post('/b/:token/questions', wrap(async (req, res) => {
  const link = await publicLink(req, res); if (!link) return;
  const ref = clip(req.body.ref, 100), name = clip(req.body.name), addr = clip(req.body.email), question = clip(req.body.question, 2000);
  if (!linesOf(link.payload).some((l) => l.ref === ref) || !name || !/^\S+@\S+\.\S+$/.test(addr) || !question) return res.status(400).send('Enter a line, name, email and question.');
  const binding = await mt.bindingFor(link.id);
  if (!binding) return res.status(404).send('Link not available.');
  await mt.addBidQuestion(binding.company_id, link.id, { id: crypto.randomUUID(), ref, name, email: addr, question });
  await notifyManager(link.id, `Bid question: ${link.title || ref}`, `${name} (${addr}) asked about ${ref}:\n${question}`);
  res.redirect(303, `/b/${req.params.token}#questions`);
}));

router.post('/b/:token/visits', wrap(async (req, res) => {
  const link = await publicLink(req, res); if (!link) return;
  const name = clip(req.body.name), addr = clip(req.body.email);
  const times = (Array.isArray(req.body.times) ? req.body.times : [req.body.times]).map((x) => clip(x, 120)).filter(Boolean);
  if (!name || !/^\S+@\S+\.\S+$/.test(addr) || times.length < 2 || times.length > 3) return res.status(400).send('Enter your name, email and two or three times.');
  const binding = await mt.bindingFor(link.id);
  if (!binding) return res.status(404).send('Link not available.');
  await mt.addBidVisit(binding.company_id, link.id, { id: crypto.randomUUID(), name, email: addr, times });
  await notifyManager(link.id, `Site visit request: ${link.title || 'bid'}`, `${name} (${addr}) proposed:\n${times.join('\n')}`);
  res.redirect(303, `/b/${req.params.token}#visit`);
}));

router.post('/b/:token/completion', (req, res, next) => upload(req, res, (err) => {
  if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).send('Photo must be a JPEG or PNG under 5 MB.');
  next();
}), wrap(async (req, res) => {
  const link = await publicLink(req, res); if (!link) return;
  const winner = await awarded(link);
  const addr = clip(req.body.email).toLowerCase(), ref = clip(req.body.ref, 100);
  if (!winner || !winner.data.email || winner.data.email.toLowerCase() !== addr) return res.status(403).send('Only the awarded contractor can mark work done.');
  if (!linesOf(link.payload).some((l) => l.ref === ref)) return res.status(400).send('Pick a scope line.');
  const file = req.file;
  if (!file || !['image/jpeg', 'image/png'].includes(file.mimetype) || !((file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff) || (file.buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))))) return res.status(400).send('Use a JPEG or PNG photo.');
  const binding = await mt.bindingFor(link.id);
  await mt.addBidCompletion(binding.company_id, link.id, { id: crypto.randomUUID(), bidId: winner.id, ref, email: addr, contentType: file.mimetype, photo: file.buffer });
  res.redirect(303, `/b/${req.params.token}#completion`);
}));

async function ownedBid(req, res, next) {
  const id = req.params.id;
  if (!UUID.test(id)) return res.status(400).json({ error: 'invalid_id' });
  let linkId = id;
  let binding = await mt.bindingFor(linkId);
  if (!binding) {
    const bid = await mt.getRecord(null, req.companyId, id);
    if (!bid || bid.type !== 'bid' || bid.deleted_at || !bid.data || bid.data.source !== 'link' || !UUID.test(String(bid.data.linkId))) return res.status(404).json({ error: 'not_found' });
    linkId = bid.data.linkId;
    binding = await mt.bindingFor(linkId);
    req.bidRecordId = id;
  }
  if (!binding || binding.company_id !== req.companyId) return res.status(404).json({ error: 'not_found' });
  const { rows } = await db.query(`SELECT kind FROM share_links WHERE id = $1`, [linkId]);
  if (!rows[0] || rows[0].kind !== 'bid') return res.status(404).json({ error: 'not_found' });
  req.bidLinkId = linkId;
  next();
}
router.get('/api/mt/bids/:id/questions', requireMtSession, requireMember('manager', 'regional'), wrap(ownedBid), wrap(async (req, res) => {
  res.json({ questions: await mt.bidQuestions(req.companyId, req.bidLinkId) });
}));
router.post('/api/mt/bids/:id/questions/:qid/answer', requireMtSession, requireMember('manager', 'regional'), wrap(ownedBid), wrap(async (req, res) => {
  const answer = clip(req.body.answer, 2000);
  if (!UUID.test(req.params.qid) || !answer) return res.status(400).json({ error: 'answer_required' });
  const row = await mt.answerBidQuestion(req.companyId, req.bidLinkId, req.params.qid, answer, req.mtUser.id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json({ question: row });
}));
router.get('/api/mt/bids/:id/completion', requireMtSession, requireMember('manager', 'regional'), wrap(ownedBid), wrap(async (req, res) => {
  const photos = (await mt.bidCompletion(req.companyId, req.bidLinkId)).filter((r) => !req.bidRecordId || r.bid_id === req.bidRecordId).map((r) => ({ id: r.id, bidId: r.bid_id, ref: r.ref, email: r.email, contentType: r.content_type, createdAt: r.created_at, url: `/api/mt/bids/${req.params.id}/completion/${r.id}/photo` }));
  res.json({ photos });
}));
router.get('/api/mt/bids/:id/completion/:photoId/photo', requireMtSession, requireMember('manager', 'regional'), wrap(ownedBid), wrap(async (req, res) => {
  if (!UUID.test(req.params.photoId)) return res.status(400).json({ error: 'invalid_id' });
  const row = await mt.bidCompletionPhoto(req.companyId, req.bidLinkId, req.params.photoId);
  if (!row || (req.bidRecordId && row.bid_id !== req.bidRecordId)) return res.status(404).json({ error: 'not_found' });
  res.set('Cache-Control', 'private, no-store').type(row.content_type).send(row.photo);
}));

module.exports = { router, pageData };
