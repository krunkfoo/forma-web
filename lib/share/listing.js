const crypto = require('node:crypto');
const states = new Set(['For rent', 'For sale', 'Rented', 'Sold']);
const types = new Set(['SingleFamilyResidence', 'Apartment']);
const clean = (v, max = 200) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const positive = v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 100000 ? v : null;

function slugFromAddress(address) {
  const parts = address.split(',').map(x => x.trim()).filter(Boolean);
  return [parts[0], parts[1] || ''].join(' ').normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
}
function headlineFromAddress(address, listing) {
  const street = address.split(',')[0].replace(/^\d+\s+/, '').trim();
  const suffix = street.match(/\b(St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard)\.?$/i)?.[1];
  const name = suffix ? street.slice(0, street.lastIndexOf(suffix)).trim() : street;
  const type = suffix ? ({ st: 'Street', street: 'Street', ave: 'Avenue', avenue: 'Avenue', rd: 'Road', road: 'Road', blvd: 'Boulevard', boulevard: 'Boulevard' })[suffix.toLowerCase()] : '';
  return listing.beds && listing.baths && name ? `${listing.beds} bed, ${listing.baths} bath on ${name}${type ? ` ${type}` : ''}` : address;
}
function image(v) {
  if (typeof v !== 'string' || v.length > 2 * 1048576) return null;
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!match) return null;
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 1.5 * 1048576) return null;
  const isPng = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const isJpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  return (match[1] === 'png' && isPng) || (match[1] === 'jpeg' && isJpeg) ? v : null;
}
function sanitizeListing(input) {
  if (!input || typeof input !== 'object' || !states.has(input.status)) throw new Error('invalid_listing');
  const agent = input.agent || {};
  const photos = Array.isArray(input.photos) ? input.photos.slice(0, 12).map(image) : [];
  const stagedPhotos = Array.isArray(input.stagedPhotos) ? input.stagedPhotos.slice(0, 12).map(image) : [];
  if (photos.includes(null) || stagedPhotos.includes(null)) throw new Error('invalid_photo');
  return {
    status: input.status, price: clean(input.price, 80), beds: positive(input.beds), baths: positive(input.baths),
    measuredInteriorSqFt: positive(input.measuredInteriorSqFt),
    propertyType: types.has(input.propertyType) ? input.propertyType : null,
    rooms: Array.isArray(input.rooms) ? input.rooms.slice(0, 40).map(r => ({ name: clean(r.name, 80), widthInches: positive(r.widthInches), depthInches: positive(r.depthInches) })).filter(r => r.name && r.widthInches && r.depthInches) : [],
    facts: Array.isArray(input.facts) ? input.facts.slice(0, 30).map(f => ({ label: clean(f.label, 80), value: clean(f.value, 200), source: clean(f.source, 120) })).filter(f => f.label && f.value && f.source) : [],
    photos, stagedPhotos,
    agent: { name: clean(agent.name, 120), photo: agent.photo ? image(agent.photo) : null, brokerage: clean(agent.brokerage, 120), licenseNumber: clean(agent.licenseNumber, 80), email: clean(agent.email, 200), phone: clean(agent.phone, 40), calendarUrl: /^https:\/\//.test(agent.calendarUrl || '') ? clean(agent.calendarUrl, 500) : '' },
  };
}
function jsonLd(address, listing, url, imageUrl) {
  const out = { '@context': 'https://schema.org', '@type': listing.propertyType || 'SingleFamilyResidence', url, address };
  if (listing.beds) out.numberOfBedrooms = listing.beds;
  if (listing.baths) out.numberOfBathroomsTotal = listing.baths;
  if (listing.measuredInteriorSqFt) out.floorSize = { '@type': 'QuantitativeValue', value: listing.measuredInteriorSqFt, unitCode: 'FTK' };
  if (imageUrl) out.image = imageUrl;
  return out;
}
const suffix = () => crypto.randomBytes(3).toString('hex');
module.exports = { slugFromAddress, headlineFromAddress, sanitizeListing, jsonLd, suffix, states };
