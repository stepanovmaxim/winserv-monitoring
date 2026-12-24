require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
require('./lib/asyncRoutes'); // before any router is created
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { passport } = require('./auth');
const { initSchema } = require('./schema');
const db = require('./db');

const authRoutes = require('./routes/auth');
const serverRoutes = require('./routes/servers');
const groupRoutes = require('./routes/groups');
const metricsRoutes = require('./routes/metrics');
const eventsRoutes = require('./routes/events');
const telegramRoutes = require('./routes/telegram');
const agentRoutes = require('./routes/agent');
const deployRoutes = require('./routes/deploy');
const actionRoutes = require('./routes/actions');
const customerRoutes = require('./routes/customers');
const maintenanceRoutes = require('./routes/maintenance');
const commandRoutes = require('./routes/commands');
const reportRoutes = require('./routes/reports');
const securityRoutes = require('./routes/security');
const healthReportRoutes = require('./routes/health');
const checkRoutes = require('./routes/checks');
const alertRoutes = require('./routes/alerts');
const publicRoutes = require('./routes/public');
const inventoryRoutes = require('./routes/inventory');
const processRoutes = require('./routes/processes');
const eventTriggerRoutes = require('./routes/eventTriggers');
const streamRoutes = require('./routes/stream');
const workstationRoutes = require('./routes/workstations');
const updateRoutes = require('./routes/updates');
const { runUpdateJobs } = require('./services/updateService');
const { checkOfflineServers, checkSilentCollectors, loadAlertState } = require('./services/alertService');
const { purgeOldData } = require('./services/retentionService');
const { rollupMetrics } = require('./services/rollupService');
const { runForecasts } = require('./services/diskForecastService');
const { heartbeat } = require('./services/sseService');
const { maybeSendDigest } = require('./services/digestService');
const { runScheduledActions } = require('./services/scheduleService');
const { ensureWebhook } = require('./services/telegramWebhook');
const { runDueChecks } = require('./services/checkService');
const { expireBans, runAutoban } = require('./services/banService');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'Stepanov.maxim@gmail.com';

// A dropped/aborted client connection is normal here (remote agents over a
// tunnel), not a server fault. Recognise those so we never treat them as fatal.
function isClientDisconnect(err) {
  if (!err) return false;
  return err.type === 'request.aborted'
    || err.code === 'ECONNRESET'
    || err.code === 'ECONNABORTED'
    || err.message === 'request aborted';
}

async function start() {
  await initSchema();
  await loadAlertState();

  const adminExists = await db.queryOne('SELECT id FROM users WHERE email = $1', [ADMIN_EMAIL]);
  if (!adminExists) {
    await db.query(
      "INSERT INTO users (google_id, email, name, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT DO NOTHING",
      ['admin-pre-seed', ADMIN_EMAIL, 'Maxim Stepanov']
    );
  }

  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true,
  }));
  app.use(express.json({ limit: '5mb' }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: { error: 'Too many attempts' } });
  app.use('/api/auth', authLimiter);

  // Public status page: unauthenticated, so rate-limit per IP against scraping.
  const publicLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: { error: 'Too many requests' } });
  app.use('/api/public', publicLimiter, publicRoutes);

  // Agent ingest endpoints. Agents reach these through the Cloudflare tunnel, so
  // req.ip is the tunnel address (identical for every agent) — keying on it would
  // throttle the whole fleet together. Key on the agent TOKEN instead (fall back
  // to IP for token-less onboarding). One shared instance caps each agent's TOTAL
  // ingest rate across all six endpoints: generous vs a legit agent (~6 req/run),
  // tight vs a flood from a stolen token or a buggy loop.
  const ingestLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: false,
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => (req.body && req.body.token) ? 'tok:' + req.body.token : 'ip:' + (req.ip || 'x'),
    message: { error: 'ingest rate limit exceeded' },
  });

  app.use(passport.initialize());

  app.use('/api/auth', authRoutes);
  app.use('/api/servers', serverRoutes);
  app.use('/api/groups', groupRoutes);
  app.use('/api/metrics', ingestLimiter, metricsRoutes);
  app.use('/api/events', ingestLimiter, eventsRoutes);
  app.use('/api/telegram', telegramRoutes);
  app.use('/api/agent', agentRoutes);
  app.use('/api/deploy', deployRoutes);
  app.use('/api/actions', actionRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/maintenance', maintenanceRoutes);
  app.use('/api/commands', commandRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/security', ingestLimiter, securityRoutes);
  app.use('/api/health-report', ingestLimiter, healthReportRoutes);
  app.use('/api/inventory-report', ingestLimiter, inventoryRoutes);
  app.use('/api/process-report', ingestLimiter, processRoutes);
  app.use('/api/workstations', workstationRoutes);
  app.use('/api/updates', ingestLimiter, updateRoutes);
  app.use('/api/event-triggers', eventTriggerRoutes);
  app.use('/api/checks', checkRoutes);
  app.use('/api/alerts', alertRoutes);
  app.use('/api/stream', streamRoutes);

  app.get('/api/health', async (req, res) => {
    try {
      await db.query('SELECT 1', [], 0);
      res.json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
    } catch {
      // Not 200: the watchdog looks only at the status code.
      res.status(503).json({ status: 'error', db: 'disconnected', timestamp: new Date().toISOString() });
    }
  });

  // An unknown API path used to get no answer at all and hang the client.
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // Error handler. Agents on flaky links (Cloudflare Tunnel) frequently abort
  // mid-request; body-parser turns that into a BadRequestError. Swallow client
  // disconnects quietly, respond 500 for everything else — never crash.
  app.use((err, req, res, next) => {
    if (isClientDisconnect(err)) return;
    console.error('Route error:', err.message);
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: 'Internal server error' });
  });

  // Behind the tunnel and nginx only localhost needs the port; set BIND_HOST=127.0.0.1
  // there so the API is not also reachable in plain HTTP on the public address.
  app.listen(PORT, process.env.BIND_HOST || '0.0.0.0', () => {
    console.log(`WinServ Monitoring API running on port ${PORT}`);
  });

  ensureWebhook();

  setInterval(checkOfflineServers, 30000);
  setInterval(checkSilentCollectors, 30 * 60 * 1000);

  // Prune old metrics/events shortly after boot, then once a day.
  setTimeout(purgeOldData, 60000);
  setInterval(purgeOldData, 24 * 60 * 60 * 1000);

  // Roll minute metrics into hourly buckets shortly after boot, then hourly.
  setTimeout(rollupMetrics, 90000);
  setInterval(rollupMetrics, 60 * 60 * 1000);

  // Disk fill forecast: refit every volume hourly from the metrics history and
  // alert when one is on course to fill within two weeks.
  setTimeout(runForecasts, 150000);
  setInterval(runForecasts, 60 * 60 * 1000);

  // Keep SSE connections alive through nginx/Cloudflare idle timeouts.
  setInterval(heartbeat, 25000);

  // Daily digest: check twice an hour; an atomic claim guards against double-send.
  setInterval(maybeSendDigest, 30 * 60 * 1000);

  // Scheduled hide/show — every 30s so each target minute is hit at least once.
  setInterval(runScheduledActions, 30 * 1000);

  // Agentless external checks (ping/tcp/http/tls) — tick every 15s; each check
  // respects its own interval.
  setInterval(runDueChecks, 15 * 1000);

  // Lift expired IP bans (queue unblock_ip when a ban's TTL passes).
  setInterval(expireBans, 60 * 1000);
  // Start scheduled Windows update installs, give up on stale ones.
  setInterval(runUpdateJobs, 30 * 1000);

  // Fleet-wide auto-ban sweep: catches sprays spread thin across many servers,
  // which per-server counting never sees.
  setInterval(runAutoban, 60 * 1000);
}

// Last-resort guards. Only benign client disconnects are swallowed; any other
// uncaught error still exits so PM2 restarts on a genuinely broken state.
process.on('uncaughtException', (err) => {
  if (isClientDisconnect(err)) {
    console.warn('Ignored client disconnect:', err.message);
    return;
  }
  console.error('Uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
