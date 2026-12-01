// The brochure document: one JSON shape that every brochure template renders, and that the AI endpoint writes.
// validate() lists what is wrong, normalise() returns a clean copy with defaults or throws a BrochureError.
// The document holds content only. The one layout field is sectionOrder, and the look is style (accent, display face).
// Unknown keys are dropped, not rejected, so a model that adds one is not refused for it.
const TEMPLATES = ['residential-leave-behind', 'commercial-flyer', 'commercial-om-lite'];
const KINDS = ['residential', 'commercial'];
const DISPLAYS = ['show', 'on_request', 'hide'];
const SOURCES = ['measured', 'agent'];
const ROLES = ['cover', 'interior', 'exterior'];
// The blocks sectionOrder can move, per template. A block left out keeps its place after the named ones.
const SECTIONS = {
  'residential-leave-behind': ['floorplan', 'photos', 'highlights'],
  'commercial-flyer': ['summary', 'highlights', 'photos'],
  'commercial-om-lite': ['summary', 'details', 'floorplans'],
};
const DEFAULT_STYLE = { accent: '#1f3a5f', display: 'serif' };
const DISCLAIMERS = {
  residential: 'Square footage, room dimensions and other figures are approximate and have not been independently verified. '
    + 'Measured values come from a scan and may differ from public records or an appraisal. Buyers should verify everything '
    + 'that matters to them. Subject to errors, omissions, price change and withdrawal without notice. Equal Housing Opportunity.',
  commercial: 'The information in this brochure comes from sources believed to be reliable but is not guaranteed. Square footage, '
    + 'room dimensions and other figures are approximate and should be verified independently by any prospective buyer or tenant. '
    + 'Offered subject to errors, omissions, change of price or terms, prior sale or lease, and withdrawal without notice.',
};

class BrochureError extends Error {
  constructor(errors) {
    super('Invalid brochure document: ' + errors.map((e) => `${e.path}: ${e.message}`).join('; '));
    this.errors = errors;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const has = (v) => v !== null && v !== undefined;
const text = (v) => (isStr(v) ? v.trim() : '');

const URL_OK = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp|svg\+xml);|\/(?!\/))/i;
// The plan svg is written into the page as it is, so anything that can run or fetch is refused.
const SVG_OK = /^\s*<svg[\s>]/i;
const SVG_BAD = /<script|<foreignobject|<iframe|<object|<embed|<style|\son[a-z]+\s*=|javascript:|(?:xlink:)?href\s*=\s*["']?\s*(?!#)/i;

function validate(doc) {
  const errors = [];
  const bad = (path, message) => errors.push({ path, message });
  const need = (v, path, what, test) => { if (!test(v)) bad(path, `${what} is required`); return test(v); };
  const num = (v, path, { min = 0, int = false } = {}) => {
    if (!has(v)) return;
    if (!isNum(v) || v < min || (int && !Number.isInteger(v))) bad(path, `must be ${int ? 'a whole ' : 'a '}number of at least ${min}`);
  };
  const str = (v, path) => { if (has(v) && !isStr(v)) bad(path, 'must be text'); };
  const oneOf = (v, list, path) => { if (!list.includes(v)) bad(path, `must be one of ${list.join(', ')}`); };
  const sourced = (v, path) => {
    if (!has(v)) return;
    if (!isObj(v)) return bad(path, 'must be { value, source }');
    if (!isNum(v.value) || v.value <= 0) bad(`${path}.value`, 'must be a positive number');
    oneOf(v.source, SOURCES, `${path}.source`);
  };

  if (!isObj(doc)) return { ok: false, errors: [{ path: '', message: 'must be an object' }] };
  oneOf(doc.template, TEMPLATES, 'template');
  need(doc.headline, 'headline', 'headline', (v) => isStr(v) && v.trim());
  str(doc.intro, 'intro');
  str(doc.disclaimer, 'disclaimer');

  const p = doc.property;
  if (!isObj(p)) bad('property', 'is required');
  else {
    need(p.address, 'property.address', 'address', (v) => isStr(v) && v.trim());
    str(p.unit, 'property.unit');
    str(p.city, 'property.city');
    oneOf(p.kind, KINDS, 'property.kind');
    const l = p.listing;
    if (!isObj(l)) bad('property.listing', 'is required (it may be empty)');
    else {
      if (has(l.sale)) {
        if (!isObj(l.sale)) bad('property.listing.sale', 'must be an object');
        else { num(l.sale.price, 'property.listing.sale.price'); oneOf(l.sale.display, DISPLAYS, 'property.listing.sale.display'); }
      }
      if (has(l.lease)) {
        if (!isObj(l.lease)) bad('property.listing.lease', 'must be an object');
        else {
          num(l.lease.rate, 'property.listing.lease.rate');
          oneOf(l.lease.per, ['month', 'sf_yr'], 'property.listing.lease.per');
          oneOf(l.lease.display, DISPLAYS, 'property.listing.lease.display');
          str(l.lease.leaseType, 'property.listing.lease.leaseType');
          str(l.lease.term, 'property.listing.lease.term');
        }
      }
    }
    const f = p.facts;
    if (!isObj(f)) bad('property.facts', 'is required (it may be empty)');
    else {
      num(f.beds, 'property.facts.beds');
      num(f.baths, 'property.facts.baths');
      num(f.lotSf, 'property.facts.lotSf', { min: 1 });
      num(f.yearBuilt, 'property.facts.yearBuilt', { min: 1600, int: true });
      num(f.suites, 'property.facts.suites', { int: true });
      num(f.floors, 'property.facts.floors', { min: 1, int: true });
      num(f.keys, 'property.facts.keys', { min: 1, int: true });
      str(f.zoning, 'property.facts.zoning');
      sourced(f.buildingSf, 'property.facts.buildingSf');
      sourced(f.ceilingFt, 'property.facts.ceilingFt');
    }
  }

  if (has(doc.highlights) && (!Array.isArray(doc.highlights) || doc.highlights.some((h) => !isStr(h)))) bad('highlights', 'must be a list of text');
  if (has(doc.sectionOrder)) {
    if (!Array.isArray(doc.sectionOrder)) bad('sectionOrder', 'must be a list of section names');
    else {
      const known = new Set(Object.values(SECTIONS).flat());
      doc.sectionOrder.forEach((s, i) => { if (!known.has(s)) bad(`sectionOrder[${i}]`, `unknown section "${s}"`); });
    }
  }

  if (has(doc.photos)) {
    if (!Array.isArray(doc.photos)) bad('photos', 'must be a list');
    else doc.photos.forEach((ph, i) => {
      const at = `photos[${i}]`;
      if (!isObj(ph)) return bad(at, 'must be an object');
      need(ph.id, `${at}.id`, 'id', (v) => isStr(v) && v.trim());
      if (!isStr(ph.url) || !URL_OK.test(ph.url.trim())) bad(`${at}.url`, 'must be an http(s) url, an image data url or a site path');
      str(ph.caption, `${at}.caption`);
      if (has(ph.role)) oneOf(ph.role, ROLES, `${at}.role`);
    });
  }

  if (has(doc.floorplans)) {
    if (!Array.isArray(doc.floorplans)) bad('floorplans', 'must be a list');
    else doc.floorplans.forEach((fp, i) => {
      const at = `floorplans[${i}]`;
      if (!isObj(fp)) return bad(at, 'must be an object');
      need(fp.floor, `${at}.floor`, 'floor', (v) => isStr(v) && v.trim());
      if (has(fp.svg) && (!isStr(fp.svg) || !SVG_OK.test(fp.svg) || SVG_BAD.test(fp.svg))) bad(`${at}.svg`, 'must be a plain <svg> with no script, style or links');
      if (!Array.isArray(fp.rooms)) return bad(`${at}.rooms`, 'must be a list');
      fp.rooms.forEach((r, j) => {
        const rt = `${at}.rooms[${j}]`;
        if (!isObj(r)) return bad(rt, 'must be an object');
        need(r.name, `${rt}.name`, 'name', (v) => isStr(v) && v.trim());
        num(r.widthFt, `${rt}.widthFt`, { min: 0.1 });
        num(r.lengthFt, `${rt}.lengthFt`, { min: 0.1 });
        num(r.sf, `${rt}.sf`, { min: 1 });
        if (!has(r.sf) && !(isNum(r.widthFt) && isNum(r.lengthFt))) bad(`${rt}.sf`, 'is required when width and length are not both given');
        oneOf(r.source, SOURCES, `${rt}.source`);
      });
    });
  }

  const a = doc.agent;
  if (!isObj(a)) bad('agent', 'is required');
  else {
    need(a.name, 'agent.name', 'name', (v) => isStr(v) && v.trim());
    need(a.brokerage, 'agent.brokerage', 'brokerage', (v) => isStr(v) && v.trim());
    for (const k of ['phone', 'email', 'license']) str(a[k], `agent.${k}`);
    if (has(a.logoUrl) && (!isStr(a.logoUrl) || !URL_OK.test(a.logoUrl.trim()))) bad('agent.logoUrl', 'must be an http(s) url, an image data url or a site path');
  }

  if (has(doc.style)) {
    if (!isObj(doc.style)) bad('style', 'must be an object');
    else {
      if (has(doc.style.accent) && !(isStr(doc.style.accent) && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(doc.style.accent))) bad('style.accent', 'must be a hex colour like #1f3a5f');
      if (has(doc.style.display)) oneOf(doc.style.display, ['serif', 'sans'], 'style.display');
    }
  }
  return { ok: errors.length === 0, errors };
}

const sourcedOut = (v) => (v ? { value: v.value, source: v.source } : undefined);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));

// A valid document with defaults filled in, strings trimmed and only the known keys. A room with a width and a
// length but no SF gets their product, which is arithmetic on the agent's own numbers, not a new value.
function normalise(doc) {
  const { ok, errors } = validate(doc);
  if (!ok) throw new BrochureError(errors);
  const p = doc.property;
  const sale = p.listing.sale && clean({ price: p.listing.sale.price, display: p.listing.sale.display });
  const lease = p.listing.lease && clean({ rate: p.listing.lease.rate, per: p.listing.lease.per, leaseType: text(p.listing.lease.leaseType),
    term: text(p.listing.lease.term), display: p.listing.lease.display });
  const f = p.facts;
  return {
    template: doc.template,
    property: {
      address: text(p.address), ...clean({ unit: text(p.unit), city: text(p.city) }), kind: p.kind,
      listing: clean({ sale, lease }),
      facts: clean({ beds: f.beds, baths: f.baths, buildingSf: sourcedOut(f.buildingSf), lotSf: f.lotSf, ceilingFt: sourcedOut(f.ceilingFt),
        zoning: text(f.zoning), yearBuilt: f.yearBuilt, suites: f.suites, floors: f.floors, keys: f.keys }),
    },
    headline: text(doc.headline),
    intro: text(doc.intro),
    highlights: (doc.highlights || []).map(text).filter(Boolean),
    sectionOrder: (doc.sectionOrder || []).filter((s) => SECTIONS[doc.template].includes(s)),
    photos: (doc.photos || []).map((ph) => clean({ id: text(ph.id), url: ph.url.trim(), caption: text(ph.caption), role: ph.role })),
    floorplans: (doc.floorplans || []).map((fp) => clean({
      floor: text(fp.floor), svg: fp.svg && fp.svg.trim(),
      rooms: fp.rooms.map((r) => clean({ name: text(r.name), widthFt: r.widthFt, lengthFt: r.lengthFt,
        sf: has(r.sf) ? r.sf : Math.round(r.widthFt * r.lengthFt), source: r.source })),
    })),
    agent: clean({ name: text(doc.agent.name), brokerage: text(doc.agent.brokerage), phone: text(doc.agent.phone), email: text(doc.agent.email),
      license: text(doc.agent.license), logoUrl: text(doc.agent.logoUrl) }),
    style: { ...DEFAULT_STYLE, ...clean(doc.style || {}) },
    disclaimer: text(doc.disclaimer) || DISCLAIMERS[p.kind],
  };
}

module.exports = { TEMPLATES, KINDS, SECTIONS, BrochureError, validate, normalise };
