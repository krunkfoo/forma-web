// Run at startup and hourly. A soft-deleted team's records and files are removed after 30 days.
const db = require('../db');
const mt = require('../db/mt');
const accounts = require('../db/mtAccounts');

async function purgeDue() {
  if (process.env.TEAM_SYNC_ENABLED !== 'true') return;
  const properties = await db.query(`SELECT company_id, property_id FROM mt_property_purges WHERE purge_at <= NOW()`);
  for (const { company_id: companyId, property_id: propertyId } of properties.rows) {
    await db.tx(async (c) => {
      const due = await c.query(`SELECT property_id FROM mt_property_purges WHERE company_id = $1 AND property_id = $2 AND purge_at <= NOW() FOR UPDATE`, [companyId, propertyId]);
      if (!due.rows.length) return;
      await mt.hardDeleteTree(c, companyId, propertyId);
      await c.query(`DELETE FROM brochures WHERE company_id = $1 AND id = $2`, [companyId, propertyId]);
      await c.query(`DELETE FROM mt_property_purges WHERE company_id = $1 AND property_id = $2`, [companyId, propertyId]);
    });
  }
  const { rows } = await db.query(`SELECT company_id FROM mt_team_purges WHERE purge_at <= NOW()`);
  for (const { company_id: companyId } of rows) {
    await db.tx(async (c) => {
      const due = await c.query(`SELECT company_id FROM mt_team_purges WHERE company_id = $1 AND purge_at <= NOW() FOR UPDATE`, [companyId]);
      if (!due.rows.length) return;
      const links = await mt.deleteCompany(c, companyId);
      await accounts.deleteLinks(c, links);
      await c.query(`DELETE FROM mt_property_purges WHERE company_id = $1`, [companyId]);
      await c.query(`DELETE FROM mt_team_purges WHERE company_id = $1`, [companyId]);
      await accounts.deleteCompany(c, companyId);
    });
  }
}

module.exports = { purgeDue };
