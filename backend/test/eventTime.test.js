'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { toUtc } = require('../src/lib/eventTime');

test('local wall clock becomes UTC using the host offset', () => {
  assert.equal(toUtc('2026-12-24T15:15:50', 180), '2026-12-24T12:15:50.000Z');
  assert.equal(toUtc('2026-12-24T01:00:00', '120'), '2026-12-23T23:00:00.000Z');
  assert.equal(toUtc('2026-12-24T15:15:50', -300), '2026-12-24T20:15:50.000Z');
});

test('an offset of zero is an offset, not a missing one', () => {
  assert.equal(toUtc('2026-12-24T15:15:50', 0), '2026-12-24T15:15:50.000Z');
});

test('older agents and odd values pass through', () => {
  assert.equal(toUtc('2026-12-24T15:15:50', undefined), '2026-12-24T15:15:50');
  assert.equal(toUtc('2026-12-24T15:15:50Z', 180), '2026-12-24T15:15:50Z');
  assert.equal(toUtc('2026-12-24T15:15:50', 99999), '2026-12-24T15:15:50');
  assert.equal(toUtc(null, 180), null);
});
