// MakeTurn SQL that has no company in hand: sign-in links, users, sessions, company creation, and a user's
// memberships across companies. Everything keyed by company_id lives in db/mt.js.
const db = require('./index');

const exec = (c, sql, params) => (c || db).query(sql, params);

const signinCount = async (email, since) => {
  const { rows } = await exec(null, 'SELECT COUNT(*) AS n FROM mt_signins WHERE email = $1 AND created_at > $2', [email, since]);
  return Number(rows[0].n);
};

const createSignin = (s) => exec(null,
  'INSERT INTO mt_signins (id, email, token_hash, code_hash, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
  [s.id, s.email, s.tokenHash, s.codeHash, s.expiresAt, s.createdAt]);

// Single use: the UPDATE only matches an unused, unexpired row.
const consumeToken = async (tokenHash, now) => {
  const { rows } = await exec(null,
    'UPDATE mt_signins SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING email', [tokenHash, now]);
  return rows[0] || null;
};

const latestOpenSignin = async (email, now) => {
  const { rows } = await exec(null,
    'SELECT * FROM mt_signins WHERE email = $1 AND used_at IS NULL AND expires_at > $2 ORDER BY created_at DESC LIMIT 1', [email, now]);
  return rows[0] || null;
};

const addAttempt = (id) => exec(null, 'UPDATE mt_signins SET attempts = attempts + 1 WHERE id = $1', [id]);

const consumeSignin = async (id, now) => {
  const { rows } = await exec(null,
    'UPDATE mt_signins SET used_at = $2 WHERE id = $1 AND used_at IS NULL AND expires_at > $2 RETURNING id', [id, now]);
  return rows.length === 1;
};

const findOrCreateUser = async (id, email) => {
  await exec(null, 'INSERT INTO mt_users (id, email) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING', [id, email]);
  const { rows } = await exec(null, 'SELECT id, email, name FROM mt_users WHERE email = $1', [email]);
  return rows[0];
};

const userEmail = async (id) => {
  const { rows } = await exec(null, 'SELECT email FROM mt_users WHERE id = $1 AND deleted_at IS NULL', [id]);
  return rows[0] ? rows[0].email : null;
};

const activateInvites = (userId, email, now) => exec(null,
  `UPDATE mt_memberships SET user_id = $1, status = 'active', updated_at = $3
   WHERE email = $2 AND status = 'invited' AND deleted_at IS NULL`, [userId, email, now]);

const membershipsOf = async (userId) => {
  const { rows } = await exec(null,
    `SELECT m.company_id, c.name AS company_name, m.role, m.owner_id
     FROM mt_memberships m JOIN mt_companies c ON c.id = m.company_id
     WHERE m.user_id = $1 AND m.status = 'active' AND m.deleted_at IS NULL AND c.deleted_at IS NULL
     ORDER BY m.created_at`, [userId]);
  return rows.map((r) => ({ companyId: r.company_id, companyName: r.company_name, role: r.role, ownerId: r.owner_id || undefined }));
};

const createSession = (s) => exec(null,
  'INSERT INTO mt_sessions (id, user_id, token_hash, expires_at, last_used_at) VALUES ($1,$2,$3,$4,$5)',
  [s.id, s.userId, s.tokenHash, s.expiresAt, s.now]);

const sessionByHash = async (tokenHash, now) => {
  const { rows } = await exec(null,
    `SELECT s.id AS session_id, u.id, u.email, u.name FROM mt_sessions s JOIN mt_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2 AND u.deleted_at IS NULL`, [tokenHash, now]);
  return rows[0] || null;
};

const activeMembershipsOf = async (userId) => (await exec(null,
  `SELECT m.role, c.name AS company_name FROM mt_memberships m
   JOIN mt_companies c ON c.id=m.company_id WHERE m.user_id=$1 AND m.status='active' AND m.deleted_at IS NULL`, [userId])).rows;

const slideSession = (id, now, expiresAt) =>
  exec(null, 'UPDATE mt_sessions SET last_used_at = $2, expires_at = $3 WHERE id = $1', [id, now, expiresAt]);

const revokeSession = (id, now) => exec(null, 'UPDATE mt_sessions SET revoked_at = $2 WHERE id = $1', [id, now]);

const createCompany = (c, id, name) => exec(c, 'INSERT INTO mt_companies (id, name) VALUES ($1,$2)', [id, name]);

// ── Account deletion ────────────────────────────────────────
// Every company the user has a membership row in, and whether any of those rows is a live (active, not removed) one.
const companiesOf = async (c, userId) => {
  const { rows } = await exec(c, 'SELECT company_id, status, deleted_at FROM mt_memberships WHERE user_id = $1 ORDER BY company_id', [userId]);
  const byCompany = new Map();
  for (const r of rows) byCompany.set(r.company_id, byCompany.get(r.company_id) || (r.status === 'active' && !r.deleted_at));
  return [...byCompany].map(([companyId, live]) => ({ companyId, live }));
};

const deleteCompany = (c, id) => exec(c, 'DELETE FROM mt_companies WHERE id = $1', [id]);

// The public link rows of a deleted company (their bindings are already gone).
const deleteLinks = async (c, linkIds) => {
  const counts = { links: 0, bids: 0, approvals: 0 };
  for (const id of linkIds) {
    counts.bids += (await exec(c, 'DELETE FROM bid_responses WHERE link_id = $1', [id])).rowCount || 0;
    counts.approvals += (await exec(c, 'DELETE FROM approval_responses WHERE link_id = $1', [id])).rowCount || 0;
    counts.links += (await exec(c, 'DELETE FROM share_links WHERE id = $1', [id])).rowCount || 0;
  }
  return counts;
};

// The user's own rows. Sign-in rows go by email, so the rate-limit count starts again too.
const deleteUser = async (c, userId, email) => {
  await exec(c, 'DELETE FROM mt_sessions WHERE user_id = $1', [userId]);
  await exec(c, 'DELETE FROM mt_signins WHERE email = $1', [email]);
  await exec(c, 'DELETE FROM mt_memberships WHERE user_id = $1', [userId]);
  await exec(c, 'DELETE FROM mt_users WHERE id = $1', [userId]);
};

module.exports = {
  activeMembershipsOf,
  companiesOf, deleteCompany, deleteLinks, deleteUser,
  signinCount, createSignin, consumeToken, latestOpenSignin, addAttempt, consumeSignin, findOrCreateUser, userEmail,
  activateInvites, membershipsOf, createSession, sessionByHash, slideSession, revokeSession, createCompany,
};
