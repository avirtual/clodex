'use strict';
// Run: node --test test/ticket-reminder-binding.test.js
//
// t395 — a reminder bound to a ticket (`[agent:remind for t42 in 40m]`) is
// cancelled when that ticket reaches a TERMINAL close, and is left armed by
// everything else.
//
// WHY THE ASSERTIONS ARE SHAPED THE WAY THEY ARE. Almost every claim here is an
// absence — "the reminder is gone", "no reminder was touched" — and an absence
// is TRUE of a store that never held the record at all. An `add` that silently
// failed to bind (the exact defect this ticket exists to prevent) would make the
// whole file pass while measuring nothing. So every subject asserts the ENTER
// state first: the record EXISTS and carries `ticket: '<id>'` immediately before
// the close runs. Those are not ceremony — they are the only thing standing
// between this file and a green suite over a feature that does not work.
//
// The survival subjects assert presence AND that the reminder is still SCHEDULED
// (nextFireAt unchanged, timer still armed), not merely that no error was
// thrown: a reminder left in the store with its fire time nulled is cancelled in
// every sense that matters, and `assert.ok(store.get(id))` cannot see it.
//
// The store and the scheduler are REAL throughout (a temp userData dir + the
// fake clock the scheduler's own suite uses). A stubbed scheduler would prove
// only that the close path calls the function it calls, and the claim here is
// that a record actually leaves a real store.

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const osReal = require('node:os');
const { execFileSync } = require('node:child_process');

const { initStores } = require('../stores');
const { createRemindScheduler } = require('../remind-scheduler');
const { parseRemindSpec } = require('../remind-schedule');
const { createSessionManager } = require('../session-manager');
const ticketsMod = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');
const { createTeamManifest } = require('../team-manifest');
const { assertTicketDepsCovered } = require('./lib/loop-fixture-deps');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const T0 = Date.UTC(2026, 7, 14, 9, 0, 0);
const MIN = 60 * 1000;

// Same fake clock as test/remind-scheduler.test.js: `now` is a mutable epoch and
// setTimer records a due time, so "still armed" is an observable fact (a pending
// timer) rather than an inference.
function fakeClock(startMs) {
  let cur = startMs;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => cur,
    setTimer: (fn, delay) => { const h = ++seq; timers.set(h, { at: cur + delay, fn }); return h; },
    clearTimer: (h) => { timers.delete(h); },
    advance(ms) {
      const target = cur + ms;
      for (;;) {
        let next = null;
        for (const [h, t] of timers) {
          if (t.at <= target && (next === null || t.at < next.t.at)) next = { h, t };
        }
        if (!next) break;
        timers.delete(next.h);
        cur = next.t.at;
        next.t.fn();
      }
      cur = target;
    },
    pending: () => timers.size,
  };
}

// A real git repo, so the accept arms are reached through the real merge check
// rather than a stub. The distinction the rework turns on — merged vs
// not-merged vs check-could-not-run — is exactly a git fact, and a stubbed
// gitWorktree would let a subject claim to exercise the not-merged arm while
// actually taking whichever arm the stub was written to return.
function buildRepo() {
  const dir = mkTmpRoot('clodex-t395-repo-');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'master']);
  git(['config', 'user.email', 't@t.t']);
  git(['config', 'user.name', 'T']);
  fsReal.writeFileSync(pathReal.join(dir, 'base.txt'), 'base\n');
  git(['add', 'base.txt']);
  git(['commit', '-q', '-m', 'base']);
  // `landed` is an ancestor of master (merged); `pending` carries a commit
  // master does not have (genuinely not merged).
  git(['branch', 'landed']);
  git(['checkout', '-q', '-b', 'pending']);
  fsReal.writeFileSync(pathReal.join(dir, 'work.txt'), 'work\n');
  git(['add', 'work.txt']);
  git(['commit', '-q', '-m', 'work']);
  git(['checkout', '-q', 'master']);
  return dir;
}

const REPO_TEMPLATE = buildRepo();
const SEEDED_REGISTRY = mkTmpRoot('clodex-t395-');
initStores(mkTmpRoot('clodex-t395-ud-'), { log: console, registryDir: SEEDED_REGISTRY });

function mkRepo() {
  const dir = mkTmpRoot('clodex-t395-repo-');
  fsReal.cpSync(REPO_TEMPLATE, dir, { recursive: true });
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  return { dir, git };
}

// A manager wired to a REAL tickets store and a REAL remind scheduler over the
// same temp home, with a lead seat and two open tickets (t1, t2).
//
// `_reconcileTickets` / `_advanceSeat` / `_writeTicketCost` are stubbed: they are
// the cancel path's unrelated collaborators (dispatch bookkeeping and cost
// accounting), and driving them for real would pull worktrees and cost ledgers
// into a fixture whose whole subject is which reminders survive.
function mkFixture() {
  const home = mkTmpRoot('clodex-t395-');
  fsReal.cpSync(SEEDED_REGISTRY, home, { recursive: true });
  const userData = mkTmpRoot('clodex-t395-ud-');
  const repo = mkRepo();
  const repoDir = repo.dir;

  const stores = initStores(userData, { log: console, registryDir: home });
  const manifest = createTeamManifest({ fs: fsReal, clodexHome: home });
  const clock = fakeClock(T0);
  const fires = [];
  const scheduler = createRemindScheduler({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    store: stores.reminders,
    deliver: (agent, id, spec, body) => fires.push({ agent, id, spec, body }),
  });

  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root: repoDir, lead: 'lead', watchdogMs: null,
    file: pathReal.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { instantiate: 'session', brief: 'the lead' },
      hand: { instantiate: 'session', brief: 'the hand' },
    },
  };
  const mkTicket = (id) => ({
    id, state: 'open', spec: `spec for ${id}`, assignee: 'team-hand', role: 'hand',
    openedAt: T0, lastActivityAt: T0, startedAt: T0,
  });
  tstore.save(team.root, [mkTicket('t1'), mkTicket('t2')]);

  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || null,
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    // Reached for real: the two NON-terminal accept arms archive the seat rather
    // than retiring it (the work is unmerged, so the seat must stay resumable).
    // Those arms are the subject of half the rework, so this is on the live path
    // here, not fixture padding.
    setArchived: (n, archived) => {
      const e = store.find((x) => x.name === n);
      if (e) e.archivedAt = archived ? Date.now() : null;
    },
    setStripLevel: () => {},
    setAutoCompact: () => {},
  };

  const logs = [];
  const injected = [];
  const broadcasts = [];
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    getAccounts: () => ({ list: () => [{ label: 'default', configDir: '/home/u/.claude' }], configDirFor: (l) => (l === 'default' ? '/home/u/.claude' : null) }),
    getTemplates: () => ({ list: () => [] }),
    listAllTemplates: () => [],
    getRemindScheduler: () => scheduler,
    // The REAL parser, as engine.js injects it. Omitting it does not fail
    // loudly by luck — it arrived as `undefined` here first time round and every
    // arm threw a TypeError, which is the visible end of the failure mode
    // CLAUDE.md names; a subject that swallowed the throw would have measured a
    // fixture in which no reminder can ever be armed.
    parseRemindSpec,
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
    resolveTeam: (cwd) => (cwd && cwd.startsWith(repoDir) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(repoDir) ? repoDir : null),
    // t581 widened t574's audit to this file. getRemindScheduler — the one that
    // was reached-and-swallowed in the other four fixtures — was already wired
    // above, which is why every reminder subject here measures a real scheduler.
    // None of the keys below is reached by a subject here. The five manifest verbs
    // go through `loadManifest`, which reads `<home>/teams/team/team.json`; this
    // fixture never writes that file, so a subject reaching one gets `no team
    // manifest at …` and must write it first rather than read the error as a
    // broken verb.
    AGENT_NAME_RE: require('../catalogs').AGENT_NAME_RE,
    DEFAULT_WORKSPACE_ID: require('../catalogs').DEFAULT_WORKSPACE_ID,
    getUserDataPath: () => userData,
    isAlive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } },
    addRole: manifest.addRole,
    setRole: manifest.setRole,
    removeRole: manifest.removeRole,
    renameRole: manifest.renameRole,
    setTeamWatchdog: manifest.setTeamWatchdog,
    setTeamTrunk: manifest.setTeamTrunk,
  };

  const costWrites = [];
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = (channel, msg) => broadcasts.push({ channel, msg });
  m._sendToSession = () => {};
  m._gatedDeliver = () => ({ queued: true });
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = () => {};
  m._reconcileTickets = () => {};
  m._advanceSeat = () => null;
  // RECORDING, not a silencer (t483). This stub existed only to keep the real
  // COST.json hook off a fixture that has no git history — but nothing anywhere
  // asserted the hook fires, so BOTH of its production call sites (`task done`,
  // `task cancel`) were deletable with the whole suite green. The hook's own
  // body is a setImmediate inside a try/catch that early-returns on refusal, so
  // a test that does NOT stub it cannot see the call either. Recording the
  // arguments here is what makes the WIRING assertable at all.
  m._writeTicketCost = (t, ticket) => costWrites.push({ team: t && t.name, id: ticket && ticket.id, state: ticket && ticket.state });

  const seat = (name) => {
    m.sessions.set(name, {
      name, type: 'claude', agentType: 'claude', cwd: repoDir,
      pty: { pid: 1 }, activityState: 'idle',
    });
    return m.sessions.get(name);
  };
  const lead = seat('lead');
  seat('team-hand');

  const replies = [];
  const reply = (msg) => replies.push(msg);

  return {
    m, team, lead, reply, replies, tstore, scheduler, clock, fires, logs, injected, costWrites,
    repo, persistence, deps,
    store: stores.reminders,
    one: (id) => tstore.load(team.root).find((t) => t.id === id),
    setState: (id, patch) => {
      const all = tstore.load(team.root);
      const row = all.find((t) => t.id === id);
      Object.assign(row, patch);
      tstore.save(team.root, all);
    },
    // Arm through the REAL intent handler, so what these subjects create is what
    // an agent's `[agent:remind …]` line actually creates — binding validation
    // included. A record planted straight into the store would bypass the
    // existence check and could carry a binding the shipped path refuses.
    arm: (spec, body = 'body') => {
      m._handleRemindIntent(lead, spec, body);
      return stores.reminders.listForAgent('lead');
    },
    cleanup() {
      scheduler.stop();
      try { fsReal.rmSync(home, { recursive: true, force: true }); } catch {}
      try { fsReal.rmSync(userData, { recursive: true, force: true }); } catch {}
      try { fsReal.rmSync(repoDir, { recursive: true, force: true }); } catch {}
    },
  };
}

// The bound record for a ticket, or undefined. Used for the ENTER assertions.
const boundTo = (store, agent, ticketId) =>
  store.listForAgent(agent).find((r) => r.ticket === ticketId);

// ── the fixture itself ─────────────────────────────────────────────────────

test('mkFixture injects every dep team-tickets.js reads', () => {
  // t581: ten were missing, none of them reached from here — getRemindScheduler,
  // the one whose absence the other loop fixtures swallowed, was already wired.
  const f = mkFixture();
  try {
    assertTicketDepsCovered(assert, f.deps, {
      // resolveSystemPromptFile is optional in the same sense (t699): absent, the
      // reviewer preflight uses its built-in library join, which is what every
      // subject here measures. Wiring it would change what these fixtures test.
      // Left unset on purpose: every subject here runs under the SHIPPED timeout.
      // gatherTeam is optional in that same sense: it is reached only from
      // _handleTeam's gather case, which no subject in this file drives — every
      // one here is about reminder binding.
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
      optional: ['ticketSuiteTimeoutMs', 'getPluginBundles', 'teamOf', 'teamOfSeat', 'teamsOfCwd', 'bindSeat', 'unbindSeat', 'rosterOf', 'pruneStaleRows', 'resolveSystemPromptFile', 'gatherTeam',
        'createTeam', 'kitCatalog', 'resolveKit', 'setLead', 'teamsDir', 'listTeams', 'loadManifest', 'refreshAppMenu',
          'getSandboxManager', 'getPeerManager', 'fetch'],
    });
  } finally { f.cleanup(); }
});

// ── the grammar ────────────────────────────────────────────────────────────

test('the `for <id>` prefix binds, and every schedule kind still parses its own tail', () => {
  // deepStrictEqual on the WHOLE result, not a property probe: the binding must
  // not disturb the schedule fields, and a partial match would read around a
  // `delayMs` the prefix peel had eaten.
  assert.deepStrictEqual(parseRemindSpec('for t42 in 40m'),
    { ok: true, kind: 'in', delayMs: 40 * MIN, ticket: 't42' });
  assert.deepStrictEqual(parseRemindSpec('for t42 every 30m'),
    { ok: true, kind: 'every', intervalMs: 30 * MIN, ticket: 't42' });
  assert.deepStrictEqual(parseRemindSpec('for t42 at 14:30'),
    { ok: true, kind: 'at', hh: 14, mm: 30, ticket: 't42' });
  assert.deepStrictEqual(parseRemindSpec('for t42 on compact'),
    { ok: true, kind: 'oncompact', ticket: 't42' });

  // cron is the arm a SUFFIX grammar could not have handled: it counts exactly 5
  // whitespace fields, so a trailing `for t42` would make it 7 and bounce. The
  // prefix leaves the expression untouched — this is the subject that pins the
  // prefix choice as load-bearing rather than stylistic.
  const c = parseRemindSpec('for t42 cron 0 9 * * *');
  assert.strictEqual(c.ok, true, 'ENTER: a bound cron parses at all');
  assert.strictEqual(c.kind, 'cron');
  assert.strictEqual(c.ticket, 't42');
  assert.deepStrictEqual([...c.cron.hour], [9], 'the cron fields survive the peel intact');

  // An ISO `at` contains no whitespace to confuse the peel, and must round-trip.
  assert.deepStrictEqual(parseRemindSpec('for t7 at 2026-08-14T10:00:00Z'),
    { ok: true, kind: 'at', atMs: Date.parse('2026-08-14T10:00:00Z'), ticket: 't7' });
});

test('an unbound spec is untouched by the binding grammar', () => {
  // The regression guard for the peel: every pre-existing form must parse to
  // exactly what it did before, with NO ticket key present at all.
  assert.deepStrictEqual(parseRemindSpec('in 40m'), { ok: true, kind: 'in', delayMs: 40 * MIN });
  assert.deepStrictEqual(parseRemindSpec('list'), { ok: true, kind: 'list' });
  assert.deepStrictEqual(parseRemindSpec('cancel abc'), { ok: true, kind: 'cancel', id: 'abc' });
  assert.ok(!('ticket' in parseRemindSpec('every 30m')), 'no ticket key on an unbound schedule');
});

test('an unparseable or misplaced binding bounces LOUDLY, never arms unbound', () => {
  // Each of these must be ok:false. A binding that degrades to "just do not
  // bind" is the original bug with the visible warning removed, so the negative
  // (`ok !== true`) is the whole point and the message is asserted alongside it
  // to pin WHICH failure was reported.
  const cases = [
    ['for', /needs a ticket id/],
    ['for t42', /needs a schedule after it/],
    ['for xyz in 1h', /invalid ticket id "xyz"/],
    ['for 42 in 1h', /invalid ticket id "42"/],
    ['for t42 list', /cannot be combined with "list"/],
    ['for t42 cancel abc', /cannot be combined with "cancel"/],
    ['for t42 in bogus', /bad duration/],
    ['for t42 nonsense 5', /unknown remind form/],
  ];
  for (const [spec, re] of cases) {
    const r = parseRemindSpec(spec);
    assert.strictEqual(r.ok, false, `"${spec}" must bounce, not arm`);
    assert.match(r.error, re, `"${spec}" bounces with the reason that fits it`);
  }
});

// ── the scheduler ──────────────────────────────────────────────────────────

test('cancelForTicket drops only the caller\'s reminders bound to that ticket', () => {
  const f = mkFixture();
  try {
    const { scheduler, store } = f;
    const a = scheduler.add('lead', 'for t1 in 40m', 'about t1');
    const b = scheduler.add('lead', 'for t2 in 40m', 'about t2');
    const c = scheduler.add('lead', 'in 40m', 'unbound');
    const d = scheduler.add('other', 'for t1 in 40m', 'another agent, same ticket');
    for (const r of [a, b, c, d]) assert.strictEqual(r.ok, true, 'ENTER: all four armed');
    assert.strictEqual(store.get(a.record.id).ticket, 't1', 'ENTER: a is bound to t1');
    assert.strictEqual(store.get(d.record.id).ticket, 't1', 'ENTER: d is bound to t1 too');

    const dropped = scheduler.cancelForTicket('lead', 't1');

    assert.deepStrictEqual(dropped, [a.record.id], 'exactly the one bound record is reported');
    assert.strictEqual(store.get(a.record.id), null, 'the bound record is gone');
    // Ownership: `d` is bound to the SAME ticket but owned by another agent, so
    // the same-agent rule cancel() enforces must hold here too.
    assert.ok(store.get(d.record.id), 'another agent\'s reminder on the same ticket survives');
    assert.strictEqual(store.get(d.record.id).ticket, 't1', 'and is still bound');
    assert.ok(store.get(b.record.id), 'a reminder bound to a different ticket survives');
    assert.ok(store.get(c.record.id), 'an unbound reminder survives');
  } finally { f.cleanup(); }
});

test('cancelForTicket on a ticket with no bound reminders touches nothing', () => {
  const f = mkFixture();
  try {
    const { scheduler, store } = f;
    const c = scheduler.add('lead', 'in 40m', 'unbound');
    assert.strictEqual(store.list().length, 1, 'ENTER: exactly one record exists');

    assert.deepStrictEqual(scheduler.cancelForTicket('lead', 't1'), []);
    assert.deepStrictEqual(scheduler.cancelForTicket('lead', null), []);

    assert.strictEqual(store.list().length, 1, 'the store is unchanged');
    assert.strictEqual(store.get(c.record.id).nextFireAt, T0 + 40 * MIN, 'and still scheduled');
  } finally { f.cleanup(); }
});

// ── arming through the intent handler ──────────────────────────────────────

test('arming with a binding to a REAL ticket stores the binding', () => {
  const f = mkFixture();
  try {
    const mine = f.arm('for t1 in 40m', 'check t1');
    assert.strictEqual(mine.length, 1, 'ENTER: the reminder actually armed');
    assert.strictEqual(mine[0].ticket, 't1', 'and carries the binding');
    assert.strictEqual(mine[0].nextFireAt, T0 + 40 * MIN, 'and is scheduled');
    assert.strictEqual(mine[0].spec, 'for t1 in 40m', 'the verbatim spec round-trips');
  } finally { f.cleanup(); }
});

test('a binding to a ticket that is not on the board BOUNCES and arms nothing', () => {
  const f = mkFixture();
  try {
    // The defect this refuses: a reminder bound to t999 can never be cancelled,
    // because no close will ever name it — which is the orphan bug exactly,
    // minus the visible sign that something was supposed to happen.
    const mine = f.arm('for t999 in 40m', 'check t999');
    assert.deepStrictEqual(mine, [], 'nothing was armed');
    assert.match(f.injected.join('\n'), /no ticket t999 on team/, 'and the seat was told why');
  } finally { f.cleanup(); }
});

// ── the close paths ────────────────────────────────────────────────────────

test('accept cancels the reminders bound to that ticket', async () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'check t1 has landed');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists and is bound to t1 before the accept');
    assert.strictEqual(before.nextFireAt, T0 + 40 * MIN, 'ENTER: and it is scheduled');

    f.setState('t1', { state: 'done', report: 'did it' });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);

    assert.strictEqual(f.store.get(before.id), null, 'the bound reminder is gone from the store');
    assert.match(f.replies.join('\n'), /1 bound reminder\(s\) cancelled/, 'and the lead is told');
  } finally { f.cleanup(); }
});

test('cancel cancels the reminders bound to that ticket', () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'check t1 has landed');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists and is bound to t1 before the cancel');

    f.m._taskCancel(f.lead, f.team, { id: 't1', body: 'dropped' }, f.reply);

    assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: the close actually happened');
    assert.strictEqual(f.store.get(before.id), null, 'the bound reminder is gone');
    assert.match(f.replies.join('\n'), /1 bound reminder\(s\) cancelled/);
  } finally { f.cleanup(); }
});

// ── the COST.json close-hook is WIRED (t483) ───────────────────────────────

// `_writeTicketCost` is called from `task done` and from `task cancel` and was
// asserted by no test anywhere: both call sites were deletable with the whole
// suite staying green. This file already stubbed the hook, so it is the cheapest
// place to make the stub RECORDING and close that hole — the fixture drives both
// real close verbs a few subjects up.
//
// Each subject asserts the ticket's own id and its post-close state as literals,
// not `f.one(id).state`: re-reading the board would assert only that the hook
// saw whatever the code had just written, which is true however the ticket was
// closed and would not distinguish the two verbs from each other.

test('`task done` invokes the COST.json hook, once, with the closed ticket (t483)', () => {
  const f = mkFixture();
  try {
    const hand = f.m.sessions.get('team-hand');
    assert.deepStrictEqual(f.costWrites, [], 'ENTER: nothing has written a cost yet');

    f.m._taskDone(hand, f.team, { id: 't1', body: 'I did the work.' }, f.reply);

    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: the close actually happened');
    assert.deepStrictEqual(f.costWrites, [{ team: 'team', id: 't1', state: 'done' }],
      'done writes the ticket cost exactly once, for the ticket it closed');
  } finally { f.cleanup(); }
});

test('`task cancel` invokes the COST.json hook too — the other close verb (t483)', () => {
  const f = mkFixture();
  try {
    assert.deepStrictEqual(f.costWrites, [], 'ENTER: nothing has written a cost yet');

    f.m._taskCancel(f.lead, f.team, { id: 't1', body: 'dropped' }, f.reply);

    assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: the close actually happened');
    assert.deepStrictEqual(f.costWrites, [{ team: 'team', id: 't1', state: 'cancelled' }],
      'cancel writes the ticket cost too — a cancelled ticket still spent tokens');
  } finally { f.cleanup(); }
});

test('an UNBOUND reminder survives the close of an unrelated ticket, still scheduled', () => {
  const f = mkFixture();
  try {
    f.arm('in 40m', 'nothing to do with tickets');
    const before = f.store.listForAgent('lead')[0];
    assert.ok(before, 'ENTER: the reminder armed');
    assert.ok(!before.ticket, 'ENTER: and is unbound');
    const armedTimers = f.clock.pending();
    assert.ok(armedTimers > 0, 'ENTER: a timer is actually armed for it');

    f.m._taskCancel(f.lead, f.team, { id: 't1', body: 'dropped' }, f.reply);

    assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: the close actually happened');
    const after = f.store.get(before.id);
    assert.ok(after, 'the unbound reminder is still present');
    // Presence alone is not survival: a record whose fire time was nulled is
    // cancelled in every sense that matters, and `ok(after)` cannot see it.
    assert.strictEqual(after.nextFireAt, T0 + 40 * MIN, 'and still SCHEDULED, not just present');
    assert.ok(f.clock.pending() > 0, 'and a timer is still armed');
    // It genuinely still fires.
    f.clock.advance(41 * MIN);
    assert.deepStrictEqual(f.fires.map((x) => x.body), ['nothing to do with tickets']);
    assert.doesNotMatch(f.replies.join('\n'), /bound reminder/, 'and the reply claims no cancellation');
  } finally { f.cleanup(); }
});

test('a reminder bound to t1 survives the close of t2', async () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'about t1');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists and is bound to t1');

    f.setState('t2', { state: 'done', report: 'did t2' });
    await f.m._taskAccept(f.lead, f.team, { id: 't2' }, f.reply);

    assert.ok(f.one('t2').acceptedAt, 'ENTER: t2 was really accepted');
    const after = f.store.get(before.id);
    assert.ok(after, 'the t1-bound reminder survives');
    assert.strictEqual(after.ticket, 't1', 'still bound to t1');
    assert.strictEqual(after.nextFireAt, T0 + 40 * MIN, 'and still scheduled');
    f.clock.advance(41 * MIN);
    assert.deepStrictEqual(f.fires.map((x) => x.body), ['about t1'], 'and it still fires');
  } finally { f.cleanup(); }
});

test('`done` does NOT cancel, and a following `reject` leaves the reminder armed', () => {
  const f = mkFixture();
  try {
    // The lifecycle ruling this whole feature turns on: `done` is not terminal.
    // A reject reopens the ticket, the seat does another round, and the reminder
    // is still wanted for it — so cancelling on `done` would silently disarm the
    // rework round's reminder.
    f.arm('for t1 in 40m', 'about t1');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists and is bound to t1');

    const hand = f.m.sessions.get('team-hand');
    f.m._taskDone(hand, f.team, { id: 't1', body: 'I did the work.' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: done really landed');

    const afterDone = f.store.get(before.id);
    assert.ok(afterDone, 'done leaves the reminder in place');
    assert.strictEqual(afterDone.nextFireAt, T0 + 40 * MIN, 'and still scheduled');

    f.m._taskReject(f.lead, f.team, { id: 't1', body: 'fix the thing' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'open', 'ENTER: reject reopened the ticket');
    assert.strictEqual(Number(f.one('t1').reworkRound), 1, 'ENTER: and it is a rework round');
    assert.strictEqual(f.one('t1').closedAt, null, 'ENTER: and the close was really undone');

    const afterReject = f.store.get(before.id);
    assert.ok(afterReject, 'the reminder is STILL armed through the rework round');
    assert.strictEqual(afterReject.ticket, 't1', 'and still bound');
    assert.strictEqual(afterReject.nextFireAt, T0 + 40 * MIN, 'and still scheduled');
    f.clock.advance(41 * MIN);
    assert.deepStrictEqual(f.fires.map((x) => x.body), ['about t1'], 'and it fires for the rework');
  } finally { f.cleanup(); }
});

test('a LEAD-emitted `done` does not cancel either — the verb decides, not the closer', () => {
  const f = mkFixture();
  try {
    // The subject above has the HAND emitting done, and that alone cannot pin
    // the ruling: the reminder is owned by the lead, so same-agent ownership
    // makes a done-cancels-too defect a no-op on that path, and the assertion
    // passes under the defect as well as the fix — discriminating nothing.
    // The lead may close its own ticket with `done` (the isLead arm of
    // _taskDone), and there ownership does NOT mask it. This is the subject that
    // actually kills the mutant.
    f.arm('for t1 in 40m', 'about t1');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists, bound to t1, OWNED BY THE LEAD');
    assert.strictEqual(before.agent, 'lead', 'ENTER: owner is the lead, so ownership cannot mask a defect');

    f.m._taskDone(f.lead, f.team, { id: 't1', body: 'closing my own ticket.' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: the lead\'s done really landed');
    assert.strictEqual(f.one('t1').closedBy, 'lead', 'ENTER: and it was the lead that closed it');

    const after = f.store.get(before.id);
    assert.ok(after, '`done` is not terminal — the reminder stays armed');
    assert.strictEqual(after.nextFireAt, T0 + 40 * MIN, 'and still scheduled');
    assert.doesNotMatch(f.replies.join('\n'), /bound reminder/, 'and nothing claims a cancellation');
  } finally { f.cleanup(); }
});

test('accept after a reject round finally cancels it', async () => {
  const f = mkFixture();
  try {
    // Closing the loop the previous subject opens: the reminder survives the
    // round, and the eventual TERMINAL close still collects it. Without this the
    // suite would be consistent with a binding that is never cancelled at all
    // once a ticket has been rejected once.
    f.arm('for t1 in 40m', 'about t1');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: bound reminder exists');

    const hand = f.m.sessions.get('team-hand');
    f.m._taskDone(hand, f.team, { id: 't1', body: 'round one.' }, f.reply);
    f.m._taskReject(f.lead, f.team, { id: 't1', body: 'again' }, f.reply);
    f.m._taskDone(hand, f.team, { id: 't1', body: 'round two.' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: re-closed after rework');
    assert.ok(f.store.get(before.id), 'ENTER: the reminder is still armed at this point');

    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);

    assert.ok(f.one('t1').acceptedAt, 'ENTER: the accept landed');
    assert.strictEqual(f.store.get(before.id), null, 'the terminal close collects it');
  } finally { f.cleanup(); }
});

// ── liveness: which tickets may be bound to at all ──────────────────────────
//
// The arm-time guard and the close-time cancellation must refuse and collect the
// SAME set, or a binding lands on a ticket no verb will ever name again — this
// ticket's own bug, reproduced inside its fix.

test('binding to a CANCELLED ticket bounces and names the state', () => {
  const f = mkFixture();
  try {
    f.m._taskCancel(f.lead, f.team, { id: 't1', body: 'dropped' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: t1 is really cancelled');

    const mine = f.arm('for t1 in 40m', 'too late');

    assert.deepStrictEqual(mine, [], 'nothing armed — no verb will ever name t1 again');
    assert.match(f.injected.join('\n'), /ticket t1 is cancelled — nothing left to bind to/,
      'and the bounce names the STATE, not a generic refusal');
  } finally { f.cleanup(); }
});

test('binding to an ACCEPTED-AND-MERGED ticket bounces and names the state', async () => {
  const f = mkFixture();
  try {
    // Real merged branch, so the accept takes the genuinely-terminal arm.
    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'landed' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.strictEqual(f.one('t1').closedOut, true, 'ENTER: the accept genuinely closed t1 out');

    const mine = f.arm('for t1 in 40m', 'too late');

    assert.deepStrictEqual(mine, [], 'nothing armed');
    assert.match(f.injected.join('\n'), /ticket t1 is accepted and closed out — nothing left to bind to/);
  } finally { f.cleanup(); }
});

test('a REJECT after a closed-out accept makes the ticket bindable again', async () => {
  const f = mkFixture();
  try {
    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'landed' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.strictEqual(f.one('t1').closedOut, true, 'ENTER: the accept genuinely closed t1 out');

    f.setState('t1', { state: 'done', report: 'did it again' });
    f.m._taskReject(f.lead, f.team, { id: 't1', body: 'one more pass' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'open', 'ENTER: the reject reopened it');

    const mine = f.arm('for t1 in 40m', 'check the rework').filter((r) => r.by !== 'ticket-loop');

    // The failure this pins is an over-REFUSAL, so asserting no-throw would pass
    // against the defect. The binding has to actually land.
    assert.strictEqual(mine.length, 1, 'the reopened ticket is bindable again');
    assert.strictEqual(mine[0].ticket, 't1', 'and the reminder is bound to it');
    assert.doesNotMatch(f.injected.join('\n'), /nothing left to bind to/,
      'no stale terminal marker refuses the rework round');
  } finally { f.cleanup(); }
});

test('binding to a DONE-but-not-yet-accepted ticket SUCCEEDS — it is still live', () => {
  const f = mkFixture();
  try {
    // The counterweight to the two subjects above: `done` is reversible, an
    // accept is still to come, and a lead has every reason to arm a reminder
    // here. A guard that refused this would be over-broad in a way the two
    // bounce subjects alone cannot detect.
    const hand = f.m.sessions.get('team-hand');
    f.m._taskDone(hand, f.team, { id: 't1', body: 'reported.' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: t1 is done');
    assert.ok(!f.one('t1').closedOut, 'ENTER: but NOT closed out');

    const mine = f.arm('for t1 in 40m', 'check it lands');

    assert.strictEqual(mine.length, 1, 'the reminder armed');
    assert.strictEqual(mine[0].ticket, 't1', 'and is bound');
  } finally { f.cleanup(); }
});

test('binding to a ticket awaiting its merge SUCCEEDS — an unmerged accept is not terminal', async () => {
  const f = mkFixture();
  try {
    // `acceptedAt` is stamped on this arm too, which is exactly why it cannot be
    // the liveness marker: predicating on it would refuse a binding here, on a
    // ticket whose branch has not landed and which the lead was just told to
    // accept again.
    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'pending' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.match(f.replies.join('\n'), /is NOT merged/, 'ENTER: the not-merged arm really ran');
    assert.ok(f.one('t1').acceptedAt, 'ENTER: acceptedAt IS stamped on this arm');
    assert.ok(!f.one('t1').closedOut, 'ENTER: but the ticket is not closed out');

    const mine = f.arm('for t1 in 40m', 'check the branch landed');
    assert.strictEqual(mine.length, 1, 'binding is still allowed — the ticket is live');
  } finally { f.cleanup(); }
});

// ── which ACCEPT collects the reminder ─────────────────────────────────────

test('a bound reminder SURVIVES an accept that reports NOT MERGED, and still fires', async () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'check the branch landed');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists, bound to t1');
    assert.strictEqual(before.nextFireAt, T0 + 40 * MIN, 'ENTER: and is scheduled');

    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'pending' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.match(f.replies.join('\n'), /is NOT merged/, 'ENTER: the not-merged arm really ran');
    assert.match(f.replies.join('\n'), /accept t1\] again/, 'ENTER: and it invited a second accept');

    const after = f.store.get(before.id);
    assert.ok(after, 'the reminder survives — the branch did NOT land, so it is still wanted');
    assert.strictEqual(after.nextFireAt, T0 + 40 * MIN, 'and is still SCHEDULED, not merely present');
    f.clock.advance(41 * MIN);
    assert.deepStrictEqual(f.fires.map((x) => x.body), ['check the branch landed'], 'and it genuinely fires');
    assert.doesNotMatch(f.replies.join('\n'), /bound reminder/, 'and nothing claimed a cancellation');
  } finally { f.cleanup(); }
});

test('a bound reminder SURVIVES the check-could-not-run arm', async () => {
  const f = mkFixture();
  try {
    // Absence of evidence is not merged-ness: this arm keeps the tree and the
    // branch and invites another accept, so it must keep the reminder too.
    f.arm('for t1 in 40m', 'check the branch landed');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists, bound to t1');

    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'no-such-branch' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.match(f.replies.join('\n'), /merge check could NOT run/, 'ENTER: that arm really ran');

    const after = f.store.get(before.id);
    assert.ok(after, 'the reminder survives an inconclusive check');
    assert.strictEqual(after.nextFireAt, T0 + 40 * MIN, 'and is still scheduled');
    f.clock.advance(41 * MIN);
    assert.deepStrictEqual(f.fires.map((x) => x.body), ['check the branch landed']);
  } finally { f.cleanup(); }
});

test('the SECOND accept — the one that merges — is what finally collects it', async () => {
  const f = mkFixture();
  try {
    // The pair that proves the arms are DISTINGUISHED rather than accidentally
    // both working: same ticket, same reminder, two accepts, and only the second
    // one collects. Either arm being wrong breaks exactly one half of this.
    f.arm('for t1 in 40m', 'check the branch landed');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists, bound to t1');

    f.setState('t1', { state: 'done', report: 'did it', worktree: { branch: 'pending' } });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.ok(f.store.get(before.id), 'ENTER: it survived the unmerged accept');
    assert.strictEqual(f.one('t1').state, 'done', 'ENTER: and the ticket is still done, so accept may run again');

    // The lead merges, then accepts again — the flow the first reply prescribed.
    f.repo.git(['merge', '-q', 'pending']);
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);

    assert.strictEqual(f.one('t1').closedOut, true, 'ENTER: this accept closed the ticket out');
    assert.strictEqual(f.store.get(before.id), null, 'and NOW the reminder is collected');
    assert.match(f.replies.join('\n'), /1 bound reminder\(s\) cancelled/);

    // t314. This is the only fixture on the accept path running REAL git rather
    // than a stub, which makes it the live witness for what the reply may claim:
    // `pending` carries a real commit that was really merged. The record has no
    // baseSha, so the count falls back to a merge-base that for a fast-forwarded
    // branch is the tip itself — 0 commits for work that landed. Asserting only
    // the reminder let a reply saying "NOTHING was merged" pass here green.
    assert.ok(!/NOTHING was merged/.test(f.replies.join('\n')),
      'the accept that MERGED real work must not report that nothing was merged');
    // WHICH honest arm, not merely a non-false one: the negative above would also
    // pass if the reply degenerated to the count-could-not-run arm, which is a
    // different (and here untrue) statement about the same accept.
    assert.match(f.replies.join('\n'), /no fork point was recorded[\s\S]*UNKNOWN/,
      'it lands on the undecidable arm, naming the missing fork point as the reason');
  } finally { f.cleanup(); }
});

test('the terminal stamp survives the re-read fallback, so a vanished row cannot be re-bound', async () => {
  const f = mkFixture();
  try {
    // finish() writes the stamp TWICE — onto the re-read row, and onto its own
    // in-memory copy for the fallback save taken when the re-read cannot find
    // the row. Every other subject here takes the re-read path, which left the
    // in-memory write unmeasured: a mutant deleting it scored exactly what the
    // fix scored, and by the rule that an identical score means the subject
    // cannot reach the behaviour, this subject exists to reach it.
    //
    // The condition is forced through the code's OWN seam rather than by
    // stubbing the store: _stampTicketRevival runs between the load and the
    // re-read, so a ticket that disappears there models the board being
    // rewritten under an accept in flight. That the fallback still records the
    // terminal fact is what stops the ticket being bindable again afterwards.
    f.arm('for t1 in 40m', 'about t1');
    const before = boundTo(f.store, 'lead', 't1');
    assert.ok(before, 'ENTER: a reminder exists, bound to t1');

    f.setState('t1', { state: 'done', report: 'did it' });   // no branch → terminal arm
    f.m._stampTicketRevival = () => {
      f.tstore.save(f.team.root, f.tstore.load(f.team.root).filter((t) => t.id !== 't1'));
      return null;
    };
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);

    const row = f.one('t1');
    assert.ok(row, 'ENTER: the fallback save restored the row, so there is something to assert about');
    assert.strictEqual(row.closedOut, true, 'the terminal fact survives the fallback');
    assert.strictEqual(f.store.get(before.id), null, 'and the accept still collected the reminder');

    // The point of the stamp: the ticket cannot be bound to again.
    const mine = f.arm('for t1 in 40m', 'too late');
    assert.deepStrictEqual(mine, [], 'a terminal ticket refuses a new binding');
    assert.match(f.injected.join('\n'), /ticket t1 is accepted and closed out/);
  } finally { f.cleanup(); }
});

test('several reminders bound to one ticket all go, in one close', async () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'first');
    f.arm('for t1 every 30m', 'second');
    f.arm('for t2 in 40m', 'other ticket');
    f.arm('in 40m', 'unbound');
    const bound = f.store.listForAgent('lead').filter((r) => r.ticket === 't1');
    assert.strictEqual(bound.length, 2, 'ENTER: two reminders are bound to t1');
    assert.strictEqual(f.store.list().length, 4, 'ENTER: four records in total');

    f.setState('t1', { state: 'done', report: 'did it' });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);

    assert.deepStrictEqual(f.store.listForAgent('lead').map((r) => r.body).sort(),
      ['other ticket', 'unbound'], 'exactly the two t1-bound records left');
    assert.match(f.replies.join('\n'), /2 bound reminder\(s\) cancelled/);
  } finally { f.cleanup(); }
});

const loopRows = (store, ticketId) => store.listForAgent('lead').filter((r) => r.ticket === ticketId && r.by === 'ticket-loop');

function addFreshTicket(f, id) {
  const all = f.tstore.load(f.team.root);
  all.push({ id, state: 'open', spec: `spec for ${id}`, assignee: 'hand', taskDir: pathReal.join(f.team.root, 'tasks', id), openedAt: T0, lastActivityAt: T0, startedAt: null });
  f.tstore.save(f.team.root, all);
}

test('task start arms one ticket-loop watch on the lead, bound to the ticket', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskStart(f.lead, f.team, { id: 't3' }, f.reply);
    assert.ok(f.one('t3').startedAt, `ENTER: the start landed (${f.replies.join(' | ')})`);
    const rows = loopRows(f.store, 't3');
    assert.strictEqual(rows.length, 1);
    const [w] = rows;
    assert.strictEqual(w.agent, 'lead');
    assert.strictEqual(w.ticket, 't3');
    assert.strictEqual(w.by, 'ticket-loop');
    assert.strictEqual(w.spec, 'for t3 in 60m');
    assert.strictEqual(w.nextFireAt, T0 + 60 * MIN);
    assert.match(w.body, /^ticket t3 started \d\d:\d\dZ to team-hand \(round 1\); no report after 60m/);
  } finally { f.cleanup(); }
});

test('task assign arms the watch too', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskAssign(f.lead, f.team, { id: 't3', who: 'team-hand' }, f.reply);
    const rows = loopRows(f.store, 't3');
    assert.strictEqual(rows.length, 1, `one watch after assign (${f.replies.join(' | ')})`);
    assert.match(rows[0].body, /^ticket t3 assigned .* to team-hand \(round 1\)/);
  } finally { f.cleanup(); }
});

test('team watchMs sets the watch interval', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskStart(f.lead, { ...f.team, watchMs: 45 * MIN }, { id: 't3' }, f.reply);
    assert.deepStrictEqual(loopRows(f.store, 't3').map((r) => r.spec), ['for t3 in 45m']);
  } finally { f.cleanup(); }
});

test('a lead reject and a follow-up reject each re-time the one watch for the rework round', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskStart(f.lead, f.team, { id: 't3' }, f.reply);
    assert.strictEqual(loopRows(f.store, 't3').length, 1, 'ENTER: start armed a watch');
    f.m._taskDone(f.m.sessions.get('team-hand'), f.team, { id: 't3', body: 'done.' }, f.reply);
    assert.strictEqual(f.one('t3').state, 'done', 'ENTER: done landed');

    f.clock.advance(10 * MIN);
    f.m._taskReject(f.lead, f.team, { id: 't3', body: 'fix it' }, f.reply);
    assert.strictEqual(Number(f.one('t3').reworkRound), 1, 'ENTER: the reject opened a rework round');
    let rows = loopRows(f.store, 't3');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].spec, 'for t3 in 60m');
    assert.strictEqual(rows[0].nextFireAt, T0 + 70 * MIN);
    assert.match(rows[0].body, /^ticket t3 rework delivered .* to team-hand \(round 2\)/);

    f.clock.advance(5 * MIN);
    f.m._taskReject(f.lead, f.team, { id: 't3', body: 'and this' }, f.reply);
    assert.match(f.replies.join('\n'), /as a follow-up/, 'ENTER: the second reject took the follow-up arm');
    rows = loopRows(f.store, 't3');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].nextFireAt, T0 + 75 * MIN);
    assert.match(rows[0].body, /rework delivered .* \(round 2\)/);
  } finally { f.cleanup(); }
});

test('done drops the loop watch (_dropLoopWatch) and keeps the lead\'s own bound reminder', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskStart(f.lead, f.team, { id: 't3' }, f.reply);
    f.arm('for t3 in 40m', 'mine');
    const own = f.store.listForAgent('lead').find((r) => r.ticket === 't3' && r.by !== 'ticket-loop');
    assert.ok(own, 'ENTER: the lead\'s own bound reminder exists');
    assert.strictEqual(loopRows(f.store, 't3').length, 1, 'ENTER: the loop watch exists');

    f.m._taskDone(f.m.sessions.get('team-hand'), f.team, { id: 't3', body: 'done.' }, f.reply);
    assert.strictEqual(f.one('t3').state, 'done', 'ENTER: done landed');
    assert.deepStrictEqual(f.store.listForAgent('lead').filter((r) => r.ticket === 't3').map((r) => r.id), [own.id]);
  } finally { f.cleanup(); }
});

test('accept drops the loop watch and the lead\'s bound reminder alike', async () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'mine');
    f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand');
    assert.strictEqual(f.store.listForAgent('lead').filter((r) => r.ticket === 't1').length, 2, 'ENTER: both rows exist');
    f.setState('t1', { state: 'done', report: 'did it' });
    await f.m._taskAccept(f.lead, f.team, { id: 't1' }, f.reply);
    assert.deepStrictEqual(f.store.listForAgent('lead'), []);
  } finally { f.cleanup(); }
});

test('cancel drops the loop watch and the lead\'s bound reminder alike', () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'mine');
    f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand');
    assert.strictEqual(f.store.listForAgent('lead').filter((r) => r.ticket === 't1').length, 2, 'ENTER: both rows exist');
    f.m._taskCancel(f.lead, f.team, { id: 't1', body: 'dropped' }, f.reply);
    assert.strictEqual(f.one('t1').state, 'cancelled', 'ENTER: the cancel landed');
    assert.deepStrictEqual(f.store.listForAgent('lead'), []);
  } finally { f.cleanup(); }
});

test('the loop\'s own reopen re-arms the watch', () => {
  const f = mkFixture();
  try {
    f.setState('t1', { state: 'done', report: 'did it', closedAt: T0 });
    f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand');
    assert.strictEqual(loopRows(f.store, 't1').length, 1, 'ENTER: an earlier watch exists');
    const res = f.m._rejectTicketFromLoop(f.team, 't1', 'suite red');
    assert.strictEqual(f.one('t1').state, 'open', `ENTER: the loop reopened t1 (${JSON.stringify(res)})`);
    assert.strictEqual(res.ok, true, `ENTER: the rework was delivered (${JSON.stringify(res)})`);
    const rows = loopRows(f.store, 't1');
    assert.strictEqual(rows.length, 1);
    assert.match(rows[0].body, /^ticket t1 rework delivered \d\d:\d\dZ to team-hand \(round 2\)/);
    assert.strictEqual(Number(f.one('t1').reworkRound), 1);
  } finally { f.cleanup(); }
});

test('a review REWORK verdict dispatched by the loop arms the watch', () => {
  const f = mkFixture();
  try {
    f.setState('t1', { state: 'done', report: 'did it', closedAt: T0 });
    const res = f.m._dispatchReworkFromVerdict(f.team, 't1', { mustFix: '- fix x', reviewRound: 1 }, { ok: true, path: '/v.md' });
    assert.strictEqual(res.ok, true, `ENTER: the rework was dispatched (${JSON.stringify(res)})`);
    const rows = loopRows(f.store, 't1');
    assert.strictEqual(rows.length, 1);
    assert.match(rows[0].body, /^ticket t1 rework delivered .* to team-hand \(round 2\)/);
  } finally { f.cleanup(); }
});

test('an undelivered loop rejection leaves the earlier watch untouched', () => {
  const f = mkFixture();
  try {
    f.setState('t1', { state: 'done', report: 'did it', closedAt: T0 });
    const w = f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand');
    assert.ok(w, 'ENTER: an earlier watch exists');
    f.m._gatedDeliver = () => ({ error: 'seat gone' });
    const res = f.m._rejectTicketFromLoop(f.team, 't1', 'suite red');
    assert.strictEqual(res.ok, false, `ENTER: the delivery failed (${JSON.stringify(res)})`);
    assert.strictEqual(res.reopened, true, 'ENTER: the ticket was reopened');
    assert.deepStrictEqual(loopRows(f.store, 't1').map((r) => r.id), [w.id]);
  } finally { f.cleanup(); }
});

test('a watch the scheduler refuses is logged with the ticket id and the error', () => {
  const f = mkFixture();
  try {
    f.scheduler.add = () => ({ ok: false, error: 'x-refused' });
    assert.strictEqual(f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand'), null);
    const warns = f.logs.filter((l) => l.level === 'warn' && /t1/.test(l.msg) && /x-refused/.test(l.msg));
    assert.strictEqual(warns.length, 1);
  } finally { f.cleanup(); }
});

test('a watch the scheduler throws on is logged with the ticket id and the error', () => {
  const f = mkFixture();
  try {
    f.scheduler.add = () => { throw new Error('x-threw'); };
    assert.strictEqual(f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand'), null);
    const warns = f.logs.filter((l) => l.level === 'warn' && /t1/.test(l.msg) && /x-threw/.test(l.msg));
    assert.strictEqual(warns.length, 1);
  } finally { f.cleanup(); }
});

test('a lead may cancel a loop watch without force, unlike an operator row', () => {
  const f = mkFixture();
  try {
    const w = f.m._armLoopWatch(f.team, f.one('t1'), 'started', 'team-hand');
    assert.ok(w, 'ENTER: the watch was armed');
    assert.strictEqual(f.scheduler.cancel('lead', w.id), true);
    assert.strictEqual(f.store.get(w.id), null);
  } finally { f.cleanup(); }
});

test('reminderText marks a loop watch as set by the ticket loop', () => {
  const { reminderText } = require('../remind-scheduler');
  assert.strictEqual(reminderText('r1', 'for t1 in 60m', 'x', 'ticket-loop'), '[r1 for t1 in 60m, set by the ticket loop] x');
});

test('team.json watchMs: a number is carried, null is absent, a bad value loads as absent, an out-of-range one clamps', () => {
  const home = mkTmpRoot('clodex-watchms-');
  try {
    const dir = pathReal.join(home, 'teams', 'shop');
    fsReal.mkdirSync(dir, { recursive: true });
    const tm = createTeamManifest({ fs: fsReal, clodexHome: home });
    const write = (extra) => fsReal.writeFileSync(pathReal.join(dir, 'team.json'),
      JSON.stringify({ root: '/r', lead: 'boss', roles: { lead: { prompt: 'clodex-team-lead' } }, ...extra }));
    write({ watchMs: 45 * MIN });
    assert.strictEqual(tm.loadManifest('shop').watchMs, 45 * MIN);
    write({ watchMs: null });
    assert.strictEqual(tm.loadManifest('shop').watchMs, undefined);
    write({ watchMs: 0 });
    assert.strictEqual(tm.loadManifest('shop').watchMs, undefined);
    write({ watchMs: -5 });
    assert.strictEqual(tm.loadManifest('shop').watchMs, undefined);
    write({ watchMs: 'soon' });
    assert.strictEqual(tm.loadManifest('shop').watchMs, undefined);
    write({ watchMs: 1000 });
    assert.strictEqual(tm.loadManifest('shop').watchMs, 60000);
    write({ watchMs: 30 * 24 * 60 * MIN });
    assert.strictEqual(tm.loadManifest('shop').watchMs, 7 * 24 * 60 * MIN);
  } finally { fsReal.rmSync(home, { recursive: true, force: true }); }
});

test('a null watchMs falls back to a 60-minute watch', () => {
  const f = mkFixture();
  try {
    addFreshTicket(f, 't3');
    f.m._taskStart(f.lead, { ...f.team, watchMs: null }, { id: 't3' }, f.reply);
    assert.deepStrictEqual(loopRows(f.store, 't3').map((r) => r.spec), ['for t3 in 60m']);
  } finally { f.cleanup(); }
});

test('cancel for <ticket> drops only the caller\'s own reminders bound to it and names them', () => {
  const f = mkFixture();
  try {
    f.arm('for t1 in 40m', 'one');
    f.arm('for t1 in 50m', 'two');
    f.arm('in 60m', 'unbound');
    f.scheduler.add('team-hand', 'for t1 in 40m', 'theirs');
    f.scheduler.add('lead', 'for t1 in 45m', 'from the panel', { by: 'operator' });
    const rows = () => f.store.listForAgent('lead');
    const mine = rows().filter((r) => r.ticket === 't1' && r.by !== 'operator').map((r) => r.id);
    const panel = rows().find((r) => r.by === 'operator').id;
    assert.strictEqual(mine.length, 2, 'ENTER: two bound reminders of the caller');
    f.injected.length = 0;

    f.m._handleRemindIntent(f.lead, 'cancel for t1', '');
    assert.deepStrictEqual(f.injected, [`[agent:remind] cancelled 2 reminder(s) bound to t1: ${mine.join(', ')} — ${panel} set by the operator, cancel from the Reminders panel`]);
    assert.deepStrictEqual(rows().map((r) => r.body).sort(), ['from the panel', 'unbound']);
    assert.strictEqual(f.store.listForAgent('team-hand').length, 1);

    f.injected.length = 0;
    f.m._handleRemindIntent(f.lead, 'cancel for t9', '');
    assert.deepStrictEqual(f.injected, ['[agent:remind] no reminder bound to t9']);
  } finally { f.cleanup(); }
});
