'use strict';

process.env.TZ = 'UTC';

const { test } = require('node:test');
const assert = require('node:assert');
const { QuotaStore, quotaCrossings } = require('../wire/quota');
const { createSessionManager } = require('../session-manager');

const R1 = 1893524400;
const R2 = 1893542400;

const snap = (util, { status = 'allowed', winStatus = 'allowed', reset = R1 } = {}) => ({
  status,
  representative_window: '5h',
  windows: { '5h': { window: '5h', utilization: util, status: winStatus, reset } },
});

for (const [name, prev, next, want] of [
  ['60 → 85', snap(0.60), snap(0.85), [{ window: '5h', threshold: 80 }]],
  ['85 → 96', snap(0.85), snap(0.96), [{ window: '5h', threshold: 95 }]],
  ['60 → 100', snap(0.60), snap(1.0), [{ window: '5h', threshold: 80 }, { window: '5h', threshold: 95 }, { window: '5h', threshold: 100 }]],
  ['96 → 96', snap(0.96), snap(0.96), []],
  ['top-level rejected at 40%', snap(0.30), snap(0.40, { status: 'rejected' }), [{ window: '5h', threshold: 100 }]],
  ['window rejected at 40%', snap(0.30), snap(0.40, { winStatus: 'rejected' }), [{ window: '5h', threshold: 100 }]],
  ['99 → 20 on a new reset', snap(0.99), snap(0.20, { reset: R2 }), []],
  ['20 → 85 after the reset', snap(0.20, { reset: R2 }), snap(0.85, { reset: R2 }), [{ window: '5h', threshold: 80 }]],
  ['nothing before → 85', null, snap(0.85), [{ window: '5h', threshold: 80 }]],
]) {
  test(`quotaCrossings: ${name}`, () => {
    assert.deepStrictEqual(quotaCrossings(prev, next), want);
  });
}

test('quotaCrossings: a window with no utilization (a disabled overage at rejected) never crosses', () => {
  const next = snap(0.30);
  next.windows.overage = { window: 'overage', utilization: null, status: 'rejected', reset: null };
  assert.deepStrictEqual(quotaCrossings(snap(0.30), next), []);
});

const ACCT = 'opsguru';
const hdrs = (u5, reset = R1) => ({
  'anthropic-ratelimit-unified-status': 'allowed',
  'anthropic-ratelimit-unified-representative-claim': 'five_hour',
  'anthropic-ratelimit-unified-5h-utilization': String(u5),
  'anthropic-ratelimit-unified-5h-reset': String(reset),
  'anthropic-ratelimit-unified-5h-status': 'allowed',
});

test('the store dedupes a crossing per (window, threshold, reset) and re-arms on a new reset', () => {
  const store = new QuotaStore();
  const take = (u, reset, at) => {
    store.note(hdrs(u, reset), { status: 200, now: at, account: ACCT });
    return store.takeCrossings().map((c) => `${c.window}:${c.threshold}`);
  };
  assert.deepStrictEqual(take(0.60, R1, R1 - 9000), []);
  assert.deepStrictEqual(take(0.85, R1, R1 - 8000), ['5h:80']);
  assert.deepStrictEqual(take(0.79, R1, R1 - 7000), []);
  assert.deepStrictEqual(take(0.81, R1, R1 - 6000), [], 'a dip and re-cross in the same window is not news');
  assert.deepStrictEqual(take(0.20, R2, R1 + 10), []);
  assert.deepStrictEqual(take(0.85, R2, R1 + 20), ['5h:80'], 'a new reset notifies again');
});

function mkHost() {
  const notes = [];
  const dms = [];
  const logs = [];
  const root = '/proj';
  const team = { name: 'team', root, lead: 'lead', roles: {} };
  const SessionManager = createSessionManager({
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => [], get: () => null }),
    getNotifications: () => ({ add: (n) => { notes.push(n); return n; } }),
    resolveTeam: (cwd) => {
      if (cwd && cwd.startsWith('/codexteam')) return { name: 'codexteam', root: '/codexteam', lead: 'codex-lead', roles: {} };
      return cwd && cwd.startsWith(root) ? team : null;
    },
    log: { info: () => {}, warn: (_tag, line) => { logs.push(line); }, error: () => {}, debug: () => {} },
  });
  const m = new SessionManager();
  m._broadcast = () => {};
  m._shadowLog = (e) => { throw new Error(`unexpected shadow log: ${JSON.stringify(e)}`); };
  m._deliverMessage = (to, from, body, kind) => { dms.push({ to, from, body, kind }); };
  for (const name of ['lead', 'team-hand-1', 'other']) {
    m.sessions.set(name, { name, agentType: 'claude', cwd: name === 'other' ? '/elsewhere' : `${root}/x` });
  }
  m.sessions.set('team-codex-1', { name: 'team-codex-1', agentType: 'codex', cwd: `${root}/y` });
  m.sessions.set('codex-lead', { name: 'codex-lead', agentType: 'codex', cwd: '/codexteam/z' });
  m.accountFor = (name) => (name === 'other' ? 'personal' : ACCT);
  m._accountForWireAgent = () => ACCT;
  const noteCrossings = m._noteQuotaCrossings.bind(m);
  m._noteQuotaCrossings = (crossings, nowMs = (R1 - 7800) * 1000) => noteCrossings(crossings, nowMs);
  const store = new QuotaStore();
  const respond = (u5, status = 200) => m._noteQuotaResponse(store, {
    agent: 'team-hand-1', status, headers: status === 429 ? {} : hdrs(u5),
  });
  return { m, store, notes, dms, logs, respond };
}

test('host: one inbox note per crossing with the literal body head, none on a 429 or a repeat', () => {
  const h = mkHost();
  h.respond(0.60);
  assert.deepStrictEqual(h.notes, [], 'ENTER: 60% is below every threshold');
  h.respond(0.85);
  assert.strictEqual(h.notes.length, 1);
  assert.deepStrictEqual([h.notes[0].from, h.notes[0].author, h.notes[0].kind], ['Clodex (app)', 'host', 'quota']);
  assert.ok(h.notes[0].body.startsWith('Claude plan (account opsguru): 5-hour window at 85% — resets 19:00 (in '), h.notes[0].body);
  assert.ok(h.notes[0].body.endsWith('Seats on this account: lead, team-hand-1.'), h.notes[0].body);
  h.respond(0.85);
  h.respond(null, 429);
  assert.strictEqual(h.notes.length, 1);
  assert.deepStrictEqual(h.dms, [], 'no lead dm below exhaustion');
});

test('host: the quota notice to a lead is delivered unquoted on a host with a seat named clodex', () => {
  const h = mkHost();
  const texts = [];
  h.m.sessions.set('clodex', { name: 'clodex', agentType: 'claude', type: 'claude' });
  h.m._deliverMessage = (to, from, body, kind) => { texts.push(h.m._buildDeliveryText(h.m.sessions.get(to), from, body, kind)); };
  h.m._dmLeadsQuotaExhausted({ account: ACCT, reset: R1 }, [h.m.sessions.get('lead')], '5-hour window', '19:00');
  assert.strictEqual(texts.length, 1, 'ENTER: the lead got the notice');
  assert.match(texts[0], /^\[agent:from team\] \[quota\] account opsguru: /);
  assert.ok(!texts[0].includes('│'), texts[0]);
});

test('host: exhaustion notes and dms each lead once per (subscription, reset), naming the seats', () => {
  const h = mkHost();
  h.respond(0.60);
  h.respond(1.0);
  assert.deepStrictEqual(h.notes.map((n) => n.body.slice(0, 60)), [
    'Claude plan (account opsguru): 5-hour window at 100% — reset',
    'Claude plan (account opsguru): 5-hour window at 100% — reset',
    'Claude plan (account opsguru): 5-hour window EXHAUSTED — res',
  ]);
  assert.match(h.notes[2].body, /Seats on this account will fail until then: lead, team-hand-1\.$/);
  assert.ok(h.notes.every((n) => !n.body.includes('codex')), 'a codex seat is not on the Claude plan');
  assert.deepStrictEqual(h.dms, [{
    to: 'lead', from: 'team', kind: 'dm',
    body: '[quota] account opsguru: 5-hour window exhausted, resets 19:00 — seats on it (lead, team-hand-1) will fail until then; move the role ([agent:team role-set <role> account:<other>]) or wait.',
  }]);
  h.respond(1.0);
  h.m._dmLeadsQuotaExhausted({ account: ACCT, reset: R1 }, h.m._quotaSeats(ACCT), '5-hour window', '19:00');
  assert.strictEqual(h.dms.length, 1);
});

test('host: a meter reset early and filled again under one reset dms the lead a second time', () => {
  const h = mkHost();
  h.respond(1.0);
  h.respond(0);
  h.respond(1.0);
  assert.deepStrictEqual(h.dms.map((d) => d.to), ['lead', 'lead']);
});

for (const [label, reset, nowIso, want] of [
  ['the same day', '2026-12-25T14:05:00Z', '2026-12-25T11:55:00Z', 'resets 14:05 (in 2h 10m)'],
  ['another day of the same year', '2026-12-28T03:00:00Z', '2026-12-25T11:55:00Z', 'resets 28 Dec 03:00 (in 2d 15h)'],
  ['a few minutes into the next day', '2026-12-26T00:05:00Z', '2026-12-25T23:55:00Z', 'resets 26 Dec 00:05 (in 10m)'],
  ['another year', '2027-01-01T03:00:00Z', '2026-12-28T03:00:00Z', 'resets 1 Jan 2027 03:00 (in 4d)'],
  ['no reset', null, '2026-12-25T11:55:00Z', 'resets ?'],
  ['a reset that is not a date', NaN, '2026-12-25T11:55:00Z', 'resets ?'],
]) {
  test(`t3218: the plan note and the lead dm date a reset on ${label}`, () => {
    const h = mkHost();
    const at = typeof reset === 'string' ? Date.parse(reset) / 1000 : reset;
    h.m._noteQuotaCrossings([{ account: ACCT, window: '7d', threshold: 100, used_pct: 100, reset: at }], Date.parse(nowIso));
    assert.deepStrictEqual(h.notes.map((n) => n.body),
      [`Claude plan (account opsguru): weekly window (all models) EXHAUSTED — ${want}. Seats on this account will fail until then: lead, team-hand-1.`]);
    assert.deepStrictEqual(h.dms.map((d) => d.body.split(' — ')[0]), [`[quota] account opsguru: weekly window (all models) exhausted, ${want.split(' (in ')[0]}`]);
  });
}

const orgHdrs = (org, u5) => ({ ...hdrs(u5), ...(org ? { 'anthropic-organization-id': org } : {}) });

test('a login moved to another subscription: its warnings start again, and the old refusal is gone', () => {
  const store = new QuotaStore();
  const take = (org, u, at) => {
    store.note(orgHdrs(org, u), { status: 200, now: at, account: ACCT });
    return store.takeCrossings().map((c) => `${c.window}:${c.threshold}`);
  };
  assert.deepStrictEqual(take('org-one', 0.96, R1 - 9000), ['5h:80', '5h:95'], 'ENTER: the first subscription warned');
  store.note({}, { status: 429, now: R1 - 8900, account: ACCT });
  assert.deepStrictEqual(take('org-one', 0.96, R1 - 8800), []);
  assert.strictEqual(store.snapshot(R1).last_429, R1 - 8900, 'ENTER: the refusal is carried within one subscription');
  assert.deepStrictEqual(take('org-two', 0.97, R1 - 8700), ['5h:80', '5h:95']);
  assert.strictEqual(store.snapshot(R1).last_429, undefined);
  assert.deepStrictEqual(take('org-two', 0.97, R1 - 8600), []);
});

test('a login moved while low: a threshold the old subscription had warned at warns again', () => {
  const store = new QuotaStore();
  const take = (org, u, at) => {
    store.note(orgHdrs(org, u), { status: 200, now: at, account: ACCT });
    return store.takeCrossings().map((c) => `${c.window}:${c.threshold}`);
  };
  assert.deepStrictEqual(take('org-one', 0.85, R1 - 9000), ['5h:80']);
  assert.deepStrictEqual(take('org-two', 0.10, R1 - 8900), []);
  assert.deepStrictEqual(take('org-two', 0.85, R1 - 8800), ['5h:80']);
});

test('a reading without an org id is no sign of a moved login', () => {
  const store = new QuotaStore();
  store.note(orgHdrs('org-one', 0.85), { status: 200, now: R1 - 9000, account: ACCT });
  store.note({}, { status: 429, now: R1 - 8900, account: ACCT });
  store.takeCrossings();
  store.note(orgHdrs(null, 0.85), { status: 200, now: R1 - 8800, account: ACCT });
  store.note(orgHdrs('org-one', 0.85), { status: 200, now: R1 - 8700, account: ACCT });
  assert.deepStrictEqual(store.takeCrossings(), []);
  assert.strictEqual(store.snapshot(R1).last_429, R1 - 8900);
});

function taker() {
  const store = new QuotaStore();
  const take = (org, u, at, reset = R1) => {
    store.note({ ...orgHdrs(org, u), 'anthropic-ratelimit-unified-5h-reset': String(reset) }, { status: 200, now: at, account: ACCT });
    return store.takeCrossings().map((c) => `${c.window}:${c.threshold}`);
  };
  return { store, take };
}

test('a flip back to a subscription already warned in this window stays silent; a reset lets it warn again', () => {
  const { take } = taker();
  assert.deepStrictEqual(take('org-one', 0.96, R1 - 9000), ['5h:80', '5h:95']);
  assert.deepStrictEqual(take('org-two', 0.97, R1 - 8900), ['5h:80', '5h:95']);
  assert.deepStrictEqual(take('org-one', 0.97, R1 - 8800), []);
  assert.deepStrictEqual(take('org-two', 0.98, R1 - 8700), []);
  assert.deepStrictEqual(take('org-one', 0.20, R1 + 10, R2), []);
  assert.deepStrictEqual(take('org-one', 0.96, R1 + 20, R2), ['5h:80', '5h:95']);
});

test('a reading without an org id between two logins does not hide the move', () => {
  const { store, take } = taker();
  assert.deepStrictEqual(take('org-one', 0.96, R1 - 9000), ['5h:80', '5h:95']);
  store.note({}, { status: 429, now: R1 - 8900, account: ACCT });
  assert.deepStrictEqual(take(null, 0.96, R1 - 8800), []);
  assert.deepStrictEqual([store.snapshot(R1).org_id, store.snapshot(R1).last_429], [null, R1 - 8900], 'ENTER: no org shown, the refusal carried');
  assert.deepStrictEqual(take('org-two', 0.97, R1 - 8700), ['5h:80', '5h:95']);
  assert.strictEqual(store.snapshot(R1).last_429, undefined);
});

test('a warning recorded before any org id was seen still counts for the subscription that shows next', () => {
  const { take } = taker();
  assert.deepStrictEqual(take(null, 0.85, R1 - 9000), ['5h:80']);
  assert.deepStrictEqual(take('org-one', 0.75, R1 - 8900), []);
  assert.deepStrictEqual(take('org-one', 0.85, R1 - 8800), []);
});

test('host: a reading with no account label is called a login that is not registered, in the note, the log and the dm (_quotaWho)', () => {
  const h = mkHost();
  h.m._accountForWireAgent = () => null;
  const respond = (org, u5) => h.m._noteQuotaResponse(h.store, { agent: 'team-hand-1', status: 200, headers: orgHdrs(org, u5) });
  respond('org-one', 0.85);
  respond('org-two', 1.0);
  assert.deepStrictEqual(h.notes.map((n) => n.body.split(' — ')[0]), [
    'Claude plan (a login that is not a registered account): 5-hour window at 85%',
    'Claude plan (a login that is not a registered account): 5-hour window at 100%',
    'Claude plan (a login that is not a registered account): 5-hour window at 100%',
    'Claude plan (a login that is not a registered account): 5-hour window EXHAUSTED',
  ]);
  assert.deepStrictEqual(h.logs, [80, 80, 95, 100].map((t) => `a login that is not a registered account: 5h crossed ${t}%`));
  h.m._dmLeadsQuotaExhausted({ account: 'org-three', unlabelled: true, reset: R1 }, [h.m.sessions.get('lead')], '5-hour window', '19:00');
  assert.ok(h.dms[0].body.startsWith('[quota] a login that is not a registered account: '), h.dms[0].body);
  assert.doesNotMatch(JSON.stringify([h.notes, h.logs, h.dms]), /org-one|org-two|org-three|unlabelled \d/);
});

test('host: two subscriptions under one label with one reset are each told to the lead; two labels of one subscription once', () => {
  const h = mkHost();
  const exhaust = (org, account) => {
    h.store.note({ ...orgHdrs(org, 1.0), 'anthropic-ratelimit-unified-5h-reset': String(R1) }, { status: 200, now: R1 - 9000, account });
    h.m._noteQuotaCrossings(h.store.takeCrossings().filter((c) => c.threshold === 100));
  };
  exhaust('org-one', ACCT);
  assert.strictEqual(h.dms.length, 1, 'ENTER: the lead was told of the first');
  exhaust('org-two', ACCT);
  assert.strictEqual(h.dms.length, 2);
  h.m._quotaSeats = () => [h.m.sessions.get('lead')];
  exhaust('org-two', 'blue');
  assert.strictEqual(h.notes.length, 3, 'ENTER: the second label crossed too');
  assert.strictEqual(h.dms.length, 2);
  assert.doesNotMatch(JSON.stringify([h.notes, h.logs, h.dms]), /org-one|org-two/);
});

for (const [name, first] of [['another label with no team seat', 'blue'], ['a reading with no account label', null]]) {
  test(`host: an exhaustion of ${name} told nobody, so the same subscription under a seated label still dms the lead`, () => {
    const h = mkHost();
    const exhaust = (account) => {
      h.store.note({ ...orgHdrs('org-one', 1.0), 'anthropic-ratelimit-unified-5h-reset': String(R1) }, { status: 200, now: R1 - 9000, account });
      h.m._noteQuotaCrossings(h.store.takeCrossings().filter((c) => c.threshold === 100));
    };
    exhaust(first);
    assert.deepStrictEqual([h.notes.length, h.dms.length], [1, 0], 'ENTER: it crossed and no lead had a seat on it');
    exhaust(ACCT);
    assert.deepStrictEqual([h.notes.length, h.dms.map((d) => d.to)], [2, ['lead']]);
  });
}

test('host: two labels of one subscription, one saw the early reset, tell the lead once in the next week', () => {
  const h = mkHost();
  h.m._quotaSeats = () => [h.m.sessions.get('lead')];
  let at = R1 - 9000;
  const read = (account, util, reset) => {
    at += 1;
    h.store.note({ ...orgHdrs('org-one', util), 'anthropic-ratelimit-unified-5h-reset': String(reset) }, { status: 200, now: at, account });
    h.m._noteQuotaCrossings(h.store.takeCrossings().filter((c) => c.threshold === 100));
  };
  for (const util of [1.0, 0, 1.0]) read(ACCT, util, R1);
  read('blue', 1.0, R1);
  const first = h.dms.length;
  assert.strictEqual(first, 2, 'ENTER: the first week told of both exhaustions');
  for (const account of [ACCT, 'blue']) { read(account, 0, R2); read(account, 1.0, R2); }
  assert.strictEqual(h.dms.length - first, 1);
});
