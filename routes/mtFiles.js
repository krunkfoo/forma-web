// MakeTurn files: resumable chunked upload (at most 1 MB a request, verified by SHA-256), status, download.
// Mounted at /api/mt.
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const mt = require('../db/mt');
const fileStore = require('../lib/fileStore');
const { stableId } = require('../lib/stableId');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTENT_TYPES = { photo: 'image/jpeg', scan: 'application/json' };
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const chunk = express.raw({ type: 'application/octet-stream', limit: '1mb' });

async function hasConsent(companyId) {
  const settings = await mt.getRecord(null, companyId, stableId('settings', 'company', companyId));
  return !!(settings && settings.data.values && settings.data.values.photos && settings.data.values.photos.consent);
}

router.put('/files/:id', requireMtSession, requireMember(), chunk, wrap(async (req, res) => {
  const companyId = req.companyId;
  if (!await hasConsent(companyId)) return res.status(403).json({ error: 'consent_missing' });
  const { kind, sha256 } = req.query;
  const size = Number(req.query.size);
  const offset = Number(req.query.offset);
  const body = req.body;
  if (!UUID.test(req.params.id) || !CONTENT_TYPES[kind] || !/^[0-9a-f]{64}$/.test(sha256 || '')
      || !Number.isInteger(size) || size <= 0 || !Number.isInteger(offset) || offset < 0 || !Buffer.isBuffer(body) || !body.length) {
    return res.status(400).json({ error: 'invalid' });
  }

  if (size > MAX_FILE_BYTES) {
    return res.status(413).json({ error: 'file_too_large', message: `This file is ${(size / 1048576).toFixed(1)} MB. Files can be at most 25 MB, so it was not uploaded.` });
  }

  const { code, out } = await db.tx(async (c) => {
    const id = req.params.id;
    let file = await mt.getFile(c, companyId, id);
    if (!file) {
      await mt.createFile(c, companyId, { id, kind, size, sha256, contentType: CONTENT_TYPES[kind], createdBy: req.mtUser.id });
      file = { size_bytes: size, sha256, kind, received_bytes: 0, completed_at: null };
    }
    const received = Number(file.received_bytes);
    if (Number(file.size_bytes) !== size || file.sha256 !== sha256 || file.kind !== kind) return { code: 409, out: { error: 'file_mismatch', received } };
    if (file.completed_at) return { code: 409, out: { received, complete: true } };
    if (offset !== received) return { code: 409, out: { received } };
    if (offset + body.length > size) return { code: 400, out: { error: 'too_long' } };
    if (!await mt.advanceFile(c, companyId, id, offset, body.length)) return { code: 409, out: { received } };
    await fileStore.put(companyId, id, offset, body, c);
    const total = received + body.length;
    if (total < size) return { code: 200, out: { received: total, size, complete: false } };

    if (crypto.createHash('sha256').update(await fileStore.read(companyId, id, c)).digest('hex') !== sha256) {
      await fileStore.drop(companyId, id, c);
      await mt.resetFile(c, companyId, id);
      return { code: 422, out: { error: 'hash_mismatch', received: 0 } };
    }
    const now = new Date();
    await mt.completeFile(c, companyId, id, now);
    const photo = kind === 'photo' ? await mt.getRecord(c, companyId, id) : null;
    if (photo && photo.type === 'photo') {
      await mt.putRecord(c, companyId, { id, type: 'photo', parentId: photo.parent_id, data: { ...photo.data, stored: true, storedAt: now.toISOString() },
        updatedAt: now, updatedBy: null, deletedAt: photo.deleted_at });
    }
    return { code: 200, out: { received: total, size, complete: true } };
  });
  res.status(code).json(out);
}));

const loadFile = async (req, res) => {
  const file = UUID.test(req.params.id) && await mt.getFile(null, req.companyId, req.params.id);
  if (!file) res.status(404).json({ error: 'not found' });
  return file;
};

router.get('/files/:id/status', requireMtSession, requireMember(), wrap(async (req, res) => {
  const file = await loadFile(req, res);
  if (file) res.json({ received: Number(file.received_bytes), size: Number(file.size_bytes), complete: !!file.completed_at });
}));

router.get('/files/:id', requireMtSession, requireMember(), wrap(async (req, res) => {
  const file = await loadFile(req, res);
  if (!file) return;
  if (!file.completed_at) return res.status(409).json({ error: 'incomplete' });
  res.type(file.content_type).send(await fileStore.read(req.companyId, file.id));
}));

module.exports = router;
