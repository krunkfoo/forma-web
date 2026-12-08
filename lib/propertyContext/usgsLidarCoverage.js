const { catalog, layer, getJson } = require('./common');
const ID = 'usgs_lidar_coverage';
function parseCoverage(json) {
  if (!Array.isArray(json?.items)) throw new Error('missing products');
  const matches = json.items.filter(item => /lidar point cloud|\bLPC\b|digital elevation model|\bDEM\b/i.test(item.title || item.datasets || ''));
  const newest = matches.sort((a, b) => String(b.publicationDate || b.lastUpdated || '').localeCompare(String(a.publicationDate || a.lastUpdated || '')))[0];
  return { value: { project: newest?.title || null, year: Number(String(newest?.publicationDate || newest?.lastUpdated || '').slice(0, 4)) || null, dem1m: matches.some(i => /DEM.*1\s*m|1\s*m.*DEM|1 meter/i.test(i.title || '')), lidar: matches.some(i => /Lidar Point Cloud|\bLPC\b/i.test(i.title || '')) } };
}
async function run(lat, lon, fetchImpl, timeoutMs) {
  const dy = 100 / 111320, dx = dy / Math.cos(lat * Math.PI / 180);
  const url = new URL(catalog[ID].sourceUrl);
  url.search = new URLSearchParams({ bbox: [lon - dx, lat - dy, lon + dx, lat + dy].join(','), datasets: 'Lidar Point Cloud (LPC),Digital Elevation Model (DEM) 1 meter', max: '100' }).toString();
  return layer(ID, parseCoverage(await getJson(fetchImpl, url.toString(), {}, timeoutMs)).value, { note: 'Products intersecting an approximate ±100 m box; coverage and availability should be checked at source.' });
}
module.exports = { parseCoverage, run };
