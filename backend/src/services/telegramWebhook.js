const crypto = require('crypto');
const db = require('../db');
const { callTelegram } = require('./telegram');

const RETRY_MS = 5 * 60 * 1000;
let retry = null;

// Point the bot at our webhook with a secret that Telegram repeats in a header
// on every call. The bot's buttons can log users off a server, and without the
// secret anyone who knows the URL could post a made-up button press; the
// webhook route refuses calls while no secret is stored.
//
// The secret is saved only after Telegram has accepted it, so the two sides
// never disagree for longer than one request.
async function ensureWebhook() {
  if (retry) { clearTimeout(retry); retry = null; }
  try {
    const cfg = await db.queryOne('SELECT id, bot_token, webhook_secret FROM telegram_config WHERE enabled = 1 LIMIT 1');
    const publicUrl = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
    if (!cfg || !String(cfg.bot_token || '').includes(':') || !publicUrl.startsWith('https://')) return false;
    const valid = /^[A-Za-z0-9_-]{16,256}$/.test(cfg.webhook_secret || '');
    const secret = valid ? cfg.webhook_secret : crypto.randomBytes(32).toString('hex');
    await callTelegram(cfg.bot_token, 'setWebhook', { url: `${publicUrl}/api/telegram/webhook`, secret_token: secret });
    if (!valid) await db.query('UPDATE telegram_config SET webhook_secret = $1 WHERE id = $2', [secret, cfg.id]);
    console.log('[Webhook] registered with a secret');
    return true;
  } catch (err) {
    console.error('[Webhook] registration failed, will retry:', err.message);
    retry = setTimeout(ensureWebhook, RETRY_MS);
    return false;
  }
}

module.exports = { ensureWebhook };
