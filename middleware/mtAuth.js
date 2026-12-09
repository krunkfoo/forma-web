// MakeTurn sessions (mt_sessions) and company membership. Separate from the Forma JWT auth in auth.js.
const crypto = require('crypto');
const accounts = require('../db/mtAccounts');
const mt = require('../db/mt');

const SESSION_MS = 180 * 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Bearer token for the app, mt_session cookie for the web. Sets req.mtUser. The session slides on each use.
async function requireMtSession(req, res, next) {
  try {
    const header = req.get('Authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : req.cookies && req.cookies.mt_session;
    const found = token && await accounts.sessionByHash(sha256(token), new Date());
    if (!found) return res.status(401).json({ error: 'unauthorized' });
    const now = new Date();
    await accounts.slideSession(found.session_id, now, new Date(now.getTime() + SESSION_MS));
    req.mtUser = { id: found.id, email: found.email, name: found.name };
    req.mtSessionId = found.session_id;
    next();
  } catch (err) { next(err); }
}

// Reads X-Company-Id, loads the caller's active membership, sets req.companyId and req.role. With no roles
// given, walker, manager and regional pass; owner_viewer never does on a data route in phase 1.
function requireMember(...roles) {
  return async (req, res, next) => {
    try {
      const allowed = roles.length ? roles : ['walker', 'manager', 'regional'];
      const companyId = (req.get('X-Company-Id') || '').toLowerCase();
      if (!UUID.test(companyId)) return res.status(400).json({ error: 'company_required' });
      const m = await mt.getMembership(companyId, req.mtUser.id);
      if (!m || !allowed.includes(m.role)) return res.status(403).json({ error: 'forbidden' });
      req.companyId = companyId;
      req.role = m.role;
      next();
    } catch (err) { next(err); }
  };
}

module.exports = { requireMtSession, requireMember, sha256, SESSION_MS };
