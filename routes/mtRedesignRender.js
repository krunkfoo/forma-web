const express = require('express');
const multer = require('multer');
const db = require('../db');
const { requireAppKey } = require('./maketurn');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const redesign = require('../lib/redesignRender');
const credits = require('../lib/mtCredits');
const crypto = require('crypto');

const MAX_PHOTO = 6 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO, files: 1, fields: 1, fieldSize: 64 * 1024 } }).single('photo');
const message = "Couldn't make a photo preview. Try again.";

function createRouter(client = redesign) {
  const router = express.Router();
  router.post('/redesign-render', requireAppKey, requireMtSession, requireMember(), (req, res, next) => {
    if (!credits.enabled()) return res.status(503).json({ error: 'credits_off' });
    if (process.env.REDESIGN_RENDER_ENABLED !== '1') return res.status(503).json({ error: 'render_off' });
    upload(req, res, (err) => {
      if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'photo_too_large' : 'invalid_upload' });
      next();
    });
  }, async (req, res, next) => {
    try {
      if (!req.file || req.file.mimetype !== 'image/jpeg' || !req.body.spec) return res.status(400).json({ error: 'invalid_upload' });
      let spec, photo;
      try { spec = redesign.cleanSpec(JSON.parse(req.body.spec)); photo = redesign.stripJpegMetadata(req.file.buffer); }
      catch { return res.status(400).json({ error: 'invalid_upload' }); }
      if (!process.env.GEMINI_API_KEY && client === redesign) return res.status(503).json({ error: 'ai_not_configured' });
      const cap = Number(process.env.REDESIGN_RENDER_DAILY_CAP || 20);
      if (!Number.isSafeInteger(cap) || cap < 1) return res.status(503).json({ error: 'invalid_render_cap' });
      const renderId = crypto.randomUUID();
      const remaining = await credits.debit(req.companyId, renderId);
      if (remaining === null) return res.status(402).json({ error: 'no_credits', balance: 0 });
      const day = new Date().toISOString().slice(0, 10);
      const controller = new AbortController();
      let timer;
      try {
        const existing = await db.query(`SELECT count FROM mt_redesign_render_counts WHERE company_id = $1 AND day = $2`, [req.companyId, day]);
        let count;
        if (existing.rows.length) {
          count = await db.query(`UPDATE mt_redesign_render_counts SET count = count + 1
            WHERE company_id = $1 AND day = $2 AND count < $3 RETURNING count`, [req.companyId, day, cap]);
        } else {
          try { count = await db.query(`INSERT INTO mt_redesign_render_counts (company_id, day, count) VALUES ($1,$2,1) RETURNING count`, [req.companyId, day]); }
          catch (err) {
            if (err.code !== '23505') throw err;
            count = await db.query(`UPDATE mt_redesign_render_counts SET count = count + 1
              WHERE company_id = $1 AND day = $2 AND count < $3 RETURNING count`, [req.companyId, day, cap]);
          }
        }
        if (!count.rows.length) { await credits.refund(req.companyId, renderId); return res.status(429).json({ error: 'render_daily_cap' }); }
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); const error = new Error('render_timeout'); error.name = 'AbortError'; reject(error); }, 20000); });
        const result = await Promise.race([client.render({ photo, prompt: redesign.makePrompt(spec), model: process.env.REDESIGN_RENDER_MODEL || redesign.DEFAULT_MODEL, signal: controller.signal }), timeout]);
        if (!Buffer.isBuffer(result.bytes) || !result.bytes.length || !/^image\/(png|jpeg|webp)$/.test(result.mimeType)) throw new Error('render_failed');
        res.set({ 'Content-Type': result.mimeType, 'Cache-Control': 'no-store', 'X-Digitally-Altered': 'true' }).send(result.bytes);
      } catch (err) {
        await credits.refund(req.companyId, renderId);
        res.status(err.name === 'AbortError' ? 504 : 502).json({ error: err.name === 'AbortError' ? 'render_timeout' : 'render_failed', message });
      } finally { clearTimeout(timer); }
    } catch (err) { next(err); }
  });
  return router;
}

module.exports = { createRouter };
