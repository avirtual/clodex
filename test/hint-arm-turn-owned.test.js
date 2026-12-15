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

const WIRE_PY = `
import sys, json, copy
sys.path.insert(0, sys.argv[1])
from proxylab import hints as H
H._persist_agent = lambda *a, **k: None
H._unpersist_agent = lambda *a, **k: None
posted = json.loads(sys.argv[2])
uA = {"role": "user", "content": [{"type": "text", "text": "question A"}]}
tu = {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "x", "input": {}}]}
tr = {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]}
uB = {"role": "user", "content": [{"type": "text", "text": "question B"}]}
def send(rid, msgs):
    o = {"model": "m", "messages": copy.deepcopy(msgs)}
    H.inject(o, agent="r", session_id="S", req_id=rid)
    return json.dumps(o["messages"])
out = {}
for h in posted:
    H.set_hints({"hints": [h]}, agent="r")
out["a1"] = send("a1", [uA])
H.commit_pops("a1", 200, "S", ends_turn=False)
out["a2"] = send("a2", [uA, tu, tr])
out["b1"] = send("b1", [uA, tu, tr, uB])
print(json.dumps(out))
`;

test('turn_end on the vendored proxy: a turn interrupted mid-tool-loop does not carry its arm onto the next message', async () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const { proxyHintOf } = require('../hint-arm');
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const posted = [];
  const calls = [];
  const arm = createHintArm({
    retriever: { retrieve: (d) => (String(d).includes('alpha') ? [{ id: 'uA', evidence: { hits: ['alpha'], score: 1 } }] : []) },
    compose: (rs) => rs.map((r) => `UNIT-${r.id}`).join('\n'),
    terms: (t) => String(t).split(/\s+/).filter(Boolean),
    loadState: () => 'absent',
    armHints: (h) => { calls.push(['POST', h.id]); posted.push(proxyHintOf(h)); return Promise.resolve({ status: 200 }); },
    clearHints: (h) => { calls.push(['DELETE', h.id]); return Promise.resolve({ status: 200, json: { removed: 1 } }); },
    turnEndPops: () => true,
    debounceMs: 0,
  });
  const landedA = arm.onDraft('s', DRAFT, CTX, { final: true });
  arm.onSubmit('s');
  await landedA;
  await settle();
  arm.disarm('s', CTX);
  const landedB = arm.onDraft('s', 'zeta eta theta iota kappa', CTX, { final: true });
  arm.onSubmit('s');
  await landedB;
  await settle();
  assert.deepStrictEqual(calls, [['POST', 'memory-context']]);
  assert.strictEqual(posted[0].text, 'UNIT-uA', 'ENTER: turn A armed uA');
  const r = spawnSync('python3', ['-I', '-c', WIRE_PY, path.join(__dirname, '..', 'vendor', 'wirescope'), JSON.stringify(posted)],
    { encoding: 'utf8', env: { ...process.env, HOME: mkTmpRoot('clx-turn-owned-') } });
  assert.strictEqual(r.status, 0, r.stderr);
  const wire = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(wire.a1.includes('UNIT-uA'), 'ENTER: A\'s first request carried uA');
  assert.ok(wire.a2.includes('UNIT-uA'), 'ENTER: A\'s interrupted tool-loop request carried uA');
  assert.ok(!wire.b1.includes('UNIT-uA'), 'B\'s first request does not carry uA');
  assert.ok(wire.b1.includes('question B'), 'ENTER: b1 is B\'s request');
});
