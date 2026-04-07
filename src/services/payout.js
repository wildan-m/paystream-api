const { v4: uuidv4 } = require('uuid');
const { db } = require('../db');
const { sendPayoutSummary } = require('./email');

/** Minimum buffer balance the platform must retain before disbursing payouts */
const MINIMUM_BUFFER = 5000;

/**
 * Determine the commission rate for a vendor based on their weekly sales volume.
 * Higher-performing vendors earn a larger share of revenue.
 *
 * Tier structure:
 *   0-1 sales  → 0% (minimum threshold not met)
 *   2-5 sales  → 20%
 *   6-10 sales → 25%
 *   11-15 sales → 30%
 *   16+ sales  → 35%
 */
function calculateCommissionRate(salesCount) {
  if (salesCount < 2) return 0;
  if (salesCount <= 5) return 0.20;
  if (salesCount <= 10) return 0.25;
  if (salesCount <= 15) return 0.30;
  return 0.35;
}

/**
 * Calculate commission details for a specific vendor.
 * Returns the rate, gross revenue, commission amount, and net payout.
 */
function calculateCommissions(vendorId, salesCount) {
  // Fetch the vendor's unpaid sales for this period
  const salesTotal = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total
    FROM sales
    WHERE vendor_id = ? AND status = 'completed'
    AND created_at >= datetime('now', '-7 days')
  `).get(vendorId);

  const grossAmount = salesTotal.total;
  const rate = calculateCommissionRate(salesCount);
  const commissionAmount = grossAmount * rate;
  const netPayout = commissionAmount;

  return {
    grossAmount,
    commissionRate: rate,
    commissionAmount,
    netPayout,
  };
}

/**
 * Process weekly payouts for all active vendors.
 *
 * Steps:
 * 1. Calculate the available buffer balance from total platform revenue
 * 2. Verify the buffer exceeds the $5,000 minimum before proceeding
 * 3. For each vendor with qualifying sales, compute tiered commissions
 * 4. Create payout records and individual line items
 * 5. Send payout notification emails to each vendor
 * 6. Reset weekly sales counters
 */
function processWeeklyPayouts() {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const periodStart = weekAgo.toISOString().split('T')[0];
  const periodEnd = now.toISOString().split('T')[0];

  console.log(`\n${'='.repeat(60)}`);
  console.log(`[Payout] Processing weekly payouts: ${periodStart} to ${periodEnd}`);
  console.log(`${'='.repeat(60)}`);

  // Calculate current platform buffer from all completed sales minus all previous payouts
  const totalRevenue = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM sales WHERE status = 'completed'
  `).get().total;

  const totalPaidOut = db.prepare(`
    SELECT COALESCE(SUM(net_payout), 0) as total FROM payout_items WHERE status = 'paid'
  `).get().total;

  const bufferBalance = totalRevenue - totalPaidOut;

  console.log(`[Payout] Buffer balance: $${bufferBalance.toFixed(2)}`);
  console.log(`[Payout] Minimum required: $${MINIMUM_BUFFER.toFixed(2)}`);

  if (bufferBalance < MINIMUM_BUFFER) {
    console.log('[Payout] Insufficient buffer balance. Skipping payout run.');
    return { status: 'skipped', reason: 'insufficient_buffer', bufferBalance };
  }

  // Find all active vendors with sales this week
  const vendors = db.prepare(`
    SELECT v.id, v.name, v.email, v.weekly_sales_count,
           v.commission_override
    FROM vendors v
    WHERE v.status = 'active' AND v.weekly_sales_count >= 2
  `).all();

  if (vendors.length === 0) {
    console.log('[Payout] No vendors qualify for payouts this period.');
    return { status: 'skipped', reason: 'no_qualifying_vendors', bufferBalance };
  }

  // Calculate total disbursement to verify it stays within buffer limits
  let totalDisbursement = 0;
  const vendorPayouts = [];

  for (const vendor of vendors) {
    const commission = calculateCommissions(vendor.id, vendor.weekly_sales_count);

    // Apply vendor-specific commission override if set
    if (vendor.commission_override) {
      commission.commissionRate = vendor.commission_override;
      commission.commissionAmount = commission.grossAmount * vendor.commission_override;
      commission.netPayout = commission.commissionAmount;
    }

    if (commission.netPayout > 0) {
      vendorPayouts.push({ vendor, commission });
      totalDisbursement += commission.netPayout;
    }
  }

  // Ensure disbursement doesn't breach the minimum buffer
  const projectedBuffer = bufferBalance - totalDisbursement;
  if (projectedBuffer < MINIMUM_BUFFER) {
    console.log(`[Payout] Disbursement of $${totalDisbursement.toFixed(2)} would breach buffer minimum.`);
    console.log(`[Payout] Projected balance: $${projectedBuffer.toFixed(2)}. Holding payouts.`);
    return { status: 'held', reason: 'would_breach_buffer', bufferBalance, totalDisbursement };
  }

  // Create the payout run record
  const payoutId = uuidv4();
  const platformFee = vendorPayouts.reduce(
    (sum, vp) => sum + (vp.commission.grossAmount - vp.commission.netPayout),
    0,
  );

  const insertPayout = db.prepare(`
    INSERT INTO payouts (id, period_start, period_end, total_amount, platform_fee,
                         vendor_count, buffer_balance_before, buffer_balance_after, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processed')
  `);

  const insertItem = db.prepare(`
    INSERT INTO payout_items (id, payout_id, vendor_id, sales_count, gross_amount,
                              commission_rate, commission_amount, net_payout, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'paid')
  `);

  const updateVendorEarnings = db.prepare(`
    UPDATE vendors SET total_earnings = total_earnings + ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  const resetWeeklySales = db.prepare(`
    UPDATE vendors SET weekly_sales_count = 0, updated_at = datetime('now')
    WHERE status = 'active'
  `);

  // Execute all writes in a single transaction for atomicity
  const processTransaction = db.transaction(() => {
    insertPayout.run(
      payoutId, periodStart, periodEnd, totalDisbursement, platformFee,
      vendorPayouts.length, bufferBalance, projectedBuffer,
    );

    for (const { vendor, commission } of vendorPayouts) {
      const itemId = uuidv4();
      insertItem.run(
        itemId, payoutId, vendor.id, vendor.weekly_sales_count,
        commission.grossAmount, commission.commissionRate,
        commission.commissionAmount, commission.netPayout,
      );

      updateVendorEarnings.run(commission.netPayout, vendor.id);

      // Send payout notification email
      sendPayoutSummary(vendor, commission.netPayout, {
        start: periodStart,
        end: periodEnd,
      });
    }

    // Reset all weekly sales counters after processing
    resetWeeklySales.run();
  });

  processTransaction();

  console.log(`\n[Payout] Completed. ${vendorPayouts.length} vendors paid. Total: $${totalDisbursement.toFixed(2)}`);
  console.log(`[Payout] New buffer balance: $${projectedBuffer.toFixed(2)}`);

  return {
    status: 'processed',
    payoutId,
    vendorCount: vendorPayouts.length,
    totalDisbursement,
    bufferBefore: bufferBalance,
    bufferAfter: projectedBuffer,
  };
}

module.exports = {
  calculateCommissionRate,
  calculateCommissions,
  processWeeklyPayouts,
  MINIMUM_BUFFER,
};
