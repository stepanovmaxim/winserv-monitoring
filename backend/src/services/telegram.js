const db = require('../db');
const nodeFetch = require('node-fetch');
const { toTelegramHtml, toPlain } = require('../lib/tgText');
const { retryDelay } = require('../lib/tgRetry');

const RATE_MS = 2500;
const TIMEOUT_MS = 15000;
const MAX_QUEUE = 500;
const LATE_MS = 2 * 60 * 1000;

const queue = [];
let busy = false;
let timer = null;

// node-fetch puts the full URL, bot token included, into its error messages.
const redact = (s) => String(s || '').replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot***');

// One Bot API call. Rejects with err.code / err.retryAfter when Telegram refused.
async function callTelegram(token, method, body) {
  let data;
  try {
    const response = await nodeFetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeout: TIMEOUT_MS,
    });
    data = await response.json();
  } catch (err) {
    throw new Error(redact(err.message));
  }
  if (data.ok) return data;
  const err = new Error(data.description || 'Telegram API error');
  err.code = data.error_code;
  err.retryAfter = data.parameters?.retry_after;
  throw err;
}

// Send HTML, falling back to plain text if Telegram cannot parse it: an ugly
// alert is better than a lost one.
async function callWithText(token, method, body, text) {
  try {
    return await callTelegram(token, method, { ...body, text: toTelegramHtml(text), parse_mode: 'HTML' });
  } catch (err) {
    if (!/can't parse entities/i.test(err.message)) throw err;
    return callTelegram(token, method, { ...body, text: toPlain(text) });
  }
}

async function deliver(item) {
  const config = await db.queryOne('SELECT * FROM telegram_config WHERE enabled = 1 LIMIT 1');
  if (!config || !config.bot_token || !config.chat_id) {
    const err = new Error('Telegram not configured');
    err.permanent = true;
    throw err;
  }
  if (item.editId) {
    try {
      return await callWithText(config.bot_token, 'editMessageText', { chat_id: config.chat_id, message_id: item.editId }, item.text);
    } catch (err) {
      if (/message is not modified/i.test(err.message)) return { ok: true };
      throw err;
    }
  }
  // A message that waited out an outage says when it really happened.
  const late = Date.now() - item.at > LATE_MS
    ? `\n⏱ delayed, from ${new Date(item.at).toISOString().slice(11, 16)} UTC` : '';
  return callWithText(config.bot_token, 'sendMessage', { chat_id: config.chat_id }, item.text + late);
}

function schedule(ms) {
  if (timer || busy) return;
  timer = setTimeout(() => { timer = null; processQueue(); }, ms);
}

async function processQueue() {
  if (busy || queue.length === 0) return;
  busy = true;
  const item = queue.shift();
  let delay = RATE_MS;
  try {
    const data = await deliver(item);
    console.log(item.editId ? '[Telegram] Message updated' : '[Telegram] Message sent');
    item.resolve(data);
  } catch (err) {
    item.attempts++;
    const wait = item.noRetry ? null : retryDelay(err, { attempts: item.attempts, ageMs: Date.now() - item.at });
    if (wait === null) {
      console.error('[Telegram] Send failed:', err.message);
      item.reject(err);
    } else {
      console.warn(`[Telegram] Send failed (${err.message}), retry ${item.attempts} in ${Math.round(wait / 1000)}s`);
      queue.unshift(item); // keep the order: everything behind it would fail the same way
      delay = wait;
    }
  } finally {
    busy = false;
    if (queue.length) schedule(delay);
  }
}

function enqueue(item) {
  // Only the newest text of a message matters, so edits do not pile up.
  const same = item.editId && queue.find(q => q.editId === item.editId);
  if (same) { same.text = item.text; return Promise.resolve({ ok: true }); }
  return new Promise((resolve, reject) => {
    if (queue.length >= MAX_QUEUE) queue.shift().reject(new Error('Telegram queue overflow'));
    queue.push({ attempts: 0, at: Date.now(), ...item, resolve, reject });
    schedule(0);
  });
}

// opts.noRetry: fail on the first error (the Settings "test" button).
function sendTelegramMessage(text, opts = {}) {
  return enqueue({ text, noRetry: !!opts.noRetry });
}

// Rewrite a message this bot sent earlier (used to fold repeated alerts into
// one). Goes through the same queue, so it shares the rate limit.
function editTelegramMessage(messageId, text) {
  return enqueue({ text, editId: messageId });
}

module.exports = { sendTelegramMessage, editTelegramMessage, callTelegram, callWithText };
