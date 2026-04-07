require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const { initializeDatabase } = require('./db');
const { startCronJobs } = require('./cron');

const webhookRoutes = require('./routes/webhooks');
const vendorRoutes = require('./routes/vendors');
const payoutRoutes = require('./routes/payouts');
const dashboardRoutes = require('./routes/dashboard');

const app = express();
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

// Security headers
app.use(helmet());

// CORS for frontend admin dashboard
app.use(cors());

// The webhook route needs the raw body for Stripe signature verification,
// so it handles its own body parsing. All other routes use JSON parsing.
app.use('/webhooks', webhookRoutes);

// JSON body parsing for all non-webhook routes
app.use(express.json());

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms`);
  });
  next();
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.use('/api/vendors', vendorRoutes);
app.use('/api/payouts', payoutRoutes);
app.use('/api/dashboard', dashboardRoutes);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Global error handler
app.use((err, req, res, _next) => {
  console.error('[Error]', err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// Initialize the database schema
initializeDatabase();
console.log('[DB] Database initialized');

// Start the scheduled payout job
startCronJobs();

// Start the HTTP server
app.listen(PORT, () => {
  console.log(`[Server] Paystream API running on port ${PORT}`);
  console.log(`[Server] Environment: ${process.env.NODE_ENV || 'development'}`);
});

module.exports = app;
