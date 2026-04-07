const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../db');
const { sendPurchaseConfirmation, sendPaymentFailedNotice } = require('../services/email');

const router = express.Router();

/**
 * Generate a unique license key for digital product access.
 * Format: PS-XXXXXXXX-XXXX (alphanumeric uppercase)
 */
function generateLicenseKey() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let key = 'PS-';
  for (let i = 0; i < 8; i++) key += chars[Math.floor(Math.random() * chars.length)];
  key += '-';
  for (let i = 0; i < 4; i++) key += chars[Math.floor(Math.random() * chars.length)];
  return key;
}

/**
 * POST /webhooks/stripe
 *
 * Receives and processes Stripe webhook events. The raw body must be passed
 * for signature verification (handled by Express raw body middleware on this route).
 *
 * Supported events:
 *   - checkout.session.completed: New sale recorded, license generated
 *   - invoice.paid: Subscription payment confirmed
 *   - invoice.payment_failed: Subscription payment failed, customer notified
 *   - customer.subscription.deleted: Subscription canceled
 */
router.post('/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = req.headers['stripe-signature'];

  let event;

  // Verify the webhook signature to ensure the request is from Stripe
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    console.error(`[Webhook] Signature verification failed: ${err.message}`);
    return res.status(400).json({ error: 'Invalid signature' });
  }

  console.log(`[Webhook] Received event: ${event.type} (${event.id})`);

  try {
    switch (event.type) {
      case 'checkout.session.completed':
        handleCheckoutCompleted(event.data.object);
        break;

      case 'invoice.paid':
        handleInvoicePaid(event.data.object);
        break;

      case 'invoice.payment_failed':
        handlePaymentFailed(event.data.object);
        break;

      case 'customer.subscription.deleted':
        handleSubscriptionDeleted(event.data.object);
        break;

      default:
        console.log(`[Webhook] Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (err) {
    console.error(`[Webhook] Error processing ${event.type}:`, err.message);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * Handle a completed checkout session.
 *
 * 1. Extract vendor ID from the session metadata
 * 2. Record the sale with attribution (UTM) data from the client_reference_id or metadata
 * 3. Generate a license key for digital product access
 * 4. Update vendor's sales counters
 * 5. Send purchase confirmation email to the customer
 */
function handleCheckoutCompleted(session) {
  const vendorId = session.metadata?.vendor_id;
  if (!vendorId) {
    console.warn('[Webhook] checkout.session.completed missing vendor_id in metadata');
    return;
  }

  // Verify the vendor exists
  const vendor = db.prepare('SELECT id FROM vendors WHERE id = ?').get(vendorId);
  if (!vendor) {
    console.warn(`[Webhook] Unknown vendor: ${vendorId}`);
    return;
  }

  const saleId = uuidv4();
  const licenseKey = generateLicenseKey();
  const amount = (session.amount_total || 0) / 100; // Convert from cents

  // Extract UTM attribution from metadata
  const utmSource = session.metadata?.utm_source || null;
  const utmMedium = session.metadata?.utm_medium || null;
  const utmCampaign = session.metadata?.utm_campaign || null;

  // Record the sale
  db.prepare(`
    INSERT INTO sales (id, vendor_id, customer_email, customer_name, amount, currency,
                       stripe_session_id, stripe_payment_intent, license_key,
                       utm_source, utm_medium, utm_campaign, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
  `).run(
    saleId, vendorId,
    session.customer_details?.email || session.customer_email || '',
    session.customer_details?.name || '',
    amount,
    session.currency || 'usd',
    session.id,
    session.payment_intent,
    licenseKey,
    utmSource, utmMedium, utmCampaign,
  );

  // Update vendor sales counters
  db.prepare(`
    UPDATE vendors
    SET weekly_sales_count = weekly_sales_count + 1,
        total_sales_count = total_sales_count + 1,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(vendorId);

  console.log(`[Webhook] Sale recorded: $${amount.toFixed(2)} for vendor ${vendorId} (license: ${licenseKey})`);

  // Send confirmation email to the customer
  sendPurchaseConfirmation(
    {
      email: session.customer_details?.email || session.customer_email,
      name: session.customer_details?.name,
    },
    licenseKey,
  );
}

/**
 * Handle a paid invoice (recurring subscription payment).
 * Updates the subscription status to active and records the period.
 */
function handleInvoicePaid(invoice) {
  const subscriptionId = invoice.subscription;
  if (!subscriptionId) return;

  const existing = db.prepare(
    'SELECT id FROM subscriptions WHERE stripe_subscription_id = ?',
  ).get(subscriptionId);

  if (existing) {
    // Update existing subscription record
    db.prepare(`
      UPDATE subscriptions
      SET status = 'active',
          current_period_start = ?,
          current_period_end = ?,
          updated_at = datetime('now')
      WHERE stripe_subscription_id = ?
    `).run(
      new Date((invoice.period_start || 0) * 1000).toISOString(),
      new Date((invoice.period_end || 0) * 1000).toISOString(),
      subscriptionId,
    );

    console.log(`[Webhook] Subscription ${subscriptionId} renewed`);
  } else {
    // First invoice for a new subscription — create the record
    const vendorId = invoice.metadata?.vendor_id;
    if (!vendorId) return;

    const subId = uuidv4();
    db.prepare(`
      INSERT INTO subscriptions (id, vendor_id, customer_email, stripe_subscription_id,
                                  stripe_customer_id, plan_amount, currency, status,
                                  current_period_start, current_period_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      subId, vendorId,
      invoice.customer_email || '',
      subscriptionId,
      invoice.customer || '',
      (invoice.amount_paid || 0) / 100,
      invoice.currency || 'usd',
      new Date((invoice.period_start || 0) * 1000).toISOString(),
      new Date((invoice.period_end || 0) * 1000).toISOString(),
    );

    console.log(`[Webhook] New subscription created: ${subscriptionId}`);
  }
}

/**
 * Handle a failed invoice payment.
 * Marks the subscription as past_due and sends a notification to the customer.
 */
function handlePaymentFailed(invoice) {
  const subscriptionId = invoice.subscription;
  if (!subscriptionId) return;

  // Mark subscription as past due
  db.prepare(`
    UPDATE subscriptions
    SET status = 'past_due', updated_at = datetime('now')
    WHERE stripe_subscription_id = ?
  `).run(subscriptionId);

  console.log(`[Webhook] Subscription ${subscriptionId} payment failed — marked past_due`);

  // Notify the customer
  sendPaymentFailedNotice({
    email: invoice.customer_email,
    name: invoice.customer_name,
  });
}

/**
 * Handle subscription deletion (cancellation from Stripe).
 * Marks the local subscription record as canceled.
 */
function handleSubscriptionDeleted(subscription) {
  db.prepare(`
    UPDATE subscriptions
    SET status = 'canceled', updated_at = datetime('now')
    WHERE stripe_subscription_id = ?
  `).run(subscription.id);

  console.log(`[Webhook] Subscription ${subscription.id} canceled`);
}

module.exports = router;
