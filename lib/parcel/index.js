const crypto = require('node:crypto');
const { catalog, UNAVAILABLE, providerFor, query, request } = require('./common');
const adapters = { sonoma: require('./sonoma'), sanFrancisco: require('./sanFrancisco') };
const ROOF_TTL = 90 * 24 * 60 * 60 * 1000;

function createService({ fetchImpl = global.fetch, now = Date.now, timeoutMs = 10000 } = {}) {
  const roofs = new Map();
  async function get(lat, lon) {
    const id = providerFor(lat, lon);
    if (!id) return { ...UNAVAILABLE };
    let result;
    try { result = await adapters[id].get(lat, lon, fetchImpl, timeoutMs, new Date(now()).toISOString()); }
    catch { return { ...UNAVAILABLE }; }
    if (!result) return { ...UNAVAILABLE };
    const key = crypto.createHash('sha256').update(`${id}:${result.parcel.apn}`).digest('hex');
    let cached = roofs.get(key);
    if (!cached || cached.expires <= now()) {
      const ring = result.parcel.ring;
      const lons = ring.map(p => p[0]), lats = ring.map(p => p[1]);
      const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
      const dx = 15 / (111320 * Math.cos(midLat * Math.PI / 180)), dy = 15 / 110574;
      const bbox = [Math.min(...lons) - dx, Math.min(...lats) - dy, Math.max(...lons) + dx, Math.max(...lats) + dy];
      try {
        const bytes = await request(fetchImpl, query(`${catalog.roof.url}/exportImage`, {
          bbox: bbox.join(','), bboxSR: '4326', imageSR: '4326', size: '1024,1024', format: 'png', f: 'image'
        }), timeoutMs, true);
        let year = null;
        try {
          const center = `${(Math.min(...lons) + Math.max(...lons)) / 2},${midLat}`;
          const info = await request(fetchImpl, query(`${catalog.roof.url}/identify`, {
            geometry: center, geometryType: 'esriGeometryPoint', returnGeometry: 'false', returnCatalogItems: 'true', f: 'json'
          }), timeoutMs);
          const rawYear = info.catalogItems?.features?.[0]?.attributes?.Year ?? info.properties?.Year;
          const number = Number(rawYear);
          if (Number.isInteger(number) && number >= 2000 && number <= new Date(now()).getUTCFullYear()) year = number;
        } catch { /* Acquisition year may be absent in the image catalog. */ }
        cached = { bytes, year, expires: now() + ROOF_TTL };
        roofs.set(key, cached);
      } catch { cached = null; }
    }
    result.roofImage = cached ? {
      url: `/api/mt/parcel/roof/${key}`, source: catalog.roof.source, sourceUrl: catalog.roof.url,
      license: catalog.roof.license, year: cached.year, label: `USDA NAIP aerial, year ${cached.year ?? 'unknown'}. Picture only, not used for measurement.`
    } : null;
    return result;
  }
  async function getByApn(apn, county) {
    if (!adapters[county] || !/^[A-Za-z0-9-]{1,40}$/.test(apn)) return { ...UNAVAILABLE };
    try { return await adapters[county].get(null, null, fetchImpl, timeoutMs, new Date(now()).toISOString(), apn) || { ...UNAVAILABLE }; }
    catch { return { ...UNAVAILABLE }; }
  }
  function getRoof(key) {
    const entry = roofs.get(key);
    return entry && entry.expires > now() ? entry.bytes : null;
  }
  return { get, getByApn, getRoof };
}
module.exports = { createService };
