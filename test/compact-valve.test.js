'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { mk } = require('./lib/session-fixtures');
const { mkManager, spawn } = require('./lib/prompt-regen-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { canFireCompact, isInjectInFlight } = require('../inject-queue');
const { TranscriptSentinel } = require('../wire-intents');

const FIVE_MIN = 300_000;
const DELAY = 1500;
const TEXT = 'pick up at step 3';
const NEWER = 'pick up at step 9 instead';

function setup(t, { sentinel = null, seat = {}, rec = {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const logs = [];
  const put = (...a) => logs.push(a.join(' '));
  const reminders = [];
  const m = mk({
    log: { info: put, warn: put, error: put, debug: put },
    registry: { unregister: () => {} },
    cleanupClaudeHook: () => {}, cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    LONG_TEXT_THRESHOLD: 1e9,
    canFireCompact, isInjectInFlight,
    getPersistence: () => ({ list: () => [], get: () => ({ name: 'a', sessionId: 'sid-1', ...rec }), setSessionId: () => {}, upsert: () => {} }),
    getRemindScheduler: () => ({ fireCompactFor: (name) => reminders.push(name) }),
  });
  const s = { name: 'a', type: 'claude', workspaceId: 'ws1', agentType: 'claude', sentinel, ...seat };
  m.sessions.set('a', s);
  const typed = [];
  m._injectText = (_s, text, opts) => typed.push([text, opts || null]);
  const refreshes = [];
  m.refreshPrompt = (name, why) => refreshes.push(why);
  const lines = [];
  m._broadcast = (_ch, msg) => lines.push(msg.body);
  const tick = (ms) => t.mock.timers.tick(ms);
  return { m, s, typed, lines, logs, reminders, refreshes, tick };
}

const COMPACT = ['/compact', { bypassHold: true }];
const TURN = (text) => [text, { bypassHold: true }];
const KEPT_LINE = 'context compact → in-flight valve released (no summary yet); the continuation (17 chars) is kept and will be delivered when the compact ends';

function released(s) {
  return {
    pending: s._compactPending || null, guard: s._compactGuard, stash: s._compactContinuation,
    compacting: s.compacting, kept: s._compactKept,
  };
}

for (const [order, start] of [
  ['the intent timer first', (h) => { h.m._handleContextIntent(h.s, 'compact', TEXT); h.tick(118); h.m._onCompactStart(h.s, 'manual'); }],
  ['the indicator timer first', (h) => { h.m._onCompactStart(h.s, 'manual'); h.tick(118); h.m._handleContextIntent(h.s, 'compact', TEXT); }],
]) {
  test(`a compact longer than five minutes delivers its continuation once, at the real end: ${order}`, (t) => {
    const h = setup(t);
    start(h);
    assert.ok(h.s.compacting && h.s._compactGuard, 'ENTER: the compact is in flight');
    h.tick(FIVE_MIN - 118);
    assert.notStrictEqual(!!h.s.compacting, !!h.s._compactGuard, 'ENTER: exactly one of the two timers fired');
    h.tick(118);
    assert.deepStrictEqual(released(h.s), { pending: null, guard: false, stash: null, compacting: null, kept: TEXT });
    assert.strictEqual(h.lines.filter((l) => l === KEPT_LINE).length, 1, h.lines.join('\n'));
    assert.strictEqual(isInjectInFlight({ pending: h.s._compactPending, guard: h.s._compactGuard, continuation: h.s._compactContinuation }), false);
    h.tick(198_000);
    assert.deepStrictEqual(h.typed, [COMPACT], 'nothing typed while the CLI still compacts');
    assert.deepStrictEqual(h.reminders, [], 'an on-compact reminder waits for the real end');

    h.m._fireCompactContinuation(h.s);
    h.tick(DELAY);
    h.m._fireCompactContinuation(h.s);
    h.tick(FIVE_MIN * 2);
    assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
    assert.deepStrictEqual(h.refreshes, ['compact', 'compact']);
    assert.strictEqual(h.s._compactKept, null);
    for (const l of [...h.logs, ...h.lines]) assert.ok(!l.includes(TEXT), l);
  });
}

test('a compact that ends inside five minutes types its continuation once and keeps nothing', (t) => {
  const h = setup(t);
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.m._onCompactStart(h.s, 'manual');
  h.tick(FIVE_MIN - 5000);
  h.m._fireCompactContinuation(h.s);
  assert.strictEqual(h.s._compactGuard, true, 'the guard is held until the text is typed');
  h.tick(FIVE_MIN * 2);
  assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
  assert.strictEqual(h.s._compactGuard, false);
  assert.strictEqual(h.s._compactKept || null, null);
  assert.ok(!h.lines.some((l) => /valve released/.test(l)));
});

for (const [kind, seat] of [['typed at once', {}], ['latched on a wire seat', { intentSource: 'wire' }]]) {
  test(`a newer compact with its own text replaces the kept one: ${kind}`, (t) => {
    const h = setup(t, { seat });
    h.m._executeCompact(h.s, '/compact', TEXT);
    h.tick(FIVE_MIN);
    assert.strictEqual(h.s._compactKept, TEXT, 'ENTER: the first text is kept');
    h.m._handleContextIntent(h.s, 'compact', NEWER);
    assert.strictEqual(h.s._compactKept, null);
    h.m._maybeFireCompactLatch(h.s);
    h.m._fireCompactContinuation(h.s);
    h.tick(DELAY);
    assert.deepStrictEqual(h.typed, [COMPACT, COMPACT, TURN(NEWER)]);
  });
}

test('an operator compact, which carries no text, leaves the kept one for its own end', (t) => {
  const h = setup(t);
  h.m._executeCompact(h.s, '/compact', TEXT);
  h.tick(FIVE_MIN);
  h.m._executeCompact(h.s, '/compact', '');
  h.tick(FIVE_MIN);
  h.m._fireCompactContinuation(h.s);
  h.tick(DELAY);
  assert.deepStrictEqual(h.typed, [COMPACT, COMPACT, TURN(TEXT)]);
});

test('a session that ends while a text is kept gets nothing typed', (t) => {
  const h = setup(t);
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.m._onCompactStart(h.s, 'manual');
  h.tick(FIVE_MIN);
  assert.strictEqual(h.s._compactKept, TEXT, 'ENTER: a text is kept');
  h.m._cleanup('a');
  assert.strictEqual(h.s._compactKept, null);
  h.m._routeAttnEntry(h.s, { hook_event_name: 'SessionStart', source: 'compact' });
  h.tick(FIVE_MIN * 2);
  assert.deepStrictEqual(h.typed, [COMPACT]);
});

test('a session that dies between the real end and the typing gets nothing typed (_injectCompactContinuation)', (t) => {
  const h = setup(t);
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.tick(FIVE_MIN);
  h.m._fireCompactContinuation(h.s);
  h.tick(DELAY - 1);
  h.s._dead = true;
  h.tick(FIVE_MIN);
  assert.deepStrictEqual(h.typed, [COMPACT]);
});

test('a compact without a continuation: the timers release and nothing is kept or typed', (t) => {
  const h = setup(t);
  h.m._executeCompact(h.s, '/compact', '');
  h.m._onCompactStart(h.s, 'manual');
  h.tick(FIVE_MIN);
  assert.deepStrictEqual(released(h.s), { pending: null, guard: false, stash: null, compacting: null, kept: null });
  assert.ok(!h.lines.some((l) => /kept/.test(l)), h.lines.join('\n'));
  h.m._fireCompactContinuation(h.s);
  h.tick(FIVE_MIN);
  assert.deepStrictEqual(h.typed, [COMPACT]);
  assert.deepStrictEqual(h.reminders, ['a']);
});

test('a latch whose /compact was never sent keeps its text for the next compact and says so (_armCompactValve)', (t) => {
  const h = setup(t, { seat: { intentSource: 'wire' } });
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.tick(FIVE_MIN);
  assert.deepStrictEqual(h.typed, []);
  assert.strictEqual(h.lines.at(-1),
    'context compact → in-flight valve released (/compact never sent); the continuation (17 chars) is kept and will be delivered when the next compact ends');
  h.m._fireCompactContinuation(h.s);
  h.tick(DELAY);
  assert.deepStrictEqual(h.typed, [TURN(TEXT)]);
});

function realSentinel() {
  let summary = null;
  const sentinel = new TranscriptSentinel({
    linkPath: '/reg/a.jsonl', pollMs: 1000, now: () => Date.now(),
    fs: { realpathSync: () => '/t/sid.jsonl' },
    makeWatcher: ({ onCompactSummary }) => ({ start() { summary = onCompactSummary; }, stop() {} }),
  });
  return { sentinel, land: () => summary() };
}

for (const [signal, land] of [
  ['the SessionStart compact line', (h) => h.m._routeAttnEntry(h.s, { hook_event_name: 'SessionStart', source: 'compact' })],
  ['a stream compact record', (h) => { h.s.streamCodec = { decode: () => ({ kind: 'compact' }) }; h.m._onStreamEvent(h.s, { line: '' }); }],
]) {
  test(`a wire seat whose transcript watch gave up after ten minutes takes the text at ${signal} (_onCompactDone)`, (t) => {
    const r = realSentinel();
    const h = setup(t, { sentinel: r.sentinel });
    r.sentinel.start();
    h.m._executeCompact(h.s, '/compact', TEXT);
    h.m._onCompactStart(h.s, 'manual');
    for (let i = 0; i < 602; i++) h.tick(1000);
    assert.strictEqual(r.sentinel.compactArmed, false, 'ENTER: the watch gave up');
    assert.strictEqual(h.s._compactKept, TEXT, 'ENTER: the text is kept');
    land(h);
    land(h);
    h.tick(DELAY);
    r.sentinel.stop();
    assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
    assert.deepStrictEqual(h.reminders, ['a']);
  });
}

test('while the transcript watch is armed the SessionStart compact line leaves the delivery to the summary', (t) => {
  const r = realSentinel();
  const h = setup(t, { sentinel: r.sentinel });
  h.m._executeCompact(h.s, '/compact', TEXT);
  h.tick(FIVE_MIN);
  h.m._routeAttnEntry(h.s, { hook_event_name: 'SessionStart', source: 'compact' });
  assert.strictEqual(h.s._compactKept, TEXT);
  assert.deepStrictEqual(h.reminders, []);
  r.land();
  h.tick(DELAY);
  assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
  assert.deepStrictEqual(h.reminders, ['a']);
});

test('a slow compact that fails types the kept text to the seat that did not compact', (t) => {
  const h = setup(t);
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.m._onCompactStart(h.s, 'manual');
  h.tick(FIVE_MIN);
  h.m._onStreamCompactFailed(h.s);
  h.m._onStreamCompactFailed(h.s);
  h.tick(FIVE_MIN);
  assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
  assert.strictEqual(h.lines.at(-1), 'context compact → failed (nothing compacted), delivering the kept continuation (17 chars)');
});

test('a compact armed while an earlier kept text is still being typed has its own failure acted on (_armCompactGuard)', (t) => {
  const h = setup(t);
  h.m._executeCompact(h.s, '/compact', TEXT);
  h.tick(FIVE_MIN);
  h.m._fireCompactContinuation(h.s);
  assert.strictEqual(h.s._compactTyping, true, 'ENTER: the kept text is being typed');
  h.m._executeCompact(h.s, '/compact', NEWER);
  h.m._onStreamCompactFailed(h.s);
  assert.strictEqual(h.lines.at(-1), 'context compact → failed (nothing compacted), delivering the kept continuation (25 chars)');
  h.tick(DELAY);
  assert.deepStrictEqual(h.typed, [COMPACT, COMPACT, TURN(TEXT), TURN(NEWER)]);
});

test('a kept text is dropped by a clear and by a reload', (t) => {
  const h = setup(t);
  const keep = () => { h.s._compactKept = TEXT; };
  keep();
  h.m._handleContextIntent(h.s, 'clear', '');
  assert.strictEqual(h.s._compactKept, null);
  keep();
  h.m._ctxHoldApplies = () => false;
  t.mock.method(global, 'setImmediate', () => {});
  h.m._coldRespawn('a', {}, h.s, 'briefing', 'reload');
  assert.strictEqual(h.s._reloadInFlight, true, 'ENTER: the reload was accepted');
  assert.strictEqual(h.s._compactKept, null);
});

test('a slow compact takes the restage path even with a prompt change pending: no respawn under mail typed since the timer', (t) => {
  const h = setup(t);
  h.m._promptDeltaPending = () => true;
  const respawns = [];
  h.m._coldRespawn = (...a) => { respawns.push(a[4]); return true; };
  h.m._handleContextIntent(h.s, 'compact', TEXT);
  h.tick(FIVE_MIN);
  h.m._fireCompactContinuation(h.s);
  h.tick(DELAY);
  assert.deepStrictEqual(respawns, []);
  assert.deepStrictEqual(h.refreshes, ['compact']);
  assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
});

for (const [when, at, held] of [['four minutes', 240_000, true], ['six minutes', 360_000, false]]) {
  test(`a stream compact that fails at ${when} delivers its continuation once (_takeCompactText)`, (t) => {
    const h = setup(t);
    h.m._handleContextIntent(h.s, 'compact', TEXT);
    h.m._onCompactStart(h.s, 'manual');
    h.tick(at);
    h.m._onStreamCompactFailed(h.s);
    h.tick(DELAY - 1);
    h.m._onStreamCompactFailed(h.s);
    assert.strictEqual(h.s._compactGuard, held);
    assert.deepStrictEqual(h.typed, [COMPACT]);
    h.tick(FIVE_MIN * 2);
    assert.deepStrictEqual(h.typed, [COMPACT, TURN(TEXT)]);
    assert.strictEqual(h.s._compactGuard, false);
    assert.deepStrictEqual(h.lines.filter((l) => /failed \(nothing compacted\)/.test(l)),
      ['context compact → failed (nothing compacted), delivering the kept continuation (17 chars)']);
    for (const l of [...h.logs, ...h.lines]) assert.ok(!l.includes(TEXT), l);
  });
}

test('the idle pause and idle clear count a kept text as in flight', (t) => {
  const h = setup(t, { seat: { spawnedAt: 1 }, rec: { idleClear: { afterMs: 3_600_000 } } });
  const cleared = [];
  h.m.seatControl = (name, verb) => { cleared.push(verb); return { ok: true }; };
  h.m._idleClearTicketBound = () => false;
  const later = 1_000_000 + 3_600_000 * 2;
  h.s.activityTs = 1_000_000;
  h.s._compactKept = TEXT;
  assert.strictEqual(h.m._idlePauseRow(h.s).inFlight, true);
  assert.strictEqual(h.m._idleClearTick(h.s, later), false);
  assert.deepStrictEqual(cleared, []);
  h.s._compactKept = null;
  assert.strictEqual(h.m._idlePauseRow(h.s).inFlight, false);
  assert.strictEqual(h.m._idleClearTick(h.s, later), true, 'ENTER: only the kept text held the clear back');
  assert.deepStrictEqual(cleared, ['clear']);
});

test('each place that drops a kept text logs its length and not the text (_dropCompactKept)', async (t) => {
  const root = mkTmpRoot('clx-compactdrop-');
  const spawnedLogs = [];
  const put = (...a) => spawnedLogs.push(a.join(' '));
  const spawned = mkManager(root, { deps: { log: { info: put, warn: put, error: put, debug: put } } });
  t.after(() => { t.mock.timers.reset(); return spawned.stop('a'); });
  const seat = await spawn(spawned, 'a');
  const h = setup(t);
  h.m._ctxHoldApplies = () => false;
  t.mock.method(global, 'setImmediate', () => {});
  const dropped = () => h.logs.filter((l) => /kept continuation \(17 chars\) dropped/.test(l)).length;
  const drops = [
    () => h.m._handleContextIntent(h.s, 'clear', ''),
    () => h.m._executeCompact(h.s, '/compact', NEWER),
    () => h.m._coldRespawn('a', {}, h.s, 'briefing', 'reload'),
    () => { h.s.intentSource = 'wire'; h.m._handleContextIntent(h.s, 'compact', NEWER); },
    () => { h.m._wireSessionCorroborated = () => true; h.m._onWireSessionRotated(h.s, 'a', 'sid-2'); },
    () => h.m._cleanup('a'),
  ];
  drops.forEach((drop, i) => {
    h.s._reloadInFlight = false;
    h.s._compactGuard = false;
    h.s._compactPending = null;
    h.s._compactContinuation = null;
    h.s._compactKept = TEXT;
    drop();
    assert.strictEqual(h.s._compactKept, null);
    assert.strictEqual(dropped(), i + 1, h.logs.join('\n'));
  });
  seat._compactKept = TEXT;
  spawned.watchers.find((w) => w.name === 'a').onSessionId('another-conversation');
  assert.strictEqual(seat._compactKept, null);
  assert.deepStrictEqual(spawnedLogs.filter((l) => /kept continuation/.test(l)),
    ['intent compact a: kept continuation (17 chars) dropped at session id change']);
  for (const l of [...h.logs, ...h.lines, ...spawnedLogs]) assert.ok(!l.includes(TEXT), l);
});

for (const [age, minutes, line] of [
  ['29 minutes', 29, ''],
  ['31 minutes', 31, 'This continuation was written 31 minutes ago, before an earlier compact that did not finish. Check that it still applies.\n'],
]) {
  test(`a kept text delivered ${age} after it was kept`, (t) => {
    const h = setup(t);
    h.m._executeCompact(h.s, '/compact', TEXT);
    h.tick(FIVE_MIN);
    assert.strictEqual(h.s._compactKept, TEXT, 'ENTER: the text is kept');
    h.tick(minutes * 60_000 - DELAY);
    h.m._fireCompactContinuation(h.s);
    h.tick(DELAY);
    assert.deepStrictEqual(h.typed, [COMPACT, TURN(`${line}${TEXT}`)]);
  });
}
