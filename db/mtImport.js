// Writes imported units as property, floorPlan and unit records through db/mt.js applyRecords, so the sync rules (roles,
// parents, last-write-wins) apply as they do for a phone. It has no SQL of its own; every read and write names the company
// through mt.listRecords and mt.applyRecords. Ids are made with StableID, so importing the same file again lands on the
// same ids, and units that came from a phone (random ids) are matched by address plus unit label.
const mt = require('./mt');
const { stableId } = require('../lib/stableId');
const { ImportError, addrKey, unitKey } = require('../lib/csvUnits');

const BATCH = 200; // the same cap as a sync push

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// `units` comes from csvUnits.toUnits. Returns { added, properties, skipped, message }.
async function importUnits(companyId, actor, role, units, invalid = 0) {
  const stored = new Map((await mt.listRecords(companyId)).map((r) => [r.id, r]));
  const live = (id) => stored.has(id) && !stored.get(id).deletedAt;
  const props = new Map();   // address key -> property id
  const have = new Set();    // `${propertyId}|${unit key}` of the units already there
  for (const r of stored.values()) {
    if (r.deletedAt) continue;
    if (r.type === 'property' && r.data.address && !props.has(addrKey(r.data.address))) props.set(addrKey(r.data.address), r.id);
    if (r.type === 'unit') have.add(`${r.parentId}|${unitKey(r.data.name)}`);
  }

  const records = [];
  const put = (type, id, parentId, data) => {
    const was = stored.get(id); // a removed record of the same id is brought back, so its time must be later
    records.push({ type, id, parentId, updatedAt: new Date(Math.max(Date.now(), was ? Date.parse(was.updatedAt) + 1 : 0)).toISOString(), deletedAt: null, data });
    stored.set(id, { id, updatedAt: records[records.length - 1].updatedAt, deletedAt: null });
  };
  const touched = new Set();
  let added = 0, skipped = 0;

  for (const u of units) {
    let propertyId = props.get(u.addrKey);
    if (!propertyId) {
      propertyId = stableId('property', u.addrKey);
      props.set(u.addrKey, propertyId);
      if (!live(propertyId)) put('property', propertyId, null, { name: u.property, address: u.address });
    }
    const id = stableId('unit', propertyId, u.unitKey);
    const key = `${propertyId}|${u.unitKey}`;
    if (have.has(key) || live(id)) { skipped++; continue; }
    have.add(key);

    const data = { name: u.unit, legacyUnassigned: false, ...(u.moveOutAt && { moveOutAt: u.moveOutAt }) };
    if (u.beds != null || u.baths != null) {
      const name = [u.beds != null && (u.beds === 0 ? 'Studio' : `${u.beds} bed`), u.baths != null && `${u.baths} bath`].filter(Boolean).join(', ');
      const planId = stableId('floorPlan', propertyId, name.toLowerCase());
      if (!live(planId)) put('floorPlan', planId, propertyId, { name, ...(u.beds != null && { beds: u.beds }), ...(u.baths != null && { baths: u.baths }), scans: [] });
      data.floorPlanId = planId;
    }
    put('unit', id, propertyId, data);
    touched.add(propertyId);
    added++;
  }

  for (let i = 0; i < records.length; i += BATCH) {
    const results = await mt.applyRecords(companyId, actor, role, records.slice(i, i + BATCH));
    if (results.some((r) => r.status !== 'applied')) {
      throw new ImportError(500, 'not_saved', 'The import could not be saved. Some units may have been added; import the same file again to finish it, and nothing will be duplicated.');
    }
  }
  const message = `Added ${plural(added, 'unit', 'units')} to ${plural(touched.size, 'property', 'properties')}. Skipped ${plural(skipped, 'duplicate', 'duplicates')}.`
    + (invalid ? ` ${plural(invalid, 'row', 'rows')} had no address or unit and ${invalid === 1 ? 'was' : 'were'} left out.` : '');
  return { added, properties: touched.size, skipped, invalid, message };
}

module.exports = { importUnits };
