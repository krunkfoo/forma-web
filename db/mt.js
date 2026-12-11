// All MakeTurn SQL that belongs to one company. Every function takes companyId first and every statement
// names company_id (test/mt-auth.test.js fails the build if one doesn't). companyId must come from
// requireMember, never from a request body. Functions take an optional transaction client `c`.
const { isDeepStrictEqual } = require('util');
const db = require('./index');
const accounts = require('./mtAccounts');
const { stableId, lowerIds } = require('../lib/stableId');

const exec = (c, sql, params) => (c || db).query(sql, params);
const iso = (d) => (d == null ? null : new Date(d).toISOString());
const toDate = (d) => (d == null ? null : new Date(d));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const list = (v) => (Array.isArray(v) ? v : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const MAX_DATA_BYTES = 256 * 1024;
const FUTURE_SLACK_MS = 2 * 60 * 1000;

// ── Change counter and records ──────────────────────────────
// Every record write takes the next number from the company row. The row lock serialises writers per
// company, so seq order is commit order and a puller can never skip a row.
const bumpSeq = async (c, companyId, n) => {
  const { rows } = await exec(c, `UPDATE mt_companies SET seq = seq + $2 WHERE id = $1 RETURNING seq`, [companyId, n]);
  return Number(rows[0].seq);
};

const envelope = (r) => ({
  type: r.type, id: r.id, parentId: r.parent_id || null, updatedAt: iso(r.updated_at),
  updatedBy: r.updated_by || null, deletedAt: iso(r.deleted_at), data: r.data,
});

const getRow = async (c, companyId, id) => {
  const { rows } = await exec(c, `SELECT * FROM mt_records WHERE company_id = $1 AND id = $2`, [companyId, id]);
  return rows[0] || null;
};

const rowsByParent = async (c, companyId, parentId) => {
  const { rows } = await exec(c, `SELECT * FROM mt_records WHERE company_id = $1 AND parent_id = $2`, [companyId, parentId]);
  return rows;
};

// Inserts or replaces one record with the next seq, and returns its envelope. Outside a transaction it opens one.
async function putRecord(c, companyId, r) {
  if (!c) return db.tx((tc) => putRecord(tc, companyId, r));
  const seq = await bumpSeq(c, companyId, 1);
  const p = [companyId, r.id, r.type, r.parentId || null, JSON.stringify(r.data), toDate(r.updatedAt), r.updatedBy || null, toDate(r.deletedAt), seq];
  const upd = await exec(c,
    `UPDATE mt_records SET type = $3, parent_id = $4, data = $5, updated_at = $6, updated_by = $7, deleted_at = $8, seq = $9
     WHERE company_id = $1 AND id = $2`, p);
  if (!upd.rowCount) {
    await exec(c,
      `INSERT INTO mt_records (company_id, id, type, parent_id, data, updated_at, updated_by, deleted_at, seq)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, p);
  }
  return envelope(await getRow(c, companyId, r.id));
}

// Every record of the company, for the web board. Deleted ones are included; callers skip them.
async function listRecords(companyId) {
  const { rows } = await exec(null, `SELECT * FROM mt_records WHERE company_id = $1 ORDER BY seq`, [companyId]);
  return rows.map(envelope);
}

async function pull(companyId, since, limit) {
  const { rows } = await exec(null,
    `SELECT * FROM mt_records WHERE company_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [companyId, since, limit + 1]);
  const page = rows.slice(0, limit);
  return { records: page.map(envelope), cursor: page.length ? Number(page[page.length - 1].seq) : since, more: rows.length > limit };
}

// ── Push ────────────────────────────────────────────────────
const PARENT_TYPES = {
  settings: null, owner: null, property: null,
  floorPlan: ['property'], unit: ['property'], turn: ['unit'],
  scan: ['unit'], job: ['unit'], electricalPin: ['scan'],
  roomDecision: ['turn'], damagePin: ['turn'], checkAnswer: ['turn'], bid: ['turn'], approval: ['turn'],
  link: ['turn'], rateSample: ['turn'], photo: ['turn', 'floorPlan'], tag: ['turn'],
};
const WALKER_TYPES = ['floorPlan', 'unit', 'turn', 'roomDecision', 'damagePin', 'checkAnswer', 'photo', 'tag', 'scan', 'job', 'electricalPin'];

function mayWrite(role, type, data) {
  if (process.env.TEAM_SYNC_ENABLED === 'true' && ['property', 'floorPlan', 'unit', 'scan', 'job'].includes(type)) return true;
  if (type === 'settings') return data.scope === 'company' ? role === 'regional' : role === 'manager' || role === 'regional';
  if (role === 'walker') return WALKER_TYPES.includes(type);
  return role === 'manager' || role === 'regional';
}

// The server's own fields win over whatever the client sent. With no stored row there is nothing to copy,
// so the fields are dropped (a client cannot make a decision, a stored photo or a link bid).
function guardServerFields(type, stored, data) {
  const d = { ...data };
  const s = stored ? stored.data : null;
  if (type === 'approval') {
    for (const k of ['decision', 'decidedAt', 'decidedByName', 'decidedVia', 'comment']) {
      if (s && k in s) d[k] = s[k]; else delete d[k];
    }
  } else if (type === 'photo') {
    d.stored = !!(s && s.stored === true);
    if (s && s.storedAt) d.storedAt = s.storedAt; else delete d.storedAt;
  } else if (type === 'link') {
    if (s) { d.url = s.url; d.createdAt = s.createdAt; }
  } else if (type === 'bid') {
    if (s && s.source === 'link') return { ...s, chosen: typeof d.chosen === 'boolean' ? d.chosen : s.chosen };
    d.source = 'manual';
  }
  return d;
}

// Fields the web owns. A push that changes one needs `baseUpdatedAt`, the updatedAt of the server copy the sender last
// saw. A whole settings record is web-owned. An approval decision is still kept from the stored copy by guardServerFields.
const WEB_FIELDS = {
  bid: ['chosen'],
  job: ['ownerId'],
  turn: ['assigneeId', 'startedWorkAt', 'doneAt', 'doneBy', 'settings', 'settingsAt'],
  approval: ['decision', 'decidedAt', 'decidedByName', 'decidedVia', 'comment'],
};
const webFields = (type, stored, data) =>
  type === 'settings' ? [...new Set([...Object.keys(stored.data), ...Object.keys(data)])] : WEB_FIELDS[type] || [];

async function applyOne(c, companyId, actor, role, sent, now) {
  // Every UUID is stored and compared in lower case. If that changed anything, the record goes back to the sender.
  const r = isObject(sent) ? { ...sent, id: lowerIds(sent.id), parentId: lowerIds(sent.parentId), data: lowerIds(sent.data) } : sent;
  const lowered = isObject(sent) && !isDeepStrictEqual(r, sent);
  const rejected = (error, stored) => ({ id: r && r.id, status: 'rejected', error, ...(stored && { record: envelope(stored) }) });
  if (!isObject(r) || typeof r.id !== 'string' || !UUID.test(r.id) || !Object.hasOwn(PARENT_TYPES, r.type)) return rejected('invalid');
  const { id, type, data } = r;
  if (!isObject(data)) return rejected('invalid');
  if (process.env.TEAM_SYNC_ENABLED === 'true' && ['property', 'unit', 'scan', 'job'].includes(type)
      && /"(?:ownerName|ownerEmail|ownerPhone|tenant[A-Za-z]*|occupant[A-Za-z]*|resident[A-Za-z]*|clientName)"/i.test(JSON.stringify(data))) {
    return rejected('personal_data');
  }
  if (process.env.TEAM_SYNC_ENABLED === 'true' && type === 'owner') return rejected('personal_data');
  if ((type === 'scan' || type === 'job') && process.env.TEAM_SYNC_ENABLED !== 'true') return rejected('team_sync_disabled');
  if (type === 'scan' || type === 'job') {
    if (type === 'job' && (!['quote', 'market', 'improve'].includes(data.kind)
        || !['scanned', 'checking', 'work_list_ready', 'sent', 'done'].includes(data.status)
        || (data.nextStep != null && (typeof data.nextStep !== 'string' || data.nextStep.length > 500)))) return rejected('invalid');
    if (type === 'scan' && (!['home', 'room', 'yard'].includes(data.kind)
        || [data.fileId, data.modelFileId, data.photoManifestFileId, data.yardFileId, data.yardImageFileId,
          ...list(data.photoFileIds)].some((value) => value != null && !UUID.test(value)))) return rejected('invalid');
    if (type === 'job' && data.ownerId != null) {
      if (!UUID.test(data.ownerId)) return rejected('invalid');
      const people = await listPeople(companyId);
      if (!people.some((p) => p.userId === data.ownerId && p.status === 'active')) return rejected('owner_not_on_team');
    }
  }
  const updatedAt = new Date(r.updatedAt);
  const deletedAt = r.deletedAt == null ? null : new Date(r.deletedAt);
  if (!isObject(data) || Number.isNaN(updatedAt.getTime()) || (deletedAt && Number.isNaN(deletedAt.getTime()))
      || (r.parentId != null && !(typeof r.parentId === 'string' && UUID.test(r.parentId)))) return rejected('invalid');
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) return rejected('too_large');
  if (type === 'turn' && data.assigneeId != null && !(typeof data.assigneeId === 'string' && UUID.test(data.assigneeId))) return rejected('invalid');
  if (type === 'settings') {
    // The id must follow the scope, so a property-scope record cannot stand in for the company's.
    const ok = (data.scope === 'company' && data.scopeId === companyId) || (data.scope === 'property' && typeof data.scopeId === 'string' && UUID.test(data.scopeId));
    if (!ok || id !== stableId('settings', data.scope, data.scopeId)) return rejected('invalid');
  }
  const stored = await getRow(c, companyId, id);
  if (type === 'job' && stored && data.ownerId !== undefined && data.ownerId !== stored.data.ownerId) return rejected('handoff_required', stored);
  if (type === 'job' && stored && data.status !== stored.data.status) {
    const order = ['scanned', 'checking', 'work_list_ready', 'sent', 'done'];
    if (order.indexOf(data.status) !== order.indexOf(stored.data.status) + 1) return rejected('invalid_status_transition', stored);
  }
  if (!mayWrite(role, type, data)) return rejected('forbidden', stored);
  if (stored && stored.type !== type) return rejected('wrong_type', stored);

  let at = updatedAt;
  const clamped = at.getTime() > now.getTime() + FUTURE_SLACK_MS;
  if (clamped) at = now;
  if (stored && !(at.getTime() > new Date(stored.updated_at).getTime())) return { id, status: 'stale', record: envelope(stored) };
  if (stored?.deleted_at && !deletedAt) return rejected('deleted', stored);

  // Web-owned fields: a changed value needs the version the sender last saw. A field left out is not a change; the
  // stored value is kept (null clears one), so a phone edit of the other fields does not wipe the web's values.
  let sentData = data;
  if (stored && !stored.deleted_at) {
    const keys = webFields(type, stored, data);
    const changes = keys.some((k) => k in data && !isDeepStrictEqual(data[k], stored.data[k]));
    const base = new Date(r.baseUpdatedAt).getTime();
    if (changes && base !== new Date(stored.updated_at).getTime()) return { id, status: 'stale', record: envelope(stored) };
    sentData = { ...data };
    for (const k of keys) if (!(k in data) && k in stored.data) sentData[k] = stored.data[k];
  }

  const parentTypes = PARENT_TYPES[type];
  if (parentTypes && !r.parentId) return rejected('parent_missing', stored);
  if (parentTypes) {
    const parent = await getRow(c, companyId, r.parentId);
    if (!parent) return rejected('parent_missing', stored);
    if (parent.deleted_at) return rejected('parent_deleted', stored);
    if (!parentTypes.includes(parent.type)) return rejected('wrong_type', stored);
  }

  const final = guardServerFields(type, stored, sentData);
  const row = await putRecord(c, companyId, { id, type, parentId: parentTypes ? r.parentId : null, data: final, updatedAt: at, updatedBy: actor.id, deletedAt });

  // One chosen bid per trade per turn.
  if (type === 'bid' && !deletedAt && final.chosen === true) {
    for (const other of await rowsByParent(c, companyId, r.parentId)) {
      if (other.type === 'bid' && other.id !== id && other.data.trade === final.trade && other.data.chosen === true) {
        await putRecord(c, companyId, { id: other.id, type: 'bid', parentId: other.parent_id, data: { ...other.data, chosen: false },
          updatedAt: now, updatedBy: null, deletedAt: other.deleted_at });
      }
    }
  }
  const changed = clamped || lowered || !isDeepStrictEqual(final, data);
  return { id, status: 'applied', ...(changed && { record: row }) };
}

// Applies a push batch in array order, in one transaction. Locks the company first so the stale checks
// below see every earlier commit.
async function applyRecords(companyId, actor, role, records) {
  return db.tx(async (c) => {
    await bumpSeq(c, companyId, 0);
    const now = new Date();
    const results = [];
    for (const r of records) results.push(await applyOne(c, companyId, actor, role, r, now));
    return results;
  });
}

// ── Members ─────────────────────────────────────────────────
const getMembership = async (companyId, userId) => {
  const { rows } = await exec(null,
    `SELECT * FROM mt_memberships WHERE company_id = $1 AND user_id = $2 AND status = 'active' AND deleted_at IS NULL`, [companyId, userId]);
  return rows[0] || null;
};

const listMembers = async (companyId) => {
  const { rows } = await exec(null,
    `SELECT m.id, m.user_id, m.email, m.role, m.owner_id, m.status, u.name
     FROM mt_memberships m LEFT JOIN mt_users u ON u.id = m.user_id
     WHERE m.company_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at`, [companyId]);
  return rows.map((r) => ({ id: r.id, userId: r.user_id || null, email: r.email, name: r.name || null, role: r.role, ownerId: r.owner_id || null, status: r.status }));
};

// Members with their user id, which is what a record's updatedBy holds.
const listPeople = async (companyId) => {
  const { rows } = await exec(null,
    `SELECT m.id, m.user_id, m.email, m.role, m.owner_id, m.status, u.name
     FROM mt_memberships m LEFT JOIN mt_users u ON u.id = m.user_id
     WHERE m.company_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at`, [companyId]);
  return rows.map((r) => ({ id: r.id, userId: r.user_id || null, email: r.email, name: r.name || null, role: r.role, ownerId: r.owner_id || null, status: r.status }));
};

const getMemberByEmail = async (companyId, email) => {
  const { rows } = await exec(null, `SELECT * FROM mt_memberships WHERE company_id = $1 AND email = $2`, [companyId, email]);
  return rows[0] || null;
};

const getMember = async (companyId, id) => {
  const { rows } = await exec(null, `SELECT * FROM mt_memberships WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL`, [companyId, id]);
  return rows[0] || null;
};

const addMember = (c, companyId, m) => exec(c,
  `INSERT INTO mt_memberships (id, company_id, user_id, email, role, owner_id, status, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [m.id, companyId, m.userId || null, m.email, m.role, m.ownerId || null, m.status, m.actorId || null]);

// Brings a removed membership back as a new invite.
const reviveMember = (companyId, id, m) => exec(null,
  `UPDATE mt_memberships SET role = $3, owner_id = $4, status = 'invited', user_id = NULL, deleted_at = NULL, updated_at = $5, updated_by = $6
   WHERE company_id = $1 AND id = $2`, [companyId, id, m.role, m.ownerId || null, new Date(), m.actorId || null]);

const updateMember = (companyId, id, { role, deleted, actorId }) => exec(null,
  `UPDATE mt_memberships SET role = $3, deleted_at = $4, updated_at = $5, updated_by = $6 WHERE company_id = $1 AND id = $2`,
  [companyId, id, role, deleted ? new Date() : null, new Date(), actorId || null]);

const countRegionals = async (companyId) => {
  const { rows } = await exec(null,
    `SELECT COUNT(*) AS n FROM mt_memberships WHERE company_id = $1 AND role = 'regional' AND status = 'active' AND deleted_at IS NULL`, [companyId]);
  return Number(rows[0].n);
};

// ── Link bindings ───────────────────────────────────────────
// The one lookup that starts from a link, not a company: a public page finds its company here.
const bindingFor = async (linkId) => {
  const { rows } = await exec(null, `SELECT company_id, turn_id FROM mt_link_bindings WHERE link_id = $1`, [linkId]);
  return rows[0] || null;
};

// The user who made a bound link, or null.
const linkCreator = async (linkId) => {
  const { rows } = await exec(null, `SELECT created_by FROM mt_link_bindings WHERE link_id = $1`, [linkId]);
  return rows[0] ? rows[0].created_by : null;
};

const linkCreatorEmail = async (companyId, linkId) => {
  const { rows } = await exec(null,
    `SELECT u.email FROM mt_link_bindings b JOIN mt_users u ON u.id = b.created_by WHERE b.company_id = $1 AND b.link_id = $2`, [companyId, linkId]);
  return rows[0] ? rows[0].email : null;
};

const awardedBidForLink = async (companyId, turnId, linkId) => {
  const { rows } = await exec(null,
    `SELECT id, data FROM mt_records WHERE company_id = $1 AND parent_id = $2 AND type = 'bid' AND deleted_at IS NULL`, [companyId, turnId]);
  return rows.find((r) => r.data && r.data.linkId === linkId && r.data.chosen === true) || null;
};

const addBinding = (c, companyId, linkId, turnId, createdBy) => exec(c,
  `INSERT INTO mt_link_bindings (link_id, company_id, turn_id, created_by) VALUES ($1,$2,$3,$4)`, [linkId, companyId, turnId, createdBy || null]);

// The public link tables, read through the turn's binding so only this company's links can come back: the bid
// links of a turn with the scope each carried, and what contractors answered on them, newest first.
const bidLinksFor = async (companyId, turnId) => {
  const { rows } = await exec(null,
    `SELECT l.id, l.payload FROM share_links l JOIN mt_link_bindings b ON b.link_id = l.id
     WHERE b.company_id = $1 AND b.turn_id = $2 AND l.kind = 'bid'`, [companyId, turnId]);
  return rows;
};

const bidResponsesFor = async (companyId, turnId) => {
  const { rows } = await exec(null,
    `SELECT r.link_id, r.email, r.revision_id, r.excluded_refs, r.line_notes, r.exclusions
     FROM bid_responses r JOIN mt_link_bindings b ON b.link_id = r.link_id
     WHERE b.company_id = $1 AND b.turn_id = $2 ORDER BY r.submitted_at DESC, r.id DESC`, [companyId, turnId]);
  return rows;
};

// A contractor's answer to a bound bid link becomes the bid StableID(linkId, email), keeping chosen and
// deletedAt. `r` has the bid_responses column names. `lines` is the sheet the bid priced (priced lines that
// carry rateKey (or the older rate_key) and qty in the link payload).
async function recordBidResponse(c, companyId, turnId, link, r) {
  const p = link.payload || {};
  const id = stableId(link.id, String(r.email).trim().toLowerCase());
  const stored = await getRow(c, companyId, id);
  const sheet = {};
  for (const l of [...list(p.lines), ...list(p.scope && p.scope.lines)]) {
    const rateKey = l && (l.rateKey ?? l.rate_key);
    if (l && l.ref && typeof rateKey === 'string' && typeof l.qty === 'number') sheet[l.ref] = { ref: l.ref, rateKey, quantity: l.qty };
  }
  const prices = r.line_prices || {};
  const excludedRefs = list(r.excluded_refs), lineNotes = r.line_notes || {}, exclusions = list(r.exclusions);
  const data = {
    trade: p.trade, source: 'link', linkId: link.id, bidder: r.bidder_name,
    ...(r.company && { company: r.company }), email: r.email, ...(r.phone && { phone: r.phone }),
    totalCents: Math.round(Number(r.total) * 100),
    linePricesCents: Object.fromEntries(Object.entries(prices).map(([ref, v]) => [ref, Math.round(Number(v) * 100)])),
    ...(r.notes && { notes: r.notes }), submittedAt: iso(r.submitted_at),
    chosen: !!(stored && stored.data.chosen === true),
    lines: Object.keys(prices).filter((ref) => sheet[ref]).map((ref) => sheet[ref]),
    ...(r.revision_id && { revisionId: r.revision_id }),
    ...(excludedRefs.length && { excludedRefs }),
    ...(Object.keys(lineNotes).length && { lineNotes }),
    ...(exclusions.length && { exclusions }),
  };
  return putRecord(c, companyId, { id, type: 'bid', parentId: turnId, data, updatedAt: new Date(), updatedBy: null, deletedAt: stored ? stored.deleted_at : null });
}

// Writes an owner's decision (or none, to just make sure the record exists) on the approval of a bound link.
async function recordApprovalDecision(c, companyId, turnId, link, decision) {
  const id = stableId('approval', link.id);
  const stored = await getRow(c, companyId, id);
  const { images, ...summary } = link.payload || {};
  const base = stored ? stored.data : {
    channel: 'link', linkId: link.id, sentAt: iso(link.created_at), totalCents: Math.round(Number((link.payload || {}).total || 0) * 100),
    showMarkup: false, summary: { ...summary, images: [] },
  };
  const data = decision ? {
    ...base, decision: decision.decision, decidedAt: iso(decision.at), decidedByName: decision.name, decidedVia: 'link',
    ...(decision.comment ? { comment: decision.comment } : {}),
    ...(decision.chosenOptions && Object.keys(decision.chosenOptions).length ? { chosenOptions: decision.chosenOptions } : {}),
    ...(decision.colourChoice ? { colourChoice: decision.colourChoice } : {}),
  } : base;
  return putRecord(c, companyId, { id, type: 'approval', parentId: turnId, data, updatedAt: new Date(), updatedBy: null, deletedAt: stored ? stored.deleted_at : null });
}

// ── Files ───────────────────────────────────────────────────
const getFile = async (c, companyId, id) => {
  const { rows } = await exec(c, `SELECT * FROM mt_files WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL`, [companyId, id]);
  return rows[0] || null;
};

const storageUsed = async (c, companyId) => {
  const { rows } = await exec(c, `SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM mt_files WHERE company_id = $1 AND deleted_at IS NULL`, [companyId]);
  return Number(rows[0].bytes);
};

async function softDeleteTree(c, companyId, rootId, at, actorId) {
  const records = (await exec(c, `SELECT * FROM mt_records WHERE company_id = $1`, [companyId])).rows;
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of records) if (ids.has(row.parent_id) && !ids.has(row.id)) { ids.add(row.id); changed = true; }
  }
  for (const row of records) if (ids.has(row.id) && !row.deleted_at) {
    await putRecord(c, companyId, { id: row.id, type: row.type, parentId: row.parent_id, data: row.data,
      updatedAt: at, updatedBy: actorId, deletedAt: at });
  }
  return ids;
}

const softDeleteFiles = (c, companyId, ids, at) => exec(c,
  `UPDATE mt_files SET deleted_at = $2 WHERE company_id = $1 AND id = ANY($3) AND deleted_at IS NULL`, [companyId, at, [...ids]]);

async function hardDeleteFiles(c, companyId, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return { files: 0, fileParts: 0 };
  const parts = await exec(c, `DELETE FROM mt_file_parts WHERE company_id = $1 AND file_id = ANY($2)`, [companyId, unique]);
  const files = await exec(c, `DELETE FROM mt_files WHERE company_id = $1 AND id = ANY($2)`, [companyId, unique]);
  return { files: files.rowCount || 0, fileParts: parts.rowCount || 0 };
}

// All dependent rows are removed on the caller's transaction client. Brochure ids are the app's project ids.
async function hardDeleteTree(c, companyId, rootId) {
  const rows = (await exec(c, `SELECT id, parent_id, type, data FROM mt_records WHERE company_id = $1`, [companyId])).rows;
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) if (ids.has(row.parent_id) && !ids.has(row.id)) { ids.add(row.id); changed = true; }
  }
  const tree = rows.filter((row) => ids.has(row.id));
  const turnIds = tree.filter((row) => row.type === 'turn').map((row) => row.id);
  const fileIds = tree.flatMap((row) => {
    if (row.type === 'scan') return [row.data.fileId, row.data.modelFileId, row.data.photoManifestFileId,
      row.data.yardFileId, row.data.yardImageFileId, ...list(row.data.photoFileIds)];
    if (row.type === 'floorPlan') return list(row.data.scans).map((scan) => scan && scan.fileId);
    if (row.type === 'photo') return [row.id];
    return [];
  });
  const linkIds = turnIds.length ? (await exec(c,
    `SELECT link_id, turn_id FROM mt_link_bindings WHERE company_id = $1`, [companyId])).rows
    .filter((r) => turnIds.includes(r.turn_id)).map((r) => r.link_id) : [];
  const counts = { records: 0, files: 0, fileParts: 0, links: 0, bids: 0, approvals: 0, brochures: 0 };
  for (const linkId of linkIds) {
    await exec(c, `DELETE FROM mt_link_bindings WHERE company_id = $1 AND link_id = $2`, [companyId, linkId]);
    await exec(c, `DELETE FROM mt_bid_questions WHERE company_id = $1 AND link_id = $2`, [companyId, linkId]);
    await exec(c, `DELETE FROM mt_bid_visits WHERE company_id = $1 AND link_id = $2`, [companyId, linkId]);
    await exec(c, `DELETE FROM mt_bid_completion WHERE company_id = $1 AND link_id = $2`, [companyId, linkId]);
  }
  Object.assign(counts, await accounts.deleteLinks(c, linkIds));
  Object.assign(counts, await hardDeleteFiles(c, companyId, fileIds));
  counts.records = (await exec(c, `DELETE FROM mt_records WHERE company_id = $1 AND id = ANY($2)`, [companyId, [...ids]])).rowCount || 0;
  return counts;
}

async function requestTeamPurge(c, companyId, actorId, at) {
  await exec(c, `UPDATE mt_companies SET deleted_at = $2 WHERE id = $1`, [companyId, at]);
  await exec(c, `INSERT INTO mt_team_purges (company_id, requested_at, purge_at, requested_by)
    VALUES ($1,$2,$3,$4) ON CONFLICT (company_id) DO UPDATE SET requested_at=$2, purge_at=$3, requested_by=$4`,
  [companyId, at, new Date(at.getTime() + 30 * 86400000), actorId]);
}

const createFile = (c, companyId, f) => exec(c,
  `INSERT INTO mt_files (company_id, id, kind, size_bytes, sha256, content_type, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
  [companyId, f.id, f.kind, f.size, f.sha256, f.contentType, f.createdBy]);

// Compare-and-set on the offset, so two uploads of the same chunk cannot both land.
const advanceFile = async (c, companyId, id, offset, length) => {
  const { rows } = await exec(c,
    `UPDATE mt_files SET received_bytes = received_bytes + $4, updated_at = $5
     WHERE company_id = $1 AND id = $2 AND received_bytes = $3 AND completed_at IS NULL RETURNING received_bytes`,
    [companyId, id, offset, length, new Date()]);
  return rows.length === 1;
};

const completeFile = (c, companyId, id, at) =>
  exec(c, `UPDATE mt_files SET completed_at = $3, updated_at = $3 WHERE company_id = $1 AND id = $2`, [companyId, id, at]);

const resetFile = (c, companyId, id) =>
  exec(c, `UPDATE mt_files SET received_bytes = 0, updated_at = $3 WHERE company_id = $1 AND id = $2`, [companyId, id, new Date()]);

const putPart = (c, companyId, id, offset, buf) =>
  exec(c, `INSERT INTO mt_file_parts (company_id, file_id, offset_bytes, data) VALUES ($1,$2,$3,$4)`, [companyId, id, offset, buf]);

const readParts = async (c, companyId, id) => {
  const { rows } = await exec(c, `SELECT data FROM mt_file_parts WHERE company_id = $1 AND file_id = $2 ORDER BY offset_bytes`, [companyId, id]);
  return rows.map((r) => Buffer.from(r.data));
};

const dropParts = (c, companyId, id) => exec(c, `DELETE FROM mt_file_parts WHERE company_id = $1 AND file_id = $2`, [companyId, id]);
const deletePhotoRecord = (c, companyId, id) => exec(c,
  `DELETE FROM mt_records WHERE company_id = $1 AND id = $2 AND type = 'photo'`, [companyId, id]);
const softDeleteTeamRows = async (c, companyId, at, actorId) => {
  await exec(c, `UPDATE mt_memberships SET deleted_at = $2 WHERE company_id = $1 AND deleted_at IS NULL`, [companyId, at]);
  await exec(c, `UPDATE mt_files SET deleted_at = $2 WHERE company_id = $1 AND deleted_at IS NULL`, [companyId, at]);
  const rows = await exec(c, `SELECT * FROM mt_records WHERE company_id = $1 AND deleted_at IS NULL`, [companyId]);
  for (const row of rows.rows) await putRecord(c, companyId, { id: row.id, type: row.type, parentId: row.parent_id,
    data: row.data, updatedAt: at, updatedBy: actorId, deletedAt: at });
};

// ── Account deletion ────────────────────────────────────────
// Whether anyone but this user is an active member. Pending invites do not count.
const hasOtherMember = async (c, companyId, userId) => {
  const { rows } = await exec(c,
    `SELECT COUNT(*) AS n FROM mt_memberships WHERE company_id = $1 AND user_id <> $2 AND status = 'active' AND deleted_at IS NULL`, [companyId, userId]);
  return Number(rows[0].n) > 0;
};

// Keeps the company and its records, but nothing may point at the user. Content and seq are left as they are.
async function forgetUser(c, companyId, userId) {
  const p = [companyId, userId];
  await exec(c, `UPDATE mt_records SET updated_by = NULL WHERE company_id = $1 AND updated_by = $2`, p);
  await exec(c, `UPDATE mt_files SET created_by = NULL WHERE company_id = $1 AND created_by = $2`, p);
  await exec(c, `UPDATE mt_files SET updated_by = NULL WHERE company_id = $1 AND updated_by = $2`, p);
  await exec(c, `UPDATE mt_link_bindings SET created_by = NULL WHERE company_id = $1 AND created_by = $2`, p);
  await exec(c, `UPDATE mt_memberships SET updated_by = NULL WHERE company_id = $1 AND updated_by = $2`, p);
}

// Removes everything under the company. Returns the ids of its public links. The caller then deletes those link
// rows and the company row itself (db/mtAccounts.js deleteLinks, deleteCompany), which belong to no company_id.
async function deleteCompany(c, companyId) {
  const { rows } = await exec(c, `SELECT link_id FROM mt_link_bindings WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_redesign_render_counts WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM brochures WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_property_purges WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_team_purges WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_link_bindings WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_file_parts WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_files WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_records WHERE company_id = $1`, [companyId]);
  await exec(c, `DELETE FROM mt_memberships WHERE company_id = $1`, [companyId]);
  return rows.map((r) => r.link_id);
}

// Bid extras are keyed by company and bound link.
const bidQuestions = async (companyId, linkId) => (await exec(null,
  `SELECT id, ref, name, email, question, answer, answered_at, created_at FROM mt_bid_questions WHERE company_id = $1 AND link_id = $2 ORDER BY created_at, id`, [companyId, linkId])).rows;
const addBidQuestion = (companyId, linkId, row) => exec(null,
  `INSERT INTO mt_bid_questions (id, company_id, link_id, ref, name, email, question) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
  [row.id, companyId, linkId, row.ref, row.name, row.email, row.question]);
const answerBidQuestion = async (companyId, linkId, id, answer, userId) => (await exec(null,
  `UPDATE mt_bid_questions SET answer = $4, answered_at = $5, answered_by = $6 WHERE company_id = $1 AND link_id = $2 AND id = $3 RETURNING id, ref, answer, answered_at`,
  [companyId, linkId, id, answer, new Date(), userId])).rows[0] || null;
const addBidVisit = (companyId, linkId, row) => exec(null,
  `INSERT INTO mt_bid_visits (id, company_id, link_id, name, email, times) VALUES ($1,$2,$3,$4,$5,$6)`,
  [row.id, companyId, linkId, row.name, row.email, JSON.stringify(row.times)]);
const addBidCompletion = (companyId, linkId, row) => exec(null,
  `INSERT INTO mt_bid_completion (id, company_id, link_id, bid_id, ref, email, content_type, photo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [row.id, companyId, linkId, row.bidId, row.ref, row.email, row.contentType, row.photo]);
const bidCompletion = async (companyId, linkId) => (await exec(null,
  `SELECT id, bid_id, ref, email, content_type, created_at FROM mt_bid_completion WHERE company_id = $1 AND link_id = $2 ORDER BY created_at, id`, [companyId, linkId])).rows;
const bidCompletionPhoto = async (companyId, linkId, photoId) => (await exec(null,
  `SELECT photo, content_type, bid_id FROM mt_bid_completion WHERE company_id = $1 AND link_id = $2 AND id = $3`, [companyId, linkId, photoId])).rows[0] || null;

module.exports = {
  RECORD_TYPES: Object.keys(PARENT_TYPES),
  hasOtherMember, forgetUser, deleteCompany,
  envelope, getRecord: getRow, putRecord, listRecords, pull, applyRecords, bumpSeq,
  getMembership, listMembers, listPeople, getMemberByEmail, getMember, addMember, reviveMember, updateMember, countRegionals,
  bindingFor, linkCreator, linkCreatorEmail, awardedBidForLink, addBinding, bidLinksFor, bidResponsesFor, recordBidResponse, recordApprovalDecision,
  bidQuestions, addBidQuestion, answerBidQuestion, addBidVisit, addBidCompletion, bidCompletion, bidCompletionPhoto,
  getFile, createFile, advanceFile, completeFile, resetFile, putPart, readParts, dropParts, deletePhotoRecord,
  storageUsed, softDeleteTree, softDeleteFiles, hardDeleteTree, hardDeleteFiles, requestTeamPurge, softDeleteTeamRows,
};
