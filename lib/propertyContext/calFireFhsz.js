const { catalog, layer, getJson, arcgisUrl } = require('./common');
const ID = 'cal_fire_fhsz';
function parseFire(json) {
  if (!Array.isArray(json?.features)) throw new Error('missing fire features');
  const a = json.features[0]?.attributes;
  return { value: a?.FHSZ || a?.FHSZ_Description || a?.HAZ_CLASS || null };
}
async function run(lat, lon, fetchImpl, timeoutMs) {
  if (lat < 32.5 || lat > 42.1 || lon < -124.5 || lon > -114.1) return null;
  const zone = parseFire(await getJson(fetchImpl, arcgisUrl(catalog[ID].sourceUrl, lat, lon), {}, timeoutMs)).value;
  return zone ? layer(ID, zone, { note: 'State data; check the official map.' }) : null;
}
module.exports = { parseFire, run };
