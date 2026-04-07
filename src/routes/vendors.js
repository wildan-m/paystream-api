const express = require('express');
const { db } = require('../db');
const { calculateCommissionRate } = require('../services/payout');

const router = express.Router();

/**
 * GET /api/vendors
 *
 * List all vendors with their sales count, current commission tier, and total earnings.
 * Supports optional filtering by status query parameter.
 */
router.get('/', (req, res) => {
  const { status } = req.query;

  let query = `
    SELECT v.id, v.name, v.email, v.status, v.stripe_account_id,
           v.weekly_sales_count, v.total_sales_count, v.total_earnings,
           v.commission_override, v.created_at, v.updated_at,
           (SELECT COUNT(*) FROM sales s WHERE s.vendor_id = v.id) as lifetime_sales
    FROM vendors v
  `;
  const params = [];

  if (status) {
    query += ' WHERE v.status = ?';
    params.push(status);
  }

  query += ' ORDER BY v.total_earnings DESC';

  const vendors = db.prepare(query).all(...params);

  // Enrich each vendor with their computed commission tier
  const enriched = vendors.map((vendor) => ({
    ...vendor,
    commission_tier: getCommissionTierLabel(vendor.weekly_sales_count),
    current_commission_rate: vendor.commission_override
      || calculateCommissionRate(vendor.weekly_sales_count),
  }));

  res.json({ vendors: enriched, count: enriched.length });
});

/**
 * GET /api/vendors/:id
 *
 * Detailed vendor profile including recent sales breakdown and subscription counts.
 */
router.get('/:id', (req, res) => {
  const vendor = db.prepare(`
    SELECT v.*,
           (SELECT COUNT(*) FROM sales s WHERE s.vendor_id = v.id) as lifetime_sales,
           (SELECT COUNT(*) FROM subscriptions sub WHERE sub.vendor_id = v.id AND sub.status = 'active') as active_subscriptions
    FROM vendors v
    WHERE v.id = ?
  `).get(req.params.id);

  if (!vendor) {
    return res.status(404).json({ error: 'Vendor not found' });
  }

  // Fetch recent sales (last 30 days)
  const recentSales = db.prepare(`
    SELECT id, customer_email, amount, currency, license_key,
           utm_source, status, created_at
    FROM sales
    WHERE vendor_id = ? AND created_at >= datetime('now', '-30 days')
    ORDER BY created_at DESC
    LIMIT 50
  `).all(req.params.id);

  // Compute sales breakdown by source
  const salesBySource = db.prepare(`
    SELECT COALESCE(utm_source, 'direct') as source, COUNT(*) as count, SUM(amount) as revenue
    FROM sales
    WHERE vendor_id = ?
    GROUP BY utm_source
    ORDER BY revenue DESC
  `).all(req.params.id);

  res.json({
    vendor: {
      ...vendor,
      commission_tier: getCommissionTierLabel(vendor.weekly_sales_count),
      current_commission_rate: vendor.commission_override
        || calculateCommissionRate(vendor.weekly_sales_count),
    },
    recent_sales: recentSales,
    sales_by_source: salesBySource,
  });
});

/**
 * GET /api/vendors/:id/payouts
 *
 * Payout history for a specific vendor, ordered by most recent first.
 */
router.get('/:id/payouts', (req, res) => {
  const vendor = db.prepare('SELECT id, name, email FROM vendors WHERE id = ?').get(req.params.id);
  if (!vendor) {
    return res.status(404).json({ error: 'Vendor not found' });
  }

  const payouts = db.prepare(`
    SELECT pi.id, pi.payout_id, pi.sales_count, pi.gross_amount,
           pi.commission_rate, pi.commission_amount, pi.net_payout,
           pi.status, pi.created_at,
           p.period_start, p.period_end
    FROM payout_items pi
    JOIN payouts p ON p.id = pi.payout_id
    WHERE pi.vendor_id = ?
    ORDER BY pi.created_at DESC
  `).all(req.params.id);

  const totalPaid = payouts
    .filter((p) => p.status === 'paid')
    .reduce((sum, p) => sum + p.net_payout, 0);

  res.json({
    vendor,
    payouts,
    total_paid: totalPaid,
    payout_count: payouts.length,
  });
});

/**
 * Map a weekly sales count to its human-readable commission tier label.
 */
function getCommissionTierLabel(salesCount) {
  if (salesCount < 2) return 'Below threshold';
  if (salesCount <= 5) return 'Bronze (20%)';
  if (salesCount <= 10) return 'Silver (25%)';
  if (salesCount <= 15) return 'Gold (30%)';
  return 'Platinum (35%)';
}

module.exports = router;
