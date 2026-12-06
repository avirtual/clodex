'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient, createChannelHost } = require('../suite-client');

const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const WITHDRAWN = 'runner runner-1: job not started; withdrawn: a restart is waiting on this host, so no new suite run starts here';
const CANCELLED = { state: 'done', reason: 'cancelled', exit: null, queueMs: null };

function rig({ hold = { on: false }, posted = 'queued', polls = ['done'], onInfo = null, onPost = null, onPoll = null, cancelOk = true, infoDown = 0 } = {}) {
  const clock = { t: 1000 };
  const calls = [];
  const packs = [];
  let n = 0;
  const dir = mkTmpRoot('suite-withdraw-');
  const jobOf = (id, entry) => {
    const e = typeof entry === 'string' ? { state: entry } : entry;
    const done = e.state === 'done' ? { exit: { code: 0, signal: null }, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {} } : {};
    return { id, treeHash: TREE, ...done, ...e };
  };
  const conn = {
    suiteAsk: async (method, p) => {
      const at = p.split('?')[0];
      calls.push(`${method} ${at}`);
      if (at === '/api/suite/info') {
        if (onInfo) onInfo();
        if (count(calls, INFOS) <= infoDown) return { status: 0, body: null, error: 'socket closed' };
        return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
      }
      if (method === 'POST' && at === '/api/suite/jobs') {
        if (onPost) onPost();
        return { status: 200, body: { ok: true, state: posted, have: [] } };
      }
      if (method === 'POST') return { status: 200, body: { ok: true } };
      if (method === 'DELETE') return cancelOk ? { status: 200, body: { ok: true } } : { status: 200, body: { ok: false, error: 'job already running' } };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? 'TOTALS: 4 pass, 0 fail, 4 tests\n' : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      n += 1;
      if (onPoll) onPoll(n);
      const entry = polls[Math.min(n, polls.length) - 1];
      if (entry === 'BAD') return { status: 200, body: { ok: false, error: 'busy' } };
      return { status: 200, body: { ok: true, jobs: [jobOf(id, entry)] } };
      return { status: 200, body: { ok: true, jobs: [jobOf(id, polls[Math.min(n, polls.length) - 1])] } };
    },
    suitePut: async (p, chunk, headers) => {
      calls.push(`PUT ${p}`);
      const end = Number(/-(\d+)\//.exec(headers['Content-Range'])[1]);
      return { status: 200, body: { ok: true, size: end + 1 } };
    },
  };
  const ledgerFile = path.join(dir, 'suite-runs.jsonl');
  const compareFile = path.join(dir, 'suite-compare.jsonl');
  const client = createSuiteClient({
    getPeerManager: () => ({ get: () => conn }),
    ledgerFile, compareFile, now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, randomUUID: () => 'run-1',
    snapshot: {
      snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }),
      releaseSnapshot: () => {},
      buildPack: async () => {
        const file = path.join(dir, `pack-${packs.length}`);
        fs.writeFileSync(file, 'packbytes!');
        packs.push(file);
        return { file, bytes: 10, sha256: 'x', over: false };
      },
    },
    hostHeld: () => hold.on,
  });
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { client, calls, packs, hold, ledger: () => lines(ledgerFile), compare: () => lines(compareFile) };
}

const count = (calls, re) => calls.filter((c) => re.test(c)).length;
const DELETES = /^DELETE /;
const SUBMITS = /^POST \/api\/suite\/jobs$/;
const PUTS = /^PUT /;
const INFOS = /^GET \/api\/suite\/info$/;

for (const [label, state] of [['queued on the runner', 'queued'], ['waiting for its box build', 'build']]) {
  test(`t2597: a run ${label} when the fence comes up is cancelled, answered hostHeld with a withdrawn end row, and leaves outboundRuns at once`, async () => {
    const seen = [];
    const hold = { on: false };
    const r = rig({
      hold, polls: [state, CANCELLED],
      onPoll: (n) => { seen.push(r.client.outboundRuns().length); if (n === 1) hold.on = true; },
    });
    const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
    assert.deepStrictEqual(seen, [1, 0], 'listed while waiting, unlisted once withdrawn');
    assert.deepStrictEqual([out.hostHeld, out.unknown, out.res, count(r.calls, DELETES)], [true, WITHDRAWN, null, 1]);
    const end = r.ledger().find((x) => x.phase === 'end');
    assert.deepStrictEqual([end.outcome, end.reason], ['unknown', WITHDRAWN]);
    assert.deepStrictEqual(r.client.outboundRuns(), []);
  });
}

test('t2597: a fence that comes up after the info answer withdraws the run before the submit', async () => {
  const hold = { on: false };
  const r = rig({ hold, onInfo: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'verify' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, count(r.calls, SUBMITS), count(r.calls, DELETES)], [true, WITHDRAWN, 0, 0]);
  assert.deepStrictEqual(r.ledger().map((x) => [x.phase, x.reason]), [['end', WITHDRAWN]]);
});

test('t2597: a fence that comes up while the info ask waits for an unreachable runner stops the ask without asking again', async () => {
  const hold = { on: false };
  const r = rig({ hold, infoDown: 1, onInfo: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'verify' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, count(r.calls, INFOS), count(r.calls, SUBMITS)], [true, WITHDRAWN, 1, 0]);
});

test('t2597: a box build the runner has started (queueMs set) is not cancelled when the fence comes up; its result is delivered', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: [{ state: 'build', queueMs: 5 }, 'done'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'verify' });
  assert.strictEqual(hold.on, true, 'ENTER: the fence came up mid-build');
  assert.deepStrictEqual([out.hostHeld, count(r.calls, DELETES)], [undefined, 0]);
  assert.strictEqual(out.record.pass, 4);
});

test('t2597: a poll that fails after a confirmed withdrawal still ends the run hostHeld', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', 'BAD'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, count(r.calls, DELETES)], [true, WITHDRAWN, 1]);
});

test('t2597: a withdrawn job seen running while its kill lands writes no start row', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', 'running', CANCELLED], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.hostHeld, out.unknown], [true, WITHDRAWN]);
  assert.deepStrictEqual(r.ledger().map((x) => x.phase), ['end']);
});

test('t2597: a run resubmitted after a withdrawal answered runner-restart, with the fence down, is waited for again', async () => {
  const hold = { on: false };
  const r = rig({
    hold, polls: ['queued', { state: 'done', reason: 'runner-restart', exit: null }, 'queued', 'done'],
    onPoll: (n) => { hold.on = n === 1; },
  });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, out.record.outcome, count(r.calls, SUBMITS), count(r.calls, DELETES)], [undefined, null, 'pass', 2, 1]);
});

test('t2597: a fence that comes up while the pack is owed cancels the job and uploads nothing', async () => {
  const hold = { on: false };
  const r = rig({ hold, posted: 'awaiting-pack', polls: ['queued', 'done'], onPost: () => { hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, r.packs.length, count(r.calls, PUTS), count(r.calls, DELETES)], [true, WITHDRAWN, 0, 0, 1]);
});

test('t2597: without the fence a run owing its pack uploads and finishes', async () => {
  const r = rig({ posted: 'awaiting-pack', polls: ['queued', 'done'] });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.unknown, out.record.outcome, count(r.calls, PUTS), count(r.calls, DELETES)], [null, 'pass', 1, 0]);
});

test('t2597: a job the runner reports started is not cancelled when the fence comes up; its result is delivered', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['running', 'done'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.strictEqual(hold.on, true, 'ENTER: the fence came up mid-wait');
  assert.deepStrictEqual([out.hostHeld, out.unknown, out.record.outcome, out.record.pass, count(r.calls, DELETES)], [undefined, null, 'pass', 4, 0]);
});

test('t2597: a withdrawal cancel that lands after the job finished delivers the result', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', 'done'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.strictEqual(count(r.calls, DELETES), 1, 'ENTER: the withdrawal cancel was sent');
  assert.deepStrictEqual([out.hostHeld, out.unknown, out.record.outcome, out.record.pass], [undefined, null, 'pass', 4]);
});

test('t2597: a withdrawal cancel the runner refuses because the job started keeps the run waiting for its result', async () => {
  const hold = { on: false };
  const r = rig({ hold, cancelOk: false, polls: ['queued', 'running', 'done'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.hostHeld, out.unknown, out.record.outcome, count(r.calls, DELETES)], [undefined, null, 'pass', 1]);
});

test('t2597: a queued post-merge run is left alone when the fence comes up', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', 'done'], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'post-merge' });
  assert.strictEqual(hold.on, true, 'ENTER: the fence came up mid-wait');
  assert.deepStrictEqual([out.hostHeld, out.unknown, out.record.outcome, count(r.calls, DELETES)], [undefined, null, 'pass', 0]);
});

test('t2597: a shadow run withdrawn mid-wait is recorded as skipped host-hold, with no comparison row', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', CANCELLED], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const sh = await r.client.shadow({ peer: 'p1', name: 'runner-1', wire: 'push', tree: '/w', kind: 'verify', team: 'tm', ticket: 't1' });
  sh.local({ outcome: 'pass', pass: 4, fail: 0, tests: 4, failing: [] });
  for (let i = 0; i < 200 && !r.compare().length; i += 1) await new Promise((res) => setImmediate(res));
  assert.strictEqual(count(r.calls, DELETES), 1, 'ENTER: the queued shadow job was withdrawn');
  assert.deepStrictEqual(r.compare().map((x) => ({ ...x, at: '<at>' })), [{
    at: '<at>', team: 'tm', kind: 'verify', ticket: 't1', wire: 'push', runner: 'runner-1', skipped: 'host-hold',
    agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null,
  }]);
});

test('t2597: a hand run withdrawn mid-wait is answered held and the seat is recorded for the notice', async () => {
  const hold = { on: false };
  const r = rig({ hold, polls: ['queued', CANCELLED], onPoll: (n) => { if (n === 1) hold.on = true; } });
  const dir = fs.realpathSync(mkTmpRoot('suite-withdraw-tree-'));
  const heldCalls = [];
  let settle;
  const done = new Promise((res) => { settle = res; });
  const h = createChannelHost({
    client: r.client,
    team: { name: 'tm', lead: 'lead-1', root: dir, testRunner: { peer: 'runner-1', hands: 'all' } },
    seat: 'hand-1',
    listWorktrees: async () => ({ ok: true, worktrees: [{ path: dir }] }),
    resolvePeer: () => ({ peer: 'p1', wire: 'push' }),
    send: (m) => { if (m.run) settle(m); },
    onHostHeld: () => heldCalls.push('hand-1'),
  });
  h.onMessage({ op: 'suite', measure: dir, scope: 'full', files: [], flags: {} });
  assert.deepStrictEqual(await done, { run: 'held', runner: 'runner-1', why: WITHDRAWN });
  assert.deepStrictEqual(heldCalls, ['hand-1']);
});
