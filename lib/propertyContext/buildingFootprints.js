const { layer, getJson } = require('./common');
const ID = 'building_footprints';
function parseBuildings(json) {
  if (!Array.isArray(json?.features)) throw new Error('missing building features');
  return { value: { count: json.features.length } };
}
async function run(lat, lon, fetchImpl, timeoutMs, endpoint) {
  if (!endpoint) return null;
  const url = new URL(endpoint);
  url.searchParams.set('lat', String(lat)); url.searchParams.set('lon', String(lon)); url.searchParams.set('radiusMeters', '100');
  return layer(ID, parseBuildings(await getJson(fetchImpl, url.toString(), {}, timeoutMs)).value,
    { note: 'Nearby footprints from configured Overture extract; verify geometry against imagery.' });
}
module.exports = { parseBuildings, run };
