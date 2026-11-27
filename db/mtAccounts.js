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

const slideSession = (id, now, expiresAt) =>
  exec(null, 'UPDATE mt_sessions SET last_used_at = $2, expires_at = $3 WHERE id = $1', [id, now, expiresAt]);

const revokeSession = (id, now) => exec(null, 'UPDATE mt_sessions SET revoked_at = $2 WHERE id = $1', [id, now]);

const createCompany = (c, id, name) => exec(c, 'INSERT INTO mt_companies (id, name) VALUES ($1,$2)', [id, name]);

module.exports = {
  signinCount, createSignin, consumeToken, latestOpenSignin, addAttempt, consumeSignin, findOrCreateUser,
  activateInvites, membershipsOf, createSession, sessionByHash, slideSession, revokeSession, createCompany,
};
