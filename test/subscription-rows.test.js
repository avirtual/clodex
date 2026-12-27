'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { QuotaStore } = require('../wire/quota');
const { groupLabelsByOrg, pageQuotaPayload } = require('../quota-groups');
const { subscriptionRows, subscriptionView, buildSubscriptionRow, createSubscriptionList } = require('../renderer/lib/subscription-rows');

const NOW = 1787000000;
const HOUR = 3600;
const DAY = 86400;
const ACCOUNTS = [{ label: 'default' }, { label: 'blue' }, { label: 'green' }];

function headers(org, windows, workspace) {
  const h = { 'anthropic-ratelimit-unified-status': 'allowed' };
  if (org) h['anthropic-organization-id'] = org;
  if (workspace) h['anthropic-workspace-id'] = workspace;
  for (const [key, [used, reset]] of Object.entries(windows)) {
    h[`anthropic-ratelimit-unified-${key}-utilization`] = String(used);
    h[`anthropic-ratelimit-unified-${key}-status`] = 'allowed';
    h[`anthropic-ratelimit-unified-${key}-reset`] = String(reset);
  }
  return h;
}

const WEEK = { '7d': [0.42, NOW + DAY], '7d_oi': [0.1, NOW + 2 * DAY] };

function payloadOf(notes, now = NOW) {
  const store = new QuotaStore();
  for (const n of notes) store.note(headers(n.org, n.windows || WEEK, n.workspace), { status: 200, now: n.at || NOW - 60, account: n.label || null });
  return pageQuotaPayload(store.snapshotAll(now), store.snapshot(now));
}

const rowsOf = (notes, { accounts = ACCOUNTS, seats = [], now = NOW } = {}) =>
  subscriptionRows({ accounts, readings: payloadOf(notes, now), seats, now: now * 1000 });

const rowWith = (rows, label) => rows.find((r) => r.labels.includes(label));
const seat = (name, account, type = 'claude') => ({ name, type, account });

test('one row, as literals', () => {
  assert.deepStrictEqual(rowsOf([{ label: 'blue', org: 'org-a' }], { accounts: [{ label: 'blue' }], seats: [seat('s1', 'blue')] }), [{
    labels: ['blue'],
    windows: [
      { window: '7d', unknown: false, usedPct: 42, status: 'allowed', reset: NOW + DAY },
      { window: '7d_oi', unknown: false, usedPct: 10, status: 'allowed', reset: NOW + 2 * DAY },
    ],
    ageS: 60,
    seats: ['s1'],
    moreSeats: 0,
  }]);
});

test('two labels of one subscription are one row, read from the newer reading', () => {
  const rows = rowsOf([
    { label: 'blue', org: 'org-a', at: NOW - 50, windows: { '7d': [0.6, NOW + DAY] } },
    { label: 'green', org: 'org-a', at: NOW - 500, windows: { '7d': [0.5, NOW + DAY] } },
  ]);
  assert.deepStrictEqual(rows.map((r) => r.labels), [['default'], ['blue', 'green']]);
  assert.deepStrictEqual([rows[1].windows[0].usedPct, rows[1].ageS], [60, 50]);
});

test('a reading stored under an id key, or under default, joins the label of the same subscription', () => {
  const byId = rowsOf([
    { label: 'blue', org: 'org-a', at: NOW - 500, windows: { '7d': [0.5, NOW + DAY] } },
    { org: 'org-a', at: NOW - 50, windows: { '7d': [0.6, NOW + DAY] } },
  ]);
  assert.deepStrictEqual(byId.map((r) => [r.labels, r.windows[0].usedPct]), [[['default'], undefined], [['blue'], 60], [['green'], undefined]]);
  const byDefault = rowsOf([{ label: 'blue', org: 'org-a' }, { label: 'default', org: 'org-a' }]);
  assert.deepStrictEqual(byDefault.map((r) => r.labels), [['default', 'blue'], ['green']]);
});

test('a reading past its reset is unknown and carries no percentage; the window still open keeps its number', () => {
  const [, row] = rowsOf([{ label: 'blue', org: 'org-a', at: NOW - DAY, windows: { '7d': [0.42, NOW - 1], '7d_oi': [0.1, NOW + DAY] } }]);
  assert.deepStrictEqual(row.windows, [
    { window: '7d', unknown: true, reset: NOW - 1 },
    { window: '7d_oi', unknown: false, usedPct: 10, status: 'allowed', reset: NOW + DAY },
  ]);
  assert.deepStrictEqual(subscriptionView(row).meters[0], { name: 'week (all models)', pct: null, text: 'unknown: no reading since the reset' });
});

test('a reading three days old inside its window keeps its number and its age', () => {
  const [, row] = rowsOf([{ label: 'blue', org: 'org-a', at: NOW - 3 * DAY }]);
  assert.deepStrictEqual([row.windows[0].unknown, row.windows[0].usedPct, row.ageS], [false, 42, 3 * DAY]);
  assert.strictEqual(subscriptionView(row).read, 'read 3d ago');
});

test('an account without a reading is its own row, unknown and without a percentage', () => {
  const rows = rowsOf([{ label: 'blue', org: 'org-a' }]);
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rowWith(rows, 'green'), {
    labels: ['green'], windows: [{ window: '7d', unknown: true, reset: null }], ageS: null, seats: [], moreSeats: 0,
  });
  assert.deepStrictEqual(subscriptionView(rowWith(rows, 'green')), {
    labels: ['green'], meters: [], read: 'no reading yet', seats: 'no seats in this workspace',
  });
  assert.strictEqual(subscriptionRows({ accounts: ACCOUNTS, readings: null, seats: [], now: NOW * 1000 }).length, 3);
});

test('a reading without the family week gives one meter; the 5h window shows only when held; overage never does', () => {
  const windows = { '7d': [0.42, NOW + DAY] };
  const meters = (extra) => rowsOf([{ label: 'blue', org: 'org-a', windows: { ...windows, ...extra } }])[1].windows.map((w) => w.window);
  assert.deepStrictEqual(meters({}), ['7d']);
  assert.deepStrictEqual(meters({ overage: [0.2, NOW + DAY] }), ['7d']);
  assert.deepStrictEqual(meters({ '5h': [0.2, NOW + HOUR] }), ['5h', '7d']);
});

test('seats are grouped across two labels of one subscription, Claude seats only, sorted', () => {
  const rows = rowsOf([{ label: 'blue', org: 'org-a' }, { label: 'green', org: 'org-a' }], {
    seats: [seat('w2', 'green'), seat('w1', 'blue'), seat('d1'), seat('cx', 'blue', 'codex'), seat('sh', 'default', 'bash')],
  });
  assert.deepStrictEqual(rows.map((r) => [r.labels, r.seats]), [[['default'], ['d1']], [['blue', 'green'], ['w1', 'w2']]]);
});

test('eight seat names are shown and the rest are counted', () => {
  const [row] = rowsOf([], { seats: Array.from({ length: 11 }, (_, i) => seat(`s${String(i).padStart(2, '0')}`, 'default')) });
  assert.deepStrictEqual([row.seats.length, row.seats[7], row.moreSeats], [8, 's07', 3]);
  assert.match(subscriptionView(row).seats, /^seats in this workspace: s00, .*s07, \+3 more$/);
});

test('readings without an org id are not merged', () => {
  const rows = rowsOf([{ label: 'blue' }, { label: 'green' }, { label: 'default' }]);
  assert.deepStrictEqual(rows.map((r) => r.labels), [['default'], ['blue'], ['green']]);
});

test('a login that is not registered keeps its own row, with its seats', () => {
  const rows = rowsOf([{ label: 'elsewhere', org: 'org-z' }], { accounts: [{ label: 'default' }], seats: [seat('w', 'elsewhere')] });
  assert.deepStrictEqual(rows.map((r) => [r.labels, r.seats, r.ageS]), [[['default'], [], null], [[], ['w'], 60]]);
  assert.deepStrictEqual(subscriptionView(rows[1]).labels, ['not a registered account']);
});

test('a row with no account, no seats and only unknown windows is not listed', () => {
  const rows = rowsOf([
    { label: 'gone', org: 'org-z', windows: { '7d': [0.4, NOW - 1] } },
    { label: 'live', org: 'org-y' },
    { label: 'seated', org: 'org-x', windows: { '7d': [0.4, NOW - 1] } },
  ], { accounts: [{ label: 'default' }], seats: [seat('w', 'seated')] });
  assert.deepStrictEqual(rows.map((r) => [r.labels, r.seats, r.windows[0].unknown]), [
    [['default'], [], true], [[], [], false], [[], ['w'], true],
  ]);
});

test('the payload a page gets holds no org id and no workspace id, also where the id was the key', () => {
  const payload = payloadOf([
    { label: 'blue', org: 'org-a', workspace: 'ws-a' },
    { org: 'org-a', workspace: 'ws-a' },
    { org: 'org-b', workspace: 'ws-b' },
  ]);
  assert.deepStrictEqual(payload.accounts.map((r) => r.account), ['blue', 'unlabelled 1', 'unlabelled 2']);
  assert.deepStrictEqual(payload.groups, { blue: 1, 'unlabelled 1': 1, 'unlabelled 2': 2 });
  assert.strictEqual(payload.latest.windows['7d'].used_pct, 42, 'ENTER: the numbers are still there');
  assert.doesNotMatch(JSON.stringify(payload), /org-a|org-b|ws-a|ws-b|org_id|workspace_id/);
});

test('groupLabelsByOrg: one integer per subscription, a reading without an id alone', () => {
  assert.deepStrictEqual(groupLabelsByOrg([
    { account: 'a', org_id: 'org-a' }, { account: 'b', org_id: 'org-b' }, { account: 'c', org_id: 'org-a' },
    { account: 'd', org_id: null }, { account: 'e', org_id: '' }, null,
  ]), { a: 1, b: 2, c: 1, d: 3, e: 4 });
});

function fakeDoc() {
  return {
    createElement: (tag) => {
      let text = '';
      return {
        tag, className: '', children: [],
        get textContent() { return text; },
        set textContent(v) { text = v; this.children = []; },
        appendChild(c) { this.children.push(c); return c; },
      };
    },
  };
}
const textOf = (n) => [n.textContent, ...n.children.map(textOf)].filter(Boolean).join('|');

test('a drawn row names the reset in local time and sets every text as text', () => {
  const reset = new Date(2026, 11, 29, 14, 5).getTime() / 1000;
  const doc = fakeDoc();
  const row = buildSubscriptionRow(doc, subscriptionView({
    labels: ['<b>blue</b>'], windows: [{ window: '7d', unknown: false, usedPct: 42.4, status: 'allowed', reset }], ageS: 7200, seats: ['s1'], moreSeats: 0,
  }));
  assert.strictEqual(textOf(row), '<b>blue</b>|read 2h ago|week (all models)|42% used · resets Tue 14:05|seats in this workspace: s1');
  assert.strictEqual(row.children[1].children[1].tag, 'progress');
  assert.ok(!/innerHTML/.test(require('node:fs').readFileSync(require.resolve('../renderer/lib/subscription-rows.js'), 'utf8')));
});

test('the renderer feeds the list from the accounts reply, the quota broadcast and the clock', () => {
  const src = require('node:fs').readFileSync(require.resolve('../renderer/renderer.js'), 'utf8');
  const after = (head, tail) => { const i = src.indexOf(head); assert.ok(i > 0, `ENTER: ${head}`); return src.slice(i, src.indexOf(tail, i)); };
  assert.match(after('window.api.onWireQuota(', '\n});'), /prefsSubscriptions\.onQuota\(\)/);
  assert.match(after('async function refreshPrefsAccounts()', '\n}\n'), /prefsSubscriptions\.load\(null\)[\s\S]*prefsSubscriptions\.load\(accounts, seats\)/);
  assert.match(after('  tickProxyBar();', '}, 1000);'), /prefsSubscriptions\.tick\(\)/);
  assert.match(after('function acceptWireQuota(', '\n}\n'), /wireQuotaPayload = payload/);
  assert.match(require('node:fs').readFileSync(require.resolve('../renderer/index.html'), 'utf8'), /id="prefs-subscriptions-list"/);
});

function list({ shown = true, sessions = async () => [] } = {}) {
  const doc = fakeDoc();
  const w = { el: doc.createElement('div'), clock: NOW * 1000, payload: payloadOf([{ label: 'blue', org: 'org-a' }]), shown, sessions, reads: 0 };
  w.subs = createSubscriptionList({
    doc, el: w.el, getReadings: () => w.payload, isShown: () => w.shown, now: () => w.clock,
    listSessions: () => { w.reads += 1; return w.sessions(); },
  });
  return w;
}

test('the list repaints on a new reading and when a reset passes with no reading', () => {
  const w = list();
  w.subs.load([{ label: 'blue' }], []);
  assert.match(textOf(w.el), /42% used/);
  w.payload = payloadOf([{ label: 'blue', org: 'org-a', windows: { '7d': [0.55, NOW + DAY] } }]);
  w.subs.onQuota();
  assert.match(textOf(w.el), /55% used/);
  w.clock += 2 * DAY * 1000;
  w.subs.tick();
  assert.match(textOf(w.el), /unknown: no reading since the reset/);
  assert.doesNotMatch(textOf(w.el), /55%/);
  w.subs.load(null);
  assert.strictEqual(w.el.children.length, 0);
});

test('a new reading re-reads the seats at most every five seconds, one read at a time; a hidden dialog reads nothing', async () => {
  const w = list({ sessions: async () => [seat('late', 'blue')] });
  w.subs.load([{ label: 'blue' }], []);
  w.subs.onQuota();
  assert.strictEqual(w.subs.tick(), null);
  w.clock += 5000;
  const read = w.subs.tick();
  w.subs.onQuota();
  w.clock += 5000;
  assert.strictEqual(w.subs.tick(), null, 'the first read is still out');
  await read;
  assert.strictEqual(w.reads, 1);
  assert.match(textOf(w.el), /seats in this workspace: late/);
  w.shown = false;
  assert.strictEqual(w.subs.tick(), null);
  assert.strictEqual(w.reads, 1);
});

test('a failed seat read keeps the seats shown and is tried again; a reload during a read wins', async () => {
  const w = list({ sessions: async () => { throw new Error('gone'); } });
  w.subs.load([{ label: 'blue' }], null);
  assert.match(textOf(w.el), /seats could not be read/);
  w.subs.load([{ label: 'blue' }], [seat('kept', 'blue')]);
  w.subs.onQuota();
  w.clock += 5000;
  await w.subs.tick();
  assert.match(textOf(w.el), /: kept/);
  w.sessions = async () => [seat('old', 'blue')];
  w.clock += 5000;
  const read = w.subs.tick();
  w.subs.load([{ label: 'blue' }], [seat('new', 'blue')]);
  await read;
  assert.strictEqual(w.reads, 2, 'ENTER: the failed read was tried again');
  assert.match(textOf(w.el), /: new/);
});

test('a seat reply that is not a list is a failed read and is tried again', async () => {
  const w = list({ sessions: async () => ({ error: 'no' }) });
  w.subs.load([{ label: 'blue' }], null);
  w.clock += 5000;
  await w.subs.tick();
  assert.match(textOf(w.el), /seats could not be read/);
  w.sessions = async () => [seat('back', 'blue')];
  w.clock += 5000;
  await w.subs.tick();
  assert.strictEqual(w.reads, 2);
  assert.match(textOf(w.el), /: back/);
});

test('an unread seat list drops no row', () => {
  const readings = { accounts: [{ account: 'unlabelled 1', as_of: NOW, windows: { '7d': { used_pct: 5, reset: NOW - 10 } } }], groups: {} };
  assert.strictEqual(subscriptionRows({ accounts: [], readings, seats: [], now: NOW * 1000 }).length, 0, 'ENTER: a read list drops it');
  assert.strictEqual(subscriptionRows({ accounts: [], readings, seats: null, now: NOW * 1000 }).length, 1);
});
