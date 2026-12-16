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

function probe() {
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

test('a claude seat fed the same bytes is unaffected', async () => {
  const p = probe();
  const { s } = await seat(p, 'cl', 'claude');
  p.fire(`${BLOCKED_HOOKS}Hooks need review`);
  assert.strictEqual(s._codexPrompt, undefined);
  assert.ok(!s._bootDialog);
  assert.strictEqual(s.needsAttention || null, null);
  assert.strictEqual(p.m._injectHoldReason(s), null);
});
