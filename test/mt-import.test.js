const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const csvUnits = require('../lib/csvUnits');
const { app, mt, request, rec, push, uuid, stableId } = t;

before(t.ready);

// ASSUMED header fixtures. I could not check real AppFolio, Buildium or Rentvine exports, so these are plausible
// column names for a unit or rent roll export, not copies of one. Replace them with headers from a real export
// before relying on the detection for a customer.
const ASSUMED = {
  appfolio: ['Property', 'Property Address', 'Unit', 'Bed', 'Bath', 'Sq Ft', 'Status', 'Last Move Out'],
  buildium: ['Property Name', 'Address', 'Unit Number', 'Bedrooms', 'Bathrooms', 'Size', 'Occupancy Status', 'Move Out Date'],
  rentvine: ['Property', 'Street Address', 'Unit Name', 'Beds', 'Baths', 'Square Footage', 'Vacant', 'Vacate Date'],
};
// Column order of every fixture above: property, address, unit, beds, baths, sqft, status, moveOut.
const ORDER = { property: 0, address: 1, unit: 2, beds: 3, baths: 4, sqft: 5, status: 6, moveOut: 7 };

const csv = (headers, rows) => [headers, ...rows].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';
const H = ASSUMED.appfolio;
const ROWS = [
  ['Maple Court', '12 Oak St, Springfield', '4B', '2', '1.5', '900', 'Vacant', '3/15/2026'],
  ['Maple Court', '12 Oak St, Springfield', '5C', '2', '1.5', '900', 'Occupied', ''],
  ['Pine Place', '9 Elm Ave, Springfield', '101', 'Studio', '1', '450', 'Vacant', '2026-02-01'],
];

const jar = (who, companyId) => ({ Cookie: `mt_session=${who.session}` + (companyId ? `; mt_company=${companyId}` : '') });
const upload = (who, companyId, body, { name = 'units.csv', type = 'text/csv', mapping, url = '/app/import/units' } = {}) => {
  const r = request(app).post(url).set(jar(who, companyId)).attach('file', Buffer.isBuffer(body) ? body : Buffer.from(body), { filename: name, contentType: type });
  return mapping ? r.field('mapping', JSON.stringify(mapping)) : r;
};
// Imported records only: a new company already has its settings record.
const written = async (companyId) => (await mt.listRecords(companyId)).filter((r) => ['property', 'floorPlan', 'unit'].includes(r.type)).length;
const live = async (companyId, type) => (await mt.listRecords(companyId)).filter((r) => r.type === type && !r.deletedAt);

test('headers are detected for the three assumed fixtures', () => {
  for (const [name, headers] of Object.entries(ASSUMED)) {
    assert.deepEqual(csvUnits.detectMapping(headers), ORDER, name);
  }
});

test('detection ignores case, spacing and punctuation, uses a column once, and leaves unknowns empty', () => {
  const m = csvUnits.detectMapping(['  UNIT # ', 'sq. ft.', 'PROPERTY ADDRESS', 'Tenant Email', 'Notes']);
  assert.equal(m.unit, 0);
  assert.equal(m.sqft, 1);
  assert.equal(m.address, 2);
  assert.equal(m.property, null);
  assert.equal(csvUnits.detectMapping(['Unit', 'Email Address', 'Street']).address, 2, 'an email address is not the property address');
});

test('the assumed fixtures import end to end', async () => {
  const team = await t.makeTeam('ia');
  for (const [name, headers] of Object.entries(ASSUMED)) {
    const r = await upload(team.manager, team.companyId, csv(headers, [[name + ' Court', `${name} Rd`, '1A', '1', '1', '500', 'Vacant', '']]));
    assert.equal(r.status, 200, name + JSON.stringify(r.body));
    assert.equal(r.body.added, 1, name);
  }
  assert.equal((await live(team.companyId, 'unit')).length, 3);
});

test('a confirmed import writes properties, floor plans and units with the sync ids', async () => {
  const team = await t.makeTeam('ib');
  const r = await upload(team.manager, team.companyId, csv(H, ROWS));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.message, 'Added 3 units to 2 properties. Skipped 0 duplicates.');
  const props = await live(team.companyId, 'property');
  assert.deepEqual(props.map((p) => p.data.name).sort(), ['Maple Court', 'Pine Place']);
  const maple = props.find((p) => p.data.name === 'Maple Court');
  assert.equal(maple.parentId, null);
  assert.equal(maple.data.address, '12 Oak St, Springfield');
  const units = await live(team.companyId, 'unit');
  const u = units.find((x) => x.data.name === '4B');
  assert.equal(u.parentId, maple.id);
  assert.equal(u.id, stableId('unit', maple.id, '4b'));
  assert.equal(u.data.legacyUnassigned, false);
  assert.equal(u.data.moveOutAt, '2026-03-15T00:00:00.000Z');
  assert.equal(units.find((x) => x.data.name === '101').data.moveOutAt, '2026-02-01T00:00:00.000Z');
  assert.equal(units.find((x) => x.data.name === '5C').data.moveOutAt, undefined);
  // The two Maple Court units have the same layout, so they share a floor plan.
  const plans = await live(team.companyId, 'floorPlan');
  const plan = plans.find((p) => p.id === u.data.floorPlanId);
  assert.equal(plan.parentId, maple.id);
  assert.equal(plan.data.beds, 2);
  assert.equal(plan.data.baths, 1.5);
  assert.deepEqual(plan.data.scans, []);
  assert.equal(units.find((x) => x.data.name === '5C').data.floorPlanId, plan.id);
  assert.equal(plans.find((p) => p.id === units.find((x) => x.data.name === '101').data.floorPlanId).data.beds, 0, 'Studio is 0 beds');
});

test('importing the same file again creates no duplicates', async () => {
  const team = await t.makeTeam('ic');
  await upload(team.manager, team.companyId, csv(H, ROWS));
  const before = (await mt.listRecords(team.companyId)).length;
  const again = await upload(team.manager, team.companyId, csv(H, ROWS));
  assert.equal(again.status, 200);
  assert.equal(again.body.message, 'Added 0 units to 0 properties. Skipped 3 duplicates.');
  assert.equal((await mt.listRecords(team.companyId)).length, before);
});

test('dedupe is on address plus unit label, whatever the case, spacing or punctuation', async () => {
  const team = await t.makeTeam('id');
  // A property and unit that came from the phone, under random ids.
  const property = uuid(), unit = uuid();
  const pushed = await push(team.manager, team.companyId, [
    rec('property', property, null, { name: 'Maple (phone)', address: '12 Oak St Springfield' }, 1),
    rec('unit', unit, property, { name: '4B' }, 1),
  ]);
  assert.equal(pushed.status, 200);
  const r = await upload(team.manager, team.companyId, csv(['Property', 'Address', 'Unit'], [
    ['Maple Court', '12 OAK ST., Springfield', ' 4b '],   // the phone's unit
    ['Maple Court', '12 Oak St Springfield', '5C'],       // new unit on the phone's property
    ['Maple Court', '12 Oak St Springfield', '5c'],       // the same row twice in one file
    ['Other', '40 Birch Ln', '4B'],                       // same label, other address: not a duplicate
  ]));
  assert.equal(r.body.message, 'Added 2 units to 2 properties. Skipped 2 duplicates.', JSON.stringify(r.body));
  const props = await live(team.companyId, 'property');
  assert.equal(props.length, 2, 'the phone property was matched by address, not made again');
  assert.equal((await live(team.companyId, 'unit')).filter((u) => u.parentId === property).length, 2);
});

test('rows with no address or unit are counted and left out', async () => {
  const team = await t.makeTeam('ie');
  const r = await upload(team.manager, team.companyId, csv(['Property', 'Address', 'Unit'], [
    ['A', '1 Main St', '1'], ['B', '', '2'], ['C', '3 Main St', ''], ['D', '4 Main St', '4'],
  ]));
  assert.equal(r.status, 200);
  assert.equal(r.body.message, 'Added 2 units to 2 properties. Skipped 0 duplicates. 2 rows had no address or unit and were left out.');
});

test('company isolation: another company with the same file is not deduped against, and nothing leaks', async () => {
  const a = await t.makeTeam('ja'), b = await t.makeTeam('jb');
  await upload(a.manager, a.companyId, csv(H, ROWS));
  const aBefore = JSON.stringify(await mt.listRecords(a.companyId));
  const r = await upload(b.manager, b.companyId, csv(H, ROWS));
  assert.equal(r.body.message, 'Added 3 units to 2 properties. Skipped 0 duplicates.');
  assert.equal(JSON.stringify(await mt.listRecords(a.companyId)), aBefore, 'company A is untouched');
  assert.equal((await live(b.companyId, 'unit')).length, 3);
  // A cookie that names company B does nothing for a member of A.
  const sneaky = await upload(a.manager, b.companyId, csv(H, [['Z', '99 Zed St', '9', '', '', '', '', '']]));
  assert.equal(sneaky.status, 200);
  assert.equal((await live(b.companyId, 'unit')).length, 3, 'nothing was written to B');
  assert.equal((await live(a.companyId, 'unit')).length, 4, 'it went to the caller\'s own company');
});

test('only managers and regional managers can import', async () => {
  const team = await t.makeTeam('ka');
  const body = csv(H, ROWS);
  assert.equal((await request(app).post('/app/import/units').attach('file', Buffer.from(body), 'units.csv')).status, 302);
  assert.equal((await request(app).post('/app/import/units/preview').attach('file', Buffer.from(body), 'units.csv')).status, 302);
  for (const who of [team.walker, team.viewer]) {
    for (const url of ['/app/import/units', '/app/import/units/preview']) {
      assert.equal((await upload(who, team.companyId, body, { url })).status, 403, url);
    }
  }
  assert.equal((await live(team.companyId, 'unit')).length, 0, 'nothing was saved');
  assert.equal((await upload(team.manager, team.companyId, body)).status, 200);
  const reg = await upload(team.regional, team.companyId, csv(H, [['Reg', '5 Reg St', '1', '', '', '', '', '']]));
  assert.equal(reg.status, 200);
});

test('the preview shows the first 10 rows and the guessed mapping, and saves nothing', async () => {
  const team = await t.makeTeam('la');
  const rows = Array.from({ length: 12 }, (_, i) => ['P', `${i + 1} Main St`, `U${i}`, '1', '1', '500', 'Vacant', '']);
  const r = await upload(team.manager, team.companyId, csv(H, rows), { url: '/app/import/units/preview' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.headers, H);
  assert.deepEqual(r.body.mapping, ORDER);
  assert.equal(r.body.rows.length, 10);
  assert.equal(r.body.total, 12);
  assert.deepEqual(r.body.fields.map((f) => [f.key, !!f.required]), [['property', false], ['address', true], ['unit', true], ['beds', false],
    ['baths', false], ['sqft', false], ['status', false], ['moveOut', false]]);
  assert.equal(await written(team.companyId), 0);
});

test('a changed mapping is used, and a bad one is refused', async () => {
  const team = await t.makeTeam('ma');
  const headers = ['Name', 'Where', 'Apt'];
  const rows = [['Maple', '1 Oak St', '2A']];
  const bad = await upload(team.manager, team.companyId, csv(headers, rows));
  assert.equal(bad.status, 400);
  const ok = await upload(team.manager, team.companyId, csv(headers, rows), { mapping: { property: 0, address: 1, unit: 2 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await live(team.companyId, 'property'))[0].data.address, '1 Oak St');
  for (const mapping of [{ address: 1, unit: 9 }, { address: 1, unit: -1 }, { address: 1, unit: 'x' }, '[]']) {
    const r = await upload(team.manager, team.companyId, csv(headers, rows), { mapping });
    assert.equal(r.status, 400, JSON.stringify(mapping));
  }
});

test('a file without a unit or an address column gets a clear error and saves nothing', async () => {
  const team = await t.makeTeam('na');
  for (const [headers, say] of [[['Property', 'Address', 'Beds'], /unit/i], [['Property', 'Unit', 'Beds'], /address/i], [['Name', 'Beds'], /unit.*address|address.*unit/i]]) {
    const r = await upload(team.manager, team.companyId, csv(headers, [['a', 'b', 'c'].slice(0, headers.length)]));
    assert.equal(r.status, 400, headers.join());
    assert.equal(r.body.error, 'missing_columns');
    assert.match(r.body.message, say);
  }
  assert.equal(await written(team.companyId), 0);
});

test('wrong file types are refused', async () => {
  const team = await t.makeTeam('oa');
  const cases = [
    ['units.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('PK\u0003\u0004')],
    ['units.pdf', 'application/pdf', Buffer.from('%PDF-1.4')],
    ['units.csv', 'text/csv', Buffer.from('Unit,Address\u0000\u0001\u0002')],   // named csv, but binary
    ['units.json', 'application/json', Buffer.from('{}')],
  ];
  for (const [name, type, body] of cases) {
    const r = await upload(team.manager, team.companyId, body, { name, type });
    assert.equal(r.status, 415, name);
    assert.equal(r.body.error, 'wrong_type');
    assert.match(r.body.message, /\.csv/);
  }
  const none = await request(app).post('/app/import/units').set(jar(team.manager, team.companyId)).field('mapping', '{}');
  assert.equal(none.status, 400);
  assert.equal(none.body.error, 'no_file');
  assert.equal(await written(team.companyId), 0);
});

test('limits: 5 MB and 5,000 rows', async () => {
  const team = await t.makeTeam('pa');
  const row = (i) => ['P', `${i} Main St`, `U${i}`, '1', '1', '500', 'Vacant', ''];
  const at5000 = await upload(team.manager, team.companyId, csv(H, Array.from({ length: 5000 }, (_, i) => row(i))), { url: '/app/import/units/preview' });
  assert.equal(at5000.status, 200, 'exactly 5,000 rows is allowed');
  assert.equal(at5000.body.total, 5000);
  const over = await upload(team.manager, team.companyId, csv(H, Array.from({ length: 5001 }, (_, i) => row(i))));
  assert.equal(over.status, 413);
  assert.equal(over.body.error, 'too_many_rows');
  assert.match(over.body.message, /5,000/);
  const big = await upload(team.manager, team.companyId, Buffer.concat([Buffer.from(csv(H, [row(1)])), Buffer.alloc(5 * 1024 * 1024, 32)]));
  assert.equal(big.status, 413);
  assert.equal(big.body.error, 'too_large');
  assert.match(big.body.message, /5 MB/);
  assert.equal(await written(team.companyId), 0, 'a refused file saves nothing');
});

test('quoted cells, a BOM and Windows line endings are read', async () => {
  const team = await t.makeTeam('qa');
  const text = '﻿Property,Address,Unit\r\n"Maple, Court","12 Oak St, ""Rear""",4B\r\n';
  const r = await upload(team.manager, team.companyId, text);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = (await live(team.companyId, 'property'))[0];
  assert.equal(p.data.name, 'Maple, Court');
  assert.equal(p.data.address, '12 Oak St, "Rear"');
});
