const express = require('express');
const cookieParser = require('cookie-parser');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const email = require('../lib/email');
const { requireAppKey } = require('./maketurn');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const { sanitizeScan } = require('../lib/share/scan');
const { slugFromAddress, headlineFromAddress, sanitizeListing, jsonLd, suffix, states } = require('../lib/share/listing');
const { png: qrPng, floorPlanPng } = require('../lib/share/qr');
const furniture = require('../public/share/furniture.json');

const router = express.Router();
router.use(cookieParser());
const parse = express.json({ limit: '35mb' });
const session = [requireAppKey, requireMtSession, requireMember()];
const emailLimit = rateLimit({ windowMs: 3600000, limit: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => req.mtUser.id, message: { error: 'rate_limited' } });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const validId = (id) => /^[A-Za-z0-9_-]{22,64}$/.test(id);
const missing = (res, status) => res.status(status).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }).render('share/missing', { gone: status === 410 });
const notFound = (res) => missing(res, 404);
const gone = (res) => missing(res, 410);
const data = v => typeof v === 'string' ? JSON.parse(v) : v;
const safeJson = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
async function unpublish(share) {
  await db.query('INSERT INTO mt_listing_tombstones (slug_hash) VALUES ($1) ON CONFLICT (slug_hash) DO NOTHING', [crypto.createHash('sha256').update(share.slug).digest('hex')]);
  await db.query('DELETE FROM mt_shares WHERE id=$1', [share.id]);
}
function expired(share) {
  if (!['Rented', 'Sold'].includes(data(share.listing)?.status) || !share.status_changed_at) return false;
  return Date.now() >= new Date(share.status_changed_at).getTime() + Number(share.unpublish_after_days ?? 30) * 86400000;
}
async function sweep() {
  const { rows } = await db.query('SELECT id, slug, listing, status_changed_at, unpublish_after_days FROM mt_shares WHERE slug IS NOT NULL');
  for (const share of rows) if (expired(share)) await unpublish(share);
}
if (!process.env.NODE_TEST_CONTEXT) {
  const startupSweep = setTimeout(async function run() {
    try { await sweep(); }
    catch (err) {
      if (err.code === '42P01' || /relation .*mt_shares.* does not exist/i.test(err.message)) setTimeout(run, 1000).unref();
      else console.error('Listing sweep failed:', err);
    }
  }, 1000);
  startupSweep.unref();
  const hourlySweep = setInterval(() => sweep().catch(err => console.error('Listing sweep failed:', err)), 3600000);
  hourlySweep.unref();
}

router.post('/api/mt/shares', parse, ...session, wrap(async (req, res) => {
  const b = req.body || {};
  if (!['workList', 'brochure', 'redesign', 'floorPlan', 'listing'].includes(b.kind)
      || !Number.isSafeInteger(b.version) || b.version <= 0
      || typeof b.title !== 'string' || !b.title.trim() || b.title.length > 200
      || (b.address != null && (typeof b.address !== 'string' || b.address.length > 300))
      || b.consentAccepted !== true) return res.status(400).json({ error: 'invalid_share' });
  let scan;
  try { scan = sanitizeScan(b.scan); }
  catch (err) { return res.status(err.message === 'scan_too_large' ? 413 : 400).json({ error: err.message }); }
  if (b.kind === 'listing' && (b.publish !== true || !b.address?.trim())) return res.status(400).json({ error: 'publish_and_address_required' });
  if (b.scopeLines != null && (b.kind !== 'workList' || !Array.isArray(b.scopeLines) || b.scopeLines.length > 200
      || b.scopeLines.some(line => typeof line !== 'string' || !line.trim() || line.length > 500))) return res.status(400).json({ error: 'invalid_scope' });
  let listing = null;
  if (b.kind === 'listing') {
    try { listing = sanitizeListing(b.listing); } catch (err) { return res.status(400).json({ error: err.message }); }
  }
  let pdf = null;
  if (b.pdfBase64 != null && b.kind !== 'listing') {
    if (typeof b.pdfBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.pdfBase64) || b.pdfBase64.length > Math.ceil(25 * 1048576 / 3) * 4) return res.status(413).json({ error: 'invalid_pdf' });
    const bytes = Buffer.from(b.pdfBase64, 'base64');
    if (!bytes.length || bytes.length > 25 * 1048576 || bytes.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'invalid_pdf' });
    pdf = bytes.toString('base64');
  }
  const id = crypto.randomBytes(24).toString('base64url');
  let slug = listing ? slugFromAddress(b.address) : null;
  if (listing && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return res.status(400).json({ error: 'invalid_address' });
  for (let attempt = 0; attempt < 6; attempt++) {
    if (listing && attempt) slug = `${slugFromAddress(b.address)}-${suffix()}`;
    try {
      await db.query(`INSERT INTO mt_shares (id, company_id, created_by, kind, version, title, address, scan, pdf_base64, indexable, slug, listing, unpublish_after_days, status_changed_at, scope_lines)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id, req.companyId, req.mtUser.id, b.kind, b.version, b.title.trim(), listing ? b.address.trim() : null, JSON.stringify(scan), pdf, !!listing, slug, listing ? JSON.stringify(listing) : null, listing ? 30 : null, listing && ['Rented', 'Sold'].includes(listing.status) ? new Date().toISOString() : null, b.scopeLines ? JSON.stringify(b.scopeLines) : null]);
      return res.status(201).json({ id, url: listing ? `/homes/${slug}` : `/s/${id}` });
    } catch (err) { if (!listing || !/duplicate|unique/i.test(err.message)) throw err; }
  }
  return res.status(503).json({ error: 'slug_unavailable' });
}));

router.get('/api/mt/shares', ...session, wrap(async (req, res) => {
  const { rows } = await db.query('SELECT id, kind, version, title, address, indexable, open_count, created_at, slug, listing FROM mt_shares WHERE company_id=$1 ORDER BY created_at DESC', [req.companyId]);
  res.set('Cache-Control', 'private, no-store').json({ shares: rows.map((r) => ({ id: r.id, url: r.slug ? `/homes/${r.slug}` : `/s/${r.id}`, kind: r.kind, version: r.version, title: r.title, address: r.slug ? r.address : null, indexable: !!r.slug, status: r.slug ? data(r.listing).status : undefined, openCount: Number(r.open_count), createdAt: r.created_at })) });
}));

router.post('/api/mt/shares/:id/email', parse, ...session, wrap(async (req, res, next) => {
  if (!validId(req.params.id)) return res.status(404).json({ error: 'not_found' });
  const to = req.body?.to;
  if (typeof to !== 'string' || to.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) return res.status(400).json({ error: 'invalid_email' });
  const { rows } = await db.query('SELECT company_id, kind, slug, title FROM mt_shares WHERE id=$1', [req.params.id]);
  const share = rows[0];
  if (!share) return res.status(404).json({ error: 'not_found' });
  if (share.company_id !== req.companyId) return res.status(403).json({ error: 'forbidden' });
  emailLimit(req, res, async err => {
    if (err) return next(err);
    const url = share.slug ? `https://maketurn.ai/homes/${share.slug}` : `https://maketurn.ai/s/${req.params.id}`;
    try {
      await email.sendEmail({ to, subject: `MakeTurn plan: ${share.title}`, text: `A MakeTurn plan was shared with you.\n\nOpen it: ${url}\n\nMeasured with MakeTurn` });
      res.set('Cache-Control', 'no-store').json({ sent: true });
    } catch { res.status(502).json({ error: 'email_failed' }); }
  });
}));

router.patch('/api/mt/shares/:id/listing', parse, ...session, wrap(async (req, res) => {
  if (!validId(req.params.id) || !states.has(req.body?.status)) return res.status(400).json({ error: 'invalid_status' });
  const { rows } = await db.query('SELECT id, listing, status_changed_at, unpublish_after_days FROM mt_shares WHERE id=$1 AND company_id=$2 AND kind=$3', [req.params.id, req.companyId, 'listing']);
  if (!rows[0]) return res.status(404).json({ error: 'not_found' });
  const share = rows[0], listing = data(share.listing), changed = listing.status !== req.body.status;
  listing.status = req.body.status;
  const days = req.body.unpublishAfterDays == null ? Number(share.unpublish_after_days ?? 30) : req.body.unpublishAfterDays;
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: 'invalid_unpublish_after_days' });
  await db.query('UPDATE mt_shares SET listing=$1, status_changed_at=$2, unpublish_after_days=$3 WHERE id=$4', [JSON.stringify(listing), ['Rented', 'Sold'].includes(listing.status) ? (changed || !share.status_changed_at ? new Date().toISOString() : share.status_changed_at) : null, days, share.id]);
  res.set('Cache-Control', 'no-store').json({ ok: true, status: listing.status, unpublishAfterDays: days });
}));

router.delete('/api/mt/shares/:id', ...session, wrap(async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ error: 'not_found' });
  const found = await db.query('SELECT id, slug FROM mt_shares WHERE id=$1 AND company_id=$2', [req.params.id, req.companyId]);
  if (!found.rows[0]) return res.status(404).json({ error: 'not_found' });
  if (found.rows[0].slug) await unpublish(found.rows[0]);
  else await db.query('DELETE FROM mt_shares WHERE id=$1 AND company_id=$2', [req.params.id, req.companyId]);
  res.set('Cache-Control', 'no-store').json({ ok: true });
}));

router.get('/s/:id/pdf', wrap(async (req, res) => {
  if (!validId(req.params.id)) return notFound(res);
  const { rows } = await db.query('SELECT pdf_base64 FROM mt_shares WHERE id=$1 AND kind<>$2', [req.params.id, 'listing']);
  if (!rows[0]?.pdf_base64) return notFound(res);
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Content-Disposition': 'inline; filename="maketurn-share.pdf"', 'X-Content-Type-Options': 'nosniff' });
  res.type('pdf').send(Buffer.from(rows[0].pdf_base64, 'base64'));
}));

router.get('/s/:id', wrap(async (req, res) => {
  if (!validId(req.params.id)) return notFound(res);
  const { rows } = await db.query('UPDATE mt_shares SET open_count=open_count+1 WHERE id=$1 AND kind<>$2 RETURNING id, kind, version, title, address, scan, pdf_base64, scope_lines, indexable, created_at', [req.params.id, 'listing']);
  const share = rows[0];
  if (!share) return notFound(res);
  if (share.kind === 'listing') return notFound(res);
  const scanJson = JSON.stringify(typeof share.scan === 'string' ? JSON.parse(share.scan) : share.scan).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  share.address = null;
  share.indexable = false;
  res.render('share/page', { share, scanJson, scopeLines: share.kind === 'workList' && share.scope_lines ? data(share.scope_lines) : [], pdfUrl: `/s/${share.id}/pdf` });
}));

async function findListing(slug, res) {
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) { notFound(res); return null; }
  const { rows } = await db.query('SELECT * FROM mt_shares WHERE slug=$1 AND kind=$2', [slug, 'listing']);
  const share = rows[0];
  if (share) { if (expired(share)) { await unpublish(share); gone(res); return null; } return share; }
  const tombstone = await db.query('SELECT slug_hash FROM mt_listing_tombstones WHERE slug_hash=$1', [crypto.createHash('sha256').update(slug).digest('hex')]);
  if (tombstone.rows.length) gone(res); else notFound(res);
  return null;
}
router.get('/homes/sample', (req, res) => {
  const share = { slug: 'sample', address: '482 Alder St, San Francisco' };
  const listing = {
    status: 'For rent', price: '$4,200/mo', beds: 3, baths: 2, measuredInteriorSqFt: 1640,
    photos: [], stagedPhotos: [], rooms: [{ name: 'Primary bedroom', widthInches: 170, depthInches: 150 }],
    facts: [{ label: 'Ceiling height', value: '9′0″', source: 'Sample measurement' }, { label: 'Year built', value: '1928', source: 'Sample county record' }],
    agent: { name: 'Dana Lee', brokerage: 'Harbor Realty', phone: '(555) 014-2210' },
  };
  const scan = { floors: [], rooms: [], walls: [], openings: [], objects: [] };
  const url = 'https://maketurn.ai/homes/sample';
  const title = 'Sample listing: 3 bed, 2 bath on Alder Street';
  res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
  res.render('share/listing', { share, listing, furniture, headline: headlineFromAddress(share.address, listing), title, description: 'Sample MakeTurn home listing with a measured plan and brochure.', url, imageUrl: '/maketurn/img/sample-living-before.svg', jsonLd: safeJson(jsonLd(share.address, listing, url, null)), scanJson: safeJson(scan), roomsJson: safeJson(listing.rooms), furnitureJson: safeJson(furniture) });
});
router.get('/homes/:slug', wrap(async (req, res) => {
  const share = await findListing(req.params.slug, res); if (!share) return;
  await db.query('UPDATE mt_shares SET open_count=open_count+1 WHERE id=$1', [share.id]);
  const listing = data(share.listing), url = `https://maketurn.ai/homes/${share.slug}`;
  const imageUrl = listing.photos.length ? `${url}/photo/0` : `${url}/floor-plan.png`;
  const title = `${share.address}${listing.beds ? ` · ${listing.beds} bed` : ''} · ${listing.status}`;
  const description = listing.facts.map(f => `${f.label} ${f.value} · ${f.source}`).join('. ') || `${listing.status} at ${share.address}`;
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'index, follow', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  const headline = headlineFromAddress(share.address, listing);
  res.render('share/listing', { share, listing, furniture, headline, title, description, url, imageUrl, jsonLd: safeJson(jsonLd(share.address, listing, url, listing.photos.length ? imageUrl : null)), scanJson: safeJson(data(share.scan)), roomsJson: safeJson(listing.rooms), furnitureJson: safeJson(furniture) });
}));
router.get('/homes/:slug/qr.png', wrap(async (req, res) => { const share = await findListing(req.params.slug, res); if (!share) return; res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).type('png').send(qrPng(`https://maketurn.ai/homes/${share.slug}`)); }));
router.get('/homes/:slug/floor-plan.png', wrap(async (req, res) => { const share = await findListing(req.params.slug, res); if (!share) return; res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).type('png').send(floorPlanPng(data(share.scan))); }));
router.get('/homes/:slug/photo/:index', wrap(async (req, res) => {
  const share = await findListing(req.params.slug, res); if (!share) return;
  const listing = data(share.listing), n = Number(req.params.index), src = Number.isSafeInteger(n) ? listing.photos[n] : null;
  if (!src) return notFound(res);
  const match = /^data:image\/(jpeg|png);base64,(.*)$/.exec(src);
  res.set({ 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).type(match[1] === 'png' ? 'png' : 'jpeg').send(Buffer.from(match[2], 'base64'));
}));

module.exports = router;
