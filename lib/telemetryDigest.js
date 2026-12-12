const crypto = require('crypto');
const db = require('../db');
const email = require('./email');

// Run on startup and daily. A unique alert key makes restarts safe.
module.exports = async function telemetryDigest() {
  if (!process.env.ADMIN_ALERT_EMAIL) return;
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end.getTime() - 86400000);
  const key = `digest:${start.toISOString().slice(0, 10)}`;
  const alerts = (await db.query('SELECT kind, status, email_state FROM telemetry_alerts WHERE created_at >= $1 AND created_at < $2', [start, end])).rows;
  const r = await db.query(`INSERT INTO telemetry_alerts (id,alert_key,kind,detail,email_state,status)
    VALUES ($1,$2,'digest',$3,'pending','resolved') ON CONFLICT (alert_key) DO NOTHING RETURNING id`,
  [crypto.randomUUID(), key, `${alerts.length} alerts on ${start.toISOString().slice(0, 10)}`]);
  if (!r.rowCount) return;
  const id = r.rows[0].id;
  try {
    const counts = {};
    for (const a of alerts) counts[a.kind] = (counts[a.kind] || 0) + 1;
    const failures = alerts.filter(a => a.email_state === 'failed').length;
    await email.sendEmail({ to: process.env.ADMIN_ALERT_EMAIL, subject: `MakeTurn daily digest · ${start.toISOString().slice(0, 10)}`,
      text: `${alerts.length} alerts. ${failures} email delivery failures.\n${Object.entries(counts).map(([k,v]) => `${k}: ${v}`).join('\n')}\n\n${process.env.PUBLIC_BASE_URL || 'https://maketurn.ai'}/admin/alerts` });
    await db.query("UPDATE telemetry_alerts SET email_state='sent', email_sent_at=$2 WHERE id=$1", [id, new Date()]);
  } catch (err) {
    await db.query("UPDATE telemetry_alerts SET email_state='failed', email_error=$2 WHERE id=$1", [id, String(err.code || err.message).slice(0, 160)]);
  }
};
