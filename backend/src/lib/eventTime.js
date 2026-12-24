'use strict';

// Event times from the Windows agent. It sends the host's local wall clock with
// no zone ("2026-12-24T15:15:50"), which the database read as its own zone, so
// a host in Moscow logged everything three hours into the future. Since 2.60
// each report carries the host's offset from UTC in minutes. Pure, unit-tested.

const NAIVE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)$/;

function parseOffset(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && Math.abs(n) <= 14 * 60 ? n : null;
}

// Without a usable offset (an older agent) the value is passed through as is.
function toUtc(value, offsetMin) {
  if (!value) return null;
  const off = parseOffset(offsetMin);
  const m = NAIVE.exec(String(value));
  if (!m || off === null) return value;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s) - off * 60000).toISOString();
}

module.exports = { toUtc };
