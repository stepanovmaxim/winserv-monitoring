'use strict';

// Events that match a security trigger but are known routine, so they do not
// page anyone. They are still stored. Pure and unit-tested.

// Defender installs a throwaway MpKsl… driver with every signature update.
const DEFENDER_DRIVER = /\bMpKsl[0-9a-f]+/i;
// Tasks the agent creates for itself. Whole names only, so a task that merely
// resembles them still raises an alert.
const OWN_TASK = /\\WinServ(?:Agent|Release|WU-(?:scan|install))(?![\w-])/;

function isRoutineEvent(ev) {
  const msg = String((ev && ev.message) || '');
  if (ev.event_id === 7045) return DEFENDER_DRIVER.test(msg);
  if (ev.event_id === 4698) return OWN_TASK.test(msg);
  return false;
}

module.exports = { isRoutineEvent };
