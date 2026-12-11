const DEFAULT_MODEL = 'gemini-3.1-flash-image-preview';

function stripJpegMetadata(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('invalid_jpeg');
  const parts = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('invalid_jpeg');
    const start = offset;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) { parts.push(bytes.subarray(start, offset)); return Buffer.concat(parts); }
    if (marker === 0xda) {
      if (offset + 2 > bytes.length) throw new Error('invalid_jpeg');
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) throw new Error('invalid_jpeg');
      parts.push(bytes.subarray(start));
      return Buffer.concat(parts);
    }
    if (offset + 2 > bytes.length) throw new Error('invalid_jpeg');
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) throw new Error('invalid_jpeg');
    const end = offset + length;
    // APP1 holds EXIF/XMP, APP13 IPTC, and comments can contain private text.
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) parts.push(bytes.subarray(start, end));
    offset = end;
  }
  throw new Error('invalid_jpeg');
}

const string = (x) => typeof x === 'string' && x.trim().length > 0 && x.length <= 500;
const color = (x) => /^#[0-9a-f]{6}$/i.test(x || '');
const feet = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= 50;
function cleanSpec(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || !input.wallColor || !string(input.wallColor.name) || !color(input.wallColor.hex) || !string(input.wallColor.brandCode)
      || !input.floor || !string(input.floor.name) || !string(input.floor.swatch)
      || !Array.isArray(input.products) || input.products.length > 20
      || !Array.isArray(input.keep) || input.keep.length > 50 || !input.keep.every(string)
      || !string(input.visibleWalls)) throw new Error('invalid_spec');
  const products = input.products.map((p) => {
    if (!p || !string(p.name) || !string(p.store) || !(string(p.imageUrl) || string(p.description))
        || !p.footprintFeet || !feet(p.footprintFeet.width) || !feet(p.footprintFeet.depth)) throw new Error('invalid_spec');
    if (p.imageUrl && !/^https:\/\//i.test(p.imageUrl)) throw new Error('invalid_spec');
    return { name: p.name, store: p.store, ...(p.imageUrl ? { imageUrl: p.imageUrl } : { description: p.description }), footprintFeet: { width: p.footprintFeet.width, depth: p.footprintFeet.depth } };
  });
  return { wallColor: { name: input.wallColor.name, hex: input.wallColor.hex, brandCode: input.wallColor.brandCode },
    floor: { name: input.floor.name, swatch: input.floor.swatch }, products, keep: input.keep, visibleWalls: input.visibleWalls };
}

function makePrompt(spec) {
  return `Edit the supplied room photo photorealistically. Keep the room geometry, camera position and angle, windows, doors, ceiling, lighting direction, and all unlisted surfaces and pieces exactly as photographed. Change only the listed wall faces, floor, and products. Preserve the true scale of each product footprint. Keep the listed existing pieces. Do not invent openings, walls, furniture, or measurements. Return only the edited image.\nVisible walls: ${spec.visibleWalls}\nWall color: ${JSON.stringify(spec.wallColor)}\nFloor: ${JSON.stringify(spec.floor)}\nProducts with footprints in feet: ${JSON.stringify(spec.products)}\nKeep pieces: ${JSON.stringify(spec.keep)}`;
}

async function render({ photo, prompt, model = process.env.REDESIGN_RENDER_MODEL || DEFAULT_MODEL, signal }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('ai_not_configured');
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
    body: JSON.stringify({ model, input: [{ type: 'text', text: prompt }, { type: 'image', mime_type: 'image/jpeg', data: photo.toString('base64') }] }),
  });
  if (!response.ok) throw new Error('render_failed');
  const result = await response.json();
  const image = result.steps?.flatMap((step) => step.type === 'model_output' ? step.content || [] : []).find((part) => part.type === 'image' && part.data);
  if (!image || !/^image\/(png|jpeg|webp)$/.test(image.mime_type || '')) throw new Error('render_failed');
  return { bytes: Buffer.from(image.data, 'base64'), mimeType: image.mime_type };
}

module.exports = { DEFAULT_MODEL, stripJpegMetadata, cleanSpec, makePrompt, render };
