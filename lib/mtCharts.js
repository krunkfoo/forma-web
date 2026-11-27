// Inline SVG for the Reports page. Every chart carries a text label and a title, so colour is never the only cue.
const { esc, usd, icon, STAGES } = require('./mtView');
const { STAGE_NAMES } = require('./mtBoard');

// Stacked bars: average days in each stage, one bar for each property.
function stageBars(rows) {
  const W = 760, lw = 150;
  const max = Math.max(1, ...rows.map((r) => r.days.reduce((a, d) => a + (d || 0), 0)));
  const sc = (W - lw - 70) / max;
  const bars = rows.map((r, i) => {
    let x = lw;
    const y = 14 + i * 36;
    const segs = r.days.map((d, j) => {
      if (!d) return '';
      const w = d * sc;
      const out = `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="26" fill="${STAGES[j].c}" stroke="#fff" stroke-width="1.5"><title>${esc(STAGE_NAMES[j])}: ${d} days</title></rect>${w > 26 ? `<text x="${(x + w / 2).toFixed(1)}" y="${y + 17}" text-anchor="middle" class="t">${d}</text>` : ''}`;
      x += w;
      return out;
    }).join('');
    const total = Math.round(r.days.reduce((a, d) => a + (d || 0), 0) * 10) / 10;
    return `<text x="${lw - 10}" y="${y + 18}" text-anchor="end" class="v">${esc(r.property.data.name)}</text>${segs}<text x="${(x + 8).toFixed(1)}" y="${y + 18}" class="v">${total} days</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${14 + rows.length * 36}" role="img" aria-label="Average days in each stage, by property" style="width:100%;height:auto">${bars}</svg>`;
}

const legend = () => `<div class="legend">${STAGE_NAMES.map((n, i) => `<span>${icon(i, STAGES[i].c)}${esc(n)}</span>`).join('')}</div>`;

// Bars: average cost of a turn for each property, with the company average as a dashed line.
function costBars(rows) {
  const W = 760, H = 250, bw = Math.min(70, Math.floor(640 / rows.length) - 20), gap = Math.floor(640 / rows.length) - bw;
  const maxCents = Math.max(...rows.map((r) => r.avgCents));
  const top = Math.max(1000, Math.ceil(maxCents / 100 / 1000) * 1000);
  const y = (dollars) => 220 - (dollars / top) * 190;
  const avg = rows.reduce((a, r) => a + r.avgCents, 0) / rows.length;
  const ticks = [0, 1, 2, 3, 4].map((i) => top * i / 4);
  const grid = ticks.map((v) => `<line x1="54" x2="740" y1="${y(v)}" y2="${y(v)}" stroke="#E4E2DA"/><text x="48" y="${y(v) + 4}" text-anchor="end">${usd(v * 100)}</text>`).join('');
  const bars = rows.map((r, i) => {
    const x = 60 + i * (bw + gap), h = 220 - y(r.avgCents / 100);
    return `<rect x="${x}" y="${220 - h}" width="${bw}" height="${h}" fill="#1E3A2B"><title>${esc(r.property.data.name)}: ${usd(r.avgCents)}</title></rect><text x="${x + bw / 2}" y="${214 - h}" text-anchor="middle" class="v">${usd(r.avgCents)}</text><text x="${x + bw / 2}" y="240" text-anchor="middle">${esc(r.property.data.name.split(' ')[0])}</text>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Average cost of a turn, by property" style="width:100%;height:auto">${grid}${bars}<line x1="54" x2="740" y1="${y(avg / 100)}" y2="${y(avg / 100)}" stroke="#BF4F14" stroke-width="2" stroke-dasharray="6 4"><title>Average ${usd(avg)}</title></line></svg>`;
}

// One line: a hollow dot for your rate card, a solid dot for what bids implied. Nothing is drawn without both.
function rateDots(card, learned) {
  if (card == null) return '';
  const lo = Math.min(card, learned) * 0.92, hi = Math.max(card, learned) * 1.08 || 1;
  const px = (v) => 8 + (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * 144;
  return `<svg width="160" height="22" aria-hidden="true"><line x1="${px(card)}" x2="${px(learned)}" y1="11" y2="11" stroke="#8C918C" stroke-width="2"/><circle cx="${px(card)}" cy="11" r="5" fill="#fff" stroke="#1E3A2B" stroke-width="2"/><circle cx="${px(learned)}" cy="11" r="5" fill="#1E3A2B"/></svg>`;
}

module.exports = { stageBars, legend, costBars, rateDots };
