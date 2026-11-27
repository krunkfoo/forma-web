// StableID from the MakeTurn spec (section 1.1): the first 16 bytes of SHA-256 of the parts joined by "|",
// written as a UUID. UUID parts must be lowercase.
const crypto = require('crypto');

function stableId(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Every string that is exactly a UUID, as a value or as an object key, in lower case. Other strings are left alone.
const UUID_FULL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function lowerIds(v) {
  if (typeof v === 'string') return UUID_FULL.test(v) ? v.toLowerCase() : v;
  if (Array.isArray(v)) return v.map(lowerIds);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [lowerIds(k), lowerIds(x)]));
  return v;
}

module.exports = { stableId, lowerIds };
