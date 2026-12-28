'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { QuotaStore } = require('../wire/quota');
const { chooseAccount, isRejectedReading } = require('../account-chooser');
const { pageQuotaPayload } = require('../quota-groups');
const { shapeQuota, quotaChips } = require('../proxy-util');
const { subscriptionRows, subscriptionView } = require('../renderer/lib/subscription-rows');

const NOW = 1787000000;
const HOUR = 3600;
const DAY = 86400;
const RESET = NOW + DAY;
const PREFIX = 'anthropic-ratelimit-unified-';
const ID = 'scope-one';
const T1 = NOW - 7200;
const T2 = NOW - 60;

function reply({ org = 'org-a', week = 0.4, fable = null, scopes, status = 'allowed', reset = RESET }) {
  const h = { [`${PREFIX}status`]: status, 'anthropic-organization-id': org };
  const put = (name, used) => {
    h[`${PREFIX}${name}-utilization`] = String(used);
    h[`${PREFIX}${name}-reset`] = String(reset);
    h[`${PREFIX}${name}-status`] = 'allowed';
  };
  put('7d', week);
  if (fable != null) put('7d_oi', fable);
  if (scopes !== undefined) h[`${PREFIX}usage-scopes`] = typeof scopes === 'string' ? scopes : JSON.stringify(scopes);
  return h;
}

const entryOf = (utilization, more = {}) => ({ utilization, resets_at: RESET, at_limit: false, ...more });
const claimed = (used, id = ID) => ({ claimed: { usage_scope: id, ...entryOf(used) }, others: {} });
const others = (used, more, id = ID) => ({ claimed: { usage_scope: 'scope-two', ...entryOf(0.9) }, others: { [id]: entryOf(used, more) } });

function storeOf(...notes) {
  const store = new QuotaStore();
  for (const [at, h] of notes) store.note(h, { status: 200, now: at, account: 'blue' });
  return store;
}

const fableOf = (store) => {
  const w = store.snapshotAll(NOW)[0].windows['7d_oi'];
  return w ? [w.used_pct, w.status, w.as_of] : null;
};

test('a reply from another model keeps the family week with its older time', () => {
  const store = storeOf([T1, reply({ fable: 0.5 })], [T2, reply({ week: 0.6 })]);
  assert.deepStrictEqual(fableOf(store), [50, 'allowed', T1]);
  assert.strictEqual(store.snapshotAll(NOW)[0].windows['7d'].as_of, T2);
});

test('the family week is not kept across a moved login', () => {
  assert.strictEqual(fableOf(storeOf([T1, reply({ fable: 0.5 })], [T2, reply({ org: 'org-b' })])), null);
});

test('the family week is not kept past its own reset', () => {
  assert.strictEqual(fableOf(storeOf([T1, reply({ fable: 0.5, reset: T2 })], [T2, reply({})])), null);
});

test('neither the 5-hour window nor overage is kept', () => {
  const first = reply({ fable: 0.5 });
  for (const name of ['5h', 'overage']) {
    first[`${PREFIX}${name}-utilization`] = '0.2';
    first[`${PREFIX}${name}-reset`] = String(RESET);
  }
  const store = storeOf([T1, first], [T2, reply({})]);
  assert.deepStrictEqual(Object.keys(store.snapshotAll(NOW)[0].windows).sort(), ['7d', '7d_oi']);
});

test('the scope id learned on a family reply refreshes the meter on another model', () => {
  const store = storeOf([T1, reply({ fable: 0.5, scopes: claimed(0.5) })], [T2, reply({ scopes: others(0.7) })]);
  assert.deepStrictEqual(fableOf(store), [70, 'allowed', T2]);
  store.note(reply({ scopes: others(0.75) }), { status: 200, now: NOW - 30, account: 'blue' });
  assert.deepStrictEqual(fableOf(store), [75, 'allowed', NOW - 30]);
});

test('a later family reply without the header keeps the learned id', () => {
  const store = storeOf([T1, reply({ fable: 0.5, scopes: claimed(0.5) })], [T1 + 60, reply({ fable: 0.6 })], [T2, reply({ scopes: others(0.7) })]);
  assert.deepStrictEqual(fableOf(store), [70, 'allowed', T2]);
});

for (const [name, learn, later] of [
  ['an id that others does not hold', claimed(0.5), others(0.7, {}, 'scope-nine')],
  ['a broken value', claimed(0.5), '{"others":'],
  ['a value that is not an object', claimed(0.5), '7'],
  ['a number that is not one', claimed(0.5), others('high')],
  ['a missing at_limit', claimed(0.5), others(0.7, { at_limit: undefined })],
  ['a reset already passed', claimed(0.5), others(0.7, { resets_at: T2 })],
  ['a claimed use unlike the window', claimed(0.4), others(0.7)],
  ['a claimed reset unlike the window', { claimed: { usage_scope: ID, ...entryOf(0.5, { resets_at: RESET + 1 }) } }, others(0.7)],
  ['a broken value while learning', '{', others(0.7)],
]) {
  test(`the carried family week stays on ${name}`, () => {
    const store = storeOf([T1, reply({ fable: 0.5, scopes: learn })], [T2, reply({ week: 0.6, scopes: later })]);
    assert.deepStrictEqual(fableOf(store), [50, 'allowed', T1]);
    assert.strictEqual(store.snapshotAll(NOW)[0].windows['7d'].used_pct, 60);
  });
}

test('at_limit true refreshes the meter as rejected, and the header never reaches unmapped', () => {
  const store = storeOf([T1, reply({ fable: 0.5, scopes: claimed(0.5) })], [T2, reply({ scopes: others(1, { at_limit: true }) })]);
  assert.deepStrictEqual(fableOf(store), [100, 'rejected', T2]);
  assert.strictEqual(store.snapshotAll(NOW)[0].unmapped, undefined);
});

const judge = (store, family = 'fable') => {
  const r = chooseAccount({ pool: ['blue'], readings: store.snapshotAll(NOW), family, outstanding: {}, now: NOW });
  return [r.candidates[0].state, r.candidates[0].why];
};

test('the chooser judges a carried family week by its own age', () => {
  assert.deepStrictEqual(judge(storeOf([NOW - 21600, reply({ fable: 0.5 })], [T2, reply({})])), ['eligible', 'has-room']);
  const old = storeOf([NOW - 21601, reply({ fable: 0.5 })], [T2, reply({})]);
  assert.deepStrictEqual(judge(old), ['unknown', 'family-stale']);
  assert.deepStrictEqual(judge(old, 'opus'), ['eligible', 'has-room']);
});

test('a stale family week is no family room when another model picks', () => {
  const store = new QuotaStore();
  const note = (account, at, h) => store.note(h, { status: 200, now: at, account });
  note('blue', NOW - 21601, reply({ org: 'org-a', fable: 0.1 }));
  note('blue', T2, reply({ org: 'org-a' }));
  note('green', T2, reply({ org: 'org-b', reset: RESET + HOUR }));
  const r = chooseAccount({ pool: ['blue', 'green'], readings: store.snapshotAll(NOW), family: 'opus', outstanding: {}, now: NOW });
  assert.deepStrictEqual([r.pick, r.reason], ['blue', 'earliest-reset']);
});

test('a held rejected family week does not explain a rejected reply', () => {
  const full = reply({ fable: 1 });
  full[`${PREFIX}7d_oi-status`] = 'rejected';
  assert.deepStrictEqual(judge(storeOf([T1, full], [T2, reply({ status: 'rejected' })]), 'opus'), ['out', 'rejected']);
  const quiet = storeOf([T1, full], [T2, reply({})]);
  assert.strictEqual(isRejectedReading(quiet.snapshotAll(NOW)[0], 'fable'), false);
  assert.deepStrictEqual(judge(quiet), ['out', 'rejected']);
});

test('a rejected reply does not mark a held family week as exhausted', () => {
  const store = storeOf([T1, reply({ week: 0.1, fable: 0.5 })]);
  store.takeCrossings();
  store.note(reply({ week: 0.1, status: 'rejected' }), { status: 200, now: T2, account: 'blue' });
  assert.deepStrictEqual(store.takeCrossings().map((c) => `${c.window}:${c.threshold}`), ['7d:100']);
});

test('a lower value with the same reset replaces the stored one, the family week too', () => {
  const store = storeOf([T1, reply({ week: 0.7, fable: 0.95, scopes: claimed(0.95) })], [T2, reply({ week: 0.22, scopes: others(0) })]);
  assert.deepStrictEqual(fableOf(store), [0, 'allowed', T2]);
  assert.strictEqual(store.snapshotAll(NOW)[0].windows['7d'].used_pct, 22);
});

const marks = (values) => {
  const store = new QuotaStore();
  return values.map((week, i) => {
    store.note(reply({ week }), { status: 200, now: T1 + i, account: 'blue' });
    return store.takeCrossings().map((c) => c.threshold);
  });
};

test('a meter reset early warns again on its second climb', () => {
  assert.deepStrictEqual(marks([0.95, 0.2, 0.81]), [[80, 95], [], [80]]);
});

test('a small dip clears no mark, and ten points is still small', () => {
  assert.deepStrictEqual(marks([0.81, 0.78, 0.81]), [[80], [], []]);
  assert.deepStrictEqual(marks([0.81, 0.7, 0.81]), [[80], [], []]);
  assert.deepStrictEqual(marks([0.81, 0.69, 0.81]), [[80], [], [80]]);
});

test('Preferences shows a carried family week with its own age', () => {
  const store = storeOf([T1, reply({ fable: 0.5 })], [T2, reply({})]);
  const readings = pageQuotaPayload(store.snapshotAll(NOW), store.snapshot(NOW));
  const [row] = subscriptionRows({ accounts: [{ label: 'blue' }], readings, seats: [], now: NOW * 1000 });
  assert.deepStrictEqual(row.windows.map((w) => [w.window, w.ageS]), [['7d', undefined], ['7d_oi', 7200]]);
  const view = subscriptionView(row);
  assert.strictEqual(view.read, 'read 1m ago');
  assert.match(view.meters[1].text, /^50% used · resets .* · read 2h ago$/);
  assert.doesNotMatch(view.meters[0].text, /read/);
});

const payloadOf = (store) => pageQuotaPayload(store.snapshotAll(NOW), store.snapshot(NOW));
const chipsOf = (store) => quotaChips(payloadOf(store).accounts.map((row) => ({
  account: row.account, quota: shapeQuota(row, { quota: true }), at: NOW * 1000,
})), NOW * 1000);

test('the top-bar chip shows no family week that the newest reply did not report', () => {
  const full = reply({ fable: 1 });
  full[`${PREFIX}7d_oi-status`] = 'rejected';
  const [before] = chipsOf(storeOf([T2, full]));
  assert.deepStrictEqual([before.level, /7d Fable 100%/.test(before.text)], ['loud', true]);
  assert.deepStrictEqual(chipsOf(storeOf([T1, full], [T2, reply({})])), []);
  const [kept] = chipsOf(storeOf([T1, full], [T2, reply({ week: 0.9 })]));
  assert.deepStrictEqual([kept.level, /Fable/.test(kept.text + kept.tip)], ['warn', false]);
});

test('the page payload carries the meter age and not the held mark', () => {
  const payload = payloadOf(storeOf([T1, reply({ fable: 0.5 })], [T2, reply({})]));
  for (const windows of [payload.accounts[0].windows, payload.latest.windows]) {
    assert.deepStrictEqual(Object.keys(windows['7d_oi']).sort(), ['as_of', 'remaining_pct', 'reset', 'status', 'used_pct', 'utilization', 'window']);
  }
  const claim = reply({});
  claim[`${PREFIX}representative-claim`] = 'seven_day_overage_included';
  const primary = payloadOf(storeOf([T1, reply({ fable: 0.5 })], [T2, claim])).latest.primary;
  assert.deepStrictEqual([primary.window, 'held' in primary], ['7d_oi', false]);
});

test('a status that flaps at low use warns once of exhaustion', () => {
  const store = new QuotaStore();
  const taken = ['rejected', 'allowed', 'rejected'].map((status, i) => {
    store.note(reply({ week: 0.4, status }), { status: 200, now: T1 + i, account: 'blue' });
    return store.takeCrossings().map((c) => c.threshold);
  });
  assert.deepStrictEqual(taken, [[100], [], []]);
});

test('an exhaustion after an early reset is counted on the crossing', () => {
  const store = new QuotaStore();
  const taken = [1, 0, 1, 0, 1].map((week, i) => {
    store.note(reply({ week }), { status: 200, now: T1 + i, account: 'blue' });
    return store.takeCrossings().filter((c) => c.threshold === 100).map((c) => c.again || 0);
  });
  assert.deepStrictEqual(taken, [[0], [], [1], [], [2]]);
});

const GONE = NOW - 3600;
const fableUntil = (reset) => reply({
  fable: 0.5, reset, scopes: { claimed: { usage_scope: ID, ...entryOf(0.5, { resets_at: reset }) }, others: {} },
});

for (const [name, between, last, want] of [
  ['an id that others reports on the new reset', [], reply({ scopes: others(0.2) }), [20, 'allowed', T2]],
  ['the id after a reply without the header', [[NOW - 1800, reply({})]], reply({ scopes: others(0.2) }), [20, 'allowed', T2]],
  ['neither window nor id on a moved login', [[NOW - 1800, reply({ org: 'org-b' })]], reply({ org: 'org-b', scopes: others(0.2) }), null],
  ['nothing when others holds another id only', [], reply({ scopes: others(0.2, {}, 'scope-nine') }), null],
]) {
  test(`after the family week's reset, a later reply builds ${name}`, () => {
    const store = storeOf([T1, fableUntil(GONE)], ...between, [T2, last]);
    assert.deepStrictEqual(fableOf(store), want);
    if (want) assert.strictEqual(store.snapshotAll(NOW)[0].windows['7d_oi'].reset, RESET);
  });
}

function labelled(...notes) {
  const store = new QuotaStore();
  for (const [account, at, h] of notes) store.note(h, { status: 200, now: at, account });
  return store;
}

const TEN = NOW - 600;
const ONE = NOW - 60;
const sharedLogin = (...more) => labelled(['default', TEN, reply({ week: 0.5, fable: 0.4 })], ['blue', ONE, reply({ week: 0.6 })], ...more);
const chosen = (store, pool, family = 'fable') => chooseAccount({ pool, readings: store.snapshotAll(NOW), family, outstanding: {}, now: NOW });

test('a family seat is judged on the family week another login of the subscription read', () => {
  const [row] = chosen(sharedLogin(), ['blue', 'default']).candidates;
  assert.deepStrictEqual([row.label, row.state, row.why], ['blue', 'eligible', 'has-room']);
  assert.deepStrictEqual(row.windows.map((w) => [w.window, w.utilization]), [['7d', 0.6], ['7d_oi', 0.4]]);
});

test('a family week is never borrowed from another subscription', () => {
  const store = sharedLogin(['green', ONE, reply({ org: 'org-b' })]);
  const [row] = chosen(store, ['green']).candidates;
  assert.deepStrictEqual([row.state, row.why], ['unknown', 'no-family-meter']);
});

test('a borrowed family week is judged by its own age', () => {
  const store = labelled(['default', NOW - 21601, reply({ fable: 0.4 })], ['blue', ONE, reply({})]);
  assert.strictEqual(chosen(store, ['blue', 'default']).candidates[0].why, 'family-stale');
});

test('a family week past its reset is not preferred over an older open one', () => {
  const store = labelled(['default', TEN, reply({ fable: 0.4 })], ['blue', ONE, reply({ fable: 0.9, reset: NOW - 1 })], ['blue', ONE + 1, reply({})]);
  const [row] = chosen(store, ['default', 'blue']).candidates;
  assert.deepStrictEqual(row.windows.map((w) => [w.window, w.utilization]), [['7d', 0.4], ['7d_oi', 0.4]]);
});

test('a borrowed family week counts as family room when another model picks', () => {
  const store = sharedLogin(['green', ONE, reply({ org: 'org-b', reset: RESET + HOUR })]);
  const r = chosen(store, ['blue', 'default', 'green'], 'opus');
  assert.deepStrictEqual([r.pick, r.reason], ['green', 'family-spent']);
});

const sharedRow = (store) => {
  const readings = pageQuotaPayload(store.snapshotAll(NOW), store.snapshot(NOW));
  return subscriptionRows({ accounts: [{ label: 'default' }, { label: 'blue' }], readings, seats: [], now: NOW * 1000 })[0];
};

test('Preferences shows the family week of the login that read it last, with its own age', () => {
  const view = subscriptionView(sharedRow(sharedLogin()));
  assert.strictEqual(view.read, 'read 1m ago');
  assert.match(view.meters[1].text, /^40% used · resets .* · read 10m ago$/);
});

test('Preferences takes a family week that is older in the newest reading from the other login', () => {
  const store = labelled(['blue', T1, reply({ fable: 0.2 })], ['default', TEN, reply({ fable: 0.4 })], ['blue', ONE, reply({})]);
  const meter = sharedRow(store).windows[1];
  assert.deepStrictEqual([meter.window, meter.usedPct, meter.ageS], ['7d_oi', 40, 600]);
});

const sharedMarks = (store, rows) => rows.map(([week, reset = RESET, status = 'allowed'], i) => {
  store.note(reply({ week, reset, status }), { status: 200, now: T1 + i, account: 'blue' });
  return store.takeCrossings().filter((c) => c.threshold === 100).map((c) => c.again || 0);
});
const R_NEXT = RESET + 7 * DAY;

test('the count of early resets starts again under a new reset', () => {
  assert.deepStrictEqual(sharedMarks(new QuotaStore(), [[1], [0], [1], [0, R_NEXT], [1, R_NEXT], [0, R_NEXT], [1, R_NEXT]]),
    [[0], [], [1], [], [0], [], [1]]);
});

test('a bare count of an old row is dropped', () => {
  const store = new QuotaStore();
  sharedMarks(store, [[0.1]]);
  store._byAccount.get('blue').rearmed = { 'org-a|7d:100': 3 };
  assert.deepStrictEqual(sharedMarks(store, [[1]]), [[0]]);
  assert.strictEqual(store._byAccount.get('blue').rearmed, undefined);
});

test('a 100 mark is cleared by use below the use it was set at', () => {
  const taken = sharedMarks(new QuotaStore(), [[1, RESET, 'rejected'], [0, RESET, 'rejected'], [0], [0, RESET, 'rejected']]);
  assert.deepStrictEqual(taken, [[0], [], [], [1]]);
});

test('use that climbs past a 100 mark raises it, so a second exhaustion after an early reset is announced', () => {
  const taken = sharedMarks(new QuotaStore(), [[0.4, RESET, 'rejected'], [1], [0.6], [1]]);
  assert.deepStrictEqual(taken, [[0], [], [], [1]]);
});

test('a 100 mark stored as a bare reset compares with the reading before', () => {
  const store = new QuotaStore();
  sharedMarks(store, [[1]]);
  store._byAccount.get('blue').notified['org-a|7d:100'] = RESET;
  assert.deepStrictEqual(sharedMarks(store, [[1], [0], [1]]), [[], [], [1]]);
});

test('a null 100 mark and an exhausted window with no reset keep the reading', () => {
  const store = new QuotaStore();
  const headers = { 'anthropic-organization-id': 'org-made-up', [`${PREFIX}status`]: 'rejected', [`${PREFIX}5h-utilization`]: '1', [`${PREFIX}5h-status`]: 'rejected' };
  store.note(headers, { status: 200, account: 'blue', now: NOW });
  const { notified } = store._byAccount.get('blue');
  const key = Object.keys(notified).find((k) => k.endsWith(':100'));
  assert.ok(key, 'ENTER: the store holds a 100 mark');
  notified[key] = null;
  store.note({ ...headers, [`${PREFIX}5h-utilization`]: '1.04' }, { status: 200, account: 'blue', now: NOW + 5 });
  assert.strictEqual(store.snapshotAll().find((r) => r.account === 'blue').windows['5h'].utilization, 1.04);
});
