const { catalog, areaAcres, fact, query, request } = require('./common');
const config = catalog.sonoma;
async function get(lat, lon, fetchImpl, timeoutMs, fetchedAt, apn = null) {
  const url = query(`${config.parcelUrl}/query`, {
    ...(apn ? { where: `APN='${apn.replace(/'/g, "''")}'` } : { geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' }),
    outFields: config.parcelFields, returnGeometry: 'true', outSR: '4326', f: 'json'
  });
  const data = await request(fetchImpl, url, timeoutMs);
  const feature = data.features?.[0];
  if (!feature) return null;
  const a = feature.attributes || {};
  const ring = feature.geometry?.rings?.[0];
  if (!a.APN || !ring) throw Error('invalid parcel record');
  let recordedAcres;
  try {
    const lotUrl = query(`${config.lotUrl}/query`, {
      ...(apn ? { where: `APN='${apn.replace(/'/g, "''")}'` } : { geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' }),
      outFields: config.lotFields, returnGeometry: 'false', f: 'json'
    });
    const lot = await request(fetchImpl, lotUrl, timeoutMs);
    const matching = lot.features?.find(f => f.attributes?.APN === a.APN);
    const n = Number(matching?.attributes?.LandSizeAcres ?? matching?.attributes?.LotSizeAcres);
    if (Number.isFinite(n) && n > 0) recordedAcres = n;
  } catch { /* Lot size is optional. */ }
  const source = config.source;
  return {
    parcel: { apn: String(a.APN), ring, areaAcres: areaAcres(ring), ...(recordedAcres ? { recordedAcres } : {}), source, sourceUrl: config.parcelUrl, fetchedAt, note: 'County record, not a survey' },
    facts: [fact('propertyType', a.Description, source), fact('zoning', a.PRMDZoning, source), fact('landUse', a.PRMDLandUse, source),
      fact('yearBuilt', a.YearBuilt, source), fact('jurisdiction', a.Jurisdiction, source), fact('fireAgency', a.FireAgency, source)].filter(Boolean)
  };
}
module.exports = { get };
