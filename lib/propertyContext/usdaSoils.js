const { catalog, layer, getJson } = require('./common');
const ID = 'usda_soils';
function parseSoils(json) {
  if (!Array.isArray(json?.Table)) throw new Error('missing soil table');
  const row = json.Table[0];
  return { value: { mapUnitName: row?.[0] || null, drainageClass: row?.[1] || null, hydrologicGroup: row?.[2] || null } };
}
async function run(lat, lon, fetchImpl, timeoutMs) {
  const point = `POINT(${lon} ${lat})`;
  const query = `SELECT TOP 1 mu.muname, co.drainagecl, co.hydgrp FROM mapunit mu JOIN component co ON co.mukey = mu.mukey WHERE mu.mukey = SDA_Get_Mukey_from_intersection_with_WktWgs84('${point}') ORDER BY co.comppct_r DESC`;
  const json = await getJson(fetchImpl, catalog[ID].sourceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format: 'JSON', query }) }, timeoutMs);
  return layer(ID, parseSoils(json).value, { note: 'Dominant soil component at the point; landscaping and drainage context only.' });
}
module.exports = { parseSoils, run };
