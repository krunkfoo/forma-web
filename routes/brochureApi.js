// Brochure API, mounted at /api/brochure. The phone and the web editor both use it.
//   POST /compose          stateless: { facts, instruction } -> { doc, changes, questions }
//   POST /render           { doc } -> the brochure as one self-contained html page (for the phone's web view)
//   GET|PUT /:id           the saved brochure of the caller's company (PUT makes it if the id is new)
//   POST /:id/compose      runs compose on the saved doc, saves the result and adds to its history
// The saved routes need X-Company-Id like the other mt data routes. app.locals.brochure can replace the Claude
// client and validate (the tests do).
const express = require('express');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const store = require('../db/brochures');
const S = require('../lib/brochure/schema');
const { compose } = require('../lib/brochure/compose');
const { renderBrochure } = require('../lib/brochure/render');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const idOf = (req) => (UUID.test(req.params.id) ? req.params.id.toLowerCase() : null);
const instructionOf = (req) => (typeof (req.body || {}).instruction === 'string' ? req.body.instruction.trim().slice(0, 2000) : '');
const validate = (doc) => { const v = S.validate(doc); return v.ok ? { ok: true, errors: [], doc: S.normalise(doc) } : v; };

// The Claude client, or null when there is no key.
function settings(req) {
  const cfg = req.app.locals.brochure || {};
  let client = cfg.client;
  if (!client && process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return client && { client, validate: cfg.validate || validate };
}

const member = [requireMtSession, requireMember()];

router.post('/compose', requireMtSession, wrap(async (req, res) => {
  const instruction = instructionOf(req);
  if (!isObj((req.body || {}).facts) || !instruction) return res.status(400).json({ error: 'facts and instruction are required' });
  const cfg = settings(req);
  if (!cfg) return res.status(503).json({ error: 'AI not configured' });
  const r = await compose({ ...cfg, facts: req.body.facts, instruction });
  if (r.status !== 200) return res.status(r.status).json({ errors: r.errors });
  res.json({ doc: r.doc, changes: r.changes, questions: r.questions });
}));

router.post('/render', requireMtSession, (req, res) => {
  const doc = (req.body || {}).doc;
  if (!isObj(doc)) return res.status(400).json({ error: 'doc is required' });
  let html;
  try {
    html = renderBrochure(doc);
  } catch (err) {
    if (err instanceof S.BrochureError) return res.status(422).json({ errors: err.errors });
    throw err;
  }
  res.type('html').send(html);
});

router.get('/:id', ...member, wrap(async (req, res) => {
  const id = idOf(req);
  const row = id && await store.getBrochure(req.companyId, id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json({ doc: row.doc, history: row.history, updatedAt: new Date(row.updated_at).toISOString() });
}));

router.put('/:id', ...member, wrap(async (req, res) => {
  const id = idOf(req);
  if (!id) return res.status(404).json({ error: 'not_found' });
  const v = validate((req.body || {}).doc);
  if (!v.ok) return res.status(422).json({ errors: v.errors });
  if (!await store.saveBrochure(req.companyId, id, v.doc, req.mtUser.id)) return res.status(404).json({ error: 'not_found' });
  res.json({ doc: v.doc });
}));

router.post('/:id/compose', ...member, wrap(async (req, res) => {
  const id = idOf(req);
  const instruction = instructionOf(req);
  if (!instruction) return res.status(400).json({ error: 'instruction is required' });
  const row = id && await store.getBrochure(req.companyId, id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const cfg = settings(req);
  if (!cfg) return res.status(503).json({ error: 'AI not configured' });
  const r = await compose({ ...cfg, facts: row.doc, instruction });
  if (r.status !== 200) return res.status(r.status).json({ errors: r.errors });
  const history = [...row.history, { instruction, changes: r.changes, at: new Date().toISOString() }];
  await store.saveBrochure(req.companyId, id, r.doc, req.mtUser.id, history);
  res.json({ doc: r.doc, changes: r.changes, questions: r.questions });
}));

module.exports = router;
