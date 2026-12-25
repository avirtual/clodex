'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { localTime, rowsOf } = require('../renderer/lib/assistant-console');

const NOW = new Date(2026, 11, 25, 12, 0);
const NEW_YEAR = new Date(2027, 0, 1, 0, 5);

test('localTime dates a time from another local day, and its year from another year', () => {
  const rows = [
    ['today', new Date(2026, 11, 25, 9, 5), NOW, '09:05'],
    ['today, first minute', new Date(2026, 11, 25, 0, 0), NOW, '00:00'],
    ['yesterday 23:59', new Date(2026, 11, 24, 23, 59), NOW, '24 Dec 23:59'],
    ['same day of an earlier month', new Date(2026, 10, 25, 12, 0), NOW, '25 Nov 12:00'],
    ['same day last year', new Date(2025, 11, 25, 21, 33), NOW, '25 Dec 2025 21:33'],
    ['31 Dec seen on 1 Jan', new Date(2026, 11, 31, 23, 59), NEW_YEAR, '31 Dec 2026 23:59'],
  ];
  assert.deepStrictEqual(
    rows.map(([name, at, now]) => [name, localTime(at.toISOString(), now)]),
    rows.map(([name, , , want]) => [name, want]),
  );
  assert.strictEqual(localTime('not a time', NOW), '');
});

test('a row from four days ago carries its date, read against the clock at paint time', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW.getTime() });
  const entry = { id: 'e-1', kind: 'operator', at: new Date(2026, 11, 21, 21, 33).toISOString(), thread: 'clodex', text: 'hi' };
  assert.deepStrictEqual(rowsOf([entry]).map((r) => r.time), ['21 Dec 21:33']);
  t.mock.timers.setTime(new Date(2026, 11, 21, 23, 0).getTime());
  assert.deepStrictEqual(rowsOf([entry]).map((r) => r.time), ['21:33']);
});
