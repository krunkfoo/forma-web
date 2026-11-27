// Rate keys and learned rates, ported from FormaCore RateCard.swift and RateLearning.swift. A learned rate is only
// ever shown beside the manager's own rate. It never replaces it.

const RATE_KEYS = [
  { id: 'wall', title: 'Walls', per: 'per sq ft', trade: 'Painting' },
  { id: 'ceiling', title: 'Ceilings', per: 'per sq ft', trade: 'Painting' },
  { id: 'trim', title: 'Baseboards and trim', per: 'per ft', trade: 'Painting' },
  { id: 'door', title: 'Doors', per: 'each', trade: 'Painting' },
  { id: 'window', title: 'Window frames', per: 'each', trade: 'Painting' },
  { id: 'touchUp', title: 'Touch up', per: 'per mark', trade: 'Painting' },
  { id: 'floor.wood', title: 'Wood floor', per: 'per sq ft', trade: 'Flooring' },
  { id: 'floor.vinyl', title: 'Vinyl floor', per: 'per sq ft', trade: 'Flooring' },
  { id: 'floor.carpet', title: 'Carpet', per: 'per sq ft', trade: 'Flooring' },
  { id: 'floor.tile', title: 'Tile floor', per: 'per sq ft', trade: 'Flooring' },
  { id: 'removal', title: 'Taking up the old floor', per: 'per sq ft', trade: 'Flooring' },
  { id: 'stair', title: 'Stairs', per: 'per stair', trade: 'Flooring' },
  { id: 'transition', title: 'Transitions', per: 'each', trade: 'Flooring' },
];
const keyById = (id) => RATE_KEYS.find((k) => k.id === id) || null;

const rateOf = (card, id) => {
  if (!card) return null;
  const v = id.startsWith('floor.') ? (card.floor || {})[id.slice(6)] : card[id];
  return typeof v === 'number' ? v : null;
};

// Sets or clears (null) a rate on a copy of the card. Rates are kept to the cent and never below zero.
function withRate(card, id, value) {
  const out = { ...(card || {}) };
  const v = value == null ? null : Math.max(0, Math.round(value * 100) / 100);
  if (id.startsWith('floor.')) {
    const floor = { ...(out.floor || {}) };
    if (v == null) delete floor[id.slice(6)]; else floor[id.slice(6)] = v;
    if (Object.keys(floor).length) out.floor = floor; else delete out.floor;
  } else if (v == null) delete out[id]; else out[id] = v;
  return out;
}

const median = (values) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const cents2 = (n) => Math.round(n * 100) / 100;

// The rate each kind of work implies in one bid, to the cent, from the sheet that bid priced (bid.lines).
// With line prices a line's rate is its price over its quantity. With only a total, the total is split by each
// line's share of the budget at `card`, and only when every line has a rate. A line with no quantity teaches nothing.
// A line's quantity is its `qty` when it has one (what a link bid's sheet sends), else its `quantity`. A line the
// bidder left out (bid.excludedRefs) is not part of the bid.
function implied(bid, card) {
  const found = {};
  const left = new Set(bid.excludedRefs || []);
  const lines = (bid.lines || []).filter((l) => !left.has(l.ref)).map((l) => ({ ...l, quantity: l.qty ?? l.quantity }));
  const prices = bid.linePricesCents;
  if (prices && Object.keys(prices).length) {
    for (const line of lines) {
      const cents = prices[line.ref];
      if (!(cents > 0)) continue;
      if (!(line.quantity > 0)) return {};
      if (!keyById(line.rateKey)) continue;
      (found[line.rateKey] = found[line.rateKey] || []).push(cents / 100 / line.quantity);
    }
  } else {
    if (!(bid.totalCents > 0) || !lines.length) return {};
    let budget = 0;
    const priced = [];
    for (const line of lines) {
      const rate = rateOf(card, line.rateKey);
      if (!(line.quantity > 0) || !keyById(line.rateKey) || !(rate > 0)) return {};
      priced.push({ key: line.rateKey, quantity: line.quantity, rate });
      budget += line.quantity * rate;
    }
    for (const l of priced) (found[l.key] = found[l.key] || []).push(bid.totalCents / 100 * (l.quantity * l.rate) / budget / l.quantity);
  }
  return Object.fromEntries(Object.entries(found).map(([k, v]) => [k, cents2(median(v))]));
}

// The median of the last 10 undeleted samples of a rate, by time, company-wide. Null when there are none or the
// learnedRates setting is off.
function learnedRate(id, samples, enabled) {
  if (!enabled) return null;
  const mine = samples.filter((s) => !s.deletedAt && s.data.rateKey === id).sort((a, b) => Date.parse(a.data.at) - Date.parse(b.data.at)).slice(-10);
  const rate = median(mine.map((s) => s.data.rate));
  return rate == null ? null : { rate: cents2(rate), count: mine.length };
}

module.exports = { RATE_KEYS, keyById, rateOf, withRate, implied, learnedRate, median };
