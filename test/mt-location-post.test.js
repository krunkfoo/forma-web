const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

test('location POST routes use JSON coordinates without logging them', async () => {
  const before = { key: process.env.MAKETURN_APP_KEY, flag: process.env.PROPERTY_CONTEXT_ENABLED };
  process.env.MAKETURN_APP_KEY = 'location-test-key';
  process.env.PROPERTY_CONTEXT_ENABLED = '1';
  const app = express(); app.use(express.json());
  const seen = [];
  app.use('/api/mt', require('../routes/mtParcel').createRouter({ get: async (...args) => { seen.push(args); return { ok: true }; } }));
  app.use('/api/mt', require('../routes/mtPropertyContext').createRouter({ get: async (...args) => { seen.push(args); return { ok: true }; } }));
  app.use('/api/mt', require('../routes/mtSitePackage').createRouter({ get: async (...args) => { seen.push(args); return { ok: true }; } }));
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    for (const path of ['parcel', 'property-context', 'site-package']) {
      const res = await request(app).post(`/api/mt/${path}`).set('X-App-Key', 'location-test-key').send({ lat: 37.123456, lon: -122.654321 });
      assert.equal(res.status, 200, path);
    }
    assert.equal(seen.length, 3);
    assert.ok(!logs.some(x => /37\.123456|-122\.654321/.test(x)));
  } finally {
    console.log = original;
    for (const [k, v] of Object.entries({ MAKETURN_APP_KEY: before.key, PROPERTY_CONTEXT_ENABLED: before.flag })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
