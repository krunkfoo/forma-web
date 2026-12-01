// Turns an agent's spoken instruction into a brochure doc. Claude returns a PATCH of the few fields it may
// touch; this file merges it. Measured facts, floorplans, disclaimer, agent contact and price numbers are
// never taken from the patch (a price/rate is set only when the instruction itself states that number).
const MODEL = 'claude-haiku-4-5-20251001';  // same model as routes/scans.js
const TEMPLATES = ['residential-leave-behind', 'commercial-flyer', 'commercial-om-lite'];
const DISPLAYS = ['show', 'on_request', 'hide'];
const DEFAULT_DISCLAIMER = 'Information is believed accurate but not guaranteed. Measurements are approximate; verify independently.';

const PATCH_TOOL = {
  name: 'compose_patch',
  description: 'Return only the changes to make to the brochure. Omit anything the agent did not ask about.',
  input_schema: {
    type: 'object',
    properties: {
      template: { type: 'string', enum: TEMPLATES },
      listing: {
        type: 'object',
        properties: {
          sale: { type: 'object', properties: { display: { type: 'string', enum: DISPLAYS }, price: { type: 'number' } } },
          lease: { type: 'object', properties: { display: { type: 'string', enum: DISPLAYS }, rate: { type: 'number' }, leaseType: { type: 'string' } } },
        },
      },
      headline: { type: 'string' },
      intro: { type: 'string', description: '60 to 120 words' },
      highlights: { type: 'array', items: { type: 'string' }, maxItems: 5 },
      sectionOrder: { type: 'array', items: { type: 'string' } },
      coverPhotoId: { type: 'string' },
      captions: { type: 'object', additionalProperties: { type: 'string' } },
      style: { type: 'object', properties: { accent: { type: 'string' }, display: { type: 'string', enum: ['serif', 'sans'] } } },
      questions: { type: 'array', items: { type: 'string' }, description: 'Ask when the instruction is ambiguous' },
    },
  },
};

const SYSTEM = `You build real estate brochures for an agent. You receive the property facts and the agent's spoken instruction, and return ONLY a patch through the compose_patch tool.
Rules: use only facts you were given and never invent numbers, features or claims. Do not change measurements, floor plans, the disclaimer, agent contact details or price numbers; you may only choose whether prices are shown, on request or hidden. Keep copy plain and specific. Intro is 60 to 120 words; at most 5 highlights. If the instruction is ambiguous, put a short question in "questions" instead of guessing.`;

const NUM = /\d[\d,]*(?:\.\d+)?/g;
const numbersIn = (s) => (String(s).match(NUM) || []).map((n) => String(Number(n.replace(/,/g, ''))));
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

async function callClaude(client, facts, instruction) {
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 1500,
    system: SYSTEM,
    tools: [PATCH_TOOL],
    tool_choice: { type: 'tool', name: PATCH_TOOL.name },
    messages: [{ role: 'user', content: `Property data:\n${JSON.stringify(facts)}\n\nAgent instruction: ${instruction}` }],
  });
  const block = (res.content || []).find((b) => b.type === 'tool_use');
  return block && isObj(block.input) ? block.input : {};
}

function mergeListing(doc, patchListing, instruction, changes) {
  const listing = doc.property.listing || (doc.property.listing = {});
  const said = new Set(numbersIn(instruction));
  for (const [kind, label, numKey] of [['sale', 'sale price', 'price'], ['lease', 'lease rate', 'rate']]) {
    const p = patchListing && patchListing[kind];
    if (!isObj(p) || !isObj(listing[kind])) continue;
    const cur = listing[kind];
    if (DISPLAYS.includes(p.display) && p.display !== cur.display) {
      cur.display = p.display;
      changes.push({ hide: `Hid the ${label}`, on_request: `Set the ${label} to on request`, show: `Showing the ${label}` }[p.display]);
    }
    if (typeof p[numKey] === 'number' && p[numKey] !== cur[numKey] && said.has(String(p[numKey]))) {
      cur[numKey] = p[numKey];
      changes.push(`Set the ${label} to ${p[numKey]}`);
    }
    if (kind === 'lease' && typeof p.leaseType === 'string' && p.leaseType !== cur.leaseType) {
      cur.leaseType = p.leaseType;
      changes.push(`Lease type: ${p.leaseType}`);
    }
  }
}

// Returns { status, doc, changes, questions } or { status: 422, errors }.
async function compose({ facts, instruction, client, validate }) {
  const doc = clone(facts);
  const patch = await callClaude(client, facts, instruction);
  const changes = [];
  const questions = Array.isArray(patch.questions) ? patch.questions.filter((q) => typeof q === 'string' && q.trim()) : [];
  const allowed = new Set(numbersIn(JSON.stringify(facts)));
  const clean = (s) => numbersIn(s).every((n) => allowed.has(n));

  const kind = doc.property && doc.property.kind;
  const template = TEMPLATES.includes(patch.template) ? patch.template : doc.template || (kind === 'commercial' ? 'commercial-flyer' : 'residential-leave-behind');
  if (template !== doc.template) changes.push(`Template: ${template}`);
  doc.template = template;

  if (doc.property) mergeListing(doc, patch.listing, instruction, changes);

  if (typeof patch.headline === 'string' && patch.headline.trim() && patch.headline !== doc.headline) {
    if (clean(patch.headline)) { doc.headline = patch.headline.trim(); changes.push('Rewrote the headline'); }
    else questions.push('The headline I drafted used a number that is not in your listing facts. What should it say?');
  }
  if (typeof patch.intro === 'string' && patch.intro.trim() && patch.intro !== doc.intro) {
    const sentences = patch.intro.match(/[^.!?]+[.!?]*\s*/g) || [];
    const kept = sentences.filter(clean).join('').trim();
    if (kept) {
      doc.intro = kept;
      changes.push(kept.length < patch.intro.trim().length ? 'Rewrote the intro (removed a sentence with an unverified number)' : 'Rewrote the intro');
    }
  }
  if (Array.isArray(patch.highlights)) {
    const all = patch.highlights.filter((h) => typeof h === 'string' && h.trim()).slice(0, 5);
    const good = all.filter(clean);
    if (good.length < all.length) changes.push('Dropped a highlight that used a number not in your facts');
    if (good.length && JSON.stringify(good) !== JSON.stringify(doc.highlights)) { doc.highlights = good; changes.push('Updated the highlights'); }
  }
  if (Array.isArray(patch.sectionOrder) && patch.sectionOrder.every((s) => typeof s === 'string')
      && JSON.stringify(patch.sectionOrder) !== JSON.stringify(doc.sectionOrder)) {
    doc.sectionOrder = patch.sectionOrder;
    changes.push('Reordered the sections');
  }

  const photos = Array.isArray(doc.photos) ? doc.photos : [];
  if (isObj(patch.captions)) {
    for (const p of photos) {
      const c = patch.captions[p.id];
      if (typeof c === 'string' && c.trim() && c !== p.caption && clean(c)) { p.caption = c.trim(); changes.push(`Caption on ${p.id}: ${p.caption}`); }
    }
  }
  const coverIdx = photos.findIndex((p) => p.id === patch.coverPhotoId);
  if (coverIdx > 0) {
    const [cover] = photos.splice(coverIdx, 1);
    photos.unshift(cover);
    changes.push(`Cover photo: ${cover.caption || cover.id}`);
  }

  if (isObj(patch.style)) {
    doc.style = doc.style || {};
    if (typeof patch.style.accent === 'string' && patch.style.accent !== doc.style.accent) { doc.style.accent = patch.style.accent; changes.push(`Accent color: ${patch.style.accent}`); }
    if (['serif', 'sans'].includes(patch.style.display) && patch.style.display !== doc.style.display) { doc.style.display = patch.style.display; changes.push(`Headline font: ${patch.style.display}`); }
  }

  if (!doc.disclaimer) doc.disclaimer = DEFAULT_DISCLAIMER;

  const v = validate(doc);
  if (!v.ok) return { status: 422, errors: v.errors };
  return { status: 200, doc: v.doc || doc, changes, questions };
}

module.exports = { compose, MODEL };
