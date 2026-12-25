'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { roundsAt, LANDED, ACCEPT, addMergeTicket, boxMergeClient } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests } = require('./lib/run-ahead');
const { writeBox } = require('../team-box');

const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };
const REGEN = [{ file: 'web-dist/index.html', script: 'build:web', gen: ['scripts/build-web.js'] }];
const REBUILT = [{ file: 'web-dist/index.html', script: 'build:web' }];
const ahead = aheadTests(2);

function pair(suites, { batch = 2, ...over } = {}) {
  const c = fixture.candidateFixture(suites, { ...over, more: [[2, 'file-2.txt', '2\n']], ticketOver: QUEUED });
  if (batch) c.f.team.mergeBatch = batch;
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { rounds: roundsAt(c.repo.tips[2]), ...QUEUED });
  c.row = (id) => c.f.tstore.load(c.f.team.root).find((t) => t.id === id);
  c.settle = async () => { for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; } };
  c.go = async () => { for (const id of ['t1', 't2']) c.f.m._queueAutoMerge(c.f.team, id, { ...LANDED, reworkRound: 0 }, ACCEPT); await c.settle(); };
  c.noteOf = (id) => c.f.landed().filter((g) => g.body.startsWith(`[ticket ${id} MERGED]`)).map((g) => g.body);
  return c;
}

function onRunner(c) {
  const { f } = c;
  const green = boxMergeClient('green', []);
  f.deps.getSuiteClient = () => green.client;
  f.deps.boxDecideTimers = { setTimeout: () => null, clearTimeout: () => {} };
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on', fallback: 'hold' };
  f.team.dir = mkTmpRoot('clodex-merge-regen-box-');
  writeBox(f.team.dir, green.def);
  f.m._scheduleMergeRetry = (fn) => { setImmediate(fn); return null; };
}

const regenShape = (o) => ({ regenPaths: o.regenPaths, link: typeof (o.regenRun || {}).link, env: typeof (o.regenRun || {}).env, tips: o.tips ? o.tips.length : 1 });

test('t3172: a team with regenPaths passes them, with a linker and an env, on the single candidate build and on the batch build', ahead(async () => {
  const single = pair(['green'], { batch: null });
  single.f.team.regenPaths = REGEN;
  await single.go();
  assert.deepStrictEqual(single.asked.map(regenShape), [
    { regenPaths: REGEN, link: 'function', env: 'object', tips: 1 },
    { regenPaths: REGEN, link: 'function', env: 'object', tips: 1 },
  ]);
  assert.strictEqual(single.asked[0].regenRun.env.PATH, process.env.PATH, 'the env is the process env (less credentials)');
  const deps = path.join(single.f.team.root, 'node_modules');
  fs.mkdirSync(deps, { recursive: true });
  const scratch = mkTmpRoot('clodex-merge-regen-link-');
  assert.deepStrictEqual([single.asked[0].regenRun.link(scratch), fs.readlinkSync(path.join(scratch, 'node_modules'))], [null, deps], 'the linker is the worktree node_modules link');
  const batch = pair(['green']);
  batch.f.team.regenPaths = REGEN;
  await batch.go();
  assert.deepStrictEqual(batch.asked.map(regenShape), [{ regenPaths: REGEN, link: 'function', env: 'object', tips: 2 }]);
  assert.deepStrictEqual([batch.row('t1').state, batch.row('t2').state, batch.noteOf('t1').length, batch.noteOf('t2').length], ['done', 'done', 1, 1], 'ENTER: both landed');
}));

test('t3172: with a gate:on test runner deciding the suite the build gets neither regenPaths nor regenRun, and _regenBuild says so directly', ahead(async () => {
  const c = pair(['green']);
  c.f.team.regenPaths = REGEN;
  onRunner(c);
  await c.go();
  assert.ok(c.asked.length >= 1, 'ENTER: a candidate was built');
  assert.deepStrictEqual(c.asked.map((o) => ['regenPaths' in o, 'regenRun' in o]), c.asked.map(() => [false, false]));
  const team = { ...c.f.team, regenPaths: REGEN };
  assert.deepStrictEqual(c.f.m._regenBuild({ ...team, testRunner: { peer: 'r', gate: 'on' } }), {});
  assert.deepStrictEqual(Object.keys(c.f.m._regenBuild({ ...team, testRunner: { peer: 'r', gate: 'shadow' } })), ['regenPaths', 'regenRun']);
  assert.deepStrictEqual(c.f.m._regenBuild({ ...team, regenPaths: undefined }), {});
}));

test('t3172: a batch whose second merge was rebuilt records regenerated on that ticket alone, and its MERGED notice names the file and its script', ahead(async () => {
  const c = pair(['green']);
  const orig = c.f.deps.gitWorktree.buildMergeCandidate;
  c.f.deps.gitWorktree.buildMergeCandidate = async (o) => {
    const r = await orig(o);
    if (r.ok && r.merges && r.merges.length === 2) { r.regenerated = REBUILT; r.merges[1].regenerated = REBUILT; }
    return r;
  };
  await c.go();
  assert.deepStrictEqual([c.asked.length, c.row('t1').mergeCandidate.merged, c.row('t2').mergeCandidate.merged], [1, {}, { regenerated: REBUILT }]);
  assert.doesNotMatch(c.noteOf('t1')[0], /regen-paths/);
  assert.match(c.noteOf('t2')[0], /web-dist\/index\.html \(rebuilt by npm run build:web\) conflicted with a change another ticket merged first; the file\(s\) are on the team's regen-paths, so the loop rebuilt them in the would-be merge and the suite ran on the result\./);
}));

test('t3172: a single candidate that was rebuilt records regenerated on its ticket and its MERGED notice names the file and its script', ahead(async () => {
  const c = pair(['green'], { batch: null });
  const orig = c.f.deps.gitWorktree.buildMergeCandidate;
  c.f.deps.gitWorktree.buildMergeCandidate = async (o) => {
    const r = await orig(o);
    if (r.ok) r.regenerated = REBUILT;
    return r;
  };
  await c.go();
  assert.deepStrictEqual([c.asked.length, c.row('t1').mergeCandidate.merged, c.row('t2').mergeCandidate.merged], [2, { regenerated: REBUILT }, { regenerated: REBUILT }]);
  for (const id of ['t1', 't2']) assert.match(c.noteOf(id)[0], /web-dist\/index\.html \(rebuilt by npm run build:web\) conflicted with a change another ticket merged first/);
}));
