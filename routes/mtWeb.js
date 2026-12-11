// The MakeTurn manager web app, server rendered. Mounted at /app. Sign-in is the same emailed link or code as the
// phone (/api/mt/auth), and the page keeps the httpOnly mt_session cookie it sets. Every write goes through
// db/mt.js (applyRecords and putRecord), so the sync rules apply here as they do for a phone: roles, parents,
// last-write-wins, and one chosen bid per trade.
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const mt = require('../db/mt');
const accounts = require('../db/mtAccounts');
const email = require('../lib/email');
const fileStore = require('../lib/fileStore');
const { stableId } = require('../lib/stableId');
const authRoutes = require('./mtAuth');
const { requireMtSession, SESSION_MS } = require('../middleware/mtAuth');
const B = require('../lib/mtBoard');
const TS = require('../lib/turnStatus');
const RL = require('../lib/rateLearning');
const bids = require('../lib/mtBids');
const charts = require('../lib/mtCharts');
const H = require('../lib/mtView');
const credits = require('../lib/mtCredits');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ['walker', 'manager', 'regional', 'owner_viewer'];
const TABS = [['scope', 'Scope'], ['photos', 'Photos & damage'], ['finishes', 'Finishes'], ['budget', 'Budget'], ['bids', 'Bids'],
  ['owner', 'Owner approval'], ['completion', 'Completion check'], ['history', 'History']];
const SUBS = [['company', 'Company'], ['team', 'Team & roles'], ['rates', 'Rate card'], ['approvals', 'Approval rules'], ['finishes', 'Finish standards'],
  ['rules', 'Turn rules'], ['checklists', 'Checklists'], ['privacy', 'Photos & privacy'], ['integrations', 'Integrations']];
const DAMAGE = { scuff: 'Scuff', crack: 'Crack', hole: 'Hole', waterStain: 'Water stain', peeling: 'Peeling', baseboardDamage: 'Baseboard damage', other: 'Other' };

const MSG = {
  saved: 'Saved.', chosen: 'Bid chosen.', unchosen: 'Bid unchosen.', recorded: 'Approval recorded.', resent: 'The link was sent again.',
  assigned: 'Walker assigned.', unassigned: 'Walker removed from this turn.', invited: 'Invitation sent.', invitedNoEmail: 'They are on the team, but the email could not be sent. Ask them to sign in with that address.',
  removed: 'Removed from the team.', roleChanged: 'Role changed.', ownerAdded: 'Owner added.', contractorAdded: 'Contractor added.', contractorRemoved: 'Contractor removed.',
};
const ERR = {
  notSaved: 'That could not be saved. Please try again.', invalid: 'Please check the details and try again.',
  noLink: 'This turn has no link that can be sent again. Send it again from the phone.', noOwnerEmail: 'The owner has no email address on file.',
  emailFailed: 'The email could not be sent. Please try again.', lastRegional: 'A company needs at least one regional manager.',
  already: 'That person is already on the team.', notFound: 'That could not be found.',
};

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const clip = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const field = (b, k) => (typeof (b || {})[k] === 'string' ? b[k].trim() : '');
const iso = (d) => new Date(d).toISOString();
const validEmail = (v) => /^\S+@\S+\.\S+$/.test(v);

// ── Sign-in ─────────────────────────────────────────────────
// Sending a sign-in email, and what proves who you are, are the phone's own endpoints (routes/mtAuth.js).
// This page only collects the address and the code.
const startLimit = rateLimit({ windowMs: 3600 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('app/signin', { error: 'Too many sign-in emails. Please try again in an hour.', value: '' }) });

router.use((req, res, next) => {
  // Cookie forms only post from this site.
  const origin = req.get('Origin');
  if (req.method === 'POST' && origin && origin !== 'null') {
    let host = '';
    try { host = new URL(origin).host; } catch (e) { /* falls through to the refusal */ }
    if (host !== req.get('Host')) return res.status(403).send('Forbidden');
  }
  res.set('Cache-Control', 'no-store');
  next();
});

const LINK_USED = 'That sign-in link has been used or has expired. Enter your email for a new one, then use the link or the 6 digit code.';
router.get('/signin', (req, res) => res.render('app/signin', { error: req.query.e === 'link' ? LINK_USED : null, value: '' }));

router.post('/signin', startLimit, wrap(async (req, res) => {
  const addr = clip(req.body && req.body.email, 320).toLowerCase();
  if (!validEmail(addr)) return res.status(400).render('app/signin', { error: 'Please enter a valid email address.', value: addr });
  if (await accounts.signinCount(addr, new Date(Date.now() - 3600 * 1000)) >= 5) {
    return res.status(429).render('app/signin', { error: 'Too many sign-in emails for that address. Please try again in an hour.', value: addr });
  }
  try {
    await authRoutes.issueSignin(addr);
  } catch (err) {
    if (err.code !== 'EMAIL_NOT_CONFIGURED') console.error('MakeTurn web sign-in email failed');
    return res.status(503).render('app/signin', { error: 'We could not send the email just now. Please try again soon.', value: addr });
  }
  // The same page whether or not the address has an account.
  res.render('app/check-email', { addr });
}));

// ── Session, company and role ───────────────────────────────
// requireMtSession is the phone's own check. Its only failure is a 401, which a browser should see as the sign-in page.
const toSignin = (res) => ({ status: () => ({ json: () => res.redirect('/app/signin') }) });

function gate(req, res, next) {
  requireMtSession(req, toSignin(res), async (err) => {
    if (err) return next(err);
    try {
      const memberships = await accounts.membershipsOf(req.mtUser.id);
      const m = memberships.find((x) => x.companyId === (req.cookies || {}).mt_company) || memberships.find((x) => x.role !== 'walker') || memberships[0];
      if (!m) return notice(req, res, 403, 'You are not on a team yet', 'Ask the regional manager at your company to invite you, then sign in again.', memberships);
      if (m.role === 'walker') return notice(req, res, 403, 'MakeTurn on the web is for managers and owners', 'Walkers use the MakeTurn app on the phone.', memberships);
      req.companyId = m.companyId;
      req.role = m.role;
      req.web = { user: req.mtUser, company: { id: m.companyId, name: m.companyName }, role: m.role, ownerId: m.ownerId || null, memberships,
        isViewer: m.role === 'owner_viewer', isRegional: m.role === 'regional' };
      next();
    } catch (e) { next(e); }
  });
}

function notice(req, res, status, title, message, memberships) {
  const web = req.web || { user: req.mtUser, company: { name: '' }, role: '', memberships: memberships || [], isViewer: true, isRegional: false, bare: true };
  res.status(status).render('app/notice', { web, nav: '', title, message, msg: null, err: null, h: H });
}
const deny = (req, res) => notice(req, res, 403, 'That is not available for your role', 'Ask a regional manager if you need access.');
const staff = (req, res, next) => (req.web.isViewer ? deny(req, res) : next());
const regional = (req, res, next) => (req.web.isRegional ? next() : deny(req, res));

function page(req, res, view, nav, title, locals = {}) {
  const q = req.query || {};
  res.render('app/' + view, { h: H, web: req.web, nav, title, msg: MSG[q.m] || null, err: ERR[q.e] || null, ...locals });
}
const back = (res, url, key, isErr) => res.redirect(303, url + (url.includes('?') ? '&' : '?') + (isErr ? 'e=' : 'm=') + key);
const load = async (req) => B.build(await mt.listRecords(req.companyId), await mt.listPeople(req.companyId),
  { ownerId: req.web.ownerId, restrict: req.web.isViewer });

router.get('/', (req, res) => res.redirect('/app/board'));

router.get('/credits', gate, staff, wrap(async (req, res) => {
  if (!credits.enabled()) return notice(req, res, 503, 'Photo previews are unavailable', 'Please try again later.');
  page(req, res, 'credits', 'credits', 'Buy photo previews', { balance: await credits.balance(req.companyId), packs: Object.values(credits.PACKS) });
}));
router.get('/credits/:result', gate, staff, wrap(async (req, res) => {
  if (!credits.enabled()) return notice(req, res, 503, 'Photo previews are unavailable', 'Please try again later.');
  if (!['success', 'cancel'].includes(req.params.result)) return res.status(404).send('Not found');
  page(req, res, 'credits-result', 'credits', req.params.result === 'success' ? 'Checkout complete' : 'Checkout canceled',
    { result: req.params.result, balance: await credits.balance(req.companyId) });
}));

router.post('/signout', gate, wrap(async (req, res) => {
  await accounts.revokeSession(req.mtSessionId, new Date());
  res.clearCookie('mt_session');
  res.redirect('/app/signin');
}));

router.post('/company', gate, wrap(async (req, res) => {
  const id = field(req.body, 'companyId');
  if (req.web.memberships.some((m) => m.companyId === id)) {
    res.cookie('mt_company', id, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: SESSION_MS });
  }
  res.redirect('/app/board');
}));

// ── Writes ──────────────────────────────────────────────────
// The next updatedAt for a record: now, or just after the stored one, so a quick second edit is not "stale".
const stamp = (stored) => new Date(Math.max(Date.now(), stored ? new Date(stored).getTime() + 1 : 0)).toISOString();
// Applies records as this user, by the sync rules. Returns null when all applied, else the first result that did not.
// It passes the stored updatedAt as baseUpdatedAt, since the web has just read the copy it changes.
async function write(req, records) {
  const based = [];
  for (const r of records) {
    const stored = await mt.getRecord(null, req.companyId, r.id);
    based.push(stored ? { ...r, baseUpdatedAt: new Date(stored.updated_at).toISOString() } : r);
  }
  const results = await mt.applyRecords(req.companyId, req.mtUser, req.role, based);
  return results.find((r) => r.status !== 'applied') || null;
}

// Settings are one record for each scope. The form changes a copy of its values and the sync rules decide.
async function saveSettings(req, scope, scopeId, mutate) {
  const id = stableId('settings', scope, scopeId);
  const stored = await mt.getRecord(null, req.companyId, id);
  const values = stored && !stored.deleted_at ? JSON.parse(JSON.stringify(stored.data.values || {})) : {};
  const bad = mutate(values);
  if (bad) return bad;
  const failed = await write(req, [{ type: 'settings', id, parentId: null, updatedAt: stamp(stored && stored.updated_at), deletedAt: null, data: { scope, scopeId, values } }]);
  return failed ? 'notSaved' : null;
}

// Reads blank as "not set". Returns { error } for something that is not a number.
function number(text, { int = false } = {}) {
  if (text === '') return { value: null };
  const n = Number(text);
  return !Number.isFinite(n) || n < 0 || (int && !Number.isInteger(n)) ? { error: true } : { value: n };
}
// Fills values[key] from the form: blank clears it. kind is cents (typed in dollars), pct or int.
function applyNumbers(values, body, specs) {
  for (const [key, kind, name = key] of specs) {
    const r = number(field(body, name), { int: kind === 'int' });
    if (r.error) return 'invalid';
    if (r.value == null) delete values[key];
    else values[key] = kind === 'cents' ? Math.round(r.value * 100) : kind === 'pct' ? Math.round(r.value * 10) / 10 : r.value;
  }
  return null;
}

// ── Board ───────────────────────────────────────────────────
router.get('/board', gate, wrap(async (req, res) => {
  const M = await load(req);
  const all = M.board();
  const q = req.query;
  const f = { property: M.propById.has(q.property) ? q.property : '', stage: B.STAGES.some((s) => s.k === q.stage) ? q.stage : '',
    assignee: field(q, 'assignee'), stuck: q.stuck === '1' };
  const infos = all.filter((i) => (!f.property || i.property.id === f.property) && (!f.stage || B.STAGES[i.stage].k === f.stage)
    && (!f.assignee || (f.assignee === 'none' ? !i.assignee : i.assignee === f.assignee)) && (!f.stuck || i.stuck));
  const walkers = M.people.filter((p) => p.role === 'walker' && p.userId);
  page(req, res, 'board', 'board', 'Board', { M, all, infos, f, k: B.kpis(M, all), view: q.view === 'table' ? 'table' : 'board', walkers, nameOf: M.nameOf, noTurn: M.unitsWithoutTurn() });
}));

// ── Turn ────────────────────────────────────────────────────
async function turnPage(req, res, tab) {
  const M = await load(req);
  const turn = UUID.test(req.params.id) && M.turnById.get(req.params.id);
  if (!turn) return notice(req, res, 404, 'Turn not found', 'It may have been removed.');
  const info = M.info(turn);
  const extra = {};
  if (tab === 'bids') extra.blocks = bids.compare(info, await mt.bidLinksFor(req.companyId, turn.id), await mt.bidResponsesFor(req.companyId, turn.id));
  if (tab === 'owner') {
    const approvals = [...info.kids.approvals].sort((a, b) => Date.parse(b.data.sentAt) - Date.parse(a.data.sentAt));
    const latest = approvals[0] || null;
    const link = latest && latest.data.linkId ? info.kids.links.find((l) => l.id === latest.data.linkId) : null;
    const chosen = TS.chosen(info.kids.bids, turn);
    const settings = turn.data.settings || {};
    const limit = settings.approvalThresholdCents ?? M.valueFor(info.property.id, 'approvalThresholdCents', info.owner);
    Object.assign(extra, { approvals, latest, link, chosen, limit, ownerTotal: chosen.length ? TS.ownerTotalCents(chosen, settings) : null,
      canResend: !!(latest && link && link.data.url && !link.data.revokedAt && latest.data.decision !== 'approved') });
  }
  if (tab === 'history') extra.past = M.turnsOf(info.unit.id).map((t) => M.info(t));
  page(req, res, 'turn', 'board', `${info.property.data.name} ${info.unit.data.name}`, { M, info, tab, TABS, DAMAGE, TS, t: turn, p: info.property, u: info.unit, ...extra });
}
router.get('/turns/:id', gate, wrap((req, res) => turnPage(req, res, 'scope')));
router.get('/turns/:id/:tab', gate, wrap((req, res) => turnPage(req, res, TABS.some((t) => t[0] === req.params.tab) ? req.params.tab : 'scope')));

const turnOr404 = async (req, res) => {
  const M = await load(req);
  const turn = UUID.test(req.params.id) && M.turnById.get(req.params.id);
  if (!turn) { notice(req, res, 404, 'Turn not found', 'It may have been removed.'); return {}; }
  return { M, turn };
};

// Assigns a company walker to the turn, or clears it. The board filter and avatar use this over the derived walker.
router.post('/turns/:id/assignee', gate, staff, wrap(async (req, res) => {
  const { M, turn } = await turnOr404(req, res);
  if (!turn) return;
  const url = `/app/turns/${turn.id}`;
  const who = field(req.body, 'assigneeId').toLowerCase();
  if (who && !M.walkers.some((w) => w.userId === who)) return back(res, url, 'invalid', true);
  const data = { ...turn.data };
  data.assigneeId = who || null;
  const failed = await write(req, [{ type: 'turn', id: turn.id, parentId: turn.parentId, updatedAt: stamp(turn.updatedAt), deletedAt: null, data }]);
  back(res, url, failed ? 'notSaved' : who ? 'assigned' : 'unassigned', !!failed);
}));

// Chooses or unchooses a bid. The server keeps one chosen bid for each trade of the turn. The rates the bid implies
// are written as rate samples while it is chosen, as the phone does, and set aside when it is not.
router.post('/turns/:id/bids/:bidId/choose', gate, staff, wrap(async (req, res) => {
  const { M, turn } = await turnOr404(req, res);
  if (!turn) return;
  const k = M.kids(turn);
  const bid = k.bids.find((b) => b.id === req.params.bidId);
  const url = `/app/turns/${turn.id}/bids`;
  if (!bid) return back(res, url, 'notFound', true);
  const choose = field(req.body, 'chosen') === '1';
  const now = new Date().toISOString();
  const card = (turn.data.settings && turn.data.settings.rateCard) || M.companyValues.rateCard;
  const samples = (bidId) => k.samples.filter((s) => s.data.bidId === bidId);
  const sample = (r, patch) => ({ type: 'rateSample', id: r.id, parentId: turn.id, updatedAt: stamp(r.updatedAt), deletedAt: r.deletedAt, data: r.data, ...patch });

  const records = [{ type: 'bid', id: bid.id, parentId: turn.id, updatedAt: stamp(bid.updatedAt), deletedAt: null, data: { ...bid.data, chosen: choose } }];
  if (choose) {
    // The server unchooses the others of this trade. Their samples are set aside here.
    for (const other of k.bids) if (other.id !== bid.id && other.data.trade === bid.data.trade && other.data.chosen) {
      for (const s of samples(other.id)) if (!s.deletedAt) records.push(sample(s, { deletedAt: now }));
    }
    for (const [rateKey, rate] of Object.entries(RL.implied(bid.data, card))) {
      const id = stableId('sample', bid.id, rateKey);
      const stored = k.samples.find((s) => s.id === id);
      records.push({ type: 'rateSample', id, parentId: turn.id, updatedAt: stamp(stored && stored.updatedAt), deletedAt: null, data: { bidId: bid.id, rateKey, rate, at: now } });
    }
  } else {
    for (const s of samples(bid.id)) if (!s.deletedAt) records.push(sample(s, { deletedAt: now }));
  }
  if (await write(req, records)) return back(res, url, 'notSaved', true);
  back(res, url, choose ? 'chosen' : 'unchosen');
}));

// Writes down an owner's yes given outside the link, labelled "Recorded by <you>" with the date. An approval that was
// sent and is still waiting takes the answer; otherwise a new approval is made first. The decision itself is written
// with putRecord, as POST /api/mt/approvals/:id/record does, because a push cannot carry a decision.
const HOW = ['Phone call', 'Email reply', 'Text message', 'In person', 'Signed PDF'];
router.post('/turns/:id/approval/record', gate, staff, wrap(async (req, res) => {
  const { M, turn } = await turnOr404(req, res);
  if (!turn) return;
  const url = `/app/turns/${turn.id}/owner`;
  const who = clip(req.body && req.body.who), how = HOW.includes(field(req.body, 'how')) ? field(req.body, 'how') : HOW[1], note = clip(req.body && req.body.note, 1000);
  if (!who) return back(res, url, 'invalid', true);
  const k = M.kids(turn), info = M.info(turn);
  const latest = TS.latestApproval(k.approvals);
  if (latest && latest.data.decision === 'approved') return back(res, url, 'invalid', true);
  let id = latest && !latest.data.decision ? latest.id : null;
  if (!id) {
    const picked = TS.chosen(k.bids, turn);
    const totalCents = picked.length ? TS.ownerTotalCents(picked, turn.data.settings) : (turn.data.budget ? turn.data.budget.totalCents : 0);
    id = crypto.randomUUID();
    const failed = await write(req, [{ type: 'approval', id, parentId: turn.id, updatedAt: new Date().toISOString(), deletedAt: null, data: {
      channel: 'pdf', sentAt: new Date().toISOString(), sentBy: req.mtUser.id, totalCents, ...(turn.data.completionDate && { completionDate: turn.data.completionDate }),
      showMarkup: turn.data.showMarkup === true,
      summary: { property: info.property.data.name, unit: info.unit.data.name, rooms: [], bids: picked.map((b) => ({ trade: b.data.trade, bidder: b.data.bidder, total: Math.round(b.data.totalCents / 100) })),
        ...(totalCents > 0 && { total: Math.round(totalCents / 100) }), images: [] } } }]);
    if (failed) return back(res, url, 'notSaved', true);
  }
  const stored = await mt.getRecord(null, req.companyId, id);
  const data = { ...stored.data, decision: 'approved', decidedAt: new Date().toISOString(), decidedByName: req.mtUser.name || req.mtUser.email, decidedVia: 'recorded',
    comment: [`Approved by ${who} (${how.toLowerCase()}).`, note].filter(Boolean).join(' ') };
  await mt.putRecord(null, req.companyId, { id, type: 'approval', parentId: stored.parent_id, data, updatedAt: stamp(stored.updated_at), updatedBy: req.mtUser.id, deletedAt: null });
  back(res, url, 'recorded');
}));

// Emails the owner the link that was already sent. The link itself is made on the phone and kept in its link record.
router.post('/turns/:id/approval/resend', gate, staff, wrap(async (req, res) => {
  const { M, turn } = await turnOr404(req, res);
  if (!turn) return;
  const url = `/app/turns/${turn.id}/owner`;
  const info = M.info(turn);
  const latest = TS.latestApproval(info.kids.approvals);
  const link = latest && latest.data.linkId ? info.kids.links.find((l) => l.id === latest.data.linkId) : null;
  if (!link || !link.data.url || link.data.revokedAt || latest.data.decision === 'approved') return back(res, url, 'noLink', true);
  const to = info.owner && info.owner.data.email;
  if (!to) return back(res, url, 'noOwnerEmail', true);
  try {
    await email.sendEmail({ to, subject: `Approval needed: ${info.property.data.name} ${info.unit.data.name}`, text: [
      `${req.mtUser.name || req.mtUser.email} asked you to look at this turnover again.`, '', `Open it here: ${link.data.url}`, '',
      `If you did not expect this, you can ignore it.`].join('\n') });
  } catch (err) {
    console.error('MakeTurn approval resend failed');
    return back(res, url, 'emailFailed', true);
  }
  back(res, url, 'resent');
}));

// ── Photos ──────────────────────────────────────────────────
// A browser cannot send the X-Company-Id header an <img> would need, so photos come through here.
router.get('/files/:id', gate, wrap(async (req, res) => {
  const id = req.params.id;
  const file = UUID.test(id) && await mt.getFile(null, req.companyId, id);
  if (!file || !file.completed_at || !/^image\/(jpeg|png|webp)$/.test(file.content_type)) return res.status(404).send('Not found');
  if (req.web.isViewer) {
    const M = await load(req);
    if (!M.records.some((r) => r.id === id && r.type === 'photo' && !r.deletedAt)) return res.status(404).send('Not found');
  }
  res.set({ 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
  res.type(file.content_type).send(await fileStore.read(req.companyId, file.id));
}));

// ── Properties ──────────────────────────────────────────────
router.get('/properties', gate, wrap(async (req, res) => {
  const M = await load(req);
  const rows = M.properties.map((p) => {
    const units = M.unitsOf(p.id);
    return { p, owner: p.data.ownerId ? M.ownerById.get(p.data.ownerId) : null, units: units.length, plans: M.floorPlans.filter((f) => f.parentId === p.id).length,
      open: units.map((u) => M.currentTurn(u.id)).filter((t) => t && M.info(t).status !== 'done').length };
  });
  page(req, res, 'properties', 'properties', 'Properties', { rows });
}));

router.get('/properties/:id', gate, wrap(async (req, res) => {
  const M = await load(req);
  const p = UUID.test(req.params.id) && M.propById.get(req.params.id);
  if (!p) return notice(req, res, 404, 'Property not found', 'It may have been removed.');
  const owner = p.data.ownerId ? M.ownerById.get(p.data.ownerId) : null;
  const plans = M.floorPlans.filter((f) => f.parentId === p.id);
  const units = M.unitsOf(p.id).map((u) => {
    const turn = M.currentTurn(u.id);
    const done = M.turnsOf(u.id).filter((t) => t.data.doneAt).map((t) => t.data.doneAt).sort().pop() || null;
    return { u, plan: plans.find((f) => f.id === u.data.floorPlanId) || null, info: turn ? M.info(turn) : null, lastDone: done };
  });
  const own = (M.propertySettings.get(p.id) || { data: { values: {} } }).data.values || {};
  page(req, res, 'property', 'properties', p.data.name, { M, p, owner, plans, units, own, company: M.companyValues });
}));

// A property can set its own approval limit and bid rules. Blank means "use the company setting".
router.post('/properties/:id/settings', gate, staff, wrap(async (req, res) => {
  const M = await load(req);
  const p = UUID.test(req.params.id) && M.propById.get(req.params.id);
  if (!p) return notice(req, res, 404, 'Property not found', 'It may have been removed.');
  const bad = await saveSettings(req, 'property', p.id, (v) => applyNumbers(v, req.body, [['approvalThresholdCents', 'cents'], ['bidsRequiredAboveCents', 'cents'],
    ['bidsRequiredCount', 'int'], ['bidDeadlineDays', 'int']]));
  back(res, `/app/properties/${p.id}`, bad || 'saved', !!bad);
}));

// ── Contractors ─────────────────────────────────────────────
router.get('/contractors', gate, staff, wrap(async (req, res) => {
  const M = await load(req);
  const vendors = M.companyValues.vendors || [];
  const allBids = M.turns.flatMap((t) => M.kids(t).bids.map((b) => ({ turn: t, b })));
  const rows = vendors.map((v) => {
    const mine = allBids.filter(({ b }) => b.data.vendorId === v.id || (v.email && b.data.email && b.data.email.toLowerCase() === v.email.toLowerCase()));
    const gaps = mine.map(({ turn, b }) => bids.vsCard(turn, b.data)).filter(Boolean).map((x) => x.diff / x.base * 100);
    return { v, submitted: mine.length, won: mine.filter(({ b }) => b.data.chosen).length,
      vs: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length * 10) / 10 : null,
      days: v.insuranceExpires ? Math.round((Date.parse(v.insuranceExpires) - Date.now()) / 86400000) : null };
  });
  const trade = ['painting', 'flooring'].includes(req.query.trade) ? req.query.trade : '';
  page(req, res, 'contractors', 'contractors', 'Contractors', { rows: rows.filter((r) => !trade || r.v.trade === trade), trade, total: rows.length });
}));

router.post('/contractors', gate, staff, regional, wrap(async (req, res) => {
  const b = req.body || {};
  const name = clip(b.name), trade = field(b, 'trade'), mail = clip(b.email, 320).toLowerCase(), until = field(b, 'insuranceExpires');
  if (!name || !['painting', 'flooring'].includes(trade) || (mail && !validEmail(mail)) || (until && !/^\d{4}-\d{2}-\d{2}$/.test(until))) return back(res, '/app/contractors', 'invalid', true);
  const bad = await saveSettings(req, 'company', req.companyId, (v) => {
    v.vendors = [...(v.vendors || []), { id: crypto.randomUUID(), name, trade, ...(mail && { email: mail }), ...(clip(b.phone, 40) && { phone: clip(b.phone, 40) }),
      ...(until && { insuranceExpires: new Date(until + 'T00:00:00.000Z').toISOString() }) }];
  });
  back(res, '/app/contractors', bad || 'contractorAdded', !!bad);
}));

router.post('/contractors/:id/remove', gate, staff, regional, wrap(async (req, res) => {
  const bad = await saveSettings(req, 'company', req.companyId, (v) => { v.vendors = (v.vendors || []).filter((x) => x.id !== req.params.id); });
  back(res, '/app/contractors', bad || 'contractorRemoved', !!bad);
}));

// ── Owners ──────────────────────────────────────────────────
router.get('/owners', gate, staff, wrap(async (req, res) => {
  const M = await load(req);
  const waiting = M.board().filter((i) => i.status === 'sentToOwner');
  page(req, res, 'owners', 'owners', 'Owners', { M, waiting, company: M.companyValues });
}));

router.post('/owners', gate, staff, wrap(async (req, res) => {
  const b = req.body || {};
  const name = clip(b.name), mail = clip(b.email, 320).toLowerCase();
  if (!name || (mail && !validEmail(mail))) return back(res, '/app/owners', 'invalid', true);
  const failed = await write(req, [{ type: 'owner', id: crypto.randomUUID(), parentId: null, updatedAt: new Date().toISOString(), deletedAt: null,
    data: { name, ...(mail && { email: mail }), ...(clip(b.phone, 40) && { phone: clip(b.phone, 40) }) } }]);
  back(res, '/app/owners', failed ? 'notSaved' : 'ownerAdded', !!failed);
}));

router.post('/owners/:id', gate, staff, wrap(async (req, res) => {
  const M = await load(req);
  const owner = UUID.test(req.params.id) && M.ownerById.get(req.params.id);
  const limit = number(field(req.body, 'limit'));
  if (!owner || limit.error) return back(res, '/app/owners', 'invalid', true);
  const data = { ...owner.data };
  if (limit.value == null) delete data.approvalThresholdCents; else data.approvalThresholdCents = Math.round(limit.value * 100);
  const failed = await write(req, [{ type: 'owner', id: owner.id, parentId: null, updatedAt: stamp(owner.updatedAt), deletedAt: null, data }]);
  back(res, '/app/owners', failed ? 'notSaved' : 'saved', !!failed);
}));

// ── Reports ─────────────────────────────────────────────────
router.get('/reports', gate, staff, wrap(async (req, res) => {
  const M = await load(req);
  const period = req.query.period === '365' ? 365 : 90;
  const stages = B.stageDays(M, period), costs = B.costByProperty(M, period);
  page(req, res, 'reports', 'reports', 'Reports', { period, charts, stageChart: stages.length ? charts.stageBars(stages) : '', costChart: costs.length ? charts.costBars(costs) : '',
    learned: B.learnedVsCard(M), learnedOn: M.companyValues.learnedRates === true });
}));

// ── Settings ────────────────────────────────────────────────
router.get('/settings', gate, staff, (req, res) => res.redirect('/app/settings/company'));

router.get('/settings/:sub', gate, staff, wrap(async (req, res) => {
  const sub = req.params.sub;
  if (!SUBS.some((s) => s[0] === sub)) return res.redirect('/app/settings/company');
  const M = await load(req);
  page(req, res, 'settings', 'settings', 'Settings', { M, SUBS, sub, v: M.companyValues, canEdit: req.web.isRegional, RL, ROLES, DAMAGE, company: req.web.company });
}));

// Each form changes the company's settings record.
const FORMS = {
  company(v, b) {
    const name = clip(b.displayName);
    v.branding = { ...(v.branding || {}) };
    if (name) v.branding.displayName = name; else delete v.branding.displayName;
    if (!Object.keys(v.branding).length) delete v.branding;
  },
  rates(v, b) {
    let card = v.rateCard || {};
    for (const k of RL.RATE_KEYS) {
      const r = number(field(b, 'rate_' + k.id.replace('.', '_')));
      if (r.error) return 'invalid';
      card = RL.withRate(card, k.id, r.value);
    }
    if (Object.keys(card).length) v.rateCard = card; else delete v.rateCard;
    v.learnedRates = b.learnedRates === 'on';
    return applyNumbers(v, b, [['markupPercent', 'pct'], ['taxPercent', 'pct']]);
  },
  approvals: (v, b) => applyNumbers(v, b, [['approvalThresholdCents', 'cents'], ['bidsRequiredAboveCents', 'cents'], ['bidsRequiredCount', 'int'], ['bidDeadlineDays', 'int']]),
  finishes(v, b) {
    const byClass = {};
    for (const c of ['A', 'B', 'C', 'any']) {
      const [packageId, tier] = field(b, 'std_' + c).split('|');
      if (packageId && ['budget', 'standard', 'upgrade'].includes(tier) && (v.finishStandards.packages || []).some((p) => p.id === packageId)) byClass[c] = { packageId, tier };
    }
    v.finishStandards = { ...v.finishStandards, byClass };
  },
  rules(v, b) {
    const stuck = applyNumbers(v, b, [['stuckAfterDays', 'int']]);
    if (stuck) return stuck;
    const rules = { ...(v.turnRules || {}) };
    const bad = applyNumbers(rules, b, [['repaintAfterYears', 'int'], ['repaintAfterTenancyMonths', 'int'], ['carpetMaxAgeYears', 'int']]);
    if (bad) return bad;
    const kinds = [].concat(b.kinds || []).filter((k) => DAMAGE[k]);
    if (kinds.length || rules.tenantChargeKinds) rules.tenantChargeKinds = kinds;
    if (Object.keys(rules).length) v.turnRules = rules; else delete v.turnRules;
  },
  checklists(v, b) {
    const c = { items: [], requiredPhotos: [], ...(v.checklist || {}) };
    const text = clip(b.text), a = field(b, 'action');
    if (a === 'addItem' && text) c.items = [...c.items, { id: crypto.randomUUID(), title: text, ...(['painting', 'flooring'].includes(b.trade) && { trade: b.trade }) }];
    else if (a === 'addPhoto' && text) c.requiredPhotos = [...c.requiredPhotos, { id: crypto.randomUUID(), caption: text }];
    else if (a === 'removeItem') c.items = c.items.filter((x) => x.id !== b.id);
    else if (a === 'removePhoto') c.requiredPhotos = c.requiredPhotos.filter((x) => x.id !== b.id);
    else return 'invalid';
    v.checklist = c;
  },
  integrations(v, b) {
    if (!['none', 'csv'].includes(b.pms)) return 'invalid';
    v.pms = { kind: b.pms };
  },
};
FORMS.privacy = function (v, b, req) {
  const photos = { ...(v.photos || {}) };
  if (b.consent === 'on') photos.consent = photos.consent || { policyVersion: 'draft', acceptedAt: new Date().toISOString(), acceptedBy: req.mtUser.id };
  else delete photos.consent;
  const days = number(field(b, 'retentionDays'), { int: true });
  if (days.error) return 'invalid';
  if (days.value == null) delete photos.retentionDays; else photos.retentionDays = days.value;
  if (Object.keys(photos).length) v.photos = photos; else delete v.photos;
};

router.post('/settings/team/invite', gate, staff, regional, wrap(async (req, res) => {
  const b = req.body || {};
  const addr = clip(b.email, 320).toLowerCase(), role = field(b, 'role');
  const M = await load(req);
  const ownerId = role === 'owner_viewer' ? field(b, 'ownerId') : null;
  const url = '/app/settings/team';
  if (!validEmail(addr) || !ROLES.includes(role) || (role === 'owner_viewer' && !M.ownerById.has(ownerId))) return back(res, url, 'invalid', true);
  const existing = await mt.getMemberByEmail(req.companyId, addr);
  if (existing && !existing.deleted_at) return back(res, url, 'already', true);
  const m = { id: crypto.randomUUID(), email: addr, role, ownerId, status: 'invited', actorId: req.mtUser.id };
  if (existing) await mt.reviveMember(req.companyId, existing.id, m); else await mt.addMember(null, req.companyId, m);
  let emailed = true;
  try { await authRoutes.issueSignin(addr); } catch (err) { emailed = false; console.error('MakeTurn invite email failed'); }
  back(res, url, emailed ? 'invited' : 'invitedNoEmail');
}));

router.post('/settings/team/:id', gate, staff, regional, wrap(async (req, res) => {
  const url = '/app/settings/team';
  const m = UUID.test(req.params.id) && await mt.getMember(req.companyId, req.params.id);
  const removing = field(req.body, 'remove') === '1';
  const role = removing || !req.body.role ? (m && m.role) : field(req.body, 'role');
  if (!m || !ROLES.includes(role) || ((role === 'owner_viewer') !== (m.role === 'owner_viewer'))) return back(res, url, 'invalid', true);
  if (m.role === 'regional' && m.status === 'active' && (removing || role !== 'regional') && await mt.countRegionals(req.companyId) <= 1) return back(res, url, 'lastRegional', true);
  await mt.updateMember(req.companyId, m.id, { role, deleted: removing, actorId: req.mtUser.id });
  back(res, url, removing ? 'removed' : 'roleChanged');
}));

router.post('/settings/:sub', gate, staff, regional, wrap(async (req, res) => {
  const sub = req.params.sub;
  if (!FORMS[sub]) return res.redirect('/app/settings/company');
  const url = '/app/settings/' + sub;
  const bad = await saveSettings(req, 'company', req.companyId, (v) => {
    if (sub === 'finishes') v.finishStandards = v.finishStandards || { packages: [] };
    return FORMS[sub](v, req.body || {}, req);
  });
  back(res, url, bad || 'saved', !!bad);
}));

// ── CSV unit import ─────────────────────────────────────────
// routes/mtImport.js: /preview shows the guessed mapping, and a post to the root saves.
router.use('/import/units', gate, staff, require('./mtImport'));

// ── Brochure templates ──────────────────────────────────────
// routes/brochure.js: sample brochures for each template.
router.use('/brochure', gate, staff, require('./brochure'));

// ── Saved brochures ─────────────────────────────────────────
// routes/brochureWeb.js: the list, the editor and the print page. The edits go through /api/brochure.
router.use('/brochures', gate, staff, require('./brochureWeb'));

module.exports = router;
