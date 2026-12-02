const express = require('express');
const crypto = require('crypto');
const accounts = require('../db/mtAccounts');
const mt = require('../db/mt');
const email = require('../lib/email');
const portfolio = require('../db/mtPortfolio');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const secret = () => process.env.JWT_SECRET;
const sign = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');
const base = () => (process.env.PUBLIC_BASE_URL || 'https://maketurn.ai').replace(/\/+$/, '');
const render = (res, report, shared, link = null) => res.render('maketurn/portfolio', { report, shared, link, money: portfolio.money });

async function webGate(req, res, next) {
  requireMtSession(req, { status: () => ({ json: () => res.redirect('/app/signin') }) }, async (err) => {
    if (err) return next(err);
    try {
      const memberships = await accounts.membershipsOf(req.mtUser.id);
      const m = memberships.find((x) => x.companyId === (req.cookies || {}).mt_company) || memberships.find((x) => x.role === 'manager' || x.role === 'regional');
      if (!m || !['manager', 'regional'].includes(m.role)) return res.status(403).send('Forbidden');
      req.companyId = m.companyId;
      next();
    } catch (e) { next(e); }
  });
}

router.get('/app/portfolio', webGate, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const records = await mt.listRecords(req.companyId);
  const owners = records.filter((r) => r.type === 'owner' && !r.deletedAt).sort((a, b) => (a.data.name || '').localeCompare(b.data.name || ''));
  const ownerId = req.query.ownerId || (owners[0] && owners[0].id);
  const report = ownerId && portfolio.summarize(records, ownerId);
  if (ownerId && !report) return res.status(404).send('Owner not found');
  res.render('maketurn/portfolio', { report, owners, shared: false, companyId: req.companyId, link: null, money: portfolio.money });
}));

router.post('/api/mt/portfolio/:ownerId/link', requireMtSession, requireMember('manager', 'regional'), wrap(async (req, res) => {
  const ownerId = req.params.ownerId.toLowerCase();
  if (!UUID.test(ownerId)) return res.status(404).json({ error: 'owner_not_found' });
  const report = await portfolio.load(req.companyId, ownerId);
  if (!report) return res.status(404).json({ error: 'owner_not_found' });
  if (!secret()) return res.status(503).json({ error: 'link_unavailable' });
  const payload = Buffer.from(JSON.stringify({ companyId: req.companyId, ownerId, exp: Date.now() + 45 * 86400000 })).toString('base64url');
  res.status(201).json({ url: `${base()}/portfolio/${payload}.${sign(payload)}`, expiresAt: new Date(Date.now() + 45 * 86400000).toISOString() });
}));

router.get('/portfolio/:token', wrap(async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const [body, mac, extra] = req.params.token.split('.');
  if (!body || !mac || extra || !secret()) return res.status(404).send('Link not found');
  const expected = sign(body);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return res.status(404).send('Link not found');
  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { return res.status(404).send('Link not found'); }
  if (!UUID.test(p.companyId || '') || !UUID.test(p.ownerId || '') || !Number.isFinite(p.exp)) return res.status(404).send('Link not found');
  if (p.exp <= Date.now()) return res.status(410).send('This link has expired');
  const report = await portfolio.load(p.companyId, p.ownerId);
  if (!report) return res.status(404).send('Owner not found');
  render(res, report, true);
}));

router.post('/api/mt/portfolio/:ownerId/send', requireMtSession, requireMember('manager', 'regional'), wrap(async (req, res) => {
  const ownerId = req.params.ownerId.toLowerCase();
  if (!UUID.test(ownerId)) return res.status(404).json({ error: 'owner_not_found' });
  const report = await portfolio.load(req.companyId, ownerId);
  if (!report) return res.status(404).json({ error: 'owner_not_found' });
  if (!report.ownerEmail) return res.status(400).json({ error: 'owner_email_missing' });
  await email.sendEmail({ to: report.ownerEmail, subject: `MakeTurn portfolio · ${report.month}`, text: portfolio.buildEmail(report) });
  res.json({ sent: true, to: report.ownerEmail });
}));
module.exports = router;
