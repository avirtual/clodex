'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, roundsAt, LANDED, ACCEPT, addMergeTicket, holdOf } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const realGit = require('../git-worktree');

const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };
const ON = { ...LANDED, reworkRound: 0 };
const WORK_2 = [[2, 'file-2.txt', '2\n']];

function withManifest(suites, over = {}) {
  const now = { team: null };
  const teamsDir = mkTmpRoot('clodex-teams-');
  fs.mkdirSync(path.join(teamsDir, 'team'));
  const c = fixture.candidateFixture(suites, {
    ...over,
    ticketOver: QUEUED,
    extraDeps: { teamsDir, loadManifest: (n) => { if (n === 'team' && now.team) return now.team; throw new Error(`no team manifest at ${teamsDir}/${n}/team.json`); } },
  });
  now.team = c.f.team;
  c.now = now;
  c.teamsDir = teamsDir;
  c.queue = (team, id = 't1') => c.f.m._queueAutoMerge(team, id, ON, ACCEPT);
  c.settle = async () => { for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; } };
  c.head = (ref) => git(c.repo.dir, ['rev-parse', ref]);
  c.parents = (sha) => git(c.repo.dir, ['log', '-1', '--format=%P', sha]).split(' ');
  c.onRelease = (checkout = true) => {
    git(c.repo.dir, ['branch', 'release', c.before]);
    if (checkout) git(c.repo.dir, ['checkout', '-q', 'release']);
  };
  c.secondTicket = () => {
    c.f.team.mergeBatch = 2;
    addMergeTicket(c.f, c.repo, 't2', 'tl-2', { rounds: roundsAt(c.repo.tips[2]), ...QUEUED });
  };
  c.tipsAsked = () => c.asked.map((o) => (o.tips ? o.tips.map((x) => x.tip) : [o.tip]));
  c.mergedOn = (ref) => git(c.repo.dir, ['log', '--first-parent', '--format=%s', `${c.before}..${ref}`]).split('\n').filter(Boolean).map((s) => s.split(':')[0]);
  c.abandoned = () => c.f.logs.filter((l) => /ABANDONED: team "team"/.test(l.msg)).map((l) => [l.level, l.msg]);
  c.untouched = () => {
    assert.deepStrictEqual([c.f.masterHead(), c.asked.length, c.f.esc().length, c.f.landed().length, c.f.gated.length, holdOf(c.repo)], [c.before, 0, 0, 0, 0, null]);
    assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeError, c.f.one().state], [undefined, undefined, 'done']);
  };
  return c;
}

test('t3111: _teamNow, _autoMergeTicket — the trunk changed while the merge was queued: it lands on the new trunk and the old one stays at base', async () => {
  const c = withManifest(['green']);
  c.queue({ ...c.f.team, trunk: 'master' });
  c.f.team.trunk = 'release';
  c.onRelease();
  await c.settle();
  assert.deepStrictEqual([c.f.esc().length, c.asked.length, c.published.length, c.published[0].trunk], [0, 1, 1, c.before]);
  assert.deepStrictEqual([c.f.masterHead(), c.parents(c.head('release'))], [c.before, [c.before, c.repo.tips[1]]]);
  assert.match(c.f.landed()[0].body, /^\[ticket t1 MERGED\] tl-1 → release as /);
});

test('t3111: _autoMergeTicket — the lane changed to candidate while the merge was queued: the would-be merge is tested before the trunk moves', async () => {
  const c = withManifest(['green'], { lane: 'post' });
  c.queue({ ...c.f.team });
  c.f.team.mergeLane = 'candidate';
  await c.settle();
  assert.deepStrictEqual([c.f.esc().length, c.asked.length, c.candidateRuns().length, c.published.length], [0, 1, 1, 1]);
  assert.deepStrictEqual([c.published[0].trunk, c.candidateRuns()[0].sha === c.f.masterHead(), c.runs.filter((r) => r.cwd === c.repo.dir).length], [c.before, true, 0]);
  assert.strictEqual(c.parents(c.f.masterHead())[0], c.before);
});

test('t3111: _autoMergeTicket — a second ticket queued after the trunk changed is tested with the first as a pair on the new trunk', async () => {
  const c = withManifest(['green'], { more: WORK_2 });
  c.secondTicket();
  c.queue({ ...c.f.team, trunk: 'master' }, 't1');
  c.f.team.trunk = 'release';
  c.onRelease();
  c.queue(c.f.team, 't2');
  await c.settle();
  assert.deepStrictEqual([c.f.esc().length, c.tipsAsked(), c.published.map((p) => p.trunk)], [0, [[c.repo.tips[1], c.repo.tips[2]]], [c.before]]);
  assert.deepStrictEqual([c.f.masterHead(), c.parents(c.head('release^1'))[0], c.parents(c.head('release'))[1]], [c.before, c.before, c.repo.tips[2]]);
  assert.deepStrictEqual(c.f.landed().map((g) => /^\[ticket (\S+) MERGED\] \S+ → (\S+) /.exec(g.body).slice(1)), [['t1', 'release'], ['t2', 'release']]);
});

test('t3111: _mergesWaiting — the trunk changed after the first turn began: the second ticket, queued for the new trunk, is not paired onto the old one', async () => {
  let calls = 0;
  const c = withManifest(['green'], { more: WORK_2, gitOver: { mergeBase: async (...a) => {
    calls += 1;
    if (calls === 1) {
      c.onRelease(false);
      c.now.team = { ...c.f.team, trunk: 'release' };
      c.queue(c.now.team, 't2');
    }
    return realGit.mergeBase(...a);
  } } });
  c.secondTicket();
  c.queue(c.f.team, 't1');
  await c.settle();
  assert.deepStrictEqual([c.tipsAsked(), c.asked[0].tips, c.mergedOn('master'), c.head('release')], [[[c.repo.tips[1]]], undefined, ['Merge t1'], c.before]);
  assert.deepStrictEqual([c.f.landed().length, c.f.esc().length, c.f.one('t2').mergeError], [1, 1, 'on-master']);
  assert.match(c.f.esc()[0].body, /on "master", not the team's trunk release/);
});

test('t3111: _teamNow — a team deleted while its merge waited: a log line, no merge, no notice, and the row no longer waits', async () => {
  const c = withManifest(['green']);
  c.queue(c.f.team);
  c.now.team = null;
  fs.rmSync(path.join(c.teamsDir, 'team'), { recursive: true });
  await c.settle();
  assert.deepStrictEqual(c.abandoned(), [['info', 'auto-merge for t1 ABANDONED: team "team" was deleted while the merge waited — nothing was merged and nobody is left to tell']]);
  c.untouched();
});

test('t3111: _teamNow — a manifest that cannot be read while its folder still exists is not a deletion: the merge proceeds with the queued object', async () => {
  const c = withManifest(['green']);
  c.queue(c.f.team);
  c.now.team = null;
  await c.settle();
  assert.deepStrictEqual([c.abandoned(), c.f.esc().length, c.f.landed().length, c.published.length, c.parents(c.f.masterHead())], [[], 0, 1, 1, [c.before, c.repo.tips[1]]]);
});

test('t3111: _teamNow — a team re-created on another root while its merge waited merges nothing', async () => {
  const c = withManifest(['green']);
  c.queue(c.f.team);
  c.now.team = { ...c.f.team, root: `${c.repo.dir}-elsewhere` };
  await c.settle();
  assert.deepStrictEqual(c.abandoned(), [['info', `auto-merge for t1 ABANDONED: team "team" now has the root ${c.repo.dir}-elsewhere, not ${c.repo.dir} while the merge waited — nothing was merged and nobody is left to tell`]]);
  c.untouched();
});
