'use strict';
// Run: node --test test/rework-context-gate.test.js
//
// t827 — a rework is never delivered into a ticket seat whose context is past the
// compact threshold. The loop archives that seat and spawns a fresh one onto the
// SAME branch and the SAME worktree, and the reject reply names both.
//
// The defect this closes was measured, not imagined: hand-825 took two rework
// rounds starting at 200k+ tokens and reached 320k before the operator compacted
// it by hand. It was never nudged, because the ctx tick suppresses `ctxwarn` for
// every `ephemeral` seat on the reasoning that a seat retired at `done` would
// pay a compact for context its rework needs. That reasoning is right while the
// seat is finishing its own round and inverts at the instant new work arrives:
// what a rework needs is the BRANCH — the commits and JOURNAL.md, which a fresh
// seat reads for the price of a diff — and not the transcript, which the heavy
// seat re-bills on every turn. This gate is the counterweight on that one path;
// the suppression itself is deliberately untouched.
//
// AGAINST A REAL TREE. The subject is "the fresh seat lands on the SAME tree",
// and a fixture with a fabricated worktree record could not tell a reuse from a
// silent re-creation — the two differ only in whether git was asked. So the
// fixture makes a real repo, a real `git worktree add`, and lets the real
// `_existingTicketTree` answer. `create()` and the pty are the only stubs.
//
// THE SPAWN IS DEFERRED and the reject handlers are SYNCHRONOUS: the rework text
// rides the fresh seat's spec dispatch (the only write that reaches a seat still
// booting), so every assertion about what the seat was told is made after
// `settle()` has let the setImmediate run.

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const osReal = require('node:os');
const { execFileSync } = require('node:child_process');

const { createSessionManager } = require('../session-manager');
const ticketsMod = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');
const { initStores } = require('../stores');
const { createRemindScheduler } = require('../remind-scheduler');
const { createTeamManifest } = require('../team-manifest');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { assertTicketDepsCovered } = require('./lib/loop-fixture-deps');
const { CTX_REMINDER_NUDGE_TOKENS } = require('../ctx-reminder');
const { matchSeatRole } = require('../team-manifest');
const { projectDirFor } = require('../clodex-paths');

const SEED_DIR = mkTmpRoot('clodex-t827-seed-');
const REMINDERS = initStores(mkTmpRoot('clodex-t827-ud-'), { log: console, registryDir: SEED_DIR }).reminders;

const real = (p) => { try { return fsReal.realpathSync(p); } catch { return pathReal.resolve(p); } };

const OVER = 200_000;
const UNDER = 100_000;

// One commit, then a real linked worktree on the ticket's branch holding a second
// commit — the shape a hand leaves behind. The second commit matters: the rework
// prefix names the branch HEAD, and a tree whose HEAD equalled master's could not
// tell a read of the tree from a read of the root.
function mkWorld() {
  const home = mkTmpRoot('clodex-t827-home-');
  const userData = mkTmpRoot('clodex-t827-ud-');
  const repo = real(mkTmpRoot('clodex-t827-repo-'));
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 't827@example.invalid');
  git('config', 'user.name', 't827');
  fsReal.writeFileSync(pathReal.join(repo, 'base.txt'), 'base\n');
  git('add', 'base.txt');
  git('commit', '-q', '-m', 'base');
  const baseSha = git('rev-parse', 'HEAD').trim();
  const treePath = real(mkTmpRoot('clodex-t827-tree-')) + '-wt';
  git('worktree', 'add', '-q', '-b', 't1-work', treePath, 'HEAD');
  fsReal.writeFileSync(pathReal.join(treePath, 'work.txt'), 'the hand did this\n');
  execFileSync('git', ['-C', treePath, 'add', 'work.txt'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'pipe' });
  execFileSync('git', ['-C', treePath, 'commit', '-q', '-m', 'round one'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'pipe' });
  const head = execFileSync('git', ['-C', treePath, 'rev-parse', 'HEAD'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  return { home, userData, repo, treePath, baseSha, head };
}

function mkFixture(world) {
  const { home, userData, repo, treePath } = world;
  const manifest = createTeamManifest({ fs: fsReal, clodexHome: home });
  const scheduler = createRemindScheduler({
    now: () => Date.now(),
    setTimer: () => null,
    clearTimer: () => {},
    store: REMINDERS,
    deliver: () => {},
  });
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root: repo, lead: 'lead', watchdogMs: null,
    file: pathReal.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { brief: 'the lead', dispatch: 'standing' },
      hand: { brief: 'the hand', dispatch: 'worktree' },
      reviewer: { brief: 'the reviewer', dispatch: 'standing' },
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
    setArchived: (n, archived) => {
      const e = store.find((x) => x.name === n);
      if (e) e.archivedAt = archived ? Date.now() : null;
    },
    setWorktree: (n, wt) => {
      const e = store.find((x) => x.name === n);
      if (e) e.worktree = wt;
    },
    setStripLevel: () => {},
    setAutoCompact: () => {},
  };
  const injected = [];
  const gated = [];
  const logs = [];
  let uiSettings = {};
  // The worktree is a SIBLING of the root, not a child, so the prefix test the
  // light fixtures use would report the fresh seat as belonging to no team and
  // `_ticketAssigneeSeat` could never resolve it. Both paths resolve to this team.
  const inTeam = (cwd) => !!(cwd && (cwd.startsWith(repo) || cwd.startsWith(treePath)));
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => uiSettings }),
    getPersistence: () => persistence,
    getAccounts: () => ({ list: () => [{ label: 'default', configDir: '/home/u/.claude' }], configDirFor: (l) => (l === 'default' ? '/home/u/.claude' : null) }),
    getTemplates: () => ({ list: () => [] }),
    listAllTemplates: () => [],
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    fs: fsReal,
    path: pathReal,
    pathFor: require('../clodex-paths').pathFor,
    runDirFor: require('../clodex-paths').runDirFor,
    os: tmpHomeOs(),
    ensureDir: require('../fs-util').ensureDir,
    gitWorktree: require('../git-worktree'),
    mergeHold: require('./lib/merge-hold-fixture').testMergeHold(),
    childProcess: require('node:child_process'),
    countPending: require('../pending-store').countPending,
    parkedTexts: require('../pending-store').parkedTexts,
    PENDING_DIR: mkTmpRoot('clodex-pend-'),
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    log: {
      info: (tag, msg) => logs.push({ level: 'info', tag, msg }),
      warn: (tag, msg) => logs.push({ level: 'warn', tag, msg }),
      error: (tag, msg) => logs.push({ level: 'error', tag, msg }),
      debug: () => {},
    },
    resolveTeam: (cwd) => (inTeam(cwd) ? team : null),
    findProjectRoot: (cwd) => (inTeam(cwd) ? repo : null),
    AGENT_NAME_RE: require('../catalogs').AGENT_NAME_RE,
    DEFAULT_WORKSPACE_ID: require('../catalogs').DEFAULT_WORKSPACE_ID,
    getRemindScheduler: () => scheduler,
    getUserDataPath: () => userData,
    isAlive: () => true,
    addRole: manifest.addRole,
    setRole: manifest.setRole,
    removeRole: manifest.removeRole,
    renameRole: manifest.renameRole,
    setTeamWatchdog: manifest.setTeamWatchdog,
    setTeamTrunk: manifest.setTeamTrunk,
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const archived = [];
  const killed = [];
  const created = [];
  const seat = (name, cwd, ctxInfo = null) => {
    m.sessions.set(name, {
      name, type: 'claude', agentType: 'claude', cwd, workspaceId: 'default',
      pty: { pid: 1 }, activityState: 'idle', lastMainStop: { isTurn: true, ts: 1, seeded: true }, ...(ctxInfo ? { ctxInfo } : {}),
    });
    return m.sessions.get(name);
  };
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._gatedDeliver = (target, sender, body) => { gated.push({ target, sender, body }); return { queued: true }; };
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = () => {};
  m._reconcileTickets = () => {};
  m._advanceSeat = () => null;
  m._writeTicketCost = () => {};
  m._retireReviewSeatsFor = () => [];
  // Seats the session the way create() does, so the deferred spec dispatch can
  // resolve the fresh seat. Its cwd is whatever _spawnTicketSeat computed, which
  // is the tree — asserting on it is how "spawned INTO the tree" is measured.
  m.create = async (name, type, cwd) => { created.push({ name, cwd }); seat(name, cwd); };
  // Stubbed for the reason every loop fixture stubs it: the real one arms a 5s
  // SIGKILL against this fixture's fake `pid: 1`, which is init. The STATE it
  // leaves — record kept, `archivedAt` set — is what the subjects read.
  m.archive = async (name) => { archived.push(name); persistence.setArchived(name, true); };
  m.kill = async (name) => { killed.push(name); persistence.remove(name); m.sessions.delete(name); };
  return {
    m, team, tstore, persistence, injected, gated, logs, archived, killed, created, seat, deps,
    setUiSettings: (v) => { uiSettings = v; },
    one: (id = 't1') => tstore.load(team.root).find((t) => t.id === id),
  };
}

// The board a rework lands on: the hand has closed, the loop verified, the ticket
// is `done` at `loopStep: 'review'` and pinned to a seat holding a real tree.
//
// `tok`/`ephemeral`/`model` are the three inputs the gate reads; `standing`
// drops the persistence record's `ephemeral` flag, which is what a lead's
// own long-lived seat looks like.
function ready(f, world, { tok = OVER, model = null, standing = false, noCtx = false, noTree = false } = {}) {
  f.seat('lead', world.repo);
  f.persistence.upsert({ name: 'lead', ephemeral: false });
  f.seat('team-hand-1', world.treePath, noCtx ? null : { tok, pct: 50, size: 1000000, ...(model ? { model } : {}) });
  f.persistence.upsert({
    name: 'team-hand-1',
    ...(standing ? { ephemeral: false } : { ephemeral: true }),
    worktree: { path: world.treePath, branch: 't1-work', main: world.repo },
  });
  f.tstore.save(f.team.root, [{
    id: 't1', state: 'done', spec: 'the original spec body', assignee: 'team-hand-1', role: 'hand',
    taskDir: 'tasks/t1-fixture/SPEC.md',
    openedAt: 1, startedAt: 1, closedAt: 2, closedBy: 'team-hand-1',
    lastActivityAt: 2, loopStep: 'review',
    ...(noTree ? {} : { worktree: { path: world.treePath, branch: 't1-work', baseSha: world.baseSha } }),
  }]);
  return f.one();
}

const leadReject = (f, reason = 'the guard is inverted') =>
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: reason });

// `_spawnTicketSeat` defers everything past the synchronous record stub into a
// setImmediate and then awaits real git, so a single tick is not enough.
async function settle() {
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setTimeout(r, 5));
}

async function waitUntil(what, pred, { ms = 5000 } = {}) {
  for (let waited = 0; waited < ms; waited += 10) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (pred()) return;
  throw new Error(`waitUntil: ${what} did not happen within ${ms} ms`);
}

async function waitForFile(file, opts) {
  await waitUntil(`${file} to appear`, () => fsReal.existsSync(file), opts);
}

async function freshSeatWritten(f) {
  await waitUntil(`a write to ${FRESH}`, () => f.gated.some((g) => g.target === FRESH));
  await settle();
}

const FRESH = 'team-hand-1-r2';

test('mkFixture injects every dep team-tickets.js reads', () => {
  const repo = real(mkTmpRoot('clodex-t827-repo-'));
  const f = mkFixture({ home: mkTmpRoot('clodex-t827-home-'), userData: mkTmpRoot('clodex-t827-ud-'), repo, treePath: `${repo}-wt` });
  assertTicketDepsCovered(assert, f.deps, {
    optional: ['getWorkRoot', 'recheckWorkRoot', 'seatFolderSplit', 'ticketSuiteTimeoutMs', 'getPluginBundles', 'teamOf', 'teamOfSeat', 'teamsOfCwd', 'bindSeat', 'unbindSeat', 'rosterOf', 'pruneStaleRows', 'resolveSystemPromptFile', 'gatherTeam',
      'createTeam', 'kitCatalog', 'resolveKit', 'setLead', 'teamsDir', 'listTeams', 'loadManifest',
      'refreshAppMenu', 'getSandboxManager', 'getPeerManager', 'fetch'],
  });
});

// ── (a) the lead's reject, seat past the threshold ─────────────────────────

test("a lead reject at 200k archives the heavy seat and spawns a fresh one on the SAME branch and tree", async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  const t0 = ready(f, world, { tok: OVER });
  assert.strictEqual(t0.assignee, 'team-hand-1', 'ENTER: the ticket is pinned to the heavy seat');
  assert.ok(OVER >= CTX_REMINDER_NUDGE_TOKENS,
    `ENTER: ${OVER} is past the shipped nudge threshold — otherwise this subject measures the under-threshold arm`);

  leadReject(f);
  await freshSeatWritten(f);

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reject landed and reopened the ticket');
  assert.strictEqual(t.assignee, FRESH, 'the ticket is re-pinned to the fresh seat');
  assert.strictEqual(t.role, 'hand', 'and still filed under the role, so the resolver and the rollup still see it');
  assert.deepStrictEqual(f.archived, ['team-hand-1'],
    'the heavy seat was ARCHIVED — the tree it is sitting in must survive');
  assert.deepStrictEqual(f.killed, [],
    'and never killed or destroyed: kill removes the record and destroy removes the TREE, '
    + 'which is the only thing the previous round left behind');
  const rec = f.persistence.get('team-hand-1');
  assert.ok(rec, 'the archived seat keeps its persistence record, so the operator can unarchive it');
  assert.ok(typeof rec.archivedAt === 'number' && rec.archivedAt > 0, 'and the record says archived');

  // The tree identity, read off the BOARD rather than off the spawn's arguments:
  // a re-created tree would have taken a fresh path from createWorktree's
  // numeric disambiguation and overwritten this.
  assert.strictEqual(t.worktree.path, world.treePath, 'the ticket still names the SAME worktree path');
  assert.strictEqual(t.worktree.branch, 't1-work', 'on the same branch');
  assert.strictEqual(t.worktree.baseSha, world.baseSha,
    'and keeps its fork point — losing it silently disables the loop (loopEligible reads branch && baseSha)');
  // The fresh name has to decompose back to the role, or the seat resolves to NO
  // role and replay, reconcile, the role badge and the cost rollup's role arm all
  // stop seeing it. `_reworkSeatName`'s `-r<N>` and `matchSeatRole`'s `/-r\d+$/`
  // strip are two halves of one convention that nothing else pins — every other
  // subject here resolves the fresh seat by exact name, so a rename of either
  // side would keep this whole file green.
  assert.strictEqual(matchSeatRole(f.team, FRESH), 'hand',
    'the fresh seat name still decomposes to its role');
  const spawn = f.created.find((c) => c.name === FRESH);
  assert.ok(spawn, 'the fresh seat was really spawned, not merely pinned');
  assert.strictEqual(real(spawn.cwd), world.treePath, 'INTO the existing tree');
  // The commit the previous seat left is still there: a reset or a re-create
  // would have taken the branch back to the fork point.
  assert.ok(fsReal.existsSync(pathReal.join(world.treePath, 'work.txt')),
    "the previous seat's committed work is still in the tree — the reuse arm neither recreated nor reset it");
});

test("the fresh seat's first write opens with the rework prefix, ahead of the spec", async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });

  leadReject(f, 'the retry bound is still off by one');
  await freshSeatWritten(f);

  const to = f.gated.filter((g) => g.target === FRESH);
  assert.strictEqual(to.length, 1,
    'exactly ONE write reaches the fresh seat: a second write into a booting CLI destroys the first one\'s draft');
  const body = to[0].body;
  assert.ok(body.startsWith('REWORK on a FRESH seat: the previous seat (team-hand-1) was replaced at ~200k tokens.'),
    `the body OPENS with the replacement notice, before anything else — got: ${body.slice(0, 120)}`);
  assert.match(body, /Your branch t1-work at [0-9a-f]{7,40} carries its commits/,
    'and names the branch and the HEAD sha the commits are at');
  assert.ok(body.includes(`git log --oneline ${world.baseSha}..HEAD`),
    'with the log range anchored on the recorded fork point, not a guess');
  assert.match(body, /JOURNAL\.md in your tree before touching anything/,
    'and points at the journal, which is the whole substitute for the discarded transcript');
  // The follow-up path replaces a seat that is working the rework RIGHT NOW and
  // SIGTERMs it mid-turn, so "your branch carries its commits" is true of the
  // commits and silent about whatever was still in the tree unstaged.
  assert.match(body, /git status/,
    'and at `git status`, because a replaced seat can leave uncommitted edits the commit list never shows');
  assert.match(body, /the retry bound is still off by one/, 'the must-fixes themselves ride the same write');
  assert.match(body, /the original spec body/, 'as does the spec, so the fresh seat needs no second dispatch');
  assert.ok(body.indexOf('REWORK on a FRESH seat') < body.indexOf('the retry bound is still off by one'),
    'prefix BEFORE must-fixes');
  assert.ok(body.includes(`WORK IN: ${world.treePath}`),
    'and the WORK IN: line rides it, so the fresh seat knows where the branch is checked out');

  assert.deepStrictEqual(f.gated.filter((g) => g.target === 'team-hand-1'), [],
    'the ARCHIVED seat is told nothing: it is being retired, and a rework written into it is a rework nobody reads');
});

test("the lead's reply and the log name both seats, so the lead can see where the ticket went", async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });

  leadReject(f);
  await settle();

  const reply = f.injected.find((x) => x.includes('reopened (rework)'));
  assert.ok(reply, 'ENTER: the reject replied at all');
  assert.match(reply, /seat team-hand-1 replaced by team-hand-1-r2/, 'the reply names the seat that went and the one that came');
  assert.match(reply, /context ~200k, past the 150k compact threshold/, 'with the number and the line it crossed');
  assert.match(reply, /same branch and tree/, 'and says the work was not lost, which is the lead\'s first question');
  const line = f.logs.find((l) => l.msg && l.msg.startsWith('task reject t1'));
  assert.ok(line && line.msg.includes('replaced by team-hand-1-r2'),
    'the log carries the same sentence — a reply and a log that disagree about the holder is the drift this renderer exists to prevent');
});

test('the replacement is stamped on the ticket, so a later reader can see the round changed hands', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });

  leadReject(f);
  await settle();

  const stamps = f.one().seatReplacements;
  assert.ok(Array.isArray(stamps) && stamps.length === 1, 'one stamp for one replacement');
  assert.strictEqual(stamps[0].prev, 'team-hand-1');
  assert.strictEqual(stamps[0].next, FRESH);
  assert.strictEqual(stamps[0].tokens, OVER, 'the measurement that drove it, not a re-derivation');
  assert.strictEqual(typeof stamps[0].at, 'number', 'and when');
});

// ── the rollup still bills the seat that spent the money ───────────────────
//
// A replacement moves the pin to the fresh seat, and the fresh seat's record is
// minted for this ticket — so every falsifier `_costSeatFor` owns is satisfied
// and the row publishes `attribution: 'seat'`, the value consumers are told is
// EXACT, off a ledger that starts at the replacement. The spend it omits is the
// 200k+ seat this whole ticket exists to retire, which makes the error perverse
// in the operator's direction: the tickets that cost the most report the least.
// Driven through the real reject rather than a hand-written stamp, so the ticket
// under measurement is the one the gate actually produces.

const REPLACED_LEDGER = {
  version: 1,
  sessions: {
    'sess-heavy': { cost: 40, requests: 170, turns: 14, refusals: 0, inputTokens: 200, outputTokens: 100, cacheReadTokens: 9000, cacheWriteTokens: 0 },
    'sess-fresh': { cost: 2, requests: 12, turns: 2, refusals: 0, inputTokens: 20, outputTokens: 10, cacheReadTokens: 900, cacheWriteTokens: 0 },
  },
};

test('COST.json for a replaced ticket bills BOTH seats, not just the one that finished it', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  fsReal.writeFileSync(pathReal.join(world.userData, 'wire-totals.json'), JSON.stringify(REPLACED_LEDGER));
  ready(f, world, { tok: OVER });
  f.persistence.upsert({ name: 'team-hand-1', sessionId: 'sess-heavy' });

  leadReject(f);
  await settle();
  assert.strictEqual(f.one().assignee, FRESH, 'ENTER: the replacement happened, so there are two seats to bill');
  f.persistence.upsert({ name: FRESH, sessionId: 'sess-fresh' });

  // The real rollup, which mkFixture stubs out for every other subject here.
  delete f.m._writeTicketCost;
  const closed = { ...f.one(), state: 'done', closedAt: 5, closedBy: FRESH };
  const file = pathReal.join(projectDirFor(world.home, world.repo), 'tasks', 't1-fixture', 'COST.json');
  f.m._writeTicketCost(f.team, closed);
  await waitForFile(file);

  assert.ok(fsReal.existsSync(file), `ENTER: the rollup landed at ${file}`);
  const rec = JSON.parse(fsReal.readFileSync(file, 'utf8'));
  assert.strictEqual(rec.seat, FRESH, 'the row names the seat that closed it, which is the joinable one');
  assert.deepStrictEqual(rec.sessions.ids.slice().sort(), ['sess-fresh', 'sess-heavy'],
    'and sums BOTH seats — seatReplacements[].prev names the archived one and archive() keeps its record readable');
  assert.strictEqual(rec.usd, 42,
    'the ticket really cost 42, not the 2 the fresh seat spent: an under-count stamped `seat` poisons every rollup that sums it');
  assert.strictEqual(rec.sessions.attribution, 'seat',
    'still exact — both records were minted for THIS ticket, so the window summed is the ticket\'s');
  assert.strictEqual(rec.sessions.known, 2, 'with both session ledgers actually found, not one found and one silently absent');
});

test('a replaced ticket whose archived seat record is GONE declares unknown rather than under-counting', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  fsReal.writeFileSync(pathReal.join(world.userData, 'wire-totals.json'), JSON.stringify(REPLACED_LEDGER));
  ready(f, world, { tok: OVER });
  f.persistence.upsert({ name: 'team-hand-1', sessionId: 'sess-heavy' });

  leadReject(f);
  await settle();
  f.persistence.upsert({ name: FRESH, sessionId: 'sess-fresh' });
  // An operator deleting the archived row, or a restart that swept it: the prior
  // spend is now unreadable, and the fresh seat's ledger alone is a FLOOR.
  f.persistence.remove('team-hand-1');

  delete f.m._writeTicketCost;
  const file = pathReal.join(projectDirFor(world.home, world.repo), 'tasks', 't1-fixture', 'COST.json');
  f.m._writeTicketCost(f.team, { ...f.one(), state: 'done', closedAt: 5, closedBy: FRESH });
  await waitForFile(file);

  const rec = JSON.parse(fsReal.readFileSync(file, 'utf8'));
  assert.strictEqual(rec.sessions.attribution, 'unknown',
    'the gap is declared: one unknown row is cheap, a confident 2 against a 42 ticket is not');
  assert.strictEqual(rec.usd, null, 'and no number is published beside it');
  assert.strictEqual(rec.seat, FRESH, 'the NAME survives, so the row is still joinable back to the seat');
});

// ── (b)(c)(d) the three arms that must NOT replace ─────────────────────────

for (const arm of [
  {
    what: 'a seat under the threshold',
    opts: { tok: UNDER },
    why: 'a seat with room left is cheaper to keep than to re-brief',
  },
  {
    what: 'a seat that has never reported a context size',
    opts: { noCtx: true },
    why: 'unknown is not heavy — a codex seat and one that has not taken a turn both look like this',
  },
  {
    what: 'a STANDING seat at 200k',
    opts: { tok: OVER, standing: true },
    why: "a standing seat is the operator's own long-lived session, not the loop's to archive",
  },
  {
    what: 'a ticket with no worktree at 200k',
    opts: { tok: OVER, noTree: true },
    why: 'the prefix promises commits on a branch, and a spawn seat has neither — '
      + 'its work is UNCOMMITTED in the shared checkout and replacing it would discard exactly that',
  },
]) {
  test(`${arm.what} keeps the rework: ${arm.why}`, async () => {
    const world = mkWorld();
    const f = mkFixture(world);
    ready(f, world, arm.opts);

    leadReject(f, 'the guard is inverted');
    await settle();

    const t = f.one();
    assert.strictEqual(t.state, 'open', 'ENTER: the reject landed — otherwise this passes by having done nothing');
    assert.strictEqual(t.assignee, 'team-hand-1', 'the ticket stays pinned to the seat that has it');
    assert.deepStrictEqual(f.archived, [], 'nothing was archived');
    assert.deepStrictEqual(f.created, [], 'and no fresh seat was spawned');
    assert.strictEqual(t.seatReplacements, undefined, 'no replacement stamp');
    const to = f.gated.filter((g) => g.target === 'team-hand-1');
    assert.strictEqual(to.length, 1, 'the rework went to the existing seat, once');
    assert.ok(!to[0].body.startsWith('REWORK on a FRESH seat'),
      'and it is an ordinary rejection, with no replacement notice in front of it');
    assert.match(to[0].body, /the guard is inverted/, 'carrying the must-fixes');
    const reply = f.injected.find((x) => x.includes('reopened (rework)'));
    assert.ok(reply && !reply.includes('replaced by'), 'and the reply claims no replacement');
  });
}

test('a stream seat at 200k whose conversation was reset keeps the rework', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });
  const s = f.m.sessions.get('team-hand-1');
  s.streamCodec = { decode: () => ({ kind: 'reset', newConversationId: 'c2' }) };
  f.m._onStreamEvent(s, { line: '{}' }, () => {}, () => {});
  assert.strictEqual(s.ctxInfo, null, 'ENTER: the reset cleared the pre-clear size');

  leadReject(f, 'the guard is inverted');
  await settle();

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reject landed');
  assert.strictEqual(t.assignee, 'team-hand-1');
  assert.deepStrictEqual(f.archived, []);
  assert.deepStrictEqual(f.created, []);
});

// ── an operator-lowered threshold governs this gate too ────────────────────

test('an operator threshold below the shipped one replaces a seat the default would have kept', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: UNDER });
  assert.ok(UNDER < CTX_REMINDER_NUDGE_TOKENS,
    'ENTER: this seat is UNDER the shipped threshold, so only the override can move it');
  f.setUiSettings({ ctxReminderThresholds: { default: { nudge: 80_000, escalate: 120_000 } } });

  leadReject(f);
  await settle();

  assert.strictEqual(f.one().assignee, FRESH,
    'the gate reads the operator override at decision time, exactly as the ctx watcher does — '
    + 'a memoized threshold would ignore an edit until a restart');
  assert.match(f.injected.find((x) => x.includes('reopened (rework)')), /past the 80k compact threshold/,
    'and reports the threshold that actually applied, not the shipped one');
});

test('a Haiku 5.5 seat at 90k is replaced on rework: its row nudges at 75k, under the 150k default', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: 90_000, model: 'claude-haiku-5-5[1m]' });

  leadReject(f);
  await settle();

  assert.strictEqual(f.one().assignee, FRESH, 'the ticket moved to a fresh seat');
  assert.deepStrictEqual(f.archived, ['team-hand-1'], 'and the heavy Haiku seat was archived');
});

test('a Fable 5.1 seat at 180k keeps its rework: its row nudges at 200k, over the 150k default', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: 180_000, model: 'claude-fable-5-1[1m]' });

  leadReject(f);
  await settle();

  const t = f.one();
  assert.strictEqual(t.state, 'open', 'ENTER: the reject landed');
  assert.strictEqual(t.assignee, 'team-hand-1', 'the ticket stays on the seat that has it');
  assert.deepStrictEqual(f.archived, [], 'nothing was archived');
  assert.deepStrictEqual(f.created, [], 'and no fresh seat was spawned');
});

// ── (e) the loop's reject path ─────────────────────────────────────────────

test("the loop's reject replaces a heavy seat the same way the lead's does", async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });

  const r = f.m._rejectTicketFromLoop(f.team, 't1', 'SUITE RED: three failures in widget.test.js');
  await freshSeatWritten(f);

  assert.strictEqual(r.ok, true, 'ENTER: the loop reject succeeded');
  assert.strictEqual(r.seat, FRESH, 'and reports the seat the rework actually reached, not the one it found');
  assert.strictEqual(f.one().assignee, FRESH, 'the ticket is re-pinned to the fresh seat');
  assert.deepStrictEqual(f.archived, ['team-hand-1'], 'the heavy seat was archived');
  const to = f.gated.filter((g) => g.target === FRESH);
  assert.strictEqual(to.length, 1, 'one write, carrying both the prefix and the spec');
  assert.ok(to[0].body.startsWith('REWORK on a FRESH seat'), 'with the replacement notice first');
  assert.match(to[0].body, /SUITE RED: three failures in widget\.test\.js/, 'and the loop\'s reason inside it');
  const line = f.logs.find((l) => l.msg && l.msg.includes('rejected by the loop'));
  assert.ok(line && line.msg.includes('replaced by team-hand-1-r2'),
    'the loop logs the same replacement sentence the lead\'s reply carries');
  const toLead = f.gated.find((g) => g.target === 'lead' && g.body.includes('REJECTED by the loop'));
  assert.ok(toLead, 'ENTER: the lead was notified at all');
  assert.match(toLead.body, /sent back to team-hand-1-r2 for rework \(round 1\) — seat team-hand-1 replaced by/,
    'and the notice names the FRESH seat as the holder — naming the archived one would send the lead to a dead row');
});

test('a replacement seat that fails to spawn is not reported as reached', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: OVER });
  f.m.create = async () => { throw new Error('boom'); };

  const r = f.m._rejectTicketFromLoop(f.team, 't1', 'SUITE RED: three failures in widget.test.js', { notifyLead: true });
  await waitUntil('the spawn failure to reach the lead', () => f.injected.some((t) => /boom/.test(t)));

  assert.strictEqual(r.ok, true, 'ENTER: the loop reject succeeded');
  const toLead = f.gated.filter((g) => g.target === 'lead');
  assert.ok(toLead.some((g) => g.body.includes('REJECTED by the loop')), 'ENTER: the lead was notified');
  assert.ok(!toLead.some((g) => g.body.includes('The rework reached the seat')),
    `no lead delivery claims the rework reached a seat that never spawned: ${JSON.stringify(toLead)}`);
  assert.ok(f.injected.some((t) => /boom/.test(t)), `the spawn failure reaches the lead: ${JSON.stringify(f.injected)}`);
});

// ── a follow-up must-fix is new work too ───────────────────────────────────

test('a follow-up must-fix onto a heavy seat replaces it, exactly as a reopen does', async () => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: UNDER });

  leadReject(f, 'round one: the guard is inverted');
  await settle();
  assert.strictEqual(f.one().assignee, 'team-hand-1',
    'ENTER: the first reject kept the seat, so the ticket is open for rework on the seat under test');

  // The seat has been working the round and is now heavy — the state hand-825
  // was in when its SECOND round of must-fixes arrived.
  f.m.sessions.get('team-hand-1').ctxInfo = { tok: OVER, pct: 60, size: 1000000 };
  leadReject(f, 'and the empty case is still wrong');
  await freshSeatWritten(f);

  assert.match(f.injected.join('\n'), /already open for rework/, 'ENTER: the follow-up arm was taken, not a second reopen');
  assert.strictEqual(f.one().assignee, FRESH, 'the follow-up went to a fresh seat');
  assert.deepStrictEqual(f.archived, ['team-hand-1'], 'and the heavy one was archived');
  const to = f.gated.filter((g) => g.target === FRESH);
  assert.strictEqual(to.length, 1, 'one write');
  assert.ok(to[0].body.startsWith('REWORK on a FRESH seat'), 'opening with the replacement notice');
  assert.match(to[0].body, /and the empty case is still wrong/, 'and carrying the new must-fixes');
  assert.strictEqual(f.one().reworkRound, 1,
    'the follow-up still opens no round: replacing the seat is about WHO holds the work, not about how many times it was sent back');
});

// ── the merged-nudge backstop is not spent by round 1 ──────────────────────
//
// `_sweepMergedUnaccepted` gates on `mergedNudgedAt` being absent, so a stamp
// left on the record by round 1 silences the backstop for every later round —
// and the later rounds are where an unaccepted merge is most likely, because the
// lead has already moved on once.

for (const arm of [
  { what: "the lead's reject", run: (f) => leadReject(f, 'the guard is inverted') },
  { what: "the loop's reject", run: (f) => f.m._rejectTicketFromLoop(f.team, 't1', 'SUITE RED') },
]) {
  test(`${arm.what} clears the merged-nudge stamp, so a later round is nudged again`, async () => {
    const world = mkWorld();
    const f = mkFixture(world);
    ready(f, world, { tok: UNDER });
    const board = f.tstore.load(f.team.root);
    board[0].mergedAt = Date.now() - (60 * 60 * 1000);
    board[0].mergedNudgedAt = Date.now() - (30 * 60 * 1000);
    f.tstore.save(f.team.root, board);
    assert.strictEqual(typeof f.one().mergedNudgedAt, 'number',
      'ENTER: round 1 has already spent its nudge — the state that silenced every later round');

    arm.run(f);
    await settle();

    assert.strictEqual(f.one().mergedNudgedAt, undefined,
      'the reopen clears it with the accept stamps beside it: the stamp describes the round this reject just ended');

    // And the sweep really does fire again, rather than the field merely being
    // absent: the gate is what the deletion exists to re-open.
    const t2 = f.tstore.load(f.team.root);
    t2[0].state = 'done';
    t2[0].mergedAt = Date.now() - (60 * 60 * 1000);
    t2[0].acceptedBy = 'lead';
    f.tstore.save(f.team.root, t2);
    f.gated.length = 0;
    f.m._sweepMergedUnaccepted(f.team, f.tstore.load(f.team.root), Date.now());
    const nudge = f.gated.find((g) => g.target === 'lead' && g.body.includes('merged'));
    assert.ok(nudge && nudge.body.includes('not accepted'),
      'round 2 gets its own nudge — with the stamp left behind this sweep would have skipped the ticket silently');
  });
}

const HAND = 'team-hand-1';
const accept = (f) => f.m._saveRoundVerdict(f.team, 't1', 'reviewer', { verdict: 'ACCEPT', mustFix: null, mustFixHeader: false });
const patch = (f, fields) => {
  const all = f.tstore.load(f.team.root);
  Object.assign(all.find((t) => t.id === 't1'), fields);
  f.tstore.save(f.team.root, all);
};
const warmth = (f, state) => {
  f.m._proxyPoller = { snapshot: () => (state ? { linked: true, ts: Date.now(), warmth: { state, remaining_s: 600 } } : null) };
};
const retires = (f) => (f.one().events || []).filter((e) => e.kind === 'seat-retired').map(({ at, ...e }) => e);
const treeKept = (f, world) => {
  assert.deepStrictEqual(f.killed, [], 'never killed or destroyed');
  assert.deepStrictEqual(f.persistence.get(HAND).worktree, { path: world.treePath, branch: 't1-work', main: world.repo },
    'the seat record still names its tree, which the teardown after the merge reads');
  const head = execFileSync('git', ['-C', world.treePath, 'rev-parse', 't1-work'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  assert.strictEqual(head, world.head, 'tree and branch are as the hand left them');
};
const readyIdle = (opts) => {
  const world = mkWorld();
  const f = mkFixture(world);
  ready(f, world, { tok: UNDER, ...opts });
  return { world, f };
};

test('a review ACCEPT retires the hand at once and keeps its tree and branch', () => {
  const { world, f } = readyIdle();
  accept(f);
  assert.strictEqual(f.one().verdict, 'ACCEPT', 'ENTER: the verdict landed');
  assert.deepStrictEqual(f.archived, [HAND]);
  assert.deepStrictEqual(retires(f), [{ kind: 'seat-retired', by: 'ticket-loop', seat: HAND, why: 'accepted' }]);
  treeKept(f, world);
});

test('a REWORK verdict retires nobody', () => {
  const { f } = readyIdle();
  f.m._saveRoundVerdict(f.team, 't1', 'reviewer', { verdict: 'REWORK', mustFix: '1. x', mustFixHeader: true });
  assert.strictEqual(f.one().verdict, 'REWORK', 'ENTER: the verdict landed');
  assert.deepStrictEqual(f.archived, []);
});

test('an ACCEPT that lands mid-turn retires the hand when that turn ends, not before', () => {
  const { f } = readyIdle();
  f.m._activity = { lastEventTs: () => null };
  f.m._maybeFlushInjectQueue = () => {};
  f.m._drainPendingAtIdle = () => {};
  f.m.sessions.get(HAND).activityState = 'thinking';
  accept(f);
  assert.deepStrictEqual(f.archived, [], 'the turn is not cut off');
  f.m._sweepFinishedHands(f.team, Date.now());
  assert.deepStrictEqual(f.archived, [], 'nor by the sweep');
  f.m._emitActivity(HAND, 'idle', false);
  assert.deepStrictEqual(f.archived, [], 'a mid-turn idle is not a turn end');
  f.m._emitActivity(HAND, 'idle', true);
  assert.deepStrictEqual(f.archived, [HAND]);
});

test('a turn end after the accepted ticket was sent back retires nobody', () => {
  const { f } = readyIdle();
  f.m.sessions.get(HAND).activityState = 'thinking';
  accept(f);
  assert.ok(f.m.sessions.get(HAND)._retireAtTurnEnd, 'ENTER: the retire is pending');
  leadReject(f);
  assert.strictEqual(f.one().state, 'open', 'ENTER: reopened');
  f.m.sessions.get(HAND).activityState = 'idle';
  f.m._retireHandAtTurnEnd(f.m.sessions.get(HAND));
  assert.deepStrictEqual(f.archived, []);
});

test('the sweep retires an accepted hand whose turn end was missed, once it has been quiet a minute', () => {
  const { f } = readyIdle();
  patch(f, { verdict: 'ACCEPT', loopStep: null });
  const now = Date.now();
  f.m.sessions.get(HAND).activityTs = now - 59_000;
  f.m._sweepFinishedHands(f.team, now);
  assert.deepStrictEqual(f.archived, []);
  f.m._sweepFinishedHands(f.team, now + 1_000);
  assert.deepStrictEqual(f.archived, [HAND]);
});

test('a ticket closed on the board with a leftover ACCEPT keeps its hand', () => {
  const { f } = readyIdle();
  patch(f, { verdict: 'ACCEPT', loopStep: null, closedBy: 'viewer' });
  const now = Date.now();
  f.m.sessions.get(HAND).activityTs = now - 61_000;
  f.m._sweepFinishedHands(f.team, now);
  assert.deepStrictEqual(f.archived, []);
});

for (const step of ['verify', 'review']) {
  test(`a hand gone cold in ${step} is retired by the ticket sweep and keeps its tree and branch`, async () => {
    const { world, f } = readyIdle();
    patch(f, { loopStep: step });
    f.m._resumeOrphanedVerify = () => {};
    warmth(f, 'cold');
    await f.m._sweepTickets();
    assert.deepStrictEqual(f.archived, [HAND]);
    assert.deepStrictEqual(retires(f), [{ kind: 'seat-retired', by: 'ticket-loop', seat: HAND, why: `cold in ${step}` }]);
    treeKept(f, world);
  });
}

const COLD_KEEPS = [
  { what: 'a warm hand', warm: 'warm' },
  { what: 'a hand whose cache state is unknown', warm: null },
  { what: 'a cold hand mid-turn', session: { activityState: 'thinking' } },
  { what: 'a codex hand', session: { agentType: 'codex' } },
  { what: 'a hand whose ticket is held for it to fix', ticket: { verifyHold: { step: 'verify: commits-on-branch', recovery: 'hand' } } },
  { what: 'a hand whose ticket verdict is in from an earlier round but is back in verify', warm: 'warm', ticket: { loopStep: 'verify', verdict: 'ACCEPT' } },
  { what: 'a hand still working its ticket', ticket: { state: 'open', loopStep: null } },
  { what: 'a hand on a rework that was accepted before', ticket: { state: 'open', loopStep: null, verdict: 'ACCEPT' } },
  { what: 'a standing assignee', standing: true },
  { what: 'a seat whose own tree is another branch', record: { worktree: { path: '/elsewhere', branch: 'other' } } },
  { what: 'the lead', ticket: { assignee: 'lead' } },
];
for (const row of COLD_KEEPS) {
  test(`the sweep keeps ${row.what}`, () => {
    const { f } = readyIdle({ standing: !!row.standing });
    warmth(f, 'warm' in row ? row.warm : 'cold');
    if (row.session) Object.assign(f.m.sessions.get(HAND), row.session);
    if (row.ticket) patch(f, row.ticket);
    if (row.record) f.persistence.upsert({ name: HAND, ...row.record });
    f.persistence.upsert({ name: 'lead', ephemeral: row.what === 'the lead', worktree: { path: '/x', branch: 't1-work' } });
    f.m._sweepFinishedHands(f.team, Date.now());
    assert.deepStrictEqual(f.archived, []);
  });
}

test('a hand whose ticket is only waiting on the box is retired when cold', () => {
  const { f } = readyIdle();
  patch(f, { loopStep: 'verify', verifyHold: { step: 'verify: box', recovery: 'box' } });
  warmth(f, 'cold');
  f.m._sweepFinishedHands(f.team, Date.now());
  assert.deepStrictEqual(f.archived, [HAND]);
});

test('a standing assignee, and a hand holding another open ticket, survive an ACCEPT', () => {
  const a = readyIdle({ standing: true }).f;
  accept(a);
  assert.strictEqual(a.one().verdict, 'ACCEPT', 'ENTER: the verdict landed');
  assert.deepStrictEqual(a.archived, []);
  const b = readyIdle().f;
  b.tstore.save(b.team.root, [...b.tstore.load(b.team.root),
    { id: 't2', state: 'open', spec: 'next', assignee: HAND, role: 'hand', openedAt: 3, startedAt: 3, lastActivityAt: 3 }]);
  accept(b);
  assert.strictEqual(b.one().verdict, 'ACCEPT', 'ENTER: the verdict landed');
  assert.deepStrictEqual(b.archived, []);
});

const REJECTS = [
  { how: "the lead's reject", run: (f) => leadReject(f, 'the guard is inverted') },
  { how: "the loop's reject", run: (f) => {
    const r = f.m._rejectTicketFromLoop(f.team, 't1', 'the guard is inverted', { cause: 'review REWORK' });
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.seat, FRESH);
  } },
];
const RETIRES = [
  { when: 'accepted', run: (f) => accept(f) },
  { when: 'cold in review', run: (f) => { warmth(f, 'cold'); f.m._sweepFinishedHands(f.team, Date.now()); } },
];
for (const rt of RETIRES) {
  for (const rj of REJECTS) {
    for (const exited of [true, false]) {
      test(`${rj.how} after a retire (${rt.when}, process ${exited ? 'gone' : 'still exiting'}) starts a fresh hand on the same tree with the must-fixes`, async () => {
        const { world, f } = readyIdle();
        const stub = f.m.archive;
        f.m.archive = async (name) => {
          const done = stub(name);
          if (exited) f.m.sessions.delete(name); else f.m.sessions.get(name)._archived = true;
          return done;
        };
        rt.run(f);
        assert.deepStrictEqual(f.archived, [HAND], 'ENTER: the hand was retired');
        rj.run(f);
        await freshSeatWritten(f);
        const t = f.one();
        assert.strictEqual(t.state, 'open');
        assert.strictEqual(t.assignee, FRESH);
        assert.deepStrictEqual({ path: t.worktree.path, branch: t.worktree.branch, baseSha: t.worktree.baseSha },
          { path: world.treePath, branch: 't1-work', baseSha: world.baseSha });
        assert.deepStrictEqual(f.created.map((c) => [c.name, real(c.cwd)]), [[FRESH, world.treePath]]);
        const said = f.gated.filter((g) => g.target === FRESH).map((g) => g.body).join('\n');
        assert.match(said, /previous seat \(team-hand-1\) was retired\./);
        assert.match(said, /the guard is inverted/, 'the must-fixes');
        assert.match(said, /the original spec body/, 'the spec replay');
        assert.ok(said.includes(`WORK IN: ${world.treePath}`), 'the WORK IN line');
        assert.deepStrictEqual(f.gated.filter((g) => g.target === HAND), [], 'nothing was sent to the retired seat');
        assert.strictEqual(t.seatReplacements.length, 1);
        assert.strictEqual(t.seatReplacements[0].prev, HAND);
      });
    }
  }
}

test('a follow-up must-fix onto a rework whose hand is gone starts a fresh hand', async () => {
  const { f } = readyIdle();
  patch(f, { state: 'open', loopStep: null, closedAt: null, reworkRound: 1 });
  f.persistence.setArchived(HAND, true);
  f.m.sessions.delete(HAND);
  leadReject(f, 'one more thing');
  await freshSeatWritten(f);
  assert.strictEqual(f.one().assignee, FRESH);
  assert.match(f.gated.filter((g) => g.target === FRESH).map((g) => g.body).join('\n'), /one more thing/);
});

const NO_FRESH = [
  { what: 'a seat not live yet but neither retired nor exited, as at boot', setup: () => {} },
  { what: 'a retired seat that is being resumed', setup: (f) => { f.persistence.setArchived(HAND, true); f.m._creating.add(HAND); } },
  { what: 'a standing seat', setup: (f) => { f.persistence.upsert({ name: HAND, ephemeral: false }); f.persistence.setArchived(HAND, true); } },
  { what: 'a retired seat whose tree is gone', setup: (f, world) => { f.persistence.setArchived(HAND, true); fsReal.rmSync(world.treePath, { recursive: true }); } },
];
for (const row of NO_FRESH) {
  test(`the loop's reject mints no fresh hand for ${row.what}`, async () => {
    const { world, f } = readyIdle();
    f.m.sessions.delete(HAND);
    row.setup(f, world);
    const r = f.m._rejectTicketFromLoop(f.team, 't1', 'x');
    assert.match(r.error, /^no live seat holds hand /);
    await settle();
    assert.deepStrictEqual(f.created, []);
    assert.strictEqual(f.one().state, 'done');
  });
}

for (const arm of [
  { what: 'accepted', why: 'accepted', ticket: { verdict: 'ACCEPT', loopStep: null } },
  { what: 'in review with a cold cache', why: 'cold in review', ticket: { loopStep: 'review' } },
]) {
  test(`a retired hand that is resumed while its ticket is ${arm.what} is not retired again`, () => {
    const { world, f } = readyIdle();
    patch(f, arm.ticket);
    warmth(f, 'cold');
    const now = Date.now();
    f.m.sessions.get(HAND).activityTs = now - 3_600_000;
    f.m._sweepFinishedHands(f.team, now);
    assert.deepStrictEqual(f.archived, [HAND], 'ENTER: the first sweep retires it');
    f.m.sessions.delete(HAND);
    f.persistence.setArchived(HAND, false);
    f.seat(HAND, world.treePath).activityTs = now - 3_600_000;
    f.m._sweepFinishedHands(f.team, now + 60_000);
    assert.deepStrictEqual(f.archived, [HAND], 'the resumed seat is left alone');
    assert.deepStrictEqual(retires(f), [{ kind: 'seat-retired', by: 'ticket-loop', seat: HAND, why: arm.why }]);
  });
}

test('an escalation names a hand that is gone and how to start a fresh one, and claims nothing about a live one', () => {
  const { f } = readyIdle();
  const say = () => {
    f.gated.length = 0;
    f.m._escalateTicket(f.team, 't1', 'merge: conflict', 'a.js', 'nothing', { recovery: 'fix it' });
    assert.deepStrictEqual(f.gated.map((g) => g.target), ['lead']);
    return f.gated[0].body.split('\n').slice(5);
  };
  const kept = 'Nothing was torn down — the worktree and the branch are exactly as they were.';
  assert.deepStrictEqual(say(), [kept, '', 'RECOVERY: fix it']);
  f.m.sessions.delete(HAND);
  f.persistence.setArchived(HAND, true);
  assert.deepStrictEqual(say(), [kept,
    'Its hand team-hand-1 is no longer live: [agent:task reject t1] <what to fix> starts a fresh one on the same branch and tree.',
    '', 'RECOVERY: fix it']);
});

test('an ACCEPT in an idle gap inside a turn waits for the turn end', () => {
  const { f } = readyIdle();
  f.m._activity = { lastEventTs: () => null };
  f.m._maybeFlushInjectQueue = () => {};
  f.m._drainPendingAtIdle = () => {};
  f.m.sessions.get(HAND).lastMainStop = null;
  accept(f);
  assert.strictEqual(f.one().verdict, 'ACCEPT', 'ENTER: the verdict landed');
  assert.deepStrictEqual(f.archived, []);
  f.m._emitActivity(HAND, 'idle', true);
  assert.deepStrictEqual(f.archived, [HAND]);
});

test('a crashed hand is replaced on a reject and its record ends archived', async () => {
  const { f } = readyIdle();
  f.m.sessions.delete(HAND);
  f.persistence.upsert({ name: HAND, exitedAt: 5 });
  assert.ok(!f.persistence.get(HAND).archivedAt, 'ENTER: exited, not archived');
  leadReject(f);
  await freshSeatWritten(f);
  assert.strictEqual(f.one().assignee, FRESH);
  assert.ok(f.persistence.get(HAND).archivedAt > 0);
});

test('a fresh hand whose spawn fails holds no cap slot', async () => {
  const { f } = readyIdle();
  f.m.sessions.delete(HAND);
  f.persistence.setArchived(HAND, true);
  f.m.create = async () => { throw new Error('no pty'); };
  leadReject(f);
  assert.strictEqual(f.m._liveHandCount(f.team), 1, 'ENTER: counted while it spawns');
  await waitUntil('the spawn failure reply', () => f.injected.some((l) => /failed to spawn \(no pty\)/.test(l)));
  assert.strictEqual(f.m._liveHandCount(f.team), 0);
});
