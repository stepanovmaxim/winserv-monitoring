'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { resolveWorkstation, hasFillerSerial } = require('../src/lib/workstationIdentity');

const UID = '75f1af8a-6bf5-4d23-b9b4-42cc554981ac';

test('a brand new PC is created', () => {
  const r = resolveWorkstation({ hostname: 'PC-001', uid: UID, serial: 'SN1' });
  assert.equal(r.action, 'create');
  assert.equal(r.workstationId, null);
});

test('the same PC (uid+serial) reporting again updates its record', () => {
  const r = resolveWorkstation({
    exactByUidSerial: { id: 5, hostname: 'PC-001', serial: 'SN1' },
    hostname: 'PC-001', uid: UID, serial: 'SN1',
  });
  assert.equal(r.action, 'update');
  assert.equal(r.workstationId, 5);
  assert.equal(r.renamedFrom, null);
});

test('a rename keeps the record and reports the old name', () => {
  const r = resolveWorkstation({
    exactByUidSerial: { id: 5, hostname: 'PC-001', serial: 'SN1' },
    hostname: 'BUH-01', uid: UID, serial: 'SN1',
  });
  assert.equal(r.action, 'update');
  assert.equal(r.workstationId, 5);
  assert.equal(r.renamedFrom, 'PC-001');
});

// The desktop-specific hazard: a non-sysprepped image shares one MachineGuid.
test('a clone off the same image gets its own record and a clone_of pointer', () => {
  const r = resolveWorkstation({
    anyByUid: { id: 5, hostname: 'PC-001', serial: 'SN1', clone_of: null },
    hostname: 'PC-050', uid: UID, serial: 'SN2',
  });
  assert.equal(r.action, 'clone');
  assert.equal(r.cloneOf, 5);
  assert.equal(r.workstationId, null);
});

// A clone must not multiply: its next report matches itself exactly.
test('a clone reporting again updates itself, not a third record', () => {
  const r = resolveWorkstation({
    exactByUidSerial: { id: 6, hostname: 'PC-050', serial: 'SN2' },
    anyByUid: { id: 5, hostname: 'PC-001', serial: 'SN1', clone_of: null },
    hostname: 'PC-050', uid: UID, serial: 'SN2',
  });
  assert.equal(r.action, 'update');
  assert.equal(r.workstationId, 6);
});

test('a clone of a clone points at the original root', () => {
  const r = resolveWorkstation({
    anyByUid: { id: 6, hostname: 'PC-050', serial: 'SN2', clone_of: 5 },
    hostname: 'PC-051', uid: UID, serial: 'SN3',
  });
  assert.equal(r.action, 'clone');
  assert.equal(r.cloneOf, 5);
});

test('a blank serial on either side is not treated as a clone (cannot tell)', () => {
  const r1 = resolveWorkstation({ anyByUid: { id: 5, hostname: 'PC-001', serial: '' }, hostname: 'PC-050', uid: UID, serial: 'SN2' });
  assert.equal(r1.action, 'update');
  const r2 = resolveWorkstation({ anyByUid: { id: 5, hostname: 'PC-001', serial: 'SN1' }, hostname: 'PC-050', uid: UID, serial: '' });
  assert.equal(r2.action, 'update');
});

test('no uid falls back to hostname', () => {
  const r = resolveWorkstation({ existingByHost: { id: 9, hostname: 'PC-001' }, hostname: 'PC-001', uid: '', serial: 'SN1' });
  assert.equal(r.action, 'update');
  assert.equal(r.workstationId, 9);
});

test('no uid and an unknown hostname is new', () => {
  const r = resolveWorkstation({ hostname: 'PC-999', uid: '', serial: '' });
  assert.equal(r.action, 'create');
});

test('missing input never throws', () => {
  assert.equal(resolveWorkstation({}).action, 'create');
  assert.equal(resolveWorkstation({ hostname: null, uid: null, serial: null }).action, 'create');
});

test('filler serials are recognised, real ones are not', () => {
  for (const v of ['To be filled by O.E.M.', 'Default string', 'Not Applicable', '0000000', 'None']) assert.ok(hasFillerSerial(v), v);
  for (const v of ['', null, 'PF67VLDK', 'K2603N0051708', '00A1']) assert.ok(!hasFillerSerial(v), String(v));
});

// INROELSTANOK022/023: one image, the same filler serial on both boards.
test('two clones with a filler serial keep separate records', () => {
  const r = resolveWorkstation({
    anyByUid: { id: 15, hostname: 'STANOK023', serial: 'To be filled by O.E.M.', clone_of: null },
    hostname: 'STANOK022', uid: UID, serial: 'To be filled by O.E.M.',
  });
  assert.equal(r.action, 'clone');
  assert.equal(r.cloneOf, 15);
});

test('a filler serial replaced by a real one on the same PC is not a clone', () => {
  const r = resolveWorkstation({
    anyByUid: { id: 15, hostname: 'PC-001', serial: 'Default string', clone_of: null },
    hostname: 'pc-001', uid: UID, serial: 'SN9',
  });
  assert.equal(r.action, 'update');
  assert.equal(r.workstationId, 15);
});
