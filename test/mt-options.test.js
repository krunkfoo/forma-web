const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./_mt');
const { app, request, pullAll, stableId, auth } = t;

before(t.ready);

const KEY = { 'X-App-Key': 'test-app-key' };
const tokenOf = (url) => url.split('/').pop();
const OPTS = [{ id: 'A', label: 'Touch up' }, { id: 'B', label: 'Repaint' }];
const bidPayload = () => ({
  property: 'Maple Court', unit: '4B', trade: 'painting',
  scope: { revision: 1, revisionId: 'r1-aaaaaa', lines: [
    { ref: 'P1', room: 'Living', work: 'Walls', quantity: 300, unit: 'sq ft', confidence: 'measured' },
    { ref: 'P2', room: 'Hall', work: 'Ceiling', options: OPTS },
  ] },
});
const mkLink = async (kind, payload) => (await request(app).post('/api/links').set(KEY).send({ kind, title: 'x', payload })).body;
const getLink = (l) => request(app).get('/api/links/' + l.id).set(KEY).set('X-Link-Secret', l.secret);
const bid = (link, body) => request(app).post('/b/' + tokenOf(link.url)).type('form')
  .send({ bidder_name: 'Pat', email: 'pat@example.org', revisionId: 'r1-aaaaaa', price_0: '100', ...body });

test('bid page shows option inputs and the note; plain lines are unchanged', async () => {
  const link = await mkLink('bid', bidPayload());
  const page = await request(app).get('/b/' + tokenOf(link.url));
  assert.match(page.text, /Some work isn(?:'|&#39;)t decided yet\. Price each option; the manager chooses after pricing\./);
  assert.match(page.text, /Option A/);
  assert.match(page.text, /Touch up/);
  assert.match(page.text, /name="opt_1_0"/);
  assert.match(page.text, /name="opt_1_1"/);
  const plain = await mkLink('bid', { property: 'M', trade: 'painting', lines: [{ ref: 'P1', room: 'a', work: 'b' }] });
  const p2 = await request(app).get('/b/' + tokenOf(plain.url));
  assert.doesNotMatch(p2.text, /isn&#39;t decided/);
});

test('bid option prices are stored, validated and returned by GET', async () => {
  const link = await mkLink('bid', bidPayload());
  assert.equal((await bid(link, { opt_1_0: '', opt_1_1: '' })).status, 400, 'an option line needs one option priced');
  assert.equal((await bid(link, { opt_1_0: '-5' })).status, 400, 'negative');
  assert.equal((await bid(link, { opt_1_0: 'abc' })).status, 400, 'not a number');
  const ok = await bid(link, { opt_1_0: '200', opt_1_1: '950.5' });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /\$300.{1,3}\$1,050\.50 depending on options/);
  const r = (await getLink(link)).body.responses[0];
  assert.deepEqual(r.option_prices, { P2: { A: 200, B: 950.5 } });
  assert.deepEqual(r.line_prices, { P1: 100 });
  assert.equal(r.total, 300, 'total uses the lowest option');
  assert.equal(r.total_max, 1050.5);

  assert.equal((await bid(link, { opt_1_0: '', opt_1_1: '0' })).status, 200, 'blank is not quoted, zero is a price');
  const r2 = (await getLink(link)).body.responses[0];
  assert.deepEqual(r2.option_prices, { P2: { A: null, B: 0 } });
});

test('bid JSON takes optionPrices on the line; an excluded option line needs none', async () => {
  const link = await mkLink('bid', bidPayload());
  const post = (lines) => request(app).post('/b/' + tokenOf(link.url)).send({ bidder_name: 'Jo', email: 'jo@example.org', revisionId: 'r1-aaaaaa', lines });
  assert.equal((await post([{ ref: 'P1', price: 50 }, { ref: 'P2', optionPrices: { A: 10, B: null } }])).status, 200);
  assert.deepEqual((await getLink(link)).body.responses[0].option_prices, { P2: { A: 10, B: null } });
  assert.equal((await post([{ ref: 'P1', price: 50 }, { ref: 'P2', excluded: true }])).status, 200);
  const r = (await getLink(link)).body.responses[0];
  assert.deepEqual([r.option_prices, r.excluded], [{}, ['P2']]);
});

test('a bid without option lines returns no option fields', async () => {
  const link = await mkLink('bid', { property: 'M', trade: 'painting', lines: [{ ref: 'P1', room: 'a', work: 'b' }] });
  await request(app).post('/b/' + tokenOf(link.url)).type('form').send({ bidder_name: 'Z', email: 'z@example.org', price_0: '5' });
  const r = (await getLink(link)).body.responses[0];
  assert.equal(r.total_max, undefined);
  assert.deepEqual(r.option_prices, {});
});

test('a bad options shape is refused when the link is made', async () => {
  const bad = bidPayload();
  bad.scope.lines[1].options = [{ id: 'A', label: 'x' }, { id: 'A', label: 'y' }];
  const res = await request(app).post('/api/links').set(KEY).send({ kind: 'bid', title: 'x', payload: bad });
  assert.equal(res.status, 400);
});

const apPayload = () => ({
  property: 'Maple Court', unit: '4B', rooms: [], bids: [], total: 1000, images: [],
  optionLines: [{ ref: 'P2', room: 'Hall', work: 'Ceiling', options: [
    { id: 'A', label: 'Touch up', price: 200 }, { id: 'B', label: 'Repaint', price: 1050 }] }],
  colourPending: true,
  colourOptions: [{ name: 'Agreeable Gray', hex: '#d1cbc1' }, { name: 'Swiss Coffee', hex: '#ece6dc' }],
});
const answer = (link, body) => request(app).post('/a/' + tokenOf(link.url)).type('form').send({ name: 'Olive', decision: 'approved', ...body });

test('approval page shows option prices, a colour list and a range total', async () => {
  const link = await mkLink('approval', apPayload());
  const page = await request(app).get('/a/' + tokenOf(link.url));
  assert.match(page.text, /name="option_0" value="A"/);
  assert.match(page.text, /name="option_0" value="B"/);
  assert.match(page.text, /\$200\.00/);
  assert.match(page.text, /name="colourChoice" value="Swiss Coffee"/);
  assert.match(page.text, /\$1,200.{1,3}\$2,050 depending on options/);
  const free = apPayload();
  delete free.colourOptions;
  const p2 = await request(app).get('/a/' + tokenOf((await mkLink('approval', free)).url));
  assert.match(p2.text, /<input[^>]*name="colourChoice" type="text"/);
  const plain = await request(app).get('/a/' + tokenOf((await mkLink('approval', { property: 'M', rooms: [], bids: [], total: 5, images: [] })).url));
  assert.doesNotMatch(plain.text, /depending on options|colourChoice/);
});

test('approval saves chosenOptions and colourChoice and GET returns them', async () => {
  const link = await mkLink('approval', apPayload());
  assert.equal((await answer(link, {})).status, 400, 'approving needs the choices');
  assert.equal((await answer(link, { option_0: 'Z', colourChoice: 'Swiss Coffee' })).status, 400, 'unknown option');
  assert.equal((await answer(link, { option_0: 'B' })).status, 400, 'colour is pending');
  assert.equal((await answer(link, { option_0: 'B', colourChoice: 'Pink' })).status, 400, 'colour not on the list');
  assert.equal((await answer(link, { option_0: 'B', colourChoice: 'Swiss Coffee' })).status, 200);
  const r = (await getLink(link)).body.responses[0];
  assert.deepEqual([r.decision, r.chosen_options, r.colour_choice], ['approved', { P2: 'B' }, 'Swiss Coffee']);

  const json = await request(app).post('/a/' + tokenOf(link.url)).send({ name: 'O', decision: 'approved', chosenOptions: { P2: 'A' }, colourChoice: 'Agreeable Gray' });
  assert.equal(json.status, 200);
  assert.deepEqual((await getLink(link)).body.responses[0].chosen_options, { P2: 'A' });
  assert.equal((await answer(link, { decision: 'changes' })).status, 200, 'requesting changes needs no choices');
});

test('the approval payload the app sends is accepted, with unquoted prices', async () => {
  // Same keys and null prices as FormaCore's MakeTurnLinks.ApprovalPayload encodes (FlexibleDecisionsTests).
  const sent = { property: 'Unit 1', rooms: [{ name: 'Hall', decision: 'Walls: Repaint. Floor: Keep', finish: '' }], bids: [],
    total: 700, images: [], optionLines: [{ ref: 'F1', room: 'Hall', work: 'Floor', options: [
      { id: 'A', label: 'Clean', price: null }, { id: 'B', label: 'Replace', price: null }] }], colourPending: true };
  const link = await mkLink('approval', sent);
  assert.ok(link.url, 'link made');
  const page = await request(app).get('/a/' + tokenOf(link.url));
  assert.match(page.text, /name="option_0" value="B"/);
  assert.match(page.text, /name="colourChoice" type="text"/);
  assert.equal((await answer(link, { option_0: 'B', colourChoice: 'Cream' })).status, 200);
  const r = (await getLink(link)).body.responses[0];
  assert.deepEqual([r.chosen_options, r.colour_choice], [{ F1: 'B' }, 'Cream']);
});

test('a bound approval record carries chosenOptions and colourChoice', async () => {
  const team = await t.makeTeam('op');
  const { turn } = await t.makeTurn(team.manager, team.companyId, 1);
  const body = { turnId: turn, kind: 'approval', title: 'ap', payload: apPayload(),
    approval: { totalCents: 100000, showMarkup: false, summary: { property: 'M', unit: '4B', rooms: [], bids: [], total: 1000 } } };
  const res = await request(app).post('/api/mt/links').set(auth(team.manager.session, team.companyId)).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await answer(res.body, { option_0: 'A', colourChoice: 'Agreeable Gray' });
  const ap = (await pullAll(team.manager, team.companyId)).get(stableId('approval', res.body.link.id));
  assert.deepEqual([ap.data.decision, ap.data.chosenOptions, ap.data.colourChoice], ['approved', { P2: 'A' }, 'Agreeable Gray']);
});
