const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const t = require('./_mt');
const { createRouter, createWebhookRouter } = require('../routes/mtCredits');
const credits = require('../lib/mtCredits');

before(t.ready);

test('credits are off by default', async () => {
  const team = await t.makeTeam('credits-off');
  delete process.env.CREDITS_ENABLED;
  assert.deepEqual((await t.request(t.app).get('/api/mt/credits').set(t.auth(team.manager.session, team.companyId))).body, { error: 'credits_off' });
});

test('checkout role, price and webhook idempotency', async () => {
  const team = await t.makeTeam('credits-buy');
  process.env.CREDITS_ENABLED = '1';
  process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_mock';
  let sessionArgs;
  const stripe = { checkout: { sessions: { create: async (args) => { sessionArgs = args; return { id: 'cs_123', url: 'https://checkout.stripe.test/session' }; } } },
    webhooks: { constructEvent: () => ({ type: 'checkout.session.completed', data: { object: { id: 'cs_123', payment_status: 'paid', metadata: sessionArgs.metadata, amount_total: 2000, currency: 'usd' } } }) } };
  const app = express(); app.use(express.json()); app.use('/api/mt', createRouter(stripe));
  app.use('/api/stripe', createWebhookRouter(stripe));
  const buy = (who) => t.request(app).post('/api/mt/credits/checkout').set(t.auth(who.session, team.companyId)).send({ pack: 10 });
  assert.equal((await buy(team.walker)).status, 403);
  assert.equal((await buy(team.manager)).body.url, 'https://checkout.stripe.test/session');
  assert.equal(sessionArgs.line_items[0].price_data.unit_amount, 2000);
  for (let i = 0; i < 2; i++) assert.equal((await t.request(app).post('/api/stripe/webhook').set('Stripe-Signature', 'mock').send({})).status, 200);
  assert.equal(await credits.balance(team.companyId), 10);
  delete process.env.CREDITS_ENABLED;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
});

test('debit never goes negative and refund happens once', async () => {
  const team = await t.makeTeam('credits-ledger');
  assert.equal(await credits.debit(team.companyId, 'render-a'), null);
  await credits.grant(team.companyId, 1, 'test-grant');
  assert.equal(await credits.debit(team.companyId, 'render-a'), 0);
  assert.equal(await credits.debit(team.companyId, 'render-b'), null);
  await credits.refund(team.companyId, 'render-a');
  await credits.refund(team.companyId, 'render-a');
  assert.equal(await credits.balance(team.companyId), 1);
});

test('signed-in managers see packs and viewers cannot buy', async () => {
  const team = await t.makeTeam('credits-page');
  process.env.CREDITS_ENABLED = '1';
  const jar = (who) => ({ Cookie: `mt_session=${who.session}; mt_company=${team.companyId}` });
  const page = await t.request(t.app).get('/app/credits').set(jar(team.manager));
  assert.equal(page.status, 200);
  assert.match(page.text, /Buy photo previews/);
  assert.match(page.text, /50 photo previews/);
  assert.equal((await t.request(t.app).get('/app/credits').set(jar(team.viewer))).status, 403);
  assert.equal((await t.request(t.app).get('/app/credits/success').set(jar(team.manager))).status, 200);
  delete process.env.CREDITS_ENABLED;
});
