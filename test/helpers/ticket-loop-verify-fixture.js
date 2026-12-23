'use strict';
// Run: node --test test/ticket-loop-verify-*.test.js
//
// t309 §C/§D/§E — `task done` runs the checks, then spawns the review.
//
// The checks run against a REAL git repo, not a stubbed gitWorktree. The whole
// claim of the verify step is that git agrees the branch is reviewable, and a
// stub proves only that the loop calls the functions it calls — it cannot catch
// the argument-order defect that makes check 2 answer a different question than
// the one it is asked (isMerged(base, branch) vs isMerged(branch, base), which
// differ only in truth value, never in shape).
//
// Three subjects pull in different directions and are asserted separately:
//   1. a green tree reaches the reviewer and nothing reaches the lead
//   2. every red check escalates, spawns NOTHING, and tears NOTHING down
//   3. a `done` ticket the loop still holds stays visible to the watchdog

const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');
const { createSessionManager } = require('../../session-manager');
const ticketsMod = require('../../tickets-store');
const { intentEnabled } = require('../../intent-catalog');
const { mkTmpRoot, tmpHomeOs } = require('../lib/tmp-roots');
// The REAL role verbs and remind scheduler, built exactly as engine.js builds
// them. See the deps block in mkLoop for what their absence had disabled.
const { createTeamManifest } = require('../../team-manifest');
const { createRemindScheduler } = require('../../remind-scheduler');
const { initStores } = require('../../stores');

// A THROWAWAY registryDir, deliberately not `home`: initStores SEEDS the shipped
// prompt library into whatever dir it is handed, which would install
// clodex-team-reviewer.md into the fixture home and silently defeat every
// `noReviewerPrompt` subject. Seeded ONCE per file — no subject reads it;
// reminders live under the per-test `userData`, so they isolate.
let SEED_DIR = null;
function seedDir() {
  if (!SEED_DIR) SEED_DIR = mkTmpRoot('clodex-loop-seed-');
  return SEED_DIR;
}

const SHIPPED_REVIEWER_TEMPLATE = {
  name: 'clodex-team-reviewer',
  systemPromptFile: 'clodex-team-reviewer',
  intents: [],
  tools: ['Read', 'Grep', 'Glob'],
  env: {},
};

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

// The suite CHECK 4 runs is a stub runner planted in the fixture worktree, for
// the reason test/test-digest-lock.test.js gives: a test that shells out to the
// real suite would be the slowest thing in the suite and would recurse.
//
// So these tests pin the loop's CONTRACT WITH the runner — which arm each
// outcome takes — and NOT that the real suite runs. That second claim cannot be
// made here and is not made: it was established by running the real runner in a
// real worktree, and the stub's whole job is to be the runner's output shapes.
//
// The shapes are COPIED FROM A REAL RUN of scripts/run-tests.js against a real
// failing branch, not invented here. That distinction is not pedantry: these
// stubs first used tap's `not ok N - name`, which the loop's parser matched and
// which the runner NEVER prints — it sends tap to a temp file it consumes
// itself, so the only failure text on stdout is the dot reporter's
// `✖ name (1.23ms)` block. The stub agreed with the parser, both were wrong
// together, and every real rejection would have named no tests at all.
// A stub is only evidence when its output came off the real thing.
//
// The three constants below are the PARTS several stubs share, hoisted so the
// table stays readable. `red`'s output is one of them because the re-measure
// stubs must print the SAME first run: the assertion that the record kept
// `3/5 passing, 2 failing (exit 1)` is only about the re-measure if that number
// came off the shape the stable-red subject already pins, rather than off a
// second literal that can drift away from it silently.
const RED_LINES = 'console.log(".XX");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
  + 'console.log("\\u2716 the thing that broke (1.15ms)");\n'
  + 'console.log("\\u2716 the other thing (0.42ms)");\n'
  + 'console.log("\\u2716 the thing that broke (1.15ms)");\n'
  + 'console.log("TOTALS: 3 pass, 2 fail, 5 tests");\n';

// A DIFFERENT failing set, for the run-2-is-also-red subject: the whole point of
// carrying both runs' names into the rejection is that the hand can compare
// them, so the two runs must be distinguishable by name and not only by count.
const RED_LINES_OTHER = 'console.log("X.X");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
  + 'console.log("\\u2716 a timing bound nobody touched (4700.88ms)");\n'
  + 'console.log("\\u2716 a lock left by a dead process (3718.53ms)");\n'
  + 'console.log("TOTALS: 3 pass, 2 fail, 5 tests");\n';

// Counts its own invocations in a file the test reads back. The counter is the
// only way to tell "the loop re-ran the suite" from "the loop reported the first
// run twice" — every other signal (the summary, the failing names, the arm
// taken) is identical between those two, and the second is the defect a
// re-measure that never re-measures would ship.
const RUN_COUNTER = 'const fs = require("fs");\n'
  + 'const p = require("path").join(process.cwd(), "scripts", ".runs");\n'
  + 'let n = 0; try { n = Number(fs.readFileSync(p, "utf8")) || 0; } catch {}\n'
  + 'n += 1;\nfs.writeFileSync(p, String(n));\n';

const SLOW_ONE = 'composite: pooling lets a big corpus SILENCE a small one, merging does not';
const SLOW_TWO = 'tree: two runs naming DIFFERENT trees still serialize on the root lock';
const SLOW_STDOUT = `console.log("SLOW: 6042ms ${SLOW_ONE}");\n`
  + `console.log("SLOW: 6311ms ${SLOW_TWO}");\n`
  + 'console.log("SLOW: inject the clock or constant through a seam, or list the test in test/slow-tests.json with the mechanism it waits on");\n'
  + 'console.log("TOTALS: 8050 pass, 0 fail, 8050 tests");\n';
const SLOW_STDERR = `console.error(" \\u2716 ${SLOW_ONE} (6042ms)");\n`
  + `console.error(" \\u2716 ${SLOW_TWO} (6311ms)");\n`;

const SUITE_STUBS = {
  // Exit 0 AND fail 0 — the only shape that reaches a reviewer.
  green: 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(0);\n',
  // A real red run: the dot reporter's failure block, then the summary. The
  // repeated name is real too — the reporter lists each failure inline and again
  // in the trailing summary.
  red: `${RED_LINES}process.exit(1);\n`,
  // The defect this ticket is named for: a run that reds once on a starved box
  // and is green on the identical commit a moment later.
  flaky: `${RUN_COUNTER}if (n === 1) {\n${RED_LINES}process.exit(1);\n}\n`
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(0);\n',
  // Red twice, with different names each time — the shape that tells a starved
  // box from a real regression, and the one the rejection must render whole.
  flakyred: `${RUN_COUNTER}if (n === 1) {\n${RED_LINES}process.exit(1);\n}\n`
    + `${RED_LINES_OTHER}process.exit(1);\n`,
  // Never RAN — no TOTALS, exit 2 — but counts, which `crash` cannot. The claim
  // it makes falsifiable is the negative one: a first run that could not run is
  // escalated WITHOUT a second run being spent on it.
  crashcount: `${RUN_COUNTER}console.error("SyntaxError: Unexpected end of input");\nprocess.exit(2);\n`,
  // A measured red whose re-measure could not run — a lock the second run could
  // not take. The first run's red is real evidence and must still reject: a lock
  // that cannot be taken must not turn a measured red into an escalation.
  flakyunran: `${RUN_COUNTER}if (n === 1) {\n${RED_LINES}process.exit(1);\n}\n`
    + 'console.error("SyntaxError: Unexpected end of input");\nprocess.exit(2);\n',
  // Exit 0 with failures counted: the escape shape. Neither signal alone catches
  // it, which is why `green` is a conjunction of both.
  escaped: 'console.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(0);\n',
  slowgate: `${SLOW_STDOUT}${SLOW_STDERR}process.exit(1);\n`,
  stalelist: `console.log("SLOW: 6042ms ${SLOW_ONE}");\n`
    + 'console.log("SLOW: stale allowlist entry a test that no longer exists");\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n'
    + `console.error(" \\u2716 ${SLOW_ONE} (6042ms)");\n`
    + 'console.error(" \\u2716 stale allowlist entry a test that no longer exists (0ms)");\n'
    + 'process.exit(1);\n',
  slowplus: `${SLOW_STDOUT}${SLOW_STDERR}`
    + 'console.error(" \\u2716 something else entirely (12.00ms)");\nprocess.exit(1);\n',
  flakyslow: `${RUN_COUNTER}if (n === 1) {\n${RED_LINES}process.exit(1);\n}\n`
    + `${SLOW_STDOUT}${SLOW_STDERR}process.exit(1);\n`,
  // A test file that cannot be PARSED. Measured, not assumed: node does not
  // crash the run — it reports the unloadable file as one failing test NAMED BY
  // ITS PATH and still prints a summary. So this is a rejection with the file
  // named, not an escalation, and the hand gets the one thing it needs to fix.
  unloadable: 'console.log("..X");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
    + 'console.log("\\u2716 test/unloadable.test.js (46.04ms)");\n'
    + 'console.log("TOTALS: 2 pass, 1 fail, 3 tests");\nprocess.exit(1);\n',
  // Died before it could summarize at all — a refused lock, a runner that could
  // not start, a node crash. NOTHING was verified, so this escalates: the hand
  // cannot fix a run that never happened.
  crash: 'console.error("SyntaxError: Unexpected end of input");\nprocess.exit(1);\n',
  hungfile: 'console.log("..");\nconsole.error("run-tests: TIMEOUT after 20m in test/wedged.test.js");\nprocess.exit(1);\n',
  // Ran, exited 0, but never printed a summary. The false green this guards.
  silent: 'process.exit(0);\n',
  lockGaveUp: 'console.error("run-tests: lock not acquired within 1s");\nprocess.exit(1);\n',
  totalsOnStderrOnly: 'console.error("TOTALS: 22 pass, 0 fail, 22 tests");\nprocess.exit(0);\n',
  // A sweep that discovered NO test files: node prints a valid summary and exits
  // 0, so this satisfies exit-0 and fail-0 both. It is a run that verified
  // nothing, which is the one thing that must never reach a reviewer.
  zerotests: 'console.log("TOTALS: 0 pass, 0 fail, 0 tests");\nprocess.exit(0);\n',
  // A TOTALS-shaped line forwarded from a test file's own output, BEFORE the
  // runner's real summary. Taking the first match reads the wrong numbers off
  // the wrong line — here a green one over a red run.
  shadowed: 'console.log("some test printed: TOTALS: 9 pass, 0 fail, 9 tests");\n'
    + 'console.log("\\u2716 the real failure (2.00ms)");\n'
    + 'console.log("TOTALS: 1 pass, 1 fail, 2 tests");\nprocess.exit(1);\n',
  // A TOTALS-shaped decoy on STDERR. Combining the streams puts all of stderr
  // after all of stdout whenever it was written, so a stderr decoy beats the
  // real summary under any last-match read of the combined text.
  shadowedStderr: 'console.log("\\u2716 the real failure (2.00ms)");\n'
    + 'console.log("TOTALS: 1 pass, 1 fail, 2 tests");\n'
    + 'console.error("a test printed: TOTALS: 9 pass, 0 fail, 9 tests");\n'
    + 'process.exit(1);\n',
  // A red run carrying the DIAGNOSTICS, not just the names: the dot reporter
  // prints the AssertionError, the `+ actual - expected` diff and the stack
  // under each `✖` row, and that block is the whole evidence the preserved file
  // exists to keep. `red` above stops at the names, so it cannot tell a file
  // that saved the diagnostics from one that saved only what the rejection
  // message already carries.
  //
  // Copied off a real `node scripts/run-tests.js --reporter=dot` run against a
  // deliberately failing deepStrictEqual, under the same rule as every stub
  // here — the indentation, the `+ actual - expected` header and the bare-brace
  // diff shape are node's, not invented.
  redWithDiff: 'console.log("X.");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
    + 'console.log("\\u2716 probe alpha fails with a deep diff (2.083792ms)");\n'
    + 'console.log("  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:");\n'
    + 'console.log("  + actual - expected");\n'
    + 'console.log("    {");\n'
    + 'console.log("  +   a: 1,");\n'
    + 'console.log("  -   a: 2,");\n'
    + 'console.log("    }");\n'
    + 'console.log("      at TestContext.<anonymous> (/tmp/probe/frag.test.js:4:10)");\n'
    + 'console.log("TOTALS: 1 pass, 1 fail, 2 tests");\nprocess.exit(1);\n',
  // Never exits on its own — the kill arm — and SPAWNS A GRANDCHILD, which is
  // what the real runner does (it blocks in spawnSync running `node --test`,
  // which starts a file per test). The grandchild writes a marker while alive
  // and is the thing a runner-only kill would orphan.
  //
  // Self-terminating at 60s despite "never exits": node:test's default per-test
  // timeout is infinite, so a fixture that truly loops forever turns a failed
  // mutation into a WEDGED SUITE instead of a red subject. A fixture must never
  // outlive the run that spawned it.
  // The grandchild self-terminates too, and for a stronger reason than its
  // parent: this one is DESIGNED to be orphaned, so when the kill regresses it
  // is the process that survives with nothing left to reap it. Measured — two
  // mutation runs left two of them running until killed by hand.
  // It writes the marker ONCE immediately and only then installs the interval:
  // the ENTER downstream needs the marker to EXIST before the kill, and making
  // that wait a 50ms tick puts a whole scheduling quantum between the fixture
  // and the assertion for no gain.
  hang: 'const { spawn } = require("child_process");\n'
    + 'const kid = spawn(process.execPath, ["-e",\n'
    + '  "const fs=require(\'fs\');const w=()=>{try{fs.writeFileSync(process.env.T317_KID,String(Date.now()));}catch{}};w();setInterval(w,50);"\n'
    + '  + "setTimeout(()=>process.exit(0),60000);"\n'
    + '], { stdio: "ignore" });\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\n'
    + 'setTimeout(() => process.exit(0), 60000);\n'
    + 'setInterval(() => {}, 1000);\n',
};

// How many times the counting stubs above were actually invoked. Absent means
// zero, which is a real answer here (the runner-less subjects never spawn one)
// and must not be confused with an unreadable file — a throw would be.
function runCount(repo) {
  try {
    return Number(fsReal.readFileSync(pathReal.join(repo.dir, 'wt', 'scripts', '.runs'), 'utf8')) || 0;
  } catch { return 0; }
}

// Plants the worktree the loop runs in: the branch's own scripts/run-tests.js,
// plus the node_modules the symlink step looks for at the team root.
function stubSuite(repo, mode) {
  const wt = pathReal.join(repo.dir, 'wt');
  fsReal.mkdirSync(pathReal.join(wt, 'scripts'), { recursive: true });
  fsReal.mkdirSync(pathReal.join(repo.dir, 'node_modules'), { recursive: true });
  if (mode === 'none') return wt;
  fsReal.writeFileSync(pathReal.join(wt, 'scripts', 'run-tests.js'), SUITE_STUBS[mode]);
  return wt;
}

// A real repo with a base commit and a branch carrying one commit beyond it —
// the shape the loop is designed for. Returned SHAs are read back from git, not
// assumed, so a fixture that failed to build the state it names cannot pass.
function mkRepo() {
  const dir = mkTmpRoot('clodex-loop-repo-');
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 't@t.t']);
  git(dir, ['config', 'user.name', 'T']);
  fsReal.writeFileSync(pathReal.join(dir, 'base.txt'), 'base\n');
  git(dir, ['add', 'base.txt']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['branch', 'tl-1']);
  return { dir, baseSha };
}

// One commit on the ticket's branch. Written through git so the diff the loop
// materializes is a real diff of real content.
function commitOnBranch(dir, branch, file, body) {
  const cur = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(dir, ['checkout', '-q', branch]);
  fsReal.mkdirSync(pathReal.dirname(pathReal.join(dir, file)), { recursive: true });
  fsReal.writeFileSync(pathReal.join(dir, file), body);
  git(dir, ['add', file]);
  git(dir, ['commit', '-q', '-m', `work on ${file}`]);
  const sha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', cur]);
  return sha;
}

const SPAWN_DEADLINE_MS = 5000;
async function untilSpawned(f) {
  const end = Date.now() + SPAWN_DEADLINE_MS;
  while (f.created.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
}

// `suite` defaults to 'green' so the subjects that predate CHECK 4 keep
// measuring what they were written to measure. A fixture with no runner would
// escalate at the suite check, and every green-path assertion downstream would
// silently become an assertion about that escalation instead.
function mkLoop({
  repo, ticketOver = {}, noLeadSession = false, noReviewerPrompt = false, suite = 'green',
  // t421: the team has NO `reviewer` ROLE at all — the state an operator reaches
  // by removing it. Distinct from noReviewerPrompt, which is a role whose prompt
  // file is missing: that one SPAWNS a seat and escalates as UNBRIEFED, this one
  // never reaches a spawn.
  noReviewerRole = false,
  suiteTimeoutMs = null,
  // Wraps the REAL git-worktree rather than replacing it, so a caller can count
  // which git operations the loop reached without giving up the real ones the
  // header argues for. Identity by default: an unwrapped fixture is unchanged.
  wrapGit = (gw) => gw,
  // Same shape, same reason, for `fs`. One subject needs a writeFileSync that
  // leaves BYTES ON DISK and then throws — the ENOSPC/killed-mid-write shape —
  // which no real filesystem can be talked into from here on demand.
  wrapFs = (f) => f,
  parkedTexts = null,
  extraDeps = {},
} = {}) {
  stubSuite(repo, suite);
  const home = mkTmpRoot('clodex-loop-');
  // The reviewer's role prompt must EXIST, because the spawn path warns when it
  // does not and the loop escalates on that warning. Without this the fixture
  // models a box with no prompts installed, and every green-path assertion
  // would be measuring the unbriefed escalation instead of the review.
  if (!noReviewerPrompt) {
    const pdir = pathReal.join(home, 'library', 'prompts', 'system');
    fsReal.mkdirSync(pdir, { recursive: true });
    fsReal.writeFileSync(pathReal.join(pdir, 'clodex-team-reviewer.md'), '# reviewer\n');
  }
  const userData = mkTmpRoot('clodex-loop-ud-');
  const manifest = createTeamManifest({ fs: fsReal, clodexHome: home });
  const roleVerbs = {
    addRole: manifest.addRole,
    setRole: manifest.setRole,
    removeRole: manifest.removeRole,
    renameRole: manifest.renameRole,
    setTeamWatchdog: manifest.setTeamWatchdog,
    setTeamTrunk: manifest.setTeamTrunk,
  };
  const reminders = initStores(userData, { log: console, registryDir: seedDir() }).reminders;
  const scheduler = createRemindScheduler({
    now: () => Date.now(),
    setTimer: () => null,
    clearTimer: () => {},
    store: reminders,
    deliver: () => {},
  });
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root: repo.dir, lead: 'lead', watchdogMs: null,
    file: pathReal.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { instantiate: 'session', brief: 'the lead' },
      hand: { instantiate: 'session', brief: 'the hand' },
      ...(noReviewerRole ? {} : {
        reviewer: {
          instantiate: 'subagent', prompt: 'clodex-team-reviewer', brief: 'the reviewer',
          tools: ['Read', 'Grep', 'Glob'], type: null, template: null, standing: null, ephemeral: false,
        },
      }),
    },
  };
  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || null,
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    setStripLevel: () => {},
    setAutoCompact: () => {},
  };
  const injected = [];
  const gated = [];
  const tags = [];
  const urgents = [];
  const broadcasts = [];
  const logs = [];
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    getAccounts: () => ({ list: () => [{ label: 'default', configDir: '/home/u/.claude' }], configDirFor: (l) => (l === 'default' ? '/home/u/.claude' : null) }),
    getTemplates: () => ({ list: () => [SHIPPED_REVIEWER_TEMPLATE] }),
    listAllTemplates: () => [SHIPPED_REVIEWER_TEMPLATE],
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: require('../../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../../intent-scanner').fencedLines,
    bodyModeFor: require('../../intent-registry').bodyModeFor,
    intentEnabledFor: require('../../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../../intent-registry').pluginRowFor,
    validIntentNames: require('../../intent-registry').validIntentNames,
    fs: wrapFs(fsReal),
    path: pathReal,
    // The REAL path grammar, not a stub. It was missing entirely until t384
    // needed it, and the gap was SILENT in the way CLAUDE.md's fixture rule
    // names: an un-injected dep arrives as `undefined`, every `pathFor(...)`
    // call throws, and `_seatTranscriptSize`'s catch turns that into "no
    // transcript" — a fixture in which no seat can ever be measured, asserting
    // nothing while passing.
    pathFor: require('../../clodex-paths').pathFor,
    runDirFor: require('../../clodex-paths').runDirFor,
    os: tmpHomeOs(),
    ensureDir: require('../../fs-util').ensureDir,
    // The REAL module, deliberately: see the header. A stub here would assert
    // only that the loop calls the functions it calls.
    gitWorktree: wrapGit(require('../../git-worktree')),
    mergeHold: require('../lib/merge-hold-fixture').testMergeHold(),
    // REAL child_process, like gitWorktree above and for the same reason: the
    // suite check's claim is that a runner actually executed and its exit code
    // was read, and a stubbed spawn proves only that the loop called spawn. The
    // thing being executed is a stub script; the execution is genuine.
    childProcess: require('node:child_process'),
    // Left unset for every other subject, so they exercise the SHIPPED cap
    // rather than a fixture-only one; only the hang subject overrides it.
    ...(suiteTimeoutMs == null ? {} : { ticketSuiteTimeoutMs: suiteTimeoutMs }),
    countPending: require('../../pending-store').countPending,
    parkedTexts: parkedTexts || require('../../pending-store').parkedTexts,
    PENDING_DIR: pathReal.join(home, 'pending'),
    isDraftOpen: require('../../proxy-util').isDraftOpen,
    drainPending: require('../../pending-store').drainPending,
    hasActivePending: require('../../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    // The REAL name rule and workspace id, for the same reason as pathFor above:
    // un-injected they arrive as `undefined`, and `_mintTicketSeat`'s
    // `AGENT_NAME_RE.test(name)` throws out of the dispatch — a fixture in which
    // no seat can ever be minted, which every subject that does not dispatch
    // passes over.
    AGENT_NAME_RE: require('../../catalogs').AGENT_NAME_RE,
    DEFAULT_WORKSPACE_ID: require('../../catalogs').DEFAULT_WORKSPACE_ID,
    log: {
      info: (tag, msg) => logs.push({ level: 'info', tag, msg }),
      warn: (tag, msg) => logs.push({ level: 'warn', tag, msg }),
      error: (tag, msg) => logs.push({ level: 'error', tag, msg }),
      debug: () => {},
    },
    // The eight deps below arrived as `undefined` until t574, which audited this
    // block against what team-tickets.js destructures. Two of them were CALLED
    // and their absence was swallowed by a catch, so the fixture asserted a
    // system it did not model:
    //
    //   getUserDataPath  — `_writeTicketCost` reads wire-totals.json through it,
    //     and the TypeError landed in the catch that means "no ledger yet". Every
    //     loop subject rolled up cost against the degraded half, so no subject
    //     here could tell a missing ledger from an unreadable one.
    //   getRemindScheduler — `_cancelTicketReminders` caught the TypeError into
    //     `sched = null` and returned '', so no close ever cancelled
    //     a ticket-bound reminder or rendered the clause that says it did.
    //
    // The other six — `isAlive` and the five manifest verbs — are reached by no
    // subject here. The manifest five go through `loadManifest`, which reads
    // `<home>/teams/team/team.json`; this fixture never writes that file, so a
    // subject reaching one gets `no team manifest at …` and must write it first
    // rather than read the error as a broken verb.
    ...roleVerbs,
    isAlive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    getUserDataPath: () => userData,
    getRemindScheduler: () => scheduler,
    resolveTeam: (cwd) => (cwd && cwd.startsWith(repo.dir) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(repo.dir) ? repo.dir : null),
    ...extraDeps,
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const created = [];
  const nudges = [];
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = (channel, msg) => broadcasts.push({ channel, msg });
  m._sendToSession = () => {};
  // onWrite is INVOKED, not dropped: the watchdog's nudge stamp rides it (the
  // real queue calls it when the delivery is written), so a stub that ignores it
  // models a system where no stall episode is ever stamped — under which the
  // one-nudge-per-episode assertions would fail for a reason that exists
  // only in the fixture.
  m._gatedDeliver = (target, sender, body, urgent, tag, onWrite) => {
    gated.push({ target, sender, body }); tags.push(tag); urgents.push(urgent);
    if (typeof onWrite === 'function') onWrite();
    return { queued: true };
  };
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = (target, sender, body, kind) => { nudges.push({ target, sender, body, kind }); };
  m.create = async (name, ...rest) => { created.push({ name, systemPrompt: rest[5] }); };
  m.kill = async (n) => { persistence.remove(n); };
  const seat = (name, cwd = repo.dir) => {
    m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  if (!noLeadSession) seat('lead');
  seat('team-hand');

  // The ticket is written directly rather than through add/start: `start` mints a
  // real worktree via git, and these subjects are about the checks that run after
  // a tree already exists. The worktree block carries what the loop reads.
  const ticket = {
    id: 't1', state: 'open', spec: 'the spec — tasks/loop-fixture', taskDir: 'tasks/loop-fixture',
    assignee: 'team-hand', role: 'hand', openedAt: Date.now(), lastActivityAt: Date.now(),
    startedAt: Date.now(),
    worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: repo.baseSha },
    ...ticketOver,
  };
  tstore.save(team.root, [ticket]);

  return {
    m, team, home, tstore, persistence, injected, gated, tags, urgents, broadcasts, created, nudges, seat, logs, deps,
    reminders,
    one: (id = 't1') => tstore.load(team.root).find((t) => t.id === id),
    esc: () => gated.filter((g) => /ESCALATED/.test(g.body)),
    diffFile: () => {
      const p = pathReal.join(home, 'projects');
      const hits = [];
      const walk = (d) => {
        let ents = [];
        try { ents = fsReal.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const full = pathReal.join(d, e.name);
          if (e.isDirectory()) walk(full); else if (e.name.endsWith('.diff')) hits.push(full);
        }
      };
      walk(p);
      return hits;
    },
  };
}

function rounds({ headSha = null } = {}) {
  return [
    {
      round: 1, report: 'r1', reportedBy: 'team-hand', reportedAt: Date.now(),
      verdict: 'REWORK', mustFix: 'fix the thing', reviewedAt: Date.now(),
      verdictFile: null, diffFile: 'review-t1-r1.diff',
      ...(headSha === null ? {} : { headSha }),
    },
    {
      round: 2, report: 'r2', reportedBy: 'team-hand', reportedAt: Date.now(),
      verdict: null, mustFix: null, reviewedAt: null,
      verdictFile: null, diffFile: null, deltaFile: null, headSha: null,
    },
  ];
}

function traceLoopRows(f) {
  const events = [];
  const broadcast = f.m._broadcast;
  f.m._broadcast = (channel, msg) => {
    if (channel === 'ipc-message' && msg && msg.from === 'ticket-loop') events.push(msg);
    return broadcast(channel, msg);
  };
  const create = f.m.create;
  f.m.create = async (...a) => { events.push('SPAWN'); return create(...a); };
  return events;
}

// The preserved file, found the way diffFile() finds the diff — by walking the
// projects root rather than rebuilding the path the code under test computes.
// Rebuilding it would make the assertion agree with the implementation by
// construction and pass over a file written somewhere nobody looks.
function keptFiles(f, home) {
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

// The stranded shape, built the way the loop builds it: a real 0-commit branch
// through the real verify path, never by writing the fields by hand. A fixture
// that planted `verifyHold` itself would pass against code that never sets it.
async function strand(f) {
  f.tstore.save(f.team.root, [{ ...f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand' }]);
  await f.m._runTicketLoop(f.team, 't1');
  await new Promise((r) => setImmediate(r));
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const untilDead = async (pid) => { for (let i = 0; i < 80 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25)); };

const SUITE_ENV_PROBE = (probe, tail) => 'const fs = require("fs");\n'
  + 'const e = {};\n'
  + 'for (const k of Object.keys(process.env)) if (k.startsWith("CLODEX_SUITE_")) e[k] = process.env[k];\n'
  + `fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify(e));\n`
  + tail;

const { createSuiteClient: createShadowClient } = require('../../suite-client');

const SHADOW_LOCAL = {
  green: 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(0);\n',
  red: 'console.log(" ✖ b (1.5ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  'no-TOTALS': 'console.log("partial");\nprocess.exit(0);\n',
  'zero-tests': 'console.log("TOTALS: 0 pass, 0 fail, 0 tests");\nprocess.exit(0);\n',
};

function shadowRemote(mode, { desk = null } = {}) {
  const out = { green: 'TOTALS: 5 pass, 0 fail, 5 tests\n', red: ' ✖ c (2ms)\nTOTALS: 4 pass, 1 fail, 5 tests\n' };
  const conn = {
    suiteAsk: (method, p) => {
      if (mode === 'throwing') throw new Error('socket hang up');
      if (mode === 'never-resolving') return new Promise(() => {});
      if (p === '/api/suite/info') return Promise.resolve({ status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } });
      if (method === 'POST') return Promise.resolve(mode === 'unknown' ? { status: 200, body: { ok: false, error: 'nope' } } : { status: 200, body: { ok: true, state: 'queued' } });
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? out[mode] : '';
        return Promise.resolve({ status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } });
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return Promise.resolve({ status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: 'a'.repeat(40), exit: { code: mode === 'green' ? 0 : 1, signal: null }, reason: null, queueMs: 0, setupMs: 0, runMs: 1, out: {} }] } });
    },
  };
  const compareFile = pathReal.join(mkTmpRoot('clodex-shadow-'), 'suite-compare.jsonl');
  const client = createShadowClient({
    getPeerManager: () => ({ get: () => conn }),
    getSuiteDesk: () => desk,
    compareFile,
    snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'a'.repeat(40) }), releaseSnapshot: () => {} },
    sleep: async () => {},
  });
  return { ...client, compareFile, conn };
}

function shadowLoop(script, { desk = null } = {}) {
  const repo = mkRepo();
  const spawns = [];
  const cp = require('node:child_process');
  const holder = { client: null, submits: 0 };
  const f = mkLoop({ repo, extraDeps: {
    getSuiteClient: () => holder.client,
    getSuiteDesk: () => desk,
    childProcess: { ...cp, spawn: (cmd, args, opts) => { spawns.push({ cmd, args, env: { ...opts.env, CLODEX_SUITE_RUN_ID: '<id>' } }); return cp.spawn(cmd, args, opts); } },
  } });
  fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), script);
  f.m._runnerPeerStatus = (n) => (n === 'runner-1' ? { id: 'p1' } : null);
  const counted = (client) => (client ? { ...client, shadow: (o) => { holder.submits += 1; return client.shadow(o); } } : null);
  const run = async (testRunner, client) => {
    holder.client = counted(client);
    holder.submits = 0;
    spawns.length = 0;
    const team = { ...f.team, testRunner };
    const out = await f.m._runTicketSuite(team, f.one());
    return { out: { ...out, startedAt: '<at>', runnerPid: typeof out.runnerPid }, spawns: spawns.slice(), submits: holder.submits };
  };
  return { run, spawnCount: () => spawns.length };
}

const SHADOW_ON = { peer: 'runner-1', hands: 'off', gate: 'shadow' };

const BOX_DEF = 'FROM node:24-bookworm\nRUN true\n';
const BOX_HASH = require('../../team-box').boxFingerprint(BOX_DEF);
const BOX_TREE = 'a'.repeat(40);
const BOX_SHA = 'b'.repeat(40);
const BOX_ENV = (definitionHash = BOX_HASH) => ({
  isolation: 'container', envKey: 'bk', platform: 'linux', arch: 'arm64', box: { imageId: `sha256:${'e'.repeat(64)}`, definitionHash },
});
const BOX_CUSTOM_ENV = () => ({ ...BOX_ENV(), box: { ...BOX_ENV().box, custom: { fingerprint: '64c1563c2aa1', label: 'card-a' } } });
const BOX_OUT = { green: 'TOTALS: 5 pass, 0 fail, 5 tests\n', 'custom green': 'TOTALS: 5 pass, 0 fail, 5 tests\n', red: ' ✖ box only (2ms)\nTOTALS: 4 pass, 1 fail, 5 tests\n', 'no totals': 'partial\n' };

function boxRemote(mode, events, extra = {}) {
  const doneJob = (id, over = {}) => ({
    id, state: 'done', treeHash: BOX_TREE, env: BOX_ENV(), exit: { code: mode === 'green' || mode === 'unread green' ? 0 : 1, signal: null },
    reason: null, queueMs: 0, setupMs: 0, runMs: 1, out: {}, ...over,
  });
  const jobFor = (id) => {
    if (mode === 'queue budget') return { id, state: 'queued', treeHash: BOX_TREE };
    if (mode === 'build budget') return { id, state: 'build', treeHash: BOX_TREE };
    if (mode === 'build failed') return doneJob(id, { env: null, reason: 'box-failed', exit: null });
    if (mode === 'run budget') return { id, state: 'running', treeHash: BOX_TREE, env: BOX_ENV() };
    if (mode === 'runner restart') return { id, state: 'gone' };
    if (mode === 'tree mismatch') return doneJob(id, { treeHash: 'c'.repeat(40) });
    if (mode === 'definition mismatch') return doneJob(id, { env: BOX_ENV('f'.repeat(64)) });
    if (mode === 'custom green') return doneJob(id, { env: BOX_CUSTOM_ENV(), exit: { code: 0, signal: null } });
    if (mode === 'box options failed') return doneJob(id, { env: BOX_CUSTOM_ENV(), reason: 'box-args-failed', exit: { code: 125, signal: null } });
    if (mode === 'runner killed') return doneJob(id, { reason: 'timeout' });
    if (mode === 'cancelled') return doneJob(id, { reason: 'cancelled' });
    if (mode === 'no totals') return doneJob(id, { exit: { code: 0, signal: null } });
    if (mode === 'unread green') return doneJob(id, { record: { outcome: 'pass', pass: 5, fail: 0, tests: 5 } });
    if (mode === 'unread red') return doneJob(id, { record: { outcome: 'fail', pass: 4, fail: 1, tests: 5 } });
    return doneJob(id);
  };
  const conn = {
    suiteAsk: async (method, p) => {
      if (method === 'DELETE') { events.push('cancel'); return mode === 'unreachable' ? { status: 0, body: null } : { status: 200, body: { ok: true } }; }
      if (mode === 'unreachable') return { status: 0, body: null };
      if (p === '/api/suite/info') return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
      if (method === 'POST') { events.push('post'); return mode === 'refused' ? { status: 200, body: { ok: false, error: 'nope' } } : { status: 200, body: { ok: true, state: 'queued' } }; }
      if (p.includes('/output?') && mode.startsWith('unread')) return { status: 503, body: null };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? (BOX_OUT[mode] || BOX_OUT.red) : mode === 'build failed' ? 'ERROR: boom\nsuite-runner: box build: docker build exited 1: ERROR: boom\n' : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return { status: 200, body: { ok: true, jobs: [jobFor(id)] } };
    },
  };
  const compareFile = pathReal.join(mkTmpRoot('clodex-box-'), 'suite-compare.jsonl');
  let clock = 1_000_000;
  const client = createShadowClient({
    getPeerManager: () => ({ get: () => conn }),
    compareFile,
    snapshot: { snapshotTree: async () => ({ treeHash: BOX_TREE, head: BOX_SHA, headTree: BOX_TREE }), releaseSnapshot: () => {} },
    sleep: async () => {},
    now: () => { clock += 10_000; return clock; },
    ...extra,
  });
  const rows = () => (fsReal.existsSync(compareFile)
    ? fsReal.readFileSync(compareFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { client, rows };
}

const GATE_ON = { peer: 'runner-1', hands: 'off', gate: 'on' };

function boxLoop(script, { suite = 'green', extraDeps = {} } = {}) {
  const repo = mkRepo();
  commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const events = [];
  const holder = { client: null };
  const cp = require('node:child_process');
  const f = mkLoop({ repo, suite, extraDeps: {
    getSuiteClient: () => holder.client,
    childProcess: { ...cp, spawn: (cmd, args, opts) => { events.push('spawn'); return cp.spawn(cmd, args, opts); } },
    ...extraDeps,
  } });
  if (script) fsReal.writeFileSync(pathReal.join(repo.dir, 'wt', 'scripts', 'run-tests.js'), script);
  f.m._runnerPeerStatus = (n) => (n === 'runner-1' ? { id: 'p1' } : null);
  const dir = mkTmpRoot('clodex-box-team-');
  require('../../team-box').writeBox(dir, BOX_DEF);
  const run = async (testRunner, client, keepBox = false) => {
    holder.client = client;
    events.length = 0;
    f.team.testRunner = testRunner;
    f.team.dir = dir;
    const { box: _box, ...out } = await f.m._runTicketSuite(f.team, f.one());
    return { ...out, startedAt: '<at>', durationMs: typeof out.durationMs, runnerPid: typeof out.runnerPid, ...(keepBox ? { box: _box } : {}) };
  };
  return { f, repo, events, holder, run };
}
const maskAt = (run) => (run ? { ...run, at: typeof run.at } : run);

function provenanceLoop({ testRunner = null, box = false, suite = 'green', extraDeps = {} } = {}) {
  const b = boxLoop(null, { suite, extraDeps });
  const remote = boxRemote('green', b.events);
  b.holder.client = remote.client;
  b.f.team.testRunner = testRunner;
  b.f.team.dir = mkTmpRoot('clodex-box-team-');
  if (box) require('../../team-box').writeBox(b.f.team.dir, BOX_DEF);
  const seed = (over = {}) => b.f.tstore.save(b.f.team.root, [{ ...b.f.one(), state: 'done', loopStep: 'verify', report: 'r', reportedBy: 'team-hand', ...over }]);
  const loop = async () => { await b.f.m._runTicketLoop(b.f.team, 't1'); await new Promise((r) => setImmediate(r)); };
  return { b, remote, seed, loop };
}

const GATE_HOLD = { ...GATE_ON, fallback: 'hold' };
const undecided = (code, why) => async () => ({ decided: false, out: null, client: null, wire: 'push', kind: 'verify', ...require('../../suite-client').fallbackOf(code), why });
const heldNotes = (f) => f.gated.filter((g) => g.target === 'lead' && /^\[ticket t1 HELD\]/.test(g.body)).map((g) => g.body);

function heldLoop({ testRunner = GATE_HOLD, extraDeps = {} } = {}) {
  const p = provenanceLoop({ testRunner, box: true, extraDeps });
  p.b.f.m._boxDecide = undecided('runner-unreachable', 'gone');
  const loops = [];
  const loop = p.b.f.m._runTicketLoop;
  p.b.f.m._runTicketLoop = function (...args) { const r = loop.apply(this, args); loops.push(r); return r; };
  const replies = [];
  const verify = (who) => p.b.f.m._taskVerify(p.b.f.seat(who), p.b.f.team, { type: 'task', sub: 'verify', id: 't1', who: null, body: '' }, (m) => replies.push(m));
  return { p, loops, replies, verify };
}

const { fallbackOf } = require('../../suite-client');
const RETRY_READY = { box: { state: 'ready', env: { box: { definitionHash: BOX_HASH } } }, shares: [] };
const T0 = 1_000_000;
const retryAt = (attempts, nextAt, lastEndedAt, inFlight = false, since = T0) => ({ attempts, nextAt, lastEndedAt, inFlight, since });

function retryLoop(opts) {
  const h = heldLoop(opts);
  const f = h.p.b.f;
  const clock = { now: T0 };
  f.m._boxRetryNow = () => clock.now;
  f.m._boxRetryRandom = () => 0.5;
  const peer = { id: 'p1', online: true, caps: ['suite'] };
  f.m._runnerPeerStatus = (n) => (n === 'runner-1' ? peer : null);
  const reach = { r: { ok: true, info: RETRY_READY } };
  h.p.b.holder.client.reachable = async () => reach.r;
  const sweep = () => f.m._boxRetrySweep(f.team, clock.now);
  const settle = async () => { await Promise.all(h.loops); await new Promise((r) => setImmediate(r)); };
  const hold = async () => { h.p.seed(); await h.p.loop(); };
  return { ...h, f, clock, peer, reach, sweep, settle, hold };
}

function remeasureLoop({ testRunner = GATE_ON, suite = 'green', second }) {
  const p = provenanceLoop({ testRunner, box: true, suite });
  const f = p.b.f;
  p.b.holder.client = boxRemote('red', p.b.events).client;
  const real = f.m._boxDecide;
  let calls = 0;
  f.m._boxDecide = function (...args) { calls++; return calls === 1 ? real.apply(this, args) : second(real.bind(this), args); };
  const notes = traceLoopRows(f);
  const reaped = [];
  const reap = f.m._reapRunner;
  f.m._reapRunner = function (id, pid) { reaped.push(pid); return reap.call(this, id, pid); };
  const rework = () => f.gated.filter((g) => g.target !== 'lead' && /the test suite FAILS on your branch/.test(g.body)).map((g) => g.body);
  const stands = () => notes.filter((n) => n !== 'SPAWN' && /re-measure did not decide on the box/.test(n.body)).map((n) => n.body);
  return { p, f, notes, reaped, rework, stands, calls: () => calls };
}

module.exports = {
  git, RED_LINES, RUN_COUNTER, SLOW_ONE, SLOW_TWO, SUITE_STUBS, runCount, mkRepo, commitOnBranch, untilSpawned,
  mkLoop, rounds, traceLoopRows, keptFiles, strand, alive, untilDead, SUITE_ENV_PROBE, createShadowClient,
  SHADOW_LOCAL, shadowRemote, shadowLoop, SHADOW_ON, BOX_DEF, BOX_HASH, BOX_TREE, BOX_SHA, BOX_OUT, boxRemote,
  GATE_ON, boxLoop, maskAt, provenanceLoop, GATE_HOLD, undecided, heldNotes, heldLoop, fallbackOf, RETRY_READY,
  retryAt, retryLoop, remeasureLoop,
};
