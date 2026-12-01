// A schematic floor plan drawn from a list of rooms, for when the document has no svg of its own. Rooms are packed
// into full-width strips (a squarified treemap), so each box has the area its SF gives it. It shows what is where
// and how big, not the real wall layout, and each label carries the room's own W × L.
const VW = 720;
const MARGIN = 14;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round = (n) => Math.round(n * 10) / 10;

// 12.5 -> 12′6″, 14 -> 14′
function feet(v) {
  let ft = Math.floor(v);
  let inch = Math.round((v - ft) * 12);
  if (inch === 12) { ft += 1; inch = 0; }
  return inch ? `${ft}′${inch}″` : `${ft}′`;
}
const dims = (r) => (r.widthFt && r.lengthFt ? `${feet(r.widthFt)} × ${feet(r.lengthFt)}` : '');

// Squarify along a fixed width: add rooms to the current strip while that keeps the boxes closer to square.
function strips(rooms, width) {
  const worst = (row) => {
    const s = row.reduce((a, r) => a + r.sf, 0);
    return Math.max(...row.map((r) => Math.max((width * width * r.sf) / (s * s), (s * s) / (width * width * r.sf))));
  };
  const out = [];
  let row = [];
  for (const r of rooms) {
    if (!row.length || worst([...row, r]) <= worst(row)) row.push(r);
    else { out.push(row); row = [r]; }
  }
  if (row.length) out.push(row);
  return out;
}

function schematic(rooms, floor) {
  const list = rooms.filter((r) => r.sf > 0).sort((a, b) => b.sf - a.sf);
  if (!list.length) return '';
  const total = list.reduce((a, r) => a + r.sf, 0);
  const width = Math.sqrt(total * 1.5);
  const k = (VW - MARGIN * 2) / width;  // drawing units per SF-width unit
  const height = (total / width) * k;
  const vh = round(height + MARGIN * 2);
  let y = MARGIN;
  let i = 0;
  const boxes = [];
  for (const row of strips(list, width)) {
    const area = row.reduce((a, r) => a + r.sf, 0);
    const h = (area / width) * k;
    let x = MARGIN;
    for (const r of row) {
      const w = (r.sf / area) * (VW - MARGIN * 2);
      boxes.push(box(r, x, y, w, h, i++));
      x += w;
    }
    y += h;
  }
  return `<svg class="plan" viewBox="0 0 ${VW} ${vh}" role="img" aria-label="Schematic floor plan, ${esc(floor)}" xmlns="http://www.w3.org/2000/svg">`
    + boxes.join('')
    + `<rect x="${MARGIN}" y="${MARGIN}" width="${VW - MARGIN * 2}" height="${round(height)}" fill="none" stroke="#1b1f24" stroke-width="4"/></svg>`;
}

function box(r, x, y, w, h, i) {
  const name = String(r.name);
  const d = dims(r);
  const across = name.length * 0.7 || 1;
  // The name is sized to fit its box, between 11 and 20 units, and the dimensions drop away when there is no room.
  // A narrow box that cannot hold its name across takes it turned on its side, if that reads bigger.
  const fit = (w * 0.88) / across;
  let fs = Math.max(11, Math.min(20, h / 5, fit));
  const side = Math.min(15, w / 1.5, (h * 0.88) / across);
  const turned = fit < 11 && side > fit;
  if (turned) fs = Math.max(8, side);
  const ds = fs * 0.8;
  const showDims = !turned && d && h > fs * 2.9 && w > d.length * ds * 0.58;
  const cx = x + w / 2;
  const cy = y + h / 2 + (showDims ? -ds * 0.1 : fs * 0.35);
  const label = turned
    ? `<text transform="translate(${round(cx + fs * 0.35)} ${round(y + h / 2)}) rotate(-90)" text-anchor="middle" font-size="${round(fs)}" font-weight="600" fill="#1b1f24">${esc(name)}</text>`
    : `<text x="${round(cx)}" y="${round(cy)}" text-anchor="middle" font-size="${round(fs)}" font-weight="600" fill="#1b1f24">${esc(name)}</text>`;
  return `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" style="fill:var(--accent);fill-opacity:${[0.07, 0.13, 0.1][i % 3]}" stroke="#1b1f24" stroke-width="1.6"/>`
    + label
    + (showDims ? `<text x="${round(cx)}" y="${round(cy + ds * 1.35)}" text-anchor="middle" font-size="${round(ds)}" fill="#5b6470">${esc(d)}</text>` : '');
}

module.exports = { schematic, feet, dims };
