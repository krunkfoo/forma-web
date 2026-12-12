// Change thresholds here, without changing route or alert code.
module.exports = {
  immediateProblemTypes: ['scan_stalled', 'capture_error', 'save_failed', 'crash'],
  errorOutcomeTypes: ['capture_error', 'save_failed'],
  trackingLimitedSeconds: 30,
  problemScansPerInstallPerDay: 3,
  problemScansGlobalPerHour: 12,
  emailCooldownHours: 1,
  retentionDays: 180,
  rateLimitEventsPerHour: 600,
};
