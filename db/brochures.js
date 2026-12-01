// All SQL for saved brochures. Every statement names company_id, so one company never reads or writes another's.
const db = require('./index');

const getBrochure = async (companyId, id) => {
  const { rows } = await db.query(`SELECT id, doc, history, updated_at FROM brochures WHERE company_id = $1 AND id = $2`, [companyId, id]);
  return rows[0] || null;
};

const listBrochures = async (companyId) => {
  const { rows } = await db.query(`SELECT id, doc, updated_at FROM brochures WHERE company_id = $1 ORDER BY updated_at DESC`, [companyId]);
  return rows;
};

// Creates the brochure or replaces its doc. A history is only passed when it changed. Returns false if the id
// belongs to another company.
async function saveBrochure(companyId, id, doc, userId, history) {
  const json = JSON.stringify(doc);
  if (await getBrochure(companyId, id)) {
    if (history) {
      await db.query(`UPDATE brochures SET doc = $3, history = $4, updated_at = NOW(), updated_by = $5 WHERE company_id = $1 AND id = $2`,
        [companyId, id, json, JSON.stringify(history), userId]);
    } else {
      await db.query(`UPDATE brochures SET doc = $3, updated_at = NOW(), updated_by = $4 WHERE company_id = $1 AND id = $2`, [companyId, id, json, userId]);
    }
    return true;
  }
  const { rows } = await db.query(`SELECT 1 FROM brochures WHERE id = $1`, [id]);  // taken by another company?
  if (rows.length) return false;
  await db.query(`INSERT INTO brochures (id, company_id, doc, history, updated_by) VALUES ($1, $2, $3, $4, $5)`, [id, companyId, json, '[]', userId]);
  return true;
}

module.exports = { getBrochure, listBrochures, saveBrochure };
