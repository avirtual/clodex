'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  git, runCount, mkRepo, commitOnBranch, untilSpawned, mkLoop, keptFiles,
} = require('./helpers/ticket-loop-verify-fixture');

test('a suite that cannot run at all ESCALATES rather than rejecting', async () => {
  // A file that cannot even load is not the hand's rework: nothing was verified,
  // so "the suite fails, fix it" names no fix and no failing test. Rejecting here
  // opens a rework round nobody can close, so this must reach the lead instead.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'crashcount' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation reached the lead');
  assert.match(esc[0].body, /verify: suite/, 'the escalation names the step it stopped at');
  assert.match(esc[0].body, /no "TOTALS: <n> pass, <n> fail, <n> tests" line/,
    'and says the run never completed, naming the shape it wanted, not that tests failed');
  assert.strictEqual(esc[0].target, 'lead');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'and the hand is NOT sent rework it cannot act on');
  // The re-measure is for a MEASURED red only. A first run that could not run is
  // not evidence about the branch, so spending a second 4-minute run on it buys
  // nothing — and the escalation text is identical either way, so the counter is
  // the only thing that can tell one from the other.
  assert.strictEqual(runCount(repo), 1, 'a run that never RAN is escalated, not re-measured');
});

test('a runner that exits 0 printing NOTHING is not accepted as green', async () => {
  // THE FALSE GREEN THIS CHECK EXISTS TO PREVENT. A wrong cwd, a filter matching
  // nothing, a runner that died before it counted — all can exit 0 with no
  // summary. Exit code alone would call this a pass and spawn a reviewer for a
  // branch nothing verified, which is indistinguishable from a real green.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'silent' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'exit 0 without evidence of a run must not reach a reviewer');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /no "TOTALS: <n> pass, <n> fail, <n> tests" line/);
});

test('a correct TOTALS line on STDERR escalates quoting the stdout side, not that line', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'totalsOnStderrOnly' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'a summary on the wrong stream is no summary, and reaches no reviewer');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /last stdout line: \(no stdout\)/,
    'the quoted line comes from the stream the message names');
  assert.ok(!/22 pass/.test(esc[0].body),
    'so the escalation cannot quote the very line it says was never printed on stdout');
});

test('a branch with no test runner escalates, naming the missing runner', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'none' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /no test runner at/, 'the evidence names what was missing');
});

test('the suite runs in the TICKET WORKTREE and holds the ROOT checkout lock', async () => {
  // Both halves are load-bearing and neither is visible from a green board.
  //
  // CWD: a runner invoked in the root checkout tests master and reports a real,
  // current, green number for code that was never run — a pass, not an error.
  //
  // LOCK: scripts/run-tests.js roots its lock at its OWN checkout, so a worktree
  // run would take the worktree's lock — a different mutex from the one the
  // lead's run holds. Both runs then reach the port-binding tests together and
  // deadlock at 0% CPU, which reads as a slow suite. A second lock is not
  // serialization, so the env override pinning it to the root is the fix.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  const wt = pathReal.join(repo.dir, 'wt');
  // The stub reports its own cwd and the lock env it was handed, so this asserts
  // what the CHILD actually received rather than what the caller meant to pass.
  fsReal.writeFileSync(pathReal.join(wt, 'scripts', 'run-tests.js'),
    'const fs = require("fs");\n'
    + 'fs.writeFileSync(process.env.T317_PROBE, JSON.stringify({\n'
    + '  cwd: process.cwd(),\n'
    + '  lock: process.env.CLODEX_TEST_LOCK_DIR || null,\n'
    + '  wait: process.env.CLODEX_TEST_LOCK_WAIT_MS || null,\n'
    + '  asNode: process.env.ELECTRON_RUN_AS_NODE || null,\n'
    + '}));\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n');
  const probe = pathReal.join(repo.dir, 'probe.json');
  process.env.T317_PROBE = probe;
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
  delete process.env.T317_PROBE;

  assert.ok(fsReal.existsSync(probe), 'ENTER: the runner actually executed and wrote the probe');
  const got = JSON.parse(fsReal.readFileSync(probe, 'utf8'));
  assert.strictEqual(fsReal.realpathSync(got.cwd), fsReal.realpathSync(wt),
    'the suite runs in the ticket worktree, not the root checkout');
  // Compared against the resolved PARENT: the stub never takes the lock, so the
  // dir does not exist and realpath cannot resolve it — while the repo dir
  // itself is under a symlinked /var, so the raw strings differ.
  assert.strictEqual(pathReal.join(fsReal.realpathSync(pathReal.dirname(got.lock)), pathReal.basename(got.lock)),
    pathReal.join(fsReal.realpathSync(repo.dir), '.test-digest.lock'),
    'but takes the ROOT checkout lock, so it serializes against the lead run');
  assert.ok(Number(got.wait) > 0,
    'and WAITS for that lock: a ticket closing during another run must queue, never skip its own verification');
  // The loop spawns `process.execPath`, which under the desktop host is the
  // ELECTRON binary, not node (measured: .../Electron.app/Contents/MacOS/
  // Electron). Without this variable that spawn is an app launch: no tap is
  // written, no TOTALS is printed, and every ticket escalates forever with an
  // error naming the tap stream. It cannot be observed from a node-hosted test
  // run — under node the flag is inert — so what is pinned is that the loop
  // SETS it, which is the whole of the fix.
  assert.strictEqual(got.asNode, '1',
    'ELECTRON_RUN_AS_NODE must ride the spawn, or under the Electron host the runner is never node at all');
});

test('the loop\'s run and a seat\'s own run start the runner on the same binary with the same runtime flag', async () => {
  const PROBE = 'const fs = require("fs");\n'
    + 'fs.writeFileSync(process.env.T3165_PROBE, JSON.stringify({ execPath: process.execPath, asNode: process.env.ELECTRON_RUN_AS_NODE || null }));\n'
    + 'console.log("TOTALS: 1 pass, 0 fail, 1 tests");\n';
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), PROBE);
  const loopProbe = pathReal.join(repo.dir, 'loop-probe.json');
  process.env.T3165_PROBE = loopProbe;
  try {
    f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
    await f.m._runTicketLoop(f.team, 't1');
    await new Promise((r) => setImmediate(r));
  } finally { delete process.env.T3165_PROBE; }
  assert.ok(fsReal.existsSync(loopProbe), 'ENTER: the loop\'s runner ran and wrote its probe');
  const loop = JSON.parse(fsReal.readFileSync(loopProbe, 'utf8'));
  assert.strictEqual(loop.asNode, '1', 'ENTER: the loop sets the flag to the literal the seat side is compared against');

  const seatRoot = fsReal.realpathSync(mkTmpRoot('seat-run-'));
  try {
    fsReal.mkdirSync(pathReal.join(seatRoot, 'scripts'));
    fsReal.writeFileSync(pathReal.join(seatRoot, 'scripts', 'run-tests.js'), PROBE);
    const seatProbe = pathReal.join(seatRoot, 'seat-probe.json');
    const env = {
      ...process.env, ELECTRON_RUN_AS_NODE: 'true', HOME: seatRoot, CLODEX_HOME: pathReal.join(seatRoot, '.clodex'),
      CLODEX_NODE: process.execPath, T3165_PROBE: seatProbe,
    };
    for (const k of Object.keys(env)) if (k.startsWith('CLODEX_SUITE_') || k.startsWith('CLODEX_TEST_') || k === 'CLODEX_RUN_TESTS_REEXEC' || k === 'NODE_TEST_CONTEXT') delete env[k];
    const r = require('node:child_process').spawnSync(process.execPath, [pathReal.join(__dirname, '..', 'scripts', 'clodex-run-tests.js')], {
      cwd: seatRoot, input: '{"scope":"full"}', env, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
    });
    assert.ok(fsReal.existsSync(seatProbe), `ENTER: the seat's runner ran and wrote its probe: ${r.stderr}`);
    const seat = JSON.parse(fsReal.readFileSync(seatProbe, 'utf8'));
    assert.deepStrictEqual([seat.execPath, seat.asNode], [loop.execPath, loop.asNode],
      'the seat\'s run must start the runner exactly as the loop\'s does, ELECTRON_RUN_AS_NODE set to 1 by the bin, not the `true` it inherited; the execPath half is one binary on both sides here and is pinned by the shim case in test/clodex-run-tests-bin.test.js');
  } finally { fsReal.rmSync(seatRoot, { recursive: true, force: true }); }
});

test('the worktree gets a node_modules link, or the whole suite is a false red', async () => {
  // A git worktree has no node_modules and nothing installs one. Measured in a
  // bare worktree: the 7 files requiring electron/node-pty/ws fail
  // MODULE_NOT_FOUND, so without this the loop would reject every ticket for a
  // defect in its own harness — a rework round the hand cannot possibly close.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  const link = pathReal.join(repo.dir, 'wt', 'node_modules');
  assert.ok(!fsReal.existsSync(link), 'ENTER: the worktree starts with no node_modules, like a real one');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.ok(fsReal.existsSync(link), 'the loop linked node_modules into the worktree');
  assert.strictEqual(fsReal.realpathSync(link), fsReal.realpathSync(pathReal.join(repo.dir, 'node_modules')),
    'and it points at the root checkout tree');
  assert.strictEqual(f.created.length, 1, 'and the green run still reached its reviewer');
});

test('the SPAWN links node_modules too, so the hand does not start in a dep-less tree', async () => {
  // The suite-time link above runs after the hand has finished, so before this
  // every ticket hand met a checkout where `require()` of any dependency and
  // `npm run build:web` fail. Measured three times (t566, t568, t569); each hand
  // improvised the same symlink and removed it again, which leaves a window
  // where a concurrent suite run reads a dangling link.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  // Written HERE and not in mkRepo(): the spawn links only for a node project,
  // and mkRepo() feeds ~50 other subjects — including one whose premise is that
  // neither tree has a package.json.
  fsReal.writeFileSync(pathReal.join(repo.dir, 'package.json'), '{"name":"t"}\n');
  // The fixture's `hand` is a standing role, which mints no seat and takes no
  // worktree path at all. `dispatch: 'worktree'` is what routes the dispatch
  // through _spawnTicketSeat's acquisition — the subject under test.
  f.team.roles.hand.dispatch = 'worktree';
  // A REAL tree minted by the real createWorktree through the real dispatch, not
  // the fixture's `wt` stub: the claim is about the path _spawnTicketSeat takes,
  // and a pre-made directory would let the assertion pass over a spawn that
  // never resolved a tree at all. The ticket is cleared of its stub pointer so
  // the fresh-create arm runs rather than the reuse one.
  // `role` and `worktree` both cleared, not just the tree: `ticketStarted` reads
  // EITHER as evidence of a prior dispatch, and `start` refuses a started ticket
  // — which is the reply this got before, with nothing spawned to assert about.
  f.tstore.save(f.team.root, [{ ...f.one(), worktree: undefined, role: undefined, assignee: 'hand', startedAt: null }]);

  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'start', id: 't1', who: null, body: '' });
  // _spawnTicketSeat does its whole acquisition inside a setImmediate and then
  // awaits a git subprocess, so one turn of the queue is not enough. Waits on
  // the SPAWN, not on the recorded worktree path: that path is written before
  // the link step, so waking on it would leave the assertions free to run in
  // the gap before the step under test.
  await untilSpawned(f);
  const wtPath = (f.one().worktree || {}).path;
  assert.ok(wtPath, 'ENTER: the dispatch minted a real worktree and recorded it');
  assert.ok(fsReal.existsSync(pathReal.join(wtPath, '.git')), 'ENTER: and it is a real checkout on disk');
  // The ENTER the CLAUDE.md rule asks for, in the only form available here: a
  // freshly-minted git worktree HAS no node_modules (git checks out tracked
  // files, and node_modules is gitignored), so the link below can only have been
  // planted by the spawn. Asserted through the SOURCE tree's marker so a bare
  // directory could not satisfy it.
  fsReal.writeFileSync(pathReal.join(repo.dir, 'node_modules', 'MARKER'), 'root tree\n');
  const link = pathReal.join(wtPath, 'node_modules');
  // Guarded: an ABSENT link is the regression this pins, and a bare lstatSync
  // would report it as an ENOENT throw rather than as this sentence.
  const st = (() => { try { return fsReal.lstatSync(link); } catch { return null; } })();
  assert.ok(st && st.isSymbolicLink(), 'the spawn linked node_modules into the fresh worktree');
  assert.ok(fsReal.existsSync(pathReal.join(link, 'MARKER')),
    'and it resolves to the ROOT checkout tree, not an empty directory of its own');
  assert.strictEqual(f.created.length, 1, 'and the seat was still spawned');
});

test('a node_modules the spawn cannot link WARNS on the reply and spawns anyway', async () => {
  // The spawn-time disposition differs from the suite's deliberately. A hand in
  // a dep-less tree can still read code, write code and commit, so killing its
  // spawn over a missing symlink is a worse outcome than the status quo — the
  // lead is told, and is the only party who can run the root `npm install`.
  const repo = mkRepo();
  const f = mkLoop({ repo });
  // See the sibling above: without it the gate skips the link entirely and all
  // four assertions below go vacuous while staying green. It must DECLARE a
  // dependency too: a root declaring none has nothing to link, so it resolves
  // as it stands and there is no warning left for these four to see.
  fsReal.writeFileSync(pathReal.join(repo.dir, 'package.json'), '{"name":"t","dependencies":{"a":"1"}}\n');
  f.team.roles.hand.dispatch = 'worktree';
  // The root's tree removed: the source the link would point at is gone, which
  // is the state a box that never ran `npm install` is in.
  fsReal.rmSync(pathReal.join(repo.dir, 'node_modules'), { recursive: true, force: true });
  f.tstore.save(f.team.root, [{ ...f.one(), worktree: undefined, role: undefined, assignee: 'hand', startedAt: null }]);

  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'start', id: 't1', who: null, body: '' });
  await untilSpawned(f);

  assert.strictEqual(f.created.length, 1, 'the seat spawns regardless — a dep-less tree is still writable');
  const warned = f.injected.filter((t) => /cannot resolve its dependencies/.test(t));
  assert.strictEqual(warned.length, 1, 'and the lead is told exactly once, on the dispatch reply');
  assert.match(warned[0], /^\[agent:task\] ticket t1 → /, 'the warning rides the dispatch reply, like the env drops');
  assert.match(warned[0], /starts without dependencies/, 'and names the consequence for the seat');
  assert.deepStrictEqual(f.esc(), [], 'a missing link is a warning, never an escalation');
});

test('a NON-node team root is not told to run npm install, and still spawns', async () => {
  // The warning above advises `npm install`, which is false advice on a team
  // rooted at a Python or Go checkout — and the suite caller never reached it
  // for such a repo, since it aborts on the missing `scripts/run-tests.js`
  // first. So the spawn call is gated on the root being a node project.
  const repo = mkRepo();          // mints no package.json — the population at issue
  const f = mkLoop({ repo });
  f.team.roles.hand.dispatch = 'worktree';
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'package.json')),
    'ENTER: the root is not a node project, which is the case under test');
  fsReal.rmSync(pathReal.join(repo.dir, 'node_modules'), { recursive: true, force: true });
  f.tstore.save(f.team.root, [{ ...f.one(), worktree: undefined, role: undefined, assignee: 'hand', startedAt: null }]);

  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'start', id: 't1', who: null, body: '' });
  await untilSpawned(f);

  // BOTH halves. The absence alone is true of a dispatch that never spawned at
  // all, so it would pass over the failure it is meant to exclude.
  assert.strictEqual(f.created.length, 1, 'ENTER: the seat was dispatched');
  assert.deepStrictEqual(f.injected.filter((t) => /node_modules|without dependencies/.test(t)), [],
    'and nothing on the reply mentions node_modules on a repo that has no package.json');
});

test('a test file that cannot even LOAD is rejected, named by its path', async () => {
  // MEASURED against the real runner, and it corrects an intuition worth
  // recording: an unparseable test file does NOT crash the run. Node reports it
  // as a single failing test named by its path and still prints a summary, so
  // this takes the reject arm — which is the right arm, because the hand can act
  // on "test/unloadable.test.js failed" and the branch is genuinely red.
  //
  // The property that must hold either way is that it is never GREEN and never
  // reaches a reviewer. That is what this pins.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'unloadable' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'a branch whose tests cannot load reaches no reviewer');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it was rejected as rework');
  assert.match(sent[0].body, /test\/unloadable\.test\.js/,
    'and names the file that would not load — the one thing the hand needs');
});

test('a run that executed ZERO tests escalates — it is not a green suite', async () => {
  // `TOTALS: 0 pass, 0 fail, 0 tests` and exit 0 satisfies both halves of the
  // green conjunction, so without the tests>0 clause a branch whose test files
  // were never discovered reaches a reviewer wearing a green hat. That is the
  // precise defect this whole ticket exists to prevent, arriving through the
  // counter door. ESCALATE, not reject: the hand cannot rework a run that found
  // nothing to run.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'zerotests' });
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand',
    verifyPhase: { phase: 'reviewer', since: 1 },
  }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'a run that verified nothing must not reach a reviewer');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation reached the lead');
  assert.match(esc[0].body, /ZERO tests/, 'and it says the run executed nothing, not that tests failed');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'the hand is not sent rework for a run that discovered no tests');
  assert.ok(!('verifyPhase' in f.one()), 'fail() clears a phase stamp the escalated ticket carried');

  const zero = await f.m._runTicketSuite(f.team, f.one());
  assert.match(zero.error || '', /ZERO tests/, 'ENTER: the direct run is the zero-tests arm');
  const before = keptFiles(f, f.home).length;
  const kept = await f.m._writeTicketSuiteFailure(f.team, f.one(), zero);
  assert.strictEqual(kept.ok, true, `the zero-tests run carries its output to the writer (${kept.error})`);
  assert.strictEqual(keptFiles(f, f.home).length, before + 1, 'and the direct write put one more failure file on disk');
});

test('the LAST TOTALS line decides, not the first a test file happened to print', async () => {
  // The runner prints its summary last. A test file forwarding a TOTALS-shaped
  // line of its own shadows it under a first-match read — and the shadowing line
  // can say anything, including green over a red run.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'shadowed' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'the shadowing green line must not carry a red branch to a reviewer');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it was rejected as rework');
  assert.match(sent[0].body, /1\/2 passing, 1 failing/,
    "the runner's own summary decides; 9/9 came from a line it merely forwarded");
});

test('a TOTALS decoy on STDERR does not beat the real summary on stdout', async () => {
  // The residual half of the shadowing fix. Reading the combined text puts ALL
  // of stderr after ALL of stdout no matter when either was written, so a
  // stderr line wins every last-match read — a green decoy carrying a red
  // branch to a reviewer. The runner prints its summary to stdout, so that is
  // the only stream the verdict may come from.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'shadowedStderr' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'the stderr decoy must not carry a red branch to a reviewer');
  const sent = f.gated.filter((g) => /rejected/.test(g.body));
  assert.strictEqual(sent.length, 1, 'ENTER: it was rejected as rework');
  assert.match(sent[0].body, /1\/2 passing, 1 failing/,
    "stdout's summary decides; the 9/9 on stderr is not the runner's verdict");
});

// Resolved OUTSIDE the subject so the absence can be a SKIP rather than a pass.
// A source checkout without devDependencies installed cannot answer this, and
// failing there would be a fixture complaint — but an early `return` inside the
// body reports PASS while asserting nothing, and one refactor later that is
// permanent invisible coverage loss.
let electronPath = null;
// Only a missing install may be swallowed: a corrupted or half-installed
// electron would otherwise skip under a reason that is not true.
try { electronPath = require(pathReal.join(__dirname, '..', 'node_modules', 'electron')); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }

test("this host's Electron really runs as node when the variable is set", {
  skip: electronPath ? false : 'node_modules/electron is not installed in this checkout',
}, () => {
  // The mechanism half of the ELECTRON_RUN_AS_NODE fix. The subject above can
  // only assert that the loop SETS the variable — under a node-hosted test run
  // the flag is inert, so no amount of pinning there shows it does anything.
  // This runs the actual binary the loop's process.execPath resolves to under
  // the desktop host and proves it comes up as a node interpreter rather than
  // an app. The idiom is scripts/electron-smoke.js's re-exec.
  //
  // What this still does NOT prove is that the SUITE is green under Electron's
  // node, which is a different (lower) version than the system node every green
  // in this repo was measured under. That needs a real Electron-hosted run.
  assert.ok(typeof electronPath === 'string' && fsReal.existsSync(electronPath),
    `ENTER: the electron module did not resolve to an existing binary (${electronPath})`);
  const r = require('node:child_process').spawnSync(
    electronPath, ['-p', 'process.versions.node'],
    { encoding: 'utf-8', timeout: 60000, killSignal: 'SIGKILL', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
  );
  assert.strictEqual(r.status, 0,
    `the Electron binary did not run as node (exit ${r.status}): ${(r.stderr || '').slice(0, 300)}`);
  assert.match(String(r.stdout || '').trim(), /^\d+\.\d+\.\d+/,
    'ELECTRON_RUN_AS_NODE must yield a node interpreter that can print its own version — without '
    + 'that the loop spawns an APP, no tap is written, and every ticket escalates on a missing '
    + 'tap stream');
});

// A hard cap, because the failure shape here is a HANG, not a red assertion:
// node:test's default per-test timeout is infinite (the lesson run-tests.js
// records), so without this a mutation that breaks the kill wedges the whole
// suite instead of failing this subject.
test('a runner that never exits is killed WITH ITS SWEEP, and ESCALATES', { timeout: 30000 }, async () => {
  // The arm that decides a ticket's fate when the machinery wedges, and the one
  // arm with no natural trigger — without the deps seam it could only be
  // exercised by waiting out the shipped cap, so it would ship unmeasured.
  // A kill must not look like rework: the branch was never judged.
  //
  // The GRANDCHILD is the point. The real runner blocks in spawnSync running
  // `node --test`, so killing the runner alone leaves that sweep alive and
  // reparented, still holding the real ports cli/test/attach.test.js binds —
  // and the next gate run reclaims the lock the killed runner never released
  // and deadlocks against it at 0% CPU. The stub reproduces the shape: a child
  // that outlives its parent and keeps writing a marker while it lives.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  // 3000ms, not the 300 this shipped with for one round. The marker cannot
  // exist before stub-node boot + spawn + grandchild-node boot, ~115ms idle —
  // but this subject's only real habitat is a full sweep, where node --test
  // runs files at CPU-count concurrency and two cold node boots at 150-250ms
  // each blow straight past 300. The kill would then reap the grandchild
  // before its first write and the ENTER below would fail for a ticket that
  // changed nothing: a gate that rejects everything, which is the mirror image
  // of the defect this whole check exists to remove. Widening does not weaken
  // the falsifier — a survivor still moves its mtime across the settle, and
  // the 30s subject cap still bounds a regressed kill.
  const f = mkLoop({ repo, suite: 'hang', suiteTimeoutMs: 3000 });
  const kid = pathReal.join(repo.dir, 'kid.marker');
  process.env.T317_KID = kid;
  try {
    f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

    await f.m._runTicketLoop(f.team, 't1');
    await new Promise((r) => setImmediate(r));

    assert.strictEqual(f.created.length, 0, 'a wedged run reaches no reviewer');
    const esc = f.esc();
    assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation reached the lead');
    assert.match(esc[0].body, /did not finish within 3000ms \(killed\)/,
      'the escalation says it was killed, and after how long');
    assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
      'and the hand is not sent rework for a run that was killed — its TOTALS line proves nothing');

    // ENTER: the grandchild must have existed, or "it is gone now" is vacuously
    // true and this subject measures nothing at all.
    assert.ok(fsReal.existsSync(kid),
      'ENTER: the stub spawned a grandchild that wrote its marker before the kill');
    // It writes every 50ms while alive. A survivor moves this mtime; a reaped one
    // cannot. Measured after a settle longer than its own interval.
    const at = fsReal.statSync(kid).mtimeMs;
    await new Promise((r) => setTimeout(r, 600));
    assert.strictEqual(fsReal.statSync(kid).mtimeMs, at,
      'the grandchild is still writing — the kill signalled only the runner and orphaned the sweep, '
      + 'which then holds the port-binding tests against every later gate run');
  } finally {
    // In a finally, or a failed ENTER leaks the variable into every later
    // subject in this file — where a stale path would let a stub write a
    // marker some other assertion then reads as its own.
    delete process.env.T317_KID;
  }
});

test('an accept landing DURING the suite run cannot be resurrected into review', async () => {
  // The window this closes is minutes wide. The entry guard reads loopStep, then
  // the loop awaits a whole suite; a lead `task accept` inside that await
  // retires the seat, removes the worktree and deletes the branch. Re-writing
  // the hold afterwards makes the ticket in-flight again and lets a late verdict
  // stamp REWORK onto merged, deleted work.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  const wt = pathReal.join(repo.dir, 'wt');
  // The mutation happens while the runner is IN FLIGHT — the stub blocks until
  // the test sees its marker file and then clears the hold, so the accept lands
  // strictly inside the await rather than before or after it.
  const marker = pathReal.join(repo.dir, 'running.marker');
  const go = pathReal.join(repo.dir, 'go.marker');
  fsReal.writeFileSync(pathReal.join(wt, 'scripts', 'run-tests.js'),
    'const fs = require("fs");\n'
    + `fs.writeFileSync(${JSON.stringify(marker)}, "1");\n`
    + `while (!fs.existsSync(${JSON.stringify(go)})) {\n`
    + '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);\n'
    + '}\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  const loop = f.m._runTicketLoop(f.team, 't1');
  // Wait for the child to actually be running before mutating.
  for (let i = 0; i < 400 && !fsReal.existsSync(marker); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(fsReal.existsSync(marker),
    'ENTER: the suite child is running, so the mutation below lands INSIDE the await');
  const t = f.one();
  delete t.loopStep;
  t.state = 'accepted';
  f.tstore.save(f.team.root, [t]);
  fsReal.writeFileSync(go, '1');
  await loop;
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 0, 'no reviewer is spawned for a ticket the loop no longer holds');
  assert.ok(!('loopStep' in f.one()),
    'and the hold is NOT re-written onto it — that is what makes a late verdict landable');
  assert.strictEqual(f.one().state, 'accepted', 'the accept stands, untouched by the returning loop');
  assert.deepStrictEqual(f.esc(), [], 'and this is a normal race, not something to wake the lead over');
});

test('the kill cap is strictly GREATER than the lock wait, or the wait is dead code', () => {
  // Read off the shipped module text, not the fixture: the two constants must
  // stay related and the relation is invisible at every call site. The kill timer
  // starts at SPAWN, so it covers the lock wait — shipping the cap BELOW the wait
  // makes the wait unreachable and reports a ticket that was politely queuing as
  // `did not finish within 900000ms (killed)`, a wedge report for a healthy run.
  // test/test-digest-lock.test.js pins the same relation for the other entry
  // point, where the inversion cost three misdiagnosed timeouts.
  // team-tickets.js since t380 — both constants moved there with the suite
  // runner that reads them.
  const src = fsReal.readFileSync(pathReal.join(__dirname, '..', 'team-tickets.js'), 'utf8');
  const wait = /const TICKET_SUITE_LOCK_WAIT_MS = ([^;]+);/.exec(src);
  const timeout = /const TICKET_SUITE_TIMEOUT_MS = ([^;]+);/.exec(src);
  // ENTER: renamed or reshaped constants must fail HERE rather than skip the
  // comparison and leave this subject asserting nothing.
  assert.ok(wait, 'TICKET_SUITE_LOCK_WAIT_MS is still declared with a literal expression');
  assert.ok(timeout, 'TICKET_SUITE_TIMEOUT_MS is still declared with a literal expression');
  // eslint-disable-next-line no-new-func
  const waitMs = Function(`"use strict";const TICKET_SUITE_LOCK_WAIT_MS=${wait[1]};return TICKET_SUITE_LOCK_WAIT_MS;`)();
  // eslint-disable-next-line no-new-func
  const timeoutMs = Function(`"use strict";const TICKET_SUITE_LOCK_WAIT_MS=${wait[1]};return ${timeout[1]};`)();
  assert.ok(Number.isFinite(waitMs) && waitMs > 0, `ENTER: the wait did not evaluate to a duration (${waitMs})`);
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, `ENTER: the cap did not evaluate to a duration (${timeoutMs})`);
  assert.ok(waitMs < timeoutMs,
    `the loop waits up to ${waitMs}ms for the lock but kills the child at ${timeoutMs}ms — equal or `
    + 'less means a queued run is reported as a wedge and the wait constant can never be reached');
  assert.ok(timeoutMs - waitMs > 20 * 60 * 1000,
    `the loop kills a run ${timeoutMs - waitMs}ms after the lock wait, not past the runner's own `
    + '20 * 60 * 1000 RUN_TIMEOUT_MS ceiling, so a hung file is reported as a bare wedge instead of by name');
});

// ── the harness cannot verify this branch: escalate, never reject ──────────
//
// Both subjects below are the same defect class as the TOTALS check above, one
// step earlier: the suite runs against a dependency tree the BRANCH does not
// describe, so its answer — red or green — is about the wrong dependency set.
// Neither is the hand's rework, so both take the escalate arm.

// Writes the two package.json files the deps comparison reads. Returns nothing;
// the fixture's worktree is repo.dir/wt, which stubSuite has already made.
function plantPkgs(repo, rootDeps, branchDeps) {
  fsReal.writeFileSync(pathReal.join(repo.dir, 'package.json'),
    JSON.stringify({ name: 'root', dependencies: rootDeps }, null, 2));
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'package.json'),
    JSON.stringify({ name: 'root', dependencies: branchDeps }, null, 2));
}

test('a branch that ADDS a dependency escalates instead of taking a false RED', async () => {
  // MEASURED FAILURE MODE: the loop links the ROOT's node_modules into the
  // worktree, so a dep the branch added is not installed, the file requiring it
  // dies MODULE_NOT_FOUND, and the suite goes red. The reject arm then sends the
  // hand rework for correct code — the fix is `npm install` in the shared root,
  // which a hand working inside its worktree cannot do.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  plantPkgs(repo, { ws: '^8.0.0' }, { ws: '^8.0.0', 'left-pad': '^1.3.0' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation reached the lead');
  assert.match(esc[0].body, /left-pad/, 'the escalation NAMES the dependency, so the lead can install it');
  assert.match(esc[0].body, /added by the branch/, 'and says which direction the difference runs');
  assert.strictEqual(esc[0].target, 'lead');
  assert.strictEqual(f.created.length, 0, 'no reviewer: nothing was verified');
  assert.deepStrictEqual(f.gated.filter((g) => /rejected/.test(g.body)), [],
    'and the hand is NOT sent rework for a dependency it cannot install');
});

test('a branch that DROPS a dependency escalates too, though its suite would go GREEN', async () => {
  // The dangerous direction, and the reason this check is not "escalate on
  // MODULE_NOT_FOUND". A removed dep still resolves out of the linked root tree,
  // so the suite passes over code whose own package.json no longer declares what
  // it imports — a green that would break on a fresh `npm ci`. Nothing downstream
  // of a green suite looks for this.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  plantPkgs(repo, { ws: '^8.0.0', 'left-pad': '^1.3.0' }, { ws: '^8.0.0' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated despite a green suite');
  assert.match(esc[0].body, /left-pad/);
  assert.match(esc[0].body, /dropped by the branch/);
  assert.strictEqual(f.created.length, 0, 'and the green did NOT reach a reviewer');
});

test('an unchanged dependency set reaches the reviewer exactly as before', async () => {
  // The other half of the pair: without this the check above is satisfiable by a
  // rule that escalates every ticket, and the whole loop would stop.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  plantPkgs(repo, { ws: '^8.0.0' }, { ws: '^8.0.0' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'an identical dependency set is not a difference');
  assert.strictEqual(f.created.length, 1, 'ENTER: the reviewer was spawned, so the green path still runs');
});

test('a VERSION RANGE change is a difference too, not just a missing name', async () => {
  // A name-only comparison reads a re-ranged dep as unchanged and verifies the
  // branch against whatever version the root happens to have installed.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  plantPkgs(repo, { ws: '^8.0.0' }, { ws: '^9.0.0' });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /root has \^8\.0\.0, branch wants \^9\.0\.0/,
    'and names BOTH ranges — the lead cannot act on "ws differs"');
});

test('a repo with no package.json at all still runs its suite', async () => {
  // Guards the guard: every subject that predates this check has no package.json
  // in either tree, and a comparison that treated "unreadable" as "different"
  // would escalate all of them. Those subjects are that assertion; this
  // one states it on purpose so it cannot be deleted by accident.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'package.json')),
    'ENTER: neither tree has a package.json, which is the case under test');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'an absent package.json is not a dependency difference');
  assert.strictEqual(f.created.length, 1, 'the reviewer was spawned');
});

test('a DANGLING node_modules link names the dangle, not "could not link"', async () => {
  // fs.existsSync FOLLOWS symlinks, so a link whose target is gone (a root
  // `npm install` mid-flight) reads as ABSENT. The symlinkSync that follows then
  // fails EEXIST, and the escalation blames the link step for a tree that HAS
  // the link and is missing the TARGET — an error naming the wrong fix.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, suite: 'green' });
  const link = pathReal.join(repo.dir, 'wt', 'node_modules');
  fsReal.symlinkSync(pathReal.join(repo.dir, 'gone-node_modules'), link);
  assert.ok(!!fsReal.lstatSync(link) && !fsReal.existsSync(link),
    'ENTER: the link EXISTS and does not RESOLVE — the exact state the two calls disagree about');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /does not resolve/, 'the escalation names the DANGLE');
  assert.ok(!/could not link node_modules/.test(esc[0].body),
    'and does not blame the link step, which never ran and is not the fix');
});

// A root that declares NO dependencies has nothing to link, so the absence of a
// node_modules anywhere is not a failure to report — it is the correct state.
// Observed on team teamlab, a dependency-free node project: every ticket failed
// at the suite step until the lead made an empty node_modules by hand.
//
// Real temp dirs, and the method directly: the verdict IS the return value, and
// routing through the loop would test the two callers' dispositions instead.
// Each row states its own verdict as a literal rather than recomputing it.
const DEPLESS_ROWS = [
  ['no package.json at all', null, null],
  ['a package.json declaring neither', '{"name":"x"}', null],
  ['an empty dependencies', '{"dependencies":{}}', null],
  ['an empty devDependencies', '{"devDependencies":{}}', null],
  ['a REAL dependency', '{"dependencies":{"a":"1"}}', 'error'],
  ['a REAL devDependency', '{"devDependencies":{"a":"1"}}', 'error'],
  ['a malformed package.json', '{"dependencies":', 'error'],
];

for (const [label, manifest, verdict] of DEPLESS_ROWS) {
  test(`a root with ${label} and no node_modules → ${verdict === null ? 'nothing to link' : "today's error"}`, () => {
    const root = mkTmpRoot('clodex-depless-root-');
    const tree = mkTmpRoot('clodex-depless-tree-');
    if (manifest !== null) fsReal.writeFileSync(pathReal.join(root, 'package.json'), `${manifest}\n`);
    assert.ok(!fsReal.existsSync(pathReal.join(root, 'node_modules')),
      'ENTER: the root has no installed tree, which is the case under test');
    const f = mkLoop({ repo: mkRepo() });

    const got = f.m._linkWorktreeNodeModules(root, tree);

    const link = pathReal.join(tree, 'node_modules');
    if (verdict === null) {
      assert.strictEqual(got, null, 'nothing to link is not an error');
      // lstat, not existsSync: an absent link and a link to an absent target
      // both read as false through existsSync, and only the first is this claim.
      assert.throws(() => fsReal.lstatSync(link), { code: 'ENOENT' },
        'and no link was created — there was no source to point one at');
    } else {
      assert.strictEqual(got,
        `neither ${link} nor ${pathReal.join(root, 'node_modules')} exists — the suite cannot resolve its dependencies`,
        'a root that declares dependencies it has not installed keeps the error verbatim');
    }
  });
}

test('a linked node_modules leaves the tree clean when the root ignores only `node_modules/`', async () => {
  const root = mkTmpRoot('clodex-depless-root-');
  git(root, ['init', '-q', '-b', 'master']);
  git(root, ['config', 'user.email', 't@t.t']);
  git(root, ['config', 'user.name', 'T']);
  fsReal.writeFileSync(pathReal.join(root, '.gitignore'), 'node_modules/\n');
  git(root, ['add', '.gitignore']);
  git(root, ['commit', '-q', '-m', 'base']);
  fsReal.mkdirSync(pathReal.join(root, 'node_modules', 'a'), { recursive: true });
  const tree = pathReal.join(mkTmpRoot('clodex-depless-tree-'), 'tree');
  git(root, ['worktree', 'add', '-q', '-b', 'tl-nm', tree]);
  const f = mkLoop({ repo: mkRepo() });

  assert.strictEqual(f.m._linkWorktreeNodeModules(root, tree), null);
  assert.ok(fsReal.lstatSync(pathReal.join(tree, 'node_modules')).isSymbolicLink(), 'ENTER: the tree holds the node_modules symlink');

  assert.deepStrictEqual(await require('../git-worktree').isDirty(tree), { ok: true, dirty: false });
});
