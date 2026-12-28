'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient, createChannelHost } = require('../suite-client');
const { createSuiteHoldNotice, suiteHoldNoticeText } = require('../suite-hold-notice');

const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const DOWN = { status: 0, body: null, error: 'socket closed' };
const NOT_STARTED = 'not started: a restart is waiting on this host, so no new suite run starts here';

function rig({ hold = { on: false }, onPost = null, script = {} } = {}) {
  const clock = { t: 1000 };
  const calls = [];
  const snaps = [];
  let posts = 0;
  const conn = (peer) => ({
    suiteAsk: async (method, p) => {
      calls.push(`${peer} ${method} ${p.split('?')[0]}`);
      const s = script[peer] || {};
      if (p.startsWith('/api/suite/info')) return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
      if (method === 'POST') {
        posts += 1;
        if (onPost) onPost(posts);
        if (s.restart && posts === 1) return { status: 200, body: { ok: false, reason: 'runner-restart' } };
        if (s.refuse) return { status: 200, body: { ok: false, error: 'nope' } };
        return { status: 200, body: { ok: true, state: 'queued' } };
      }
      if (method === 'DELETE') return { status: 200, body: { ok: true } };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? 'TOTALS: 4 pass, 0 fail, 4 tests\n' : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      if (s.lost) return DOWN;
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: TREE, exit: { code: 0, signal: null }, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {} }] } };
    },
  });
  const dir = mkTmpRoot('suite-host-hold-');
  const ledgerFile = path.join(dir, 'suite-runs.jsonl');
  const compareFile = path.join(dir, 'suite-compare.jsonl');
  const client = createSuiteClient({
    getPeerManager: () => ({ get: (id) => conn(id) }),
    ledgerFile, compareFile, now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, randomUUID: () => 'run-1',
    snapshot: { snapshotTree: async (t) => { snaps.push(t); return { treeHash: TREE, head: HEAD, headTree: TREE }; }, releaseSnapshot: () => {} },
    hostHeld: () => hold.on,
  });
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { client, calls, snaps, ledger: () => lines(ledgerFile), compare: () => lines(compareFile), hold };
}

const postsOf = (calls) => calls.filter((c) => / POST \/api\/suite\/jobs$/.test(c));

test('t2596: under the host hold run() starts nothing: no snapshot, no runner call, no ledger row, no outbound run', async () => {
  const r = rig({ hold: { on: true } });
  for (const kind of ['hand', 'verify']) {
    const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind });
    assert.deepStrictEqual(out, { res: null, record: null, unknown: NOT_STARTED, hostHeld: true }, kind);
  }
  assert.deepStrictEqual([r.snaps, r.calls, r.ledger(), r.client.outboundRuns()], [[], [], [], []]);
  assert.strictEqual(r.client.held(), true);
});

test('t2596: a post-merge run is not fenced by the host hold', async () => {
  const r = rig({ hold: { on: true } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'post-merge' });
  assert.deepStrictEqual([out.unknown, out.record.outcome, postsOf(r.calls)], [null, 'pass', ['p1 POST /api/suite/jobs']]);
});

test('t2596: a client built without the hold dep runs as before, and held() is false', async () => {
  const clock = { t: 0 };
  const conn = { suiteAsk: async (m, p) => (p === '/api/suite/info' ? { status: 200, body: { ok: true, limits: {}, env: {} } } : m === 'POST' ? { status: 200, body: { ok: true, state: 'queued' } } : p.includes('/output?') ? { status: 200, body: { ok: true, text: p.includes('stdout') ? 'TOTALS: 1 pass, 0 fail, 1 tests\n' : '', offset: 0, total: 0 } } : { status: 200, body: { ok: true, jobs: [{ id: 'run-1', state: 'done', treeHash: TREE, exit: { code: 0, signal: null }, reason: null, queueMs: 0, setupMs: 0, runMs: 1, out: {} }] } }) };
  const client = createSuiteClient({
    getPeerManager: () => ({ get: () => conn }), now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, randomUUID: () => 'run-1',
    snapshot: { snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }), releaseSnapshot: () => {} },
  });
  const out = await client.run({ peer: 'p1', tree: '/w' });
  assert.deepStrictEqual([out.unknown, out.record.outcome, client.held()], [null, 'pass', false]);
});

test('t2596: a run submitted before the hold engaged finishes normally under it, with its end row', async () => {
  const hold = { on: false };
  const r = rig({ hold, onPost: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.strictEqual(hold.on, true, 'ENTER: the hold engaged after the submit');
  assert.deepStrictEqual([out.unknown, out.record.outcome, out.record.pass], [null, 'pass', 4]);
  assert.deepStrictEqual(r.ledger().map((x) => x.phase), ['start', 'end']);
});

test('t2596: a runner-restart retry is not resubmitted under the hold; without the hold it is', async () => {
  for (const [on, want, n] of [
    [true, 'runner restarted; not resubmitted: a restart is waiting on this host, so no new suite run starts here', 1],
    [false, null, 2],
  ]) {
    const hold = { on: false };
    const r = rig({ hold, script: { p1: { restart: true } }, onPost: () => { hold.on = on; } });
    const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'verify' });
    assert.deepStrictEqual([out.unknown, !!out.hostHeld, postsOf(r.calls).length], [want, on, n], `hold ${on}`);
  }
});

test('t2596: a repick to another runner is not taken under the hold', async () => {
  const hold = { on: false };
  const picks = [];
  const r = rig({ hold, script: { p1: { refuse: true } }, onPost: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand', repick: async (w) => { picks.push(w); return { peer: 'p2', name: 'runner-2' }; } });
  assert.deepStrictEqual([out.unknown, out.hostHeld, picks, postsOf(r.calls)],
    ['runner runner-1: runner refused the job: nope; not resubmitted: a restart is waiting on this host, so no new suite run starts here', true, [], ['p1 POST /api/suite/jobs']]);
});

test('t2596: a lost run is not rerouted under the hold', async () => {
  const hold = { on: false };
  const routes = [];
  const r = rig({ hold, script: { p1: { lost: true } }, onPost: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand', reroute: async (w) => { routes.push(w); return { peer: 'p2', name: 'runner-2' }; } });
  assert.deepStrictEqual([out.unknown, out.hostHeld, routes, postsOf(r.calls)],
    ['runner unreachable; not resubmitted: a restart is waiting on this host, so no new suite run starts here', true, [], ['p1 POST /api/suite/jobs']]);
});

test('t2596: a shadow run under the hold is skipped and recorded as skipped, never as a disagreement', async () => {
  const r = rig({ hold: { on: true } });
  const out = await r.client.shadow({ peer: 'p1', name: 'runner-1', wire: 'push', tree: '/w', kind: 'verify', team: 'tm', ticket: 't1' });
  assert.strictEqual(out, null);
  assert.deepStrictEqual([r.snaps, r.calls], [[], []]);
  assert.deepStrictEqual(r.compare().map((x) => ({ ...x, at: '<at>' })), [{
    at: '<at>', team: 'tm', kind: 'verify', ticket: 't1', wire: 'push', runner: 'runner-1', skipped: 'host-hold',
    agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null,
  }]);
  const tally = r.client.tally({ team: 'tm', envKey: 'k' });
  assert.deepStrictEqual([tally.agree, tally.disagree], [0, 0]);
});

function host({ client, hands = 'all', heldCalls, pool = null }) {
  const dir = fs.realpathSync(mkTmpRoot('suite-host-hold-tree-'));
  let settle;
  const done = new Promise((res) => { settle = res; });
  const sent = [];
  const h = createChannelHost({
    client,
    team: { name: 'tm', lead: 'lead-1', root: dir, testRunner: { peer: 'runner-1', hands } },
    seat: 'hand-1',
    listWorktrees: async () => ({ ok: true, worktrees: [{ path: dir }] }),
    resolvePeer: () => ({ peer: 'p1', wire: 'push' }),
    send: (m) => { sent.push(m); if (m.run) settle(m); },
    onHostHeld: () => heldCalls.push('hand-1'),
    ...(pool ? { pool } : {}),
  });
  return { h, dir, done, sent };
}

for (const [label, extra] of [['a pool full run', {}], ['a named-files run', { scope: 'own', files: ['test/a.test.js'], named: true }]]) {
  test(`t2596: ${label} from a hand under the hold is refused before a runner is picked, and the seat is recorded`, async () => {
    const r = rig({ hold: { on: true } });
    const heldCalls = [];
    const pooled = [];
    const f = host({ client: r.client, heldCalls, pool: async () => { pooled.push(1); return null; } });
    f.h.onMessage({ op: 'suite', measure: f.dir, scope: 'full', files: [], flags: {}, ...extra });
    assert.deepStrictEqual(await f.done, { run: 'held' });
    assert.deepStrictEqual([heldCalls, pooled, r.calls, r.ledger()], [['hand-1'], [], [], []]);
  });
}

test('t2596: a hand run routed local is not fenced by the hold', async () => {
  const r = rig({ hold: { on: true } });
  const heldCalls = [];
  const f = host({ client: r.client, hands: 'off', heldCalls });
  f.h.onMessage({ op: 'suite', measure: f.dir, scope: 'full', files: [], flags: {} });
  assert.deepStrictEqual([(await f.done).run, heldCalls], ['local', []]);
});

test('t2596: a hand run whose resubmit the hold declined is answered held, and the seat is recorded', async () => {
  const hold = { on: false };
  const r = rig({ hold, script: { p1: { restart: true } }, onPost: () => { hold.on = true; } });
  const heldCalls = [];
  const f = host({ client: r.client, heldCalls });
  f.h.onMessage({ op: 'suite', measure: f.dir, scope: 'full', files: [], flags: {} });
  assert.deepStrictEqual(await f.done, { run: 'held', runner: 'runner-1', why: 'runner restarted; not resubmitted: a restart is waiting on this host, so no new suite run starts here' });
  assert.deepStrictEqual(heldCalls, ['hand-1']);
});

function noticeRig() {
  const file = path.join(mkTmpRoot('suite-hold-notice-'), 'suite-hold-notices.json');
  const clock = { t: 5000 };
  const warns = [];
  const mk = () => createSuiteHoldNotice({ file, now: () => clock.t, log: { warn: (tag, msg) => warns.push(msg) } });
  const told = [];
  const deliver = (seat, text) => { told.push([seat, text]); return true; };
  return { file, clock, mk, told, deliver, warns };
}

test('t2596: several refusals of one seat in one hold, released without a restart, tell the seat once with the dropped wording', () => {
  const n = noticeRig();
  const a = n.mk();
  assert.deepStrictEqual([a.refused('hand-1', 'tm'), a.refused('hand-1', 'tm'), a.refused('hand-2', 'tm')], [true, false, true]);
  assert.strictEqual(a.flush(n.deliver), 0, 'nothing is told while the hold is up');
  assert.strictEqual(a.ended('dropped'), 2);
  assert.strictEqual(a.flush(n.deliver), 2);
  assert.strictEqual(a.flush(n.deliver), 0);
  const DROPPED = 'clodex-run-tests: the restart that was waiting on this host was dropped, so the host did not restart. Your run refused while it waited was never measured; run clodex-run-tests again now.';
  assert.deepStrictEqual(n.told, [['hand-1', DROPPED], ['hand-2', DROPPED]]);
  assert.strictEqual(suiteHoldNoticeText('dropped'), DROPPED);
});

test('t2596: a refusal survives the relaunch on disk and the seat is told once with the restarted wording, after it comes back', () => {
  const n = noticeRig();
  n.mk().refused('hand-1', 'tm');
  const after = n.mk();
  after.boot();
  let live = false;
  const deliver = (seat, text) => (live ? n.deliver(seat, text) : false);
  assert.strictEqual(after.flush(deliver), 0, 'a seat that is not back yet keeps its notice');
  live = true;
  assert.strictEqual(after.flush(deliver), 1);
  assert.strictEqual(n.mk().flush(deliver), 0);
  assert.deepStrictEqual(n.told, [['hand-1', 'clodex-run-tests: the restart that was waiting on this host has happened. Your run refused while it waited was never measured; run clodex-run-tests again now.']]);
});

test('t2596: the cancelled wording names the cancel', () => {
  assert.strictEqual(suiteHoldNoticeText('cancelled'),
    'clodex-run-tests: the restart that was waiting on this host was cancelled, so the host did not restart. Your run refused while it waited was never measured; run clodex-run-tests again now.');
});

test('suite hold notices: a cut file is moved aside and its bytes are kept', () => {
  for (const [bytes, why] of [['{"seats":[{"seat":"hand-1","at":50', 'could not be parsed'], ['{"seats":1}', 'has the wrong shape']]) {
    const n = noticeRig();
    fs.writeFileSync(n.file, bytes);
    const a = n.mk();
    assert.strictEqual(a.boot(), 0);
    assert.strictEqual(a.refused('hand-2', 'tm'), true);
    const aside = fs.readdirSync(path.dirname(n.file)).filter((f) => f.startsWith('suite-hold-notices.json.corrupt-'));
    assert.strictEqual(aside.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(path.dirname(n.file), aside[0]), 'utf8'), bytes);
    assert.deepStrictEqual(n.warns, [`suite-hold-notices.json ${why}; moved aside to ${aside[0]}`]);
  }
});

test('suite hold notices: a file that cannot be opened is left in place and is not overwritten', { skip: process.getuid && process.getuid() === 0 }, () => {
  const n = noticeRig();
  fs.writeFileSync(n.file, '{"seats":[{"seat":"hand-1","at":5000,"ended":null}]}\n');
  fs.chmodSync(n.file, 0);
  const a = n.mk();
  assert.strictEqual(a.boot(), 0);
  assert.strictEqual(a.refused('hand-2', 'tm'), false);
  assert.strictEqual(a.flush(n.deliver), 0);
  fs.chmodSync(n.file, 0o600);
  assert.strictEqual(a.refused('hand-2', 'tm'), false);
  assert.strictEqual(fs.readFileSync(n.file, 'utf8'), '{"seats":[{"seat":"hand-1","at":5000,"ended":null}]}\n');
  assert.deepStrictEqual(n.warns, ['suite-hold-notices.json could not be read (EACCES); saves to it are refused']);
});
