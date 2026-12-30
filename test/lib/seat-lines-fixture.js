'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkTmpRoot } = require('./tmp-roots');
const { git, mkRepo, mkMerge, ACCEPT } = require('./ticket-auto-merge-fixture');
const { projectDirFor, workDirFor } = require('../../clodex-paths');
const { reviewBeginLine } = require('../../ticket-review-scope');

const HAND = 'team-hand';
const REWORK = 'VERDICT: REWORK\n\nMUST-FIX\n- the widget still leaks\n';

const until = async (what, ready) => {
  for (let i = 0; i < 200000 && !ready(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(ready(), `ENTER: ${what}`);
};

function seatWorld({ on = false, split = true, reason = null, ticketOver = {}, extraDeps = {} } = {}) {
  const repo = mkRepo();
  const wt = path.join(repo.dir, 'wt');
  git(repo.dir, ['worktree', 'add', '-q', wt, 'tl-1']);
  const workRoot = path.join(mkTmpRoot('clodex-work-'), 'data-work');
  const work = { state: { root: workRoot, split, usable: reason === null, reason }, checks: 0 };
  const f = mkMerge({ repo, extraDeps: { getWorkRoot: () => work.state, recheckWorkRoot: () => { work.checks += 1; return work.state; }, seatFolderSplit: () => on, ...extraDeps }, ticketOver: {
    state: 'open', loopStep: undefined, startedAt: null, closedAt: null, closedBy: null, report: undefined, reportedBy: undefined, rounds: undefined, assignee: 'hand', role: undefined, openedAt: 1, ...ticketOver,
  } });
  const said = [];
  const gated = f.m._gatedDeliver;
  f.m._gatedDeliver = (target, sender, body, ...rest) => {
    said.push({ to: target, text: body });
    return gated(target, sender, body, ...rest);
  };
  f.m._handleTeamReview = (session, scope, opts) => {
    said.push({ to: 'reviewer', text: scope }, { to: 'reviewer', text: reviewBeginLine('claude', opts.attach) });
    f.reviewer('team-reviewer-1', opts.ticketId);
  };
  const w = { f, m: f.m, team: f.team, repo, wt, workRoot, work, said, projects: path.join(f.home, 'projects'),
    host: projectDirFor(f.home, f.team.root), seat: workDirFor(workRoot, f.team.root) };
  w.add = (row) => f.tstore.save(f.team.root, [...f.tstore.load(f.team.root), { state: 'open', assignee: HAND, role: 'hand', openedAt: 2, startedAt: 2, lastActivityAt: 2, ...row }]);
  w.sess = (name) => f.m.sessions.get(name);
  w.verb = async (sub, by, intent) => {
    const replies = [];
    await f.m[sub](w.sess(by), f.team, { type: 'task', id: 't1', ...intent }, (m) => replies.push(m));
    return replies.join('\n');
  };
  w.commit = (name) => {
    fs.writeFileSync(path.join(wt, name), `${name}\n`);
    git(wt, ['add', name]);
    git(wt, ['commit', '-q', '-m', name]);
  };
  w.toHand = () => said.filter((s) => s.to === HAND).map((s) => s.text);
  w.toReviewer = () => said.filter((s) => s.to === 'reviewer').map((s) => s.text);
  return w;
}

async function dispatchToAccept(w) {
  const { f, m, team } = w;
  const heard = (re) => () => w.toHand().some((t) => re.test(t));
  team.mergeLane = 'review-first';
  const started = await w.verb('_taskAssign', 'lead', { who: 'hand' });
  assert.strictEqual(w.toHand().length, 1, `ENTER: the dispatch: ${started}`);

  w.add({ id: 't2', spec: 'and this one — tasks/second', taskDir: 'tasks/second' });
  w.sess(HAND).incarnation = 'second-life';
  assert.strictEqual(m._replayOpenTickets(w.sess(HAND)), true);
  assert.ok(heard(/t1 REPLAY/)(), 'ENTER: the replay');

  await w.verb('_taskDone', HAND, { body: 'did it' });
  await until('the hold', heard(/t1 HELD/));
  w.commit('work.txt');
  await w.verb('_taskDone', HAND, { body: 'did it' });
  await until('the first review', () => w.toReviewer().length === 2);
  m._handleReviewDone(w.sess('team-reviewer-1'), REWORK);
  await until('the rework', heard(/t1 rejected/));

  await w.verb('_taskReject', 'lead', { body: 'and rename it' });
  assert.ok(heard(/t1 more must-fixes\]/)(), 'ENTER: the follow-up');
  m._deliverRedirectReplay(team, f.one(), HAND, { label: 'more must-fixes', reason: 'and rename it', from: 'lead' });
  assert.ok(heard(/more must-fixes REDELIVERY/)(), 'ENTER: the redelivery');

  w.commit('fix.txt');
  await w.verb('_taskDone', HAND, { body: 'fixed it' });
  await until('the second review', () => w.toReviewer().length === 4);
  delete team.mergeLane;
  m._handleReviewDone(w.sess('team-reviewer-1'), ACCEPT);
  await until('the merge', () => f.landed().length === 1);
}

module.exports = { seatWorld, dispatchToAccept, HAND, REWORK };
