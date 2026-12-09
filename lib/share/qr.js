// Small self-contained QR Code Model 2 encoder, version 5-L (up to 106 UTF-8 bytes).
// Matrix placement and Reed-Solomon arithmetic follow ISO/IEC 18004.
const zlib = require('node:zlib');
const SIZE = 37, DATA = 108, ECC = 26;
const exp = Array(512), log = Array(256);
for (let x = 1, i = 0; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
const mul = (a, b) => a && b ? exp[log[a] + log[b]] : 0;
function parity(bytes) {
  let poly = [1];
  for (let i = 0; i < ECC; i++) { const next = Array(poly.length + 1).fill(0); poly.forEach((v, j) => { next[j] ^= v; next[j + 1] ^= mul(v, exp[i]); }); poly = next; }
  const rem = Array(ECC).fill(0);
  for (const byte of bytes) { const factor = byte ^ rem.shift(); rem.push(0); for (let i = 0; i < ECC; i++) rem[i] ^= mul(poly[i + 1], factor); }
  return rem;
}
function matrix(text) {
  const input = Buffer.from(text);
  if (input.length > 106) throw new Error('qr_data_too_long');
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(4, 4); put(input.length, 8); for (const b of input) put(b, 8);
  for (let i = 0; i < 4 && bits.length < DATA * 8; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const bytes = []; for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  let pad = 0; while (bytes.length < DATA) bytes.push(pad++ % 2 ? 0x11 : 0xec);
  const code = [...bytes, ...parity(bytes)];
  const m = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  const fixed = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  const set = (x, y, value) => { if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) { m[y][x] = !!value; fixed[y][x] = true; } };
  function finder(x, y) { for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx <= 7; dx++) set(x + dx, y + dy, dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4))); }
  finder(0, 0); finder(SIZE - 7, 0); finder(0, SIZE - 7);
  for (let i = 8; i < SIZE - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  for (const cy of [6, 30]) for (const cx of [6, 30]) { if (fixed[cy][cx]) continue; for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1); }
  for (let i = 0; i < 9; i++) { if (i !== 6) { set(8, i, false); set(i, 8, false); } }
  for (let i = 0; i < 8; i++) { set(SIZE - 1 - i, 8, false); set(8, SIZE - 1 - i, false); }
  set(8, SIZE - 8, true);
  let pos = 0, upward = true;
  for (let right = SIZE - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let i = 0; i < SIZE; i++) { const y = upward ? SIZE - 1 - i : i; for (const x of [right, right - 1]) if (!fixed[y][x]) { const b = pos < code.length * 8 ? (code[pos >> 3] >>> (7 - (pos & 7))) & 1 : 0; m[y][x] = !!(b ^ ((x + y) % 2 === 0 ? 1 : 0)); pos++; } } upward = !upward; }
  // Level L, mask 0: 5 format data bits and BCH(15,5).
  let fmt = 8 << 10; for (let i = 14; i >= 10; i--) if ((fmt >>> i) & 1) fmt ^= 0x537 << (i - 10); fmt = ((8 << 10) | fmt) ^ 0x5412;
  const bit = i => (fmt >>> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(SIZE - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, SIZE - 15 + i, bit(i));
  set(8, SIZE - 8, true);
  return m;
}
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0; });
function chunk(type, data) { const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4); let crc = 0xffffffff; for (const b of Buffer.concat([head.subarray(4), data])) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8); const tail = Buffer.alloc(4); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0); return Buffer.concat([head, data, tail]); }
function png(text) {
  const qr = matrix(text), scale = 6, quiet = 4, side = (SIZE + quiet * 2) * scale;
  const raw = Buffer.alloc((side + 1) * side, 255);
  for (let y = 0; y < side; y++) { raw[y * (side + 1)] = 0; for (let x = 0; x < side; x++) raw[y * (side + 1) + 1 + x] = qr[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet] ? 0 : 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(side); ihdr.writeUInt32BE(side, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function floorPlanPng(scan) {
  const side = 600, raw = Buffer.alloc((side + 1) * side, 255);
  for (let y = 0; y < side; y++) raw[y * (side + 1)] = 0;
  const floors = Array.isArray(scan.floors) ? scan.floors : [];
  const points = floors.flatMap(f => f.outline || []);
  const walls = Array.isArray(scan.walls) ? scan.walls : [];
  const ends = walls.flatMap(w => [-1, 1].map(sign => ({ x: w.centre.x + sign * w.axis.x * w.length / 2, y: w.centre.y + sign * w.axis.y * w.length / 2 })));
  const all = [...points, ...ends];
  if (!all.length) all.push({ x: 0, y: 0 }, { x: 4, y: 4 });
  const minX = Math.min(...all.map(p => p.x)), maxX = Math.max(...all.map(p => p.x));
  const minY = Math.min(...all.map(p => p.y)), maxY = Math.max(...all.map(p => p.y));
  const scale = 480 / Math.max(maxX - minX, maxY - minY, 1);
  const at = p => ({ x: Math.round(60 + (p.x - minX) * scale), y: Math.round(60 + (p.y - minY) * scale) });
  function line(a, b, ink = 30) { const p = at(a), q = at(b), steps = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), 1); for (let i = 0; i <= steps; i++) { const x = Math.round(p.x + (q.x - p.x) * i / steps), y = Math.round(p.y + (q.y - p.y) * i / steps); for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (x + dx >= 0 && x + dx < side && y + dy >= 0 && y + dy < side) raw[(y + dy) * (side + 1) + 1 + x + dx] = ink; } }
  for (const floor of floors) { const outline = floor.outline || []; for (let i = 0; i < outline.length; i++) line(outline[i], outline[(i + 1) % outline.length], 150); }
  for (const w of walls) { const ends = [-1, 1].map(sign => ({ x: w.centre.x + sign * w.axis.x * w.length / 2, y: w.centre.y + sign * w.axis.y * w.length / 2 })); line(ends[0], ends[1]); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(side); ihdr.writeUInt32BE(side, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
module.exports = { png, floorPlanPng };
