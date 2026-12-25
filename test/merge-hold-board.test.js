'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSessionManager } = require('../session-manager');
const { createTicketsStore } = require('../tickets-store');
const { projectDirFor } = require('../clodex-paths');
const mergeHoldModule = require('../merge-hold');
const viewer = require('../plugins/tickets-viewer/engine');
const { testMergeHold } = require('./lib/merge-hold-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'clodex-team.js');
const HOUR = 60 * 60 * 1000;
const DEAD_PID = cp.spawnSync(process.execPath, ['-e', ''], { timeout: 30000, killSignal: 'SIGKILL' }).pid;
const HERE = { host: os.hostname(), hostId: 'this-host', pid: process.pid, instance: 'i' };

after(() => viewer._internals.setClodexHomeForTest(null));

function rig({ rows, holds = [], worktree = false }) {
  const now = Date.now();
  const home = fs.realpathSync(mkTmpRoot('clodex-hold-board-'));
  const repo = path.join(home, 'proj');
  const git = path.join(repo, '.git');
  const root = worktree ? path.join(home, 'linked') : repo;
  fs.mkdirSync(path.join(git, 'clodex', 'merge-holds'), { recursive: true });
  if (worktree) {
    fs.mkdirSync(root);
    fs.mkdirSync(path.join(git, 'worktrees', 'linked'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git'), `gitdir: ${path.join(git, 'worktrees', 'linked')}\n`);
    fs.writeFileSync(path.join(git, 'worktrees', 'linked', 'commondir'), '../..\n');
  }
  fs.writeFileSync(path.join(home, 'host-id'), `${HERE.hostId}\n`);
  const teamDir = path.join(home, 'teams', 'proj');
  fs.mkdirSync(teamDir, { recursive: true });
  fs.writeFileSync(path.join(teamDir, 'team.json'), JSON.stringify({ name: 'proj', root, lead: 'lead', roles: { lead: {}, hand: {} } }));
  for (const { ref = 'master', text, merges = [], ...rec } of holds) {
    fs.writeFileSync(path.join(git, 'clodex', 'merge-holds', `refs%2Fheads%2F${encodeURIComponent(ref)}.json`), text || JSON.stringify({
      v: 1, since: now - 2 * HOUR, runs: [], merges: merges.map((m) => ({ team: 'proj', teamRoot: root, ...m })), ...rec,
    }));
  }
  const tickets = rows.map((r) => ({
    title: `title ${r.id}`, role: 'hand', assignee: 'hand', state: 'done', openedAt: now - 5 * HOUR, closedAt: r.state === 'open' ? null : now - HOUR, team: 'proj', ...r,
  }));
  createTicketsStore({ clodexHome: home }).save(root, tickets);
  const mergeHold = testMergeHold({ host: HERE.host, hostId: HERE.hostId });
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [], mergeHold }))();
  viewer._internals.setClodexHomeForTest(home);
  const project = path.basename(projectDirFor(home, root));
  const script = (filter) => cp.spawnSync(process.execPath, [SCRIPT], {
    timeout: 30000, killSignal: 'SIGKILL',
    input: JSON.stringify({ action: 'tickets', agent: 'lead', filter }), encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: home, CLODEX_TEAM: 'proj', CLODEX_TEAM_ROOT: '', CLODEX_SEAT: 'lead' },
  }).stderr.trimEnd();
  return {
    holdsDir: path.join(git, 'clodex', 'merge-holds'),
    core: (filter) => m._taskListText({ name: 'proj', root, lead: 'lead' }, filter, now),
    script,
    board: () => { const b = viewer._internals.board(project); return [...b.open, ...b.recent]; },
    closed: () => viewer._internals.closed({ project }).rows,
    detail: (id) => viewer._internals.ticketDetail({ project, id }).ticket,
  };
}

const rowOf = (text, id) => text.split('\n').find((l) => l.startsWith(`${id} [`));
const heldOf = (text) => text.split('\n').filter((l) => / is held: /.test(l)).map((l) => l.replace(/since \d{4}-\S+Z /, 'since <at> '));
const live = { ...HERE, deadline: Date.now() + HOUR };

const CAUSES = {
  timeout: 'run cut short',
  'no-totals': 'no result',
  error: 'no result',
  'zero-tests': 'no result, zero tests ran',
  'runner-undecided': 'no result from the runner',
  restart: 'a restart was waiting',
  crash: 'the app stopped before a result',
  'head-moved': 'the branch moved during the run',
  'tree-dirty': 'uncommitted changes in the checkout',
  'red-unattributed': 'red with no failing test named',
  'red-then-other': 'two reds with no failing test in common',
  'red-then-undecided': 'red, then no result',
  'red-reverify': 'red, and not a single merge to undo',
  'trunk-red': 'trunk already red',
  'pre-merge-unmeasured': 'pre-merge tree not measured',
  'revert-failed': 'red, and the revert failed',
  'revert-blocked': 'red, and another suite blocked the revert',
  unexpected: 'loop error',
};

test('every cause the loop can record has words', () => {
  const src = fs.readFileSync(path.join(ROOT, 'team-tickets.js'), 'utf8');
  const block = /const UNVERIFIED_CAUSES = Object\.freeze\(\{\n([\s\S]*?)\n\}\);/.exec(src)[1];
  const codes = [...block.matchAll(/^ {2}(?:'([\w-]+)'|(\w+)):/gm)].map((m) => m[1] || m[2]);
  assert.ok(codes.includes('trunk-red') && codes.includes('timeout'), `ENTER: ${codes}`);
  assert.deepStrictEqual([...codes, 'crash'].sort(), Object.keys(CAUSES).sort());
  assert.deepStrictEqual({ ...mergeHoldModule.HOLD_CAUSE_WORDS }, CAUSES);
});

const named = [{ ticket: 't1', sha: 'a'.repeat(40) }];
const stamp = { mergeError: 'unverified', mergeHold: { ref: 'refs/heads/master', cause: 'timeout', since: 1 } };
const verbs = '[agent:task verify t1] or [agent:task unhold t1] <reason>';
const cut = { state: 'unverified', cause: { code: 'timeout' } };
const waits = (over) => ({ mergeWaiting: 'trunk-held', mergeWaitingHold: { ref: 'refs/heads/master', ticket: 't9', team: 'proj', since: 1, ...over } });

const CASES = [
  ...Object.entries(CAUSES).map(([code, words]) => ({
    name: `the record's cause ${code}`, row: { ...stamp, mergeHold: { cause: 'gone' } }, hold: { state: 'unverified', cause: { code }, merges: named },
    mark: `merge unverified: ${words}`, needsLead: true, held: [`master is held: t1 of team proj, unverified (${words}), since <at> (2h) — ${verbs}`],
  })),
  { name: 'the row\'s own cause, with no record left', row: stamp, mark: 'merge unverified: run cut short', needsLead: true, held: [] },
  { name: 'a row stamped with no cause', row: { mergeError: 'unverified' }, mark: 'merge unverified', needsLead: true, held: [] },
  { name: 'a verify in flight on an unverified row', row: stamp, hold: { state: 'verifying', owner: live, merges: named },
    mark: 'merge verifying', needsLead: false, held: [`master is held: t1 of team proj, verifying, since <at> (2h) — that run ends the hold itself; if it is gone: ${verbs}`] },
  { name: 'a run whose app is gone', row: { mergeWaiting: 'merging' }, tail: ' (merge waiting: merging)', hold: { state: 'verifying', owner: { ...live, pid: DEAD_PID }, merges: named },
    mark: 'merge unverified: the app stopped before a result', needsLead: true, held: [`master is held: t1 of team proj, unverified (the app stopped before a result), since <at> (2h) — ${verbs}`] },
  { name: 'a run on another host inside its limit', row: stamp, hold: { state: 'verifying', owner: { ...live, host: 'box', pid: DEAD_PID }, merges: named },
    mark: 'merge verifying', needsLead: false, held: [`master is held: t1 of team proj, verifying, since <at> (2h) — that run ends the hold itself; if it is gone: ${verbs}`] },
  { name: 'a run on another host past its limit', row: stamp, hold: { state: 'verifying', owner: { ...HERE, hostId: 'other', deadline: 5 }, merges: named },
    mark: 'merge unverified: another host gave no result', needsLead: true, held: [`master is held: t1 of team proj, unverified (another host gave no result), since <at> (2h) — ${verbs}`] },
  { name: 'a merge being made', row: { mergeWaiting: 'merging' }, tail: ' (merge waiting: merging)', hold: { state: 'claimed', owner: live, merges: [{ ticket: 't1' }] },
    mark: null, held: [`master is held: t1 of team proj, claimed, since <at> (2h) — that run ends the hold itself; if it is gone: ${verbs}`] },
  { name: 'a merge queued behind a held branch', row: waits({}), mark: 'merge waiting on t9', needsLead: false, held: [] },
  { name: 'a merge queued behind another team', row: waits({ team: 'alpha' }), mark: 'merge waiting on t9 of team alpha', needsLead: false, held: [] },
  { name: 'a merge queued behind a record that names no ticket', row: waits({ ticket: null, team: null }), hold: { text: '{"v":1,"sta' },
    mark: 'merge waiting on master', needsLead: false, held: ['master is held: its merge-hold record cannot be read, which counts as held — [agent:task unhold t1] <reason>'] },
  { name: 'a record naming the same id on another board', row: {}, hold: { ...cut, merges: [{ ticket: 't1', team: 'alpha', teamRoot: '/elsewhere' }] },
    mark: null, held: ['master is held: t1 of team alpha, unverified (run cut short), since <at> (2h) — the lead of team alpha ends the hold'] },
  { name: 'a merge of another team on this root', row: {}, hold: { state: 'verifying', owner: live, merges: [{ ticket: 't9', team: 'alpha' }] },
    mark: null, held: ['master is held: t9 of team alpha, verifying, since <at> (2h) — that run ends the hold itself; if it is gone: the lead of team alpha ends the hold'] },
  { name: 'a merge of a team of this name on another root', row: {}, hold: { ...cut, merges: [{ ticket: 't9', teamRoot: '/elsewhere' }] },
    mark: null, held: ['master is held: t9 of team proj, unverified (run cut short), since <at> (2h) — the lead of team proj ends the hold'] },
  { name: 'a merge queued here behind the hold of another board', row: waits({ team: 'alpha' }), hold: { ...cut, merges: [{ ticket: 't9', team: 'alpha', teamRoot: '/elsewhere' }] },
    mark: 'merge waiting on t9 of team alpha', needsLead: false, held: [`master is held: t9 of team alpha, unverified (run cut short), since <at> (2h) — ${verbs}`] },
  { name: 'a merge queued behind another branch than the held one', row: waits({ team: 'alpha', ref: 'refs/heads/next' }), hold: { ...cut, merges: [{ ticket: 't9', team: 'alpha', teamRoot: '/elsewhere' }] },
    mark: 'merge waiting on t9 of team alpha', needsLead: false, held: ['master is held: t9 of team alpha, unverified (run cut short), since <at> (2h) — the lead of team alpha ends the hold'] },
  { name: 'a record whose second merge is of this board', row: {}, hold: { ...cut, merges: [{ ticket: 't9', team: 'alpha', teamRoot: '/elsewhere' }, ...named] },
    mark: 'merge unverified: run cut short', needsLead: true, held: [`master is held: t1 of team proj, unverified (run cut short), since <at> (2h) — ${verbs}`] },
  { name: 'a merge parked behind its own unverified hold', row: waits({ ticket: 't1' }), hold: { state: 'unverified', cause: { code: 'crash' }, merges: named },
    mark: 'merge unverified: the app stopped before a result', needsLead: true, held: [`master is held: t1 of team proj, unverified (the app stopped before a result), since <at> (2h) — ${verbs}`] },
  { name: 'a merge parked behind its own hold while the suite runs again', row: waits({ ticket: 't1' }), hold: { state: 'verifying', owner: live, merges: named },
    mark: 'merge verifying', needsLead: false, held: [`master is held: t1 of team proj, verifying, since <at> (2h) — that run ends the hold itself; if it is gone: ${verbs}`] },
];

for (const c of CASES) {
  test(`t2979: the three boards mark ${c.name}`, () => {
    const r = rig({ rows: [{ id: 't1', ...c.row }, { id: 't2' }], holds: c.hold ? [c.hold] : [], worktree: c.name.includes('verify in flight') });
    const mark = c.mark ? ` ${c.mark}` : '';
    for (const [where, list] of [['core', r.core], ['script', r.script]]) {
      const open = list('open');
      assert.strictEqual(rowOf(open, 't1'), `t1 [done]${mark} hand closed 1h ago — title t1${c.tail || ''}`, where);
      assert.strictEqual(rowOf(open, 't2'), 't2 [done] hand closed 1h ago — title t2', where);
      assert.deepStrictEqual(heldOf(open), c.held, where);
      const done = list('done');
      assert.strictEqual(rowOf(done, 't1'), `t1 [done]${mark} hand 5h — title t1${c.tail || ''}`, where);
      assert.deepStrictEqual(heldOf(done), [], where);
    }
    const want = [['t1', c.mark ? { needsLead: c.needsLead, text: c.mark } : null], ['t2', null]];
    const of = (rows) => rows.map((t) => [t.id, t.mergeMark]).sort();
    assert.deepStrictEqual([of(r.board()), of(r.closed()), r.detail('t1').mergeMark], [want, want, want[0][1]]);
  });
}

test('t2979: every held branch gets a line, below the board and above the counts, also on a board with no rows', () => {
  const holds = [{ ref: 'main', state: 'unverified', cause: { code: 'timeout' }, merges: named }, { ref: 'v/2', state: 'unverified', since: 'x', cause: { code: 'restart' }, merges: [] }];
  const want = [`main is held: t1 of team proj, unverified (run cut short), since <at> (2h) — ${verbs}`,
    'v/2 is held: no ticket, unverified (a restart was waiting), since an unrecorded time — [agent:task verify <id>] or [agent:task unhold <id>] <reason>'];
  const some = rig({ rows: [{ id: 't1' }, { id: 't2', state: 'open' }], holds });
  const none = rig({ rows: [], holds });
  for (const list of ['core', 'script']) {
    assert.deepStrictEqual(heldOf(some[list]('open')), want, list);
    assert.match(some[list]('open').split('\n').slice(-3).join('\n'), /^main is held: .*\nv\/2 is held: .*\n\(1 done, 0 cancelled — /, list);
    assert.deepStrictEqual(heldOf(none[list]('open')), want, list);
  }
});

test('t2979: a record directory that cannot be read shows as held, not as clear', () => {
  const r = rig({ rows: [{ id: 't1' }] });
  fs.rmdirSync(r.holdsDir);
  assert.deepStrictEqual([heldOf(r.core('open')), heldOf(r.script('open'))], [[], []]);
  fs.writeFileSync(r.holdsDir, '');
  const want = ['every branch is held: its merge-hold record cannot be read, which counts as held — [agent:task unhold <id>] <reason>'];
  assert.deepStrictEqual([heldOf(r.core('open')), heldOf(r.script('open'))], [want, want]);
});

test('t2979: a flaky first run shows on the done list and in the viewer\'s closed list, and leaves the open board alone', () => {
  const r = rig({ rows: [{ id: 't1', flakyFirstRun: { names: ['a', 'b', 'c'], count: 5, at: 1 } }, { id: 't2', flakyFirstRun: { names: ['a'], count: 1, at: 1 } }, { id: 't3', state: 'open', flakyFirstRun: { names: ['a'], count: 1, at: 1 } }] });
  for (const list of ['core', 'script']) {
    assert.deepStrictEqual(['t1', 't2'].map((id) => rowOf(r[list]('done'), id)),
      ['t1 [done] hand 5h — title t1 (flaky first run: a; b; c +2 more)', 't2 [done] hand 5h — title t2 (flaky first run: a)'], list);
    assert.strictEqual(rowOf(r[list]('open'), 't3'), 't3 [open] hand 5h — title t3', list);
    assert.doesNotMatch(r[list]('open'), /flaky/, list);
  }
  assert.deepStrictEqual(r.closed().map((t) => [t.id, t.flake]).sort(), [['t1', 'flaky first run: a; b; c +2 more'], ['t2', 'flaky first run: a']]);
  assert.deepStrictEqual(r.board().map((t) => t.mergeMark), [null, null, null]);
});

test('t2979: a board with no hold prints byte for byte what it printed before the marks', () => {
  const r = rig({ rows: [
    { id: 't1', state: 'open' },
    { id: 't2', mergeWaiting: 'suite-in-flight' },
    { id: 't3', mergeWaiting: 'merging', mergeWaitingHome: { since: Date.now() - 180500, limitMin: 41 } },
    { id: 't4', mergeError: 'clean-tree' },
    { id: 't5', state: 'cancelled', mergeWaiting: 'queued', mergeError: 'reverted' },
  ] });
  const open = ['t1 [open] hand 5h — title t1', 'recently closed:',
    't2 [done] hand closed 1h ago — title t2 (merge waiting: suite-in-flight)',
    't3 [done] hand closed 1h ago — title t3 (merge waiting: merging, suite at home (3m of 41 min))',
    't4 [done] hand closed 1h ago — title t4 !! MERGE FAILED: clean-tree'].join('\n');
  const all = ['t1 [open] hand 5h — title t1',
    't2 [done] hand 5h — title t2 (merge waiting: suite-in-flight)',
    't3 [done] hand 5h — title t3 (merge waiting: merging, suite at home (3m of 41 min))',
    't4 [done] hand 5h — title t4 !! MERGE FAILED: clean-tree',
    't5 [cancelled] hand 5h — title t5 (merge waiting: queued) !! MERGE FAILED: reverted'].join('\n');
  assert.strictEqual(r.core('open'), `tickets on proj:\n${open}\n(3 done, 1 cancelled — [agent:task list done], [agent:task list cancelled] or [agent:task list all])`);
  assert.strictEqual(r.core('all'), `tickets on proj [all]:\n${all}`);
  assert.strictEqual(r.script('open'), `team proj tickets:\n${open}\n(3 done, 1 cancelled — ask for filter "done", "cancelled" or "all")`);
  assert.strictEqual(r.script('all'), `team proj tickets [all]:\n${all}`);
  assert.deepStrictEqual(r.board().map((t) => t.mergeMark), [null, null, null, null]);
  const empty = rig({ rows: [] });
  assert.deepStrictEqual([empty.core('open'), empty.script('open')], ['no tickets on proj', 'team proj: no tickets']);
});
