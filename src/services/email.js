const { v4: uuidv4 } = require('uuid');
const { db } = require('../db');

/**
 * Log an email to the database and console.
 * In production, this would integrate with SendGrid, SES, or Postmark.
 */
function logEmail(recipient, template, subject, payload) {
  const id = uuidv4();

  db.prepare(`
    INSERT INTO email_log (id, recipient, template, subject, payload, status)
    VALUES (?, ?, ?, ?, ?, 'sent')
  `).run(id, recipient, template, subject, JSON.stringify(payload));

  console.log(`[Email] To: ${recipient} | Template: ${template} | Subject: ${subject}`);

  return id;
}

/**
 * Send purchase confirmation with license key to the customer.
 * Triggered after a successful checkout.session.completed webhook.
 */
function sendPurchaseConfirmation(customer, licenseKey) {
  const subject = 'Your purchase is confirmed';
  const payload = {
    customerName: customer.name || customer.email,
    customerEmail: customer.email,
    licenseKey,
    purchaseDate: new Date().toISOString(),
  };

  console.log('─'.repeat(60));
  console.log('[Email] PURCHASE CONFIRMATION');
  console.log(`  To:          ${customer.email}`);
  console.log(`  Name:        ${customer.name || 'N/A'}`);
  console.log(`  License Key: ${licenseKey}`);
  console.log(`  Date:        ${payload.purchaseDate}`);
  console.log('─'.repeat(60));

  return logEmail(customer.email, 'purchase_confirmation', subject, payload);
}

/**
 * Send payout summary to a vendor after weekly disbursement.
 * Includes the payout amount, period covered, and sales breakdown.
 */
function sendPayoutSummary(vendor, amount, period) {
  const subject = `Payout processed: $${amount.toFixed(2)}`;
  const payload = {
    vendorName: vendor.name,
    vendorEmail: vendor.email,
    amount,
    periodStart: period.start,
    periodEnd: period.end,
  };

  console.log('─'.repeat(60));
  console.log('[Email] PAYOUT SUMMARY');
  console.log(`  To:     ${vendor.email}`);
  console.log(`  Vendor: ${vendor.name}`);
  console.log(`  Amount: $${amount.toFixed(2)}`);
  console.log(`  Period: ${period.start} to ${period.end}`);
  console.log('─'.repeat(60));

  return logEmail(vendor.email, 'payout_summary', subject, payload);
}

/**
 * Notify a customer that their subscription payment failed.
 * Triggered by the invoice.payment_failed webhook event.
 */
function sendPaymentFailedNotice(customer) {
  const subject = 'Action required: payment failed';
  const payload = {
    customerEmail: customer.email,
    customerName: customer.name || customer.email,
    failedAt: new Date().toISOString(),
  };

  console.log('─'.repeat(60));
  console.log('[Email] PAYMENT FAILED NOTICE');
  console.log(`  To:   ${customer.email}`);
  console.log(`  Name: ${customer.name || 'N/A'}`);
  console.log(`  Date: ${payload.failedAt}`);
  console.log('─'.repeat(60));

  return logEmail(customer.email, 'payment_failed', subject, payload);
}

module.exports = {
  sendPurchaseConfirmation,
  sendPayoutSummary,
  sendPaymentFailedNotice,
};
