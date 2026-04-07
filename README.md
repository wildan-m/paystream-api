# Paystream API

Automated marketplace vendor payout backend. Paystream processes incoming Stripe payments, calculates tiered vendor commissions, and schedules weekly disbursements with configurable buffer thresholds.

Built for creator and vendor marketplaces where the platform collects payments on behalf of sellers, takes a revenue share, and pays vendors on a recurring schedule.

## Features

- **Stripe Webhook Processing** -- Handles checkout completions, subscription renewals, payment failures, and cancellations with full signature verification
- **Tiered Commission Engine** -- Vendor commission rates scale with weekly sales volume (20% to 35%), rewarding top performers automatically
- **Scheduled Payout Runs** -- Weekly cron job calculates commissions, validates buffer balances, and creates atomic payout records
- **Buffer Management** -- Maintains a configurable platform reserve ($5,000 minimum) before disbursing vendor earnings
- **Attribution Tracking** -- Captures UTM parameters (source, medium, campaign) on every sale for conversion analytics
- **License Key Generation** -- Produces unique access tokens on each purchase for digital product fulfillment
- **Transactional Email Hooks** -- Pluggable email service layer for purchase confirmations, payout summaries, and payment failure notices

## Architecture

```
Stripe ──webhook──▶ /webhooks/stripe ──▶ Sales DB
                                            │
                    ┌───────────────────────┘
                    ▼
              Cron (Monday 9AM)
                    │
                    ▼
            Payout Service
            ├── Check buffer balance
            ├── Calculate tiered commissions
            ├── Create payout records (atomic)
            ├── Email vendor summaries
            └── Reset weekly counters
```

### Commission Tiers

| Weekly Sales | Commission Rate |
|-------------|----------------|
| 0-1         | Below threshold |
| 2-5         | 20%            |
| 6-10        | 25%            |
| 11-15       | 30%            |
| 16+         | 35%            |

### Database Schema

SQLite with WAL mode. Tables: `vendors`, `sales`, `subscriptions`, `payouts`, `payout_items`, `email_log`.

## API Reference

### Webhooks

#### `POST /webhooks/stripe`

Receives Stripe webhook events. Requires raw body for signature verification.

**Handled events:**
- `checkout.session.completed` -- Records sale, generates license key, triggers confirmation email
- `invoice.paid` -- Updates subscription status to active
- `invoice.payment_failed` -- Marks subscription as past due, sends reminder email
- `customer.subscription.deleted` -- Marks subscription as canceled

**Headers:**
- `stripe-signature` -- Stripe webhook signature

**Response:** `200 { "received": true }`

---

### Vendors

#### `GET /api/vendors`

List all vendors with sales counts, commission tiers, and total earnings.

**Query Parameters:**
- `status` (optional) -- Filter by `active`, `inactive`, or `suspended`

**Response:**
```json
{
  "vendors": [
    {
      "id": "uuid",
      "name": "Vendor Name",
      "email": "vendor@example.com",
      "status": "active",
      "weekly_sales_count": 8,
      "total_sales_count": 142,
      "total_earnings": 12450.00,
      "commission_tier": "Silver (25%)",
      "current_commission_rate": 0.25
    }
  ],
  "count": 1
}
```

#### `GET /api/vendors/:id`

Vendor detail with recent sales breakdown and attribution data.

**Response:**
```json
{
  "vendor": { "..." },
  "recent_sales": [
    {
      "id": "uuid",
      "customer_email": "buyer@example.com",
      "amount": 49.99,
      "license_key": "PS-A3K8M2NP-X7Y4",
      "utm_source": "twitter",
      "created_at": "2026-04-01T14:30:00.000Z"
    }
  ],
  "sales_by_source": [
    { "source": "twitter", "count": 12, "revenue": 599.88 },
    { "source": "direct", "count": 5, "revenue": 249.95 }
  ]
}
```

#### `GET /api/vendors/:id/payouts`

Payout history for a specific vendor.

**Response:**
```json
{
  "vendor": { "id": "uuid", "name": "Vendor Name", "email": "vendor@example.com" },
  "payouts": [
    {
      "id": "uuid",
      "sales_count": 8,
      "gross_amount": 399.92,
      "commission_rate": 0.25,
      "commission_amount": 99.98,
      "net_payout": 99.98,
      "period_start": "2026-03-25",
      "period_end": "2026-04-01"
    }
  ],
  "total_paid": 1250.00,
  "payout_count": 12
}
```

---

### Payouts

#### `GET /api/payouts`

List all payout runs.

**Response:**
```json
{
  "payouts": [
    {
      "id": "uuid",
      "period_start": "2026-03-25",
      "period_end": "2026-04-01",
      "total_amount": 3200.00,
      "platform_fee": 9600.00,
      "vendor_count": 15,
      "buffer_balance_before": 18500.00,
      "buffer_balance_after": 15300.00,
      "status": "processed"
    }
  ],
  "count": 1,
  "total_disbursed": 3200.00
}
```

#### `GET /api/payouts/:id`

Detailed breakdown of a payout run with per-vendor line items.

**Response:**
```json
{
  "payout": { "..." },
  "items": [
    {
      "vendor_id": "uuid",
      "vendor_name": "Vendor Name",
      "sales_count": 8,
      "gross_amount": 399.92,
      "commission_rate": 0.25,
      "commission_amount": 99.98,
      "net_payout": 99.98,
      "status": "paid"
    }
  ],
  "item_count": 15
}
```

#### `POST /api/payouts/process`

Manually trigger payout calculation (same logic as the weekly cron job).

**Response:**
```json
{
  "status": "processed",
  "payoutId": "uuid",
  "vendorCount": 15,
  "totalDisbursement": 3200.00,
  "bufferBefore": 18500.00,
  "bufferAfter": 15300.00
}
```

---

### Dashboard

#### `GET /api/dashboard/stats`

Platform-wide metrics.

**Response:**
```json
{
  "sales": {
    "total_count": 1420,
    "total_revenue": 71000.00
  },
  "subscriptions": {
    "active_count": 230,
    "monthly_recurring_revenue": 6900.00
  },
  "payouts": {
    "pending_amount": 1450.00,
    "last_30_days_count": 4,
    "last_30_days_total": 12800.00
  },
  "platform": {
    "buffer_balance": 22500.00,
    "active_vendors": 45
  }
}
```

#### `GET /api/dashboard/sales`

Sales with attribution data. Supports filtering and pagination.

**Query Parameters:**
- `vendor_id` -- Filter by vendor
- `from` -- Start date (YYYY-MM-DD)
- `to` -- End date (YYYY-MM-DD)
- `source` -- Filter by UTM source
- `limit` -- Results per page (default 50, max 200)
- `offset` -- Pagination offset

**Response:**
```json
{
  "sales": [ "..." ],
  "pagination": {
    "total": 1420,
    "limit": 50,
    "offset": 0,
    "has_more": true
  },
  "attribution": [
    { "source": "twitter", "count": 340, "revenue": 17000.00 },
    { "source": "direct", "count": 280, "revenue": 14000.00 }
  ]
}
```

---

### Health

#### `GET /health`

**Response:** `200 { "status": "ok", "timestamp": "..." }`

## Setup

1. Clone the repository:
   ```bash
   git clone https://github.com/wildan-m/paystream-api.git
   cd paystream-api
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Configure environment variables:
   ```bash
   cp .env.example .env
   # Edit .env with your Stripe credentials
   ```

4. Start the server:
   ```bash
   npm start
   ```

5. Set up the Stripe webhook endpoint in the Stripe Dashboard pointing to `/webhooks/stripe`.

## Tech Stack

- **Runtime:** Node.js
- **Framework:** Express
- **Database:** SQLite (better-sqlite3) with WAL mode
- **Payments:** Stripe Webhooks
- **Scheduling:** node-cron
- **Security:** Helmet, CORS, Stripe signature verification

## License

MIT
