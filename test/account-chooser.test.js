'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const chooser = require('../account-chooser');
const { QuotaStore } = require('../wire/quota');

const { chooseAccount, familyOf } = chooser;
const NOW = 1787000000;
const HOUR = 3600;
const DAY = 86400;
const PREFIX = 'anthropic-ratelimit-unified-';

function readingsOf(notes) {
  const store = new QuotaStore();
  for (const n of notes) {
    if (n.refusedAt) { store.note({}, { status: 429, now: n.refusedAt, account: n.label }); continue; }
    const h = { [`${PREFIX}status`]: 'allowed' };
    if (n.org !== null) h['anthropic-organization-id'] = n.org || `org-of-${n.label}`;
    for (const [key, [used, reset, status = 'allowed']] of Object.entries(n.windows)) {
      if (used !== null) h[`${PREFIX}${key}-utilization`] = String(used);
      if (reset !== null) h[`${PREFIX}${key}-reset`] = String(reset);
      h[`${PREFIX}${key}-status`] = status;
    }
    store.note(h, { status: 200, now: n.at || NOW - 60, account: n.label });
  }
  return store.snapshotAll(NOW);
}

const choose = (pool, notes, more = {}) => chooseAccount({ pool, readings: readingsOf(notes), family: null, outstanding: {}, now: NOW, ...more });
const states = (r) => r.candidates.map((c) => [c.label, c.state, c.why]);
const week = (used, reset = NOW + DAY, status) => ({ '7d': status ? [used, reset, status] : [used, reset] });

test('the constants and the code words, as literals', () => {
  assert.deepStrictEqual([chooser.READING_MAX_AGE_S, chooser.MARGIN, chooser.RESERVE_PER_SEAT], [21600, 0.95, 0.005]);
  assert.deepStrictEqual(chooser.FAMILY_WINDOW, { fable: '7d_oi' });
  assert.deepStrictEqual(chooser.CODES, [
    'no-pool', 'none-eligible', 'only', 'only-eligible', 'family-spent', 'earliest-reset', 'pool-order',
    'has-room',
    'refused', 'rejected', 'over-margin',
    'no-reading', 'no-org', 'stale', 'reset-passed', 'no-week-meter', 'no-family-meter',
  ]);
  assert.ok(Object.isFrozen(chooser.CODES) && Object.isFrozen(chooser.FAMILY_WINDOW));
});

test('the module reaches no process, network or file, and neither does what it requires', () => {
  const requiresOf = (file) => [...fs.readFileSync(path.join(__dirname, '..', file), 'utf8').matchAll(/\b(?:require|import)\s*\(\s*([^)]*)\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(requiresOf('account-chooser.js'), ["'./quota-groups'"]);
  assert.deepStrictEqual(requiresOf('quota-groups.js'), []);
});

for (const [id, want] of [
  ['claude-fable-5', 'fable'],
  ['claude-opus-4-8[1m]', 'opus'],
  ['claude-sonnet-5', 'sonnet'],
  ['claude-haiku-4-5-20251001', 'haiku'],
  ['anthropic/claude-opus-4-8', 'opus'],
  ['us.anthropic.claude-3-5-sonnet-20241022-v2:0', 'sonnet'],
  ['Fable', 'fable'],
  ['opus[1m]', 'opus'],
  ['opusplan', null],
  ['gpt-5.6-codex', null],
  ['', null],
  [null, null],
]) {
  test(`familyOf: ${id === '' ? 'an empty id' : id}`, () => { assert.strictEqual(familyOf(id), want); });
}

test('one candidate with room, the whole answer as a literal, without its org id', () => {
  assert.deepStrictEqual(choose(['blue'], [{ label: 'blue', windows: { ...week(0.42), '7d_oi': [0.1, NOW + 2 * DAY], '5h': [0.5, NOW + HOUR] } }], { family: 'fable' }), {
    pick: 'blue',
    reason: 'only',
    candidates: [{
      label: 'blue', state: 'eligible', why: 'has-room',
      windows: [
        { window: '7d', utilization: 0.42, rejected: false, reset: NOW + DAY },
        { window: '7d_oi', utilization: 0.1, rejected: false, reset: NOW + 2 * DAY },
      ],
    }],
  });
});

test('an empty pool', () => {
  assert.deepStrictEqual(choose([], [{ label: 'blue', windows: week(0.1) }]), { pick: null, reason: 'no-pool', candidates: [] });
  assert.deepStrictEqual(chooseAccount({ now: NOW }), { pick: null, reason: 'no-pool', candidates: [] });
});

test('a reading of a label outside the pool is no candidate', () => {
  const r = choose(['blue'], [{ label: 'green', windows: week(0.1) }]);
  assert.deepStrictEqual([r.pick, r.reason, states(r)], [null, 'none-eligible', [['blue', 'unknown', 'no-reading']]]);
});

test('duplicate aliases: two labels of one subscription are one candidate and add no second reserve', () => {
  const notes = [
    { label: 'blue', org: 'org-a', windows: week(0.9) },
    { label: 'green', org: 'org-a', windows: week(0.9) },
  ];
  const r = choose(['blue', 'green'], notes);
  assert.deepStrictEqual([r.pick, r.reason, states(r)], ['blue', 'only', [['blue', 'eligible', 'has-room']]]);
  assert.strictEqual(choose(['green', 'blue'], notes).pick, 'green');
  const full = choose(['blue', 'green'], notes, { outstanding: { blue: 6, green: 4 } });
  assert.deepStrictEqual([full.pick, full.reason, states(full)], [null, 'none-eligible', [['blue', 'out', 'over-margin']]]);
});

test('two labels of one subscription: the newer reading gives the numbers', () => {
  const at = (blueAt, greenAt) => choose(['blue', 'green'], [
    { label: 'blue', org: 'org-a', at: blueAt, windows: week(0.5) },
    { label: 'green', org: 'org-a', at: greenAt, windows: week(0.97) },
  ]);
  const greenNewer = at(NOW - 500, NOW - 50);
  assert.deepStrictEqual([greenNewer.pick, states(greenNewer), greenNewer.candidates[0].windows[0].utilization], [null, [['blue', 'out', 'over-margin']], 0.97]);
  const blueNewer = at(NOW - 50, NOW - 500);
  assert.deepStrictEqual([blueNewer.pick, blueNewer.candidates[0].windows[0].utilization], ['blue', 0.5]);
});

test('a label in a group with no fresh reading of its own is unknown', () => {
  const r = choose(['blue', 'green'], [
    { label: 'blue', org: 'org-a', at: NOW - 7 * HOUR, windows: week(0.1) },
    { label: 'green', org: 'org-a', at: NOW - 60, windows: week(0.1) },
  ]);
  assert.deepStrictEqual([r.pick, r.reason, r.candidates], [null, 'none-eligible', [{ label: 'blue', state: 'unknown', why: 'stale', windows: [] }]]);
});

for (const [name, note, family, why] of [
  ['a stale reading', { at: NOW - 21601, windows: week(0.1) }, null, 'stale'],
  ['a reading whose reset passed', { windows: week(0.1, NOW - 1) }, null, 'reset-passed'],
  ['a reading whose reset is this second', { windows: week(0.1, NOW) }, null, 'reset-passed'],
  ['a passed reset of a rejected window', { windows: week(1, NOW - 1, 'rejected') }, null, 'reset-passed'],
  ['a passed reset of a family window the seat does not use', { windows: { ...week(0.1), '7d_oi': [0.1, NOW - 1] } }, 'opus', 'reset-passed'],
  ['no org id', { org: null, windows: week(0.1) }, null, 'no-org'],
  ['no weekly window', { windows: { '5h': [0.1, NOW + HOUR] } }, null, 'no-week-meter'],
  ['a weekly window with no number', { windows: week(null) }, null, 'no-week-meter'],
  ['a weekly window with no reset', { windows: week(0.1, null) }, null, 'no-week-meter'],
  ['a missing family meter', { windows: week(0.1) }, 'fable', 'no-family-meter'],
]) {
  test(`unknown is never the pick: ${name}`, () => {
    const r = choose(['blue'], [{ label: 'blue', ...note }], { family });
    assert.deepStrictEqual(r, { pick: null, reason: 'none-eligible', candidates: [{ label: 'blue', state: 'unknown', why, windows: [] }] });
    const other = choose(['blue', 'green'], [{ label: 'blue', ...note }, { label: 'green', windows: { ...week(0.9, NOW + 6 * DAY), '7d_oi': [0.9, NOW + 6 * DAY] } }], { family });
    assert.deepStrictEqual([other.pick, other.reason], ['green', 'only-eligible']);
  });
}

test('a reading exactly at the age bound still counts, and a missing family meter matters to that family only', () => {
  assert.strictEqual(choose(['blue'], [{ label: 'blue', at: NOW - 21600, windows: week(0.1) }], { family: 'opus' }).pick, 'blue');
});

for (const [name, windows, family, seats, state, why] of [
  ['just below the margin', week(0.949), null, 0, 'eligible', 'has-room'],
  ['at the margin', week(0.95), null, 0, 'out', 'over-margin'],
  ['the reserve reaches the margin', week(0.93), null, 4, 'out', 'over-margin'],
  ['the reserve one seat short of it', week(0.93), null, 3, 'eligible', 'has-room'],
  ['a rejected week at 40%', week(0.4, NOW + DAY, 'rejected'), null, 0, 'out', 'rejected'],
  ['a rejected week with no number', week(null, null, 'rejected'), null, 0, 'out', 'rejected'],
  ['a rejected family window for its family', { ...week(0.4), '7d_oi': [0.4, NOW + DAY, 'rejected'] }, 'fable', 0, 'out', 'rejected'],
  ['a rejected family window for another family', { ...week(0.4), '7d_oi': [0.4, NOW + DAY, 'rejected'] }, 'opus', 0, 'eligible', 'has-room'],
  ['a family window over the margin for its family', { ...week(0.4), '7d_oi': [0.96, NOW + DAY] }, 'fable', 0, 'out', 'over-margin'],
  ['a 5-hour window at 99%', { ...week(0.4), '5h': [0.99, NOW + HOUR] }, null, 0, 'eligible', 'has-room'],
  ['a 5-hour window at 100%', { ...week(0.4), '5h': [1, NOW + HOUR] }, null, 0, 'out', 'over-margin'],
  ['a rejected 5-hour window', { ...week(0.4), '5h': [0.4, NOW + HOUR, 'rejected'] }, null, 0, 'out', 'rejected'],
  ['overage enabled with a window above the margin', { ...week(0.97), overage: [0.1, NOW + DAY] }, null, 0, 'out', 'over-margin'],
  ['overage refused with room in the week', { ...week(0.4), overage: [null, null, 'rejected'] }, null, 0, 'eligible', 'has-room'],
]) {
  test(`the windows that apply: ${name}`, () => {
    const r = choose(['blue'], [{ label: 'blue', windows }], { family, outstanding: { blue: seats } });
    assert.deepStrictEqual(states(r), [['blue', state, why]]);
    assert.strictEqual(r.pick, state === 'eligible' ? 'blue' : null);
  });
}

test('a burst: ten calls, each counting the ones before, move on when the reserve reaches the margin', () => {
  const readings = readingsOf([
    { label: 'blue', windows: week(0.93, NOW + DAY) },
    { label: 'green', windows: week(0.3, NOW + 5 * DAY) },
  ]);
  const outstanding = {};
  const picks = [];
  for (let i = 0; i < 10; i += 1) {
    const { pick } = chooseAccount({ pool: ['blue', 'green'], readings, family: null, outstanding, now: NOW });
    picks.push(pick);
    outstanding[pick] = (outstanding[pick] || 0) + 1;
  }
  assert.deepStrictEqual(picks, ['blue', 'blue', 'blue', 'blue', 'green', 'green', 'green', 'green', 'green', 'green']);
});

test('a refusal newer than the reading keeps a login out until a newer reading has room', () => {
  const reading = { label: 'blue', at: NOW - 600, windows: week(0.4) };
  const refused = { label: 'blue', refusedAt: NOW - 500 };
  assert.deepStrictEqual(choose(['blue'], [reading, refused]).candidates, [{ label: 'blue', state: 'out', why: 'refused', windows: [] }]);
  const later = (windows) => states(choose(['blue'], [reading, refused, { label: 'blue', at: NOW - 400, windows }]));
  assert.deepStrictEqual(later(week(0.4)), [['blue', 'eligible', 'has-room']]);
  assert.deepStrictEqual(later(week(0.96)), [['blue', 'out', 'over-margin']]);
  assert.deepStrictEqual(later(week(0.4, NOW + DAY, 'rejected')), [['blue', 'out', 'rejected']]);
});

test('no timer ends a refusal: days later it is still out', () => {
  const r = choose(['blue'], [{ label: 'blue', at: NOW - 600, windows: week(0.4) }, { label: 'blue', refusedAt: NOW - 500 }], { now: NOW + 9 * DAY });
  assert.deepStrictEqual(states(r), [['blue', 'out', 'refused']]);
});

test('a refusal in a group: the other label\'s refusal counts, and the standing label needs its own newer reading', () => {
  const both = (blueAt, greenAt, label) => states(choose(['blue', 'green'], [
    { label: 'blue', org: 'org-a', at: blueAt, windows: week(0.4) },
    { label: 'green', org: 'org-a', at: greenAt, windows: week(0.4) },
    { label, refusedAt: NOW - 500 },
  ]));
  assert.deepStrictEqual(both(NOW - 600, NOW - 700, 'green'), [['blue', 'out', 'refused']]);
  assert.deepStrictEqual(both(NOW - 400, NOW - 700, 'green'), [['blue', 'eligible', 'has-room']]);
  assert.deepStrictEqual(both(NOW - 700, NOW - 400, 'blue'), [['blue', 'out', 'refused']]);
});

test('no eligible account: no pick, and each candidate says why', () => {
  const r = choose(['blue', 'green', 'red'], [
    { label: 'blue', windows: week(0.99) },
    { label: 'green', at: NOW - 7 * HOUR, windows: week(0.1) },
  ]);
  assert.deepStrictEqual([r.pick, r.reason, states(r)], [null, 'none-eligible', [
    ['blue', 'out', 'over-margin'], ['green', 'unknown', 'stale'], ['red', 'unknown', 'no-reading'],
  ]]);
});

for (const [family, pick, reason] of [
  ['fable', 'bravo', 'only-eligible'],
  ['opus', 'alpha', 'family-spent'],
  [null, 'alpha', 'family-spent'],
]) {
  test(`the Fable window of one login is full: a seat of family ${family} gets ${pick}`, () => {
    const r = choose(['bravo', 'alpha'], [
      { label: 'alpha', windows: { '7d': [0.7, NOW + 5 * DAY], '7d_oi': [1, NOW + 5 * DAY] } },
      { label: 'bravo', windows: { '7d': [0.3, NOW + DAY], '7d_oi': [0.3, NOW + DAY] } },
    ], { family });
    assert.deepStrictEqual([r.pick, r.reason], [pick, reason]);
  });
}

test('a login with no family window at all is taken before one with room in it', () => {
  const r = choose(['bravo', 'alpha'], [
    { label: 'alpha', windows: week(0.7, NOW + 5 * DAY) },
    { label: 'bravo', windows: { '7d': [0.3, NOW + DAY], '7d_oi': [0.3, NOW + DAY] } },
  ], { family: 'opus' });
  assert.deepStrictEqual([r.pick, r.reason], ['alpha', 'family-spent']);
});

test('the earliest weekly reset breaks the tie, also when neither login has a family window left', () => {
  const r = choose(['blue', 'green'], [
    { label: 'blue', windows: week(0.1, NOW + 3 * DAY) },
    { label: 'green', windows: week(0.8, NOW + 2 * DAY) },
  ]);
  assert.deepStrictEqual([r.pick, r.reason], ['green', 'earliest-reset']);
});

test('pool order decides last', () => {
  const notes = [{ label: 'blue', windows: week(0.1) }, { label: 'green', windows: week(0.8) }];
  const pickOf = (pool) => { const r = choose(pool, notes); return [r.pick, r.reason, r.candidates.map((c) => c.label)]; };
  assert.deepStrictEqual(pickOf(['green', 'blue']), ['green', 'pool-order', ['green', 'blue']]);
  assert.deepStrictEqual(pickOf(['blue', 'green']), ['blue', 'pool-order', ['blue', 'green']]);
});
