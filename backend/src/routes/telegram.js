const express = require('express');
const { requireAuth, requireAdmin } = require('../middleware/authMiddleware');
const db = require('../db');
const { requireUnrestricted } = require('../services/scopeService');
const { logAction } = require('../services/auditService');
const { DEFAULT_IGNORE } = require('../services/serviceFilter');
const { DEFAULT_BAD_ACCOUNTS } = require('../lib/banPolicy');
const { chatRole, canToggle } = require('../lib/botAccess');
const { callTelegram, callWithText } = require('../services/telegram');
const { ensureWebhook } = require('../services/telegramWebhook');

const router = express.Router();
const TOKEN_MASK = '********';

const defaults = {
  bot_token: '', chat_id: '', enabled: false,
  notify_disk: true, notify_cpu: true, notify_errors: true, notify_offline: true,
  offline_minutes: 3, cpu_threshold: 90, memory_threshold: 95, disk_threshold: 90,
  authorized_chats: '', viewer_chats: '', webhook_secret: '',
};

router.get('/config', requireAuth, requireAdmin, requireUnrestricted, async (req, res) => {
  const config = await db.queryOne('SELECT * FROM telegram_config LIMIT 1');
  if (!config) return res.json({ ...defaults, service_ignore: DEFAULT_IGNORE.join('\n') });
  // Never send the real bot token to the browser; expose only whether one is set.
  const safe = {
    ...config,
    bot_token_set: !!config.bot_token,
    bot_token: config.bot_token ? TOKEN_MASK : '',
    // Show the effective list so the user can see and edit the built-in defaults.
    service_ignore: config.service_ignore != null ? config.service_ignore : DEFAULT_IGNORE.join('\n'),
    // Same pattern: show the effective never-legit username list so it's editable.
    autoban_bad_accounts: config.autoban_bad_accounts != null ? config.autoban_bad_accounts : DEFAULT_BAD_ACCOUNTS.join('\n'),
  };
  res.json(safe);
});

router.put('/config', requireAuth, requireAdmin, requireUnrestricted, async (req, res) => {
  const { chat_id, enabled, notify_disk, notify_cpu, notify_errors, notify_offline, offline_minutes, cpu_threshold, memory_threshold, disk_threshold, authorized_chats, viewer_chats, webhook_secret, digest_enabled, digest_hour, flap_threshold, alert_webhook_url, alert_webhook_enabled, notify_bruteforce, bruteforce_threshold, service_ignore, metric_interval } = req.body;
  // A masked token means "unchanged" — treat it as absent so we keep the stored one.
  const bot_token = req.body.bot_token === TOKEN_MASK ? undefined : req.body.bot_token;

  const existing = await db.queryOne('SELECT * FROM telegram_config LIMIT 1');

  if (existing) {
    await db.query(
      `UPDATE telegram_config SET bot_token = $1, chat_id = $2, enabled = $3,
       notify_disk = $4, notify_cpu = $5, notify_errors = $6, notify_offline = $7, offline_minutes = $8,
       cpu_threshold = $9, memory_threshold = $10, disk_threshold = $11,
       authorized_chats = $12, viewer_chats = $13, webhook_secret = $14,
       digest_enabled = $15, digest_hour = $16, flap_threshold = $17,
       alert_webhook_url = $18, alert_webhook_enabled = $19,
       notify_bruteforce = $20, bruteforce_threshold = $21, service_ignore = $22, metric_interval = $23
       WHERE id = $24`,
      [
        bot_token !== undefined ? bot_token : existing.bot_token,
        chat_id !== undefined ? chat_id : existing.chat_id,
        enabled !== undefined ? (enabled ? 1 : 0) : existing.enabled,
        notify_disk !== undefined ? (notify_disk ? 1 : 0) : existing.notify_disk,
        notify_cpu !== undefined ? (notify_cpu ? 1 : 0) : existing.notify_cpu,
        notify_errors !== undefined ? (notify_errors ? 1 : 0) : existing.notify_errors,
        notify_offline !== undefined ? (notify_offline ? 1 : 0) : existing.notify_offline,
        offline_minutes !== undefined ? parseInt(offline_minutes) || 3 : existing.offline_minutes,
        cpu_threshold !== undefined ? parseInt(cpu_threshold) || 90 : existing.cpu_threshold,
        memory_threshold !== undefined ? parseInt(memory_threshold) || 95 : existing.memory_threshold,
        disk_threshold !== undefined ? parseInt(disk_threshold) || 90 : existing.disk_threshold,
        authorized_chats !== undefined ? authorized_chats : existing.authorized_chats,
        viewer_chats !== undefined ? viewer_chats : existing.viewer_chats,
        // Never blank it: the bot refuses calls without a secret.
        webhook_secret ? webhook_secret : existing.webhook_secret,
        digest_enabled !== undefined ? (digest_enabled ? 1 : 0) : existing.digest_enabled,
        digest_hour !== undefined ? parseInt(digest_hour) : existing.digest_hour,
        flap_threshold !== undefined ? parseInt(flap_threshold) || 6 : existing.flap_threshold,
        alert_webhook_url !== undefined ? alert_webhook_url : existing.alert_webhook_url,
        alert_webhook_enabled !== undefined ? (alert_webhook_enabled ? 1 : 0) : existing.alert_webhook_enabled,
        notify_bruteforce !== undefined ? (notify_bruteforce ? 1 : 0) : existing.notify_bruteforce,
        bruteforce_threshold !== undefined ? parseInt(bruteforce_threshold) || 10 : existing.bruteforce_threshold,
        service_ignore !== undefined ? service_ignore : existing.service_ignore,
        metric_interval !== undefined ? (Math.min(1439, Math.max(1, parseInt(metric_interval) || 1))) : existing.metric_interval,
        existing.id
      ]
    );
  } else {
    await db.query(
      `INSERT INTO telegram_config (bot_token, chat_id, enabled, notify_disk, notify_cpu, notify_errors, notify_offline, offline_minutes, cpu_threshold, memory_threshold, disk_threshold, authorized_chats, viewer_chats, webhook_secret, digest_enabled, digest_hour, flap_threshold, alert_webhook_url, alert_webhook_enabled, notify_bruteforce, bruteforce_threshold, service_ignore, metric_interval)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
      [bot_token || '', chat_id || '', enabled ? 1 : 0, notify_disk ? 1 : 0, notify_cpu ? 1 : 0, notify_errors ? 1 : 0, notify_offline ? 1 : 0, parseInt(offline_minutes) || 3, parseInt(cpu_threshold) || 90, parseInt(memory_threshold) || 95, parseInt(disk_threshold) || 90, authorized_chats || '', viewer_chats || '', webhook_secret || '', digest_enabled ? 1 : 0, digest_hour !== undefined ? parseInt(digest_hour) : 9, parseInt(flap_threshold) || 6, alert_webhook_url || '', alert_webhook_enabled ? 1 : 0, notify_bruteforce ? 1 : 0, parseInt(bruteforce_threshold) || 10, service_ignore !== undefined ? service_ignore : null, metric_interval !== undefined ? (Math.min(1439, Math.max(1, parseInt(metric_interval) || 1))) : 1]
    );
  }

  // Auto-ban settings — separate targeted update (keeps the positional list above intact).
  // Ransomware canary + alert switches (separate from the positional list above).
  for (const k of ['ransomware_canary', 'notify_ransomware']) {
    if (req.body[k] !== undefined) {
      const cur = await db.queryOne('SELECT id FROM telegram_config LIMIT 1');
      if (cur) await db.query(`UPDATE telegram_config SET ${k} = $1 WHERE id = $2`, [req.body[k] ? 1 : 0, cur.id]);
    }
  }
  if (req.body.shadow_min_drop !== undefined) {
    const cur = await db.queryOne('SELECT id FROM telegram_config LIMIT 1');
    if (cur) await db.query('UPDATE telegram_config SET shadow_min_drop = $1 WHERE id = $2', [Math.max(1, parseInt(req.body.shadow_min_drop) || 3), cur.id]);
  }

  // Agent auto-update switch (separate from the positional list above).
  if (req.body.agent_auto_update !== undefined) {
    const cur0 = await db.queryOne('SELECT id FROM telegram_config LIMIT 1');
    if (cur0) await db.query('UPDATE telegram_config SET agent_auto_update = $1 WHERE id = $2', [req.body.agent_auto_update ? 1 : 0, cur0.id]);
  }

  const ab = req.body;
  if (['autoban_enabled', 'autoban_threshold', 'autoban_minutes', 'autoban_allowlist', 'autoban_min_accounts', 'autoban_window_minutes', 'autoban_bad_accounts', 'autoban_protected_accounts'].some(k => ab[k] !== undefined)) {
    const cur = await db.queryOne('SELECT * FROM telegram_config LIMIT 1');
    if (cur) {
      await db.query(
        `UPDATE telegram_config SET autoban_enabled=$1, autoban_threshold=$2, autoban_minutes=$3, autoban_allowlist=$4, autoban_min_accounts=$5, autoban_window_minutes=$6, autoban_bad_accounts=$8, autoban_protected_accounts=$9 WHERE id=$7`,
        [
          ab.autoban_enabled !== undefined ? (ab.autoban_enabled ? 1 : 0) : cur.autoban_enabled,
          ab.autoban_threshold !== undefined ? Math.max(5, parseInt(ab.autoban_threshold) || 30) : cur.autoban_threshold,
          ab.autoban_minutes !== undefined ? Math.max(0, parseInt(ab.autoban_minutes) || 0) : cur.autoban_minutes,
          ab.autoban_allowlist !== undefined ? String(ab.autoban_allowlist).slice(0, 4000) : cur.autoban_allowlist,
          ab.autoban_min_accounts !== undefined ? Math.max(1, parseInt(ab.autoban_min_accounts) || 3) : cur.autoban_min_accounts,
          ab.autoban_window_minutes !== undefined ? Math.min(1440, Math.max(1, parseInt(ab.autoban_window_minutes) || 60)) : cur.autoban_window_minutes,
          cur.id,
          ab.autoban_bad_accounts !== undefined ? String(ab.autoban_bad_accounts).slice(0, 4000) : cur.autoban_bad_accounts,
          ab.autoban_protected_accounts !== undefined ? String(ab.autoban_protected_accounts).slice(0, 4000) : cur.autoban_protected_accounts,
        ]
      );
    }
  }

  res.json({ success: true });

  // A new token or secret has to be registered with Telegram as well, otherwise
  // the two sides disagree and the bot stops answering.
  if ((bot_token && bot_token.includes(':')) || (webhook_secret && webhook_secret !== existing?.webhook_secret)) {
    await ensureWebhook();
    const cfg = await db.queryOne('SELECT bot_token FROM telegram_config LIMIT 1');
    const commands = [
      { command: 'list', description: 'Show all server actions' },
      { command: 'hide', description: 'Hide file on server' },
      { command: 'show', description: 'Restore file on server' },
      { command: 'help', description: 'Bot commands help' },
    ];
    callTelegram(cfg.bot_token, 'setMyCommands', { commands }).catch(() => {});
  }
});

router.post('/test', requireAuth, requireAdmin, async (req, res) => {
  const { sendTelegramMessage } = require('../services/telegram');
  try {
    await sendTelegramMessage('Test message from WinServ Monitoring', { noRetry: true });
    res.json({ success: true, message: 'Test message sent' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/webhook', async (req, res) => {
  try {
    const config = await db.queryOne('SELECT * FROM telegram_config WHERE enabled = 1 LIMIT 1');
    if (!config) return res.sendStatus(200);

    // Fail closed: ensureWebhook() stores a secret as soon as Telegram takes it.
    if (!config.webhook_secret || req.headers['x-telegram-bot-api-secret-token'] !== config.webhook_secret) {
      return res.sendStatus(403);
    }

    const callback = req.body?.callback_query;
    if (callback) {
      const chatId = String(callback.message?.chat?.id);
      const data = callback.data;
      if (!chatId || !data) return res.sendStatus(200);
      const m = /^(toggle|dohide|doshow)_(\d+)$/.exec(data);
      if (!m) {
        await answerCallback(config, callback.id, '');
        return res.sendStatus(200);
      }
      const a = await db.queryOne('SELECT sa.*, s.hostname FROM server_actions sa JOIN servers s ON s.id = sa.server_id WHERE sa.id = $1', [parseInt(m[2])]);
      if (!a || !canToggle(config, chatId, a)) {
        await answerCallback(config, callback.id, 'Not allowed.');
        return res.sendStatus(200);
      }
      const newState = m[1] === 'toggle' ? (a.enabled ? 0 : 1) : m[1] === 'dohide' ? 1 : 0;
      await db.query('UPDATE server_actions SET enabled = $1, applied = 0 WHERE id = $2', [newState, a.id]);
      logAction({ action_id: a.id, server_id: a.server_id, hostname: a.hostname, label: a.label, new_state: newState ? 'HIDDEN' : 'VISIBLE', source: 'telegram', actor: chatId });
      await answerCallback(config, callback.id, newState ? 'Hiding...' : 'Showing...');
      await sendBotReply(config, chatId, `<b>${a.hostname}</b>: ${a.label || a.file_path} → ${newState ? 'HIDING' : 'SHOWING'} (agent applies within 1 min)`);
      return res.sendStatus(200);
    }

    const msg = req.body?.message || req.body?.callback_query?.message;
    if (!msg) return res.sendStatus(200);
    const text = (msg.text || '').trim();
    const chatId = String(msg.chat?.id);
    if (!chatId || !text) return res.sendStatus(200);

    const role = chatRole(config, chatId);
    if (!role) return res.sendStatus(200);
    const isAdmin = role === 'admin';

    const parts = text.split(/\s+/);
    let cmd = parts[0].toLowerCase();
    if (cmd.includes('@')) cmd = cmd.split('@')[0];

    if (cmd === '/start' || cmd === '/help') {
      const allActions = await db.queryAll('SELECT sa.*, s.hostname FROM server_actions sa JOIN servers s ON s.id = sa.server_id ORDER BY s.hostname');
      const actions = allActions.filter(x => canToggle(config, chatId, x));

      const keyboard = { inline_keyboard: [] };
      for (const a of actions) {
        const label = `${a.hostname}: ${a.label || a.file_path}`;
        keyboard.inline_keyboard.push([{ text: `${a.enabled ? '✅' : '❌'} ${label}`, callback_data: `toggle_${a.id}` }]);
      }
      if (keyboard.inline_keyboard.length === 0) {
        keyboard.inline_keyboard.push([{ text: 'No actions available', callback_data: 'noop' }]);
      }

      await sendBotReplyRaw(config, chatId,
        (isAdmin ? '<b>WinServ Bot (Admin)</b>\n' : '<b>WinServ Bot</b>\n') +
        'Tap to toggle hide/show:\n' +
        '/help — text commands',
        keyboard
      );
      return res.sendStatus(200);
    }

    if (cmd === '/list') {
      if (!isAdmin) {
        await sendBotReply(config, chatId, '/list requires admin access.');
        return res.sendStatus(200);
      }
      const actions = await db.queryAll(
        'SELECT sa.*, s.hostname FROM server_actions sa JOIN servers s ON s.id = sa.server_id ORDER BY s.hostname'
      );
      const lines = actions.map(a => `${a.hostname}: ${a.label || a.file_path} [${a.enabled ? 'HIDDEN' : 'VISIBLE'}]`);
      await sendBotReply(config, chatId, '<b>Actions:</b>\n' + (lines.length ? lines.join('\n') : 'No actions configured'));
      return res.sendStatus(200);
    }

    if (cmd === '/hide' || cmd === '/show') {
      const allActions = await db.queryAll('SELECT sa.*, s.hostname FROM server_actions sa JOIN servers s ON s.id = sa.server_id');
      const myActions = allActions.filter(x => canToggle(config, chatId, x));
      if (myActions.length === 0) {
        await sendBotReply(config, chatId, 'No actions available or access denied.');
        return res.sendStatus(200);
      }
      const search = parts.slice(1).join(' ').toLowerCase();
      if (!search) {
        const keyboard = { inline_keyboard: [] };
        for (const a of myActions) {
          const label = `${a.hostname}: ${a.label || a.file_path}`;
          const cbData = `${cmd === '/hide' ? 'dohide' : 'doshow'}_${a.id}`;
          keyboard.inline_keyboard.push([{ text: label, callback_data: cbData }]);
        }
        keyboard.inline_keyboard.push([{ text: '« Cancel', callback_data: 'noop' }]);
        await sendBotReplyRaw(config, chatId, 'Choose server to ' + (cmd === '/hide' ? 'hide:' : 'show:'), keyboard);
        return res.sendStatus(200);
      }
      // Search only among the actions this chat may use, not all of them.
      const actions = myActions.filter(x =>
        String(x.hostname || '').toLowerCase().includes(search) || String(x.label || '').toLowerCase().includes(search));
      if (actions.length === 0) {
        await sendBotReply(config, chatId, 'No actions found for: ' + search);
        return res.sendStatus(200);
      }
      const newState = cmd === '/hide' ? 1 : 0;
      for (const a of actions) {
        await db.query('UPDATE server_actions SET enabled = $1, applied = 0 WHERE id = $2', [newState, a.id]);
        logAction({ action_id: a.id, server_id: a.server_id, hostname: a.hostname, label: a.label, new_state: newState ? 'HIDDEN' : 'VISIBLE', source: 'telegram', actor: chatId });
      }
      const status = newState ? 'HIDDEN' : 'VISIBLE';
      let reply = '';
      for (const a of actions) {
        reply += `<b>${a.hostname}</b>: ${a.label || a.file_path} → ${status}\n`;
      }
      reply += 'Agent will apply within 1 minute.';
      await sendBotReply(config, chatId, reply);
      return res.sendStatus(200);
    }

    await sendBotReply(config, chatId, 'Unknown command. /help for list.');
    res.sendStatus(200);
  } catch (err) {
    console.error('[Webhook]', err.message);
    res.sendStatus(200);
  }
});

async function sendBotReply(config, chatId, text) {
  return sendBotReplyRaw(config, chatId, text, null);
}

async function sendBotReplyRaw(config, chatId, text, extra) {
  try {
    await callWithText(config.bot_token, 'sendMessage', { chat_id: chatId, ...(extra ? { reply_markup: extra } : {}) }, text);
  } catch (err) { console.error('[Bot] reply failed:', err.message); }
}

async function answerCallback(config, callbackId, text) {
  try {
    await callTelegram(config.bot_token, 'answerCallbackQuery', { callback_query_id: callbackId, text, show_alert: false });
  } catch (err) { console.error('[Bot] callback answer failed:', err.message); }
}

module.exports = router;
