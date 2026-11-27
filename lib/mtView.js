// Formatting helpers for the EJS views under views/app. Anything returned as HTML is built from fixed strings
// or escaped values; use it with <%- %> only.
const { STAGES, stageOf } = require('./mtBoard');
const TS = require('./turnStatus');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const usd = (cents) => (cents == null ? '' : (cents < 0 ? '-$' : '$') + Math.abs(Math.round(cents / 100)).toLocaleString('en-US'));
const usd2 = (dollars) => (dollars == null ? '' : '$' + Number(dollars).toFixed(2));
const num = (n) => Math.round(n).toLocaleString('en-US');
const dd = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
const date = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
// An input's value for a money field held in cents: blank when not set.
const centsValue = (c) => (c == null ? '' : String(Math.round(c) / 100));

// The pie icon of a stage: empty at the start, full with a tick at Done. The colour is never the only cue,
// so the label always comes with it.
function icon(i, c) {
  if (i === 6) return `<svg class="si" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="${c}"/><path d="M4.5 8.2l2.4 2.4 4.6-5" fill="none" stroke="#fff" stroke-width="1.8"/></svg>`;
  const f = i / 6, a = f * 2 * Math.PI, x = (8 + 7 * Math.sin(a)).toFixed(2), y = (8 - 7 * Math.cos(a)).toFixed(2);
  return `<svg class="si" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="#fff" stroke="${c}" stroke-width="1.5"/>${i ? `<path d="M8 8V1A7 7 0 ${f > 0.5 ? 1 : 0} 1 ${x} ${y}Z" fill="${c}"/>` : ''}</svg>`;
}
const chip = (status) => { const i = stageOf(status), s = STAGES[i]; return `<span class="stg" style="--c:${s.c}">${icon(i, s.c)}${esc(TS.STATUS[status])}</span>`; };
const initials = (name) => String(name || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
const avatar = (name) => `<span class="av" title="${esc(name)}">${esc(initials(name))}</span>`;
// A first name for a sentence: "Ana" from "Ana Ruiz", or the part before the @ of an email.
const first = (name) => String(name || '').split('@')[0].split(/\s+/)[0];
const options = (list, selected) => list.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(selected) ? ' selected' : ''}>${esc(l)}</option>`).join('');

module.exports = { esc, usd, usd2, num, dd, date, centsValue, icon, chip, avatar, first, options, STAGES, STATUS: TS.STATUS };
