const express = require('express');
const { db } = require('../db');

const router = express.Router();

/**
 * GET /api/dashboard/stats
 *
 * High-level platform metrics for the admin dashboard:
 *   - Total sales revenue and count
 *   - Active subscription count and MRR
 *   - Pending payout amount (uncommitted vendor earnings)
 *   - Current buffer balance
 */
router.get('/stats', (req, res) => {
  const salesStats = db.prepare(`
    SELECT COUNT(*) as count, COALESCE(SUM(amount), 0) as total_revenue
    FROM sales WHERE status = 'completed'
  `).get();

  const subscriptionStats = db.prepare(`
    SELECT COUNT(*) as active_count,
           COALESCE(SUM(plan_amount), 0) as mrr
    FROM subscriptions WHERE status = 'active'
  `).get();

  const totalPaidOut = db.prepare(`
    SELECT COALESCE(SUM(net_payout), 0) as total
    FROM payout_items WHERE status = 'paid'
  `).get().total;

  const bufferBalance = salesStats.total_revenue - totalPaidOut;

  // Pending payouts: estimated commission for vendors with unsettled weekly sales
  const vendorsWithSales = db.prepare(`
    SELECT weekly_sales_count, commission_override
    FROM vendors
    WHERE status = 'active' AND weekly_sales_count >= 2
  `).all();

  let pendingPayouts = 0;
  for (const v of vendorsWithSales) {
    // Rough estimate using current tier rate
    const rate = v.commission_override || estimateRate(v.weekly_sales_count);
    const vendorWeeklyRevenue = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM sales
      WHERE vendor_id IN (
        SELECT id FROM vendors WHERE weekly_sales_count = ?
      )
      AND created_at >= datetime('now', '-7 days')
      AND status = 'completed'
    `).get(v.weekly_sales_count).total;

    pendingPayouts += vendorWeeklyRevenue * rate;
  }

  const vendorCount = db.prepare(`
    SELECT COUNT(*) as count FROM vendors WHERE status = 'active'
  `).get().count;

  const recentPayouts = db.prepare(`
    SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
    FROM payouts WHERE created_at >= datetime('now', '-30 days')
  `).get();

  res.json({
    sales: {
      total_count: salesStats.count,
      total_revenue: salesStats.total_revenue,
    },
    subscriptions: {
      active_count: subscriptionStats.active_count,
      monthly_recurring_revenue: subscriptionStats.mrr,
    },
    payouts: {
      pending_amount: pendingPayouts,
      last_30_days_count: recentPayouts.count,
      last_30_days_total: recentPayouts.total,
    },
    platform: {
      buffer_balance: bufferBalance,
      active_vendors: vendorCount,
    },
  });
});

/**
 * GET /api/dashboard/sales
 *
 * Sales list with attribution data. Supports filtering:
 *   - ?vendor_id=<id>   Filter by vendor
 *   - ?from=<date>      Start date (YYYY-MM-DD)
 *   - ?to=<date>        End date (YYYY-MM-DD)
 *   - ?source=<utm>     Filter by UTM source
 *   - ?limit=<n>        Results per page (default 50, max 200)
 *   - ?offset=<n>       Pagination offset
 */
router.get('/sales', (req, res) => {
  const { vendor_id, from, to, source, limit = 50, offset = 0 } = req.query;

  let query = `
    SELECT s.id, s.vendor_id, s.customer_email, s.customer_name, s.amount,
           s.currency, s.license_key, s.utm_source, s.utm_medium, s.utm_campaign,
           s.status, s.created_at,
           v.name as vendor_name
    FROM sales s
    JOIN vendors v ON v.id = s.vendor_id
    WHERE 1=1
  `;
  const params = [];

  if (vendor_id) {
    query += ' AND s.vendor_id = ?';
    params.push(vendor_id);
  }

  if (from) {
    query += ' AND s.created_at >= ?';
    params.push(from);
  }

  if (to) {
    query += ' AND s.created_at <= ?';
    params.push(`${to}T23:59:59`);
  }

  if (source) {
    query += ' AND s.utm_source = ?';
    params.push(source);
  }

  // Get total count for pagination
  const countQuery = query.replace(
    /SELECT .+ FROM/,
    'SELECT COUNT(*) as total FROM',
  );
  const total = db.prepare(countQuery).get(...params).total;

  // Apply pagination
  const pageLimit = Math.min(parseInt(limit, 10) || 50, 200);
  const pageOffset = parseInt(offset, 10) || 0;
  query += ' ORDER BY s.created_at DESC LIMIT ? OFFSET ?';
  params.push(pageLimit, pageOffset);

  const sales = db.prepare(query).all(...params);

  // Attribution summary for the filtered set
  const attributionQuery = `
    SELECT COALESCE(s.utm_source, 'direct') as source,
           COUNT(*) as count,
           COALESCE(SUM(s.amount), 0) as revenue
    FROM sales s
    WHERE s.status = 'completed'
    ${vendor_id ? 'AND s.vendor_id = ?' : ''}
    ${from ? 'AND s.created_at >= ?' : ''}
    ${to ? 'AND s.created_at <= ?' : ''}
    GROUP BY s.utm_source
    ORDER BY revenue DESC
  `;
  const attrParams = [];
  if (vendor_id) attrParams.push(vendor_id);
  if (from) attrParams.push(from);
  if (to) attrParams.push(`${to}T23:59:59`);

  const attribution = db.prepare(attributionQuery).all(...attrParams);

  res.json({
    sales,
    pagination: {
      total,
      limit: pageLimit,
      offset: pageOffset,
      has_more: pageOffset + pageLimit < total,
    },
    attribution,
  });
});

/**
 * Estimate commission rate from weekly sales count (mirrors payout service logic).
 */
function estimateRate(salesCount) {
  if (salesCount < 2) return 0;
  if (salesCount <= 5) return 0.20;
  if (salesCount <= 10) return 0.25;
  if (salesCount <= 15) return 0.30;
  return 0.35;
}

module.exports = router;
