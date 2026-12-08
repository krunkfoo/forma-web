const { catalog, layer, getJson } = require('./common');
const ID = 'usgs_elevation';
function parseElevation(json) {
  const value = Number(json?.value ?? json?.USGS_Elevation_Point_Query_Service?.Elevation_Query?.Elevation);
  if (!Number.isFinite(value) || value <= -9999) throw new Error('missing elevation');
  return value;
}
async function run(lat, lon, fetchImpl, timeoutMs) {
  const offset = 40 / 111320;
  const points = Array.from({ length: 25 }, (_, i) => {
    const y = Math.floor(i / 5) - 2, x = i % 5 - 2;
    return [lat + y * offset / 2, lon + x * offset / (2 * Math.cos(lat * Math.PI / 180))];
  });
  const heights = await Promise.all(points.map(async ([y, x]) => {
    const url = new URL(catalog[ID].sourceUrl);
    url.search = new URLSearchParams({ x: String(x), y: String(y), units: 'Feet', wkid: '4326' }).toString();
    return parseElevation(await getJson(fetchImpl, url.toString(), {}, timeoutMs));
  }));
  const feetFall = Math.max(...heights) - Math.min(...heights);
  const grades = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    const i = y * 5 + x;
    if (x < 4) grades.push(Math.abs(heights[i] - heights[i + 1]) / (20 * 3.28084) * 100);
    if (y < 4) grades.push(Math.abs(heights[i] - heights[i + 5]) / (20 * 3.28084) * 100);
  }
  const averageGrade = grades.reduce((sum, grade) => sum + grade, 0) / grades.length;
  return layer(ID, { elevationFeet: heights[12], maxFallFeet: +feetFall.toFixed(1), averageGradePercent: +averageGrade.toFixed(1) },
    { units: 'feet and percent', note: 'Approximate 5 × 5 elevation grid over ±40 m; ~20 m point spacing. Terrain context only, not a site measurement.' });
}
module.exports = { parseElevation, run };
