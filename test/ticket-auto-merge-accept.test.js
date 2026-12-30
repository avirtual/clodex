'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { assertTicketDepsCovered } = require('./lib/loop-fixture-deps');
const {
  git, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, leadAccept, mkRepoWithChangelog,
} = require('./lib/ticket-auto-merge-fixture');

test('t955: the once-per-file seed dir does not leak reminders between fixtures', () => {
  const a = mkMerge({ repo: mkRepo() });
  assert.deepEqual(a.reminders.list(), []);
  a.reminders.add({ agent: 'team-hand', kind: 'in', spec: 'in 5m', body: 'from A' });
  assert.equal(a.reminders.list().length, 1);
  const b = mkMerge({ repo: mkRepo() });
  assert.deepEqual(b.reminders.list(), []);
  assert.equal(a.reminders.list().length, 1);
});

// ── the green path: the branch actually lands ──────────────────────────────

test('mkMerge injects every dep team-tickets.js reads', () => {
  // t574: getRemindScheduler was missing here, and its absence was swallowed by
  // the catch in `_cancelTicketReminders` — no subject could have caught it.
  const f = mkMerge({ repo: mkRepo() });
  assertTicketDepsCovered(assert, f.deps, {
    // resolveSystemPromptFile is optional in the same sense (t699): absent, the
    // reviewer preflight uses its built-in library join, which is what every
    // subject here measures. Wiring it would change what these fixtures test.
    // Deliberately unset: the merge subjects here run under the SHIPPED timeout.
    // gatherTeam is optional in that same sense: it is reached only from
    // _handleTeam's gather case, which no subject in this file drives — every
    // one here is about the ticket loop.
    // The team-metadata deps are optional in that same sense: createTeam,
    // kitCatalog and resolveKit are read only by _handleTeamCreate, setLead only
    // by _handleTeam's set-lead case, and no subject here drives any of them.
    // refreshAppMenu is optional in a STRONGER sense — the call site guards on
    // typeof, because a headless host wires no Electron menu at all.
      // getSandboxManager is optional in that same sense: it is read only by
      // _handleTeam's sandbox case, which no subject here drives — and a fixture
      // that DID inject one would have to fake docker to say anything. `fetch`
      // and getPeerManager ride with it for the same reason: their only reader is
      // that case, seeding the box's starting seats and naming its clodex version.
    optional: ['getWorkRoot', 'recheckWorkRoot', 'seatFolderSplit', 'ticketSuiteTimeoutMs', 'getPluginBundles', 'teamOf', 'teamOfSeat', 'teamsOfCwd', 'bindSeat', 'unbindSeat', 'rosterOf', 'pruneStaleRows', 'resolveSystemPromptFile', 'gatherTeam',
      'createTeam', 'kitCatalog', 'resolveKit', 'setLead', 'teamsDir', 'listTeams', 'loadManifest', 'refreshAppMenu',
        'getSandboxManager', 'getPeerManager', 'fetch'],
  });
});

test('an ACCEPT merges the branch into master with a merge commit', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')),
    'ENTER: master does not carry the work yet, or this measures nothing');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'a clean accept must not escalate');
  const head = f.masterHead();
  assert.notStrictEqual(head, before, 'master moved');
  // --no-ff is the claim, and only the PARENT COUNT proves it: a fast-forward
  // also moves master and also makes the file appear, so every other assertion
  // here passes under one.
  const parents = git(repo.dir, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(/\s+/);
  assert.strictEqual(parents.length, 3, 'HEAD is a merge commit with two parents, not a fast-forward');
  assert.strictEqual(fsReal.readFileSync(pathReal.join(repo.dir, 'work.txt'), 'utf8'), 'the work\n',
    'and the working tree really carries the branch content');
});

test('the post-merge suite leaves a "post-merge suite running" traffic row before "merged:"', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const bodies = f.broadcasts
    .filter((b) => b.channel === 'ipc-message' && b.msg && b.msg.from === 'ticket-loop')
    .map((b) => b.msg.body);
  const running = bodies.findIndex((b) => b.startsWith('ticket t1 post-merge suite running on '));
  const merged = bodies.findIndex((b) => b.startsWith('ticket t1 merged: '));
  assert.ok(merged >= 0, `ENTER: the merge landed and was announced: ${JSON.stringify(bodies)}`);
  assert.ok(running >= 0 && running < merged, `the running row precedes merged: ${JSON.stringify(bodies)}`);
  assert.strictEqual(bodies[running], `ticket t1 post-merge suite running on ${git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD'])}`);
  const row = f.broadcasts.find((b) => b.msg && b.msg.body === bodies[running]).msg;
  assert.strictEqual(row.type, 'task');
  assert.strictEqual(row.to, f.team.lead);
});

test('the merge message names the ticket, the branch and the review rounds', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });

  await f.m._autoMergeTicket(f.team, 't1', { ...LANDED, reviewRound: 3 }, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge happened, so there is a message to read');
  const body = git(repo.dir, ['log', '-1', '--format=%B', 'master']);
  assert.match(body, /^Merge t1: /m, 'the subject names the ticket');
  assert.match(body, /make the widget reentrant/, 'and carries its title');
  assert.match(body, /Branch: tl-1/);
  assert.match(body, /Review rounds: 3/, 'the rounds come off the landed verdict, not a guess');
});

test('a backtick in the ticket title survives into the merge message verbatim', async () => {
  // The title is agent-written text and reaches git unescaped, so this pins that
  // shell metacharacters in it are not mangled or expanded on the way.
  //
  // It does NOT pin the `-F <file>` route, and must not be read as doing so:
  // measured, this subject passes identically against a build that switches to
  // `-m`. The reason is that git-worktree's `git()` runs execFile with an argv
  // array and NO shell, so there is no substitution for a backtick to trigger in
  // either form. `-F` is still what ships — the message is multi-line by
  // construction, which is a real argument — but the shell-injection argument for
  // it does not apply to this codebase, and no assertion here can enforce the flag.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: { spec: 'fix the `loopStep` guard — tasks/merge-fixture' } });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge happened');
  const body = git(repo.dir, ['log', '-1', '--format=%B', 'master']);
  assert.match(body, /fix the `loopStep` guard/, 'the backticked title is in the message, unexpanded');
});

// ── t825: the green merge closes the ticket out, end to end ────────────────
// THE subject for this ticket's headline behaviour, and it is the only one that
// reaches it through production code. Every other green-merge subject in this
// file runs with no persistence record for `team-hand`, so `ephemeralSeat` is
// false, `complete` is false, and the notice they observe says `Step owed:` —
// which means `const complete = false` was GREEN across the entire suite, as was
// deleting the `closeOut` argument from the `_notifyMergeLanded` call. Three
// production wires (complete ever true, `loopClosedOut` ever stamped, `closeOut`
// ever threaded) were pinned only in their negative direction.
//
// So this one pays for a REAL linked worktree and a REAL ephemeral record: they
// are what `_closeOutMergedTicket` reads to reach the `tree clean` row, and a
// stub of either would put the assertions back to measuring the fixture.
test('t825: a green merge retires the seat, removes the tree, deletes the ref, and REPORTS it', async () => {
  const { repo, ticketOver } = mkRepoWithChangelog();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const wtPath = pathReal.join(repo.dir, 'wt');
  // A real linked checkout on the ticket branch — what `destroy()` removes and
  // what makes `git branch -d` refusable until it is gone.
  execFileSync('git', ['-C', repo.dir, 'worktree', 'add', '-q', wtPath, 'tl-1'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  const f = mkMerge({ repo, ticketOver });
  // `ephemeral: true` is THE fact that opens the teardown gate; without the
  // record, absence of evidence keeps the seat and this subject measures the
  // step-owed arm instead.
  f.persistence.upsert({
    name: 'team-hand', cwd: wtPath, ephemeral: true,
    worktree: { path: wtPath, branch: 'tl-1', baseSha: repo.baseSha },
  });
  // The merge fixture stubs `kill` to drop the record, but `destroy()` also
  // awaits `_waitForExit`, which polls `this.sessions` for up to 8s. The stub
  // kill never deletes the session, so without this the teardown stalls the
  // whole 8s before removing the tree.
  f.m.kill = async (n) => { f.persistence.remove(n); f.m.sessions.delete(n); };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge itself happened and escalated nothing');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: exactly one MERGED notice');
  const lines = notes[0].body.split('\n');
  assert.ok(lines[2].startsWith('Closed out: merged into'),
    `line 2 reports the final state in the accept's own words. Got:\n${notes[0].body}`);
  assert.ok(lines[2].includes('team-hand retired and its worktree removed'),
    'naming the seat and the tree, which is the part nothing else reports');
  assert.ok(lines[2].includes('branch tl-1 deleted'), 'and the ref');

  // The three sentences that must NOT survive a close-out. Each was true of
  // every notice before this ticket, so their absence is the behaviour change.
  assert.ok(!notes[0].body.includes('Step owed:'), 'nothing is owed');
  assert.ok(!notes[0].body.includes('Nothing was torn down'), 'and plenty was');
  assert.ok(!notes[0].body.includes('[agent:task accept'),
    'the verb is not rendered at all — emitting it would be a no-op that bills a lead turn');

  // The RECORD, which is what makes a later accept a no-op and what the nudge
  // gate reads.
  const t = f.one();
  assert.ok(t.loopClosedOut && typeof t.loopClosedOut.at === 'number',
    'the close-out is stamped complete, which is what silences a later accept and the watchdog');
  assert.strictEqual(t.acceptedBy, 'ticket-loop', 'attributed to the loop, which did it');
  assert.strictEqual(t.closedOut, true, 'and the ticket is closed out');

  // DISK, not the record's opinion of disk. A teardown that updated fields and
  // left the checkout behind would pass every assertion above.
  assert.ok(!fsReal.existsSync(wtPath), 'the worktree is gone from disk');
  const branches = git(repo.dir, ['branch', '--list', 'tl-1']);
  assert.strictEqual(branches.trim(), '', 'and tl-1 is no longer a branch');
  assert.strictEqual(f.persistence.get('team-hand'), null, 'the seat record went with it');
});

// The ROUND AFTER an accept that kept the tree. `_finishAccept` stamps
// `acceptedAt` on every arm, including the dirty-tree downgrade that closes the
// ticket out but removes nothing — so a reject on that row used to leave a
// reopened ticket reading as accepted, and the NEXT round's loop guards skipped
// the close-out off the stale field and reported one that never ran.
test('t825: a reject clears the accept stamp, so the round after a kept-tree accept still closes out', async () => {
  const { repo, ticketOver } = mkRepoWithChangelog();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const wtPath = pathReal.join(repo.dir, 'wt');
  execFileSync('git', ['-C', repo.dir, 'worktree', 'add', '-q', wtPath, 'tl-1'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  const f = mkMerge({ repo, ticketOver });
  f.persistence.upsert({
    name: 'team-hand', cwd: wtPath, ephemeral: true,
    worktree: { path: wtPath, branch: 'tl-1', baseSha: repo.baseSha },
  });
  f.m.kill = async (n) => { f.persistence.remove(n); f.m.sessions.delete(n); };

  // Round 1's outcome, written as the dirty downgrade leaves it: closed out AND
  // stamped, tree and branch KEPT. That pairing is the whole hazard — a row that
  // says accepted over a checkout still on disk.
  {
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now() - 60000;
    row.acceptedBy = 'ticket-loop';
    row.acceptNote = 'the tree was dirty';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
  }

  // The REAL reject, which is the transition under test.
  const replies = [];
  f.m._taskReject(f.m.sessions.get('lead'), f.team,
    { id: 't1', body: 'round 2: the tree needs another pass' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject really landed');
  const reopened = f.one();
  assert.strictEqual(reopened.acceptedAt, undefined, 'a reopened ticket is not accepted');
  assert.strictEqual(reopened.acceptedBy, undefined, 'and nobody is credited with accepting it');
  assert.strictEqual(reopened.acceptNote, undefined, 'nor does the note outlive the accept it annotated');

  // Round 2 reports done, and the loop merges again. This is where the stale
  // stamp used to bite: `state` is `done` once more, so `reopened` is false, and
  // `acceptedAt` alone would make the loop skip its own close-out.
  {
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.state = 'done';
    f.tstore.save(f.team.root, ts);
  }
  const realCloseOut = f.m._closeOutMergedTicket.bind(f.m);
  let closeOutCalls = 0;
  let closeOutBy = null;
  f.m._closeOutMergedTicket = async (...args) => {
    closeOutCalls += 1;
    closeOutBy = args[3] && args[3].by;
    return realCloseOut(...args);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(closeOutCalls, 1, 'the loop runs its close-out on the round after the reject');
  assert.strictEqual(closeOutBy, 'ticket-loop', 'as the loop, not as anyone else');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: one MERGED notice for the second merge');
  const lines = notes[0].body.split('\n');
  assert.ok(lines[2].startsWith('Closed out: merged into'),
    `line 2 reports a teardown that really ran. Got:\n${notes[0].body}`);
  // DISK, because the failure this pins renders the same sentence while the
  // checkout is still there.
  assert.ok(!fsReal.existsSync(wtPath), 'the worktree really is gone this time');
  assert.strictEqual(git(repo.dir, ['branch', '--list', 'tl-1']).trim(), '', 'and so is the ref');
  assert.ok(f.one().loopClosedOut, 'and the close-out is stamped');
});

// ── t825: the accept that lands DURING the post-merge suite ────────────────
// Unguarded, the loop tears down a second time over a tree that is already
// gone: `isMerged` answers `ok:false` on the deleted ref, the `!m.ok` arm says
// "worktree and branch were KEPT. Nothing was removed" about a seat, a checkout
// and a ref that do not exist, `_finishAccept` overwrites `acceptedBy` with
// `ticket-loop`, and the nudge gate then wakes the lead over a finished ticket.
test('t825: a lead accept during the post-merge suite is REPORTED, not overwritten', async () => {
  const { repo, ticketOver } = mkRepoWithChangelog();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver });
  // The interleave, at the real seam: the suite runs between the merge and the
  // close-out, so stamping the accept from inside the suite stub is the honest
  // place for it — a patch applied before `_autoMergeTicket` would be the
  // already-accepted case the top-of-function gate catches, not this one.
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const out = await realSuite(...args);
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
    return out;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice still went out');
  const t = f.one();
  assert.strictEqual(t.acceptedBy, 'lead',
    'the lead who actually emitted the verb keeps the attribution — the loop must not restamp it');
  assert.ok(!t.loopClosedOut,
    'and the loop does not claim a close-out it did not perform');
  assert.ok(!notes[0].body.includes('Step owed:'),
    `the ticket is accepted, so nothing is owed. Got:\n${notes[0].body}`);
  assert.ok(!notes[0].body.includes('Nothing was removed'),
    'and the notice must never say that over a teardown the lead already ran');
  assert.ok(notes[0].body.includes('Closed out: lead accepted it while the post-merge suite ran'),
    `line 2 reports who closed it and when. Got:\n${notes[0].body}`);
});

function mkMergeWithTree(opts = {}) {
  const { repo, ticketOver } = mkRepoWithChangelog();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const wtPath = pathReal.join(repo.dir, 'wt');
  execFileSync('git', ['-C', repo.dir, 'worktree', 'add', '-q', wtPath, 'tl-1'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  const f = mkMerge({ repo, ticketOver, ...opts });
  f.persistence.upsert({
    name: 'team-hand', cwd: wtPath, ephemeral: true,
    worktree: { path: wtPath, branch: 'tl-1', baseSha: repo.baseSha },
  });
  f.m.kill = async (n) => { f.persistence.remove(n); f.m.sessions.delete(n); };
  return { repo, wtPath, f };
}

test('#45 F2: a lead accept while the post-merge suite runs is VETOED and tears nothing down', async () => {
  const { repo, wtPath, f } = mkMergeWithTree();
  const realSuite = f.m._runTicketSuite.bind(f.m);
  let during = null;
  f.m._runTicketSuite = async (...args) => {
    const row = f.one();
    const reply = await leadAccept(f);
    during = {
      reply,
      mergeWaiting: row.mergeWaiting,
      state: f.one().state,
      stillMerging: f.one().mergeWaiting,
      closedOut: f.one().closedOut,
      acceptedAt: f.one().acceptedAt,
      tree: fsReal.existsSync(wtPath),
      branch: git(repo.dir, ['branch', '--list', '--format=%(refname:short)', 'tl-1']).trim(),
      seat: !!f.persistence.get('team-hand'),
    };
    return realSuite(...args);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(during.mergeWaiting, 'merging', 'ENTER: the accept really landed in the merging window');
  assert.match(during.reply, /post-merge suite has not answered yet \(merge [0-9a-f]{40} is on the trunk, unverified\); accept again after the MERGED or MERGE FAILED notice/);
  assert.strictEqual(during.state, 'done');
  assert.strictEqual(during.stillMerging, 'merging', 'the row is still done+merging');
  assert.strictEqual(during.closedOut, undefined, 'the veto did not close the ticket out');
  assert.strictEqual(during.acceptedAt, undefined, 'nor stamp an accept');
  assert.strictEqual(during.tree, true, 'the worktree is still on disk');
  assert.strictEqual(during.branch, 'tl-1', 'and the branch is still a ref');
  assert.strictEqual(during.seat, true, 'and the seat record is kept');

  assert.strictEqual(f.landed().length, 1, 'ENTER: the green suite announced the merge');
  assert.ok(f.one().loopClosedOut, 'after the green suite the loop closed it out itself');
  assert.ok(!fsReal.existsSync(wtPath), 'removing the tree');
  assert.strictEqual(git(repo.dir, ['branch', '--list', 'tl-1']).trim(), '', 'and the ref');
  assert.match(await leadAccept(f), /already closed out by the loop/, 'so the second accept finds nothing left to do');
});

test('#45 F2: a second accept after the suite answered closes the ticket out', async () => {
  const { repo, wtPath, f } = mkMergeWithTree();
  const realSuite = f.m._runTicketSuite.bind(f.m);
  let first = null;
  f.m._runTicketSuite = async (...args) => { first = await leadAccept(f); return realSuite(...args); };
  f.m._closeOutMergedTicket = ((real) => async (team, row, tickets, o) => (o.by === 'ticket-loop'
    ? { ok: false, closedOut: false, text: 'the loop left the close-out to the lead' }
    : real(team, row, tickets, o)))(f.m._closeOutMergedTicket.bind(f.m));

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.match(first, /has not answered yet/, 'ENTER: the first accept was vetoed');
  assert.strictEqual(f.one().mergeWaiting, undefined, 'ENTER: the suite answered and cleared the waiting mark');
  assert.ok(fsReal.existsSync(wtPath), 'ENTER: the tree survived to the second accept');
  const second = await leadAccept(f);
  assert.match(second, /branch tl-1 deleted/, `the second accept took the merged arm. Got:\n${second}`);
  assert.strictEqual(f.one().closedOut, true);
  assert.ok(!fsReal.existsSync(wtPath));
  assert.strictEqual(git(repo.dir, ['branch', '--list', 'tl-1']).trim(), '');
});

test('#45 F2: a red suite after an accept already tore the branch down names the restore command', async () => {
  const { repo, f } = mkMergeWithTree({ suite: 'red' });
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    if (args[3] && args[3].preMerge) return realSuite(...args);
    execFileSync('git', ['-C', repo.dir, 'worktree', 'remove', '--force', pathReal.join(repo.dir, 'wt')], { timeout: 30000, killSignal: 'SIGKILL' });
    git(repo.dir, ['branch', '-D', 'tl-1']);
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
    return realSuite(...args);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the red suite escalated');
  assert.match(esc[0].body, /REVERTED the merge/, 'ENTER: and reverted');
  const sha = f.one().mergeWaitingSha || git(repo.dir, ['log', '--merges', '-1', '--format=%H', 'master']).trim();
  assert.ok(esc[0].body.includes(`branch tl-1 ${sha}^2`), `the escalation names the restore command. Got:\n${esc[0].body}`);
  assert.match(esc[0].body, /DELETED by an accept \(lead\)/);
  assert.ok(!esc[0].body.includes('the branch is untouched'), 'and no longer claims the branch is untouched');
});

test('t2462: a red post-merge suite that dropped team env names them in the escalation', async () => {
  const { f } = mkMergeWithTree({ suite: 'red' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'off', mergeEnv: { HOME: '/h' } };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the red suite escalated');
  assert.match(esc[0].body, /after the merge — /, 'ENTER: on the red arm');
  assert.ok(esc[0].body.includes('\nteam env not applied here: HOME (reserved)'), esc[0].body);
});

test('#45 F2: a red suite after an accept that KEPT the branch does not call it deleted', async () => {
  const { repo, f } = mkMergeWithTree({ suite: 'red' });
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
    return realSuite(...args);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the red suite escalated');
  assert.match(esc[0].body, /REVERTED the merge/, 'ENTER: and reverted');
  assert.strictEqual(f.one().closedOut, true, 'ENTER: the row reads closed out');
  assert.strictEqual(git(repo.dir, ['branch', '--list', '--format=%(refname:short)', 'tl-1']).trim(), 'tl-1', 'ENTER: the branch is still a ref');
  assert.ok(esc[0].body.includes('the branch is untouched'), `Got:\n${esc[0].body}`);
  assert.doesNotMatch(esc[0].body, /DELETED/);
});

test('#48 F6: a red suite after an accept deleted the branch says DELETED even when a tag carries the branch name', async () => {
  const { repo, f } = mkMergeWithTree({ suite: 'red' });
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    if (args[3] && args[3].preMerge) return realSuite(...args);
    execFileSync('git', ['-C', repo.dir, 'worktree', 'remove', '--force', pathReal.join(repo.dir, 'wt')], { timeout: 30000, killSignal: 'SIGKILL' });
    git(repo.dir, ['branch', '-D', 'tl-1']);
    git(repo.dir, ['tag', 'tl-1', 'master']);
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
    return realSuite(...args);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the red suite escalated');
  assert.match(esc[0].body, /REVERTED the merge/, 'ENTER: and reverted');
  assert.strictEqual(git(repo.dir, ['tag', '--list', 'tl-1']).trim(), 'tl-1', 'ENTER: the same-named tag exists');
  assert.match(esc[0].body, /DELETED by an accept \(lead\)/, `Got:\n${esc[0].body}`);
  assert.ok(!esc[0].body.includes('the branch is untouched'));
});

test('#48 F6: a red suite whose branch probe hits a real git failure claims neither DELETED nor untouched', async () => {
  const { f } = mkMergeWithTree({ suite: 'red' });
  const realSuite = f.m._runTicketSuite.bind(f.m);
  const realRefState = f.deps.gitWorktree.refState;
  const notRepo = mkTmpRoot('clodex-not-a-repo-');
  let probed = 0;
  f.m._runTicketSuite = async (...args) => {
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    row.closedOut = true;
    f.tstore.save(f.team.root, ts);
    f.deps.gitWorktree.refState = async (cwd, ref) => {
      if (ref !== 'refs/heads/tl-1') return realRefState(cwd, ref);
      probed += 1;
      return realRefState(notRepo, ref);
    };
    return realSuite(...args);
  };

  try {
    await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);
  } finally { f.deps.gitWorktree.refState = realRefState; }

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the red suite escalated');
  assert.match(esc[0].body, /REVERTED the merge/, 'ENTER: and reverted');
  assert.ok(probed >= 1, 'ENTER: the branch probe ran against a dir git refuses');
  assert.match(esc[0].body, /could not be checked/, `Got:\n${esc[0].body}`);
  assert.doesNotMatch(esc[0].body, /DELETED/);
  assert.ok(!esc[0].body.includes('the branch is untouched'));
});

const ACCEPT_NOTE = 'ship it';

test('#45 F2 _suiteVeto: an accept that enters while merging is refused before the merge check and keeps its note', async () => {
  let checks = 0;
  const real = require('../git-worktree');
  const { repo, wtPath, f } = mkMergeWithTree({
    ticketOver: { mergeWaiting: 'merging' },
    gitOver: { isMerged: async (...a) => { checks += 1; return real.isMerged(...a); } },
  });
  const reply = await leadAccept(f, ACCEPT_NOTE);
  assert.match(reply, /post-merge suite has not answered yet/);
  assert.match(reply, /your task accept body \(7 bytes\)/);
  assert.strictEqual(checks, 0, 'refused at entry, before the merge check');
  assert.ok(fsReal.existsSync(wtPath));
  assert.strictEqual(git(repo.dir, ['branch', '--list', '--format=%(refname:short)', 'tl-1']).trim(), 'tl-1');
});

test('#45 F2 _suiteVeto: an accept that sees merging only after its merge check is refused and keeps its note', async () => {
  let stamp = () => {};
  const real = require('../git-worktree');
  const { repo, wtPath, f } = mkMergeWithTree({
    gitOver: { isMerged: async (...a) => { stamp(); return real.isMerged(...a); } },
  });
  stamp = () => {
    const ts = f.tstore.load(f.team.root);
    ts.find((t) => t.id === 't1').mergeWaiting = 'merging';
    f.tstore.save(f.team.root, ts);
  };
  assert.strictEqual(f.one().mergeWaiting, undefined, 'ENTER: not merging when the accept enters');
  const reply = await leadAccept(f, ACCEPT_NOTE);
  assert.match(reply, /post-merge suite has not answered yet/);
  assert.match(reply, /your task accept body \(7 bytes\)/);
  assert.ok(fsReal.existsSync(wtPath));
  assert.strictEqual(git(repo.dir, ['branch', '--list', '--format=%(refname:short)', 'tl-1']).trim(), 'tl-1');
});

// The same interleave on the accept arms that keep the tree. `!m.ok` and
// `!m.merged` stamp `acceptedAt`, set NO `closedOut`, and reply "accept again
// once it can" — so reading the stamp alone reports a close-out over a worktree,
// a branch and a seat that are all still there, with nothing left to say so.
test('an accept made before the merge is not reported as made during the suite', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  {
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now() - 60000;
    row.acceptedBy = 'lead';
    f.tstore.save(f.team.root, ts);
  }

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice went out');
  const body = notes[0].body;
  assert.ok(!body.includes('while the post-merge suite ran'),
    `an accept that landed before the merge is not reported as landing during the suite. Got:\n${body}`);
  assert.ok(body.includes('lead accepted it before the merge landed, but that accept did not finish the cleanup'),
    `the notice says when the accept landed. Got:\n${body}`);
  assert.strictEqual(f.one().closedOut, undefined, 'the pre-merge accept did not close the ticket out');
  assert.ok(!body.includes('Closed out:'), `so the notice claims no close-out. Got:\n${body}`);
  assert.ok(body.includes('Step owed:'), 'and the accept is still owed');
  assert.notStrictEqual(git(repo.dir, ['branch', '--list', 'tl-1']).trim(), '', 'the branch is kept');
});

test('a throw after the suite passed escalates, and says the merge was verified', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  f.m._mergeTouchedChangelog = async () => { throw new Error('changelog check exploded'); };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation goes out');
  assert.match(esc[0].body, /IS on master and its post-merge suite passed \(5\/5 passing/, `the escalation names the landed merge. Got:\n${esc[0].body}`);
  assert.strictEqual(f.one().mergeError, 'unexpected', 'and the board carries the MERGE FAILED mark');
});

test('reject clears a stale undelivered merge escalation', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, ticketOver: {
    loopStep: undefined, verdict: 'ACCEPT', mergeError: 'clean-tree',
    escalationUndelivered: { step: 'clean-tree', body: 'b' },
  } });
  assert.ok(f.one().escalationUndelivered && f.one().mergeError, 'ENTER: the stale escalation and mark are on the saved row');
  const replies = [];
  f.m._taskReject(f.m.sessions.get('lead'), f.team,
    { id: 't1', body: 'round 2: the tree needs another pass' }, (msg) => replies.push(msg));
  assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject really landed');
  const row = f.one();
  assert.ok(!('escalationUndelivered' in row), 'the previous round\'s undelivered escalation goes with the reopen');
  assert.ok(!('mergeError' in row), 'and so does the merge mark it escalated');
});

test('t825: an in-flight accept that did NOT close out still owes the step', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const out = await realSuite(...args);
    const ts = f.tstore.load(f.team.root);
    const row = ts.find((t) => t.id === 't1');
    row.acceptedAt = Date.now();
    row.acceptedBy = 'lead';
    f.tstore.save(f.team.root, ts);
    return out;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice still went out');
  assert.strictEqual(f.one().closedOut, undefined,
    'ENTER: the accept really did not close the ticket out, or this is the subject above');
  const body = notes[0].body;
  assert.ok(!body.includes('Closed out:'),
    `an accept that kept the tree is not a close-out. Got:\n${body}`);
  assert.ok(body.includes('Step owed:'), 'the step is still owed, and the lead is the only one who can pay it');
  assert.ok(body.includes('lead accepted it while the post-merge suite ran, but that accept did not finish the cleanup'),
    `and the reason names who acted and what is left. Got:\n${body}`);
  assert.ok(body.includes('Nothing was torn down'),
    'the reassurance is true here: worktree, branch and seat are all still there');
});

test('t825: _closeOutMergedTicket refuses for the loop when an accept already landed', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  // The guard inside the function, not at the call site: every arm here ends in
  // `_finishAccept`, which stamps `acceptedBy` unconditionally, so a caller that
  // forgot to ask would silently re-attribute the lead's accept. Driven directly
  // to pin the refusal independently of the merge step's own check.
  const ts = f.tstore.load(f.team.root);
  const row = ts.find((t) => t.id === 't1');
  row.acceptedAt = 1700000000000;
  row.acceptedBy = 'lead';
  row.closedOut = true;
  f.tstore.save(f.team.root, ts);

  f.m.destroy = async () => { throw new Error('the teardown ran despite an accept having landed'); };
  const r = await f.m._closeOutMergedTicket(f.team, row, ts, { by: 'ticket-loop' });

  assert.ok(r.already, 'the loop is told an accept beat it');
  assert.ok(r.text.includes('lead accepted it first'), `and by whom. Got: ${r.text}`);
  assert.strictEqual(f.one().acceptedBy, 'lead', 'the stamp is untouched');
  assert.ok(!f.one().loopClosedOut, 'and nothing claims the loop finished it');

  // One-sided: a LEAD accept may still run over a loop close-out, because that
  // is the dirty-row recovery. Gating both ways would strand that tree.
  const ts2 = f.tstore.load(f.team.root);
  const row2 = ts2.find((t) => t.id === 't1');
  const r2 = await f.m._closeOutMergedTicket(f.team, row2, ts2, { by: 'lead' });
  assert.ok(!r2.already, 'a lead accept is not refused by the same condition');
});

// The REJECT half of the suite-window race, and the more destructive one: a
// reject sets `state='open'` and clears `closedOut` AND `loopClosedOut` while
// never setting `acceptedAt`, so an accept-only guard falls straight through
// and the loop retires the seat the rework was just sent to. The three sibling
// re-reads in this file all ask `state === 'done'` for exactly this reason.
test('t825: a REJECT during the post-merge suite leaves the rework round its seat, tree and branch', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const wtPath = pathReal.join(repo.dir, 'wt');
  execFileSync('git', ['-C', repo.dir, 'worktree', 'add', '-q', wtPath, 'tl-1'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  const f = mkMerge({ repo });
  // A loop-minted hand with a clean tree — the ONE shape whose teardown gate
  // opens. Without the record `ephemeralSeat` is false and the seat survives for
  // an unrelated reason, which would make this subject vacuous.
  f.persistence.upsert({
    name: 'team-hand', cwd: wtPath, ephemeral: true,
    worktree: { path: wtPath, branch: 'tl-1', baseSha: repo.baseSha },
  });
  f.m.kill = async (n) => { f.persistence.remove(n); f.m.sessions.delete(n); };

  // Counted, because the three state guards all render the same sentence: with
  // only the disk and the notice to look at, this subject passes whichever layer
  // caught the reopen, and so pins none of them. The call site's job is that the
  // close-out is never ENTERED — the refusal inside it is the second line of
  // defence, not the first.
  const realCloseOut = f.m._closeOutMergedTicket.bind(f.m);
  let closeOutCalls = 0;
  f.m._closeOutMergedTicket = async (...args) => { closeOutCalls += 1; return realCloseOut(...args); };

  // The REAL `_taskReject`, fired at the real seam, exactly as the mid-merge
  // reject subject below does for `currentBranch`.
  const realSuite = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...args) => {
    const out = await realSuite(...args);
    const replies = [];
    f.m._taskReject(f.m.sessions.get('lead'), f.team,
      { id: 't1', body: 'round 2: the report over-states the claim' }, (msg) => replies.push(msg));
    assert.match(replies.join('\n'), /reopened \(rework\)/, 'ENTER: the reject really landed, mid-suite');
    return out;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the ticket is open for rework when the loop reaches its close-out');
  assert.strictEqual(closeOutCalls, 0,
    'the merge step reads the row and declines to call the close-out at all');
  // The teardown must not have run. Each of these is a separate irreversible
  // loss, so none of them stands in for the others.
  assert.ok(fsReal.existsSync(wtPath), 'the rework round keeps its checkout');
  // `+ tl-1`, not `tl-1`: git marks a branch checked out in a LINKED worktree
  // with a leading `+`, which is itself the evidence that the tree survived.
  // Matched rather than compared, so the subject does not re-break if that
  // decoration changes.
  assert.match(git(repo.dir, ['branch', '--list', 'tl-1']), /\btl-1\b/,
    'and its branch — the round-2 hand commits onto it');
  assert.ok(f.persistence.get('team-hand'), 'and its seat record');
  assert.ok(f.m.sessions.has('team-hand'), 'and the seat itself, which is where the rework was just sent');

  // The STAMPS, which is how this failure outlives the round: `loopClosedOut` on
  // an open row makes every later `task accept` a no-op, so the round-2 tree
  // could never be torn down by any verb.
  assert.ok(!('loopClosedOut' in t),
    'no close-out is stamped on a reopened ticket — that stamp is what would strand the rework tree for ever');
  assert.ok(!('closedOut' in t), 'and the reject`s clearing of closedOut stands');
  assert.strictEqual(t.acceptedBy, undefined, 'nothing attributes an accept that nobody made');

  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice still went out — the merge itself stands');
  assert.ok(!notes[0].body.includes('Closed out: merged into'),
    `the notice must not claim a teardown over a reopened ticket. Got:\n${notes[0].body}`);
  assert.ok(!notes[0].body.includes('Step owed:'),
    '`Step owed:` would name a verb _taskAccept refuses outright on an open ticket');
  assert.ok(notes[0].body.includes('Reopened by rework (open) during the post-merge suite'),
    `line 2 reports the reopen and asks for nothing. Got:\n${notes[0].body}`);
  // The reassurance four lines below line 2 renders the same verb, and on this
  // arm it is one `_taskAccept` refuses outright — a notice that says "no step is
  // owed" and then names a step is a notice the lead acts on and gets an error
  // from.
  assert.ok(!notes[0].body.includes('[agent:task accept'),
    `the notice offers no verb at all on a reopened ticket. Got:\n${notes[0].body}`);
});

test('t825: _closeOutMergedTicket refuses for the loop on a ticket that is not done', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  // The defence-in-depth twin: the loop does not go through `_taskAccept`, so
  // its `state !== 'done'` refusal never protects this path. Every arm here ends
  // in `_finishAccept`, which stamps unconditionally.
  const ts = f.tstore.load(f.team.root);
  const row = ts.find((t) => t.id === 't1');
  row.state = 'open';
  delete row.closedOut;
  f.tstore.save(f.team.root, ts);
  f.m.destroy = async () => { throw new Error('the loop tore down a ticket that was open for rework'); };

  // The post-`isMerged` re-read refuses a reopen too, and its `{ok:false,
  // closedOut:false, reopened:true}` is indistinguishable from this one's — so
  // the flags alone pin whichever layer happened to catch it. The ENTRY guard's
  // distinct claim is that it refuses BEFORE any git runs, which is both the
  // sentence it returns and the fact that `isMerged` is never reached.
  const realIsMerged = require('../git-worktree').isMerged;
  let mergeChecks = 0;
  f.deps.gitWorktree.isMerged = async (...args) => { mergeChecks += 1; return realIsMerged(...args); };

  let r;
  try {
    r = await f.m._closeOutMergedTicket(f.team, row, ts, { by: 'ticket-loop' });
  } finally {
    f.deps.gitWorktree.isMerged = realIsMerged;
  }

  assert.ok(r.reopened, `the loop is refused on an open ticket. Got: ${r.text}`);
  assert.strictEqual(r.ok, false, 'and it is NOT reported as a close-out');
  assert.strictEqual(r.closedOut, false, 'nor as closing the ticket');
  assert.strictEqual(mergeChecks, 0,
    'refused on ENTRY — a state the caller could have read itself is not worth a git call');
  assert.ok(r.text.includes('before the loop could close it out'),
    `and the sentence says where it stopped, which is how the two refusals differ. Got: ${r.text}`);
  assert.ok(!f.one().loopClosedOut, 'nothing is stamped');
  assert.strictEqual(f.one().acceptedBy, undefined, 'and no accept is attributed');
});

test('t825: the MIRROR race — a lead accept in flight when the loop closes out does not tear down twice', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const ts = f.tstore.load(f.team.root);
  const row = ts.find((t) => t.id === 't1');
  f.tstore.save(f.team.root, ts);

  // The lead's accept passed `_taskAccept`'s `loopClosedOut` gate on a snapshot,
  // and the loop finishes inside the `isMerged` await below it. Intent handlers
  // are synchronous, so that await is the only place this can interleave — which
  // is why the re-check lives immediately after it rather than at the top.
  const realIsMerged = require('../git-worktree').isMerged;
  let interleaved = false;
  f.deps.gitWorktree.isMerged = async (...args) => {
    const out = await realIsMerged(...args);
    if (!interleaved) {
      interleaved = true;
      const ts2 = f.tstore.load(f.team.root);
      const r2 = ts2.find((t) => t.id === 't1');
      r2.acceptedAt = Date.now(); r2.acceptedBy = 'ticket-loop'; r2.closedOut = true;
      r2.loopClosedOut = { at: Date.now(), text: 'ticket t1 accepted — merged into master; team-hand retired and its worktree removed; branch tl-1 deleted.' };
      f.tstore.save(f.team.root, ts2);
    }
    return out;
  };
  f.m.destroy = async () => { throw new Error('the lead accept tore down a tree the loop had already removed'); };

  // `finally`, because `f.deps.gitWorktree` IS the live `require('../git-worktree')`
  // object whenever the fixture gets no `gitOver` — shared with every other
  // subject in the runner. A throw here with a bare restore below it would leave
  // the stub installed process-wide and cascade into unrelated files.
  let r;
  try {
    r = await f.m._closeOutMergedTicket(f.team, row, ts, { by: 'lead' });
  } finally {
    f.deps.gitWorktree.isMerged = realIsMerged;
  }

  assert.ok(interleaved, 'ENTER: the close-out really landed inside the await, or this races nothing');
  assert.ok(r.already, `the lead's accept finds the work done and says so. Got: ${r.text}`);
  assert.ok(r.text.includes('the loop closed it out while this accept was running'),
    `and names why it did nothing. Got: ${r.text}`);
});

// The OTHER direction of the same await. The entry gates are deliberately
// asymmetric — a lead accept over a loop close-out is the dirty-row recovery —
// but that argument is about entering, not about a race already in flight. Here
// the lead's accept enters the window and stamps; the loop must yield, or it
// restamps `acceptedBy` to itself and a `deleteBranch` failure on the
// already-deleted ref leaves `complete` false, which re-arms the nudge over a
// ticket the lead already finished.
test('t825: the mirror in the LOOP direction — a lead accept inside the isMerged window is not restamped', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const ts = f.tstore.load(f.team.root);
  const row = ts.find((t) => t.id === 't1');

  const realIsMerged = require('../git-worktree').isMerged;
  let interleaved = false;
  f.deps.gitWorktree.isMerged = async (...args) => {
    const out = await realIsMerged(...args);
    if (!interleaved) {
      interleaved = true;
      const ts2 = f.tstore.load(f.team.root);
      const r2 = ts2.find((t) => t.id === 't1');
      r2.acceptedAt = Date.now(); r2.acceptedBy = 'lead'; r2.closedOut = true;
      f.tstore.save(f.team.root, ts2);
    }
    return out;
  };
  f.m.destroy = async () => { throw new Error('the loop tore down a tree the lead had already accepted'); };

  let r;
  try {
    r = await f.m._closeOutMergedTicket(f.team, row, ts, { by: 'ticket-loop' });
  } finally {
    f.deps.gitWorktree.isMerged = realIsMerged;
  }

  assert.ok(interleaved, 'ENTER: the accept really landed inside the await, or this races nothing');
  assert.ok(r.already, `the loop finds the accept and stands down. Got: ${r.text}`);
  assert.ok(r.text.includes('lead accepted it while this close-out was running'),
    `and names who beat it. Got: ${r.text}`);
  assert.strictEqual(f.one().acceptedBy, 'lead', 'the lead keeps the attribution');
  assert.ok(!f.one().loopClosedOut, 'and the loop claims no close-out it did not perform');
});
