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
import sys, json, copy, types
sys.path[:] = [p for p in sys.path if 'site-packages' not in p and 'dist-packages' not in p]
httpx = types.ModuleType('httpx')
httpx.AsyncClient = lambda *a, **k: None
httpx.Timeout = lambda *a, **k: None
sys.modules['httpx'] = httpx
sys.path.insert(0, sys.argv[1])
from proxylab import hints as H
H._persist_agent = lambda *a, **k: None
H._unpersist_agent = lambda *a, **k: None
M = {
    "uA": {"role": "user", "content": [{"type": "text", "text": "question A"}]},
    "tu": {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "x", "input": {}}]},
    "tr": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]},
    "aA": {"role": "assistant", "content": [{"type": "text", "text": "answer A"}]},
    "uB": {"role": "user", "content": [{"type": "text", "text": "question B"}]},
}
out = {}
for step in json.loads(sys.argv[2]):
    op = step[0]
    if op == "set":
        H.set_hints({"hints": [step[1]]}, agent="r")
    elif op == "delete":
        H.clear_hints(agent="r", hint_id=step[1])
    elif op == "send":
        o = {"model": "m", "messages": copy.deepcopy([M[n] for n in step[2]])}
        H.inject(o, agent="r", session_id="S", req_id=step[1])
        out[step[1]] = json.dumps(o["messages"])
    elif op == "commit":
        H.commit_pops(step[1], 200, "S", ends_turn=step[2])
print(json.dumps(out))
`;

function wire(steps) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const r = spawnSync('python3', ['-I', '-S', '-c', WIRE_PY, path.join(__dirname, '..', 'vendor', 'wirescope'), JSON.stringify(steps)],
    { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { ...process.env, HOME: mkTmpRoot('clx-turn-owned-') } });
  assert.ok(!r.error, 'python3 is required on PATH to run the vendored wirescope proxy tests: ' + (r.error && r.error.message));
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function mkUnitArm() {
  const { proxyHintOf } = require('../hint-arm');
  const steps = [];
  const calls = [];
  const arm = createHintArm({
    retriever: { retrieve: (d) => [{ id: String(d).endsWith('omicron') ? 'uE' : { a: 'uA', z: 'uB' }[String(d)[0]] || 'uC', evidence: { hits: ['x'], score: 1 } }] },
    compose: (rs) => rs.map((r) => `UNIT-${r.id}`).join('\n'),
    terms: (t) => String(t).split(/\s+/).filter(Boolean),
    loadState: () => 'absent',
    armHints: (h) => { calls.push(['POST', h.id, h.text]); steps.push(['set', proxyHintOf(h)]); return Promise.resolve({ status: 200 }); },
    clearHints: (h) => { calls.push(['DELETE', h.id]); steps.push(['delete', h.id]); return Promise.resolve({ status: 200, json: { removed: 1 } }); },
    turnEndPops: () => true,
    debounceMs: 0,
  });
  return { arm, steps, calls };
}

const DRAFT_B = 'zeta eta theta iota kappa';

test('turn_end on the vendored proxy: a turn interrupted mid-tool-loop does not carry its arm onto the next message', async () => {
  const { arm, steps, calls } = mkUnitArm();
  const landedA = arm.onDraft('s', DRAFT, CTX, { final: true });
  arm.onSubmit('s');
  await landedA;
  await settle();
  arm.disarm('s', CTX);
  assert.deepStrictEqual(calls, [['POST', 'memory-context', 'UNIT-uA']], 'ENTER: turn A armed uA and the interrupt sent no DELETE');
  steps.push(['send', 'a1', ['uA']], ['commit', 'a1', false], ['send', 'a2', ['uA', 'tu', 'tr']]);
  steps.push(['send', 'b1', ['uA', 'tu', 'tr', 'uB']]);
  const w = wire(steps);
  assert.ok(w.a1.includes('UNIT-uA'), 'ENTER: A\'s first request carried uA');
  assert.ok(w.a2.includes('UNIT-uA'), 'ENTER: A\'s interrupted tool-loop request carried uA');
  assert.ok(!w.b1.includes('UNIT-uA'), 'B\'s first request does not carry uA');
  assert.ok(w.b1.includes('question B'), 'ENTER: b1 is B\'s request');
});

test('turn_end on the vendored proxy: the next draft\'s pre-arm during a tool loop neither replaces nor joins the running turn\'s arm', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { arm, steps, calls } = mkUnitArm();
    const landedA = arm.onDraft('s', DRAFT, CTX, { final: true });
    arm.onSubmit('s');
    await landedA;
    await settle();
    steps.push(['send', 'a1', ['uA']], ['commit', 'a1', false]);
    arm.onDraft('s', DRAFT_B, CTX);
    mock.timers.tick(0);
    await settle();
    assert.strictEqual(arm._armedIds('s'), 'uB', 'ENTER: the next draft pre-armed uB');
    steps.push(['send', 'a2', ['uA', 'tu', 'tr']], ['commit', 'a2', true]);
    const landedB = arm.onDraft('s', DRAFT_B, CTX, { final: true });
    arm.onSubmit('s');
    await landedB;
    await settle();
    assert.deepStrictEqual(calls, [
      ['POST', 'memory-context', 'UNIT-uA'],
      ['POST', 'memory-context-next', 'UNIT-uB'],
    ]);
    steps.push(['send', 'b1', ['uA', 'tu', 'tr', 'aA', 'uB']]);
    const w = wire(steps);
    assert.ok(w.a1.includes('UNIT-uA'), 'ENTER: A\'s first request carried uA');
    assert.ok(w.a2.includes('UNIT-uA'), 'A\'s tool-loop request after the pre-arm still carries uA');
    assert.ok(!w.a2.includes('UNIT-uB'), 'and not the next draft\'s uB');
    assert.ok(w.b1.includes('UNIT-uB'), 'B\'s first request carries uB');
    assert.ok(!w.b1.includes('UNIT-uA'), 'and not A\'s uA');
  } finally { mock.timers.reset(); }
});

test('turn_end: the turn after next arms back on the first id', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { arm, calls } = mkUnitArm();
    const a = arm.onDraft('s', DRAFT, CTX, { final: true });
    arm.onSubmit('s');
    await a;
    await settle();
    const b = arm.onDraft('s', DRAFT_B, CTX, { final: true });
    arm.onSubmit('s');
    await b;
    await settle();
    arm.onDraft('s', 'omega pi rho sigma tau', CTX);
    mock.timers.tick(0);
    await settle();
    arm.disarm('s', CTX);
    await settle();
    assert.deepStrictEqual(calls, [
      ['POST', 'memory-context', 'UNIT-uA'],
      ['POST', 'memory-context-next', 'UNIT-uB'],
      ['POST', 'memory-context', 'UNIT-uC'],
      ['DELETE', 'memory-context'],
    ]);
  } finally { mock.timers.reset(); }
});

for (const prior of [null, 'memory-context']) {
  test(`turn_end on the vendored proxy: Enter on a draft changed after its pre-arm replaces that pre-arm (prior turn: ${prior || 'none'})`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { arm, steps, calls } = mkUnitArm();
      const want = prior ? 'memory-context-next' : 'memory-context';
      if (prior) {
        const a = arm.onDraft('s', DRAFT_B, CTX, { final: true });
        arm.onSubmit('s');
        await a;
        await settle();
        steps.push(['send', 'a1', ['uA']], ['commit', 'a1', true]);
      }
      arm.onDraft('s', 'alpha beta gamma delta', CTX);
      mock.timers.tick(0);
      await settle();
      assert.strictEqual(arm._armedIds('s'), 'uA', 'ENTER: the draft pre-armed uA');
      const landed = arm.onDraft('s', 'alpha beta gamma delta omicron', CTX, { final: true });
      arm.onSubmit('s');
      await landed;
      await settle();
      assert.deepStrictEqual(calls, [
        ...(prior ? [['POST', 'memory-context', 'UNIT-uB']] : []),
        ['POST', want, 'UNIT-uA'],
        ['POST', want, 'UNIT-uE'],
      ]);
      steps.push(['send', 't1', prior ? ['uA', 'aA', 'uB'] : ['uB']]);
      const w = wire(steps);
      assert.ok(w.t1.includes('UNIT-uE'), 'the submitted turn carries the final draft\'s uE');
      assert.ok(!w.t1.includes('UNIT-uA'), 'and not the superseded pre-arm\'s uA');
      assert.ok(!w.t1.includes('UNIT-uB'), 'nor the prior turn\'s uB');
    } finally { mock.timers.reset(); }
  });
}

test('turn_end: a context reset after a turn arm clears both memory ids', async () => {
  const { arm, calls } = mkUnitArm();
  const a = arm.onDraft('s', DRAFT, CTX, { final: true });
  arm.onSubmit('s');
  await a;
  await settle();
  arm.onContextReset('s', CTX);
  await settle();
  assert.deepStrictEqual(calls, [['POST', 'memory-context', 'UNIT-uA'], ['DELETE', 'memory-context'], ['DELETE', 'memory-context-next']]);
});
