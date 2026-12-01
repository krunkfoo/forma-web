// MakeTurn account deletion (App Store Guideline 5.1.1(v)). Mounted at /api/mt.
const express = require('express');
const rateLimit = require('express-rate-limit');
const accounts = require('../db/mtAccounts');
const mt = require('../db/mt');
const db = require('../db');
const { requireMtSession, sha256 } = require('../middleware/mtAuth');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

const limit = rateLimit({
  windowMs: 3600 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' },
});

// All or nothing. A company with other active members is kept (their records stay, minus the pointer to this
// user); a company where this user was the last active member is deleted with everything under it.
router.delete('/me', limit, requireMtSession, wrap(async (req, res) => {
  const { id: userId, email } = req.mtUser;
  let kept = 0, removed = 0;
  await db.tx(async (c) => {
    for (const { companyId, live } of await accounts.companiesOf(c, userId)) {
      await mt.bumpSeq(c, companyId, 0);  // lock the company so two last members cannot both see the other
      if (live && !(await mt.hasOtherMember(c, companyId, userId))) {
        const linkIds = await mt.deleteCompany(c, companyId);
        await accounts.deleteLinks(c, linkIds);
        await accounts.deleteCompany(c, companyId);
        removed++;
      } else {
        await mt.forgetUser(c, companyId, userId);
        kept++;
      }
    }
    await accounts.deleteUser(c, userId, email);
  });
  console.log(`MakeTurn account deleted user=${sha256(userId).slice(0, 12)} companies_kept=${kept} companies_removed=${removed}`);
  res.clearCookie('mt_session');
  res.status(204).end();
}));

module.exports = router;
