const cron = require('node-cron');
const { processWeeklyPayouts } = require('./services/payout');

/**
 * Schedule the weekly payout job.
 * Runs every Monday at 9:00 AM server time.
 *
 * Cron expression: minute hour day-of-month month day-of-week
 *   0 9 * * 1  →  At 09:00 on Monday
 */
function startCronJobs() {
  cron.schedule('0 9 * * 1', () => {
    console.log(`[Cron] Weekly payout job triggered at ${new Date().toISOString()}`);

    try {
      const result = processWeeklyPayouts();
      console.log(`[Cron] Payout result: ${result.status}`);
    } catch (err) {
      console.error('[Cron] Payout job failed:', err.message);
    }
  }, {
    timezone: 'America/New_York',
  });

  console.log('[Cron] Weekly payout job scheduled: Monday 9:00 AM ET');
}

module.exports = { startCronJobs };
