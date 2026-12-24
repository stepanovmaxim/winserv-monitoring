'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { toTelegramHtml, stripTags, toPlain } = require('../src/lib/tgText');
const { retryDelay, MAX_AGE_MS } = require('../src/lib/tgRetry');
const { chatRole, canToggle } = require('../src/lib/botAccess');

test('our own markup survives, everything else is escaped', () => {
  assert.equal(toTelegramHtml('<b>Alert</b> on <code>srv</code>'), '<b>Alert</b> on <code>srv</code>');
  assert.equal(toTelegramHtml('account <script>, a & b, x < 5'), 'account &lt;script>, a &amp; b, x &lt; 5');
});

test('text that is already escaped is not escaped twice', () => {
  assert.equal(toTelegramHtml('Usage: &lt;name&gt; &amp; more'), 'Usage: &lt;name&gt; &amp; more');
});

test('an overlong message is cut without leaving a broken tag', () => {
  const out = toTelegramHtml('<b>' + 'x'.repeat(5000) + '</b>');
  assert.ok(out.length <= 4001);
  assert.ok(!out.includes('<b>'));
});

test('the journal keeps text that merely looks like a tag', () => {
  assert.equal(stripTags('<b>Brute-force</b> as <script>'), 'Brute-force as <script>');
  assert.equal(toPlain('<b>a</b> &lt;x&gt; &amp; y'), 'a <x> & y');
  assert.equal(stripTags(null), '');
});

test('network failures and 5xx are retried with a growing delay', () => {
  assert.equal(retryDelay(new Error('EAI_AGAIN'), { attempts: 1, ageMs: 0 }), 5000);
  assert.equal(retryDelay(new Error('EAI_AGAIN'), { attempts: 3, ageMs: 0 }), 60000);
  assert.equal(retryDelay({ code: 502 }, { attempts: 99, ageMs: 0 }), 300000);
});

test('a rate limit waits as long as Telegram asked', () => {
  assert.equal(retryDelay({ code: 429, retryAfter: 30 }, { attempts: 1, ageMs: 0 }), 31000);
});

test('hopeless or very old messages are given up', () => {
  assert.equal(retryDelay({ code: 400 }, { attempts: 1, ageMs: 0 }), null);
  assert.equal(retryDelay({ code: 403 }, { attempts: 1, ageMs: 0 }), null);
  assert.equal(retryDelay({ permanent: true }, { attempts: 1, ageMs: 0 }), null);
  assert.equal(retryDelay(new Error('x'), { attempts: 9, ageMs: MAX_AGE_MS + 1 }), null);
});

const CFG = { authorized_chats: '1, 2', viewer_chats: '3,4' };

test('chat roles', () => {
  assert.equal(chatRole(CFG, 2), 'admin');
  assert.equal(chatRole(CFG, '3'), 'viewer');
  assert.equal(chatRole(CFG, '9'), null);
  assert.equal(chatRole({}, ''), null);
});

test('buttons: admins always, viewers only where listed, strangers never', () => {
  assert.equal(canToggle(CFG, '1', { allowed_chats: '' }), true);
  assert.equal(canToggle(CFG, '3', { allowed_chats: '3' }), true);
  assert.equal(canToggle(CFG, '4', { allowed_chats: '3' }), false);
  assert.equal(canToggle(CFG, '3', { allowed_chats: '' }), false);
  assert.equal(canToggle(CFG, '9', { allowed_chats: '9' }), false);
});
