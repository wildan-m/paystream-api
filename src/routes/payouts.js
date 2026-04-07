const express = require('express');
const { db } = require('../db');
const { processWeeklyPayouts } = require('../services/payout');

const router = express.Router();

/**
 * GET /api/payouts
 *
 * List all payout runs with summary data: date range, total amounts, and vendor count.
 * Ordered by most recent first.
 */
router.get('/', (req, res) => {
  const payouts = db.prepare(`
    SELECT id, period_start, period_end, total_amount, platform_fee,
           vendor_count, buffer_balance_before, buffer_balance_after,
           status, created_at
    FROM payouts
    ORDER BY created_at DESC
  `).all();

  const totalDisbursed = payouts.reduce((sum, p) => sum + p.total_amount, 0);

  res.json({
    payouts,
    count: payouts.length,
    total_disbursed: totalDisbursed,
  });
});

/**
 * GET /api/payouts/:id
 *
 * Detailed breakdown of a single payout run, including per-vendor line items.
 */
router.get('/:id', (req, res) => {
  const payout = db.prepare(`
    SELECT id, period_start, period_end, total_amount, platform_fee,
           vendor_count, buffer_balance_before, buffer_balance_after,
           status, created_at
    FROM payouts
    WHERE id = ?
  `).get(req.params.id);

  if (!payout) {
    return res.status(404).json({ error: 'Payout run not found' });
  }

  // Fetch all vendor line items for this payout run
  const items = db.prepare(`
    SELECT pi.id, pi.vendor_id, pi.sales_count, pi.gross_amount,
           pi.commission_rate, pi.commission_amount, pi.net_payout,
           pi.status,
           v.name as vendor_name, v.email as vendor_email
    FROM payout_items pi
    JOIN vendors v ON v.id = pi.vendor_id
    WHERE pi.payout_id = ?
    ORDER BY pi.net_payout DESC
  `).all(req.params.id);

  res.json({
    payout,
    items,
    item_count: items.length,
  });
});

/**
 * POST /api/payouts/process
 *
 * Manually trigger payout calculation. Executes the same logic as the weekly cron job.
 * Useful for testing or processing off-schedule payouts.
 */
router.post('/process', (req, res) => {
  try {
    const result = processWeeklyPayouts();
    res.json(result);
  } catch (err) {
    console.error('[Payouts] Manual trigger failed:', err.message);
    res.status(500).json({ error: 'Payout processing failed', details: err.message });
  }
});

module.exports = router;
