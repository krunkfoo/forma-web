#!/usr/bin/env node
// Local-only direct Gemini trial. Set GEMINI_API_KEY in the shell; no key is read from a file here.
const fs = require('node:fs/promises');
const path = require('node:path');
const { cleanSpec, stripJpegMetadata, makePrompt, render } = require('../lib/redesignRender');

async function main() {
  const [photoPath, specPath] = process.argv.slice(2);
  if (!photoPath || !specPath || !process.env.GEMINI_API_KEY) {
    console.error('Set GEMINI_API_KEY in the shell, then run: node scripts/try-redesign-render.js <photo.jpg> <spec.json>');
    process.exitCode = 1;
    return;
  }
  const photo = stripJpegMetadata(await fs.readFile(photoPath));
  if (photo.length > 6 * 1024 * 1024) throw new Error('Photo exceeds 6 MB');
  const spec = cleanSpec(JSON.parse(await fs.readFile(specPath, 'utf8')));
  const result = await render({ photo, prompt: makePrompt(spec), signal: AbortSignal.timeout(20000) });
  const ext = result.mimeType === 'image/png' ? '.png' : result.mimeType === 'image/webp' ? '.webp' : '.jpg';
  const out = path.join(path.dirname(photoPath), `${path.parse(photoPath).name}.redesign${ext}`);
  await fs.writeFile(out, result.bytes);
  console.log(out);
}

main().catch(() => { console.error("Couldn't make a photo preview. Try again."); process.exitCode = 1; });
