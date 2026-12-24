'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// A missing import is a ReferenceError while the router is being built, which
// takes the whole panel down at start and is invisible to `node --check`.
process.env.GOOGLE_CLIENT_ID ||= 'test';
process.env.GOOGLE_CLIENT_SECRET ||= 'test';

const dir = path.join(__dirname, '..', 'src', 'routes');
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
  test(`routes/${f} loads`, () => { assert.equal(typeof require(path.join(dir, f)), 'function'); });
}
