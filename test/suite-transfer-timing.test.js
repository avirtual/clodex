'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient, createChannelHost, transferNote } = require('../suite-client');

const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

function rig({ posted = 'awaiting-pack', putMs = 100, commitMs = 50, readMs = 7, resumeAt = 2, view = {}, endBeforeUpload = false } = {}) {
  const clock = { t: 1000 };
  const puts = [];
  const dir = mkTmpRoot('suite-transfer-');
  const conn = {
    suiteAsk: async (method, p) => {
      const at = p.split('?')[0];
      if (at === '/api/suite/info') {
        if (endBeforeUpload) return { status: 200, body: { ok: true, limits: {}, box: null, env: {} } };
        return { status: 200, body: { ok: true, limits: { chunkMax: 6 }, env: { envKey: 'k' } } };
      }
      if (method === 'POST' && at === '/api/suite/jobs') return { status: 200, body: { ok: true, state: posted, have: [] } };
      if (method === 'POST' && at.endsWith('/commit')) {
        clock.t += commitMs;
        return { status: 200, body: { ok: true, state: 'queued' } };
      }
      if (method === 'DELETE') return { status: 200, body: { ok: true } };
      if (p.includes('/output?')) {
        clock.t += readMs;
        const text = p.includes('stream=stdout') ? 'TOTALS: 4 pass, 0 fail, 4 tests\n' : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: TREE, exit: { code: 0, signal: null }, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {}, ...view }] } };
    },
    suitePut: async (p, chunk, headers) => {
      clock.t += putMs;
      const start = Number(/bytes (\d+)-/.exec(headers['Content-Range'])[1]);
      puts.push([start, chunk.length]);
      if (puts.length === resumeAt) return { status: 409, body: { ok: false, have: start } };
      return { status: 200, body: { ok: true, size: start + chunk.length } };
    },
  };
  const client = createSuiteClient({
    getPeerManager: () => ({ get: () => conn }),
    ledgerFile: path.join(dir, 'suite-runs.jsonl'), now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, randomUUID: () => 'run-1',
    snapshot: {
      snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE }),
      releaseSnapshot: () => {},
      buildPack: async () => {
        const file = path.join(dir, 'pack');
        fs.writeFileSync(file, 'packbytes!');
        return { file, bytes: 10, sha256: 'x', over: false };
      },
    },
  });
  return { client, puts, dir };
}

const timing = (rec) => [rec.uploadMs, rec.fetchMs, rec.packWaitMs];

test('t2602: an upload across two chunks with a resumed chunk is timed from the first PUT to the commit answer, and the output read is timed', async () => {
  const r = rig({ view: { packWaitMs: 4321 } });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.strictEqual(out.unknown, null);
  assert.deepStrictEqual(r.puts, [[0, 6], [6, 4], [6, 4]]);
  assert.deepStrictEqual(timing(out.record), [350, 14, 4321]);
});

test('t2602: a job the runner already holds the objects for sends no pack and records uploadMs null', async () => {
  const r = rig({ posted: 'queued' });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.strictEqual(out.unknown, null);
  assert.deepStrictEqual(r.puts, []);
  assert.deepStrictEqual(timing(out.record), [null, 14, null]);
});

test('t2602: an old runner whose view has no packWaitMs leaves the other fields as they were', async () => {
  const r = rig();
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand' });
  assert.deepStrictEqual([out.record.queueMs, out.record.setupMs, out.record.runMs, out.record.outcome], [0, 1, 2, 'pass']);
  assert.deepStrictEqual(timing(out.record), [350, 14, null]);
});

test('t2602: a run that ends before the upload records both transfer durations null', async () => {
  const r = rig({ endBeforeUpload: true });
  const out = await r.client.run({ peer: 'p1', name: 'runner-1', tree: '/w', kind: 'hand', box: true });
  assert.strictEqual(out.unknown, 'runner has no box: not configured');
  assert.deepStrictEqual(r.puts, []);
  assert.deepStrictEqual(timing(out.record), [null, null, null]);
});

test('t2602: transferNote names only the transfers over a minute', () => {
  assert.strictEqual(transferNote({ uploadMs: 60000, fetchMs: 14 }), null);
  assert.strictEqual(transferNote({ uploadMs: null, fetchMs: null }), null);
  assert.strictEqual(transferNote({ uploadMs: 75000, fetchMs: 2000 }), '(sending the tree took 75s)');
  assert.strictEqual(transferNote({ uploadMs: 61000, fetchMs: 180000 }), '(sending the tree took 61s; reading the result took 3m)');
  assert.strictEqual(transferNote(null), null);
});

for (const [label, putMs, want] of [
  ['over a minute', 40000, '(sending the tree took 80s)'],
  ['under a minute', 100, ''],
]) {
  test(`t2602: the hand's reply note carries an upload ${label} only when it is long`, async () => {
    const r = rig({ putMs, resumeAt: 0, commitMs: 0 });
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });
    const h = createChannelHost({
      client: r.client,
      team: { name: 'tm', lead: 'lead-1', root: r.dir, testRunner: { peer: 'runner-1', hands: 'all' } },
      seat: 'hand-1',
      listWorktrees: async () => ({ ok: true, worktrees: [{ path: r.dir }] }),
      resolvePeer: () => ({ peer: 'p1', wire: 'push' }),
      send: (m) => { if (m.run) settle(m); },
      snapshot: { snapshotTree: async () => ({ treeHash: TREE }), releaseSnapshot: () => {} },
    });
    h.onMessage({ op: 'suite', measure: r.dir, scope: 'full', files: [], flags: {} });
    const m = await done;
    assert.strictEqual(m.unknown, null);
    assert.strictEqual(m.note || '', want);
  });
}
