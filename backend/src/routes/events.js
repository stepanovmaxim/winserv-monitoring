const express = require('express');
const { normalizeHostname } = require('../lib/hostname');
const db = require('../db');
const { randomUUID } = require('crypto');
const { requireAuth, requireApproved } = require('../middleware/authMiddleware');
const { requireServerAccess } = require('../services/scopeService');
const { assignCustomerByDomain } = require('../services/tenantService');
const { sendTelegramMessage } = require('../services/telegram');
const { sendWebhookAlert } = require('../services/webhookService');
const { isMuted } = require('../services/maintenanceService');
const { logAlert } = require('../services/alertLog');
const { toUtc } = require('../lib/eventTime');

const REGISTRATION_KEY = process.env.REGISTRATION_KEY || 'winserv-reg-key-change-me';
const router = express.Router();

// Dedupe event-trigger alerts: fire at most once per (server, event_id) / hour.
const triggerAlerted = new Map();

// Fire an alert for any newly-stored events matching an enabled Event ID trigger.
async function checkEventTriggers(serverId, newEvents) {
  if (!newEvents.length) return;
  const triggers = await db.queryAll('SELECT * FROM event_triggers WHERE enabled = 1');
  if (!triggers.length) return;
  const cfg = await db.queryOne('SELECT id FROM telegram_config WHERE enabled = 1 LIMIT 1');
  if (!cfg) return;
  const server = await db.queryOne('SELECT id, hostname, group_id, customer_id FROM servers WHERE id = $1', [serverId]);
  if (!server || await isMuted(server)) return;

  for (const ev of newEvents) {
    // Defender installs a throwaway MpKsl… driver with every signature update,
    // which looks exactly like "new service installed" several times a day.
    if (ev.event_id === 7045 && /\bMpKsl/i.test(ev.message || '')) continue;
    const t = triggers.find(tr => tr.event_id === (ev.event_id || 0) &&
      (!tr.source_match || String(ev.source || '').toLowerCase().includes(tr.source_match.toLowerCase())));
    if (!t) continue;
    const key = serverId + ':' + t.event_id;
    if (Date.now() - (triggerAlerted.get(key) || 0) < 60 * 60 * 1000) continue;
    triggerAlerted.set(key, Date.now());
    const short = String(ev.message || '').replace(/\s+/g, ' ').slice(0, 200);
    const msg = `<b>Event ${t.event_id}</b> on ${server.hostname}${t.label ? ' — ' + t.label : ''}${short ? ': ' + short : ''}`;
    sendTelegramMessage(msg).catch(() => {});
    sendWebhookAlert(msg);
    logAlert({ severity: t.severity, kind: 'event', message: msg, server_id: server.id, customer_id: server.customer_id });
  }
}

router.post('/', async (req, res) => {
  const { token, registration_key, hostname: rawHostname } = req.body;
  const hostname = normalizeHostname(rawHostname);
  let { events } = req.body;
  const h = hostname || req.body.host || '';

  if (typeof events === 'string') {
    try { events = JSON.parse(events); } catch { events = []; }
  }
  if (!Array.isArray(events)) {
    events = [];
  }
  // Cap the batch so a malformed/hostile agent can't push an unbounded payload.
  if (events.length > 500) events = events.slice(0, 500);

  if (events.length === 0) {
    return res.json({ success: true, count: 0 });
  }

  let serverId = null;

  if (token) {
    const agentRecord = await db.queryOne('SELECT * FROM agent_tokens WHERE token = $1', [token]);
    if (agentRecord) serverId = agentRecord.server_id;
  }

  if (!serverId && registration_key === REGISTRATION_KEY && h) {
    let server = await db.queryOne('SELECT * FROM servers WHERE LOWER(hostname) = LOWER($1)', [h]);
    if (!server) {
      const result = await db.query(
        'INSERT INTO servers (hostname, status) VALUES ($1, $2) RETURNING id',
        [h, 'online']
      );
      server = { id: result.rows[0].id };
      const newToken = randomUUID();
      await db.query('INSERT INTO agent_tokens (server_id, token) VALUES ($1, $2) ON CONFLICT DO NOTHING', [server.id, newToken]);
    }
    serverId = server.id;
  }

  if (!serverId) {
    return res.status(401).json({ error: 'Valid token or registration_key required' });
  }

  if (h && h.includes('.')) {
    const server = await db.queryOne('SELECT group_id FROM servers WHERE id = $1', [serverId]);
    if (server && !server.group_id) {
      const domain = h.substring(h.indexOf('.') + 1);
      let group = await db.queryOne('SELECT id FROM server_groups WHERE name = $1', [domain]);
      if (!group) {
        const gr = await db.query(
          'INSERT INTO server_groups (name, description) VALUES ($1, $2) RETURNING id',
          [domain, 'Auto-created: servers in ' + domain]
        );
        group = gr.rows[0];
      }
      await db.query('UPDATE servers SET group_id = $1 WHERE id = $2 AND group_id IS NULL', [group.id, serverId]);
    }
    await assignCustomerByDomain(serverId, h);
  }

  const validLevels = ['Critical', 'Error', 'Warning', 'Information'];
  let inserted = 0;
  const newEvents = [];

  for (const ev of events) {
    let lvl = ev.level || 'Error';
    if (!validLevels.includes(lvl)) {
      const lower = lvl.toLowerCase();
      if (lower.includes('crit')) lvl = 'Critical';
      else if (lower.includes('err') || lower.includes('ошиб')) lvl = 'Error';
      else if (lower.includes('warn') || lower.includes('пред')) lvl = 'Warning';
      else lvl = 'Error';
    }
    // Agents resend a 30-min lookback every minute, so the same event arrives
    // ~30 times. Skip an insert if an identical one landed in the last 30 min.
    const r = await db.query(
      `INSERT INTO system_events (server_id, event_source, event_id, level, message, recorded_at)
       SELECT $1, $2, $3, $4, $5, $6
       WHERE NOT EXISTS (
         SELECT 1 FROM system_events
         WHERE server_id = $1 AND event_source = $2 AND event_id = $3 AND message = $5
           AND created_at > NOW() - INTERVAL '30 minutes'
       )`,
      [serverId, ev.source || '', ev.event_id || 0, lvl, ev.message || '', toUtc(ev.recorded_at, req.body.tz_offset)]
    );
    if (r.rowCount > 0) { inserted++; newEvents.push({ source: ev.source || '', event_id: ev.event_id || 0, message: ev.message || '' }); }
  }

  try { await checkEventTriggers(serverId, newEvents); } catch (e) { console.error('[EventTrigger]', e.message); }

  res.json({ success: true, count: inserted });
});

router.get('/:serverId', requireAuth, requireApproved, requireServerAccess(), async (req, res) => {
  const { serverId } = req.params;
  const { level, limit } = req.query;

  let q = 'SELECT * FROM system_events WHERE server_id = $1';
  const params = [serverId];
  let paramIdx = 2;

  if (level) {
    q += ` AND level = $${paramIdx}`;
    params.push(level);
    paramIdx++;
  }

  q += ' ORDER BY created_at DESC';

  if (limit) {
    q += ` LIMIT $${paramIdx}`;
    params.push(parseInt(limit));
  }

  const events = await db.queryAll(q, params);
  res.json(events);
});

module.exports = router;
