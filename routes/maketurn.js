// MakeTurn: pilot sign-ups, share links (contractor bids, owner approvals).
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const mt = require('../db/mt');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const { stableId, lowerIds } = require('../lib/stableId');
const authRoutes = require('./mtAuth');
const email = require('../lib/email');
const accounts = require('../db/mtAccounts');
const mtBid = require('./mtBid');
const { isOptionLine, isDecided, optionsProblem, spread, rangeText } = require('../lib/mtOptions');

const router = express.Router();

const LINK_DAYS = 45;
const MAX_PAYLOAD_BYTES = 1.5 * 1024 * 1024;
const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 300 * 1024;
const JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const safeEqual = (a, b) => crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);  // Express 4 ignores async rejections
const clip = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const list = (v) => (Array.isArray(v) ? v : []);
// Scope lines (contract v1) when the link has them, otherwise the original lines.
const bidLines = (p) => (p.scope && list(p.scope.lines).length ? list(p.scope.lines) : list(p.lines));
const money = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
};
const limiter = (limit, windowMs) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false,
  message: 'Too many requests. Please try again later.',
});

// ── Pilot sign-ups ──────────────────────────────────────────
const FOLLOWUP_HOURS = 24;  // how long the thank-you page's step 2 can still add to the sign-up
const orNull = (v) => v || null;

async function notifyPilot(subject, fields) {
  if (!process.env.RESEND_API_KEY || !process.env.NOTIFY_EMAIL) return;
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'onboarding@resend.dev',
        to: process.env.NOTIFY_EMAIL,
        subject,
        text: Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n'),
      }),
    });
  } catch (err) {
    console.error('[Pilot] Resend error:', err);  // the sign-up is already stored
  }
}

const SOURCES = ['pilot', 'brokers', 'homeowners'];  // which page the sign-up came from

// Step 1: name, email and the next turn. The older fields are still accepted (the contractor form sends some).
router.post('/pilot', limiter(10, 60 * 60 * 1000), async (req, res) => {
  const b = req.body || {};
  if (clip(b.website)) return res.render('maketurn/pilot-thanks', { token: null });  // honeypot: drop silently
  const name = clip(b.name);
  const email = clip(b.email);
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).render('maketurn/notice', { title: 'Check your details', message: 'Please go back and enter your name and a valid email.' });
  }
  const row = {
    company: orNull(clip(b.company)), role: orNull(clip(b.role)), next_turn_date: orNull(clip(b.next_turn_date, 40)),
    turns_per_year: orNull(clip(b.turns_per_year, 40)), contractor_workflow: orNull(clip(b.contractor_workflow, 60)),
    phone_model: orNull(clip(b.phone_model)), source: SOURCES.includes(b.source) ? b.source : 'pilot',
  };
  const token = randomToken();  // lets step 2 find this row without exposing its id; only the hash is stored
  try {
    await db.query(
      `INSERT INTO pilot_signups (name, company, role, next_turn_date, turns_per_year, contractor_workflow, phone_model, email, source, followup_token_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [name, row.company, row.role, row.next_turn_date, row.turns_per_year, row.contractor_workflow, row.phone_model, email, row.source, sha256(token)]
    );
  } catch (err) {
    console.error('POST /pilot error', err);
    return res.status(500).render('maketurn/notice', { title: 'Something went wrong', message: 'Please try again in a few minutes.' });
  }
  const broker = row.source === 'brokers';
  await notifyPilot(`${broker ? 'Broker signup' : 'MakeTurn pilot sign-up'}: ${name}`, { Name: name, Email: email, ...row });
  if (broker) return res.render('broker-thanks');
  res.render('maketurn/pilot-thanks', { token });
});

// Step 2 (optional): adds the extra answers to the same row, found by the token step 1 returned.
router.post('/pilot/details', limiter(10, 60 * 60 * 1000), async (req, res) => {
  const b = req.body || {};
  const cutoff = new Date(Date.now() - FOLLOWUP_HOURS * 3600 * 1000);
  const fields = {
    company: orNull(clip(b.company)), turns_per_year: orNull(clip(b.turns_per_year, 40)),
    contractor_workflow: orNull(clip(b.contractor_workflow, 60)), phone_model: orNull(clip(b.phone_model)),
  };
  let found;
  try {
    ({ rows: found } = await db.query(
      `UPDATE pilot_signups SET company=COALESCE($1, company), turns_per_year=COALESCE($2, turns_per_year),
         contractor_workflow=COALESCE($3, contractor_workflow), phone_model=COALESCE($4, phone_model)
       WHERE followup_token_hash=$5 AND created_at > $6 RETURNING name, email`,
      [fields.company, fields.turns_per_year, fields.contractor_workflow, fields.phone_model, sha256(clip(b.token, 100)), cutoff]
    ));
  } catch (err) {
    console.error('POST /pilot/details error', err);
    return res.status(500).render('maketurn/notice', { title: 'Something went wrong', message: 'Please try again in a few minutes.' });
  }
  if (!found.length) {
    return res.status(400).render('maketurn/notice', { title: 'This page has expired', message: 'Your sign-up is already saved. You can add these details when we email you.' });
  }
  await notifyPilot(`MakeTurn pilot details: ${found[0].name}`, { Name: found[0].name, Email: found[0].email, ...fields });
  res.render('maketurn/pilot-thanks', { token: null, saved: true });
});

// ── App API (X-App-Key) ─────────────────────────────────────
function requireAppKey(req, res, next) {
  const key = process.env.MAKETURN_APP_KEY;
  if (!key) return res.status(503).json({ error: 'Not configured' });
  if (!safeEqual(req.get('X-App-Key') || '', key)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

// Loads a link by id, 404 for unknown id or wrong X-Link-Secret (indistinguishable).
const loadOwnedLink = wrap(async (req, res, next) => {
  if (UUID.test(req.params.id)) {
    const { rows } = await db.query('SELECT * FROM share_links WHERE id=$1', [req.params.id]);
    const link = rows[0];
    const given = Buffer.from(sha256(req.get('X-Link-Secret') || ''));
    if (link && crypto.timingSafeEqual(given, Buffer.from(link.secret_hash))) {
      req.link = link;
      return next();
    }
  }
  res.status(404).json({ error: 'Not found' });
});

const linkStatus = (l) => (l.revoked ? 'revoked' : new Date(l.expires_at) < new Date() ? 'expired' : 'active');

function validatePayload(kind, p) {
  if (kind === 'bid') {
    const refs = bidLines(p).map((l) => l && l.ref);
    if (!refs.length || refs.some((r) => typeof r !== 'string' || !r) || new Set(refs).size !== refs.length) {
      return 'bid payload needs lines[] with unique string refs';
    }
    // Optional, so a link bid can teach learned rates. The older name rate_key is accepted too.
    const odd = bidLines(p).some((l) => (l.rateKey != null && typeof l.rateKey !== 'string')
      || (l.rate_key != null && typeof l.rate_key !== 'string') || (l.qty != null && !Number.isFinite(l.qty)));
    if (odd) return 'line rateKey must be a string and qty a number';
    const badOptions = bidLines(p).map((l) => l.options != null && optionsProblem(l.options)).find(Boolean);
    if (badOptions) return badOptions;
  } else {
    const badLine = list(p.optionLines).find((l) => !l || typeof l.ref !== 'string' || optionsProblem(l.options)
      || (isDecided(l) && !l.options.some((o) => o.id === l.chosen)));
    if (badLine !== undefined) return 'optionLines need a string ref and options [{id, label, price}] with unique ids, and chosen must be one of them';
    const images = list(p.images);
    if (images.length > MAX_IMAGES) return `at most ${MAX_IMAGES} images`;
    if (images.some((i) => !i || typeof i.data_url !== 'string' || i.data_url.length > MAX_IMAGE_CHARS || !JPEG_DATA_URL.test(i.data_url))) {
      return 'images need a jpeg data_url of at most 300 KB';
    }
  }
  return null;
}

// Checks a link request; returns { status, error } for the first problem, or null.
function linkProblem(body) {
  const { kind, title, payload } = body;
  if (kind !== 'bid' && kind !== 'approval') return { status: 400, error: "kind must be 'bid' or 'approval'" };
  if (typeof title !== 'string' || !title.trim()) return { status: 400, error: 'title required' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 400, error: 'payload must be an object' };
  if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) return { status: 413, error: 'payload too large' };
  const invalid = validatePayload(kind, payload);
  return invalid ? { status: 400, error: invalid } : null;
}

// Inserts the share link through `q` (db.query or a transaction's query) and returns { id, url, secret }.
async function insertLink(q, { kind, title, payload }) {
  const id = crypto.randomUUID();
  const token = randomToken();
  const secret = randomToken();
  await q(
    `INSERT INTO share_links (id, kind, token_hash, secret_hash, title, payload, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, kind, sha256(token), sha256(secret), title.trim().slice(0, 200), JSON.stringify(payload),
     new Date(Date.now() + LINK_DAYS * 24 * 3600 * 1000)]
  );
  const base = (process.env.PUBLIC_BASE_URL || 'https://maketurn.ai').replace(/\/+$/, '');
  return { id, url: `${base}/${kind === 'bid' ? 'b' : 'a'}/${token}`, secret };
}

router.post('/api/links', requireAppKey, async (req, res) => {
  try {
    const problem = linkProblem(req.body || {});
    if (problem) return res.status(problem.status).json({ error: problem.error });
    res.status(201).json(await insertLink((sql, params) => db.query(sql, params), req.body));
  } catch (err) {
    console.error('POST /api/links error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/api/links/:id', requireAppKey, loadOwnedLink, wrap(async (req, res) => {
  const link = req.link;
  let responses;
  if (link.kind === 'bid') {
    responses = (await latestBidResponses((sql, params) => db.query(sql, params), link.id)).map((r) => ({
      bidder_name: r.bidder_name, company: r.company, email: r.email, phone: r.phone,
      line_prices: r.line_prices, total: Number(r.total), notes: r.notes, submitted_at: r.submitted_at,
      revision_id: r.revision_id || null, excluded: r.excluded_refs || [], line_notes: r.line_notes || {}, exclusions: r.exclusions || [],
      option_prices: r.option_prices || {},
      ...(r.option_prices && Object.keys(r.option_prices).length && { total_max: bidSpread(r.line_prices, r.option_prices).max / 100 }),
    }));
  } else {
    const { rows } = await db.query('SELECT name, decision, comment, submitted_at, chosen_options, colour_choice FROM approval_responses WHERE link_id=$1 ORDER BY submitted_at DESC, id DESC', [link.id]);
    responses = rows.map((r) => ({ ...r, chosen_options: r.chosen_options || {} }));
  }
  res.json({ kind: link.kind, status: linkStatus(link), responses });
}));

router.delete('/api/links/:id', requireAppKey, loadOwnedLink, wrap(async (req, res) => {
  await db.query('UPDATE share_links SET revoked=TRUE WHERE id=$1', [req.link.id]);
  res.json({ status: 'revoked' });
}));

// ── Links bound to turns (session auth, company from X-Company-Id) ──
const txQuery = (c) => (sql, params) => c.query(sql, params);
const turnOf = async (companyId, turnId) => {
  const turn = UUID.test(String(turnId)) && await mt.getRecord(null, companyId, turnId);
  return turn && turn.type === 'turn' && !turn.deleted_at ? turn : null;
};

router.post('/api/mt/links', requireMtSession, requireMember('manager', 'regional'), wrap(async (req, res) => {
  const b = req.body || {};
  b.turnId = lowerIds(b.turnId);
  if (!await turnOf(req.companyId, b.turnId)) return res.status(404).json({ error: 'turn not found' });
  const problem = linkProblem(b);
  if (problem) return res.status(problem.status).json({ error: problem.error });
  const a = b.approval;
  if (b.kind === 'approval' && !(a && Number.isInteger(a.totalCents) && a.summary && typeof a.summary === 'object' && !Array.isArray(a.summary))) {
    return res.status(400).json({ error: 'approval needs totalCents and summary' });
  }
  const out = await db.tx(async (c) => {
    const link = await insertLink(txQuery(c), b);
    const now = new Date();
    await mt.addBinding(c, req.companyId, link.id, b.turnId, req.mtUser.id);
    const rec = { link: await mt.putRecord(c, req.companyId, {
      id: link.id, type: 'link', parentId: b.turnId, updatedAt: now, updatedBy: req.mtUser.id,
      data: { kind: b.kind, ...(typeof b.trade === 'string' && { trade: b.trade }), url: link.url, createdAt: now.toISOString() },
    }) };
    if (b.kind === 'approval') {
      rec.approval = await mt.putRecord(c, req.companyId, {
        id: stableId('approval', link.id), type: 'approval', parentId: b.turnId, updatedAt: now, updatedBy: req.mtUser.id,
        data: { channel: 'link', linkId: link.id, sentAt: now.toISOString(), sentBy: req.mtUser.id, totalCents: a.totalCents,
          ...(a.completionDate && { completionDate: a.completionDate }), showMarkup: a.showMarkup === true, summary: a.summary },
      });
    }
    return { ...rec, url: link.url };
  });
  res.status(201).json(out);
}));

// Attaches a link made before turns existed to a turn, and copies its earlier answers into records.
router.post('/api/mt/links/bind', requireMtSession, requireMember('manager', 'regional'), wrap(async (req, res) => {
  const { secret } = req.body || {};
  const linkId = lowerIds((req.body || {}).linkId), turnId = lowerIds((req.body || {}).turnId);
  const { rows } = UUID.test(String(linkId)) ? await db.query('SELECT * FROM share_links WHERE id=$1', [linkId]) : { rows: [] };
  const link = rows[0];
  if (!link || typeof secret !== 'string' || !crypto.timingSafeEqual(Buffer.from(sha256(secret)), Buffer.from(link.secret_hash))) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (!await turnOf(req.companyId, turnId)) return res.status(404).json({ error: 'turn not found' });
  if (await mt.bindingFor(link.id)) return res.status(409).json({ error: 'already_bound' });

  await db.tx(async (c) => {
    const q = txQuery(c);
    await mt.addBinding(c, req.companyId, link.id, turnId, null);
    // The server never kept the public token, so a legacy link's url is empty unless the phone already synced it.
    if (!await mt.getRecord(c, req.companyId, link.id)) {
      await mt.putRecord(c, req.companyId, {
        id: link.id, type: 'link', parentId: turnId, updatedAt: new Date(), updatedBy: null,
        data: { kind: link.kind, ...(link.payload.trade && { trade: link.payload.trade }), url: '', createdAt: new Date(link.created_at).toISOString() },
      });
    }
    if (link.kind === 'bid') {
      for (const r of await latestBidResponses(q, link.id)) await mt.recordBidResponse(c, req.companyId, turnId, link, r);
    } else {
      const { rows: answers } = await q('SELECT name, decision, comment, submitted_at, chosen_options, colour_choice FROM approval_responses WHERE link_id=$1 ORDER BY submitted_at DESC, id DESC LIMIT 1', [link.id]);
      const a = answers[0];
      await mt.recordApprovalDecision(c, req.companyId, turnId, link, a && { decision: a.decision, name: a.name, comment: a.comment, at: a.submitted_at, chosenOptions: a.chosen_options, colourChoice: a.colour_choice });
    }
  });
  res.json({ status: 'bound' });
}));

// A manager writes down an owner's yes given in person or on a signed PDF.
router.post('/api/mt/approvals/:id/record', requireMtSession, requireMember('manager', 'regional'), wrap(async (req, res) => {
  const b = req.body || {};
  const name = clip(b.name);
  if ((b.decision !== 'approved' && b.decision !== 'changes') || !name) return res.status(400).json({ error: 'decision and name required' });
  const approvalId = req.params.id.toLowerCase();
  const stored = UUID.test(approvalId) && await mt.getRecord(null, req.companyId, approvalId);
  if (!stored || stored.type !== 'approval' || stored.deleted_at) return res.status(404).json({ error: 'approval not found' });
  const data = { ...stored.data, decision: b.decision, decidedAt: new Date().toISOString(), decidedByName: name, decidedVia: 'recorded' };
  if (clip(b.comment, 4000)) data.comment = clip(b.comment, 4000); else delete data.comment;
  const approval = await mt.putRecord(null, req.companyId, {
    id: stored.id, type: 'approval', parentId: stored.parent_id, data, updatedAt: new Date(), updatedBy: req.mtUser.id, deletedAt: stored.deleted_at,
  });
  res.json({ approval });
}));

// Lowest and highest bid total in cents: the plain line prices plus the cheapest and dearest quoted option of each option line.
const bidSpread = (linePrices, optionPrices) => spread(
  Object.values(linePrices || {}).reduce((a, v) => a + Math.round(Number(v) * 100), 0),
  Object.values(optionPrices || {}).map((o) => Object.values(o)));

// The latest answer per email, newest first (as GET /api/links/:id returns them).
async function latestBidResponses(q, linkId) {
  const { rows } = await q('SELECT * FROM bid_responses WHERE link_id=$1 ORDER BY submitted_at DESC, id DESC', [linkId]);
  const seen = new Set();
  return rows.filter((r) => {
    const k = r.email.toLowerCase();
    return seen.has(k) ? false : seen.add(k);
  });
}

// ── Public pages (/b/:token, /a/:token) ─────────────────────
const noStore = (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  next();
};
const submitLimit = limiter(30, 60 * 60 * 1000);

// Finds the link for the page; renders a polite page and returns null if unusable.
async function pageLink(kind, req, res) {
  const { rows } = await db.query('SELECT * FROM share_links WHERE token_hash=$1 AND kind=$2', [sha256(req.params.token), kind]);
  const link = rows[0];
  if (!link) {
    res.status(404).render('maketurn/notice', { title: 'Link not found', message: 'This link is not valid. Please check it or ask the sender for a new one.' });
    return null;
  }
  if (linkStatus(link) !== 'active') {
    res.status(410).render('maketurn/notice', { title: 'This link is no longer active', message: 'It has expired or was withdrawn. Please ask the sender for a new link.' });
    return null;
  }
  return link;
}

// Lets iOS open /signin/* links in the app: team id 24UFTRG8C3 and bundle id com.raj.LandscapeAR (the app's
// PRODUCT_BUNDLE_IDENTIFIER). Served as plain JSON with no redirect, as Apple requires.
router.get('/.well-known/apple-app-site-association', (req, res) => {
  res.json({ applinks: { apps: [], details: [{ appID: '24UFTRG8C3.com.raj.LandscapeAR', paths: ['/signin/*'] }] } });
});

// The emailed sign-in link. On a phone with the app it opens the app. A desktop browser is signed in to the web
// (routes/mtAuth.js); a phone browser lands on this notice.
router.get('/signin/:token', noStore, authRoutes.browserSignin, (req, res) => {
  res.render('maketurn/notice', { title: 'Sign in to MakeTurn', message: 'Open MakeTurn on your phone and enter the 6-digit code from the email.' });
});

router.get('/b/:token', noStore, wrap(async (req, res) => {
  const link = await pageLink('bid', req, res);
  if (link) res.render('maketurn/bid', { p: link.payload, lines: bidLines(link.payload), list, error: null, form: {}, token: req.params.token, ...(await mtBid.pageData(link)) });
}));

router.post('/b/:token', noStore, submitLimit, wrap(async (req, res) => {
  const link = await pageLink('bid', req, res);
  if (!link) return;
  const b = req.body || {};
  const lines = bidLines(link.payload);
  const currentRev = link.payload.scope && link.payload.scope.revisionId;
  if (currentRev && String(b.revisionId || '') !== currentRev) {
    return res.status(409).render('maketurn/notice', { title: 'Scope updated', message: 'This scope was updated. Please refresh.' });
  }
  // Form fields (price_0, excluded_0, note_0) or the JSON contract (lines: [{ref, price, excluded, note}]).
  const sent = Array.isArray(b.lines) ? new Map(b.lines.filter((l) => l && l.ref).map((l) => [l.ref, l])) : null;
  const prices = {};
  const optionPrices = {};
  const unpriced = [];
  const lineNotes = {};
  const excludedRefs = [];
  let bad = false;
  const number = (v) => {  // a blank is null (not quoted); anything but a plain non-negative number sets `bad`
    const raw = String(v == null ? '' : v).replace(/[$,\s]/g, '');
    if (raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 1e9) { bad = true; return null; }
    return Math.round(n * 100) / 100;
  };
  lines.forEach((l, i) => {
    const x = sent ? (sent.get(l.ref) || {}) : { price: b['price_' + i], excluded: b['excluded_' + i], note: b['note_' + i] };
    if (clip(x.note, 500)) lineNotes[l.ref] = clip(x.note, 500);
    if (x.excluded === true || x.excluded === 'on' || x.excluded === 'true') { excludedRefs.push(l.ref); return; }
    if (isOptionLine(l)) {
      const given = sent ? (x.optionPrices || {}) : Object.fromEntries(l.options.map((o, j) => [o.id, b[`opt_${i}_${j}`]]));
      optionPrices[l.ref] = Object.fromEntries(l.options.map((o) => [o.id, number(given[o.id])]));
      if (Object.values(optionPrices[l.ref]).every((v) => v == null)) unpriced.push(l.ref);
      return;
    }
    const n = number(x.price);
    if (n != null) prices[l.ref] = n;
  });
  const exclusions = (Array.isArray(b.exclusions) ? b.exclusions : String(b.exclusions || '').split('\n'))
    .map((x) => clip(x)).filter(Boolean).slice(0, 20);
  const name = clip(b.bidder_name);
  const email = clip(b.email);
  let error = null;
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) error = 'Please enter your name and a valid email.';
  else if (bad) error = 'Prices must be plain numbers, for example 450 or 450.50.';
  else if (unpriced.length) error = `Please price at least one option for ${unpriced.join(', ')}.`;
  else if (!Object.keys(prices).length && !Object.keys(optionPrices).length) error = 'Please enter a price for at least one line.';
  if (error) return res.status(400).render('maketurn/bid', { p: link.payload, lines, list, error, form: b, token: req.params.token, ...(await mtBid.pageData(link)) });

  const range = bidSpread(prices, optionPrices);
  const total = range.min / 100;  // computed here, never taken from the browser. With options it is the lowest total.
  const insert = (q) => q(
    `INSERT INTO bid_responses (link_id, bidder_name, company, email, phone, line_prices, total, notes, revision_id, excluded_refs, line_notes, exclusions, option_prices)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [link.id, name, clip(b.company), email, clip(b.phone, 40), JSON.stringify(prices), total, clip(b.notes, 4000),
     currentRev || null, JSON.stringify(excludedRefs), JSON.stringify(lineNotes), JSON.stringify(exclusions), JSON.stringify(optionPrices)]
  );
  const binding = await mt.bindingFor(link.id);
  if (!binding) await insert((sql, params) => db.query(sql, params));
  else {
    await db.tx(async (c) => {  // a bound link also updates its turn's bid record
      await insert(txQuery(c));
      await mt.recordBidResponse(c, binding.company_id, binding.turn_id, link, {
        bidder_name: name, company: clip(b.company), email, phone: clip(b.phone, 40), line_prices: prices, total, notes: clip(b.notes, 4000), submitted_at: new Date(),
        revision_id: currentRev || null, excluded_refs: excludedRefs, line_notes: lineNotes, exclusions,
      });
    });
  }
  res.render('maketurn/bid-thanks', { total: rangeText(range) || money(total), token: req.params.token });
}));

// The approval total in cents, as { total, range } for the page: the owner's chosen options, or a range until they choose.
function approvalTotal(p, chosen) {
  const groups = list(p.optionLines).filter((l) => !isDecided(l)).map((l) => (chosen[l.ref] ? l.options.filter((o) => o.id === chosen[l.ref]) : l.options).map((o) => o.price));
  const r = spread(Math.round(Number(p.total || 0) * 100), groups);
  return { range: rangeText(r), shown: r.min / 100 };
}

// Emails the manager who made a bound link when the owner answers. The answer is already saved, so a failed email is only logged.
async function tellManager(link, decision, name, comment) {
  try {
    const creator = await mt.linkCreator(link.id);
    const to = creator && await accounts.userEmail(creator);
    if (!to) return;
    const p = link.payload || {};
    const what = [p.property, p.unit].filter(Boolean).join(' ');
    await email.sendEmail({ to, subject: `${decision === 'approved' ? 'Approved' : 'Question or changes'}: ${what}`, text: [
      `${name} ${decision === 'approved' ? 'approved' : 'asked a question or requested changes on'} ${what}.`,
      comment ? `\n${comment}` : '', '', 'Open MakeTurn to see the answer.'].join('\n') });
  } catch (err) {
    console.error('MakeTurn approval email failed', err.message);
  }
}

router.get('/a/:token', noStore, wrap(async (req, res) => {
  const link = await pageLink('approval', req, res);
  if (link) res.render('maketurn/approval', { p: link.payload, validUntil: link.expires_at, list, jpeg: JPEG_DATA_URL, error: null, form: {}, ...approvalTotal(link.payload, {}) });
}));

router.post('/a/:token', noStore, submitLimit, wrap(async (req, res) => {
  const link = await pageLink('approval', req, res);
  if (!link) return;
  const b = req.body || {};
  const name = clip(b.name);
  const p = link.payload;
  // Options and colour: form fields (option_0, colourChoice) or the JSON contract (chosenOptions, colourChoice).
  const chosenOptions = {};
  list(p.optionLines).forEach((l, i) => {
    if (isDecided(l)) return;
    const given = b.chosenOptions && typeof b.chosenOptions === 'object' ? b.chosenOptions[l.ref] : b['option_' + i];
    if (l.options.some((o) => o.id === given)) chosenOptions[l.ref] = given;
  });
  const colourChoice = clip(b.colourChoice, 100);
  const colours = list(p.colourOptions);
  let error = null;
  if (!name || (b.decision !== 'approved' && b.decision !== 'changes')) error = 'Please enter your name and choose Approve or Ask a question or request changes.';
  else if (b.decision === 'approved' && list(p.optionLines).some((l) => !isDecided(l) && !chosenOptions[l.ref])) error = 'Please choose an option for each line that has options.';
  else if (b.decision === 'approved' && p.colourPending && !colourChoice) error = 'Please choose a colour.';
  else if (colourChoice && colours.length && !colours.some((c) => c && c.name === colourChoice)) error = 'Please choose a colour from the list.';
  if (error) {
    return res.status(400).render('maketurn/approval', { p, validUntil: link.expires_at, list, jpeg: JPEG_DATA_URL, error, form: b, ...approvalTotal(p, chosenOptions) });
  }
  const insert = (q) => q(
    'INSERT INTO approval_responses (link_id, name, decision, comment, chosen_options, colour_choice) VALUES ($1,$2,$3,$4,$5,$6)',
    [link.id, name, b.decision, clip(b.comment, 4000), JSON.stringify(chosenOptions), colourChoice || null]
  );
  const binding = await mt.bindingFor(link.id);
  if (!binding) await insert((sql, params) => db.query(sql, params));
  else {
    await db.tx(async (c) => {  // a bound link also updates its turn's approval record
      await insert(txQuery(c));
      await mt.recordApprovalDecision(c, binding.company_id, binding.turn_id, link, { decision: b.decision, name, comment: clip(b.comment, 4000), at: new Date(), chosenOptions, colourChoice });
    });
  }
  if (binding) await tellManager(link, b.decision, name, clip(b.comment, 4000));
  res.render('maketurn/approval-thanks', { approved: b.decision === 'approved' });
}));

router.use(require('./mtPortfolio'));

router.use(mtBid.router);
module.exports = router;
module.exports.requireAppKey = requireAppKey;
