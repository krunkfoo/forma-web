// Shared setup for the mt-*.test.js files: in-memory Postgres, a stubbed email send, and sign-in helpers.
// It has no tests of its own (node --test also runs it, which does nothing).
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const request = require('supertest');
const { newDb } = require('pg-mem');

process.env.MAKETURN_APP_KEY = 'test-app-key';
process.env.JWT_SECRET = 'x'.repeat(40);
for (const k of ['RESEND_API_KEY', 'MAKETURN_FROM_EMAIL', 'NOTIFY_EMAIL', 'PUBLIC_BASE_URL']) delete process.env[k];

const db = require('../db');
const { Pool } = newDb().adapters.createPg();
const pool = new Pool();
db.pool = pool;
db.query = (text, params) => pool.query(text, params);

const email = require('../lib/email');
const sent = [];
email.sendEmail = async (m) => { sent.push(m); };

const app = require('../server');
const { applyMigrations } = require('../db/migrate');
const mt = require('../db/mt');
const { stableId } = require('../lib/stableId');

async function ready() {
  const log = console.log;
  console.log = () => {};
  try { await applyMigrations(); } finally { console.log = log; }
}

let ipn = 0;
const ip = () => `10.1.${(ipn >> 8) & 255}.${ipn++ & 255}`;
let T0 = Date.now();
const at = (sec = 0) => new Date(T0 + sec * 1000).toISOString();
const uuid = () => crypto.randomUUID();
const auth = (session, companyId) => ({ Authorization: 'Bearer ' + session, ...(companyId ? { 'X-Company-Id': companyId } : {}) });

async function signIn(addr) {
  const r = await request(app).post('/api/mt/auth/start').set('X-Forwarded-For', ip()).send({ email: addr });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mail = sent[sent.length - 1];
  const code = mail.text.match(/code: (\d{6})/)[1];
  const v = await request(app).post('/api/mt/auth/verify').send({ email: addr, code });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return v.body;
}

async function makeCompany(session, name = 'Acme PM') {
  const r = await request(app).post('/api/mt/companies').set(auth(session)).send({ name });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.company.id;
}

async function addMember(companyId, addr, role) {
  await db.query(
    `INSERT INTO mt_memberships (id, company_id, email, role, status) VALUES ($1,$2,$3,$4,'invited')`,
    [uuid(), companyId, addr, role]
  );
  return signIn(addr);
}

// A company with one member of each role. Each entry is { session, user }.
async function makeTeam(tag) {
  const reg = await signIn(`regional@${tag}.test`);
  const companyId = await makeCompany(reg.session, `${tag} PM`);
  const team = { companyId, regional: reg };
  team.manager = await addMember(companyId, `manager@${tag}.test`, 'manager');
  team.walker = await addMember(companyId, `walker@${tag}.test`, 'walker');
  team.viewer = await addMember(companyId, `viewer@${tag}.test`, 'owner_viewer');
  // Keep timestamps stable within a test while allowing slow full-suite startup.
  T0 = Date.now() + 10_000;
  return team;
}

const rec = (type, id, parentId, data = {}, sec = 0, extra = {}) => ({
  type, id, parentId: parentId || null, updatedAt: at(sec), updatedBy: null, deletedAt: null, data, ...extra,
});
const push = (who, companyId, records) =>
  request(app).post('/api/mt/sync').set(auth(who.session, companyId)).send({ records });
const pull = (who, companyId, since = 0, limit = 500) =>
  request(app).get(`/api/mt/sync?since=${since}&limit=${limit}`).set(auth(who.session, companyId));
async function pullAll(who, companyId) {
  const res = await pull(who, companyId);
  assert.equal(res.status, 200);
  return new Map(res.body.records.map((r) => [r.id, r]));
}

// The record with the baseUpdatedAt a client that had just pulled it would send.
async function base(companyId, r) {
  const stored = await mt.getRecord(null, companyId, r.id);
  return stored ? { ...r, baseUpdatedAt: new Date(stored.updated_at).toISOString() } : r;
}

// property -> unit -> turn, pushed by `who` (a manager or regional).
async function makeTurn(who, companyId, sec = 0) {
  const property = uuid(), unit = uuid(), turn = uuid();
  const res = await push(who, companyId, [
    rec('property', property, null, { name: 'Maple Court' }, sec),
    rec('unit', unit, property, { name: '4B' }, sec),
    rec('turn', turn, unit, { number: 1 }, sec),
  ]);
  assert.deepEqual(res.body.results.map((r) => r.status), ['applied', 'applied', 'applied'], JSON.stringify(res.body));
  return { property, unit, turn };
}

module.exports = { app, db, mt, sent, ready, stableId, signIn, makeCompany, addMember, makeTeam, rec, base, push, pull, pullAll, makeTurn, auth, at, uuid, ip, request };
