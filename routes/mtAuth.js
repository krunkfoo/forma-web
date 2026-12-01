// MakeTurn accounts: sign-in by emailed link or code, sessions, companies and members. Mounted at /api/mt.
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const accounts = require('../db/mtAccounts');
const mt = require('../db/mt');
const db = require('../db');
const email = require('../lib/email');
const { stableId } = require('../lib/stableId');
const { requireMtSession, requireMember, sha256, SESSION_MS } = require('../middleware/mtAuth');

const router = express.Router();

const TOKEN_MS = 15 * 60 * 1000;
const HOUR_MS = 3600 * 1000;
const ROLES = ['walker', 'manager', 'regional', 'owner_viewer'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const clip = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const normEmail = (v) => clip(v, 320).toLowerCase();
const validEmail = (v) => /^\S+@\S+\.\S+$/.test(v);

const startLimit = rateLimit({
  windowMs: HOUR_MS, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' },
});

// The App Review account (docs/maketurn-links.md): with MT_REVIEW_EMAIL and a 6-digit MT_REVIEW_CODE both set,
// that email gets the fixed code and no mail. Read on each call; off when either is missing or the code is not 6 digits.
const isReviewEmail = (addr) => {
  const code = clip(process.env.MT_REVIEW_CODE);
  return /^\d{6}$/.test(code) && !!addr && normEmail(process.env.MT_REVIEW_EMAIL) === addr;
};

// Stores a token and a 6-digit code (hashed) and emails them. Throws if the email cannot be sent.
async function issueSignin(addr) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const review = isReviewEmail(addr);
  const code = review ? clip(process.env.MT_REVIEW_CODE) : String(crypto.randomInt(1000000)).padStart(6, '0');
  const now = new Date();
  await accounts.createSignin({ id, email: addr, tokenHash: sha256(token), codeHash: sha256(`${id}:${code}`), expiresAt: new Date(now.getTime() + TOKEN_MS), createdAt: now });
  if (review) return;
  const base = (process.env.PUBLIC_BASE_URL || 'https://maketurn.ai').replace(/\/+$/, '');
  await email.sendEmail({
    to: addr,
    subject: 'Your MakeTurn sign-in link',
    text: [`Open this link to sign in to MakeTurn (on a phone it opens the app):`, `${base}/signin/${token}`, '',
      `Or type this code into the app. Your sign-in code: ${code}`, '', `It works once and expires in 15 minutes.`,
      `If you didn't ask for this, ignore it.`].join('\n'),
  });
}

router.post('/auth/start', startLimit, wrap(async (req, res) => {
  const addr = normEmail(req.body && req.body.email);
  if (!validEmail(addr)) return res.status(400).json({ error: 'invalid_email' });
  if (await accounts.signinCount(addr, new Date(Date.now() - HOUR_MS)) >= 5) return res.status(429).json({ error: 'rate_limited' });
  try {
    await issueSignin(addr);
  } catch (err) {
    if (err.code === 'EMAIL_NOT_CONFIGURED') return res.status(503).json({ error: 'email_not_configured' });
    console.error('MakeTurn sign-in email failed', err);
    return res.status(502).json({ error: 'email_failed' });
  }
  res.json({ ok: true });
}));

// Token (from the link) or email + code. Single use; a code locks after 5 wrong tries.
async function verify(req, res) {
  const src = (req.method === 'GET' ? req.query : req.body) || {};
  const now = new Date();
  let addr = null;
  if (typeof src.token === 'string' && src.token) {
    const row = await accounts.consumeToken(sha256(src.token), now);
    addr = row && row.email;
  } else if (typeof src.email === 'string' && /^\d{6}$/.test(String(src.code))) {
    const candidate = normEmail(src.email);
    const s = await accounts.latestOpenSignin(candidate, now);
    if (s && s.attempts < 5) {
      const given = Buffer.from(sha256(`${s.id}:${src.code}`));
      if (crypto.timingSafeEqual(given, Buffer.from(s.code_hash))) {
        if (await accounts.consumeSignin(s.id, now)) addr = candidate;
      } else {
        await accounts.addAttempt(s.id);
      }
    }
  }
  if (!addr) return res.status(401).json({ error: 'invalid_or_expired' });
  res.json(await startSession(res, addr, now));
}

// Finds or creates the user, activates their invites, and starts a session (bearer token plus the web cookie).
async function startSession(res, addr, now) {
  const user = await accounts.findOrCreateUser(crypto.randomUUID(), addr);
  await accounts.activateInvites(user.id, addr, now);
  const session = crypto.randomBytes(32).toString('base64url');
  await accounts.createSession({ id: crypto.randomUUID(), userId: user.id, tokenHash: sha256(session), expiresAt: new Date(now.getTime() + SESSION_MS), now });
  res.cookie('mt_session', session, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: SESSION_MS });
  return { session, user, memberships: await accounts.membershipsOf(user.id) };
}

// GET /signin/:token (routes/maketurn.js), the emailed link. A phone is passed on, to the notice page or, when the
// app is installed, the app itself. Any other browser is signed in to the web and sent to /app. A link that has
// been used or has expired goes to the sign-in page, which still takes the 6-digit code.
const PHONE = /iPhone|iPad|iPod|Android|Mobile/i;
router.browserSignin = wrap(async (req, res, next) => {
  if (PHONE.test(req.get('User-Agent') || '')) return next();
  const now = new Date();
  const row = await accounts.consumeToken(sha256(req.params.token), now);
  if (!row) return res.redirect(302, '/app/signin?e=link');
  await startSession(res, row.email, now);
  res.redirect(302, '/app');
});
router.post('/auth/verify', wrap(verify));
router.get('/auth/verify', wrap(verify));

router.post('/auth/signout', requireMtSession, wrap(async (req, res) => {
  await accounts.revokeSession(req.mtSessionId, new Date());
  res.clearCookie('mt_session');
  res.json({ ok: true });
}));

router.get('/me', requireMtSession, wrap(async (req, res) => {
  res.json({ user: req.mtUser, memberships: await accounts.membershipsOf(req.mtUser.id) });
}));

// ── Company and members ─────────────────────────────────────
router.post('/companies', requireMtSession, wrap(async (req, res) => {
  const name = clip(req.body && req.body.name);
  if (!name) return res.status(400).json({ error: 'name required' });
  const companyId = crypto.randomUUID();
  const userId = req.mtUser.id;
  await db.tx(async (c) => {
    await accounts.createCompany(c, companyId, name);
    await mt.addMember(c, companyId, { id: crypto.randomUUID(), userId, email: req.mtUser.email, role: 'regional', status: 'active', actorId: userId });
    await mt.putRecord(c, companyId, {
      id: stableId('settings', 'company', companyId), type: 'settings', parentId: null,
      data: { scope: 'company', scopeId: companyId, values: { learnedRates: true } }, updatedAt: new Date(), updatedBy: userId,
    });
  });
  res.status(201).json({ company: { id: companyId, name }, membership: { companyId, companyName: name, role: 'regional' } });
}));

router.get('/members', requireMtSession, requireMember(), wrap(async (req, res) => {
  res.json({ members: await mt.listMembers(req.companyId) });
}));

router.post('/members', requireMtSession, requireMember('regional'), wrap(async (req, res) => {
  const b = req.body || {};
  const addr = normEmail(b.email);
  if (!validEmail(addr) || !ROLES.includes(b.role) || (b.ownerId != null && !UUID.test(String(b.ownerId)))) return res.status(400).json({ error: 'invalid' });
  const m = { id: crypto.randomUUID(), email: addr, role: b.role, ownerId: b.ownerId, status: 'invited', actorId: req.mtUser.id };
  const existing = await mt.getMemberByEmail(req.companyId, addr);
  if (existing && !existing.deleted_at) return res.status(409).json({ error: 'already_a_member' });
  if (existing) await mt.reviveMember(req.companyId, existing.id, m);
  else await mt.addMember(null, req.companyId, m);
  let emailed = true;
  try { await issueSignin(addr); } catch (err) { emailed = false; console.error('MakeTurn invite email failed', err.message); }
  res.status(201).json({ member: { id: existing ? existing.id : m.id, email: addr, role: m.role, status: 'invited' }, emailed });
}));

router.patch('/members/:id', requireMtSession, requireMember('regional'), wrap(async (req, res) => {
  const b = req.body || {};
  const m = UUID.test(req.params.id) && await mt.getMember(req.companyId, req.params.id);
  if (!m) return res.status(404).json({ error: 'not found' });
  const role = b.role === undefined ? m.role : b.role;
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'invalid' });
  const leaving = b.deleted === true || role !== 'regional';
  if (m.role === 'regional' && m.status === 'active' && leaving && await mt.countRegionals(req.companyId) <= 1) {
    return res.status(409).json({ error: 'last_regional' });
  }
  await mt.updateMember(req.companyId, m.id, { role, deleted: b.deleted === true, actorId: req.mtUser.id });
  res.json({ ok: true });
}));

router.issueSignin = issueSignin;  // reused by the web app's sign-in page (routes/mtWeb.js)
module.exports = router;
