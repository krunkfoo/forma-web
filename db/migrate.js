// Applies db/migrations/*.sql in order. Every file must be idempotent.
const fs = require('fs');
const path = require('path');
const db = require('./index');

async function applyMigrations() {
  const dir = path.join(__dirname, 'migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await db.query(fs.readFileSync(path.join(dir, file), 'utf8'));
    console.log(`✓ Migration applied: ${file}`);
  }
}

module.exports = { applyMigrations };
