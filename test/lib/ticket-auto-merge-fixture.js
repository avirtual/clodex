'use strict';
// Run: node --test test/ticket-auto-merge-*.test.js
//
// t361 — an ACCEPT lands the branch on master by itself; everything else
// escalates. The edge the loop used to stop dead at.
//
// The merge runs against a REAL git repo, for the reason ticket-loop-verify's
// header gives about check 2 and more so here: this step WRITES to the shared
// checkout. A stubbed gitWorktree would prove the loop calls the functions it
// calls and nothing at all about whether master ends up carrying the work, on
// the right branch, with a merge commit, or about whether a revert really puts
// it back. Every assertion in the parts reads git.
//
// The suite the merge runs afterwards is a planted stub runner, exactly as in
// ticket-loop-verify: a test that shelled out to the real suite would be the
// slowest thing in the suite and would recurse. So these pin the CONTRACT with
// the runner — which arm each outcome takes — not that the real suite runs.

const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const { execFileSync } = require('node:child_process');

const { createSessionManager } = require('../../session-manager');
const ticketsMod = require('../../tickets-store');
const { intentEnabled } = require('../../intent-catalog');
const { mkTmpRoot, tmpHomeOs } = require('./tmp-roots');
const { commitOnBranch } = require('./commit-on-branch');
// The REAL scheduler, built as engine.js builds it. See the deps block below.
const { createTeamManifest } = require('../../team-manifest');
const { createRemindScheduler } = require('../../remind-scheduler');
const { initStores } = require('../../stores');

// A THROWAWAY registryDir: initStores SEEDS the shipped prompt library into the
// dir it is handed, and pointing it at `home` would plant prompts the
// reviewer-spawn subjects read. Seeded once per file; reminders isolate anyway.
let SEED_DIR = null;
function seedDir() {
  if (!SEED_DIR) SEED_DIR = mkTmpRoot('clodex-merge-seed-');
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
  return execFileSync('git', ['-C', cwd, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
}

function shaAt(dir, ref = 'HEAD') {
  try {
    const dotGit = pathReal.join(dir, '.git');
    const at = fsReal.statSync(dotGit).isFile() ? /^gitdir: (.+)$/m.exec(fsReal.readFileSync(dotGit, 'utf8'))[1] : dotGit;
    const sha = fsReal.readFileSync(pathReal.join(at, ref), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(sha)) return sha;
  } catch {}
  return git(dir, ['rev-parse', ref]);
}

// The shapes are the ones ticket-loop-verify copied off a real run of
// scripts/run-tests.js.
const MERGE_SLOW = 'composite: pooling lets a big corpus SILENCE a small one, merging does not';
const MERGE_SLOW_OTHER = 'peering: a cold handshake retries once before it gives up';

const SUITE_STUBS = {
  green: 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(0);\n',
  slowgate: `console.log("SLOW: 6042ms ${MERGE_SLOW}");\n`
    + 'console.log("SLOW: inject the clock or constant through a seam, or list the test in test/slow-tests.json with the mechanism it waits on");\n'
    + 'console.log("TOTALS: 8050 pass, 0 fail, 8050 tests");\n'
    + `console.error(" \\u2716 ${MERGE_SLOW} (6042ms)");\n`
    + 'process.exit(1);\n',
  slowgateTwo: `console.log("SLOW: 6042ms ${MERGE_SLOW}");\n`
    + `console.log("SLOW: 6100ms ${MERGE_SLOW_OTHER}");\n`
    + 'console.log("TOTALS: 8050 pass, 0 fail, 8050 tests");\n'
    + `console.error(" \\u2716 ${MERGE_SLOW} (6042ms)");\n`
    + `console.error(" \\u2716 ${MERGE_SLOW_OTHER} (6100ms)");\n`
    + 'process.exit(1);\n',
  redslow: `console.log("SLOW: 6042ms ${MERGE_SLOW}");\n`
    + 'console.log("Failed tests:");\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\n'
    + `console.log("\\u2716 ${MERGE_SLOW} (6042ms)");\n`
    + 'console.log("TOTALS: 8048 pass, 2 fail, 8050 tests");\n'
    + 'process.exit(1);\n',
  red: 'console.log(".XX");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\n'
    + 'console.log("\\u2716 and this one too (0.42ms)");\n'
    + 'console.log("TOTALS: 3 pass, 2 fail, 5 tests");\nprocess.exit(1);\n',
  redother: 'console.log("\\u2716 something else (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  redTruncated: 'console.log("\\u2716 the merge broke this (1.15ms)");\nconsole.log("TOTALS: 3 pass, 2 fail, 5 tests");\nprocess.exit(1);\n',
  redpart: 'console.log("\\u2716 and this one too (0.42ms)");\nconsole.log("\\u2716 something else (1.15ms)");\nconsole.log("TOTALS: 3 pass, 2 fail, 5 tests");\nprocess.exit(1);\n',
  // The `red` shape, counting its own invocations in a file the test reads back.
  // t697 made a RED VERIFY run re-measure itself once; the post-merge run
  // deliberately did not follow, and the two calls share `_runTicketSuite`, so
  // nothing but a counter can tell "reverted on the first red" from "reverted on
  // a second red it should never have spent".
  redcount: 'const fs = require("fs");\n'
    + 'const p = require("path").join(process.cwd(), "scripts", ".runs");\n'
    + 'let n = 0; try { n = Number(fs.readFileSync(p, "utf8")) || 0; } catch {}\n'
    + 'n += 1;\nfs.writeFileSync(p, String(n));\n'
    + 'console.log(".XX");\nconsole.log("");\nconsole.log("Failed tests:");\nconsole.log("");\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\n'
    + 'console.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  // Died before it could summarize: nothing was verified, and nothing failed.
  crash: 'console.error("SyntaxError: Unexpected end of input");\nprocess.exit(1);\n',
  // Ran, exited 0, printed NOTHING. Also a never-ran arm — but with no capture
  // to preserve, which is what separates "there was nothing to keep" from "the
  // preservation failed". Same shape as ticket-loop-verify's `silent`.
  silent: 'process.exit(0);\n',
  slowgateOther: `console.log("SLOW: 6100ms ${MERGE_SLOW_OTHER}");\n`
    + 'console.log("TOTALS: 8050 pass, 0 fail, 8050 tests");\n'
    + `console.error(" \\u2716 ${MERGE_SLOW_OTHER} (6100ms)");\n`
    + 'process.exit(1);\n',
  lockRefused: 'console.error("run-tests: queued behind pid 41 (running 21 min)");\n'
    + 'console.error("run-tests: another suite run is already going (pid 41, running 22 min) - waited 22 min; same pid all that time; re-emit the command, it queues again.");\n'
    + 'process.exit(1);\n',
  greenMoves: 'require("child_process").execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "a commit on top"]);\n'
    + 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(0);\n',
  redMoves: 'require("child_process").execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "a commit on top"]);\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  redSwitches: 'require("child_process").execFileSync("git", ["checkout", "-q", "-b", "elsewhere"]);\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  redDirties: 'require("fs").writeFileSync("left-behind.txt", "x");\n'
    + 'console.log("\\u2716 the merge broke this (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  hang: 'console.log("X");\nsetInterval(() => {}, 1000);\n',
  zero: 'console.log("TOTALS: 0 pass, 0 fail, 0 tests");\nprocess.exit(0);\n',
  exitOnly: 'console.log("TOTALS: 5 pass, 0 fail, 5 tests");\nprocess.exit(1);\n',
  redThenKilled: 'require("fs").writeSync(1, "\\u2716 the merge broke this (1.15ms)\\nTOTALS: 4 pass, 1 fail, 5 tests\\n");\nprocess.kill(process.pid, "SIGKILL");\n',
  // A red run carrying the DIAGNOSTICS — the AssertionError, the
  // `+ actual - expected` diff and the stack the dot reporter prints under each
  // `✖` row. `red` above stops at the NAMES, which already ride the escalation,
  // so it cannot tell a preserved file that saved the diagnostics from one that
  // saved only what the lead was told anyway. Same block as
  // ticket-loop-verify.test.js's, copied off a real run for the same reason.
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
};

// A real repo whose MASTER is clean and whose branch carries one real commit.
//
// The .gitignore is committed in the base commit and is load-bearing, not
// housekeeping: the fixture plants a stub runner and a node_modules dir inside
// the checkout, and the merge's step 3 refuses a dirty tree. Without it every
// subject here would escalate at clean-tree and the assertions downstream would
// be measuring that escalation instead of the merge.
function seedRepo(trunk, work) {
  const dir = mkTmpRoot('clodex-merge-repo-');
  git(dir, ['init', '-q', '-b', trunk]);
  fsReal.rmSync(pathReal.join(dir, '.git', 'hooks'), { recursive: true, force: true });
  git(dir, ['config', 'user.email', 't@t.t']);
  git(dir, ['config', 'user.name', 'T']);
  // `.test-digest.lock/` is ignored in the real repo for the same reason it is
  // ignored here: the suite-in-flight subjects PLANT one, and step 3 refuses a
  // dirty tree — without this they would measure a clean-tree escalation and
  // never reach the gate they are about.
  fsReal.writeFileSync(pathReal.join(dir, '.gitignore'), 'node_modules/\nscripts/\nwt/\nwt2/\n.test-digest.lock/\n.test-digest.merge-waiting*\n');
  fsReal.writeFileSync(pathReal.join(dir, 'base.txt'), 'base\n');
  git(dir, ['add', '.gitignore', 'base.txt']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['branch', 'tl-1']);
  const tips = {};
  for (const [n, file, body] of work) {
    if (n !== 1) git(dir, ['branch', `tl-${n}`, baseSha]);
    tips[n] = commitOnBranch(dir, `tl-${n}`, file, body);
  }
  return { dir, baseSha, tips };
}

const REPO_SEEDS = new Map();
function mkRepo({ trunk = 'master', work = [] } = {}) {
  const key = JSON.stringify([trunk, work]);
  if (!REPO_SEEDS.has(key)) REPO_SEEDS.set(key, seedRepo(trunk, work));
  const seed = REPO_SEEDS.get(key);
  const dir = mkTmpRoot('clodex-merge-repo-');
  fsReal.cpSync(seed.dir, dir, { recursive: true });
  return { dir, baseSha: seed.baseSha, tips: { ...seed.tips } };
}
const WORK = [1, 'work.txt', 'the work\n'];
const roundsAt = (headSha) => [1, 2, 3].map((round) => ({ round, headSha }));
const trunkWork = (n) => [n, `file-${n}.txt`, `${n}\n`];

const realGit = require('../../git-worktree');
const { gitListingRowTrees } = require('./listed-trees');

function plantedCheckout(stub) {
  const real = realGit.checkoutDetached;
  return { checkoutDetached: async (o) => {
    const r = await real(o);
    if (r.ok && stub()) {
      fsReal.mkdirSync(pathReal.join(r.path, 'scripts'), { recursive: true });
      fsReal.writeFileSync(pathReal.join(r.path, 'scripts', 'run-tests.js'), SUITE_STUBS[stub()]);
    }
    return r;
  } };
}

// `suite` is the runner planted in the ROOT checkout, because the post-merge run
// verifies MASTER and runs there — not in the ticket's worktree, which is where
// the loop's own verify step runs.
// `gitOver` overrides individual gitWorktree functions.
function mkMerge({ repo, ticketOver = {}, suite = 'green', pre = 'green', gitOver = null, isAliveOver = null, bootTeams = false, extraDeps = {} } = {}) {
  fsReal.mkdirSync(pathReal.join(repo.dir, 'scripts'), { recursive: true });
  fsReal.mkdirSync(pathReal.join(repo.dir, 'node_modules'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(repo.dir, 'scripts', 'run-tests.js'), SUITE_STUBS[suite]);

  const home = mkTmpRoot('clodex-merge-');
  const userData = mkTmpRoot('clodex-merge-userdata-');
  const manifest = createTeamManifest({ fs: fsReal, clodexHome: home });
  const reminders = initStores(userData, { log: console, registryDir: seedDir() }).reminders;
  const scheduler = createRemindScheduler({
    now: () => Date.now(),
    setTimer: () => null,
    clearTimer: () => {},
    store: reminders,
    deliver: () => {},
  });
  const pdir = pathReal.join(home, 'library', 'prompts', 'system');
  fsReal.mkdirSync(pdir, { recursive: true });
  fsReal.writeFileSync(pathReal.join(pdir, 'clodex-team-reviewer.md'), '# reviewer\n');

  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root: repo.dir, lead: 'lead', watchdogMs: null,
    ...(ticketOver.staging ? { staging: ticketOver.staging } : {}),
    file: pathReal.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { instantiate: 'session', brief: 'the lead' },
      hand: { instantiate: 'session', brief: 'the hand' },
      reviewer: {
        instantiate: 'subagent', prompt: 'clodex-team-reviewer', brief: 'the reviewer',
        tools: ['Read', 'Grep', 'Glob'], type: null, template: null, standing: null, ephemeral: false,
      },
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
    fs: fsReal,
    path: pathReal,
    os: tmpHomeOs(),
    // REAL, like gitWorktree: the suite-in-flight gate asks whether a pid that
    // wrote a lock file is still running, and a stub answering `false` would
    // turn every "a live suite holds the lock" subject into a merge that
    // proceeded — the assertions would then be measuring the stub. `isAliveOver`
    // exists to override exactly this.
    isAlive: isAliveOver || ((pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }),
    // REAL: every merge writes the commit message through it.
    ensureDir: require('../../fs-util').ensureDir,
    // Un-injected until t574, and its absence was SWALLOWED: every close verb
    // here runs `_cancelTicketReminders`, whose `getRemindScheduler()` TypeError
    // is caught into `sched = null`. So no merge subject in this file ever
    // cancelled a ticket-bound reminder or rendered the clause reporting it —
    // the reminders outliving their merged ticket would have read as green.
    getRemindScheduler: () => scheduler,
    // The rest of what team-tickets.js reads. None of it is reached by a merge
    // subject today — no subject here mints a seat. The five manifest verbs go
    // through `loadManifest`, which reads `<home>/teams/team/team.json`; this
    // fixture never writes that file, so a subject reaching one gets `no team
    // manifest at …` and must write it first rather than read the error as a
    // broken verb.
    getUserDataPath: () => userData,
    pathFor: require('../../clodex-paths').pathFor,
    AGENT_NAME_RE: require('../../catalogs').AGENT_NAME_RE,
    DEFAULT_WORKSPACE_ID: require('../../catalogs').DEFAULT_WORKSPACE_ID,
    addRole: manifest.addRole,
    setRole: manifest.setRole,
    removeRole: manifest.removeRole,
    renameRole: manifest.renameRole,
    setTeamWatchdog: manifest.setTeamWatchdog,
    setTeamTrunk: manifest.setTeamTrunk,
    // REAL, deliberately — see the header. The merge WRITES to this repo.
    gitWorktree: { ...realGit, git: gitListingRowTrees(realGit.git, (root) => tstore.load(root)), ...plantedCheckout(() => f.pre), ...gitOver },
    mergeHold: require('./merge-hold-fixture').testMergeHold(),
    childProcess: require('node:child_process'),
    countPending: require('../../pending-store').countPending,
    parkedTexts: require('../../pending-store').parkedTexts,
    PENDING_DIR: mkTmpRoot('clodex-pend-'),
    isDraftOpen: require('../../proxy-util').isDraftOpen,
    drainPending: require('../../pending-store').drainPending,
    hasActivePending: require('../../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    log: {
      info: (tag, msg) => logs.push({ level: 'info', tag, msg }),
      warn: (tag, msg) => logs.push({ level: 'warn', tag, msg }),
      error: (tag, msg) => logs.push({ level: 'error', tag, msg }),
      debug: () => {},
    },
    resolveTeam: (cwd) => (cwd && cwd.startsWith(repo.dir) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(repo.dir) ? repo.dir : null),
    ...extraDeps,
  };
  const manifests = bootTeams ? { team } : null;
  if (manifests) {
    deps.listTeams = () => Object.keys(manifests);
    deps.loadManifest = (n) => { if (!manifests[n]) throw new Error(`no team ${n}`); return manifests[n]; };
  }
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const created = [];
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = (channel, msg) => broadcasts.push({ channel, msg });
  m._sendToSession = () => {};
  m._gatedDeliver = (target, sender, body, urgent, tag, onWrite) => {
    gated.push({ target, sender, body }); tags.push(tag);
    if (typeof onWrite === 'function') onWrite();
    return { queued: true };
  };
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = () => {};
  m.create = async (name, ...rest) => { created.push({ name, systemPrompt: rest[5] }); };
  m.kill = async (n) => { persistence.remove(n); };
  const seat = (name, cwd = repo.dir) => {
    m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  seat('lead');
  seat('team-hand');

  // The ticket as the loop leaves it when the reviewer is spawned: closed, held
  // at the review step, with a tree behind it.
  const ticket = {
    id: 't1', state: 'done', loopStep: 'review',
    spec: 'make the widget reentrant — tasks/merge-fixture', taskDir: 'tasks/merge-fixture',
    assignee: 'team-hand', role: 'hand', openedAt: Date.now(), lastActivityAt: Date.now(),
    startedAt: Date.now(), closedAt: Date.now(), closedBy: 'team-hand',
    report: 'did it; suite green at 4999', reportedBy: 'team-hand',
    worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha: repo.baseSha },
    ...ticketOver,
  };
  if (!('rounds' in ticketOver)) {
    let tip = ('worktree' in ticketOver ? null : (repo.tips || {})[1]) || null;
    if (!tip) try { tip = git(repo.dir, ['rev-parse', '--verify', '--quiet', `${ticket.worktree.branch}^{commit}`]); } catch {}
    if (tip) ticket.rounds = roundsAt(tip);
  }
  tstore.save(team.root, [ticket]);

  const f = {
    pre,
    m, team, home, tstore, persistence, injected, gated, tags, broadcasts, created, seat, logs, deps, manifests,
    reminders,
    one: (id = 't1') => tstore.load(team.root).find((t) => t.id === id),
    esc: () => gated.filter((g) => /ESCALATED/.test(g.body)),
    // The notice's HEADER, not the word anywhere in the body: t817 gave the
    // reviewer-ACCEPT dm a sentence naming the `[ticket <id> MERGED]` notice it
    // tells the lead to wait for, so a substring match now counts that dm as a
    // merge — and the poll below it releases before any merge has happened.
    landed: () => gated.filter((g) => /^\[ticket \S+ MERGED\]/.test(g.body)),
    // Reads MASTER, not the index or a variable this file computed.
    masterHead: () => shaAt(repo.dir, 'refs/heads/master'),
    masterLog: () => git(repo.dir, ['log', '--format=%s', 'master']),
    // Seats a reviewer the way _handleReviewDone's guard demands.
    reviewer: (name = 'team-reviewer-1', reviewTicket = 't1') => {
      persistence.upsert({ name, ephemeral: true, reviewFor: 'lead', reviewTicket });
      return seat(name);
    },
  };
  return f;
}

const ACCEPT = 'VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n\nNITS\n- the comment could be shorter\n';
const LANDED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 };

const holdFile = (repo, target = 'master') => pathReal.join(repo.dir, '.git', 'clodex', 'merge-holds', `refs%2Fheads%2F${target}.json`);
function holdOf(repo, target) {
  try { return JSON.parse(fsReal.readFileSync(holdFile(repo, target), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
const releases = (repo) => fsReal.readFileSync(pathReal.join(pathReal.dirname(holdFile(repo)), 'history.jsonl'), 'utf8')
  .trim().split('\n').map((l) => JSON.parse(l)).map((l) => [l.how, l.ticket, l.tip, l.merges]);

const leadAccept = async (f, body = '') => {
  const replies = [];
  await f.m._taskAccept(f.m.sessions.get('lead'), f.team,
    { type: 'task', sub: 'accept', id: 't1', who: null, body }, (msg) => replies.push(msg));
  return replies.join('\n');
};

// A repo whose master already has a CHANGELOG.md, with tl-1 cut from that
// commit. Returns the fixture args the branch-side subjects share.
function mkRepoWithChangelog() {
  const repo = mkRepo();
  fsReal.writeFileSync(pathReal.join(repo.dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n');
  git(repo.dir, ['add', 'CHANGELOG.md']);
  git(repo.dir, ['commit', '-q', '-m', 'changelog']);
  git(repo.dir, ['branch', '-f', 'tl-1', 'HEAD']);
  const baseSha = git(repo.dir, ['rev-parse', 'HEAD']);
  return {
    repo: { ...repo, baseSha },
    ticketOver: { worktree: { path: pathReal.join(repo.dir, 'wt'), branch: 'tl-1', baseSha } },
  };
}

// A LIVE holder plants OUR OWN pid: alive by construction, and no process is
// harmed by the probe.
function plantLock(repo, pid = process.pid) {
  fsReal.mkdirSync(pathReal.join(repo.dir, '.test-digest.lock'), { recursive: true });
  fsReal.writeFileSync(pathReal.join(repo.dir, '.test-digest.lock', 'pid'), String(pid));
}
function clearLock(repo) {
  fsReal.rmSync(pathReal.join(repo.dir, '.test-digest.lock'), { recursive: true, force: true });
}

function captureRetries(f) {
  const scheduled = [];
  f.m._scheduleMergeRetry = (fn, ms) => { scheduled.push({ fn, ms }); return null; };
  return {
    scheduled,
    // Runs the pending retries in order, awaiting the merge chain each time so
    // the re-entry really completes before the next one is fired. Bounded: a
    // retry loop that never terminates is the failure this ticket's whole
    // second half is about, and a drain that spun forever would hang the suite
    // rather than report it.
    drain: async (max = 100) => {
      let ran = 0;
      while (scheduled.length && ran < max) {
        ran += 1;
        scheduled.shift().fn();
        await f.m._mergeChain;
      }
      assert.ok(ran < max, `the retry did not terminate — ran ${ran} times and more were still queued`);
      return ran;
    },
  };
}

const WAITING = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined, mergeWaiting: 'suite-in-flight' };

function spyQueue(f) {
  const calls = [];
  f.m._queueAutoMerge = (team, ticketId, landedOn, verdictText, retry) => {
    calls.push({ team: team.name, ticketId, landedOn, verdictText, retry });
    return Promise.resolve();
  };
  return calls;
}

function bootLoop(f) {
  f.m.startTicketWatchdog(3_600_000);
  clearInterval(f.m._ticketWatchdogTimer);
  f.m._ticketWatchdogTimer = null;
  return f.m._bootRequeue;
}

function stepRetry(r, f) {
  const next = r.scheduled.shift();
  next.fn();
  return f.m._mergeChain;
}

function addMergeTicket(f, repo, id, branch, over = {}) {
  const all = f.tstore.load(f.team.root);
  const { staging, ...first } = all[0];
  const rounds = over.rounds || roundsAt(shaAt(repo.dir, `refs/heads/${branch}`));
  if (over.staging) f.team.staging = over.staging;
  all.push({ ...first, id, worktree: { path: pathReal.join(repo.dir, id === 't2' ? 'wt2' : `wt-${id}`), branch, baseSha: repo.baseSha }, ...over, rounds });
  f.tstore.save(f.team.root, all);
}
const worktreeCount = (repo) => git(repo.dir, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length;
const topoSubjects = (repo, ref) => git(repo.dir, ['log', '--topo-order', '--format=%s', ref]).split('\n');

function mergeMarker(repo) {
  try { return JSON.parse(fsReal.readFileSync(pathReal.join(repo.dir, '.test-digest.merge-waiting'), 'utf8')); } catch { return null; }
}

async function earlierResult(repo, failing) {
  const past = require('./merge-hold-fixture').testMergeHold();
  const key = await past.keyFor(repo.dir, 'master');
  assert.strictEqual(past.claim(key, { ticket: 't0' }, 60000).ok, true);
  assert.strictEqual(past.release(key, { how: 'override', result: { sha: git(repo.dir, ['rev-parse', 'master']), at: 1000, failing } }).ok, true);
}

function boxMergeClient(mode, posts) {
  const { createSuiteClient } = require('../../suite-client');
  const def = 'FROM node:24-bookworm\nRUN true\n';
  const env = { isolation: 'container', envKey: 'bk', platform: 'linux', arch: 'arm64', box: { imageId: 'sha256:e', definitionHash: require('../../team-box').boxFingerprint(def) } };
  const stdout = mode === 'green' ? 'TOTALS: 5 pass, 0 fail, 5 tests\n' : ' ✖ box only (2ms)\nTOTALS: 4 pass, 1 fail, 5 tests\n';
  const conn = {
    suiteAsk: async (method, p) => {
      if (p === '/api/suite/info') return { status: 200, body: { ok: true, limits: {}, env: { envKey: 'k' } } };
      if (method === 'POST') { posts.push(p); return { status: 200, body: { ok: true, state: 'queued' } }; }
      if (method === 'DELETE') return { status: 200, body: { ok: true } };
      if (p.includes('/output?')) {
        const text = p.includes('stream=stdout') ? stdout : '';
        return { status: 200, body: { ok: true, text, offset: 0, total: Buffer.byteLength(text) } };
      }
      const id = decodeURIComponent(/ids=([^&]+)/.exec(p)[1]);
      return { status: 200, body: { ok: true, jobs: [{ id, state: 'done', treeHash: 'a'.repeat(40), env, exit: { code: mode === 'green' ? 0 : 1, signal: null }, reason: null, queueMs: 0, setupMs: 0, runMs: 1, out: {} }] } };
    },
  };
  const client = createSuiteClient({
    getPeerManager: () => ({ get: () => conn }), sleep: async () => {},
    snapshot: { snapshotTree: async () => ({ treeHash: 'a'.repeat(40), head: 'b'.repeat(40), headTree: 'a'.repeat(40) }), releaseSnapshot: () => {} },
  });
  return { client, def };
}

function hostHoldFor(f) {
  const { createHostHold } = require('../../host-hold');
  const settings = {};
  const hold = createHostHold({
    now: () => Date.now(), setTimer: () => null, clearTimer: () => {},
    getUiSettings: () => ({ get: () => ({ ...settings }), set: (p) => Object.assign(settings, p) }),
    onRelease: (reason) => f.m._releaseHostHold(reason),
  });
  f.deps.hostHold = hold;
  return hold;
}

function landingFixture(suite, { more = [], ...over } = {}) {
  const repo = mkRepo({ work: [WORK, ...more] });
  const f = mkMerge({ repo, suite, ...over });
  return { repo, f, before: repo.baseSha, run: () => f.m._autoMergeTicket(f.team, 't1', LANDED, ACCEPT) };
}

const mergeShaOf = (repo) => git(repo.dir, ['log', '--merges', '-1', '--format=%H', '--grep=^Merge t1:', 'master']);

const waitings = (f) => f.gated.filter((g) => /^\[ticket \S+ MERGE WAITING\]/.test(g.body));
const plantRunner = (repo, suite) => fsReal.writeFileSync(pathReal.join(repo.dir, 'scripts', 'run-tests.js'), SUITE_STUBS[suite]);
const mergeSubjects = (repo, ref = 'master') => git(repo.dir, ['log', '--merges', '--format=%s', ref]).split('\n').filter(Boolean).map((s) => s.split(':')[0]);

function trunkBranch(repo, n) {
  git(repo.dir, ['branch', `tl-${n}`, repo.baseSha]);
  return commitOnBranch(repo.dir, `tl-${n}`, `file-${n}.txt`, `${n}\n`);
}

async function heldFixture(over = {}, tickets = [2]) {
  const { repo, f, run } = landingFixture('crash', { more: tickets.map(trunkWork), ...over });
  const r = captureRetries(f);
  await run();
  assert.strictEqual(holdOf(repo).state, 'unverified', 'ENTER: t1 is on master and holds it');
  const sha = f.masterHead();
  for (const n of tickets) addMergeTicket(f, repo, `t${n}`, `tl-${n}`, { mergeError: undefined, mergeHold: undefined, events: [] });
  return { repo, f, r, sha, file: fsReal.realpathSync(holdFile(repo)), park: (id = 't2') => f.m._queueAutoMerge(f.team, id, LANDED, ACCEPT) };
}

function deadHoldBoot({ landed = false, state = 'claimed', row = {}, over = {}, entry = {}, auto = false } = {}) {
  const { testMergeHold } = require('./merge-hold-fixture');
  const repo = mkRepo({ work: [WORK] });
  if (landed) git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1: the work', 'tl-1']);
  const f = mkMerge({ repo, ticketOver: { ...WAITING, mergeWaiting: 'queued', ...row }, bootTeams: true });
  const r = captureRetries(f);
  if (!auto) f.m._reverifyAtBoot = async () => {};
  const past = testMergeHold(over);
  return { repo, f, r, past, plant: async () => {
    const key = await past.keyFor(repo.dir, 'master');
    const merge = { ticket: 't1', team: 'team', teamRoot: repo.dir, branch: 'tl-1', site: repo.dir, reviewRound: 1, ...entry };
    assert.strictEqual(past.claim(key, merge, 60000).ok, true);
    if (state === 'verifying') {
      const sha = mergeShaOf(repo);
      assert.strictEqual(past.update(key, (x) => ({ ...x, state, merges: [{ ...merge, sha, headBefore: repo.baseSha, mergedAt: x.since }], owner: past.owner(60000) })).ok, true);
    }
    return key;
  } };
}

function leadVerb(f, sub, { id = 't1', body = '', home = false, team = f.team, by = team.lead } = {}) {
  const said = [];
  const intent = { type: 'task', sub, id, who: null, body, ...(home ? { home: true } : {}) };
  const say = (m) => said.push(m);
  const done = sub === 'unhold' ? f.m._taskUnhold(f.m.sessions.get(by), team, intent, say, say) : f.m._taskVerify(f.m.sessions.get(by), team, intent, say, say);
  return Promise.resolve(done).then(() => f.m._mergeChain).then(() => said);
}
const history = (repo) => fsReal.readFileSync(pathReal.join(pathReal.dirname(holdFile(repo)), 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const holdNotes = (f) => f.gated.filter((g) => /^\[merge hold\]|MERGE HOLD\]/.test(g.body));

function twoTeams() {
  const teams = {};
  return { teams, extraDeps: { listTeams: () => Object.keys(teams), loadManifest: (n) => teams[n] }, fill: (f) => {
    const beta = { ...f.team, name: 'beta', lead: 'b-lead' };
    f.seat('b-lead');
    Object.assign(teams, { team: f.team, beta });
    f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't2' ? { ...t, team: 'beta', verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined } : t)));
    return beta;
  } };
}

const MIN = 60 * 1000;
const ledgerRow = (f, row) => {
  const file = f.m._suiteLedgerFile();
  fsReal.mkdirSync(pathReal.dirname(file), { recursive: true });
  fsReal.appendFileSync(file, `${JSON.stringify(row)}\n`);
};
function ledgerRun(f, tree, { id = 'run-1', outcome = 'timeout', endedAgo = 30 * MIN, ran = 41 * MIN, start = {}, noStart = false } = {}) {
  const ended = Date.now() - endedAgo;
  if (!noStart) ledgerRow(f, { id, phase: 'start', kind: 'post-merge', scope: 'full', tree, where: 'local', startedAt: new Date(ended - ran).toISOString(), ...start });
  ledgerRow(f, { id, phase: 'end', outcome, endedAt: new Date(ended).toISOString() });
  return new Date(ended).toISOString();
}

function undecidedMerge(testRunner = {}, { extraDeps = {}, during = () => {}, homes = [], pre = 'green', bootTeams = false, result = { unknown: 'cancelled on runner', res: null, record: null } } = {}) {
  const cp = require('node:child_process');
  const homeRuns = [];
  const preRuns = [];
  const { repo, f, before, run } = landingFixture('green', { pre, bootTeams, extraDeps: { ...extraDeps, childProcess: { ...cp, spawn: (...a) => {
    if (/[-/]pre-merge-[0-9a-f]{12}$/.test(a[2] && a[2].cwd)) preRuns.push(a[2].cwd);
    else if (String((a[1] || [])[0]).endsWith('run-tests.js')) {
      if (homes[homeRuns.length]) plantRunner(repo, homes[homeRuns.length]);
      homeRuns.push(a[2].cwd);
    }
    return cp.spawn(...a);
  } } } });
  const b = boxMergeClient('green', []);
  let asked = 0;
  f.deps.getSuiteClient = () => ({ ...b.client, run: async () => { asked += 1; during(f, asked); return result; } });
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on', ...testRunner };
  f.team.dir = mkTmpRoot('clodex-box-merge-');
  require('../../team-box').writeBox(f.team.dir, b.def);
  return { repo, f, before, run, homeRuns, preRuns, asked: () => asked };
}
const armRestart = (f) => hostHoldFor(f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });

const relaunch = async (f) => {
  delete f.deps.hostHold;
  await bootLoop(f);
  await f.m._mergeChain;
};

const redStub = (names, { slow = [], stale = [], parent = null } = {}) => [
  ...names.map((n) => `console.log(${JSON.stringify(`✖ ${n} (1.15ms)\n  Error: x`)});`),
  ...(parent ? [`console.log(${JSON.stringify(`✖ ${parent} (2.3ms)\n  '1 subtest failed'`)});`] : []),
  `console.log("TOTALS: ${Math.max(9 - names.length, 0)} pass, ${names.length} fail, ${Math.max(9, names.length)} tests");`,
  ...slow.map((n) => `console.log(${JSON.stringify(`SLOW: 6042ms ${n}`)});\nconsole.error(${JSON.stringify(` ✖ ${n} (6042ms)`)});`),
  ...stale.map((n) => `console.log(${JSON.stringify(`SLOW: stale allowlist entry ${n}`)});\nconsole.error(${JSON.stringify(` ✖ stale allowlist entry ${n} (0ms)`)});`),
  'process.exitCode = 1;', '',
].join('\n');
Object.assign(SUITE_STUBS, {
  slowA: redStub(['A fails'], { slow: ['S is slow'] }), slowB: redStub(['B fails'], { slow: ['S is slow'] }),
  staleA: redStub(['A fails'], { stale: ['X'] }), staleB: redStub(['B fails'], { stale: ['X'] }),
  parentA: redStub(['A fails'], { parent: 'P' }), parentB: redStub(['B fails'], { parent: 'P' }),
  slowRedA: redStub(['A fails', 'S is slow'], { slow: ['S is slow'] }), slowRedB: redStub(['B fails', 'S is slow'], { slow: ['S is slow'] }),
});

const manyNames = (n) => Array.from({ length: n }, (_, i) => `old ${i}`);
Object.assign(SUITE_STUBS, {
  oldRed: redStub(['old one', 'old two']), oldOne: redStub(['old one']), oldAndNew: redStub(['old one', 'new one']), oldAndOther: redStub(['old one', 'flaky']), oldAndFlake: redStub(['old two', 'old one', 'flicker']),
  many: redStub(manyNames(205)), manyFew: redStub(['old 204']), manyFirst: redStub(['old 3']), many199: redStub(manyNames(199)),
  namesItsPath: 'console.log(`\\u2716 ${process.cwd()}/a.test.js (1.15ms)`);\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  boxPath: 'console.log("\\u2716 /job/tree/a.test.js (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  uncounted: 'console.log("\\u2716 old one (1.15ms)");\nconsole.log("TOTALS: 3 pass, 2 fail, 5 tests");\nprocess.exit(1);\n',
  escaped: 'console.log("\\u2716 old one (1.15ms)");\nconsole.log("ESCAPES: 1 (new.test.js)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  cutOff: 'console.log("x".repeat(70000));\nconsole.log("\\u2716 old one (1.15ms)");\nconsole.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exitCode = 1;\n',
  nameless: 'console.log("TOTALS: 4 pass, 1 fail, 5 tests");\nprocess.exit(1);\n',
  onlyParent: redStub([], { parent: 'P' }).replace('9 pass, 0 fail', '8 pass, 1 fail'),
  twoDescribes: `${redStub(['rejects empty'], { parent: 'parseA' }).split('\nconsole.log("TOTALS')[0]}\n${redStub(['rejects empty'], { parent: 'parseB' }).replace('8 pass, 1 fail', '7 pass, 2 fail')}`,
  leafLikeParent: redStub(['old one', 'P'], { parent: 'P' }),
  oldInParent: redStub(['old one'], { parent: 'P' }),
  hiddenNew: `${redStub([], { parent: 'P' }).split('\n')[0]}\n${redStub([...manyNames(199), 'brand new'])}`,
  slowTitleA: redStub(['A fails'], { slow: ['S (5ms)'], parent: 'P (7ms)' }), slowTitleB: redStub(['B fails'], { slow: ['S (5ms)'], parent: 'P (7ms)' }),
});

module.exports = {
  git, shaAt, roundsAt, trunkWork, MERGE_SLOW, MERGE_SLOW_OTHER, SUITE_STUBS, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, holdFile,
  holdOf, releases, leadAccept, mkRepoWithChangelog, plantLock, clearLock, captureRetries, WAITING, spyQueue,
  bootLoop, stepRetry, addMergeTicket, worktreeCount, topoSubjects, mergeMarker, earlierResult,
  boxMergeClient, hostHoldFor, landingFixture, mergeShaOf, waitings, plantRunner, mergeSubjects, trunkBranch,
  heldFixture, deadHoldBoot, leadVerb, history, holdNotes, twoTeams, MIN, ledgerRun, undecidedMerge,
  armRestart, relaunch, manyNames,
};
