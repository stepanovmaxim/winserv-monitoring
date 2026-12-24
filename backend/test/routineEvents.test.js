'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isRoutineEvent } = require('../src/lib/routineEvents');

test('Defender signature drivers and our own tasks are routine', () => {
  assert.ok(isRoutineEvent({ event_id: 7045, message: 'Service Name:  MpKsl1a2b3c4d' }));
  assert.ok(isRoutineEvent({ event_id: 4698, message: 'Имя задачи: \\WinServWU-scan\r\n' }));
  assert.ok(isRoutineEvent({ event_id: 4698, message: 'Task Name: \\WinServAgent' }));
});

test('anything else still alerts', () => {
  assert.ok(!isRoutineEvent({ event_id: 7045, message: 'Service Name: PSEXESVC' }));
  assert.ok(!isRoutineEvent({ event_id: 4698, message: 'Task Name: \\WinServAgent2' }));
  assert.ok(!isRoutineEvent({ event_id: 4698, message: 'Task Name: \\Updater' }));
  assert.ok(!isRoutineEvent({ event_id: 1102, message: 'MpKsl1 \\WinServAgent' }));
  assert.ok(!isRoutineEvent({ event_id: 4698 }));
});
