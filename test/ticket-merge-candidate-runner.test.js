'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { holdOf, leadVerb, boxMergeClient } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture, isCandidate } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { writeBox } = require('../team-box');
const { createSuiteClient } = require('../suite-client');

const NAMES = ['CLODEX_MERGE_SHA', 'CLODEX_MERGE_BASE'];
const TEAM_ENV = { TEAM: 'x', CLODEX_MERGE_SHA: 'team value' };

function routed(lane, { gate = 'on', results = [] } = {}) {
  const c = candidateFixture(['green'], { lane });
  const { f } = c;
  const sent = [];
  const b = boxMergeClient('green', []);
  const take = (o) => { sent.push({ kind: o.kind, inScratch: isCandidate(o.tree), env: o.env }); };
  f.deps.getSuiteClient = () => ({
    ...b.client,
    run: async (o) => { take(o); return results.length ? results.shift() : b.client.run(o); },
    shadow: async (o) => { take(o); return null; },
  });
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate, env: TEAM_ENV, fallback: 'hold' };
  f.team.dir = mkTmpRoot('clodex-box-merge-env-');
  writeBox(f.team.dir, b.def);
  return { c, sent };
}

const undecided = () => ({ unknown: 'cancelled on runner', res: null, record: null });

test('t3018: _boxDecide — a candidate suite tells the runner the candidate and the trunk it was built on, over any team value', async () => {
  const { c, sent } = routed('candidate');
  await c.run();
  assert.strictEqual(c.built.length, 1);
  assert.deepStrictEqual(sent, [{ kind: 'post-merge', inScratch: true, env: { TEAM: 'x', CLODEX_MERGE_SHA: c.built[0].sha, CLODEX_MERGE_BASE: c.before } }]);
});

test('t3024: _cancelBoxRuns — a reject during a candidate suite on the runner cancels its job; a reconcile or a runner change before that does not', async () => {
  const { c } = routed('candidate');
  const { f } = c;
  f.deps.boxDecideGuardMs = 4000;
  const cancelled = [];
  let submitted = null;
  const there = new Promise((r) => { submitted = r; });
  const client = f.deps.getSuiteClient();
  f.deps.getSuiteClient = () => ({
    ...client,
    run: (o) => new Promise(() => { o.onSubmitted({ jobId: 'j1' }); submitted(); }),
    cancel: async (peer, id) => { cancelled.push(id); return { ok: true }; },
  });
  const done = c.run();
  await there;
  f.m._reconcileTickets(f.team);
  f.m._cancelBoxRuns(f.team, 'gate-off', f.team);
  await new Promise(setImmediate);
  assert.deepStrictEqual([cancelled, f.one().mergeWaiting], [[], 'testing-candidate'], 'ENTER: the job still runs');
  f.m._taskReject(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'reject', id: 't1', body: 'not yet' }, () => {});
  await done;
  assert.deepStrictEqual([cancelled, f.one().state, f.one().mergeWaiting, f.masterHead(), f.esc().length, c.scratch()], [['j1'], 'open', undefined, c.before, 0, [1, 0]]);
});

test('t3018: in the post lane the post-merge suite and a re-verify tell the runner the merge and its first parent', async () => {
  const { c, sent } = routed('post', { results: [undecided()] });
  await c.run();
  assert.strictEqual(holdOf(c.repo).state, 'unverified', 'ENTER: held');
  const sha = c.f.masterHead();
  await leadVerb(c.f, 'verify');
  assert.deepStrictEqual(sent, Array(2).fill({ kind: 'post-merge', inScratch: false, env: { TEAM: 'x', CLODEX_MERGE_SHA: sha, CLODEX_MERGE_BASE: c.before } }));
});

test('t3018: _shadowSubmit — a merge suite the runner only shadows carries the same two values', async () => {
  const { c, sent } = routed('candidate', { gate: 'shadow' });
  await c.run();
  assert.deepStrictEqual(sent.map((s) => NAMES.map((k) => s.env[k])), [[c.built[0].sha, c.before]]);
});

test('t3018: a verify on the branch and a staging check get neither value from the loop', async () => {
  const { c, sent } = routed('candidate');
  c.f.team.testRunner.env = { TEAM: 'x' };
  await c.f.m._runTicketSuite(c.f.team, c.f.one(), c.repo.dir, {});
  await c.f.m._runTicketSuite(c.f.team, { id: 'staging-check' }, c.repo.dir, { merge: true, kind: 'staging-check' });
  assert.deepStrictEqual(sent.map((s) => [s.kind, s.env]), [['verify', { TEAM: 'x' }], ['post-merge', { TEAM: 'x' }]]);
});

test('t3018: takenEnv — the client sends the two names only to a runner that says it takes them', async () => {
  const posted = {};
  for (const [who, jobEnv] of [['new', NAMES], ['old', undefined]]) {
    const conn = {
      suiteAsk: async (method, p, body) => {
        if (p === '/api/suite/info') return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' }, jobEnv } };
        if (method === 'POST') { posted[who] = typeof body === 'string' ? JSON.parse(body) : body; return { status: 400, body: { ok: false, error: 'stop here' } }; }
        return { status: 200, body: { ok: true } };
      },
    };
    const client = createSuiteClient({
      getPeerManager: () => ({ get: () => conn }), sleep: async () => {},
      snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'a'.repeat(40) }), releaseSnapshot: () => {} },
    });
    await client.run({ peer: 'p1', tree: '/w', kind: 'post-merge', team: 'team', ticket: 't1', scope: 'full', env: { TEAM: 'x', CLODEX_MERGE_SHA: 'c'.repeat(40), CLODEX_MERGE_BASE: 'd'.repeat(40) } });
  }
  assert.deepStrictEqual([posted.new.env, posted.old.env], [{ TEAM: 'x', CLODEX_MERGE_SHA: 'c'.repeat(40), CLODEX_MERGE_BASE: 'd'.repeat(40) }, { TEAM: 'x' }]);
});
