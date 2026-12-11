const express = require('express');
const Stripe = require('stripe');
const { requireMtSession, requireMember } = require('../middleware/mtAuth');
const credits = require('../lib/mtCredits');

const off = (req, res, next) => credits.enabled() ? next() : res.status(503).json({ error: 'credits_off' });
const configured = (req, res, next) => process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET ? next() : res.status(503).json({ error: 'stripe_not_configured' });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const stripeClient = (given) => given || new Stripe(process.env.STRIPE_SECRET_KEY);

function createRouter(given) {
  const router = express.Router();
  router.get('/credits', off, requireMtSession, requireMember(), wrap(async (req, res) => res.json({ balance: await credits.balance(req.companyId) })));
  router.post('/credits/checkout', off, requireMtSession, requireMember('manager', 'regional'), configured, wrap(async (req, res) => {
    const pack = credits.PACKS[req.body && req.body.pack];
    if (!pack) return res.status(400).json({ error: 'invalid_pack' });
    const session = await stripeClient(given).checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{ price_data: { currency: 'usd', unit_amount: pack.cents, product_data: { name: `${pack.credits} photo previews` } }, quantity: 1 }],
      success_url: 'https://maketurn.ai/app/credits/success',
      cancel_url: 'https://maketurn.ai/app/credits/cancel',
      metadata: { company_id: req.companyId, credits: String(pack.credits) },
    });
    res.json({ url: session.url });
  }));
  return router;
}

function createWebhookRouter(given) {
  const router = express.Router();
  router.post('/webhook', off, configured, express.raw({ type: 'application/json' }), wrap(async (req, res) => {
    let event;
    try { event = stripeClient(given).webhooks.constructEvent(req.body, req.get('Stripe-Signature'), process.env.STRIPE_WEBHOOK_SECRET); }
    catch { return res.status(400).json({ error: 'invalid_signature' }); }
    if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return res.json({ received: true });
    const session = event.data.object;
    const pack = credits.PACKS[session.metadata && session.metadata.credits];
    if (session.payment_status !== 'paid') return res.json({ received: true });
    if (!pack || session.amount_total !== pack.cents || session.currency !== 'usd'
      || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(session.metadata.company_id) || !session.id) return res.status(400).json({ error: 'invalid_checkout' });
    await credits.add(session.metadata.company_id.toLowerCase(), pack.credits, 'purchase', session.id);
    res.json({ received: true });
  }));
  return router;
}

module.exports = { createRouter, createWebhookRouter };
