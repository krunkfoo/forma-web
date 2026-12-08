const { catalog, layer, getJson, arcgisUrl } = require('./common');
const ID = 'fema_flood_zone';
function parseFlood(json) {
  if (!Array.isArray(json?.features)) throw new Error('missing flood features');
  const a = json.features[0]?.attributes;
  return { value: { zone: a?.FLD_ZONE || null, sfha: a ? /^(T|Y|YES|TRUE|1)$/i.test(String(a.SFHA_TF)) : null } };
}
async function run(lat, lon, fetchImpl, timeoutMs) {
  return layer(ID, parseFlood(await getJson(fetchImpl, arcgisUrl(catalog[ID].sourceUrl, lat, lon), {}, timeoutMs)).value,
    { note: 'Screening context only; confirm on the official FEMA map.' });
}
module.exports = { parseFlood, run };
