// Saved brochures in the manager web app. Mounted by routes/mtWeb.js at /app/brochures behind its session, role and
// company checks. The page edits through /api/brochure (the same routes as the phone); /print is the brochure itself,
// which the preview shows and which Save as PDF prints (with ?print=1 the print dialog opens by itself).
const express = require('express');
const store = require('../db/brochures');
const { renderBrochure } = require('../lib/brochure/render');
const { TEMPLATES } = require('../lib/brochure/schema');
const H = require('../lib/mtView');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

const show = (req, res, view, title, locals) => res.render('app/' + view, { h: H, web: req.web, nav: 'brochures', title, msg: null, err: null, ...locals });
const missing = (req, res) => res.status(404).render('app/notice', { h: H, web: req.web, nav: '', title: 'Brochure not found', message: 'It may have been removed.', msg: null, err: null });
const find = (req) => (UUID.test(req.params.id) ? store.getBrochure(req.companyId, req.params.id.toLowerCase()) : null);

router.get('/', wrap(async (req, res) => {
  show(req, res, 'brochures', 'Brochures', { rows: await store.listBrochures(req.companyId) });
}));

router.get('/:id', wrap(async (req, res) => {
  const row = await find(req);
  if (!row) return missing(req, res);
  show(req, res, 'brochure', row.doc.property.address, { id: row.id, doc: row.doc, history: row.history, templates: TEMPLATES });
}));

router.get('/:id/print', wrap(async (req, res) => {
  const row = await find(req);
  if (!row) return missing(req, res);
  const html = renderBrochure(row.doc);
  res.type('html').send(req.query.print === '1' ? html.replace('</body>', '<script>window.onload = function () { window.print(); };</script></body>') : html);
}));

module.exports = router;
