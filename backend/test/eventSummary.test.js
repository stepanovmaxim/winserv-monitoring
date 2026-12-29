'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { summarizeEvent } = require('../src/lib/eventSummary');
const { isRoutineEvent } = require('../src/lib/routineEvents');

const svc = (name, file) => `В системе установлена служба.\r\n\r\nИмя службы:  ${name}\r\nИмя файла службы:  ${file}\r\nТип службы:  служба режима пользователя\r\nТип запуска службы:  Автоматически\r\nУчетная запись службы:  LocalSystem`;
const VEEAM = 'C:\\Windows\\VeeamVssSupport\\VeeamGuestHelper.exe';

test('new service: name and file only', () => {
  assert.equal(summarizeEvent({ event_id: 7045, message: svc('PSEXESVC', '%SystemRoot%\\PSEXESVC.exe') }), 'PSEXESVC (%SystemRoot%\\PSEXESVC.exe)');
  assert.ok(summarizeEvent({ event_id: 7045, message: svc('x', 'C:\\' + 'a'.repeat(900)) }).length <= 130);
});

test('new account and group membership', () => {
  assert.equal(summarizeEvent({ event_id: 4720, message: 'A user account was created.\r\n\r\nSubject:\r\n\tSecurity ID:\t\tS-1-5-21-1\r\n\tAccount Name:\t\tadmin\r\n\r\nNew Account:\r\n\tSecurity ID:\t\tS-1-5-21-2\r\n\tAccount Name:\t\thacker' }), 'hacker (by admin)');
  assert.equal(summarizeEvent({ event_id: 4732, message: 'Добавлен член группы.\r\n\r\nСубъект:\r\n\tИД безопасности:\t\tS-1-5-18\r\n\tИмя учетной записи:\t\tadmin\r\n\r\nЧлен:\r\n\tИД безопасности:\t\tS-1-5-21-9\r\n\tИмя учетной записи:\t\t-\r\n\r\nГруппа:\r\n\tИД безопасности:\t\tS-1-5-32-544\r\n\tИмя группы:\t\tАдминистраторы' }), 'S-1-5-21-9 → Администраторы (by admin)');
});

test('tasks, cleared log, unknown text', () => {
  assert.equal(summarizeEvent({ event_id: 4698, message: 'Subject:\r\n\tAccount Name:\t\tbob\r\n\r\nTask Information:\r\n\tTask Name: \t\t\\Updater\r\n\tTask Content: \t\t<?xml version="1.0"?>' }), '\\Updater (by bob)');
  assert.equal(summarizeEvent({ event_id: 1102, message: 'Журнал аудита был очищен.\r\nСубъект:\r\n\tИмя учетной записи:\tbob' }), 'by bob');
  assert.ok(summarizeEvent({ event_id: 5, message: 'слово '.repeat(100) }).length <= 90);
  assert.equal(summarizeEvent({ event_id: 7045 }), '');
  assert.equal(summarizeEvent(null), '');
});

test("Veeam's backup helper is routine only under its own name and path", () => {
  assert.ok(isRoutineEvent({ event_id: 7045, message: svc('VeeamVssSupport', VEEAM) }));
  assert.ok(!isRoutineEvent({ event_id: 7045, message: svc('VeeamVssSupport', 'C:\\Temp\\VeeamGuestHelper.exe') }));
  assert.ok(!isRoutineEvent({ event_id: 7045, message: svc('VeeamVssSupport', VEEAM + ' /c evil.exe') }));
  assert.ok(!isRoutineEvent({ event_id: 7045, message: svc('evil', VEEAM) }));
});
