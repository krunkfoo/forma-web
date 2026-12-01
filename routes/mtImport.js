// CSV unit import for the manager web app. Mounted by routes/mtWeb.js at /app/import/units behind its session, role
// and same-site checks, so req.companyId, req.role and req.mtUser are already set and a walker or owner viewer never
// gets here. POST /preview reads the file and answers with the guessed column mapping and the first 10 rows (nothing is
// saved). POST / reads the file again with the chosen mapping and saves. The file is held in memory (5 MB at most).
const express = require('express');
const multer = require('multer');
const csv = require('../lib/csvUnits');
const { importUnits } = require('../db/mtImport');

const router = express.Router();
const ImportError = csv.ImportError;
const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: csv.MAX_BYTES, files: 1 } }).single('file');

function file(req, res, next) {
  receive(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') return next(new ImportError(413, 'too_large', 'That file is over 5 MB. Split it into smaller files and import them one at a time.'));
    if (err) return next(new ImportError(400, 'bad_upload', 'The upload could not be read. Please try again.'));
    if (!req.file) return next(new ImportError(400, 'no_file', 'Choose a CSV file to import.'));
    next();
  });
}
const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

router.post('/preview', file, wrap((req, res) => {
  const { headers, rows } = csv.parseCsv(req.file);
  res.json({ headers, mapping: csv.detectMapping(headers), fields: csv.FIELDS, rows: rows.slice(0, csv.PREVIEW_ROWS), total: rows.length });
}));

router.post('/', file, wrap(async (req, res) => {
  const { headers, rows } = csv.parseCsv(req.file);
  let raw = csv.detectMapping(headers);
  if (typeof (req.body || {}).mapping === 'string') {
    try { raw = JSON.parse(req.body.mapping); } catch (e) { raw = null; }
  }
  const { units, invalid } = csv.toUnits(rows, csv.checkMapping(raw, headers.length));
  res.json(await importUnits(req.companyId, req.mtUser, req.role, units, invalid));
}));

router.use((err, req, res, next) => {
  if (err instanceof ImportError) return res.status(err.status).json({ error: err.code, message: err.message });
  next(err);
});

module.exports = router;
