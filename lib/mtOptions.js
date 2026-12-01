// Option lines (scope contract v1.2): a line with `options` is priced per option and the manager or owner picks one.
const cents = (v) => Math.round(Number(v) * 100);
const isOptionLine = (l) => !!l && Array.isArray(l.options) && l.options.length > 0;

// An approval option line the manager already picked: `chosen` is one of its option ids. The owner sees it read-only.
const isDecided = (l) => !!l && l.chosen != null;

// Null when `options` is a good [{id, label}] with unique ids, otherwise a message.
const optionsProblem = (options) => (Array.isArray(options) && options.length
  && options.every((o) => o && typeof o.id === 'string' && o.id && typeof o.label === 'string')
  && new Set(options.map((o) => o.id)).size === options.length ? null : 'line options must be [{id, label}] with unique ids');

// Lowest and highest total in cents. `groups` is one array of dollar prices (null = not quoted) for each option line.
function spread(baseCents, groups) {
  let min = baseCents, max = baseCents;
  for (const g of groups) {
    const v = g.filter((x) => x != null).map(cents);
    if (v.length) { min += Math.min(...v); max += Math.max(...v); }
  }
  return { min, max };
}

const whole = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
// "$1,200–$2,050 depending on options", or null when there is nothing to range over.
const rangeText = ({ min, max }) => (min === max ? null : `${whole(min)}–${whole(max)} depending on options`);

module.exports = { isOptionLine, isDecided, optionsProblem, spread, rangeText };
