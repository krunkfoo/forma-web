const router = require('express').Router();
const rateLimit = require('express-rate-limit');

// ── POST /api/parcels/lookup ─────────────────────────────────────────────────
// Address -> parcel polygon, features, provenance. Build brief section 4.5.
//
// Behind a provider interface: `async lookup(address) -> ParcelResult`, throwing a
// ParcelLookupError for every failure. Only a fixture provider exists. No vendor is
// chosen on purpose (cost + licensing: Raj decides), so nothing here calls out.
//
// Rule 3, never fail silently: every failure is returned in plain language with a next
// step AND logged. Nothing falls back to a made-up answer. An unrecognised
// PARCEL_PROVIDER yields "provider unavailable", not the fixture.
//
// Wire format must stay in step with FormaCore's ParcelResult (Swift, synthesized
// Codable): geometry in METRES in the plan frame (x east, y south); dates ISO-8601
// WITHOUT fractional seconds (Swift's .iso8601 strategy rejects ".000Z").
// The web never computes quantities or prices; this endpoint only reports geometry.

const FT = 0.3048;                 // metres per foot
const SQFT = FT * FT;              // square metres per square foot

// ── Errors ───────────────────────────────────────────────────────────────────
// Codes and wording mirror ParcelLookupError in FormaCore/Parcel/ParcelProvider.swift.
// Keep the two in step: the app shows whichever it receives.
class ParcelLookupError extends Error {
  constructor(code, status, problem, nextStep, details = {}) {
    super(`${problem} ${nextStep}`);
    this.name = 'ParcelLookupError';
    this.code = code;
    this.status = status;
    this.problem = problem;
    this.nextStep = nextStep;
    this.details = details;
  }

  // `error` carries the full user-facing message, matching the `{ error }` shape the
  // other routes use. `code`, `problem`, `nextStep` let the client lay it out.
  toJSON() {
    return {
      error: this.message,
      code: this.code,
      problem: this.problem,
      nextStep: this.nextStep,
      ...this.details,
    };
  }
}

const Errors = {
  addressNotFound: () => new ParcelLookupError(
    'address_not_found', 404,
    "We couldn't find that address.",
    'Check the street number and spelling, and add the city and state, for example 418 Linden Ave, Oakland, CA.'),

  noParcelCoverage: (region) => new ParcelLookupError(
    'no_parcel_coverage', 422,
    `We don't have property-line records for ${String(region || '').trim() || 'that area'} yet.`,
    "You can still scan your yard with your iPhone and we'll measure it directly.",
    { region: region || null }),

  lotTooLarge: (acres) => new ParcelLookupError(
    'lot_too_large', 422,
    `This lot is about ${acres.toFixed(1)} acres, which is bigger than we can outline automatically.`,
    "Scan the part of the yard you want to change and we'll measure that instead.",
    { acres }),

  ambiguousAddress: (candidates) => new ParcelLookupError(
    'ambiguous_address', 409,
    candidates.length
      ? `That address matches more than one place: ${candidates.slice(0, 3).join('; ')}.`
      : 'That address matches more than one place.',
    'Pick the right one, or add the city, state and ZIP code and try again.',
    { candidates }),

  network: (underlying) => new ParcelLookupError(
    'network', 502,
    "We couldn't reach the property records.",
    'Check your connection and try again.',
    { underlying: String(underlying && underlying.message || underlying || '') }),

  providerUnavailable: () => new ParcelLookupError(
    'provider_unavailable', 503,
    'Property lookup is temporarily unavailable on our side.',
    "Try again in a few minutes, or scan your yard now and we'll measure it directly."),
};

// ── Config (data, not code) ──────────────────────────────────────────────────
// ASSUMPTION: 2 acres, matching ParcelLimits.standard on iOS. Raj to confirm.
const MAX_LOT_ACRES = Number(process.env.PARCEL_MAX_LOT_ACRES) || 2;
const SQFT_PER_ACRE = 43560;
const CACHE_TTL_MS = (Number(process.env.PARCEL_CACHE_TTL_HOURS) || 24) * 3600 * 1000;
const CACHE_MAX_ENTRIES = 1000;
const LOOKUPS_PER_HOUR = Number(process.env.PARCEL_LOOKUPS_PER_HOUR) || 30;
const PROVIDER_NAME = (process.env.PARCEL_PROVIDER || 'fixture').toLowerCase();

// ── Address matching (mirrors AddressMatcher in FixtureParcelProvider.swift) ─
const ALIASES = {
  ave: 'avenue', av: 'avenue', st: 'street', rd: 'road', blvd: 'boulevard', dr: 'drive',
  ln: 'lane', ct: 'court', pl: 'place', cir: 'circle', pkwy: 'parkway', hwy: 'highway',
  ter: 'terrace', trl: 'trail', n: 'north', s: 'south', e: 'east', w: 'west',
  california: 'ca', calif: 'ca',
};
const IGNORABLE = new Set(['usa', 'us', 'united', 'states', 'america']);

function addressTokens(text) {
  return String(text || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((t) => ALIASES[t] || t)
    .filter((t) => !IGNORABLE.has(t));
}

function addressMatches(query, streetTokens, localityTokens) {
  const q = addressTokens(query);
  if (!streetTokens.length || q.length < streetTokens.length) return false;
  if (!streetTokens.every((t, i) => q[i] === t)) return false;
  return q.slice(streetTokens.length).every((t) => localityTokens.has(t) || /^\d{5}$/.test(t));
}

// ── Geometry helpers (feet in, metres out) ───────────────────────────────────
const pt = ([x, y]) => ({ x: x * FT, y: y * FT });
const polygonFt = (pairs) => ({ vertices: pairs.map(pt), holes: [] });
const lineFt = (pairs) => ({ points: pairs.map(pt), isClosed: false });
const isoNoMillis = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

// ── Fixture provider: 418 Linden Ave ─────────────────────────────────────────
// Hand-copied from FormaCore/Tests/FormaCoreTests/Fixtures/418-linden-ave.json (the web
// deploy cannot read the iOS repo), and identical to what FixtureParcelProvider.swift
// builds from it. If the JSON changes, change this. Coordinates win over stated figures:
// the backyard is 2,300 sq ft by its boundary, not the stated 2,140.
const FIXTURE_ADDRESS = '418 Linden Ave, Oakland, CA';

function fixtureResult(retrievedAt) {
  const feature = (f) => ({ candidateLabels: [], attributes: {}, ...f });
  return {
    parcelID: 'fixture-418-linden',
    address: FIXTURE_ADDRESS,
    frame: { originDescription: 'NW property corner', yAxisBearingDegrees: 180 },
    // The lot is the 50 x 125 ft rectangle the fixture states; georef is unknown.
    parcel: polygonFt([[0, 0], [50, 0], [50, 125], [0, 125]]),
    backyard: polygonFt([[0, 0], [50, 0], [50, 46], [0, 46]]),
    setbacks: [],
    features: [
      feature({
        id: 'house', kind: 'structure', label: 'House rear wall',
        shape: { type: 'line', line: lineFt([[6, 46], [44, 46]]) },
        disposition: 'unknown', source: 'parcel', confidence: 0.95,
      }),
      feature({
        id: 'house-back-door', kind: 'door', label: 'Back door',
        shape: { type: 'line', line: lineFt([[22, 46], [25, 46]]) },
        disposition: 'keep', source: 'parcel', confidence: 0.95,
      }),
      feature({
        id: 'oak', kind: 'tree', label: 'Coast live oak',
        shape: { type: 'point', point: pt([40, 10]) },
        disposition: 'keep', source: 'aerial', confidence: 0.88,
        attributes: { canopyRadiusMetres: String(17 * FT), trunkDiameterInches: '18.0' },
      }),
      // No outline: a lawn is an estimated size, not a located polygon. Never invent one.
      feature({
        id: 'lawn-existing', kind: 'lawn', label: 'Existing lawn',
        estimatedArea: { squareMetres: 1380 * SQFT },
        disposition: 'unknown', source: 'aerial', confidence: 0.72,
      }),
      feature({
        id: 'concrete-pad', kind: 'hardscape', label: 'Old concrete pad',
        estimatedArea: { squareMetres: 140 * SQFT },
        disposition: 'remove', source: 'aerial', confidence: 0.65,
      }),
      // Deliberately below the Confirm threshold: the "fence or hedge?" case.
      feature({
        id: 'fence', kind: 'fence', label: 'Wood fence, north and east',
        shape: { type: 'line', line: lineFt([[0, 0], [50, 0], [50, 42]]) },
        disposition: 'unknown', source: 'aerial', confidence: 0.58,
      }),
      feature({
        id: 'grade', kind: 'slope', label: 'Falls 6% to the NE corner',
        disposition: 'unknown', source: 'scan', confidence: 0.8,
        attributes: { fallPercent: '6.0' },
      }),
    ],
    hardinessZone: '9b',
    // Honest provenance: this is not county data.
    source: 'Sample property (fixture data, not county records)',
    retrievedAt: isoNoMillis(retrievedAt),
  };
}

function lotAcres(result) {
  // Shoelace over the parcel ring, metres -> acres. Polygon area, never a bounding box.
  const v = result.parcel.vertices;
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    const a = v[i], b = v[(i + 1) % v.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum / 2) / SQFT / SQFT_PER_ACRE;
}

function createFixtureProvider() {
  const [street, locality = ''] = FIXTURE_ADDRESS.split(/,(.*)/s);
  const streetTokens = addressTokens(street);
  const localityTokens = new Set(addressTokens(locality));
  return {
    name: 'fixture',
    async lookup(address) {
      if (!addressMatches(address, streetTokens, localityTokens)) throw Errors.addressNotFound();
      const result = fixtureResult(new Date());
      const acres = lotAcres(result);
      if (acres > MAX_LOT_ACRES) throw Errors.lotTooLarge(acres);
      return result;
    },
  };
}

// Unknown provider names fail loudly at request time. They never fall back to the fixture.
function selectProvider(name) {
  if (name === 'fixture') return createFixtureProvider();
  console.error(`[parcels] PARCEL_PROVIDER="${name}" is not implemented. Lookups will report "provider unavailable".`);
  return {
    name,
    async lookup() { throw Errors.providerUnavailable(); },
  };
}

// ── Cache by parcel id ───────────────────────────────────────────────────────
// The vendor call resolves address -> parcel, so parcel id is only known after a call.
// A small address index lets the same typed address skip the vendor next time; the
// parcel-id store is the source of truth and dedupes different spellings of one parcel.
// NOTE: vendor licences may limit how long parcel data can be stored. Check before
// raising PARCEL_CACHE_TTL_HOURS or persisting to Postgres.
const parcelCache = new Map();   // parcelID -> { result, expiresAt }
const addressIndex = new Map();  // normalised address -> parcelID

function cacheGet(addressKey) {
  const id = addressIndex.get(addressKey);
  if (!id) return null;
  const entry = parcelCache.get(id);
  if (!entry || entry.expiresAt < Date.now()) {
    parcelCache.delete(id);
    addressIndex.delete(addressKey);
    return null;
  }
  return entry.result;
}

function cachePut(addressKey, result) {
  if (parcelCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = parcelCache.keys().next().value;   // Map iterates in insertion order
    parcelCache.delete(oldest);
    for (const [k, id] of addressIndex) if (id === oldest) addressIndex.delete(k);
  }
  parcelCache.set(result.parcelID, { result, expiresAt: Date.now() + CACHE_TTL_MS });
  addressIndex.set(addressKey, result.parcelID);
}

// ── Rate limit ───────────────────────────────────────────────────────────────
// Same express-rate-limit pattern as routes/auth.js. The endpoint is unauthenticated (free
// tier, login optional) and will cost money per vendor call, so it is limited per IP.
const lookupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: LOOKUPS_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "You've looked up a lot of addresses in the last hour. Wait a bit and try again, or scan your yard now and we'll measure it directly.",
    code: 'rate_limited',
    nextStep: 'Wait a bit and try again.',
  },
});

// ── Route ────────────────────────────────────────────────────────────────────
const provider = selectProvider(PROVIDER_NAME);

async function lookupWithCache(address) {
  const key = addressTokens(address).join(' ');
  const hit = key && cacheGet(key);
  if (hit) return { result: hit, cache: 'hit' };

  const result = await provider.lookup(address);
  cachePut(key, result);
  return { result, cache: 'miss' };
}

router.post('/api/parcels/lookup', lookupLimiter, async (req, res) => {
  const raw = req.body && req.body.address;
  const address = typeof raw === 'string' ? raw.trim() : '';
  if (!address || address.length > 200) {
    return res.status(400).json({
      error: 'Enter a street address, for example 418 Linden Ave, Oakland, CA.',
      code: 'invalid_request',
      nextStep: 'Type the address and try again.',
    });
  }

  try {
    const { result, cache } = await lookupWithCache(address);
    res.set('X-Parcel-Cache', cache);
    return res.json(result);
  } catch (err) {
    if (err instanceof ParcelLookupError) {
      // Not-found and out-of-coverage are expected; the rest mean something is wrong.
      const log = ['address_not_found', 'ambiguous_address', 'no_parcel_coverage', 'lot_too_large'].includes(err.code)
        ? console.warn : console.error;
      log(`[parcels] lookup failed (${err.code}) provider=${provider.name}`, err.details);
      return res.status(err.status).json(err.toJSON());
    }
    console.error('[parcels] unexpected error', err);
    return res.status(500).json({
      error: 'Something went wrong on our side while looking up that address. Try again in a few minutes, or scan your yard now and we\'ll measure it directly.',
      code: 'internal',
      nextStep: 'Try again in a few minutes.',
    });
  }
});

module.exports = router;
// Exposed for tests and for adding a vendor provider; not part of the HTTP surface.
module.exports.ParcelLookupError = ParcelLookupError;
module.exports.Errors = Errors;
module.exports.createFixtureProvider = createFixtureProvider;
module.exports.addressTokens = addressTokens;
