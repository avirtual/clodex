'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { git, roundsAt, LANDED, ACCEPT, addMergeTicket, holdOf } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');

const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };
const ON = { ...LANDED, reworkRound: 0 };

function withManifest(suites, over = {}) {
  const now = { team: null, names: ['team'] };
  const c = fixture.candidateFixture(suites, {
    ...over,
    ticketOver: QUEUED,
    extraDeps: { loadManifest: (n) => { if (n === 'team' && now.team) return now.team; throw new Error(`no team manifest at ${n}/team.json`); }, listTeams: () => now.names },
  });
  now.team = c.f.team;
  c.now = now;
  c.queue = (team, id = 't1') => c.f.m._queueAutoMerge(team, id, ON, ACCEPT);
  c.settle = async () => { for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; } };
  c.head = (ref) => git(c.repo.dir, ['rev-parse', ref]);
  c.parents = (sha) => git(c.repo.dir, ['log', '-1', '--format=%P', sha]).split(' ');
  c.onRelease = () => {
    git(c.repo.dir, ['branch', 'release', c.before]);
    git(c.repo.dir, ['checkout', '-q', 'release']);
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

test('t3111: _mergesWaiting — a second ticket queued after the trunk changed is tested with the first as a pair on the new trunk', async () => {
  const c = withManifest(['green'], { more: [[2, 'file-2.txt', '2\n']] });
  c.f.team.mergeBatch = 2;
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { rounds: roundsAt(c.repo.tips[2]), ...QUEUED });
  c.queue({ ...c.f.team, trunk: 'master' }, 't1');
  c.f.team.trunk = 'release';
  c.onRelease();
  c.queue(c.f.team, 't2');
  await c.settle();
  const tips = c.asked.map((o) => (o.tips ? o.tips.map((x) => x.tip) : [o.tip]));
  assert.deepStrictEqual([c.f.esc().length, tips, c.published.map((p) => p.trunk)], [0, [[c.repo.tips[1], c.repo.tips[2]]], [c.before]]);
  assert.deepStrictEqual([c.f.masterHead(), c.parents(c.head('release^1'))[0], c.parents(c.head('release'))[1]], [c.before, c.before, c.repo.tips[2]]);
  assert.deepStrictEqual(c.f.landed().map((g) => /^\[ticket (\S+) MERGED\] \S+ → (\S+) /.exec(g.body).slice(1)), [['t1', 'release'], ['t2', 'release']]);
});

test('t3111: _teamNow — a team deleted while its merge waited: a log line, no merge, no notice, and the row no longer waits', async () => {
  const c = withManifest(['green']);
  c.queue(c.f.team);
  c.now.team = null;
  c.now.names = [];
  await c.settle();
  const said = c.f.logs.filter((l) => /was deleted while the merge waited/.test(l.msg)).map((l) => [l.level, l.msg]);
  assert.deepStrictEqual(said, [['info', 'auto-merge for t1 ABANDONED: team "team" was deleted while the merge waited — nothing was merged and nobody is left to tell']]);
  assert.deepStrictEqual([c.f.masterHead(), c.asked.length, c.f.esc().length, c.f.landed().length, c.f.gated.length, holdOf(c.repo)], [c.before, 0, 0, 0, 0, null]);
  assert.deepStrictEqual([c.f.one().mergeWaiting, c.f.one().mergeError, c.f.one().state], [undefined, undefined, 'done']);
});
