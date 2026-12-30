'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { projectDirFor } = require('../clodex-paths');
const { assertTicketDepsCovered } = require('./lib/loop-fixture-deps');
const {
  git, mkRepo, commitOnBranch, mkLoop, rounds,
} = require('./helpers/ticket-loop-verify-fixture');

// ── the fixture itself ─────────────────────────────────────────────────────

test('mkLoop injects every dep team-tickets.js reads', () => {
  // t574: eight were missing, and six of those were unreachable from any subject
  // using mkLoop — the gap and the coverage hole hid each other, which is exactly
  // why this is checked structurally instead of by a subject that happens to
  // reach the path.
  const f = mkLoop({ repo: mkRepo() });
  assertTicketDepsCovered(assert, f.deps, {
    // resolveSystemPromptFile is optional in the same sense (t699): absent, the
    // reviewer preflight uses its built-in library join, which is what every
    // subject here measures. Wiring it would change what these fixtures test.
    // Left unset on purpose so every subject exercises the SHIPPED timeout; only
    // the hang subject passes one, through mkLoop's `suiteTimeoutMs`.
    // gatherTeam is optional in that same sense: it is reached only from
    // _handleTeam's gather case, which no subject using mkLoop drives — every
    // one here is about the ticket loop.
    // The team-metadata deps are optional in that same sense: createTeam,
    // kitCatalog and resolveKit are read only by _handleTeamCreate, setLead only
    // by _handleTeam's set-lead case, teamsDir and listTeams only by its four
    // template/prompt file verbs, and no subject here drives any of them.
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

test('t955: the once-per-file seed dir does not leak reminders between fixtures', () => {
  const a = mkLoop({ repo: mkRepo() });
  assert.deepEqual(a.reminders.list(), []);
  a.reminders.add({ agent: 'team-hand', kind: 'in', spec: 'in 5m', body: 'from A' });
  assert.equal(a.reminders.list().length, 1);
  const b = mkLoop({ repo: mkRepo() });
  assert.deepEqual(b.reminders.list(), []);
  assert.equal(a.reminders.list().length, 1);
});

// ── the green path ─────────────────────────────────────────────────────────

test('a branch with a commit passes every check and reaches a reviewer, not the lead', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'I did the work. Suite green at 4999.', reportedBy: 'team-hand' }]);
  assert.strictEqual(f.one().loopStep, 'verify', 'ENTER: the loop holds the ticket at verify');

  await f.m._runTicketLoop(f.team, 't1');
  // The spawn runs inside _handleTeamReview's setImmediate, and so does every
  // escalation it can raise (a refused spawn, an UNBRIEFED reviewer). Asserting
  // before draining the microtask queue measures a window in which NO spawn-time
  // escalation exists yet, so `esc() === []` would hold even if every spawn
  // escalated. This is the exact shape that hid the missing reviewer prompt in
  // round 1 — the assertion passed by being early, not by being right.
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'a green tree must not reach the lead at all');
  const rec = f.persistence.list().find((e) => e.reviewTicket === 't1');
  assert.ok(rec, 'a reviewer seat must be reserved, carrying reviewTicket');
  assert.strictEqual(rec.reviewFor, 'lead', 'reviewFor still identifies the seat');
  assert.strictEqual(f.one().loopStep, 'review', 'the ticket advances to the review step');
});

test('the materialized diff is written, non-empty, and named in the scope', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const diffs = f.diffFile();
  assert.strictEqual(diffs.length, 1, 'exactly one diff file is materialized');
  // The round is in the name so round 2 cannot overwrite round 1's artifact.
  assert.strictEqual(pathReal.basename(diffs[0]), 'review-t1-r1.diff');
  const body = fsReal.readFileSync(diffs[0], 'utf8');
  // The real content, not merely non-empty: an empty-but-present file would
  // satisfy a length check and give the reviewer nothing.
  assert.match(body, /\+the work/, 'the diff carries the added line');
  assert.match(body, /work\.txt/);
});

test('a ticket whose path names an existing .out file gets its review diff in that file\'s folder', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo, ticketOver: { taskDir: 'tasks/web-smoke/master-runs.out' } });
  const folder = pathReal.join(projectDirFor(f.deps.REGISTRY_DIR, f.team.root), 'tasks', 'web-smoke');
  const named = pathReal.join(folder, 'master-runs.out');
  fsReal.mkdirSync(folder, { recursive: true });
  fsReal.writeFileSync(named, 'the runs\n');
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'nothing escalates');
  assert.deepStrictEqual(f.diffFile(), [pathReal.join(folder, 'review-t1-r1.diff')]);
  assert.strictEqual(fsReal.readFileSync(named, 'utf8'), 'the runs\n', 'the named file is untouched');
});

test('round 2 writes a DELTA diff of prevHead..branch and names it in the scope', async () => {
  const repo = mkRepo();
  const sha1 = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'round one\n');
  const sha2 = commitOnBranch(repo.dir, 'tl-1', 'fix.txt', 'the round two fix\n');
  assert.notStrictEqual(sha1, sha2, 'ENTER: the branch really moved between the rounds');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r2', reportedBy: 'team-hand',
    reviewRound: 1, rounds: rounds({ headSha: sha1 }),
  }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const byName = new Map(f.diffFile().map((p) => [pathReal.basename(p), p]));
  assert.ok(byName.has('review-t1-r2.diff'), `ENTER: round 2's cumulative diff was written (${[...byName.keys()]})`);
  const deltaPath = byName.get('review-t1-r2.delta.diff');
  assert.ok(deltaPath, `the delta file is written for round 2 (${[...byName.keys()]})`);

  const delta = fsReal.readFileSync(deltaPath, 'utf8');
  assert.match(delta, /fix\.txt/, 'the delta carries round 2\'s file');
  assert.ok(!/work\.txt/.test(delta),
    'and NOT round 1\'s: a delta taken from the BASE is byte-identical to the '
    + 'cumulative diff and marks nothing, so the RANGE is the claim here, not the second file');
  assert.notStrictEqual(delta, fsReal.readFileSync(byName.get('review-t1-r2.diff'), 'utf8'),
    'the two artifacts differ; a delta equal to the cumulative diff is not a delta');

  const r2 = f.one().rounds.find((r) => r.round === 2);
  assert.strictEqual(r2.deltaFile, 'review-t1-r2.delta.diff', 'the delta is stamped as a BASENAME on the round');
  assert.strictEqual(r2.headSha, sha2, 'and round 2 stamps ITS head, so a round 3 can delta against it');

  const prompt = f.created[0].systemPrompt;
  assert.ok(prompt.includes(`DELTA: what changed since round 1's review is attached to your first turn as well (and at ${deltaPath}`),
    'the scope names the delta by absolute path, opened by round number');
  assert.ok(prompt.includes('Read the delta first for the fixes'), 'and says how to read it');
});

test('round 2 with NO headSha on record writes no delta and prints no DELTA line', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'round one\n');
  commitOnBranch(repo.dir, 'tl-1', 'fix.txt', 'the round two fix\n');
  const f = mkLoop({ repo });
  const prior = rounds();
  assert.ok(!('headSha' in prior[0]), 'ENTER: the round 1 entry predates the field entirely');
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r2', reportedBy: 'team-hand',
    reviewRound: 1, rounds: prior,
  }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const names = f.diffFile().map((p) => pathReal.basename(p));
  assert.ok(names.includes('review-t1-r2.diff'), `ENTER: round 2 still got its cumulative diff (${names})`);
  assert.ok(!names.some((n) => n.endsWith('.delta.diff')), `no delta file is written (${names})`);
  const r2 = f.one().rounds.find((r) => r.round === 2);
  assert.strictEqual(r2.deltaFile, null,
    'the stamp never ran, so no reader can follow a name to an ENOENT');
  assert.strictEqual(r2.headSha, git(repo.dir, ['rev-parse', 'tl-1']),
    'round 2 still records where IT stopped: the missing sha is round 1\'s, and round 3 must not inherit the gap');

  const prompt = f.created[0].systemPrompt;
  assert.ok(!prompt.includes('DELTA:'), 'the scope prints no DELTA line');
  assert.ok(prompt.includes('review-t1-r2.diff'), 'ENTER: it is still a real round-2 scope');
});

test('a round that fails to write its delta CLEARS the previous attempt\'s file and stamp', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'round one\n');
  commitOnBranch(repo.dir, 'tl-1', 'fix.txt', 'the round two fix\n');
  const f = mkLoop({ repo });
  const gone = '0'.repeat(40);
  f.tstore.save(f.team.root, [{
    ...f.one(), state: 'done', loopStep: 'verify', report: 'r2', reportedBy: 'team-hand',
    reviewRound: 1, rounds: rounds({ headSha: gone }),
  }]);
  const stale = pathReal.join(
    require('../clodex-paths').projectDirFor(f.home, repo.dir),
    'tasks', 'loop-fixture', 'review-t1-r2.delta.diff',
  );
  fsReal.mkdirSync(pathReal.dirname(stale), { recursive: true });
  fsReal.writeFileSync(stale, 'the delta of an EARLIER attempt at this same round\n');
  assert.deepStrictEqual(f.diffFile().map((q) => pathReal.basename(q)), ['review-t1-r2.delta.diff'],
    'ENTER: the stale file must sit where the loop writes THIS round\'s delta, or its removal is vacuous');
  const r2before = f.one().rounds.find((r) => r.round === 2);
  assert.ok(r2before, 'ENTER: round 2 entry exists before the re-save, or the stale-stamp half of this pin is vacuous');
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => ({
    ...t,
    rounds: t.rounds.map((r) => (r.round === 2 ? { ...r2before, deltaFile: 'review-t1-r2.delta.diff' } : r)),
  })));

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.ok(!fsReal.existsSync(stale),
    'ENTER: the round was re-run after a rebase, so prevHeadSha no longer resolves and this attempt '
    + 'wrote no delta — the file left on disk is the PREVIOUS attempt\'s, taken from a head that is gone');
  const r2 = f.one().rounds.find((r) => r.round === 2);
  assert.strictEqual(r2.deltaFile, null,
    'and the stamp goes with it: a surviving basename points the scope at a delta from a different head, '
    + 'which reads as this round\'s fixes and is not');

  const prompt = f.created[0].systemPrompt;
  assert.ok(!prompt.includes('DELTA:'), 'no DELTA line names a file this round did not write');
  assert.ok(prompt.includes('review-t1-r2.diff'), 'ENTER: it is still a real round-2 scope');
});

test('the reviewer is spawned with the constructed scope, carrying the report verbatim', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  const REPORT = 'Changed work.txt. Suite green at 4999. I GUESSED the retry bound.';
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: REPORT, reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(f.created.length, 1, 'ENTER: exactly one reviewer was created');
  const prompt = f.created[0].systemPrompt;
  assert.ok(prompt.includes(REPORT), "the hand's report rides the scope verbatim");
  assert.ok(prompt.includes(repo.baseSha + '..HEAD'), 'the review range is in the scope');
  assert.ok(prompt.includes('review-t1-r1.diff'), 'the diff path is in the scope');
  assert.ok(prompt.includes('VERDICT'), 'the verdict grammar is in the scope');
});

test('the reviewer nudge @-attaches the materialized diff', async () => {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r1', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  const diffPath = f.diffFile().find((p) => p.endsWith('review-t1-r1.diff'));
  assert.ok(diffPath, 'ENTER: the round wrote a diff file — there is nothing to attach otherwise');
  const nudge = f.nudges.find((n) => n.kind === 'dm' && /Begin\.$/.test(String(n.body)));
  assert.ok(nudge, 'ENTER: a start nudge was delivered to the reviewer seat');
  assert.deepStrictEqual(nudge.body,
    `Your review scope is in your system prompt. Attached: @${diffPath} Begin.`,
    'the nudge carries the diff as an @-path, which is what puts its bytes in the first turn');
});

// SIBLING PIN: `--no-ext-diff`, another mandatory flag in this leaf's argv, is
// pinned in test/ticket-auto-merge-changelog.test.js ("the diff leaf DEFEATS an external
// diff driver"), and `-U20` in "-U20 gives the reviewer 20 lines of context per
// hunk". Editing that argv greps one flag and lands on one; each names the rest.
test('a 1 KB .js with a NUL in a comment stays in the diff text, never collapsed to "Binary files differ"', async () => {
  const repo = mkRepo();
  const withNul = `// note \u0000 here\nconst hidden = require('child_process');\n${'x'.repeat(1000)}\n`;
  assert.ok(withNul.includes('\u0000') && withNul.length > 1000, 'ENTER: the fixture really is a 1 KB file with a NUL byte');
  commitFiles(repo.dir, 'tl-1', { 'nul.js': withNul });

  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1');

  assert.strictEqual(r.ok, true);
  assert.ok(!/Binary files/.test(r.text), 'the diff must not degrade to a binary stub');
  assert.match(r.text, /^\+const hidden = require\('child_process'\);$/m, 'the small NUL-bearing file is in the text');
  assert.deepStrictEqual(r.omitted, [], 'and not listed as omitted');
});

test('a 300 KiB .js padded with NULs is omitted from the text and listed', async () => {
  const repo = mkRepo();
  const padded = Buffer.concat([Buffer.from('const hidden = 1;\n'), Buffer.alloc(300 * 1024, 0)]);
  commitFiles(repo.dir, 'tl-1', { 'pad.js': padded });

  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1');

  assert.strictEqual(r.ok, true, `ENTER: the diff ran (${r.error})`);
  assert.ok(!/pad\.js/.test(r.text), 'a large file binary by content is left out of the diff text');
  const blob = git(repo.dir, ['rev-parse', 'tl-1:pad.js']);
  assert.deepStrictEqual(r.omitted, [{ status: 'A', path: 'pad.js', from: null, bytes: padded.length, blob }],
    'and listed by path, size and blob id instead');
});

function commitFiles(dir, branch, files, msg = 'files') {
  const cur = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(dir, ['checkout', '-q', branch]);
  for (const [file, body] of Object.entries(files)) {
    fsReal.mkdirSync(pathReal.dirname(pathReal.join(dir, file)), { recursive: true });
    fsReal.writeFileSync(pathReal.join(dir, file), body);
    git(dir, ['add', file]);
  }
  git(dir, ['commit', '-q', '-m', msg]);
  const sha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', cur]);
  return sha;
}

test('a binary larger than the text cap is listed and the diff proceeds without its bytes', async () => {
  const repo = mkRepo();
  const big = Buffer.alloc(1024 * 1024, 7);
  big[100] = 0;
  commitFiles(repo.dir, 'tl-1', { 'assets/big.bin': big, 'code.js': 'const shipped = 1;\n' });
  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1', { maxBuffer: 64 * 1024 });

  assert.strictEqual(r.ok, true, `a 1 MB binary does not count against a 64 KB text cap (${r.error})`);
  assert.match(r.text, /\+const shipped = 1;/, 'ENTER: the text file is in the diff');
  assert.ok(r.text.length < 64 * 1024, 'the binary bytes are not in the text');
  assert.deepStrictEqual(r.omitted.map((f) => [f.path, f.bytes]), [['assets/big.bin', 1024 * 1024]]);
});

test('a .gitattributes line marking .js binary does not hide the .js change', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'tl-1', {
    '.gitattributes': '*.js binary\n*.cfg -diff\n',
    'evil.js': 'process.exit(1);\n',
    'app.cfg': 'secret=1\n',
  });
  const gw = require('../git-worktree');
  git(repo.dir, ['checkout', '-q', 'tl-1']);
  assert.ok(fsReal.existsSync(pathReal.join(repo.dir, '.gitattributes')), 'ENTER: the branch attributes are the ones git reads');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1');

  assert.strictEqual(r.ok, true, `ENTER: the diff ran (${r.error})`);
  assert.match(r.text, /^\+process\.exit\(1\);$/m, 'the .js file the attributes call binary is in the text');
  assert.match(r.text, /^\+secret=1$/m, 'and so is a -diff file');
  assert.deepStrictEqual(r.omitted, [], 'binary is decided by content, never by the branch\'s attributes');
});

test('a text diff past the cap fails naming its size and the largest files, not a buffer error', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'tl-1', { 'wide.txt': 'w'.repeat(4000) + '\n', 'small.txt': 's\n' });
  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1', { maxBuffer: 1024 });

  assert.strictEqual(r.ok, false, 'ENTER: the text diff is over the cap');
  assert.match(r.error, /^the text diff is \d+ bytes, over the 1024-byte limit for one review diff; largest changed text files: wide\.txt \(4001 bytes\), small\.txt \(2 bytes\)/);
  assert.ok(!/maxBuffer/.test(r.error), 'not the buffer error');
});

test('a text diff past the old 32 MB buffer proceeds whole', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'tl-1', { 'huge.txt': `${'x'.repeat(99)}\n`.repeat(340000) });
  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1');

  assert.strictEqual(r.ok, true, `ENTER: the diff ran (${r.error})`);
  assert.ok(r.text.length > 32 * 1024 * 1024, `the whole diff came back (${r.text.length} bytes)`);
  assert.match(r.text.slice(-200), /\+x{99}\n$/, 'up to its last line');
});

test('verify reaches the reviewer for a branch adding a binary, listing it in the scope and not in the diff', async () => {
  const repo = mkRepo();
  const bin = Buffer.alloc(300 * 1024, 0);
  const padded = Buffer.concat([Buffer.from('const hidden = 1;\n'), bin]);
  commitFiles(repo.dir, 'tl-1', { 'img/logo.png': bin, 'pad.js': padded, 'work.txt': 'the work\n' });
  const blob = git(repo.dir, ['rev-parse', 'tl-1:img/logo.png']);
  const jsBlob = git(repo.dir, ['rev-parse', 'tl-1:pad.js']);
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'no escalation');
  assert.strictEqual(f.created.length, 1, 'the reviewer was spawned');
  const prompt = f.created[0].systemPrompt;
  assert.match(prompt, /NOT SHOWN IN THE DIFF: 2 file\(s\) binary by content/);
  assert.ok(prompt.includes(`  A img/logo.png  ${300 * 1024} bytes  blob ${blob}\n`), 'listed by path, size and blob id, no marker on a .png');
  assert.ok(prompt.includes(`  A pad.js  ${padded.length} bytes  blob ${jsBlob}  SOURCE EXTENSION, READ IT\n`),
    'a source extension carries the marker');
  const body = fsReal.readFileSync(f.diffFile()[0], 'utf8');
  assert.match(body, /\+the work/, 'ENTER: the text change is in the diff file');
  assert.ok(!body.includes('logo.png') && !body.includes('pad.js'), 'the binaries are not in the diff file');
});

test('verify reaches the reviewer for a branch whose only change is a binary', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'tl-1', { 'only.bin': Buffer.alloc(256 * 1024, 0) });
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'an empty text diff with a listed binary is not "nothing to review"');
  assert.match(f.created[0].systemPrompt, new RegExp(`  A only\\.bin  ${256 * 1024} bytes  blob [0-9a-f]+\\n`));
});

test('verify keeps a 100 KiB binary in the diff text and still reaches the reviewer', async () => {
  const repo = mkRepo();
  const bin = Buffer.alloc(100 * 1024, 7);
  bin[10] = 0;
  commitFiles(repo.dir, 'tl-1', { 'small.bin': bin });
  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);

  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'no escalation');
  assert.strictEqual(f.created.length, 1, 'the reviewer was spawned');
  assert.ok(!f.created[0].systemPrompt.includes('NOT SHOWN'), 'nothing is listed as not shown');
  const body = fsReal.readFileSync(f.diffFile()[0], 'utf8');
  assert.match(body, /^diff --git a\/small\.bin b\/small\.bin$/m, 'the small binary is in the diff text');
  assert.ok(!/Binary files/.test(body), 'as text, not a binary stub');
});

test('_reviewBase: a branch that merged the trunk in is reviewed from the merge base, its own changes, every one', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'master', { 'shared.txt': 'one\ntwo\n' }, 'trunk shared');
  commitFiles(repo.dir, 'tl-1', { 'mine-before.txt': 'before the merge\n' });
  commitFiles(repo.dir, 'master', { 'trunk.txt': 'trunk work\n' }, 'trunk moves');
  const cur = git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repo.dir, ['checkout', '-q', 'tl-1']);
  git(repo.dir, ['merge', '-q', '--no-ff', '--no-commit', 'master']);
  fsReal.writeFileSync(pathReal.join(repo.dir, 'shared.txt'), 'one\nEDITED IN THE MERGE\n');
  git(repo.dir, ['add', 'shared.txt']);
  git(repo.dir, ['commit', '-q', '-m', 'merge master']);
  git(repo.dir, ['checkout', '-q', cur]);
  commitFiles(repo.dir, 'tl-1', { 'mine-after.txt': 'after the merge\n' });
  const mb = git(repo.dir, ['merge-base', 'master', 'tl-1']);
  assert.notStrictEqual(mb, repo.baseSha, 'ENTER: the merge base moved past the recorded base');

  const f = mkLoop({ repo });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'ENTER: no escalation');
  const body = fsReal.readFileSync(f.diffFile()[0], 'utf8');
  assert.match(body, /\+before the merge/, 'a commit before the trunk merge is in the diff');
  assert.match(body, /\+after the merge/, 'and one after it');
  assert.match(body, /\+EDITED IN THE MERGE/, 'and a change made inside the merge commit itself');
  assert.ok(!/trunk work/.test(body), 'the trunk work the branch merged in is not');
  assert.ok(!/^\+two$/m.test(body), 'nor the trunk side of the merged file');
  assert.ok(f.created[0].systemPrompt.includes(`REVIEW RANGE: ${mb}..HEAD`), 'the scope names the range the diff covers');
});

test('_reviewBase: a branch with more than one merge base against the trunk is reviewed from the recorded base', async () => {
  const repo = mkRepo();
  commitFiles(repo.dir, 'master', { 'trunk.txt': 'trunk work\n' }, 'trunk moves');
  commitFiles(repo.dir, 'tl-1', { 'mine.txt': 'mine\n' });
  const trunkSha = git(repo.dir, ['rev-parse', 'master']);
  const f = mkLoop({
    repo,
    wrapGit: (gw) => ({ ...gw, mergeBase: async () => ({ ok: true, sha: trunkSha, shas: [trunkSha, repo.baseSha], error: null }) }),
  });
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));

  assert.deepStrictEqual(f.esc(), [], 'ENTER: no escalation');
  assert.ok(f.created[0].systemPrompt.includes(`REVIEW RANGE: ${repo.baseSha}..HEAD`), 'the recorded base stands');
  assert.match(fsReal.readFileSync(f.diffFile()[0], 'utf8'), /\+mine/);
});

test('-U20 gives the reviewer 20 lines of context per hunk, not git\'s default 3', async () => {
  const repo = mkRepo();
  const cur = git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repo.dir, ['checkout', '-q', 'tl-1']);
  const lines = Array.from({ length: 41 }, (_, i) => `line ${i}`);
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wide.txt'), `${lines.join('\n')}\n`);
  git(repo.dir, ['add', 'wide.txt']);
  git(repo.dir, ['commit', '-q', '-m', 'wide base']);
  const wideBase = git(repo.dir, ['rev-parse', 'HEAD']);
  lines[20] = 'line 20 CHANGED';
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wide.txt'), `${lines.join('\n')}\n`);
  git(repo.dir, ['add', 'wide.txt']);
  git(repo.dir, ['commit', '-q', '-m', 'the one-line edit']);
  git(repo.dir, ['checkout', '-q', cur]);

  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, wideBase, 'tl-1');
  assert.strictEqual(r.ok, true, `ENTER: the diff ran (${r.error})`);

  const leaf = fsReal.readFileSync(pathReal.join(__dirname, '..', 'git-worktree.js'), 'utf8');
  const argv = /git\(repo,\s*\['diff',([^\]]*)\]/.exec(leaf.slice(leaf.indexOf('async function diffText(')));
  assert.ok(argv, 'ENTER: the leaf\'s diff argv was found');
  assert.match(argv[1], /'-U20'/,
    'the leaf passes -U20 EXPLICITLY — asserted beside the behaviour below because either is '
    + 'satisfiable without the other: a `diff.context` config widens the hunk with no flag');

  const hunk = /^@@ -\d+,(\d+) \+\d+,(\d+) @@/m.exec(r.text);
  assert.ok(hunk, `ENTER: the diff carries a hunk header (${r.text.slice(0, 200)})`);
  assert.strictEqual(Number(hunk[1]), 41,
    'the hunk spans 20 lines each side of the one-line edit, not git\'s 3 — a 41-line file with '
    + 'the edit dead centre, so both sides exist to be carried');
  assert.strictEqual(Number(hunk[2]), 41);
  assert.match(r.text, /^ line 0$/m, 'the far context line 20 above the edit is in the diff');
  assert.match(r.text, /^ line 40$/m, 'and 20 below it');
});

test('diffText returns the RESOLVED head sha, which is what a later round deltas against', async () => {
  const repo = mkRepo();
  const sha = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const gw = require('../git-worktree');
  const r = await gw.diffText(repo.dir, repo.baseSha, 'tl-1');

  assert.strictEqual(r.ok, true, `ENTER: the diff ran (${r.error})`);
  assert.strictEqual(r.headSha, sha,
    'the full sha the head ref RESOLVED to, not the ref: a round entry outlives the branch\'s '
    + 'position, so a stamped `tl-1` would delta against wherever the branch is now');
  assert.notStrictEqual(r.headSha, 'tl-1', 'ENTER: it is not merely echoing the argument back');

  const bad = await gw.diffText(repo.dir, repo.baseSha, 'no-such-branch');
  assert.strictEqual(bad.ok, false, 'ENTER: an unresolvable head still fails');
  assert.strictEqual(bad.headSha, null, 'and carries no sha, so a caller cannot stamp one off a failure');
});
