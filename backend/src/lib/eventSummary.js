'use strict';

// One short line for a security event. The raw Windows text runs to hundreds of
// characters, mostly boilerplate, and it is localised (Russian and English
// hosts), so the few useful fields are picked out by label in both languages.
// The full text stays in the event journal. Pure and unit-tested.

const MAX = 90;

// "Label:   value" lines; section headings ("Subject:") have no value.
function fields(message) {
  const out = [];
  for (const line of String(message || '').split(/\r?\n/)) {
    const m = /^\s*([^:]{2,60}):\s+(\S.*?)\s*$/.exec(line);
    if (m && m[2] !== '-') out.push([m[1].trim(), m[2]]);
  }
  return out;
}

const cut = (s, n = MAX) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const ACCOUNT = /^(Account Name|Имя учетной записи|Имя уч[её]тной записи)$/i;
const SID = /^(Security ID|ИД безопасности|Идентификатор безопасности)$/i;
const GROUP = /^(Group Name|Имя группы)$/i;
const TASK = /^(Task Name|Имя задачи|Имя задания)$/i;

function summarizeEvent(ev) {
  const f = fields(ev && ev.message);
  const all = (re) => f.filter(([k]) => re.test(k)).map(([, v]) => v);
  let s = '';
  switch (ev && ev.event_id) {
    case 7045: // name, then file, in every language
      if (f.length >= 2) s = `${cut(f[0][1], 40)} (${cut(f[1][1], 70)})`;
      break;
    case 4720: { // who, then the new account
      const a = all(ACCOUNT);
      if (a.length >= 2) s = `${a[1]} (by ${a[0]})`;
      break;
    }
    case 4728:
    case 4732: { // the member's name is often blank, its SID never is
      const a = all(ACCOUNT); const sid = all(SID); const g = all(GROUP);
      if (g.length) s = `${cut(a[1] || sid[1] || '?', 60)} → ${g[0]}${a[0] ? ` (by ${a[0]})` : ''}`;
      break;
    }
    case 4698: {
      const t = all(TASK); const a = all(ACCOUNT);
      if (t.length) s = `${cut(t[0], 60)}${a[0] ? ` (by ${a[0]})` : ''}`;
      break;
    }
    case 1102: {
      const a = all(ACCOUNT);
      if (a.length) s = `by ${a[0]}`;
      break;
    }
    default:
  }
  // Anything unrecognised: the beginning of the text.
  return s ? cut(s, 130) : cut(String((ev && ev.message) || '').replace(/\s+/g, ' ').trim());
}

module.exports = { summarizeEvent };
