// Brochure templates for the manager web app. Mounted by routes/mtWeb.js at /app/brochure behind its session, role and
// same-site checks. GET /sample/:template renders the built-in sample for that template (add ?draft=1 to see the
// "Add ..." prompts). The page is plain html at its print size, so the browser's Save as PDF is the export.
const express = require('express');
const { renderBrochure } = require('../lib/brochure/render');
const { TEMPLATES } = require('../lib/brochure/schema');
const samples = require('../lib/brochure/samples');

const router = express.Router();

router.get('/sample/:template', (req, res) => {
  const { template } = req.params;
  if (!TEMPLATES.includes(template)) return res.status(404).send('Not found');
  res.type('html').send(renderBrochure(samples.forTemplate(template), { draft: req.query.draft === '1' }));
});

module.exports = router;
