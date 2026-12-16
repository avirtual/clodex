'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { parkDelivery, drainPending, hasActivePending } = require('../pending-store');
const { isDraftOpen, shouldHoldDm, peerStatusLabel, isHumanPtyInput, draftChunkSignal } = require('../proxy-util');
const { scanCodexState } = require('../attention');

const BLOCKED_HOOKS = '\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/hooks\x1b\\';
const CLEAR_HOOKS = '\x1b]7501;state=clear:id=startup/hooks\x1b\\';
const IDLE = '\x1b]7501;state=idle:app=codex\x1b\\';
const SPLIT_AT = 23;
const REFUSAL = "a permit cannot answer Codex's own startup prompt: the operator must answer it in the seat's terminal.";

function probe(extra = {}) {
  let onDataCb = null;
  const fakePty = { spawn: () => ({ onData(cb) { onDataCb = cb; }, onExit() {}, kill() {}, pid: 777 }) };
  const logged = [];
  const m = mk({
    getPersistence: () => ({ list: () => [], get: () => null, upsert: () => {}, setSessionId: () => {}, remove: () => {} }),
    resolveProxyBase: () => null,
    lastTranscriptWrite: () => null,
    pty: fakePty,
    os: tmpHomeOs(),
    log: { info: (t, x) => logged.push(x), warn: (t, x) => logged.push(x), error: (t, x) => logged.push(x), debug: () => {} },
    InjectQueue: require('../inject-queue').InjectQueue,
    INJECT_BOOT_MAXWAIT: 20_000,
    INJECT_QUIET_MS: 0, INJECT_QUIET_MAXWAIT: 0,
    LONG_TEXT_THRESHOLD: 100000, LONG_TEXT_DELAY: 0, SHORT_TEXT_DELAY: 0,
    PENDING_DIR: mkTmpRoot('clodex-codex-prompt-'), parkDelivery, drainPending, hasActivePending, isDraftOpen, shouldHoldDm, peerStatusLabel, isHumanPtyInput, draftChunkSignal,
    bootDrainSettleMs: 0,
    ...extra,
  });
  m._sendToSession = () => {};
  m._scanPtyOutput = () => {};
  m._broadcast = () => {};
  return { m, logged, fire: (d) => onDataCb(d) };
}

async function seat(p, name, agentType) {
  await p.m.create(name, 'bash', os.tmpdir(), [], null, 'ws', null, false, null, [], [], [], [], [], null, [], [], null);
  const s = p.m.sessions.get(name);
  const writes = [];
  s.pty = { write: (b) => writes.push(b) };
  s.agentType = agentType;
  return { s, writes };
}

async function tickFor(t, ms) {
  for (let i = 0; i < ms; i++) {
    t.mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
  }
}

async function tickUntil(t, pred, maxMs = 3000) {
  for (let ms = 0; ms < maxMs && !pred(); ms++) await tickFor(t, 1);
  if (!pred()) throw new Error('tickUntil ran out of mocked time');
}

test('scanCodexState: a sequence split across two chunks is seen once, unknown fields are ignored, a malformed one is dropped', () => {
  const a = scanCodexState('', `paint${BLOCKED_HOOKS.slice(0, SPLIT_AT)}`);
  assert.deepStrictEqual(a.events, []);
  const b = scanCodexState(a.carry, `${BLOCKED_HOOKS.slice(SPLIT_AT)}more${CLEAR_HOOKS}`);
  assert.deepStrictEqual(b.events, [
    { state: 'blocked', kind: 'permission', id: 'startup/hooks' },
    { state: 'clear', kind: null, id: 'startup/hooks' },
  ]);
  const c = scanCodexState(b.carry, '\x1b]7501;state=blocked:app=codex:future=x:kind=question:id=startup/update\x07');
  assert.deepStrictEqual(c.events, [{ state: 'blocked', kind: 'question', id: 'startup/update' }]);
  const d = scanCodexState('', '\x1b]7501;state=blocked:kind=permission\x1b\\\x1b]7501;state=bogus\x1b\\\x1b]7501;state=bl\x1b[0m');
  assert.deepStrictEqual(d.events, []);
  const e = scanCodexState('', `x${IDLE.slice(0, 1)}`);
  const f = scanCodexState(e.carry, IDLE.slice(1));
  assert.deepStrictEqual(f.events, [{ state: 'idle', kind: null, id: null }]);
});

test('_scanCodexState, _beginCodexPrompt, _noteCodexPromptToLead, _endCodexPrompt: a codex seat is blocked after the split blocked sequence; a dm and a spec reach the pty zero times while blocked and once each, in order, after clear', async (t) => {
  const p = probe();
  const { s, writes } = await seat(p, 'cx', 'codex');
  const leadDms = [];
  p.m._seatTicketLead = () => ({ lead: 'boss', ticketId: 't9' });
  const realGated = p.m._gatedDeliver.bind(p.m);
  p.m._gatedDeliver = (target, ...rest) => {
    if (target === 'boss') { leadDms.push({ sender: rest[0], body: rest[1] }); return { queued: true }; }
    return realGated(target, ...rest);
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  p.fire('\x1b[?2004h');
  p.fire(`Hooks need review${BLOCKED_HOOKS.slice(0, SPLIT_AT)}`);
  assert.strictEqual(s._codexPrompt, undefined, 'half a sequence blocks nothing');
  p.fire(`${BLOCKED_HOOKS.slice(SPLIT_AT)}  1. Review hooks`);
  assert.strictEqual(s._codexPrompt.id, 'startup/hooks');
  assert.strictEqual(s.needsAttention.kind, 'permission');
  assert.strictEqual(s.needsAttention.codex, 'startup/hooks');
  p.fire(BLOCKED_HOOKS);

  const dm = p.m._gatedDeliver('cx', 'peer-a', 'hello from peer-a', false);
  const spec = p.m._gatedDeliver('cx', 'clodex-team', '1. do the ticket work', true, '[ticket t9] close with done');
  assert.deepStrictEqual([dm, spec], [{ queued: true }, { queued: true }]);
  p.m.write('cx', '\x1b[B');
  assert.strictEqual(s.needsAttention.kind, 'permission', 'an operator key in the prompt does not clear the block');
  await tickFor(t, 400);
  assert.deepStrictEqual(writes, ['\x1b[B'], 'only the operator key reached the pty while blocked');

  assert.strictEqual(leadDms.length, 1, 'one permission dm per block, not one per sequence');
  assert.strictEqual(leadDms[0].sender, 'permission');
  assert.strictEqual(leadDms[0].body,
    `[permission cx startup/hooks] ticket t9: Codex's own startup prompt (hook review) is up in its terminal. Nothing is typed into it; ${REFUSAL}`);

  p.fire(`${CLEAR_HOOKS}composer${IDLE}`);
  assert.strictEqual(s._codexPrompt, null);
  assert.strictEqual(s.needsAttention, null);
  await tickUntil(t, () => writes.filter((w) => w.includes('do the ticket work')).length === 1);
  await tickFor(t, 200);
  const dmAt = writes.findIndex((w) => w.includes('hello from peer-a'));
  const specAt = writes.findIndex((w) => w.includes('do the ticket work'));
  assert.ok(dmAt > 0 && specAt > dmAt, `dm then spec: ${JSON.stringify(writes)}`);
  assert.strictEqual(writes.filter((w) => w.includes('hello from peer-a')).length, 1);
  assert.strictEqual(writes.filter((w) => w.includes('do the ticket work')).length, 1);
});

test('who and roster rows read blocked with the prompt named', async () => {
  const p = probe();
  const { s } = await seat(p, 'cx', 'codex');
  p.fire(BLOCKED_HOOKS.replace('startup/hooks', 'startup/trust'));
  p.m._teamOf = () => ({ name: 'tm' });
  const rows = p.m._teamLiveSeats({ name: 'tm', root: '/r' });
  assert.deepStrictEqual(rows, [{ name: 'cx', label: 'blocked on a permission dialog (Codex startup prompt: folder trust)' }]);
  s.needsAttention = null;
  assert.deepStrictEqual(p.m._teamLiveSeats({ name: 'tm', root: '/r' }), rows, 'the block, not the attention badge, decides the row');
});

test('a permit aimed at a codex startup prompt is refused with the operator sentence and writes nothing', async () => {
  const p = probe();
  const { writes } = await seat(p, 'cx', 'codex');
  p.m._seatTicketLead = () => ({ lead: 'boss', ticketId: 't9' });
  p.m._gatedDeliver = () => ({ queued: true });
  p.fire(BLOCKED_HOOKS.replace('startup/hooks', 'startup/update'));
  const replies = [];
  const boss = { name: 'boss', agentType: 'claude' };
  p.m._injectText = (target, text) => { if (target === boss) replies.push(text); };
  p.m._handlePermit(boss, { type: 'permit', seat: 'cx', id: 'startup/update', choice: 'allow' });
  assert.deepStrictEqual(replies, [`[agent:permit] cx startup/update: ${REFUSAL}`]);
  assert.deepStrictEqual(writes, []);
});

test('the spec-undelivered check re-arms while a codex seat is blocked, even with its attention badge gone', async () => {
  const p = probe();
  const { s } = await seat(p, 'cx', 'codex');
  p.m._gatedDeliver = () => ({ queued: true });
  p.m._seatTicketLead = () => null;
  p.fire(BLOCKED_HOOKS);
  s.needsAttention = null;
  s._specUnconfirmed = { ticketId: 't9', kind: 'spec', at: 0, since: 0 };
  const escalated = [];
  let armed = 0;
  p.m._escalateTicket = (...a) => escalated.push(a);
  p.m._seatTranscriptHas = () => false;
  p.m._armSpecConfirmTimer = () => { armed++; };
  p.m._checkSpecConfirm(s);
  assert.deepStrictEqual(escalated, []);
  assert.strictEqual(armed, 1);
  assert.ok(s._specUnconfirmed, 'the latch is kept for after the prompt');
});

const BLOCKED_TRUST = '\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/trust\x1b\\';
const CLEAR_TRUST = '\x1b]7501;state=clear:id=startup/trust\x1b\\';
const NOT_READY = 'Codex has not reached its prompt; it may be waiting for sign-in or another question in its terminal';

function codexRegistry() {
  const root = mkTmpRoot('clodex-codex-ready-');
  const paths = require('../clodex-paths');
  return {
    REGISTRY_DIR: root,
    MSG_DIR: require('node:path').join(root, 'messages'),
    pathFor: paths.pathFor,
    runDirFor: paths.runDirFor,
    ensureDir: (d) => require('node:fs').mkdirSync(d, { recursive: true }),
    deliverSkills: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    setupCodexHook: (n) => { require('node:fs').mkdirSync(paths.runDirFor(root, n), { recursive: true }); return null; },
  };
}

function codexProbe() {
  const p = probe({
    mergeCodexInstructions: require('../argv-merge').mergeCodexInstructions,
    resolveProxyAgentId: () => null,
    readAppendBodies: () => [],
    buildIpcPrompt: () => 'ipc',
    pluginGrammarLines: () => [],
    path: require('node:path'),
    ...codexRegistry(),
    codexStatusLineArg: () => 'tui.status_line=[]',
  });
  const leadDms = [];
  p.m._seatTicketLead = () => ({ lead: 'boss', ticketId: 't9' });
  const realGated = p.m._gatedDeliver.bind(p.m);
  p.m._gatedDeliver = (target, ...rest) => {
    if (target === 'boss') { leadDms.push({ sender: rest[0], body: rest[1] }); return { queued: true }; }
    return realGated(target, ...rest);
  };
  return { ...p, leadDms };
}

async function codexSeat(t, p) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  await p.m.create('cx', 'codex', os.tmpdir(), [], null, 'ws', null, false, null, [], [], [], [], [], null, [], [], null);
  const s = p.m.sessions.get('cx');
  const writes = [];
  s.pty = { write: (b) => writes.push(b) };
  return { s, writes };
}

async function jump(t, ms) {
  for (let i = 0; i < ms; i += 100) await tickFor(t, 100);
}

test('_codexStateSeen: trust clears and hook review opens 20 ms later with a dm queued; nothing reaches the pty until state=idle, then the dm once', async (t) => {
  const p = codexProbe();
  const { s, writes } = await codexSeat(t, p);
  await tickFor(t, 154);
  p.fire(`Folder access${BLOCKED_TRUST}`);
  const dm = p.m._gatedDeliver('cx', 'peer-a', 'hello from peer-a', false);
  assert.deepStrictEqual(dm, { queued: true });
  assert.strictEqual(s._injectQueue.filter((e) => JSON.stringify(e).includes('hello from peer-a')).length, 1, 'the dm is held');
  await tickFor(t, 2002);
  p.fire(CLEAR_TRUST);
  await tickFor(t, 20);
  assert.deepStrictEqual(writes, [], 'a clear alone releases nothing');
  p.fire(`Hooks need review${BLOCKED_HOOKS}`);
  await tickFor(t, 400);
  p.m.write('cx', '\x1b[B');
  p.m.write('cx', '\r');
  assert.deepStrictEqual(writes, ['\x1b[B', '\r'], 'only the operator keys reached the pty');
  p.fire(CLEAR_HOOKS);
  await tickFor(t, 21);
  assert.deepStrictEqual(writes, ['\x1b[B', '\r']);
  p.fire(IDLE);
  await tickUntil(t, () => writes.some((w) => w.includes('hello from peer-a')));
  await tickFor(t, 200);
  assert.strictEqual(writes.filter((w) => w.includes('hello from peer-a')).length, 1);
  assert.strictEqual(writes.length, 5, `^U, dm, Enter after the keys: ${JSON.stringify(writes)}`);
  assert.strictEqual(writes[2], '\x15');
  assert.strictEqual(s._codexWait, null);
});

test('_armCodexWait: a spec written at spawn is held until the composer state', async (t) => {
  const p = codexProbe();
  const { s, writes } = await codexSeat(t, p);
  const spec = p.m._gatedDeliver('cx', 'clodex-team', '1. do the ticket work', true, '[ticket t9] close with done');
  assert.deepStrictEqual(spec, { queued: true });
  await tickFor(t, 159);
  assert.deepStrictEqual(writes, [], 'nothing written before Codex draws');
  assert.strictEqual(p.m._injectHoldReason(s), 'codex-prompt');
  p.fire(IDLE);
  await tickUntil(t, () => writes.some((w) => w.includes('do the ticket work')));
  await tickFor(t, 200);
  assert.strictEqual(writes.filter((w) => w.includes('do the ticket work')).length, 1);
});

test('_armCodexWait: a Codex that sends no state sequence is released after 5000 ms and written to as before', async (t) => {
  const p = codexProbe();
  const { s, writes } = await codexSeat(t, p);
  p.fire('\x1b[?2004hWelcome to Codex');
  p.m._gatedDeliver('cx', 'peer-a', 'hello from peer-a', false);
  await jump(t, 4900);
  assert.deepStrictEqual(writes, []);
  p.m.write('cx', 'x');
  assert.deepStrictEqual(writes, ['x'], 'an operator key passes before the fallback');
  await tickUntil(t, () => writes.some((w) => w.includes('hello from peer-a')), 400);
  assert.strictEqual(s._codexWait, null);
  assert.strictEqual(p.m._injectHoldReason(s), null);
  assert.strictEqual(s.needsAttention || null, null);
  assert.deepStrictEqual(p.leadDms, []);
});

test('_checkCodexStall: a sequence then silence with a write queued blocks the seat with the reason, tells the lead once, and only the composer state releases it', async (t) => {
  const p = codexProbe();
  const { s, writes } = await codexSeat(t, p);
  await tickFor(t, 154);
  p.fire(BLOCKED_TRUST);
  await tickFor(t, 2002);
  p.fire(CLEAR_TRUST);
  p.fire('Welcome to Codex  1. Sign in with ChatGPT');
  p.m._gatedDeliver('cx', 'peer-a', 'hello from peer-a', false);
  const trustDms = p.leadDms.length;
  await jump(t, 14900);
  assert.strictEqual(s.needsAttention, null, 'not blocked before the stall bound');
  await jump(t, 200);
  assert.strictEqual(s.needsAttention.kind, 'permission');
  assert.strictEqual(s.needsAttention.message, NOT_READY);
  const stallDms = p.leadDms.slice(trustDms);
  assert.deepStrictEqual(stallDms, [{ sender: 'permission',
    body: `[permission cx not-at-prompt] ticket t9: ${NOT_READY}. Nothing is typed into it; ${REFUSAL}` }]);
  p.m._teamOf = () => ({ name: 'tm' });
  assert.deepStrictEqual(p.m._teamLiveSeats({ name: 'tm', root: '/r' }), [{ name: 'cx', label: 'blocked on a permission dialog' }]);
  p.m._gatedDeliver('cx', 'peer-b', 'second dm', false);
  p.m.write('cx', '1');
  assert.deepStrictEqual(writes, ['1'], 'an operator key passes while stalled');
  assert.strictEqual(s.needsAttention.message, NOT_READY, 'the key does not clear the block');
  await jump(t, 60_000);
  assert.deepStrictEqual(writes, ['1'], 'no timer releases a stalled seat');
  assert.strictEqual(p.leadDms.length, trustDms + 1, 'the lead is told once');
  p.fire(IDLE);
  assert.strictEqual(s.needsAttention, null);
  await tickUntil(t, () => writes.some((w) => w.includes('second dm')));
  const a = writes.findIndex((w) => w.includes('hello from peer-a'));
  const b = writes.findIndex((w) => w.includes('second dm'));
  assert.ok(a > 0 && b > a, JSON.stringify(writes));
});

test('the spec-undelivered check re-arms while a codex seat has not reached its prompt', async (t) => {
  const p = codexProbe();
  const { s } = await codexSeat(t, p);
  p.fire(BLOCKED_TRUST);
  p.fire(CLEAR_TRUST);
  assert.ok(s._codexWait, 'not ready after a clear');
  s._specUnconfirmed = { ticketId: 't9', kind: 'spec', at: 0, since: 0 };
  const escalated = [];
  let armed = 0;
  p.m._escalateTicket = (...a) => escalated.push(a);
  p.m._seatTranscriptHas = () => false;
  p.m._armSpecConfirmTimer = () => { armed++; };
  p.m._checkSpecConfirm(s);
  assert.deepStrictEqual(escalated, []);
  assert.strictEqual(armed, 1);
  assert.ok(s._specUnconfirmed);
});

test('a claude seat fed the same bytes is unaffected', async () => {
  const p = probe();
  const { s } = await seat(p, 'cl', 'claude');
  p.fire(`${BLOCKED_HOOKS}Hooks need review`);
  assert.strictEqual(s._codexPrompt, undefined);
  assert.ok(!s._bootDialog);
  assert.strictEqual(s.needsAttention || null, null);
  assert.strictEqual(p.m._injectHoldReason(s), null);
});
