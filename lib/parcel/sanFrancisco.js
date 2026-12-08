const { catalog, areaAcres, fact, query, request } = require('./common');
const config = catalog.sanFrancisco;
async function get(lat, lon, fetchImpl, timeoutMs, fetchedAt, lookupApn = null) {
  let point = `POINT(${lon} ${lat})`;
  const url = query(config.parcelUrl, {
    '$select': 'blklot,mapblklot,shape,zoning_code,zoning_district',
    '$where': lookupApn ? `date_rec_drop IS NULL AND blklot='${lookupApn.replace(/'/g, "''")}'` : `date_rec_drop IS NULL AND intersects(shape, '${point}')`, '$limit': '1'
  });
  const rows = await request(fetchImpl, url, timeoutMs);
  const row = rows?.[0];
  if (!row) return null;
  const ring = (row.shape || row.the_geom)?.coordinates?.[0]?.[0]?.[0] instanceof Array
    ? (row.shape || row.the_geom).coordinates[0][0] : (row.shape || row.the_geom)?.coordinates?.[0];
  const apn = row.blklot || row.mapblklot;
  if (lookupApn && ring?.length) { const center = ring.reduce((a,p)=>[a[0]+p[0],a[1]+p[1]],[0,0]).map(v=>v/ring.length); point = `POINT(${center[0]} ${center[1]})`; }
  if (!apn || !ring) throw Error('invalid parcel record');
  const source = config.source;
  const facts = [];
  let zoning = row.zoning_code || row.zoning_district;
  try {
    const zoneRows = await request(fetchImpl, query(config.zoningUrl, {
      '$select': 'zoning,districtname', '$where': `intersects(the_geom, '${point}')`, '$limit': '1'
    }), timeoutMs);
    zoning = zoneRows?.[0]?.zoning || zoning;
  } catch { /* Parcel zoning is an allowed fallback. */ }
  facts.push(fact('zoning', zoning, source));
  try {
    const rollRows = await request(fetchImpl, query(config.assessorUrl, {
      '$select': 'parcel_number,year_property_built,number_of_units,use_definition,property_class_code_definition,closed_roll_year',
      '$where': `parcel_number='${String(apn).replace(/'/g, "''")}'`, '$order': 'closed_roll_year DESC', '$limit': '1'
    }), timeoutMs);
    const roll = rollRows?.[0];
    if (roll) {
      facts.unshift(fact('propertyType', roll.property_class_code_definition, source));
      facts.push(fact('landUse', roll.use_definition, source));
      const year = Number(roll.year_property_built);
      facts.push(fact('yearBuilt', Number.isInteger(year) && year > 1600 ? year : null, source));
      const units = Number(roll.number_of_units);
      facts.push(fact('units', Number.isInteger(units) && units >= 0 ? units : null, source));
    }
  } catch { /* Assessor facts are optional. */ }
  return { parcel: { apn: String(apn), ring, areaAcres: areaAcres(ring), source, sourceUrl: config.parcelUrl, fetchedAt, note: 'County record, not a survey' }, facts: facts.filter(Boolean) };
}
module.exports = { get };
