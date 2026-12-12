require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const db = require('./db');
const { optionalAuth, requireAuth } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ──────────────────────────────────────────────
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);  // Render sits behind a proxy; needed for per-IP rate limits

// MakeTurn domains: only maketurn.ai serves the site; the others 301 to it.
app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (!/^(www\.)?maketurn\.[a-z]+$/.test(host)) return next();
  if (host !== 'maketurn.ai') return res.redirect(301, 'https://maketurn.ai' + req.originalUrl);
  if (/^\/(contractors|sample)(\.html)?\/?$/.test(req.path)) return res.redirect(301, '/');  // retired pages
  express.static(path.join(__dirname, 'public/maketurn'), {
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      if (filePath.startsWith(path.join(__dirname, 'public/maketurn/media') + path.sep)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })(req, res, next);  // /property-managers -> property-managers.html
});

app.get('/brokers', (req, res) => res.sendFile(path.join(__dirname, 'public/brokers.html')));  // before static: /brokers/demo.gif may exist as a folder
app.use('/maketurn/media', express.static(path.join(__dirname, 'public/maketurn/media'), { maxAge: '1y', immutable: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use(express.urlencoded({ extended: true }));
app.use('/', require('./routes/mtShare'));
app.use(['/api/links', '/api/mt/links', '/api/brochure'], express.json({ limit: '1.6mb' }));  // link and brochure payloads can be large
app.use('/api/mt/sync', express.json({ limit: '2mb' }));  // a push batch
app.use('/api/mt/vision/frames', express.json({ limit: '24mb' }));  // 40 base64 JPEGs, at most 400 KB each
app.use('/api/mt/telemetry', express.json({ limit: '64kb' }));
app.use('/api/mt/telemetry', (err, req, res, next) => err.type === 'entity.too.large'
  ? res.status(413).json({ error: 'payload_too_large' }) : next(err));
app.use('/api/stripe', require('./routes/mtCredits').createWebhookRouter());
app.use(express.json());
app.use(cookieParser());
app.use(optionalAuth);  // attach req.user if token present

// Pass user to all templates
app.use((req, res, next) => {
  res.locals.user = req.user || null;
  next();
});

// ── Diagnostic (remove after fix) ───────────────────────────
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ db: 'ok', node_env: process.env.NODE_ENV, has_db_url: !!process.env.DATABASE_URL });
  } catch (err) {
    res.status(500).json({ db: 'error', message: err.message, code: err.code, node_env: process.env.NODE_ENV, has_db_url: !!process.env.DATABASE_URL });
  }
});

// ── Routes ──────────────────────────────────────────────────
app.use('/', require('./routes/maketurn'));
app.get('/team/jobs/:id', (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).send('Not found');
  res.set('Cache-Control', 'private, no-store');
  res.type('html').send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open Forma</title><body style="font:18px system-ui;padding:32px;max-width:480px;margin:auto"><h1>Open this job in Forma</h1><p>Your team can find it in Your spaces.</p><a href="com.raj.landscapear://team/jobs/${req.params.id}">Open Forma</a></body></html>`);
});
app.use('/api/mt', require('./routes/mtAuth'));
app.use('/api/mt', require('./routes/mtTelemetry'));
app.use('/api/mt', require('./routes/mtMe'));
app.use('/api/mt', require('./routes/mtSync'));
app.use('/api/mt', require('./routes/mtFiles'));
app.use('/api/mt', require('./routes/mtVision').createRouter());
app.use('/api/mt', require('./routes/mtRedesignRender').createRouter());
app.use('/api/mt', require('./routes/mtCredits').createRouter());
app.use('/api/mt', require('./routes/mtProducts').createRouter());
app.use('/api/mt', require('./routes/mtPropertyContext').createRouter());
app.use('/api/mt', require('./routes/mtParcel').createRouter());
app.use('/api/mt', require('./routes/mtSitePackage').createRouter());
app.use('/api/brochure', require('./routes/brochureApi'));
app.use('/app', require('./routes/mtWeb'));
app.use('/admin', require('./routes/mtAdmin'));
app.use('/', require('./routes/auth'));
app.use('/projects', require('./routes/projects'));
app.use('/', require('./routes/scans'));
app.use('/', require('./routes/parcels'));

// The designer marketplace is retired (M0). The designer is the thing Forma
// replaces, so a directory of them contradicts the product. Routes stay mounted
// only when LEGACY_FEATURES=1 so nothing is deleted and the schema is untouched —
// Raj decides deletion. See LandscapeAR/LandscapeAR/DesignSystem/LegacyFeatures.swift.
const LEGACY_FEATURES = process.env.LEGACY_FEATURES === '1';
if (LEGACY_FEATURES) {
  app.use('/designers', require('./routes/designers'));
} else {
  app.use('/designers', (req, res) => res.redirect(301, '/'));
}

// Landing page
app.get('/', (req, res) => {
  res.render('index');
});

// Dashboard
app.get('/dashboard', requireAuth, async (req, res) => {
  const user = req.user;
  let projects = [], requests = [], scans = [];

  if (user.role === 'homeowner') {
    const { rows } = await db.query(
      'SELECT * FROM projects WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 6',
      [user.id]
    );
    projects = rows;

    const { rows: scanRows } = await db.query(
      'SELECT * FROM scans WHERE user_id=$1 ORDER BY created_at DESC LIMIT 6',
      [user.id]
    );
    scans = scanRows;
  } else if (user.role === 'designer') {
    const { rows } = await db.query(
      `SELECT hr.*, u.name AS homeowner_name
       FROM hire_requests hr
       JOIN users u ON u.id = hr.homeowner_id
       WHERE hr.designer_id=$1 AND hr.status='pending'
       ORDER BY hr.created_at DESC LIMIT 5`,
      [user.id]
    );
    requests = rows;
  }

  res.render('dashboard', {
    user,
    projects,
    requests,
    scans,
    hired: req.query.hired === '1',
  });
});

// ── Startup checks ──────────────────────────────────────────
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.warn('⚠ JWT_SECRET is weak or missing — set a strong secret in production');
}

// ── DB init + start ─────────────────────────────────────────
async function start() {
  try {
    // Apply schema on first start (idempotent — uses IF NOT EXISTS)
    const fs = require('fs');
    const schema = fs.readFileSync(path.join(__dirname, 'db/schema.sql'), 'utf8');
    await db.query(schema);
    console.log('✓ Database schema applied');
  } catch (err) {
    console.warn('Schema apply warning (may be fine if already exists):', err.message);
  }

  try {
    await require('./db/migrate').applyMigrations();
  } catch (err) {
    console.warn('Migration warning:', err.message);
  }

  if (process.env.TEAM_SYNC_ENABLED === 'true') {
    const purge = require('./lib/teamPurge').purgeDue;
    purge().catch((err) => console.error('Team purge failed', err.message));
    setInterval(() => purge().catch((err) => console.error('Team purge failed', err.message)), 3600000).unref();
  }

  const telemetryPurge = require('./lib/telemetryPurge');
  telemetryPurge().catch(err => console.error('Telemetry purge failed:', err.message));
  setInterval(() => telemetryPurge().catch(err => console.error('Telemetry purge failed:', err.message)), 24 * 3600000).unref();
  const telemetryDigest = require('./lib/telemetryDigest');
  telemetryDigest().catch(err => console.error('Telemetry digest failed:', err.message));
  setInterval(() => telemetryDigest().catch(err => console.error('Telemetry digest failed:', err.message)), 24 * 3600000).unref();

  app.listen(PORT, () => {
    console.log(`✓ Forma web running on http://localhost:${PORT}`);
  });
}

module.exports = app;
if (require.main === module) start();
