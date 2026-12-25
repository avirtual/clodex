'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { mk } = require('./lib/session-fixtures');
const { parseIntent } = require('../intent-scanner');
const { registerIpcHandlers } = require('../ipc-handlers');

function freshStore(t, entries = []) {
  const userData = mkTmpRoot('asks-ud-');
  const registryDir = mkTmpRoot('asks-reg-');
  t.after(() => {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(userData, 'notifications.json'), JSON.stringify(entries, null, 2));
  return initStores(userData, { log: console, registryDir,
    resourcesDir: path.join(registryDir, '__no_seed__'),
    skillsResourcesDir: path.join(registryDir, '__no_seed_skills__'),
    envDefaultsFile: path.join(registryDir, '__no_env_defaults__.json') }).notifications;
}

const ask = (id, over = {}) => ({
  id, from: 'shop-hand', workspaceId: null, body: `question ${id}\nmore`, createdAt: 1000, readAt: null, ask: true,
  raisedBy: { seat: 'shop-hand', team: 'shop', teamRoot: '/p/shop', born: 111 }, ...over,
});
const SEAT = { kind: 'seat', seat: 'shop-hand', team: 'shop' };

test('store: a seat close records state, actor, capped one-line reason and a history event; nothing is deleted', (t) => {
  const store = freshStore(t, [ask('a1')]);
  const events = [];
  store.onChange((p) => events.push(p.kind));
  const r = store.close('a1', { state: 'withdrawn', by: SEAT, reason: `moot now\nsecond line ${'x'.repeat(10)}`, at: 5000 });
  assert.strictEqual(r.ok, true);
  const rec = store.list().find((n) => n.id === 'a1');
  assert.deepStrictEqual(rec, {
    ...ask('a1'), closedAt: 5000, closedState: 'withdrawn', closedBy: SEAT, closedReason: 'moot now',
    history: [{ event: 'close', at: 5000, state: 'withdrawn', by: SEAT, reason: 'moot now' }],
  });
  assert.deepStrictEqual(events, ['closed']);
  const long = store.close('a1', { state: 'withdrawn', by: SEAT, reason: 'y'.repeat(500) });
  assert.strictEqual(long.already, true);
});

test('store: a long reason is capped at 200 characters', (t) => {
  const store = freshStore(t, [ask('a1')]);
  store.close('a1', { state: 'superseded', by: SEAT, reason: 'y'.repeat(500), at: 1 });
  assert.strictEqual(store.list()[0].closedReason, 'y'.repeat(200));
});

test('store: closing twice is idempotent — the first closure stands and no second event is written', (t) => {
  const store = freshStore(t, [ask('a1')]);
  store.close('a1', { state: 'withdrawn', by: SEAT, reason: 'first', at: 10 });
  const before = JSON.stringify(store.list());
  const again = store.close('a1', { state: 'superseded', by: SEAT, reason: 'second', at: 20 });
  assert.deepStrictEqual([again.ok, again.already], [true, true]);
  assert.strictEqual(JSON.stringify(store.list()), before);
});

test('store: reopen clears the closure, keeps history, and a close older than the reopen is refused', (t) => {
  const store = freshStore(t, [ask('a1')]);
  store.close('a1', { state: 'withdrawn', by: SEAT, reason: 'moot', at: 10 });
  const re = store.reopen('a1', { at: 50 });
  assert.strictEqual(re.ok, true);
  const rec = store.list()[0];
  assert.strictEqual(rec.closedAt, undefined);
  assert.deepStrictEqual(rec.history.map((e) => [e.event, e.at]), [['close', 10], ['reopen', 50]]);
  const late = store.close('a1', { state: 'superseded', by: SEAT, reason: 'late', at: 40 });
  assert.deepStrictEqual([late.ok, late.code], [false, 'reopened']);
  assert.strictEqual(store.list()[0].closedAt, undefined);
  const fresh = store.close('a1', { state: 'superseded', by: SEAT, reason: 'now', at: 60 });
  assert.strictEqual(fresh.ok, true);
  assert.strictEqual(store.list()[0].closedState, 'superseded');
});

test('store: a seat actor can never set answered or handled; the operator can handle, independent of read status', (t) => {
  const store = freshStore(t, [ask('a1')]);
  for (const state of ['answered', 'handled']) {
    assert.deepStrictEqual(store.close('a1', { state, by: SEAT, reason: 'x' }), { ok: false, code: 'operator-only' });
  }
  assert.deepStrictEqual(store.close('a1', { state: 'bogus', by: SEAT }), { ok: false, code: 'bad-state' });
  const h = store.handled('a1', 'done in person');
  assert.strictEqual(h.ok, true);
  const rec = store.list()[0];
  assert.deepStrictEqual([rec.closedState, rec.closedBy, rec.closedReason, rec.readAt], ['handled', { kind: 'operator' }, 'done in person', null]);
});

test('store: an inbox reply closes an ask as answered by the operator; a plain note gets no closure', (t) => {
  const plain = { id: 'p1', from: 'x', workspaceId: null, body: 'b', createdAt: 1, readAt: null };
  const store = freshStore(t, [ask('a1'), plain]);
  store.markReplied('a1', 'go ahead');
  store.markReplied('p1', 'ok');
  const [a, p] = store.list();
  assert.deepStrictEqual([a.closedState, a.closedBy, a.closedAt === a.repliedAt], ['answered', { kind: 'operator' }, true]);
  assert.strictEqual(p.closedAt, undefined);
  assert.strictEqual(p.history, undefined);
});

test('store: add keeps ask and the raiser identity, and a plain add carries neither', (t) => {
  const store = freshStore(t);
  const q = store.add({ from: 's', body: 'q?', ask: true, raisedBy: { seat: 's', team: 'shop', teamRoot: '/p', born: 7, lead: true } });
  const p = store.add({ from: 's', body: 'fyi' });
  assert.deepStrictEqual([q.ask, q.raisedBy], [true, { seat: 's', team: 'shop', teamRoot: '/p', born: 7 }]);
  assert.deepStrictEqual(['ask' in p, 'raisedBy' in p], [false, false]);
});

test('parse: ask, list and resolve forms of shout', () => {
  assert.deepStrictEqual(parseIntent('[agent:shout ask] which db?'), { type: 'shout', sub: 'ask', body: 'which db?' });
  assert.deepStrictEqual(parseIntent('[agent:shout list]'), { type: 'shout', sub: 'list', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:shout resolve ab12cd superseded] t9 covers it'),
    { type: 'shout', sub: 'resolve', id: 'ab12cd', state: 'superseded', body: 't9 covers it' });
  assert.deepStrictEqual(parseIntent('[agent:shout] plain'), { type: 'shout', body: 'plain' });
});

const TEAMS = {
  shop: { name: 'shop', root: '/p/shop', lead: 'shop-lead' },
  other: { name: 'other', root: '/p/other', lead: 'other-lead' },
};

function rig(t, entries) {
  const store = freshStore(t, entries);
  const m = mk({ getNotifications: () => store, log: { info() {}, warn() {}, error() {}, debug() {} } });
  m._teamOfOrNull = (s) => TEAMS[s.team] || null;
  const replies = [];
  const acks = [];
  m._injectText = (s, text) => replies.push([s.name, text]);
  m._injectTextPassive = (s, text) => acks.push([s.name, text]);
  m._broadcast = () => {};
  return { m, store, replies, acks };
}

const seat = (name, team, createdAt) => ({ name, team, createdAt, agentType: 'claude' });
const resolve = (id, state, body) => ({ type: 'shout', sub: 'resolve', id, state, body });

test('intent: shout ask stores a question with the raiser identity and acknowledges it with the id', (t) => {
  const { m, store, acks } = rig(t, []);
  m._handleShoutIntent(seat('shop-hand', 'shop', 111), 'which db?', { ask: true });
  const [rec] = store.list();
  assert.deepStrictEqual([rec.ask, rec.raisedBy], [true, { seat: 'shop-hand', team: 'shop', teamRoot: '/p/shop', born: 111 }]);
  assert.strictEqual(acks.length, 1);
  assert.ok(acks[0][1].startsWith(`[agent:shout] question ${rec.id} raised`), acks[0][1]);
});

test('intent: resolve permission cases', async (t) => {
  const cases = [
    ['the raiser (same seat, team and born)', seat('shop-hand', 'shop', 111), 'withdrawn', true, undefined],
    ['the lead of the raiser\'s team, marked on-behalf', seat('shop-lead', 'shop', 5), 'superseded', true, true],
    ['a seat of another team', seat('other-hand', 'other', 111), 'withdrawn', false],
    ['the lead of another team', seat('other-lead', 'other', 5), 'withdrawn', false],
    ['a same-named seat of another team', seat('shop-hand', 'other', 111), 'withdrawn', false],
    ['a re-created seat of the same name (new born)', seat('shop-hand', 'shop', 999), 'withdrawn', false],
    ['the raiser setting answered', seat('shop-hand', 'shop', 111), 'answered', false],
    ['the raiser setting handled', seat('shop-hand', 'shop', 111), 'handled', false],
  ];
  for (const [label, who, state, allowed, onBehalf] of cases) {
    const { m, store, replies } = rig(t, [ask('a1')]);
    m._handleShoutResolve(who, resolve('a1', state, 'no longer needed'));
    const rec = store.list()[0];
    assert.strictEqual(rec.closedAt != null, allowed, `${label}: ${replies.at(-1) && replies.at(-1)[1]}`);
    assert.strictEqual(replies.length, 1, label);
    if (allowed) {
      assert.strictEqual(rec.closedBy.onBehalf, onBehalf, label);
      assert.strictEqual(rec.closedBy.seat, who.name, label);
      assert.match(replies[0][1], /closed as/, label);
    } else {
      assert.match(replies[0][1], /refused/, label);
    }
  }
});

test('intent: resolve refuses an empty reason and a plain note', (t) => {
  const plain = { id: 'p1', from: 'shop-hand', workspaceId: null, body: 'b', createdAt: 1, readAt: null };
  const { m, store, replies } = rig(t, [ask('a1'), plain]);
  m._handleShoutResolve(seat('shop-hand', 'shop', 111), resolve('a1', 'withdrawn', '  '));
  m._handleShoutResolve(seat('shop-hand', 'shop', 111), resolve('p1', 'withdrawn', 'why'));
  assert.ok(store.list().every((n) => n.closedAt == null));
  assert.deepStrictEqual(replies.map(([, r]) => /refused/.test(r)), [true, true]);
  assert.match(replies[1][1], /resolve p1 refused — that is a plain note: a plain note is never open and needs no closing$/);
});

test('intent: list shows the caller\'s own open asks; the lead sees its team\'s', (t) => {
  const entries = [
    ask('a1', { createdAt: Date.now() - 3600e3 }),
    ask('a2', { raisedBy: { seat: 'shop-rev', team: 'shop', teamRoot: '/p/shop', born: 3 } }),
    ask('a3', { closedAt: 5, closedState: 'withdrawn' }),
    ask('a4', { raisedBy: { seat: 'other-hand', team: 'other', teamRoot: '/p/other', born: 111 } }),
  ];
  const { m, replies } = rig(t, entries);
  m._handleShoutList(seat('shop-hand', 'shop', 111));
  m._handleShoutList(seat('shop-lead', 'shop', 5));
  m._handleShoutList(seat('other-lead', 'other', 1));
  m._handleShoutList(seat('lonely', null, 1));
  const ids = replies.map(([, r]) => (r.match(/^- (\w+)/gm) || []).map((l) => l.slice(2)));
  assert.deepStrictEqual(ids, [['a1'], ['a1', 'a2'], ['a4'], []]);
  assert.match(replies[0][1], /^\[agent:shout\] 1 open question:\n- a1 1h shop-hand: question a1/);
  assert.strictEqual(replies[3][1], '[agent:shout] no open questions');
});

test('ipc: handled and reopen are reachable from the desktop and from a connection that can type into seats only', (t) => {
  for (const [surface, terminalWrite] of [['web', undefined], ['web', false], ['phone', false], [undefined, undefined]]) {
    const store = freshStore(t, [ask('a1')]);
    const handlers = new Map();
    registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: { info() {}, warn() {}, error() {} },
      notifications: store, surfaceOfSender: () => surface, terminalWriteOfSender: () => terminalWrite });
    const refusal = { ok: false, error: 'a note cannot be closed or reopened from this connection' };
    assert.deepStrictEqual(handlers.get('notifications:handled')({}, 'a1', 'x'), refusal, String(surface));
    assert.deepStrictEqual(handlers.get('notifications:reopen')({}, 'a1'), refusal, String(surface));
    assert.strictEqual(store.list()[0].closedAt, undefined);
  }
  const store = freshStore(t, [ask('a1')]);
  const handlers = new Map();
  registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: { info() {}, warn() {}, error() {} },
    notifications: store, surfaceOfSender: () => 'desktop' });
  assert.strictEqual(handlers.get('notifications:handled')({}, 'a1', 'did it').ok, true);
  assert.strictEqual(store.list()[0].closedState, 'handled');
  assert.strictEqual(handlers.get('notifications:reopen')({}, 'a1').ok, true);
  assert.strictEqual(store.list()[0].closedAt, undefined);
});

test('intent: a lead re-created under the raiser\'s name closes it on the operator\'s behalf, not as the raiser', (t) => {
  const { m, store } = rig(t, [ask('a1', { raisedBy: { seat: 'shop-lead', team: 'shop', teamRoot: '/p/shop', born: 5 } })]);
  m._handleShoutResolve(seat('shop-lead', 'shop', 6), resolve('a1', 'withdrawn', 'moot'));
  assert.deepStrictEqual(store.list()[0].closedBy, { kind: 'seat', seat: 'shop-lead', team: 'shop', onBehalf: true });
});

function boxRig(t) {
  const store = freshStore(t, []);
  const m = mk({ getNotifications: () => store, getPeerManager: () => null, loadManifest: (n) => { if (!TEAMS[n]) throw new Error(`no team ${n}`); return TEAMS[n]; }, log: { info() {}, warn() {}, error() {}, debug() {} } });
  m._teamOfOrNull = (s) => TEAMS[s.team] || null;
  const replies = [];
  m._injectText = (s, text) => replies.push([s.name, text]);
  m._injectTextPassive = () => {};
  m._raiseNote = () => {};
  m._broadcast = () => {};
  return { m, store, replies };
}

test('box claim: a box seat\'s question arrives as a question whose raiser is the team\'s box (its team read by _teamByName), closable by that team\'s lead only', (t) => {
  const { m, store, replies } = boxRig(t);
  m._deliverClaimedInbox('team-shop', [
    { id: 'b1', from: 'shop-hand', body: 'which db?', createdAt: 1, readAt: null, ask: true, raisedBy: { seat: 'shop-hand', team: 'shop', teamRoot: '/box/shop', born: 42 } },
    { id: 'b2', from: 'shop-hand', body: 'fyi', createdAt: 2, readAt: null },
  ]);
  const [q, plain] = store.list();
  assert.deepStrictEqual([q.from, q.ask, q.raisedBy], ['shop-hand@team-shop', true, { seat: 'team-shop', team: 'shop', teamRoot: '/p/shop', born: null }]);
  assert.deepStrictEqual(['ask' in plain, 'raisedBy' in plain], [false, false]);
  m._handleShoutResolve(seat('shop-hand', 'shop', 42), resolve(q.id, 'withdrawn', 'moot'));
  m._handleShoutResolve(seat('other-lead', 'other', 5), resolve(q.id, 'withdrawn', 'moot'));
  assert.strictEqual(store.list()[0].closedAt, undefined, replies.map(([, r]) => r).join('\n'));
  m._handleShoutResolve(seat('shop-lead', 'shop', 5), resolve(q.id, 'superseded', 't9 covers it'));
  assert.deepStrictEqual(store.list()[0].closedBy, { kind: 'seat', seat: 'shop-lead', team: 'shop', onBehalf: true });
});

test('box claim: a question from a box no team owns arrives as a question that only the operator can close', (t) => {
  const { m, store } = boxRig(t);
  m._deliverClaimedInbox('sandbox', [{ id: 'b1', from: 'hand', body: 'which?', createdAt: 1, readAt: null, ask: true }]);
  const [q] = store.list();
  assert.deepStrictEqual([q.ask, q.raisedBy], [true, { seat: 'sandbox', team: null, teamRoot: null, born: null }]);
  m._handleShoutResolve(seat('shop-lead', 'shop', 5), resolve(q.id, 'withdrawn', 'moot'));
  assert.strictEqual(store.list()[0].closedAt, undefined);
});
