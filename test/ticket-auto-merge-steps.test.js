'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  git, MERGE_SLOW, MERGE_SLOW_OTHER, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, holdOf,
} = require('./lib/ticket-auto-merge-fixture');

// ── step 1: the must-fixes come off the BODY, never off a header count ─────

test('an ACCEPT whose BODY still lists must-fixes escalates instead of merging', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    // `landedOn.mustFix` says NOTHING TO FIX, which is the shape that would let
    // a caller-trusting implementation merge. The body is the truth.
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
    'VERDICT: ACCEPT\n\nMUST-FIX\n- the guard is inverted\n- the sweep drops the row\n');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation');
  assert.match(esc[0].body, /merge: must-fix/, 'it names the step that refused');
  assert.match(esc[0].body, /the guard is inverted/, 'and carries the must-fixes as evidence');
  assert.match(esc[0].body, /2 items/, 'counted off the body');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  assert.deepStrictEqual(f.landed(), [], 'and no merge was announced');
});

test('#45 F1: an ACCEPT body that echoes a fenced ACCEPT and carries a REWORK line is refused at must-fix', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();
  const body = [
    "The hand's report claimed:",
    '```',
    'VERDICT: ACCEPT',
    'MUST-FIX: none',
    '```',
    'That claim is wrong.',
    '',
    'VERDICT: REWORK',
    'MUST-FIX:',
    '- the guard is inverted in foo.js',
    '- missing test',
  ].join('\n');

  await f.m._autoMergeTicket(f.team, 't1', { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 }, body);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation');
  assert.match(esc[0].body, /merge: must-fix/);
  assert.match(esc[0].body, /the verdict is ambiguous: VERDICT: REWORK on line 8/);
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  assert.deepStrictEqual(f.landed(), []);
  assert.strictEqual(f.one().mergeError, 'must-fix');
});

test('#45 F1: an ACCEPT body with two unfenced MUST-FIX headers is refused at must-fix', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, 'VERDICT: ACCEPT\nMUST-FIX: none\n\nNITS\n- x\n\nMUST-FIX: none');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /2 MUST-FIX headers on lines 2, 7/);
  assert.strictEqual(f.masterHead(), before);
});

test('a header that MISCOUNTS must-fixes does not block a merge whose body says none', async () => {
  // Seven confirmed instances of a DM header saying "10 must-fixes" over a body
  // reading "(none)". A gate reading the count would refuse every one of those
  // merges — the loop would stop dead at exactly the case it exists to close,
  // and it would look like correct caution.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: '- a\n- b\n- c\n- d\n- e\n- f\n- g\n- h\n- i\n- j', reviewRound: 1 },
    'VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n');

  assert.deepStrictEqual(f.esc(), [], 'the miscounted header must not block the merge');
  assert.notStrictEqual(f.masterHead(), before, 'the branch landed');
});

test('an ACCEPT whose MUST-FIX slot reads "(empty)" merges without escalating', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 2 },
    '- **VERDICT**: ACCEPT\n- **MUST-FIX**: (empty)\n- **NITS**:\n  - docs/x.md:1 — wording');

  assert.deepStrictEqual(f.esc(), [], '(empty) declares no must-fixes');
  assert.notStrictEqual(f.masterHead(), before, 'the branch landed');
});

test('an ACCEPT whose MUST-FIX slot reads "(none blocking)" merges without escalating', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
    '- **VERDICT**: ACCEPT\n- **MUST-FIX**: (none blocking)\n- **NITS**:\n  - docs/x.md:1 — wording');

  assert.deepStrictEqual(f.esc(), [], '(none blocking) declares no must-fixes');
  assert.notStrictEqual(f.masterHead(), before, 'the branch landed');
});

test('an ACCEPT that says "(none)" and then EXPLAINS ITSELF still merges', async () => {
  // The live failure (review-t354-r2): a clean ACCEPT whose must-fix section
  // read `(none)` and then justified each closed item in indented prose with
  // bullets. The gate counted those bullets, refused with "6 items", and quoted
  // `(none)` as its own evidence. The merge was completed by hand.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 2 },
    [
      '- **VERDICT**: ACCEPT — both round-1 MUST-FIXes are genuinely closed.',
      '',
      '- **MUST-FIX**: (none)',
      '',
      '  Why the two items are genuinely fixed, traced rather than taken on trust:',
      '',
      '  - **MF1** — the keystroke now rides `sawTokenedResize(seen)`.',
      '  - **MF2** — `await until(() => state.inputStatuses.length > 0)`.',
      '',
      '  New-defect hunt (what would have made this a REWORK):',
      '',
      '  - **No new hang.** Every gate is `until(...)`.',
      '  - **The gates still fail against broken product code.**',
      '',
    ].join('\n'));

  assert.deepStrictEqual(f.esc(), [],
    'a section opening with (none) declares no must-fixes — the prose under it is not a list of them');
  assert.notStrictEqual(f.masterHead(), before, 'the branch landed');
});

test('an ACCEPT whose must-fixes are REAL still refuses, prose or not', async () => {
  // The other half of the same fix: the gate must stay exactly as loud for a
  // verdict that genuinely lists must-fixes. If the placeholder had been
  // widened rather than anchored to the section's first line, this would merge.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1',
    { verdict: 'ACCEPT', mustFix: null, reviewRound: 2 },
    [
      '- **VERDICT**: ACCEPT',
      '',
      '- **MUST-FIX**: none blocking, but these need doing',
      '',
      '  - the guard is inverted',
      '  - the sweep drops the row',
      '',
    ].join('\n'));

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: the gate still refused');
  assert.match(esc[0].body, /merge: must-fix/, 'it names the step that refused');
  assert.match(esc[0].body, /the guard is inverted/, 'and carries the must-fixes as evidence');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
});

// ── step 2: the base must still be an ancestor ─────────────────────────────

test('a base that is no longer an ancestor escalates, and nothing is merged', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  // A real sha reachable from nothing on tl-1 — the post-rebase state where the
  // tree the review was written against is gone.
  const orphan = execFileSync('git', ['-C', repo.dir, 'commit-tree', `${repo.baseSha}^{tree}`, '-m', 'orphan'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  const f = mkMerge({ repo, ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: orphan } } });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: base-is-ancestor/, 'the ancestry step is named, not the merge step');
  assert.match(esc[0].body, /NOT an ancestor/);
  assert.match(esc[0].body, /the branch was rebased or reset/);
  assert.match(esc[0].body, /the trunk moved while the ticket started, so the recorded base is wrong, and merging the trunk into the branch and closing again clears it/);
  assert.strictEqual(f.masterHead(), before, 'master did not move');
});

function spyMerge() {
  const calls = [];
  const real = require('../git-worktree').mergeNoFf;
  return { calls, mergeNoFf: (cwd, ref, msg) => { calls.push(ref); return real(cwd, ref, msg); } };
}

test('t2024: a branch that gained a commit after the review round stops at tip-not-reviewed, and nothing is merged', async () => {
  const repo = mkRepo();
  const reviewed = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const spy = spyMerge();
  const f = mkMerge({ repo, gitOver: { mergeNoFf: spy.mergeNoFf } });
  assert.strictEqual(f.one().rounds[0].headSha, reviewed, 'ENTER: round 1 read the reviewed sha');
  const late = commitOnBranch(repo.dir, 'tl-1', 'late.txt', 'unreviewed\n');
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: tip-not-reviewed/);
  assert.ok(esc[0].body.includes(late.slice(0, 12)) && esc[0].body.includes(reviewed.slice(0, 12)),
    `the tip and the reviewed sha are both named. Got:\n${esc[0].body}`);
  assert.deepStrictEqual(spy.calls, [], 'mergeNoFf never ran');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  assert.strictEqual(f.one().mergeError, 'tip-not-reviewed');
});

test('t2024: a branch still at the reviewed sha merges that SHA, not the branch name', async () => {
  const repo = mkRepo();
  const reviewed = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const spy = spyMerge();
  const f = mkMerge({ repo, gitOver: { mergeNoFf: spy.mergeNoFf } });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), []);
  assert.deepStrictEqual(spy.calls, [reviewed], 'the merge argument is the reviewed sha');
  assert.strictEqual(git(repo.dir, ['rev-parse', 'master^2']), reviewed, 'and the merge commit\'s second parent is it');
});

test('t2024: a review round with no headSha refuses at moved rather than merging blind', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const spy = spyMerge();
  const f = mkMerge({ repo, gitOver: { mergeNoFf: spy.mergeNoFf }, ticketOver: { rounds: [{ round: 1, diffFile: 'review-t1-r1.diff' }] } });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: moved/);
  assert.match(esc[0].body, /carries no headSha/);
  assert.deepStrictEqual(spy.calls, []);
  assert.strictEqual(f.masterHead(), before);
});

// ── step 3: the checkout must be clean and on master ───────────────────────

test('a dirty root checkout escalates rather than folding stray edits into the merge', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  // A TRACKED file modified — not an ignored one, which .gitignore would hide
  // and which would make this subject pass while measuring nothing.
  fsReal.writeFileSync(pathReal.join(repo.dir, 'base.txt'), 'someone was editing\n');
  assert.ok(git(repo.dir, ['status', '--porcelain']).length > 0, 'ENTER: the tree is really dirty');
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: clean-tree/);
  assert.match(esc[0].body, /uncommitted changes/);
  assert.strictEqual(f.masterHead(), before, 'master did not move');
});

test('a root checkout parked on another branch escalates instead of merging there', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  git(repo.dir, ['checkout', '-q', '-b', 'somebody-elses-work']);
  const before = git(repo.dir, ['rev-parse', 'HEAD']);

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: on-master/);
  assert.match(esc[0].body, /somebody-elses-work/, 'the escalation names where the checkout actually is');
  assert.strictEqual(git(repo.dir, ['rev-parse', 'HEAD']), before,
    'the branch the operator was on is untouched');
  assert.strictEqual(f.masterHead(), repo.baseSha, 'and master is where it was');
});

// ── step 4: a merge that cannot happen ─────────────────────────────────────

test('a conflicting merge goes back to the hand with the conflict and leaves the tree unwedged', async () => {
  const repo = mkRepo();
  // Both sides change the same line: git stops mid-merge with a conflicted
  // index. Left there, the shared checkout every other seat branches from is
  // wedged — which costs more than the merge was worth.
  commitOnBranch(repo.dir, 'tl-1', 'base.txt', 'the branch version\n');
  fsReal.writeFileSync(pathReal.join(repo.dir, 'base.txt'), 'the master version\n');
  git(repo.dir, ['add', 'base.txt']);
  git(repo.dir, ['commit', '-q', '-m', 'master moved']);
  const f = mkMerge({ repo });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual([f.esc().length, f.one().state, f.one().sentBackBy], [0, 'open', 'conflict'], 'an ordinary conflict is rework, not an escalation');
  const sent = f.gated.filter((g) => g.target === 'team-hand' && /^\[ticket t1 rejected\]/.test(g.body));
  assert.strictEqual(sent.length, 1);
  // "Could not merge" without the conflict sends the hand to re-run it
  // to find out what conflicted, which is the round trip this saves.
  assert.match(sent[0].body, /"base\.txt"/, 'the conflicting path rides the must-fix');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  // THE assertion of this subject: the tree is usable afterwards. A conflicted
  // index satisfies every other check here.
  assert.strictEqual(git(repo.dir, ['status', '--porcelain']), '',
    'the merge was aborted, so the shared checkout is clean and not mid-merge');
});

test('t698: a CHANGELOG-only adjacent-insert conflict is unioned, landed, and named in the notice', async () => {
  // The commonest merge-step escalation in the log: two in-flight tickets
  // inserting at the same point in `## Unreleased` ALWAYS conflict there, even
  // when nothing else overlaps. The loop now keeps both bullets and carries on
  // to the post-merge suite; the subject above (`a conflicting merge goes
  // back to the hand`) conflicts on base.txt and is sent back, which is the
  // other half of the pair.
  const repo = mkRepo();
  const CL = '# Changelog\n\nintro\n\n## Unreleased\n\n- old bullet one\n\n## 5.0.0\n';
  fsReal.writeFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), CL);
  git(repo.dir, ['add', 'CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'changelog']);
  git(repo.dir, ['branch', '-f', 'tl-1', 'HEAD']);
  const baseSha = git(repo.dir, ['rev-parse', 'HEAD']);
  const under = (line) => CL.replace('## Unreleased\n\n', `## Unreleased\n\n${line}\n`);

  commitOnBranch(repo.dir, 'tl-1', 'CHANGELOG.md', under('- **B.** the branch bullet'));
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  fsReal.writeFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), under('- **A.** the master bullet'));
  git(repo.dir, ['add', 'CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'another ticket merged first']);

  // ENTER: git itself refuses this merge, and refuses it on CHANGELOG.md. Without
  // the probe every assertion below would be equally true of a merge that never
  // conflicted, which is the state this subject exists to distinguish.
  let probe = '';
  try {
    execFileSync('git', ['-C', repo.dir, 'merge', '--no-ff', '--no-edit', '-m', 'probe', 'tl-1'],
      { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.fail('ENTER: git merged cleanly — there was no conflict to union');
  } catch (e) {
    probe = `${e.stdout || ''}${e.stderr || ''}`;
  }
  assert.match(probe, /CONFLICT[^\n]*CHANGELOG\.md/, 'ENTER: the conflict really is on CHANGELOG.md');
  git(repo.dir, ['merge', '--abort']);
  assert.strictEqual(git(repo.dir, ['status', '--porcelain']), '', 'ENTER: the probe left the tree clean');

  const f = mkMerge({ repo: { ...repo, baseSha }, ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha } } });
  const before = f.masterHead();
  const seen = [];
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => { seen.push(runIn); return real(team, ticket, runIn); };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'nothing escalated — the loop resolved it itself');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: exactly one merge notification');
  assert.match(notes[0].body, /kept BOTH/, 'the notice says the loop kept both bullets');
  assert.match(notes[0].body, /CHANGELOG\.md was CHANGED by this merge/,
    'and the measured CHANGELOG line still runs — a unioned merge really did touch the file');

  // The post-merge suite is what separates "the union landed" from "the union
  // landed and nothing verified master afterwards".
  assert.deepStrictEqual(seen, [repo.dir], 'the post-merge suite ran, in the root checkout');

  const sha = f.masterHead();
  assert.notStrictEqual(sha, before, 'master moved');
  assert.ok(git(repo.dir, ['rev-parse', `${sha}^2`]), 'and it is a two-parent merge commit');
  const lines = fsReal.readFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), 'utf8').split('\n');
  const a = lines.findIndex((l) => l.includes('**A.**'));
  const b = lines.findIndex((l) => l.includes('**B.**'));
  assert.ok(a >= 0 && b >= 0, `both bullets are on master (A at ${a}, B at ${b})`);
  assert.ok(a < b, `the ticket that merged FIRST is above this one (A at ${a}, B at ${b})`);
  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'and the branch\'s work landed');
  assert.strictEqual(git(repo.dir, ['status', '--porcelain']), '', 'the shared checkout is clean');
});

test('t2446: a bullet cut before a release stamp is moved to Unreleased, landed, and named in the notice', async () => {
  const repo = mkRepo();
  const CL = '# Changelog\n\nintro\n\n## Unreleased\n\n- old bullet one\n\n## 5.0.0\n';
  fsReal.writeFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), CL);
  git(repo.dir, ['add', 'CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'changelog']);
  git(repo.dir, ['branch', '-f', 'tl-1', 'HEAD']);
  const baseSha = git(repo.dir, ['rev-parse', 'HEAD']);
  commitOnBranch(repo.dir, 'tl-1', 'CHANGELOG.md', CL.replace('- old bullet one\n', '- old bullet one\n- **B.** the branch bullet\n'));
  const STAMPED = CL.replace('## Unreleased\n', '## Unreleased\n\n## 5.1.0 — 2026-01-01\n');
  fsReal.writeFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), STAMPED);
  git(repo.dir, ['add', 'CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'release stamp']);

  const f = mkMerge({ repo: { ...repo, baseSha }, ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha } } });
  const before = f.masterHead();
  const seen = [];
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    seen.push(fsReal.readFileSync(pathReal.join(runIn, 'CHANGELOG.md'), 'utf8'));
    return real(team, ticket, runIn);
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const EXPECT = '# Changelog\n\nintro\n\n## Unreleased\n\n- **B.** the branch bullet\n\n## 5.1.0 — 2026-01-01\n\n- old bullet one\n\n## 5.0.0\n';
  assert.deepStrictEqual(f.esc(), [], 'nothing escalated');
  assert.deepStrictEqual(seen, [EXPECT], 'the post-merge suite ran on the re-homed tree');
  const sha = f.masterHead();
  assert.strictEqual(git(repo.dir, ['rev-parse', `${sha}^1`]), before, 'one merge commit, no follow-up');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: exactly one merge notification');
  assert.ok(notes[0].body.includes(`as ${sha}`), `the notice names the sha on master. Got:\n${notes[0].body}`);
  assert.ok(notes[0].body.includes('CHANGELOG.md: a release stamped the section this branch wrote into, so the loop moved its 1 added line(s) under the current ## Unreleased'),
    notes[0].body);
  assert.strictEqual(fsReal.readFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), 'utf8'), EXPECT);
});

test('an already-merged branch is reported, not announced as a merge that happened', async () => {
  // `--no-ff` on a contained branch prints "Already up to date", exits 0 and
  // creates NO commit. An implementation reading the exit code alone announces
  // a merge to the lead and then runs a suite that proves nothing about it.
  const repo = mkRepo();
  const sha = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  git(repo.dir, ['merge', '-q', '--no-ff', '--no-edit', '-m', 'landed by hand', 'tl-1']);
  const f = mkMerge({ repo });
  const before = f.masterHead();
  assert.ok(sha && before !== repo.baseSha, 'ENTER: the branch really is already on master');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'the lead is told, once');
  assert.match(esc[0].body, /HEAD did not move/, 'and told that no merge commit exists');
  assert.deepStrictEqual(f.landed(), [], 'no merge is announced');
  assert.strictEqual(f.masterHead(), before, 'master is where it was');
});

test('a merge that fails before it STARTS reports aborted:false but not wedged', async () => {
  // The shape the report has to distinguish, pinned against REAL git rather than
  // asserted from the source: when the merge dies on argument handling, the tree
  // is untouched, `merge --abort` fails too ("There is no merge to abort"), and
  // there is no MERGE_HEAD. `aborted` and `wedged` are therefore NOT complements,
  // which is the whole reason the caller must report off `wedged`.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const msg = pathReal.join(repo.dir, 'msg.txt');
  fsReal.writeFileSync(msg, 'merge\n');
  const head = git(repo.dir, ['rev-parse', 'master']);

  const r = await require('../git-worktree').mergeNoFf(repo.dir, 'no-such-branch-anywhere', msg);

  assert.strictEqual(r.ok, false, 'ENTER: the merge really did fail');
  assert.strictEqual(r.aborted, false, 'and `merge --abort` failed too, having nothing to abort');
  assert.strictEqual(r.wedged, false, 'but the checkout is NOT wedged — that is the distinction');
  assert.ok(!/mid-merge/.test(r.error), 'so the error text must not claim a half-applied merge');
  assert.strictEqual(git(repo.dir, ['rev-parse', 'master']), head, 'master did not move');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, '.git', 'MERGE_HEAD')), 'no MERGE_HEAD exists');
});

test('an untouched checkout is never reported to the lead as needing a human', async () => {
  // The caller side of the same claim. `aborted:false` alone would say "the
  // checkout is left mid-merge and needs a human" about a tree git never
  // touched — a false alarm in the one message whose entire job is to be
  // trusted. The stub returns exactly the shape the subject above measured off
  // real git; step 2 rejects an unresolvable branch first, so this arm cannot be
  // reached with a real one.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({
    repo,
    gitOver: {
      mergeNoFf: async () => ({
        ok: false, sha: null, moved: false, aborted: false, wedged: false, headBefore: null,
        error: "merge: no-such-branch - not something we can merge",
      }),
    },
  });
  const before = f.masterHead();

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /not something we can merge/, 'ENTER: it is the merge failure, not another step');
  assert.ok(!/mid-merge|needs a human/.test(esc[0].body),
    `an untouched tree must not be described as wedged: ${esc[0].body}`);
  assert.strictEqual(f.masterHead(), before, 'and nothing moved');
});

// ── step 5: a red master is undone, never left ─────────────────────────────

test('a suite that goes RED after the merge reverts the merge and escalates', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'red' });
  const before = f.masterHead();
  // The twin of the blocked-revert subject below: with NO suite holding the root
  // lock the revert must still happen, or the gate added there would have turned
  // every red merge into an unverified one left on master.
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, '.test-digest.lock')),
    'ENTER: nothing holds the root suite lock, so the revert is not gated off');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /merge: suite/, 'the suite step is named');
  // The failing NAMES, not a count: a red master blocks every other ticket, and
  // "the suite failed" makes the lead re-run it to learn what.
  assert.match(esc[0].body, /the merge broke this/, 'the failing test names ride the escalation');
  assert.match(esc[0].body, /and this one too/);
  assert.match(esc[0].body, /3\/5 passing, 2 failing/);
  assert.match(esc[0].body, /REVERTED/, 'and it says the undo happened');

  // THE assertion: master is BACK. The merge commit stays in history — a revert
  // is a new commit, not an erasure — so the content is what proves the undo.
  assert.notStrictEqual(f.masterHead(), before, 'master carries the merge and its revert');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')),
    'the branch content is no longer on master');
  assert.strictEqual(git(repo.dir, ['status', '--porcelain']), '', 'and the tree is clean');
  assert.deepStrictEqual(f.landed(), [], 'a reverted merge is never announced as landed');
});

test('an UNOWNED slow gate after the merge does NOT revert: the merge stands and the notice names it', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'slowgate' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')),
    'the merge stands: nothing FAILED, a test outside this diff merely ran long');
  assert.deepStrictEqual(f.esc(), [], 'and no escalation is spent on it');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice went out');
  assert.match(notes[0].body, /slow gate tripped by tests outside this diff/,
    'which says why the suite line reads non-zero, or the lead re-runs it to find out');
  assert.ok(notes[0].body.includes(MERGE_SLOW), 'naming the test');
});

test('an OWNED slow gate after the merge does NOT revert: the merge stands and the notice names the owned test', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-1', 'test/mine.test.js', `test('${MERGE_SLOW}', () => {});\n`);
  const f = mkMerge({ repo, suite: 'slowgate' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'the merge stands');
  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'test', 'mine.test.js')), 'including the owned test');
  assert.deepStrictEqual(f.esc(), [], 'and no escalation is spent on it');
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice went out');
  assert.ok(notes[0].body.includes(
    `slow gate tripped by tests this diff touched (load-only, 0 failing; merge kept): ${MERGE_SLOW}`), notes[0].body);
  assert.ok(!/slow gate tripped by tests outside this diff/.test(notes[0].body), 'no unowned line when none is unowned');
});

test('a slow gate with owned AND unowned names keeps the merge and names each on its own line', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  commitOnBranch(repo.dir, 'tl-1', 'test/mine.test.js', `test('${MERGE_SLOW}', () => {});\n`);
  const f = mkMerge({ repo, suite: 'slowgateTwo' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'the merge stands');
  assert.deepStrictEqual(f.esc(), []);
  const notes = f.landed();
  assert.strictEqual(notes.length, 1, 'ENTER: the MERGED notice went out');
  const lines = notes[0].body.split('\n');
  assert.ok(lines.includes(
    `slow gate tripped by tests this diff touched (load-only, 0 failing; merge kept): ${MERGE_SLOW}`), notes[0].body);
  assert.ok(lines.includes(`slow gate tripped by tests outside this diff: ${MERGE_SLOW_OTHER}`), notes[0].body);
});

test('a failing test plus SLOW lines after the merge still reverts', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redslow' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'the merge is reverted');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /the merge broke this/);
  assert.match(esc[0].body, /REVERTED/);
  assert.deepStrictEqual(f.landed(), [], 'a reverted merge is never announced as landed');
});

test('t2928: a suite that could not RUN keeps the merge, holds master and reverts nothing', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'crash' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1);
  assert.match(esc[0].body, /merge: unverified/);
  assert.match(esc[0].body, /the run ended without a usable result \(the runner printed no "TOTALS:/);
  assert.match(f.masterLog(), /^Merge t1:/, 'master is at the merge');
  assert.strictEqual(holdOf(repo).cause.code, 'no-totals');
  assert.strictEqual(f.one().mergeError, 'unverified');
});

test('a live suite in the root checkout stops the REVERT too, and master keeps the merge', async () => {
  // The lock is planted after the run: planting it up front would trip the
  // suite-in-flight gate and never merge at all.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'red' });
  const lock = pathReal.join(repo.dir, '.test-digest.lock');
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    const r = await real(team, ticket, runIn);
    // OUR OWN pid: alive by construction, and the probe harms no process.
    fsReal.mkdirSync(lock, { recursive: true });
    fsReal.writeFileSync(pathReal.join(lock, 'pid'), String(process.pid));
    return r;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /merge: unverified/);
  assert.ok(esc[0].body.includes(`the suite FAILED (FAILING: the merge broke this; and this one too) and a test suite is running in ${repo.dir} (pid ${process.pid}), so the revert was not attempted`), esc[0].body);
  // THE assertion: the merge is STILL THERE. An unverified merge the lead can
  // undo with one command is strictly the lesser harm against a torn write into
  // a running suite.
  assert.match(f.masterLog(), /^Merge t1:/, 'the merge is still on master');
  assert.ok(!/Revert/.test(f.masterLog()), 'and nothing reverted it');
  assert.strictEqual(fsReal.readFileSync(pathReal.join(repo.dir, 'work.txt'), 'utf8'), 'the work\n',
    'the branch content is still in the working tree — nothing was rewritten under the running suite');
  assert.strictEqual(holdOf(repo).cause.code, 'revert-blocked');

  const sha = git(repo.dir, ['rev-parse', 'master']).slice(0, 12);
  assert.ok(esc[0].body.includes(`RECOVERY: undo the merge: \`git -C ${repo.dir} revert -m 1 ${sha}\`, once that suite finishes, then verify or unhold.`),
    `the undo command leads the recovery line. Got:\n${esc[0].body}`);
  assert.deepStrictEqual(f.landed(), [], 'an unverified merge is never announced as landed');
});

test('our OWN runner is not a blocker, and the revert still happens', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'red' });
  const lock = pathReal.join(repo.dir, '.test-digest.lock');
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    const r = await real(team, ticket, runIn);
    fsReal.mkdirSync(lock, { recursive: true });
    fsReal.writeFileSync(pathReal.join(lock, 'pid'), String(process.pid));
    // The lock names OUR runner. Alive by construction, so the liveness probe
    // cannot be what tells the two apart.
    return { ...r, runnerPid: process.pid };
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  // ENTER for the twin above: a live lock DOES exist and DOES name a live pid,
  // so this subject cannot pass merely by failing to reach the gate.
  assert.strictEqual(fsReal.readFileSync(pathReal.join(lock, 'pid'), 'utf8'), String(process.pid),
    'ENTER: the lock is planted and names a live pid');
  assert.match(esc[0].body, /merge: suite/, 'the revert ran, so the step is the suite failure, not revert-blocked');
  assert.ok(!/revert-blocked/.test(esc[0].body), 'our own runner must not read as a foreign suite');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')),
    'and the unverified merge was undone');
});

test('the post-merge suite runs in the ROOT checkout, on the merged master', async () => {
  // Not in the ticket's worktree: the merge is the first moment the two trees
  // were ever combined, so a run in the branch's own tree verifies the state
  // that already passed the loop's verify step and says nothing about master.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  const seen = [];
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => { seen.push(runIn); return real(team, ticket, runIn); };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(seen, [repo.dir], 'the run is rooted at the team root, not the worktree');
  assert.deepStrictEqual(f.esc(), [], 'and it passed');
});

// ── t373: the POST-MERGE red run preserves its output too ──────────────────
//
// t370 kept the failing output of the loop's VERIFY run. This run dropped it on
// the floor exactly as that one used to, and it is the higher-value dump of the
// two: a red post-merge suite REVERTS master, so re-running the suite afterwards
// measures a tree the failure is no longer in. The evidence is unreproducible by
// construction, and the lead is its only reader.

// Walked, not rebuilt from the path the code computes — rebuilding would make
// the assertion agree with the implementation by construction and pass over a
// file written somewhere nobody looks. Same helper as ticket-loop-verify's.
function keptFiles(home) {
  const hits = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fsReal.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = pathReal.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/^suite-failure-.*\.txt$/.test(e.name)) hits.push(full);
    }
  };
  walk(pathReal.join(home, 'projects'));
  return hits;
}

test('t373: a RED post-merge suite preserves its full output and names the file to the lead', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redWithDiff' });
  assert.deepStrictEqual(keptFiles(f.home), [],
    'ENTER: nothing is preserved before the run — the assertions below are about THIS run');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const kept = keptFiles(f.home);
  assert.strictEqual(kept.length, 1, 'exactly one preserved file');
  const body = fsReal.readFileSync(kept[0], 'utf8');
  // The DIAGNOSTICS, not the names: the names already ride the escalation, so a
  // file holding only those would satisfy a non-empty check while preserving
  // nothing the lead did not already have.
  assert.match(body, /AssertionError \[ERR_ASSERTION\]/, 'the assertion text is preserved');
  assert.match(body, /\+ actual - expected/, 'the diff is preserved');
  assert.match(body, /at TestContext\.<anonymous>/, 'the stack is preserved');
  assert.match(body, /1\/2 passing, 1 failing/, 'and the counts the run produced');

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation, and it is the suite step');
  assert.match(esc[0].body, /merge: suite/);
  assert.ok(esc[0].body.includes(kept[0]),
    `the escalation names the preserved file by absolute path (body: ${esc[0].body.slice(0, 600)})`);
  // The revert still happened — preservation must not have displaced the undo.
  assert.match(esc[0].body, /REVERTED/, 'the merge was still undone');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'and master is back');
});

test('t1452: a RED post-merge dump carries the ACCEPTED review round, the one its diff and verdict carry', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redWithDiff', ticketOver: { reviewRound: 1, reworkRound: 2 } });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const kept = keptFiles(f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: exactly one preserved file');
  assert.match(pathReal.basename(kept[0]), /^suite-failure-t1-r1-\d{4}-/,
    'named by the accepted review round, not reviewRound + 1 and not reworkRound + 1');
});

test('t697: a RED post-merge suite reverts on the FIRST run — master is not re-measured', async () => {
  // The asymmetry with the verify step, and the reason for it: a red verify run
  // holds up one branch, so a second opinion costs one suite. A red master is
  // broken for everyone, so a second 4-minute run before the revert is the wrong
  // trade. Every other signal here — the escalation, the revert, the preserved
  // file — is identical whether master ran once or twice.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redcount' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const runs = Number(fsReal.readFileSync(pathReal.join(repo.dir, 'scripts', '.runs'), 'utf8'));
  assert.strictEqual(runs, 1, 'the post-merge suite ran exactly once');
  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated, so the run really reached the red arm');
  assert.match(esc[0].body, /REVERTED/, 'and reverted on that one run');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'master is back');
});

test('t373: the post-merge dump records the ROOT checkout, not the ticket worktree', async () => {
  // The run that failed is MASTER's, in team.root — the header has to say so or
  // the artifact points a reader at the branch's tree, which is not what was
  // measured and is not what was reverted.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redWithDiff' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const kept = keptFiles(f.home);
  assert.strictEqual(kept.length, 1, 'ENTER: a file was preserved at all');
  const body = fsReal.readFileSync(kept[0], 'utf8');
  const tree = /# tree: .*/.exec(body)[0];
  assert.ok(tree.includes(repo.dir), `the header names the root checkout (got: ${tree})`);
  assert.ok(!tree.includes(pathReal.join(repo.dir, 'wt')),
    'and not the ticket worktree, which is not what ran');
});

test('t375: a CRASHED post-merge run preserves its capture too', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'crash' });
  assert.deepStrictEqual(keptFiles(f.home), [],
    'ENTER: nothing is preserved before the run — the assertions below are about THIS run');

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /the run ended without a usable result/, 'ENTER: on the never-ran arm, not the red one');

  const kept = keptFiles(f.home);
  assert.strictEqual(kept.length, 1, 'the crashed run preserved a file');
  assert.match(fsReal.readFileSync(kept[0], 'utf8'), /SyntaxError: Unexpected end of input/,
    'holding what the runner actually said, not the truncated last line');
  assert.ok(esc[0].body.includes(kept[0]),
    `and the escalation names it (body: ${esc[0].body.slice(0, 600)})`);
});

test('t375: a post-merge run that printed NOTHING preserves nothing, and says so once', async () => {
  // The boundary: preserving on the unran arm must not mean writing an empty
  // file. A present file that says nothing reads as a claim about the RUN rather
  // than about the preservation, which is the confidently-empty artifact the
  // writer refuses — so the lead is told the evidence is missing, and no file
  // appears.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'silent' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: it escalated');
  assert.match(esc[0].body, /the run ended without a usable result/, 'ENTER: the never-ran arm again');
  assert.deepStrictEqual(keptFiles(f.home), [], 'a run with nothing to keep writes no file');
  assert.match(esc[0].body, /could not be preserved/,
    'and the lead is told why there is nothing, rather than left to wonder');
  assert.match(esc[0].body, /no captured output/, 'with the reason stated');
});

test('t373: a preservation that THROWS still reverts master, and is logged', async () => {
  // The ordering that matters most here. A sync throw escaping into the method's
  // catch-all would escalate WITHOUT reverting — the evidence mechanism leaving a
  // red master standing, which is strictly worse than the bug it fixes.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redWithDiff' });
  f.m._writeTicketSuiteFailure = () => { throw new TypeError('gitWorktree.currentBranch is not a function'); };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'exactly one escalation');
  assert.match(esc[0].body, /merge: suite/, 'the step is the suite failure, not the catch-all');
  assert.ok(!/the auto-merge threw/.test(esc[0].body), 'the throw did not become the unexpected arm');
  assert.match(esc[0].body, /REVERTED/, 'and the revert still happened');
  assert.ok(!fsReal.existsSync(pathReal.join(repo.dir, 'work.txt')), 'master really is back');
  assert.match(esc[0].body, /could not be preserved/, 'the lead is told the evidence is missing');
  assert.match(esc[0].body, /is not a function/, 'and why');
  const errs = f.logs.filter((l) => l.level === 'error' && /preserv/.test(l.msg));
  assert.strictEqual(errs.length, 1, `the break is on the record too (logs: ${JSON.stringify(f.logs)})`);
});

test('t373: a REVERT-BLOCKED red merge names the preserved file too', async () => {
  // The arm where the evidence matters most and is easiest to forget: master is
  // left RED on purpose, the lead has to act by hand, and the dump is the only
  // account of what is wrong with it. The lock is planted mid-run for the reason
  // the twin above gives — planting it up front trips step 3b and never merges.
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'redWithDiff' });
  const lock = pathReal.join(repo.dir, '.test-digest.lock');
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (team, ticket, runIn) => {
    const r = await real(team, ticket, runIn);
    fsReal.mkdirSync(lock, { recursive: true });
    fsReal.writeFileSync(pathReal.join(lock, 'pid'), String(process.pid));
    return r;
  };

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  const esc = f.esc();
  assert.strictEqual(esc.length, 1, 'ENTER: exactly one escalation');
  assert.match(esc[0].body, /a test suite is running in .* so the revert was not attempted/, 'ENTER: this really is the blocked arm');
  assert.match(f.masterLog(), /Merge t1:/, 'ENTER: master is left carrying the red merge');
  const kept = keptFiles(f.home);
  assert.strictEqual(kept.length, 1, 'the output was preserved on this arm as well');
  assert.ok(esc[0].body.includes(kept[0]),
    `and the escalation names it (body: ${esc[0].body.slice(0, 700)})`);
});

test('t373: a GREEN post-merge suite preserves nothing', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo, suite: 'green' });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.strictEqual(f.landed().length, 1, 'ENTER: the merge really landed green');
  assert.deepStrictEqual(keptFiles(f.home), [], 'a green run leaves no failure artifact');
});

test('t975: the merge message file is stamped on the record as a basename', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });

  await f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT);

  assert.deepStrictEqual(f.esc(), [], 'ENTER: the merge ran clean, so a message was written');
  const t = f.one();
  assert.strictEqual(t.mergeMsgFile, 'merge-t1.msg');
  assert.ok(!t.mergeMsgFile.includes(pathReal.sep) && !t.mergeMsgFile.includes('/'),
    'a basename like every other artifact pointer: the directory is the taskDir, resolved at read time');
  const hits = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fsReal.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = pathReal.join(d, e.name);
      if (e.isDirectory()) walk(full); else if (e.name === t.mergeMsgFile) hits.push(full);
    }
  };
  walk(pathReal.join(f.home, 'projects'));
  assert.strictEqual(hits.length, 1,
    'and it resolves to exactly one file under the task dir, so a reader is not sent into an ENOENT');
});
