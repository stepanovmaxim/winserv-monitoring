'use strict';

// Text for Telegram's HTML mode. Alert text carries strings nobody controls -
// event messages, process names, the account name an attacker typed at a logon
// prompt - and one stray "<" or "&" makes Telegram reject the whole message.
// Our own markup is a handful of bare tags, so everything else is escaped in
// one place instead of at every call site. Pure and unit-tested.

const TAG = '(?:b|i|u|s|code|pre)';
const OUR_TAGS = new RegExp(`</?${TAG}>`, 'g');
const STRAY_LT = new RegExp(`<(?!/?${TAG}>)`, 'g');
const STRAY_AMP = /&(?!(?:lt|gt|amp|quot);)/g;
const MAX = 4000; // Telegram refuses more than 4096

function toTelegramHtml(text) {
  let s = String(text ?? '');
  // A cut could land inside a tag, so a long message gives up its formatting.
  if (s.length > MAX) s = stripTags(s).slice(0, MAX) + '…';
  return s.replace(STRAY_AMP, '&amp;').replace(STRAY_LT, '&lt;');
}

// Remove only the markup we add. A blanket <[^>]+> also ate real text: an
// account called "<script>" vanished from the journal.
function stripTags(text) {
  return String(text ?? '').replace(OUR_TAGS, '');
}

// Same message without any formatting, for when Telegram still cannot parse it.
function toPlain(text) {
  return stripTags(text).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').slice(0, MAX);
}

module.exports = { toTelegramHtml, stripTags, toPlain };
