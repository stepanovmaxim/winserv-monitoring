'use strict';

// Only failures of the connection or a transient lock are worth repeating. A
// constraint or data error fails the same way every time, and retrying it
// just added seconds to each bad record. Pure, unit-tested.
function isTransient(err) {
  const code = String((err && err.code) || '');
  if (/^(08|57P0|53)/.test(code) || code === '40001' || code === '40P01') return true;
  // Any other SQLSTATE (five characters, always with a digit, unlike EPIPE):
  // the server answered.
  if (/^(?=.*\d)[0-9A-Z]{5}$/.test(code)) return false;
  return true; // no SQLSTATE: network, DNS, pool timeout
}

// PostgreSQL text cannot hold NUL, and registry strings from PCs contain it.
const cleanParam = (p) => (typeof p === 'string' && p.includes('\0') ? p.replace(/\0/g, '') : p);

module.exports = { isTransient, cleanParam };
