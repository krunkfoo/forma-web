const db = require('../db');
const rules = require('./telemetryRules');

module.exports = async function purgeTelemetry() {
  const cutoff = new Date(Date.now() - rules.retentionDays * 86400000);
  await db.query('DELETE FROM telemetry_events WHERE received_at < $1', [cutoff]);
};
