// CSV unit import, the parts that need no database: read the file, guess which column is which, and turn rows into
// units. The header guesses are written for AppFolio, Buildium and Rentvine style unit or rent roll exports. They are
// ASSUMED names (the real exports were not available), so a manager can always pick another column in the preview.
const { parse } = require('csv-parse/sync');

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const PREVIEW_ROWS = 10;

// address and unit are required. Order matters for detection: each column goes to the first field that claims it.
const FIELDS = [
  { key: 'property', label: 'Property name' },
  { key: 'address', label: 'Address', required: true },
  { key: 'unit', label: 'Unit', required: true },
  { key: 'beds', label: 'Beds' },
  { key: 'baths', label: 'Baths' },
  { key: 'sqft', label: 'Sq ft' },
  { key: 'status', label: 'Status or vacant' },
  { key: 'moveOut', label: 'Move-out date' },
];
// Matched against the header in lower case with punctuation turned into single spaces ("Move-out" is "move out").
const RULES = [
  ['address', /address|street/, /e mail|email/],
  ['unit', /^(unit|apt|apartment|suite)( (number|no|name|label|id))?$/],
  ['moveOut', /move out|vacate/],
  ['status', /status|vacant|vacancy|occupan/],
  ['property', /^(property|building|community)( name)?$/],
  ['beds', /bed|^br$|^bd$/],
  ['baths', /bath|^ba$/],
  ['sqft', /sq ?ft|sq feet|square|^size|^area/],
];

class ImportError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const words = (v) => clean(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// What "the same" means for dedupe: an address ignores case, spacing and punctuation; a unit label ignores case and spacing.
const addrKey = words;
const unitKey = (v) => clean(v).toLowerCase();

// Reads an uploaded file ({ originalname, buffer }) into its header row and data rows.
function parseCsv(file) {
  if (file.buffer.length > MAX_BYTES) throw new ImportError(413, 'too_large', 'That file is over 5 MB. Split it into smaller files and import them one at a time.');
  if (!/\.csv$/i.test(file.originalname || '') || file.buffer.includes(0)) {
    throw new ImportError(415, 'wrong_type', 'That is not a CSV file. Export your units as a .csv file (in Excel, use Save As and choose CSV) and try again.');
  }
  let all;
  try {
    all = parse(file.buffer.toString('utf8'), { bom: true, trim: true, skip_empty_lines: true, skip_records_with_empty_values: true, relax_column_count: true });
  } catch (err) {
    throw new ImportError(400, 'unreadable', `We could not read that file as CSV (${err.message}). Check that it is a plain CSV export.`);
  }
  if (all.length < 2) throw new ImportError(400, 'no_rows', 'That file has no rows to import. The first row should be the column names, then one row for each unit.');
  if (all.length - 1 > MAX_ROWS) throw new ImportError(413, 'too_many_rows', `That file has ${(all.length - 1).toLocaleString('en-US')} rows. The limit is 5,000. Split it into smaller files.`);
  return { headers: all[0], rows: all.slice(1) };
}

// { property: 0, address: 1, ... }: the column index for each field, or null when no header looks right.
function detectMapping(headers) {
  const names = headers.map(words);
  const used = new Set();
  const mapping = Object.fromEntries(FIELDS.map((f) => [f.key, null]));
  for (const [key, want, not] of RULES) {
    const i = names.findIndex((n, idx) => !used.has(idx) && want.test(n) && !(not && not.test(n)));
    if (i >= 0) { mapping[key] = i; used.add(i); }
  }
  return mapping;
}

// A mapping that came from the browser, checked against the file. Returns only the known fields.
function checkMapping(raw, width) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new ImportError(400, 'bad_mapping', 'The column mapping was not understood. Please choose the columns again.');
  const mapping = {};
  for (const f of FIELDS) {
    const v = raw[f.key];
    if (v != null && !(Number.isInteger(v) && v >= 0 && v < width)) throw new ImportError(400, 'bad_mapping', 'The column mapping was not understood. Please choose the columns again.');
    mapping[f.key] = v == null ? null : v;
  }
  const missing = FIELDS.filter((f) => f.required && mapping[f.key] == null).map((f) => f.label.toLowerCase());
  if (missing.length) {
    const what = missing.length > 1 ? `the ${missing.join(' and ')} columns` : `the ${missing[0]} column`;
    throw new ImportError(400, 'missing_columns', `We could not find ${what}. Choose ${missing.length > 1 ? 'them' : 'it'} in the column mapping, or add ${missing.length > 1 ? 'them' : 'it'} to the file and try again.`);
  }
  return mapping;
}

// "3/15/2026", "03/15/26" or "2026-03-15" as an ISO time at midnight UTC. Anything else is left blank.
function parseDate(text) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(text) || /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (!m) return null;
  const iso = m[1].length === 4;
  const year = iso ? +m[1] : +m[3] + (m[3].length === 2 ? 2000 : 0), month = iso ? +m[2] : +m[1], day = iso ? +m[3] : +m[2];
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString() : null;
}

// Rows into units. A row with no address or no unit is counted in `invalid` and left out.
function toUnits(rows, mapping) {
  const cell = (r, key) => (mapping[key] == null ? '' : clean(r[mapping[key]]));
  const units = [];
  let invalid = 0;
  for (const r of rows) {
    const address = cell(r, 'address').slice(0, 300), unit = cell(r, 'unit').slice(0, 100);
    if (!addrKey(address) || !unit) { invalid++; continue; }
    const beds = cell(r, 'beds'), baths = cell(r, 'baths');
    units.push({
      address, addrKey: addrKey(address), unit, unitKey: unitKey(unit),
      property: cell(r, 'property').slice(0, 200) || address,
      beds: /^\d{1,2}$/.test(beds) ? Number(beds) : /^studio$/i.test(beds) ? 0 : null,
      baths: /^\d{1,2}(\.\d+)?$/.test(baths) ? Number(baths) : null,
      moveOutAt: parseDate(cell(r, 'moveOut')),
    });
  }
  return { units, invalid };
}

module.exports = { FIELDS, MAX_BYTES, MAX_ROWS, PREVIEW_ROWS, ImportError, addrKey, unitKey, parseCsv, detectMapping, checkMapping, toUnits };
