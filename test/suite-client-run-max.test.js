'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient } = require('../suite-client');

const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MIN = 60 * 1000;

const stubSnap = () => ({
  snapshotTree: async () => ({ treeHash: TREE, head: HEAD, headTree: TREE, tmpDir: null }),
  buildPack: async () => ({ file: null, bytes: 0 }),
  releaseSnapshot: () => {},
});

function stubConn(info) {
  const posts = [];
  const conn = {
    suiteAsk: async (method, p, body) => {
      if (p === '/api/suite/info') return info;
      if (method === 'POST') { posts.push(JSON.parse(JSON.stringify(body))); return { status: 200, body: { ok: true, state: 'queued' } }; }
      if (method === 'DELETE') return { status: 200, body: { ok: true } };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? 'TOTALS: 7 pass, 0 fail, 7 tests\n' : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: TREE, exit: { code: 0, signal: null }, reason: null, queueMs: 0, setupMs: 1, runMs: 2, out: {} }] } };
    },
  };
  return { conn, posts };
}

async function runWith(info, opts) {
  const { conn, posts } = stubConn(info);
  const client = createSuiteClient({ getPeerManager: () => ({ get: (id) => (id === 'p1' ? conn : null) }), snapshot: stubSnap(), randomUUID: () => 'run-1', sleep: async () => {} });
  const tree = fs.realpathSync(mkTmpRoot('run-max-'));
  const out = await client.run({ peer: 'p1', name: 'runner-1', tree, kind: 'verify', team: 'tm', ticket: 't1', budgetMs: 10 * MIN, ...opts });
  return { out, posts };
}

const OLD_INFO = { status: 200, body: { ok: true, limits: { packMaxBytes: 1 << 30 }, env: { envKey: 'k' }, lanes: { maxMs: 90 * MIN } } };
const NEW_INFO = { status: 200, body: { ok: true, limits: { packMaxBytes: 1 << 30, maxTimeoutMs: 5400000 }, env: { envKey: 'k' }, lanes: { maxMs: 90 * MIN } } };

const ROWS = [
  ['a runner advertising no maximum and runMs 60', OLD_INFO, { timeoutMs: 60 * MIN }, null,
    'runner runner-1 stops a run without a lane at 36 min (its info advertises no maximum, so it is an older runner) and the team\'s runner run: is 60 min; the job was not sent — lower run: or update the runner'],
  ['a runner advertising 90 and runMs 60', NEW_INFO, { timeoutMs: 60 * MIN }, 3600000, null],
  ['a runner advertising 90 and runMs 91', NEW_INFO, { timeoutMs: 91 * MIN }, null,
    'runner runner-1 stops a run without a lane at 90 min and the team\'s runner run: is 91 min; the job was not sent — lower run: or update the runner'],
  ['a runner advertising no maximum and runMs 36', OLD_INFO, { timeoutMs: 36 * MIN }, 2160000, null],
  ['a runner advertising no maximum and no runMs', OLD_INFO, {}, null, null],
  ['a runner advertising no maximum and a 60-minute lane', OLD_INFO, { timeoutMs: 60 * MIN, lane: { name: 'long', argv: [] } }, 3600000, null],
];

for (const [name, info, opts, sentTimeout, why] of ROWS) {
  test(`t3127: ${name} ${why ? 'is not submitted and the run is undecided naming the runner, its maximum and the setting' : 'is submitted as asked'}`, async () => {
    const { out, posts } = await runWith(info, opts);
    if (why) {
      assert.deepStrictEqual([posts.length, out.unknown, out.refused], [0, why, undefined]);
      return;
    }
    assert.strictEqual(posts.length, 1, 'ENTER: the job was submitted');
    assert.deepStrictEqual([posts[0].timeoutMs, out.unknown], [sentTimeout, null]);
  });
}
