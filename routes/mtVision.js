// Transient vision analysis. Frames are sent to Claude and never written to storage here.
const express = require('express');
const mt = require('../db/mt');
const { stableId } = require('../lib/stableId');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set(['outlet', 'lightSwitch', 'smokeDetector', 'co2Detector', 'light', 'vent', 'thermostat', 'doorbell', 'sprinkler', 'panel']);
const KINDS = new Set(['wall', 'floor', 'ceiling']);
const MATERIALS = ['floor', 'walls', 'ceiling', 'counters', 'trim'];
const MAX_FRAMES = 40;
const MAX_FRAME_BYTES = 400 * 1024;
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const obj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const confidence = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0.5 && x <= 1;
const coordinate = (x) => typeof x === 'number' && Number.isFinite(x);

const PROMPT = `Inspect only the supplied JPEG frames for this room. Return strict JSON with exactly these fields:
{"fixtures":[{"type":"outlet|lightSwitch|smokeDetector|co2Detector|light|vent|thermostat|doorbell|sprinkler|panel","frameId":"the supplied frame ID","box":{"x":0,"y":0,"w":0,"h":0},"confidence":0}],"materials":{"floor":null,"walls":null,"ceiling":null,"counters":null,"trim":null},"conditionNotes":[],"findings":[{"note":"short visible issue","frameId":"the supplied frame ID","box":{"x":0,"y":0,"w":0,"h":0},"confidence":0}]}
For each visible material, replace null with {"name":"specific visible material or finish","confidence":0}. Box coordinates and dimensions are normalized 0 to 1. Include only observations visible in the frames. Do not infer hidden fixtures or materials. Use null for unknown materials. Put clearly visible damage or defects in findings with a tight photo box and a cautious note. Do not diagnose hidden problems. No markdown or commentary.`;

function parseResult(response, frameIds) {
  const text = (response.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('');
  const raw = JSON.parse(text);
  if (!obj(raw)) throw new Error('invalid_vision_response');
  const fixtures = (Array.isArray(raw.fixtures) ? raw.fixtures : []).filter((f) => {
    const b = f && f.box;
    return TYPES.has(f && f.type) && frameIds.has(f.frameId) && confidence(f.confidence) && obj(b)
      && ['x', 'y', 'w', 'h'].every((k) => coordinate(b[k]) && b[k] >= 0 && b[k] <= 1)
      && b.x + b.w <= 1 && b.y + b.h <= 1;
  }).map((f) => ({ type: f.type, frameId: f.frameId, box: { x: f.box.x, y: f.box.y, w: f.box.w, h: f.box.h }, confidence: f.confidence }));
  const materials = {};
  for (const key of MATERIALS) {
    const value = raw.materials && raw.materials[key];
    materials[key] = obj(value) && typeof value.name === 'string' && value.name.trim() && confidence(value.confidence)
      ? { name: value.name.trim(), confidence: value.confidence } : null;
  }
  const conditionNotes = (Array.isArray(raw.conditionNotes) ? raw.conditionNotes : [])
    .filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  const findings = (Array.isArray(raw.findings) ? raw.findings : []).filter((f) => {
    const b = f && f.box;
    return typeof f?.note === 'string' && f.note.trim() && f.note.length <= 160
      && frameIds.has(f.frameId) && confidence(f.confidence) && obj(b)
      && ['x', 'y', 'w', 'h'].every((k) => coordinate(b[k]) && b[k] >= 0 && b[k] <= 1)
      && b.w > 0 && b.h > 0 && b.x + b.w <= 1 && b.y + b.h <= 1;
  }).map((f) => ({ note: f.note.trim(), frameId: f.frameId, box: f.box, confidence: f.confidence }));
  return { fixtures, materials, conditionNotes, ...(findings.length ? { findings } : {}) };
}

function createRouter(client) {
  const router = express.Router();
  router.post('/vision/frames', requireMtSession, requireMember(), wrap(async (req, res) => {
    const settings = await mt.getRecord(null, req.companyId, stableId('settings', 'company', req.companyId));
    if (!settings?.data?.values?.photos?.consent) return res.status(403).json({ error: 'consent_missing' });

    const { scanId, rooms, frames } = req.body || {};
    if (!UUID.test(scanId || '') || !Array.isArray(rooms) || !rooms.length || rooms.length > MAX_FRAMES
        || !Array.isArray(frames) || !frames.length) return res.status(400).json({ error: 'invalid' });
    if (frames.length > MAX_FRAMES) return res.status(413).json({ error: 'too_many_frames' });
    const roomIds = new Set();
    for (const room of rooms) {
      if (!obj(room) || !UUID.test(room.id || '') || typeof room.name !== 'string' || !room.name.trim()
          || roomIds.has(room.id)) return res.status(400).json({ error: 'invalid' });
      roomIds.add(room.id);
    }
    const frameIds = new Set();
    for (const frame of frames) {
      const camera = frame && frame.camera;
      if (!obj(frame) || !UUID.test(frame.id || '') || frameIds.has(frame.id) || !roomIds.has(frame.roomId)
          || !KINDS.has(frame.kind) || !obj(camera) || !['x', 'y', 'z', 'yaw'].every((k) => coordinate(camera[k]))
          || typeof frame.jpegBase64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.jpegBase64)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const bytes = Buffer.from(frame.jpegBase64, 'base64');
      if (bytes.length > MAX_FRAME_BYTES) return res.status(413).json({ error: 'frame_too_large' });
      if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9)
        return res.status(400).json({ error: 'invalid_jpeg' });
      frameIds.add(frame.id);
    }
    if (rooms.some((room) => !frames.some((frame) => frame.roomId === room.id)))
      return res.status(400).json({ error: 'invalid' });

    const model = client || (process.env.ANTHROPIC_API_KEY
      ? new (require('@anthropic-ai/sdk'))({ apiKey: process.env.ANTHROPIC_API_KEY }) : null);
    if (!model) return res.status(503).json({ error: 'ai_not_configured' });
    const results = [];
    for (const room of rooms) {
      const inRoom = frames.filter((frame) => frame.roomId === room.id);
      const content = [{ type: 'text', text: `Room: ${room.name}. Frames follow, each preceded by its frame ID, view kind, and camera pose.` }];
      for (const frame of inRoom) {
        content.push({ type: 'text', text: JSON.stringify({ frameId: frame.id, kind: frame.kind, camera: frame.camera }) });
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.jpegBase64 } });
      }
      const response = await model.messages.create({ model: 'claude-sonnet-5-5', max_tokens: 4096, system: PROMPT,
        messages: [{ role: 'user', content }] });
      console.info('mt vision tokens', { companyId: req.companyId, scanId, roomId: room.id,
        inputTokens: response.usage?.input_tokens || 0, outputTokens: response.usage?.output_tokens || 0 });
      let parsed;
      try { parsed = parseResult(response, new Set(inRoom.map((f) => f.id))); }
      catch (err) { return res.status(502).json({ error: 'invalid_vision_response' }); }
      results.push({ id: room.id, ...parsed });
    }
    res.set('Cache-Control', 'no-store').json({ scanId, rooms: results });
  }));
  return router;
}

module.exports = { createRouter };
