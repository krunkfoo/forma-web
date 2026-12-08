const elevation = require('./usgsElevation');
const lidar = require('./usgsLidarCoverage');
const flood = require('./femaFloodZone');
const fire = require('./calFireFhsz');
const soils = require('./usdaSoils');
const buildings = require('./buildingFootprints');
const providers = [
  ['usgs_elevation', elevation], ['usgs_lidar_coverage', lidar], ['fema_flood_zone', flood],
  ['cal_fire_fhsz', fire], ['usda_soils', soils], ['building_footprints', buildings],
];
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
function createService({ fetchImpl = global.fetch, now = Date.now, timeoutMs = 10000, buildingEndpoint = process.env.OVERTURE_BUILDINGS_ENDPOINT } = {}) {
  const cache = new Map();
  async function get(lat, lon) {
    const key = `${lat.toFixed(5)},${lon.toFixed(5)}`;
    const existing = cache.get(key);
    if (existing && existing.expires > now()) return existing.promise;
    const promise = (async () => {
      const results = await Promise.all(providers.map(async ([id, provider]) => {
        try { return { id, layer: await provider.run(lat, lon, fetchImpl, timeoutMs, buildingEndpoint) }; }
        catch (error) { return { id, error: error?.message === 'timed out' ? `Provider timed out after ${timeoutMs / 1000} seconds.` : 'Provider data unavailable.' }; }
      }));
      return { layers: results.filter(r => r.layer).map(r => r.layer), errors: results.filter(r => r.error).map(r => ({ id: r.id, message: r.error })) };
    })();
    cache.set(key, { expires: now() + TTL_MS, promise });
    return promise;
  }
  return { get };
}
module.exports = { createService };
