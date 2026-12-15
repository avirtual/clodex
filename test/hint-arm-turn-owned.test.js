'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const { createHintArm, foldDraft } = require('../hint-arm');

const CTX = { agent: 'a', base: 'http://x', route: 'r' };
const DRAFT = 'alpha beta gamma delta epsilon';
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };

function mkArm({ turnEnd = true, armReply = null } = {}) {
  const calls = [];
  const arm = createHintArm({
    retriever: { retrieve: () => [{ id: 'u1', evidence: { hits: ['alpha'], score: 1 } }] },
    compose: () => 'attached text',
    terms: (t) => String(t).split(/\s+/).filter(Boolean),
    loadState: () => 'absent',
    armHints: (h) => { calls.push(['POST', h.id, h.pop_at || null]); return armReply ? armReply() : Promise.resolve({ status: 200 }); },
    clearHints: (h) => { calls.push(['DELETE', h.id]); return Promise.resolve({ status: 200, json: { removed: 1 } }); },
    turnEndPops: () => turnEnd,
    debounceMs: 0,
  });
  return { arm, calls };
}

async function submitted(opts) {
  const t = mkArm(opts);
  const landed = t.arm.onDraft('s', DRAFT, CTX, { final: true });
  t.arm.onSubmit('s');
  await landed;
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end']], 'ENTER: the submitted turn registered its arm');
  return t;
}

function key(t, chunk) {
  const r = foldDraft('', chunk);
  assert.strictEqual(r.cleared, true, 'ENTER: the key folds to cleared');
  t.arm.disarm('s', CTX);
}

test('turn_end: a gated keystroke on the next draft leaves the submitted turn\'s arm registered', async () => {
  const t = await submitted();
  t.arm.onDraft('s', 'n', CTX);
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end']]);
  assert.strictEqual(t.arm._armedIds('s'), null);
});

test('turn_end: Ctrl-U on the next draft sends no DELETE', async () => {
  const t = await submitted();
  key(t, '\x15');
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end']]);
});

test('turn_end: Ctrl-C at an empty draft (disarm) sends no DELETE', async () => {
  const t = await submitted();
  key(t, '\x03');
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end']]);
});

test('turn_end: a draft armed while typing and then cleared still DELETEs its own arm', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const t = mkArm();
    t.arm.onDraft('s', DRAFT, CTX);
    mock.timers.tick(0);
    await settle();
    assert.strictEqual(t.arm._armedIds('s'), 'u1', 'ENTER: the draft pre-armed u1');
    t.arm.disarm('s', CTX);
    await settle();
    assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end'], ['DELETE', 'memory-context']]);
  } finally { mock.timers.reset(); }
});

test('turn_end: a submitted arm whose POST settles after lapse is still late-withdrawn', async () => {
  let resolve;
  const t = mkArm({ armReply: () => new Promise((r) => { resolve = r; }) });
  t.arm.onDraft('s', DRAFT, CTX, { final: true });
  t.arm.onSubmit('s');
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end']], 'ENTER: the POST is in flight');
  t.arm.lapse('s');
  resolve({ status: 200 });
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', 'turn_end'], ['DELETE', 'memory-context']]);
});

test('first_ok proxy: a gated keystroke after Enter keeps its old DELETE', async () => {
  const t = mkArm({ turnEnd: false });
  const landed = t.arm.onDraft('s', DRAFT, CTX, { final: true });
  t.arm.onSubmit('s');
  await landed;
  await settle();
  assert.strictEqual(t.arm._armedIds('s'), 'u1');
  t.arm.onDraft('s', 'n', CTX);
  await settle();
  assert.deepStrictEqual(t.calls, [['POST', 'memory-context', null], ['DELETE', 'memory-context']]);
});
