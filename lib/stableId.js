// StableID from the MakeTurn spec (section 1.1): the first 16 bytes of SHA-256 of the parts joined by "|",
// written as a UUID. UUID parts must be lowercase.
const crypto = require('crypto');

function stableId(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

module.exports = { stableId };
