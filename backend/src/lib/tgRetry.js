'use strict';

// What to do after a failed Telegram send. An alert used to be dropped on the
// first DNS hiccup or rate limit. Pure and unit-tested.

const BACKOFF_MS = [5000, 15000, 60000, 120000, 300000];
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

// err.code is the Telegram/HTTP status when Telegram answered, otherwise absent
// (network failure). Returns the delay before the next try, or null to give up.
function retryDelay(err, { attempts, ageMs }) {
  if (!err || err.permanent) return null;
  if (ageMs > MAX_AGE_MS) return null;
  const code = Number(err.code) || 0;
  if (code === 429) return (Number(err.retryAfter) || 5) * 1000 + 1000;
  // Any other 4xx is about the request itself; the same one cannot succeed later.
  if (code >= 400 && code < 500) return null;
  return BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1];
}

module.exports = { retryDelay, MAX_AGE_MS };
