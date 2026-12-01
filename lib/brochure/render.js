// renderBrochure(doc, opts) -> one self-contained html string (css inline, photos as the document gives them).
// This file turns a normalised document into the numbers and words a page shows, and the views in views/brochure
// only lay them out. A fact the document does not have is left out, never filled in. With opts.draft a short
// "Add ..." prompt stands where the key ones would be, so an editor can see what is still missing.
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { normalise, SECTIONS } = require('./schema');
const plan = require('./plan');

const VIEWS = path.join(__dirname, '../../views/brochure');
const CSS = fs.readFileSync(path.join(VIEWS, 'brochure.css'), 'utf8');
const LANDSCAPE = ['commercial-flyer', 'commercial-om-lite'];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const has = (v) => v !== undefined && v !== null;
const int = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
const money = (n, cents) => '$' + n.toLocaleString('en-US', cents ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
// Floors to a flyer page: two side by side while each is short enough for its room table to fit under its plan, else one.
const floorPages = (floors) => floors.reduce((out, fl) => {
  const last = out[out.length - 1];
  if (last && last.length === 1 && last[0].rooms.length <= 5 && fl.rooms.length <= 5) last.push(fl);
  else out.push([fl]);
  return out;
}, []);
const even = (n) => (n > 1 ? n - (n % 2) : n);

// The price lines of the listing. Hidden ones are not here at all. "On request" says so without the number, and a
// shown price with no number is a prompt in a draft and nothing otherwise.
function prices(d, draft) {
  const residential = d.template === 'residential-leave-behind';
  const { sale, lease } = d.property.listing;
  const out = [];
  if (sale && sale.display !== 'hide') {
    if (sale.display === 'on_request') out.push({ label: residential ? '' : 'Sale', text: 'Price on request' });
    else if (has(sale.price)) out.push({ label: residential ? 'Offered at' : 'Sale', text: money(sale.price) });
    else if (draft) out.push({ label: 'Sale', add: 'Add price' });
  }
  if (lease && lease.display !== 'hide') {
    const note = [lease.leaseType, lease.term].filter(Boolean).join(' · ');
    if (lease.display === 'on_request') out.push({ label: 'Lease', text: 'Rate on request', note });
    else if (has(lease.rate)) out.push({ label: 'Lease', text: money(lease.rate, lease.per === 'sf_yr' || !Number.isInteger(lease.rate)) + (lease.per === 'sf_yr' ? ' / SF / yr' : ' / month'), note });
    else if (draft) out.push({ label: 'Lease', add: 'Add rate' });
  }
  return out;
}

// The stat tiles: value, unit, label, a measured mark. Missing ones are left out, or a prompt in a draft (ask: true).
function tiles(d, draft) {
  const f = d.property.facts;
  const sf = (x) => x && { value: int(x.value), unit: 'SF', mark: x.source === 'measured' };
  const ft = (x) => x && { value: int(x.value), unit: 'ft', mark: x.source === 'measured' };
  const plain = (x) => has(x) && { value: String(x) };
  const sized = (x) => has(x) && { value: int(x), unit: 'SF' };
  const defs = d.template === 'residential-leave-behind'
    ? [['Beds', plain(f.beds), 'beds'], ['Baths', plain(f.baths), 'baths'], ['Square feet', sf(f.buildingSf), 'square feet'], ['Ceilings', ft(f.ceilingFt), 'ceiling height']]
    : [['Building SF', sf(f.buildingSf), 'building SF'], ['Keys', plain(f.keys)], ['Lot SF', sized(f.lotSf)], ['Clear height', ft(f.ceilingFt)],
      ['Year built', plain(f.yearBuilt), 'year built'], ['Zoning', f.zoning && { value: f.zoning }, 'zoning'], ['Floors', plain(f.floors)], ['Suites', plain(f.suites)]];
  return defs.flatMap(([label, t, ask]) => (t ? [{ label, ...t }] : draft && ask ? [{ label, add: 'Add ' + ask }] : []));
}

// Key and value rows for the offering and detail tables. Same rule: a missing fact is no row.
function rows(d, floors, ribbon, list) {
  const f = d.property.facts;
  const l = d.property.listing;
  const t = (label, x, mark) => (x ? [{ k: label, v: x, mark: !!mark }] : []);
  const priceRows = list.filter((p) => p.text).map((p) => ({ k: p.label + (p.label === 'Sale' ? ' price' : p.label === 'Lease' ? ' rate' : ''), v: p.text }));
  const lease = l.lease && l.lease.display !== 'hide' ? l.lease : null;
  return {
    terms: [...t('Listing', ribbon), ...priceRows, ...t('Lease type', lease && lease.leaseType), ...t('Term', lease && lease.term)],
    facts: [
      ...t('Building area', f.buildingSf && int(f.buildingSf.value) + ' SF', f.buildingSf && f.buildingSf.source === 'measured'),
      ...t('Keys', has(f.keys) && String(f.keys)),
      ...t('Lot size', has(f.lotSf) && int(f.lotSf) + ' SF'),
      ...t('Year built', has(f.yearBuilt) && String(f.yearBuilt)),
      ...t('Zoning', f.zoning),
      ...t('Floors', has(f.floors) && String(f.floors)),
      ...t('Suites', has(f.suites) && String(f.suites)),
      ...t('Clear height', f.ceilingFt && int(f.ceilingFt.value) + ' ft', f.ceilingFt && f.ceilingFt.source === 'measured'),
      ...floors.filter((fl) => fl.total).map((fl) => ({ k: fl.floor + ' floor area', v: int(fl.total) + ' SF', mark: fl.allMeasured })),
    ],
  };
}

function floorsOf(d) {
  return d.floorplans.map((fp) => {
    const list = fp.rooms.map((r) => ({ name: r.name, dims: plan.dims(r), sf: r.sf, measured: r.source === 'measured' }));
    const total = list.reduce((a, r) => a + r.sf, 0);
    return { floor: fp.floor, svg: fp.svg || plan.schematic(fp.rooms, fp.floor), rooms: list, total,
      allMeasured: list.length > 0 && list.every((r) => r.measured), drawn: !fp.svg };
  }).filter((fl) => fl.svg || fl.rooms.length);
}

function model(d, draft) {
  const photos = d.photos;
  const hero = photos.find((p) => p.role === 'cover') || photos[0] || null;
  const rest = photos.filter((p) => p !== hero);
  const { sale, lease } = d.property.listing;
  const ribbon = sale && lease ? 'For Sale or Lease' : sale ? 'For Sale' : lease ? 'For Lease' : '';
  const floors = floorsOf(d);
  const list = prices(d, draft);
  const chosen = d.sectionOrder.filter((s, i, all) => all.indexOf(s) === i);
  const a = d.agent;
  const v = {
    d, draft, css: CSS, landscape: LANDSCAPE.includes(d.template),
    accent: d.style.accent, face: d.style.display,
    name: d.property.address + (d.property.unit ? ', ' + d.property.unit : ''),
    place: d.property.city || '',
    ribbon, prices: list, tiles: tiles(d, draft), floors, hero, rest,
    order: [...chosen, ...SECTIONS[d.template].filter((s) => !chosen.includes(s))],
    agent: { ...a, initials: a.brokerage.split(/\s+/).slice(0, 2).map((w) => w[0].toUpperCase()).join('') },
    add: (what) => (draft ? `<span class="add">Add ${esc(what)}</span>` : ''),
    even,
  };
  Object.assign(v, rows(d, floors, ribbon, list));
  v.pages = floorPages(floors);
  v.total = d.template === 'residential-leave-behind' ? 2
    : d.template === 'commercial-flyer' ? 2 + v.pages.length
      : 4 + floors.length;  // cover, summary, details, one page a floor, location and contact
  return v;
}

function renderBrochure(doc, opts = {}) {
  const d = normalise(doc);
  const file = path.join(VIEWS, d.template + '.ejs');
  return ejs.render(fs.readFileSync(file, 'utf8'), { v: model(d, !!opts.draft) }, { filename: file });
}

module.exports = { renderBrochure };
