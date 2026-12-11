const crypto = require('crypto');
const db = require('../db');

const PACKS = Object.freeze({ 10: { credits: 10, cents: 2000 }, 50: { credits: 50, cents: 10000 } });
const enabled = () => process.env.CREDITS_ENABLED === '1';
const exec = (c, sql, params) => c.query(sql, params);

async function balance(companyId) {
  const { rows } = await db.query('SELECT balance FROM mt_credit_balances WHERE company_id=$1', [companyId]);
  return rows.length ? Number(rows[0].balance) : 0;
}

async function add(companyId, amount, kind, reference) {
  return db.tx(async (c) => {
    const found = await exec(c, 'SELECT id FROM mt_credit_ledger WHERE kind=$1 AND reference=$2', [kind, reference]);
    if (found.rows.length) return false;
    const id = crypto.randomUUID();
    await exec(c, `INSERT INTO mt_credit_ledger (id,company_id,kind,amount,reference)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (kind,reference) DO NOTHING`, [id, companyId, kind, amount, reference]);
    const own = await exec(c, 'SELECT id FROM mt_credit_ledger WHERE id=$1', [id]);
    if (!own.rows.length) return false;
    await exec(c, `INSERT INTO mt_credit_balances (company_id,balance) VALUES ($1,$2)
      ON CONFLICT (company_id) DO UPDATE SET balance=mt_credit_balances.balance + $2`, [companyId, amount]);
    return true;
  });
}

async function debit(companyId, reference) {
  return db.tx(async (c) => {
    await exec(c, 'INSERT INTO mt_credit_balances (company_id,balance) VALUES ($1,0) ON CONFLICT (company_id) DO NOTHING', [companyId]);
    const { rows } = await exec(c, 'UPDATE mt_credit_balances SET balance = balance - 1 WHERE company_id=$1 AND balance>0 RETURNING balance', [companyId]);
    if (!rows.length) return null;
    await exec(c, 'INSERT INTO mt_credit_ledger (id,company_id,kind,amount,reference) VALUES ($1,$2,$3,-1,$4)', [crypto.randomUUID(), companyId, 'render', reference]);
    return Number(rows[0].balance);
  });
}

async function refund(companyId, reference) {
  return add(companyId, 1, 'refund', reference);
}

async function grant(companyId, count, reference) {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('invalid_grant');
  return add(companyId, count, 'admin_grant', reference);
}

module.exports = { PACKS, enabled, balance, add, debit, refund, grant };
