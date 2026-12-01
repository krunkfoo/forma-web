// Built-in sample documents for the brochure templates. The residential property and its agent are invented. The
// commercial one is 1220 Howard Street with an invented broker, with the facts the 2024 offering memorandum gives.
// Photos are generated gradient placeholders (data urls), so the samples need no network and no files.

// A 1600 x 1000 stand-in photograph: a graded backdrop with a few plain shapes for the scene.
const scenes = {
  exterior: (a, b, c) => `<rect width="1600" height="1000" fill="url(#g)"/><rect y="760" width="1600" height="240" fill="${c}"/>`
    + `<rect x="330" y="330" width="940" height="460" fill="${b}" opacity=".85"/><path d="M290 340 800 150 1310 340z" fill="${a}" opacity=".9"/>`
    + [0, 1, 2].map((i) => `<rect x="${420 + i * 250}" y="440" width="150" height="190" fill="#fff" opacity=".55"/>`).join('')
    + `<rect x="1060" y="560" width="130" height="230" fill="#fff" opacity=".3"/>`,
  interior: (a, b, c) => `<rect width="1600" height="1000" fill="url(#g)"/><rect y="720" width="1600" height="280" fill="${c}"/>`
    + `<rect x="210" y="170" width="420" height="440" fill="#fff" opacity=".7"/><path d="M420 170v440M210 390h420" stroke="${b}" stroke-width="10" opacity=".5"/>`
    + `<rect x="760" y="520" width="640" height="200" rx="26" fill="${b}" opacity=".7"/><rect x="800" y="440" width="560" height="120" rx="26" fill="${a}" opacity=".6"/>`,
  warehouse: (a, b, c) => `<rect width="1600" height="1000" fill="url(#g)"/><rect y="800" width="1600" height="200" fill="${c}"/>`
    + [0, 1, 2, 3, 4].map((i) => `<path d="M${i * 400} 0 800 330 1600 ${i * 160}" stroke="${b}" stroke-width="5" fill="none" opacity=".25"/>`).join('')
    + `<rect x="160" y="360" width="420" height="440" fill="${b}" opacity=".8"/>` + [0, 1, 2, 3, 4, 5].map((i) => `<path d="M160 ${420 + i * 70}h420" stroke="#fff" opacity=".3" stroke-width="6"/>`).join('')
    + `<rect x="760" y="300" width="300" height="500" fill="${a}" opacity=".35"/><rect x="1180" y="420" width="260" height="380" fill="${a}" opacity=".5"/>`,
};

function photo(id, scene, [top, bottom, a, b, c], caption, role) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`
    + scenes[scene](a, b, c) + '</svg>';
  return { id, url: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), caption, ...(role && { role }) };
}

const rooms = (source, list) => list.map(([name, widthFt, lengthFt]) => ({ name, widthFt, lengthFt, sf: widthFt * lengthFt, source }));

const residential = {
  template: 'residential-leave-behind',
  property: {
    address: '482 Alder Street', city: 'San Francisco, CA', kind: 'residential',
    listing: { sale: { price: 1795000, display: 'show' } },
    facts: { beds: 3, baths: 2, buildingSf: { value: 1640, source: 'measured' }, ceilingFt: { value: 9, source: 'agent' }, lotSf: 2500, yearBuilt: 1928 },
  },
  headline: 'A sunlit Alder Street home with a garden to match its generous rooms',
  intro: 'Behind a quiet, tree-lined facade, 482 Alder Street opens into 1,640 square feet of easy, light-filled living. '
    + 'The living and dining rooms run front to back for long afternoons of natural light, and the kitchen steps out to a private garden. '
    + 'Three bedrooms sit together on the quiet side of the house, including a primary suite with its own bath. '
    + 'A separate den, a laundry room and nine-foot ceilings make the plan work as well for a home office as for a growing family.',
  highlights: [
    'Three bedrooms and two baths on a single level',
    'Nine-foot ceilings and original 1928 millwork',
    'Kitchen opens to a private rear garden',
    'Separate den suited to a home office',
    'Laundry room inside the home',
    'Quiet block, a short walk to shops and transit',
  ],
  photos: [
    photo('p1', 'exterior', ['#f2d9b8', '#e8b98a', '#c9694b', '#7d4a3a', '#6f8f5a'], 'Street view of 482 Alder Street', 'cover'),
    photo('p2', 'interior', ['#f6e6cf', '#e9cfa8', '#c98f5e', '#8a5a3a', '#b88a5c'], 'Living room with front-facing windows', 'interior'),
    photo('p3', 'interior', ['#efe6d8', '#d9c7ad', '#9fb4a1', '#5d7a68', '#a98d6a'], 'Kitchen opening to the garden', 'interior'),
    photo('p4', 'interior', ['#e4ebf1', '#c3d1de', '#8aa6c1', '#4f6f93', '#a8957d'], 'Primary bedroom', 'interior'),
    photo('p5', 'exterior', ['#dbe9d2', '#b9d3a8', '#6c9a5a', '#3f6a38', '#7fa36a'], 'Private rear garden', 'exterior'),
  ],
  floorplans: [{
    floor: 'Main level',
    rooms: rooms('measured', [
      ['Entry', 6, 8], ['Living room', 20, 16], ['Dining room', 12, 13], ['Kitchen', 14, 13], ['Den', 16, 14], ['Primary bedroom', 16, 14],
      ['Primary bath', 10, 9], ['Bedroom 2', 13, 12], ['Bedroom 3', 12, 11], ['Bath 2', 8, 7], ['Laundry', 8, 6],
    ]),
  }],
  agent: { name: 'Dana Reyes', brokerage: 'Northgate Realty', phone: '(415) 555-0142', email: 'dana@northgate.example', license: 'DRE #00000000' },
  style: { accent: '#1f3a5f', display: 'serif' },
  disclaimer: 'Square footage, room dimensions and other figures are approximate and have not been independently verified. '
    + 'Measured values come from a scan and may differ from public records or an appraisal. Buyers should verify everything '
    + 'that matters to them. Subject to errors, omissions, price change and withdrawal without notice. Equal Housing Opportunity.',
};

const commercial = {
  template: 'commercial-flyer',
  property: {
    address: '1220 Howard Street', city: 'San Francisco, CA', kind: 'commercial',
    listing: {
      sale: { display: 'on_request' },
      lease: { per: 'sf_yr', leaseType: 'NNN', term: '3 to 5 years', display: 'on_request' },
    },
    facts: { buildingSf: { value: 5500, source: 'agent' }, lotSf: 4356, ceilingFt: { value: 14, source: 'agent' }, zoning: 'WMUG', yearBuilt: 1934, suites: 1, floors: 2 },
  },
  headline: 'Two-story SoMa warehouse with 14-foot clear height and drive-up loading',
  intro: 'A 5,500 square foot, two-story warehouse in the heart of SoMa, built in 1934 and offered for sale or for lease. '
    + 'The open ground floor carries 14-foot clear height, two roll-up doors and 400 amp power, with a dedicated loading area at the front. '
    + 'Upstairs, a compact office level adds an open workroom, a conference room and storage. '
    + 'Zoned WMUG, the building suits light industrial, production, showroom or creative users who need real floor and real access.',
  highlights: [
    '5,500 SF across two levels on a 0.1 acre lot',
    'Two roll-up doors to a dedicated loading area',
    '14 ft clear height on the warehouse floor',
    '400 amp electrical service',
    'Second-floor office with open workroom and conference room',
    'Zoned WMUG, built in 1934',
    'Available for sale or for lease',
    'Single-tenant, 1 suite',
  ],
  photos: [
    photo('c1', 'exterior', ['#d7dde3', '#aeb9c4', '#556879', '#3c4b59', '#8e949a'], '1220 Howard Street, street frontage', 'cover'),
    photo('c2', 'warehouse', ['#e3e0da', '#c4c0b6', '#7c8a96', '#4b5864', '#9b978d'], 'Warehouse floor, looking toward the loading doors', 'interior'),
    photo('c3', 'warehouse', ['#ebe6dc', '#cfc7b6', '#a08a68', '#6b5a43', '#a39b8b'], 'Ground floor with 14 ft clear height', 'interior'),
    photo('c4', 'interior', ['#eceff2', '#cfd6dd', '#8fa1b3', '#566b80', '#a9a193'], 'Second-floor open workroom', 'interior'),
    photo('c5', 'interior', ['#f1ece3', '#d9cfbd', '#b49a74', '#7a6548', '#aa9f8c'], 'Second-floor conference room', 'interior'),
    photo('c6', 'exterior', ['#dfe4e8', '#bcc6cf', '#6e8294', '#445666', '#8f959b'], 'Roll-up loading doors', 'exterior'),
    photo('c7', 'warehouse', ['#e6e4df', '#c9c5bb', '#8a8f95', '#515a63', '#a09c92'], 'Loading area behind the roll-up doors', 'interior'),
  ],
  floorplans: [
    { floor: 'Ground', rooms: rooms('measured', [['Warehouse floor', 45, 72], ['Loading', 45, 14], ['Office', 24, 22], ['Restroom', 10, 10]]) },
    { floor: 'Second', rooms: rooms('measured', [['Open office', 24, 26], ['Conference', 14, 18], ['Storage', 12, 10]]) },
  ],
  agent: { name: 'Marcus Webb', brokerage: 'Keystone Commercial', phone: '(415) 555-0178', email: 'marcus@keystone.example', license: 'DRE #00000000' },
  style: { accent: '#9c3d1f', display: 'serif' },
  disclaimer: 'The information in this brochure comes from sources believed to be reliable but is not guaranteed. Square footage, '
    + 'room dimensions and other figures are approximate and should be verified independently by any prospective buyer or tenant. '
    + 'Offered subject to errors, omissions, change of price or terms, prior sale or lease, and withdrawal without notice.',
};

// An invented 18-key inn, for the commercial templates: keys are the number a hotel buyer reads first.
const hotel = {
  template: 'commercial-flyer',
  property: {
    address: 'The Larkin Inn', city: 'Healdsburg, CA', kind: 'commercial',
    listing: { sale: { display: 'on_request' } },
    facts: { buildingSf: { value: 9600, source: 'agent' }, lotSf: 14500, zoning: 'C-2', yearBuilt: 1962, floors: 2, keys: 18 },
  },
  headline: 'Eighteen-key wine country inn, renovated and open for business',
  intro: 'The Larkin Inn is an 18-key, two-story inn a short walk from the Healdsburg plaza, offered for sale. '
    + 'Six keys and the lobby, breakfast room and back-of-house sit on the ground floor, with twelve more guest rooms upstairs. '
    + 'The rooms were refreshed in 2022, and the property has on-site parking, a courtyard and a manager\'s office. '
    + 'It suits an owner-operator, a boutique hospitality group or an investor looking for a small, easily run hotel.',
  highlights: [
    '18 keys across two floors',
    '9,600 SF building on a 0.33 acre lot',
    'Guest rooms renovated in 2022',
    'Lobby, breakfast room and commercial kitchen',
    'Courtyard and on-site parking',
    'Walkable to the plaza, tasting rooms and restaurants',
    'Zoned C-2, built in 1962',
    'Offered for sale, price on request',
  ],
  photos: [
    photo('h1', 'exterior', ['#e9e1d3', '#cdbfa6', '#7d6a4c', '#4f6b5c', '#8a9a76'], 'The Larkin Inn, street frontage', 'cover'),
    photo('h2', 'interior', ['#f3ead9', '#e2cfae', '#b98a58', '#7a5b3d', '#b39468'], 'Lobby and reception', 'interior'),
    photo('h3', 'interior', ['#e7ecef', '#c7d3da', '#8da4b5', '#5a7388', '#a79c88'], 'King guest room', 'interior'),
    photo('h4', 'exterior', ['#dfeadb', '#bcd3b2', '#6f9a63', '#42683b', '#8aa878'], 'Courtyard', 'exterior'),
    photo('h5', 'interior', ['#f1e8dc', '#dbc9ae', '#a8855c', '#6f5238', '#a99877'], 'Breakfast room', 'interior'),
    photo('h6', 'interior', ['#ebeef1', '#cfd6dc', '#94a3b2', '#5e6f80', '#a8a090'], 'Queen guest room', 'interior'),
    photo('h7', 'exterior', ['#e4e0d8', '#c6beb0', '#867560', '#554a3c', '#97907f'], 'Second-floor walkway', 'exterior'),
  ],
  floorplans: [
    { floor: 'Ground', rooms: rooms('agent', [['Lobby', 22, 18], ['Breakfast room', 24, 16], ['Kitchen', 16, 12], ['Office', 12, 10], ['Laundry', 12, 10],
      ['Room 101', 14, 15], ['Room 102', 14, 15], ['Room 103', 14, 15], ['Room 104', 13, 14], ['Room 105', 13, 14], ['Room 106', 16, 15]]) },
    { floor: 'Second', rooms: rooms('agent', [['Room 201', 14, 15], ['Room 202', 14, 15], ['Room 203', 14, 15], ['Room 204', 14, 15], ['Room 205', 14, 15], ['Room 206', 14, 15],
      ['Room 207', 13, 14], ['Room 208', 13, 14], ['Room 209', 13, 14], ['Room 210', 13, 14], ['Room 211', 16, 15], ['Room 212', 16, 15]]) },
  ],
  agent: { name: 'Priya Natarajan', brokerage: 'Harborline Hospitality Advisors', phone: '(707) 555-0119', email: 'priya@harborline.example', license: 'DRE #00000000' },
  style: { accent: '#2f5d50', display: 'serif' },
  disclaimer: commercial.disclaimer,
};

// The sample that goes with a template, as a copy with the template set.
const forTemplate = (template) => {
  const doc = JSON.parse(JSON.stringify(template === 'residential-leave-behind' ? residential : commercial));
  doc.template = template;
  return doc;
};

module.exports = { residential, commercial, hotel, forTemplate };
