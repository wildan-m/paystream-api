const Database = require('better-sqlite3');
const path = require('path');

const dbPath = process.env.DATABASE_PATH || './paystream.db';
const db = new Database(path.resolve(dbPath));

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/**
 * Initialize all database tables.
 * Called once at startup to ensure the schema exists.
 */
function initializeDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vendors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      stripe_account_id TEXT,
      commission_override REAL,
      weekly_sales_count INTEGER DEFAULT 0,
      total_sales_count INTEGER DEFAULT 0,
      total_earnings REAL DEFAULT 0,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'suspended')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      vendor_id TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_name TEXT,
      amount REAL NOT NULL,
      currency TEXT DEFAULT 'usd',
      stripe_session_id TEXT UNIQUE,
      stripe_payment_intent TEXT,
      license_key TEXT,
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      status TEXT DEFAULT 'completed' CHECK(status IN ('completed', 'refunded', 'disputed')),
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      vendor_id TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      stripe_subscription_id TEXT UNIQUE,
      stripe_customer_id TEXT,
      plan_amount REAL NOT NULL,
      currency TEXT DEFAULT 'usd',
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'past_due', 'canceled', 'unpaid')),
      current_period_start TEXT,
      current_period_end TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS payouts (
      id TEXT PRIMARY KEY,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      total_amount REAL NOT NULL,
      platform_fee REAL NOT NULL,
      vendor_count INTEGER NOT NULL,
      buffer_balance_before REAL,
      buffer_balance_after REAL,
      status TEXT DEFAULT 'processed' CHECK(status IN ('pending', 'processed', 'failed')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payout_items (
      id TEXT PRIMARY KEY,
      payout_id TEXT NOT NULL,
      vendor_id TEXT NOT NULL,
      sales_count INTEGER NOT NULL,
      gross_amount REAL NOT NULL,
      commission_rate REAL NOT NULL,
      commission_amount REAL NOT NULL,
      net_payout REAL NOT NULL,
      status TEXT DEFAULT 'paid' CHECK(status IN ('pending', 'paid', 'failed', 'held')),
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (payout_id) REFERENCES payouts(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS email_log (
      id TEXT PRIMARY KEY,
      recipient TEXT NOT NULL,
      template TEXT NOT NULL,
      subject TEXT NOT NULL,
      payload TEXT,
      status TEXT DEFAULT 'sent' CHECK(status IN ('sent', 'failed', 'queued')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_sales_vendor ON sales(vendor_id);
    CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_vendor ON subscriptions(vendor_id);
    CREATE INDEX IF NOT EXISTS idx_payout_items_payout ON payout_items(payout_id);
    CREATE INDEX IF NOT EXISTS idx_payout_items_vendor ON payout_items(vendor_id);
    CREATE INDEX IF NOT EXISTS idx_email_log_recipient ON email_log(recipient);
  `);
}

module.exports = { db, initializeDatabase };
