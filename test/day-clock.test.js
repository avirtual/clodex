'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { dayClock } = require('../day-clock');

const NOW = new Date(2026, 11, 25, 12, 0);
const NEW_YEAR = new Date(2027, 0, 1, 0, 5);

test('dayClock dates a time from another local day, and its year from another year', () => {
  const rows = [
    ['today', new Date(2026, 11, 25, 9, 5), NOW, '09:05'],
    ['yesterday 23:59', new Date(2026, 11, 24, 23, 59), NOW, '24 Dec 23:59'],
    ['another month', new Date(2026, 10, 25, 12, 0), NOW, '25 Nov 12:00'],
    ['last year', new Date(2025, 11, 25, 21, 33), NOW, '25 Dec 2025 21:33'],
    ['31 Dec seen on 1 Jan', new Date(2026, 11, 31, 23, 59), NEW_YEAR, '31 Dec 2026 23:59'],
    ['a number', new Date(2026, 11, 21, 14, 5).getTime(), NOW, '21 Dec 14:05'],
    ['an ISO string', new Date(2026, 11, 21, 14, 5).toISOString(), NOW, '21 Dec 14:05'],
    ['a Date', new Date(2026, 11, 21, 14, 5), NOW, '21 Dec 14:05'],
    ['unparseable text', 'not a time', NOW, ''],
    ['NaN', NaN, NOW, ''],
    ['null', null, NOW, ''],
    ['undefined', undefined, NOW, ''],
  ];
  assert.deepStrictEqual(
    rows.map(([name, at, now]) => [name, dayClock(at, now)]),
    rows.map(([name, , , want]) => [name, want]),
  );
});
