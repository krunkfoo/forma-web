const catalog = require('../../data/property-context-providers.json');
const TIMEOUT_MS = 10000;
function layer(id, value, extra = {}) {
  return { id, label: catalog[id].label, value, source: catalog[id].source,
    sourceUrl: catalog[id].sourceUrl, license: catalog[id].license,
    fetchedAt: new Date().toISOString(), confidence: 'contextual', ...extra };
}
async function getJson(fetchImpl, url, options = {}, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchImpl(url, { ...options, signal: controller.signal });
        if (!response.ok) throw new Error('provider unavailable');
        return response.json();
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timed out')); }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
function arcgisUrl(base, lat, lon) {
  const p = new URLSearchParams({ f: 'json', geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'false' });
  return `${base}/query?${p}`;
}
module.exports = { catalog, layer, getJson, arcgisUrl };
