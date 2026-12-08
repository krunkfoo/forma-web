const catalog = require('../../data/parcel-providers.json');
const UNAVAILABLE = { available: false, message: "Parcel lines aren't available for this county yet." };

function providerFor(lat, lon) {
  return ['sonoma', 'sanFrancisco'].find(id => {
    const [west, south, east, north] = catalog[id].bounds;
    return lon >= west && lon <= east && lat >= south && lat <= north;
  });
}
function areaAcres(ring) {
  if (!Array.isArray(ring) || ring.length < 4) throw Error('invalid parcel geometry');
  const rad = Math.PI / 180, radius = 6378137;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (!Array.isArray(a) || !Array.isArray(b) || !a.every(Number.isFinite) || !b.every(Number.isFinite)) throw Error('invalid parcel geometry');
    let delta = (b[0] - a[0]) * rad;
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    sum += delta * (2 + Math.sin(a[1] * rad) + Math.sin(b[1] * rad));
  }
  return Math.round(Math.abs(sum * radius * radius / 2 / 4046.8564224) * 100) / 100;
}
function fact(id, value, source, confidence = 'county record') {
  return value === undefined || value === null || value === '' ? null : { id, value, source, confidence };
}
function query(base, params) { return `${base}?${new URLSearchParams(params)}`; }
async function request(fetchImpl, url, timeoutMs, binary = false) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const res = await fetchImpl(url, { signal: controller.signal });
        if (!res.ok) throw Error('provider unavailable');
        if (binary) {
          if (!/^image\/png\b/i.test(res.headers?.get('content-type') || '')) throw Error('invalid aerial image');
          const bytes = Buffer.from(await res.arrayBuffer());
          if (bytes.length > 10 * 1024 * 1024) throw Error('aerial image too large');
          return bytes;
        }
        const data = await res.json();
        if (data?.error) throw Error('provider unavailable');
        return data;
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(Error('provider timed out')); }, timeoutMs); })
    ]);
  } finally { clearTimeout(timer); }
}
module.exports = { catalog, UNAVAILABLE, providerFor, areaAcres, fact, query, request };
