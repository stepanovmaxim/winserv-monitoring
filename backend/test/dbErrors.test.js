'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isTransient, cleanParam } = require('../src/lib/dbErrors');

test('connection trouble is retried', () => {
  for (const code of ['ECONNRESET', 'EPIPE', 'ENOTFOUND', '08006', '57P01', '53300', '40P01']) {
    assert.equal(isTransient({ code }), true, code);
  }
  assert.equal(isTransient(new Error('timeout exceeded when trying to connect')), true);
});

test('a rejected statement is not', () => {
  for (const code of ['23505', '22021', '42P01', '22P02', '23503']) assert.equal(isTransient({ code }), false, code);
});

test('NUL is removed from text parameters only', () => {
  assert.equal(cleanParam('a\0b'), 'ab');
  assert.equal(cleanParam(5), 5);
  assert.equal(cleanParam(null), null);
});
