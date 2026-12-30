'use strict';
// tickets-viewer-plugin.test.js — the plugin's ENGINE half, driven through the
// REAL plugin host engine against a real temp clodex home.
//
// The property this file exists for is NOT "the board lists tickets". It is
// that a board which FAILED TO READ never renders as a board with nothing on
// it. tickets-store.js's load() collapses missing / unreadable / invalid-JSON /
// non-array into `[]` — correct for a writer that must not crash a session on
// a corrupt registry, fatal for a viewer. Most read cases below are that
// distinction from one side or the other. Since t304 it matters twice over: the
// same collapse in a WRITE path would save an array rebuilt from a `[]` that
// really meant "this file did not parse", erasing the registry it failed to
// read.
//
// The board is the PROJECT's (t301) and needs no team (t304), so the unit the
// engine is keyed by is a project KEY — the directory name under projects/ —
// and a team is enrichment: a display name and a watchdogMs.
//
// The engine derives its clodex home the way core's REGISTRY_DIR does — since
// t760 that is CLODEX_HOME when set, else the homedir join — because the board
// must report on the tree the app hosting it uses. The seam here is still
// _internals.setClodexHomeForTest, which outranks the variable, so a fixture
// cannot be disturbed by whatever the operator exported.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createPluginHostEngine } = require('../plugin-host-engine');
const { HOST_API_VERSION } = require('../plugin-api');
const viewerEngine = require('../plugins/tickets-viewer/engine');
const { defaultClodexHome } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

const {
  DEFAULT_STALL_MS, WATCHDOG_MIN_MS, WATCHDOG_MAX_MS, VIEWER_ACTOR,
  setClodexHomeForTest, projectDirFor,
  // Read here so the t435 cases can assert their OWN precondition — whether a
  // team names the project — through the engine's index rather than through a
  // second copy of the hashing a test could get wrong.
  teamIndex,
  // Read from the engine on purpose, so the delivery assertions below pin the
  // SHAPE (the close line rides every dispatch) and not the wording. The wording
  // is pinned once, against core's copy, in tickets-viewer-path-parity.test.js —
  // three hand-copied literals would just mean three places to forget.
  closeLine: viewerCloseLine,
  // Same reason, for the TASK DIR line (t458). Composing the expected body from
  // the engine's own renderer would be circular on its own, so the t458 cases
  // below ALSO assert the line non-empty and pointing into the fixture — the
  // agreement with core's wording is the parity file's job.
  ticketTaskDirLineFor: viewerTaskDirLine,
} = viewerEngine._internals;
const HOUR = 60 * 60 * 1000;

function boot(opts = {}) {
  const home = mkTmpRoot('clodex-tv-home-');
  const teams = path.join(home, 'teams');
  fs.mkdirSync(teams, { recursive: true });
  // The HOME, not teams/ or projects/: they must be repointed together or the
  // fixture's manifests would be read against the operator's real boards.
  setClodexHomeForTest(home);

  const dataDir = mkTmpRoot('clodex-tv-data-');
  const removals = [];
  // Every spec this engine delivers, so the delivery cases assert what a seat
  // was actually told rather than only that a write returned ok.
  const injected = [];
  const sessions = new Map();
  const host = createPluginHostEngine({
    manager: {
      ...(opts.seatWorkRoot ? { seatWorkRoot: () => opts.seatWorkRoot } : {}),
      ...(opts.workRootRefusal ? { _ticketWorkRootRefusal: opts.workRootRefusal } : {}),
      sessions,
      list: () => [...sessions.values()].map((s) => ({ name: s.name, type: s.type, cwd: s.cwd })),
      listForWorkspace: () => [],
      _injectText: (s, text, opts) => injected.push({ name: s.name, text, opts }),
      _broadcast() {}, _sendToSession() {}, windowForWorkspace: () => null,
    },
    getUiSettings: () => ({ get: () => ({}), set: () => {} }),
    log: { info: () => {}, error: () => {} },
    userDataPath: dataDir,
    telemetrySnapshot: opts.telemetrySnapshot,
    fs, path,
    gitWorktree: {},
    // Declared so a plugin that tried to delete through the seam would be
    // RECORDED rather than merely refused — the library seam is not this
    // plugin's write route and must stay untouched.
    libraryKinds: { memory: (ref) => { removals.push(ref); return { ok: true }; } },
  });
  // The SHIPPED manifest, not a stub: `surfaces` is what the dispatch gate reads
  // to decide whether a method serves the web, so registering without it would
  // make every "the writers are not web-reachable" assertion pass vacuously —
  // an unlisted method is desktop-only, and with no manifest NOTHING is listed.
  // Reading the real file also means a `surfaces` entry added to it later is
  // exercised here rather than only in the loader's own tests.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'plugins', 'tickets-viewer', 'manifest.json'), 'utf8'));
  host.register('tickets-viewer', viewerEngine, { ...manifest, hostApi: HOST_API_VERSION });

  const cleanup = () => {
    setClodexHomeForTest(null);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { host, home, teams, removals, injected, sessions, cleanup };
}

function addSession(sessions, name, over = {}) {
  sessions.set(name, { name, type: 'claude', cwd: '/proj', ...over });
  return name;
}

// A team directory is one carrying team.json — the same thing that makes it a
// team to core (team-manifest's TEAM_FILE). The default manifest is one core's
// loadManifest ACCEPTS, so a warning appearing anywhere below is a test that
// asked for one rather than a property of the fixture.
// The root is per-NAME: the board is the project's, so two fixture teams on one
// root would share one board and every multi-project case would silently be a
// single-board case.
function mkTeam(teamsDir, name, teamJson = {}) {
  const dir = path.join(teamsDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({
    name, root: `/proj/${name}`, lead: 'lead', roles: { lead: {} }, ...teamJson,
  }));
  return dir;
}

// The project KEY for a root — the directory name the engine is addressed by.
// Derived through the engine's own projectDirFor so the fixture cannot disagree
// with the code under test about where a board lives.
function keyFor(home, root) {
  return path.basename(projectDirFor(home, root));
}

// The key a TEAM's board lives under, read from the same team.json the engine
// reads rather than from a second copy a test could get wrong.
function keyOfTeam(teamDir) {
  const home = path.dirname(path.dirname(teamDir));
  const { root } = JSON.parse(fs.readFileSync(path.join(teamDir, 'team.json'), 'utf8'));
  return keyFor(home, root);
}

function boardFileFor(home, key) {
  return path.join(home, 'projects', key, 'tickets.json');
}

// A project with NO team anywhere — the solo case, and the one the whole
// team-free half of this file is about.
function mkProject(home, root) {
  const key = keyFor(home, root);
  fs.mkdirSync(path.join(home, 'projects', key), { recursive: true });
  return key;
}

function writeTicketsAt(home, key, tickets) {
  writeRawBoardAt(home, key, JSON.stringify(tickets, null, 2));
}

// The malformed cases write BYTES, not records — a board that does not parse is
// precisely what several tests below are about, so it cannot go through JSON.
function writeRawBoardAt(home, key, text) {
  const file = boardFileFor(home, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// The team-rooted spellings, kept because most read cases are still most
// naturally written in terms of a team fixture.
function writeTickets(teamDir, tickets) {
  const home = path.dirname(path.dirname(teamDir));
  writeTicketsAt(home, keyOfTeam(teamDir), tickets);
}

function writeRawBoard(teamDir, text) {
  const home = path.dirname(path.dirname(teamDir));
  return writeRawBoardAt(home, keyOfTeam(teamDir), text);
}

// Fields the PRODUCT does not compute are hand-written here; nothing this
// helper sets is something the engine derives on the READ path. The engine's
// reading job is shaping records session-manager wrote, so a literal record IS
// the input.
function ticket(id, over = {}) {
  const now = Date.now();
  return {
    id, title: `title ${id}`, spec: 'spec', assignee: 'hand', opener: 'lead',
    state: 'open', openedAt: now - HOUR, closedAt: null,
    lastActivityAt: now - HOUR, nudgedAt: null, ...over,
  };
}

// Read the board back FROM DISK. Every write case asserts through this and not
// through the handler's return value: a handler that silently no-ops satisfies
// a return-value assertion perfectly, which is the one failure mode a CRUD test
// exists to catch.
function onDisk(home, key) {
  return JSON.parse(fs.readFileSync(boardFileFor(home, key), 'utf8'));
}

// The standing rule for this file since t304: before any test makes a write,
// assert the module's own resolved target is inside the fixture. The latch in
// the engine is the belt; this is the braces, and it catches a home that was
// never overridden even if the latch has a hole.
function assertWritesLandInFixture(home, key) {
  const target = viewerEngine._internals.boardPathForTest(key);
  assert.ok(target.startsWith(home + path.sep),
    `refusing to run: a write would land at ${target}, outside the fixture home ${home}`);
  assert.ok(target.startsWith(os.tmpdir()),
    `refusing to run: a write would land at ${target}, outside the temp dir`);
}

// ── the roots follow the app, not the environment ───────────────────────────

test('tickets-viewer: the teams root follows CLODEX_HOME exactly as core\'s does', () => {
  // The board must report on the tree the app hosting it uses. Since t760 that
  // tree is CLODEX_HOME when set, resolved for core by clodex-paths.js
  // defaultClodexHome, which this plugin re-derives because it cannot require
  // core. Both roots are asserted against defaultClodexHome itself, so a copy
  // that drifts from core is what fails — not merely one that ignores the var.
  // Checked with the variable SET, because with it unset the two agree whatever
  // the code does.
  const prev = process.env.CLODEX_HOME;
  const scratch = path.join(os.tmpdir(), 'clodex-tv-scratch-home');
  try {
    setClodexHomeForTest(null);

    process.env.CLODEX_HOME = scratch;
    // ENTER: the override must differ from the home-derived root, or both
    // assertions below hold whatever the code does.
    assert.notEqual(scratch, path.join(os.homedir(), '.clodex'));
    assert.equal(defaultClodexHome(), scratch, 'ENTER: core follows the variable');
    assert.equal(viewerEngine._internals.teamsRoot(), path.join(scratch, 'teams'));
    // The projects root is the one that matters now — it is where the board
    // lives and, since t304, where a write lands.
    assert.equal(viewerEngine._internals.projectsRoot(), path.join(scratch, 'projects'));

    delete process.env.CLODEX_HOME;
    assert.equal(viewerEngine._internals.teamsRoot(),
      path.join(defaultClodexHome(), 'teams'), 'unset, both fall back to the home path');
    assert.equal(viewerEngine._internals.projectsRoot(),
      path.join(os.homedir(), '.clodex', 'projects'));
  } finally {
    if (prev === undefined) delete process.env.CLODEX_HOME; else process.env.CLODEX_HOME = prev;
  }
});

// ── the board needs no team ─────────────────────────────────────────────────

test('tickets-viewer: the web page gets the same shaped rows as the desktop, with the loop step of each', async () => {
  const { host, home, cleanup } = boot();
  try {
    const now = Date.now();
    const key = mkProject(home, '/p/steps');
    writeTicketsAt(home, key, [
      ticket('t1', { assignee: 'hand-1' }),
      ticket('t2', { state: 'done', assignee: 'hand-2', closedAt: now - 1000, loopStep: 'verify', verifyPhase: { phase: 'suite', since: now - 240000, run: 1 } }),
      ticket('t3', { state: 'done', assignee: 'hand-3', closedAt: now - 2000, events: [{ kind: 'escalated', by: 'ticket-loop', at: now - 300000, step: 'verify: suite' }] }),
    ]);
    const steps = (res) => [...res.open, ...res.recent].map((t) => [t.id, t.ticketStep]);
    const web = await host.dispatch('tickets-viewer', 'board', [key], 'web');
    assert.deepEqual(steps(web), [
      ['t1', { code: 'working', text: 'working', since: null }],
      ['t2', { code: 'checking', text: 'checking: suite running (4m)', since: now - 240000 }],
      ['t3', { code: 'stopped', text: 'stopped: needs the lead (verify: suite) (5m)', since: now - 300000 }],
    ]);
    const desktop = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.deepEqual(steps(desktop), steps(web));
    assert.deepEqual(Object.keys(web.open[0]), Object.keys(desktop.open[0]));
  } finally { cleanup(); }
});

test('tickets-viewer: a project with NO team lists and opens its board', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/checkout');
    writeTicketsAt(home, key, [ticket('t1'), ticket('t2', { assignee: null })]);
    // The precondition, not decoration: with a team present this would resolve
    // through the team path and prove nothing about the solo case.
    assert.deepEqual(fs.readdirSync(teams), [], 'ENTER: no team exists for this project');

    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    assert.equal(list.ok, true);
    const row = list.projects.find((p) => p.key === key);
    assert.ok(row, 'a project with no team is still listed');
    assert.equal(row.team, '', 'no team names it, and that is a normal state');
    assert.equal(row.open, 2);
    assert.equal(row.backlog, 1);

    const board = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(board.ok, true, 'the board opens with no team defined');
    assert.equal(board.team, '');
    assert.deepEqual(board.open.map((t) => t.id).sort(), ['t1', 't2']);
    // Core's default is what core would apply to a project with no manifest to
    // read a watchdogMs from, so the board must not invent its own number.
    assert.equal(board.stallMs, DEFAULT_STALL_MS);
  } finally { cleanup(); }
});

test('tickets-viewer: teams() with no teams at all is an empty list, never an error', async () => {
  const { host, teams, cleanup } = boot();
  try {
    // Two distinct shapes of "no teams": the directory exists and is empty, and
    // the directory was never created. On a box that has never made a team the
    // second is the ordinary state, so an ENOENT read as a failure would make a
    // stock solo install look broken.
    const empty = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.deepEqual(empty, { ok: true, teams: [] }, 'an empty teams dir is not an error');

    fs.rmSync(teams, { recursive: true, force: true });
    const none = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.deepEqual(none, { ok: true, teams: [] }, 'an absent teams dir is not an error either');

    // The accept half: a path that exists and cannot be read IS a failure, and
    // collapsing it into the empty answer above is the false green this plugin
    // exists to refuse.
    fs.writeFileSync(teams, 'not a directory');
    const broken = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.equal(broken.ok, false, 'an unreadable teams root is an error, not an empty list');
    assert.match(broken.error, /could not read/);
  } finally { cleanup(); }
});

test('tickets-viewer: no projects DIRECTORY is "no projects", an unreadable one is an error', async () => {
  const { host, home, cleanup } = boot();
  try {
    const none = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    assert.deepEqual(none, { ok: true, projects: [] }, 'nothing has opened a ticket yet');

    fs.writeFileSync(path.join(home, 'projects'), 'not a directory');
    const broken = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    assert.equal(broken.ok, false, 'an unreadable projects root is an error, not an empty list');
    assert.match(broken.error, /could not read/);
  } finally { cleanup(); }
});

test('tickets-viewer: a team names its project, and the board says which', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const key = keyOfTeam(dir);
    writeTickets(dir, [ticket('t1')]);

    const board = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(board.team, 'alpha', 'the team is the name most operators know the board by');
    assert.equal(board.root, '/proj/alpha', 'and the root it came from');

    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    assert.equal(list.projects.find((p) => p.key === key).team, 'alpha');

    // The join in the other direction: teams() says which project each team's
    // board lives under, which is what lets a surface reach one by team name.
    const tl = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.equal(tl.teams.find((t) => t.team === 'alpha').project, key);
  } finally { cleanup(); }
});

// ── empty is not broken ─────────────────────────────────────────────────────

test('tickets-viewer: a project with no tickets.json is EMPTY, not failed', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    // The project dir exists (something created it) but no ticket was ever
    // opened — the one read failure that genuinely IS empty.
    fs.mkdirSync(path.join(home, 'projects', keyOfTeam(dir)), { recursive: true });
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.ok, true, 'a project that never opened a ticket is a healthy empty board');
    assert.deepEqual(res.open, []);
    assert.deepEqual(res.recent, []);
  } finally { cleanup(); }
});

test('tickets-viewer: an UNPARSEABLE tickets.json fails loudly instead of reading as empty', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeRawBoard(dir, '{ this is not json');
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    // The exact assertion that separates this plugin from tickets-store.load():
    // load() would answer [] here and the board would look idle.
    assert.equal(res.ok, false, 'a corrupt registry must NOT render as an empty board');
    assert.match(res.error, /not valid JSON/);
  } finally { cleanup(); }
});

test('tickets-viewer: a tickets.json that is not an ARRAY fails too', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    // Valid JSON, wrong shape — the second thing load() silently swallows.
    writeRawBoard(dir, '{"t1":{"state":"open"}}');
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.ok, false);
    assert.match(res.error, /ticket array/);
  } finally { cleanup(); }
});

test('tickets-viewer: non-object records inside a valid array are COUNTED, not silently dropped', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [ticket('t1'), 'garbage', null, 42]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.ok, true, 'one bad record does not fail a readable registry');
    assert.equal(res.open.length, 1);
    // A half-eaten registry would otherwise render as a shorter healthy board.
    assert.equal(res.counts.malformed, 3, 'the dropped records are reported');
  } finally { cleanup(); }
});

test('tickets-viewer: a viewer write never erases the malformed records a board read only counted', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/w/malformed');
    const file = writeRawBoardAt(home, key, JSON.stringify([ticket('t1'), 42, null]));
    assertWritesLandInFixture(home, key);
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(onDisk(home, key).length, 3, 'ENTER: the board carries two malformed records');
    const res = await host.dispatch('tickets-viewer', 'editSpec', [{ project: key, id: 't1', spec: 'tasks/x — y' }], 'desktop');
    assert.equal(res.ok, false);
    assert.match(res.error, /refusing to write: 2 malformed/);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the board bytes are untouched');
  } finally { cleanup(); }
});

test('tickets-viewer: an unstarted ticket filed to a role carries no live cost, even when a session has that name', async () => {
  const calls = [];
  const { host, home, cleanup } = boot({ telemetrySnapshot: (n) => { calls.push(n); return { cost: { usd: 3 } }; } });
  try {
    const key = mkProject(home, '/live/unstarted');
    writeTicketsAt(home, key, [
      ticket('t1', { assignee: 'dev', startedAt: null }),
      ticket('t2', { assignee: 'seat-2', startedAt: Date.now() - HOUR, parked: true }),
      ticket('t3', { assignee: 'seat-3', startedAt: Date.now() - HOUR }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(res.open.length, 3);
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    assert.equal(byId.t1.stalled, false, 'ENTER: t1 was never dispatched');
    assert.deepEqual(byId.t3.cost, { usd: 3, reviewsUsd: null, rounds: 0, attribution: 'live', live: true },
      'ENTER: a started seat does read the snapshot');
    assert.equal(byId.t1.cost, null);
    assert.equal(byId.t2.cost, null, 'a parked ticket does not carry its seat\'s other work');
    assert.deepEqual(calls, ['seat-3']);
  } finally { cleanup(); }
});

test('tickets-viewer: one broken project does not hide the healthy ones', async () => {
  const { host, home, cleanup } = boot();
  try {
    const bad = mkProject(home, '/proj/broken');
    writeRawBoardAt(home, bad, 'nonsense');
    const good = mkProject(home, '/proj/good');
    writeTicketsAt(home, good, [ticket('t1')]);

    const res = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    assert.equal(res.ok, true, 'the list survives a corrupt member');
    const byKey = Object.fromEntries(res.projects.map((p) => [p.key, p]));
    assert.equal(byKey[good].open, 1);
    // The broken row carries an error INSTEAD of a count — a `0 open` here is
    // the exact false green this plugin is built to avoid.
    assert.equal(byKey[bad].open, undefined, 'a broken project must not report a count');
    assert.match(byKey[bad].error, /not valid JSON/);
  } finally { cleanup(); }
});

test('tickets-viewer: a directory with no team.json is not listed as a team', async () => {
  const { host, teams, cleanup } = boot();
  try {
    mkTeam(teams, 'alpha');
    fs.mkdirSync(path.join(teams, 'stray-dir'), { recursive: true });
    const res = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.deepEqual(res.teams.map((t) => t.team), ['alpha']);
  } finally { cleanup(); }
});

test('tickets-viewer: an UNREADABLE team.json is an error, not an absent team', async () => {
  const { host, teams, cleanup } = boot();
  try {
    // A directory where team.json exists but reading it fails. existsSync
    // answers false for EACCES/EPERM/ELOOP alike, so a probe built on it would
    // make this team VANISH — the same picture as a directory that was never a
    // team, for a team that is there and broken.
    const dir = path.join(teams, 'unreadable');
    fs.mkdirSync(dir, { recursive: true });
    // A directory in team.json's place: readFileSync fails EISDIR, and unlike
    // a chmod this behaves the same for a root-run suite.
    fs.mkdirSync(path.join(dir, 'team.json'), { recursive: true });
    mkTeam(teams, 'alpha');

    const list = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    const row = list.teams.find((t) => t.team === 'unreadable');
    assert.ok(row, 'the team must not disappear from the list');
    assert.match(row.error, /could not read team\.json/);
    assert.equal(row.project, undefined, 'a team that could not be read names no board');
  } finally { cleanup(); }
});

test('tickets-viewer: a team.json core would REJECT is warned about, not rendered healthy', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    // loadManifest throws on each of these, so the app cannot resolve this team
    // at all. The tickets are real and still shown — this is not a false green
    // about tickets — but a board with no warning would let an unusable team
    // look entirely fine.
    //
    // Since t304 the board is reached by PROJECT key, so an unusable manifest no
    // longer hides the tickets: they are found regardless, and the warning is
    // purely about the team beside them.
    const cases = [
      [{ root: '/proj/bad', lead: '', roles: { lead: {} } }, /"lead" is not a seat name/],
      [{ root: '/proj/bad', lead: 'lead', roles: [] }, /"roles" is not an object/],
      [{ root: '/proj/bad', lead: 'lead', roles: { hand: {} } }, /no "lead" role/],
    ];
    const key = mkProject(home, '/proj/bad');
    for (const [manifest, re] of cases) {
      const dir = mkTeam(teams, 'bad');
      fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify(manifest));
      writeTicketsAt(home, key, [ticket('t1')]);
      const res = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
      assert.equal(res.ok, true, 'the tickets are readable, so the board renders');
      assert.equal(res.open.length, 1, 'ENTER: the board under test actually has the row');
      assert.match(res.warning, re);
      const list = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
      assert.match(list.teams.find((t) => t.team === 'bad').warning, re);
    }

    // A manifest whose root is not absolute names no project at all, so it
    // cannot be matched to one — the team still warns, and the board it fails to
    // name is simply not this one.
    const relDir = mkTeam(teams, 'rel');
    fs.writeFileSync(path.join(relDir, 'team.json'),
      JSON.stringify({ root: 'relative/path', lead: 'lead', roles: { lead: {} } }));
    const rel = await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    assert.match(rel.teams.find((t) => t.team === 'rel').warning, /absolute path/);

    // The accept half, which is what catches a warning that fires on everything.
    const okDir = mkTeam(teams, 'good');
    writeTickets(okDir, [ticket('t1')]);
    const good = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(okDir)], 'desktop');
    assert.equal(good.warning, '', 'a manifest core accepts carries no warning');
  } finally { cleanup(); }
});

// ── containment ─────────────────────────────────────────────────────────────

test('tickets-viewer: a project key that escapes the projects root is REFUSED', async () => {
  const { host, home, cleanup } = boot();
  try {
    const real = mkProject(home, '/proj/alpha');
    // Assert the REFUSAL, not that some outside file survived: a test that only
    // checks "nothing was read" passes for an implementation that read the
    // wrong directory and found it empty.
    for (const name of ['.', '..', '../..', '../alpha', 'sub/alpha', '', null, 7]) {
      const res = await host.dispatch('tickets-viewer', 'board', [name], 'desktop');
      assert.equal(res.ok, false, `board(${JSON.stringify(name)}) must be refused`);
      assert.match(res.error, /valid project key/);
    }
    // `...` is deliberately NOT in that list. It resolves to a direct child of
    // the projects root, so containment has nothing to say about it — it is a
    // legal directory name that merely cannot name a project that exists. It is
    // refused one step later, by not existing, and so is any other absent key.
    // A nonexistent project rendering as an empty board is the same false green
    // as a corrupt one.
    for (const name of ['...', 'no-such-project']) {
      const res = await host.dispatch('tickets-viewer', 'board', [name], 'desktop');
      assert.equal(res.ok, false, `board(${JSON.stringify(name)}) must be refused`);
      assert.match(res.error, /no project/);
    }
    // The accept half, which is what catches an over-eager guard.
    const ok = await host.dispatch('tickets-viewer', 'board', [real], 'desktop');
    assert.equal(ok.ok, true, 'a real project key still opens');
  } finally { cleanup(); }
});

test('tickets-viewer: a WRITE cannot be aimed outside the projects root either', async () => {
  const { host, home, cleanup } = boot();
  try {
    const outside = path.join(home, 'escaped.json');
    for (const name of ['..', '../..', 'sub/alpha', '', null]) {
      const res = await host.dispatch('tickets-viewer', 'add',
        [{ project: name, spec: 'pwn' }], 'desktop');
      assert.equal(res.ok, false, `add(${JSON.stringify(name)}) must be refused`);
      assert.match(res.error, /valid project key/);
    }
    // The containment is asserted as an ABSENCE of the file a traversal would
    // have created, not only as a refusal: the refusal could be right for the
    // wrong reason while a write already happened.
    assert.equal(fs.existsSync(outside), false, 'no file was created outside projects/');
    assert.deepEqual(fs.readdirSync(home).sort(), ['teams'],
      'nothing was created under the home but the fixture teams dir');
  } finally { cleanup(); }
});

// ── stalled work is what the board is for ───────────────────────────────────

test('tickets-viewer: open tickets sort NEWEST first', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { openedAt: now - 2 * HOUR }),
      ticket('t2', { openedAt: now - 5 * HOUR }),
      ticket('t3', { openedAt: now - 30 * 1000 }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.deepEqual(res.open.map((t) => t.id), ['t3', 't1', 't2'],
      'the ticket just filed leads the board');
  } finally { cleanup(); }
});

// The ordering must key on when a ticket was OPENED, not on when it was last
// touched — otherwise chasing an old ticket teleports it to the top and the
// board reorders under the reader for a change that filed nothing.
test('tickets-viewer: activity on an old ticket does NOT move it to the top', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('old', { openedAt: now - 5 * HOUR, lastActivityAt: now - 1000 }),
      ticket('new', { openedAt: now - 30 * 1000, lastActivityAt: now - 30 * 1000 }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.deepEqual(res.open.map((t) => t.id), ['new', 'old'],
      'the freshly-touched OLD ticket stays below the newly-filed one');
  } finally { cleanup(); }
});

test('tickets-viewer: a ticket with no usable timestamp sorts to the TOP', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { openedAt: now - 5 * HOUR }),
      ticket('t2', { lastActivityAt: null, openedAt: null }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.open[0].id, 't2', 'an age that cannot be computed is itself worth looking at');
    assert.equal(res.open[0].quietMs, null);
    assert.equal(res.open[0].ageMs, null);
  } finally { cleanup(); }
});

test('tickets-viewer: lastActivityAt falls back to openedAt, as core measures it', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    // _sweepTickets reads `t.lastActivityAt || t.openedAt` — a ticket opened to
    // the backlog and never touched is quiet since it was opened, not unknown.
    writeTickets(dir, [ticket('t1', { lastActivityAt: null, openedAt: now - 3 * HOUR })]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.ok(res.open[0].quietMs >= 3 * HOUR - 5000, 'quiet since it was opened');
    assert.equal(res.open[0].stalled, true);
  } finally { cleanup(); }
});

test('tickets-viewer: a DONE ticket quiet past the window is not stalled; the same ticket open is', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    const quiet = { assignee: 'hand', startedAt: now - 3 * HOUR, lastActivityAt: now - 2 * HOUR };
    writeTickets(dir, [
      ticket('d1', { ...quiet, state: 'done', closedAt: now - 2 * HOUR }),
      ticket('o1', { ...quiet, state: 'open', closedAt: null }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const done = res.recent.find((t) => t.id === 'd1');
    assert.ok(done, 'the done ticket is in the recent list');
    assert.ok(done.quietMs >= 2 * HOUR - 5000);
    assert.equal(done.stalled, false);
    const open = res.open.find((t) => t.id === 'o1');
    assert.ok(open, 'the open ticket is on the board');
    assert.equal(open.stalled, true);
  } finally { cleanup(); }
});

test('tickets-viewer: a CANCELLED ticket quiet past the window is not stalled', () => {
  const now = Date.now();
  const quiet = ticket('c1', {
    assignee: 'hand', startedAt: now - 3 * HOUR, lastActivityAt: now - 2 * HOUR, closedAt: now - 2 * HOUR,
  });
  const stallMs = 30 * 60 * 1000;
  assert.equal(viewerEngine._internals.shape({ ...quiet, state: 'cancelled' }, now, stallMs).stalled, false);
  assert.equal(viewerEngine._internals.shape({ ...quiet, state: 'open', closedAt: null }, now, stallMs).stalled, true);
});

test('tickets-viewer: the stall threshold is the TEAM\'s watchdogMs, not a number of its own', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const now = Date.now();
    // 40 minutes quiet: stalled under the 30m default, NOT stalled for a team
    // that set a longer watchdog. A hardcoded threshold would contradict the
    // nudge the lead has already seen (or not seen).
    const quiet = { lastActivityAt: now - 40 * 60 * 1000 };

    const def = mkTeam(teams, 'default-team');
    writeTickets(def, [ticket('t1', quiet)]);
    // Precondition, not decoration: this case proves watchdogMs passes THROUGH,
    // so its fixture has to sit inside the clamp window. Widen the window (or
    // narrow this number) and the case would still pass while testing the clamp
    // instead of the pass-through.
    const wide = 4 * HOUR;
    assert.ok(wide > WATCHDOG_MIN_MS && wide < WATCHDOG_MAX_MS,
      'fixture must be unclamped for this case to be about pass-through');
    const slow = mkTeam(teams, 'slow-team', { watchdogMs: wide });
    writeTickets(slow, [ticket('t1', quiet)]);

    const a = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(def)], 'desktop');
    assert.equal(a.stallMs, 30 * 60 * 1000);
    assert.equal(a.open[0].stalled, true);

    const b = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(slow)], 'desktop');
    assert.equal(b.stallMs, 4 * HOUR);
    assert.equal(b.open[0].stalled, false, 'a team that widened its own window is not stalled here');
  } finally { cleanup(); }
});

test('tickets-viewer: watchdogMs is CLAMPED as core clamps it, in both directions', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const now = Date.now();
    // team-manifest's loadManifest clamps into [5m, 7d] at READ because
    // team.json is agent-writable. This plugin does not go through that loader,
    // so an unclamped board would disagree with the watchdog about the exact
    // number the whole surface is organised around.
    // Both fixtures are derived from the bounds rather than written beside
    // them: a hardcoded pair stops straddling the window the moment either
    // bound moves, and the case then passes without exercising a clamp.
    const below = WATCHDOG_MIN_MS / 300;
    const above = WATCHDOG_MAX_MS * 52;
    assert.ok(below < WATCHDOG_MIN_MS && above > WATCHDOG_MAX_MS,
      'fixtures must straddle the clamp window for this case to mean anything');
    // Quiet times likewise straddle the CLAMPED thresholds, not the raw ones.
    const tiny = mkTeam(teams, 'tiny', { watchdogMs: below });
    writeTickets(tiny, [ticket('t1', { lastActivityAt: now - WATCHDOG_MIN_MS / 2 })]);
    const huge = mkTeam(teams, 'huge', { watchdogMs: above });
    writeTickets(huge, [ticket('t1', { lastActivityAt: now - WATCHDOG_MAX_MS * 4 })]);

    const a = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(tiny)], 'desktop');
    assert.equal(a.stallMs, WATCHDOG_MIN_MS, 'below the floor reads as the floor');
    assert.equal(a.open[0].stalled, false, 'quiet under the FLOORED threshold is not stalled');

    const b = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(huge)], 'desktop');
    assert.equal(b.stallMs, WATCHDOG_MAX_MS, 'above the ceiling reads as the ceiling');
    assert.equal(b.open[0].stalled, true, 'quiet past the CAPPED threshold is stalled');
  } finally { cleanup(); }
});

test('tickets-viewer: a non-finite watchdogMs cannot empty the stalled column', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const now = Date.now();
    // JSON.parse('1e400') is Infinity: typeof "number", > 0, and every
    // `stalled` on the board becomes false while core keeps nudging on 30m.
    // The silent direction — the board would look calm, not broken.
    const inf = mkTeam(teams, 'inf');
    fs.writeFileSync(path.join(teams, 'inf', 'team.json'),
      '{"name":"inf","root":"/proj/inf","lead":"lead","roles":{"lead":{}},"watchdogMs":1e400}');
    writeTickets(inf, [ticket('t1', { lastActivityAt: now - 5 * HOUR })]);

    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(inf)], 'desktop');
    assert.ok(Number.isFinite(res.stallMs), 'the threshold is always a real number');
    assert.equal(res.stallMs, DEFAULT_STALL_MS, 'a non-finite value reads as absent, as in loadManifest');
    assert.equal(res.open[0].stalled, true, 'a ticket quiet for 5h is stalled whatever team.json claims');
  } finally { cleanup(); }
});

test('tickets-viewer: an UNASSIGNED open ticket is backlog, never stalled', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    // _sweepTickets skips `t.assignee == null` outright — "backlog/closed
    // exempt" — because there is no seat to nudge. A board that flagged these
    // would show a stall core can neither produce nor clear, and the action it
    // asks for (chase the seat) is the wrong one: there is no seat.
    writeTickets(dir, [
      ticket('t1', { assignee: null, lastActivityAt: now - 40 * HOUR }),
      ticket('t2', { assignee: 'hand', lastActivityAt: now - 5 * HOUR }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    assert.equal(byId.t1.stalled, false, 'an unassigned ticket has nobody to have gone quiet');
    assert.equal(byId.t1.backlog, true, 'it is backlog, which is its own state');
    // The age is still computed and still shown — knowing a backlog ticket has
    // sat for two days is the useful part; calling it a stall is not.
    assert.ok(byId.t1.quietMs >= 39 * HOUR, 'backlog age is still measured');
    assert.equal(byId.t2.stalled, true, 'an assigned ticket past the threshold still stalls');
    assert.equal(byId.t2.backlog, false);

    assert.equal(res.counts.backlog, 1);
    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    const row = list.projects.find((p) => p.key === keyOfTeam(dir));
    // The two chips are separate numbers on purpose: assign versus chase.
    assert.equal(row.stalled, 1, 'the sidebar stall count excludes backlog too');
    assert.equal(row.backlog, 1);
  } finally { cleanup(); }
});

test('tickets-viewer: a PARKED open ticket is parked, never stalled (t174)', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    // Core exempts a parked ticket from the sweep the same way it exempts
    // backlog, so flagging it here would invent a stall core can neither
    // produce nor clear. The distinguishing fixture: t1 is ASSIGNED, so only
    // the parked term can be exempting it — with an unassigned one the backlog
    // exemption would answer the same and prove nothing.
    writeTickets(dir, [
      ticket('t1', { assignee: 'hand', parked: true, lastActivityAt: now - 40 * HOUR }),
      ticket('t2', { assignee: 'hand', lastActivityAt: now - 5 * HOUR }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    assert.equal(byId.t1.parked, true);
    assert.equal(byId.t1.stalled, false, 'nothing was dispatched, so quiet is expected');
    assert.equal(byId.t1.backlog, false, 'it HAS an assignee — parked and backlog are different rows');
    assert.equal(byId.t2.parked, false, 'an ordinary ticket carries the flag as false, not undefined');
    assert.equal(byId.t2.stalled, true);
    assert.equal(res.counts.parked, 1);
    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    const row = list.projects.find((p) => p.key === keyOfTeam(dir));
    assert.equal(row.stalled, 1, 'the sidebar stall count excludes parked too');
    assert.equal(row.parked, 1);
  } finally { cleanup(); }
});

// t534. `shape()` is an allowlist, so a field core writes reaches this board
// only by being named in it — and neither merge field was, which is how the GUI
// came to show neither mark after t531 and t533 put both on the two TEXT boards.
//
// Asserted on OPEN and CLOSED rows alike because the closed one is not an edge
// case here: the loop merges after `task done` and an ACCEPT verdict, so a
// deferred or failed merge is normally read in the recently-closed block, and a
// pin that only covered `res.open` would leave the common case unguarded.
test('tickets-viewer: both merge fields cross to the board, open and closed alike (t534)', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { mergeWaiting: 'suite-in-flight' }),
      ticket('t2', { mergeError: 'clean-tree' }),
      // Both at once: the retry re-entered, deferred once, then hit a terminal
      // arm. Nothing in core forbids the pair, so the board must carry both
      // rather than letting one field stand in for the other.
      ticket('t3', { mergeWaiting: 'suite-in-flight', mergeError: 'suite-red' }),
      // The ordinary row, and the control for every assertion below: it proves
      // the two fields read EMPTY rather than proving the fixture never landed.
      ticket('t4'),
      ticket('t5', { state: 'done', closedAt: now - HOUR, mergeError: 'push-failed' }),
      ticket('t6', { state: 'done', closedAt: now - HOUR, mergeWaiting: 'suite-in-flight' }),
      ticket('t7', { state: 'done', closedAt: now - HOUR, mergeWaiting: 'merging', mergeWaitingHome: { since: now, limitMin: 41 } }),
      ticket('t8', { state: 'done', closedAt: now - HOUR, mergeWaiting: 'testing-candidate', mergeWaitingHome: { since: now, limitMin: 41 } }),
    ]);

    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries([...res.open, ...res.recent].map((t) => [t.id, t]));
    // ENTER: every assertion below reads through this reduction, and four of the
    // eight rows are CLOSED — a board that dropped the recent block would leave
    // the closed-row assertions asserting nothing.
    for (const id of ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8']) {
      assert.ok(byId[id], `${id} must survive into the board`);
    }

    assert.strictEqual(byId.t1.mergeWaiting, 'suite-in-flight');
    assert.strictEqual(byId.t2.mergeError, 'clean-tree');
    assert.strictEqual(byId.t3.mergeWaiting, 'suite-in-flight');
    assert.strictEqual(byId.t3.mergeError, 'suite-red');
    assert.strictEqual(byId.t5.mergeError, 'push-failed', 'a closed row carries the failure');
    assert.strictEqual(byId.t6.mergeWaiting, 'suite-in-flight', 'and a closed row the deferral');
    assert.deepStrictEqual([byId.t7.mergeWaiting, byId.t7.mergeHomeMin, byId.t6.mergeHomeMin], ['merging', 41, null]);
    assert.deepStrictEqual([byId.t8.mergeWaiting, byId.t8.mergeHomeMin], ['testing-candidate', 41]);

    // The stored string VERBATIM, not a phrase of the viewer's own: both text
    // boards render the step and the reason as core wrote them, and a board
    // that substituted its own wording would assert a state the record does not
    // carry.
    assert.strictEqual(byId.t2.mergeError, 'clean-tree', 'the failing STEP, not a rephrasing');

    // Absent means empty string, not undefined — the renderer branches on
    // truthiness, and `undefined` would render the same but leaves the row
    // shape disagreeing with every other string field shape() emits.
    assert.strictEqual(byId.t4.mergeWaiting, '');
    assert.strictEqual(byId.t4.mergeError, '');
    // And the two stay INDEPENDENT: a waiting merge must not read as a failed
    // one, which is the whole reason core keeps them as separate fields.
    assert.strictEqual(byId.t1.mergeError, '', 'a deferred merge is not a failure');
    assert.strictEqual(byId.t2.mergeWaiting, '', 'and a failed one is not still queued');
  } finally { cleanup(); }
});

test('tickets-viewer: an UNSTARTED open ticket is never stalled, however assigned (t329)', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    // The third exemption in core's gate, and the one an `assignee` test cannot
    // stand in for: `add` writes the ROLE NAME into `assignee`, so a ticket the
    // lead filed and never dispatched is assigned, quiet forever, and past any
    // threshold — 28 of them on the real board the day this landed. Core skips
    // them (`!ticketStarted(t)`); a board that flagged them would show 28 stalls
    // core can neither produce nor clear, for seats that do not exist.
    //
    // Every fixture below is ASSIGNED and past the threshold, so `assignee` and
    // the threshold can exempt none of them — only started-ness separates them.
    const fixtures = [
      // Filed, never dispatched: the key is PRESENT and null.
      ticket('t1', { assignee: 'hand', startedAt: null, lastActivityAt: now - 40 * HOUR }),
      // Dispatched, then went quiet: the stall the board exists to show.
      ticket('t2', { assignee: 'hand', startedAt: now - 6 * HOUR, lastActivityAt: now - 5 * HOUR }),
      // The legacy shape, and the arm of ticketStarted that is easiest to drop:
      // records predating `startedAt` have NO such key and were all dispatched,
      // so key-absent reads as STARTED. Getting this wrong empties the stalled
      // column of the oldest tickets — silently, since an absent stall looks
      // like a calm board.
      ticket('t3', { assignee: 'hand', lastActivityAt: now - 5 * HOUR }),
      // Second reading for a record _repinTicketToSeat left with a null
      // startedAt but a `role`: still started.
      ticket('t4', { assignee: 'seat-1', role: 'hand', startedAt: null, lastActivityAt: now - 5 * HOUR }),
    ];
    // Asserted on the FIXTURES, before they are written, and never on a shaped
    // row: `shape()` returns a fresh object literal that carries no `startedAt`
    // key for ANY input, so the same check against a board row is satisfied by
    // every fixture alike and can never fail. What it has to catch is someone
    // giving the `ticket()` helper a default `startedAt`, which would silently
    // turn t3 into a non-legacy fixture and delete the legacy-arm coverage
    // below while every assertion kept passing.
    assert.strictEqual(Object.prototype.hasOwnProperty.call(fixtures[2], 'startedAt'), false,
      'the legacy fixture must have NO startedAt key, or it stops exercising the absent-key arm');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(fixtures[0], 'startedAt'), true,
      'and the undispatched fixture must HAVE the key, or it is the legacy shape by accident');
    writeTickets(dir, fixtures);

    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    // ENTER: every assertion below reads through this reduction, and the
    // interesting row is the unstarted one — a board that dropped it would let
    // the rest of the test pass while proving nothing.
    assert.ok(byId.t1, 'the unstarted ticket must survive into the board');

    assert.equal(byId.t1.stalled, false, 'nothing was ever dispatched, so quiet is expected');
    assert.equal(byId.t1.backlog, false, 'it HAS an assignee — unstarted and backlog are different rows');
    assert.equal(byId.t1.parked, false, 'and it is not parked either');
    // Still measured and still shown: how long a filed ticket has sat is worth
    // seeing, it is just not a stall.
    assert.ok(byId.t1.quietMs >= 39 * HOUR, 'the age of an undispatched ticket is still measured');

    assert.equal(byId.t2.stalled, true, 'a dispatched ticket past the threshold still stalls');
    assert.equal(byId.t3.stalled, true, 'an absent startedAt key reads as STARTED, as in core');
    assert.equal(byId.t4.stalled, true, 'a `role` is the second reading of started-ness');

    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    const row = list.projects.find((p) => p.key === keyOfTeam(dir));
    assert.equal(row.stalled, 3, 'the sidebar stall count excludes the unstarted one too');
  } finally { cleanup(); }
});

test('tickets-viewer: an already-nudged stall is marked as such', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { lastActivityAt: now - 5 * HOUR, nudgedAt: now - HOUR }),
      ticket('t2', { lastActivityAt: now - 4 * HOUR }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    // "Nobody has chased this" and "it was chased and is still quiet" are
    // different problems for a lead.
    assert.equal(byId.t1.nudged, true);
    assert.equal(byId.t2.nudged, false);
  } finally { cleanup(); }
});

// ── the other columns ───────────────────────────────────────────────────────

test('tickets-viewer: the artifact path crosses, and its ABSENCE is representable', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [
      ticket('t1', { taskDir: 'tasks/some-task' }),
      ticket('t2'), // extractTaskDir found nothing — the field is simply absent
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    assert.equal(byId.t1.taskDir, 'tasks/some-task');
    assert.equal(byId.t2.taskDir, '', 'an absent taskDir is an empty string, never undefined');
  } finally { cleanup(); }
});

test('tickets-viewer: the spec body crosses whole, and its absence is representable', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    // Long enough that any "reasonable" engine-side cap would bite: a real spec
    // runs to a couple of KB of implementation detail.
    const long = `tasks/deep-work — do the thing\n\n- step one\n- step two\n\n${'x'.repeat(4000)}`;
    writeTickets(dir, [ticket('t1', { spec: long }), ticket('t2', { spec: null })]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    // Deliberately NOT truncated here. A JS-side cap drops content with nothing
    // on screen to say so; the display limit belongs in CSS, where the rest of
    // the body is a scroll away rather than gone. Since t304 the editor reads
    // this field too, so a truncation here would be SAVED BACK as the spec.
    assert.equal(byId.t1.spec, long);
    assert.equal(byId.t2.spec, '', 'an absent spec is an empty string, never undefined');
  } finally { cleanup(); }
});

test('tickets-viewer: an unassigned ticket keeps an empty assignee rather than a placeholder', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [ticket('t1', { assignee: null })]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    // The wording of "unassigned" belongs to the renderer; baking it in here
    // would put a user-facing string in the engine and hide the null.
    assert.equal(res.open[0].assignee, '');
  } finally { cleanup(); }
});

// Core re-pins `assignee` to a concrete seat at delivery and keeps the filed ROLE
// in `role`. Both boards render the role, so a viewer rendering the pin raw names
// a seat for the same ticket the others call `hand`. `assignee` stays raw because
// `stalled`/`backlog` key off "is anyone on the hook", which is what it answers.
test('tickets-viewer: a re-pinned ticket shows the ROLE it was filed under, not the seat pin', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [
      ticket('t1', { assignee: 'team-hand-9', role: 'hand' }),
      ticket('t2', { assignee: 'team-hand-9' }),   // no role — the un-pinned shape
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    assert.equal(byId.t1.shownFor, 'hand', 'the role is what the board shows');
    assert.equal(byId.t1.assignee, 'team-hand-9', 'the pin survives for stall/backlog logic');
    assert.equal(byId.t1.backlog, false, 'ENTER: a pinned ticket is not backlog');
    assert.equal(byId.t2.shownFor, 'team-hand-9',
      'with no role there is nothing to prefer — the pin is the only name it has');
  } finally { cleanup(); }
});

// ── recently closed, on core's terms ────────────────────────────────────────

test('tickets-viewer: recently-closed is DONE only, newest first, inside a 24h window', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { state: 'done', closedAt: now - 2 * HOUR }),
      ticket('t2', { state: 'done', closedAt: now - HOUR }),
      ticket('t3', { state: 'done', closedAt: now - 40 * HOUR }),   // outside the window
      ticket('t4', { state: 'cancelled', closedAt: now - HOUR }),   // never in this section
      ticket('t5'),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.deepEqual(res.recent.map((t) => t.id), ['t2', 't1']);
    assert.deepEqual(res.open.map((t) => t.id), ['t5'], 'closed tickets never appear as open');
    // Counted separately: one number answers neither "what did we ship" nor
    // "what did we drop".
    assert.equal(res.counts.done, 3);
    assert.equal(res.counts.cancelled, 1);
  } finally { cleanup(); }
});

test('tickets-viewer: recently-closed is capped, and says how many it left out', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    const many = [];
    for (let i = 1; i <= 14; i++) many.push(ticket(`t${i}`, { state: 'done', closedAt: now - i * 60 * 1000 }));
    writeTickets(dir, many);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.recent.length, 10, 'core\'s RECENT_DONE_CAP');
    assert.equal(res.counts.recentOver, 4);
  } finally { cleanup(); }
});

test('tickets-viewer: a done ticket the loop has not finished is listed first, whatever its place, unless its step is over 14 days old', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    const DAY = 24 * HOUR;
    const done = (id, ago, over) => ticket(id, { state: 'done', closedAt: now - ago, lastActivityAt: now - ago, ...over });
    const stopped = (ago) => ({ events: [{ kind: 'escalated', by: 'ticket-loop', at: now - ago, step: 'review: spawn' }] });
    const rows = [];
    for (let i = 1; i <= 12; i++) rows.push(done(`t${i}`, i * 60 * 1000, { closedOut: true }));
    rows.push(
      done('t20', 3 * DAY, stopped(3 * DAY)),
      done('t21', 20 * DAY, stopped(20 * DAY)),
      done('t22', 3 * DAY, { closedOut: true }),
      done('t23', 3 * DAY),
      done('t24', 20 * DAY, { mergeWaiting: 'queued', events: [{ kind: 'retry', by: 'lead', at: now - 2 * HOUR }] }),
      done('t25', 2 * DAY, { mergeWaiting: 'queued' }),
      done('t26', 90 * 1000, { mergeWaiting: 'queued', reviewedAt: now - 60 * 1000 }),
      done('t27', 134 * DAY, { mergeError: 'suite' }),
    );
    writeTickets(dir, rows);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.deepEqual(res.recent.map((t) => t.id), ['t26', 't25', 't20', 't24', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']);
    assert.deepEqual(res.recent.slice(0, 4).map((t) => t.ticketStep.text), ['accepted: merge queued (1m)', 'accepted: merge queued', 'stopped: needs the lead (review: spawn) (3d)', 'accepted: merge queued (2h)']);
    assert.equal(res.counts.recentOver, 2, 'only the finished rows of the last 24 h are counted as left out');
    assert.equal(res.counts.done, 20);
  } finally { cleanup(); }
});

test('tickets-viewer: an unfinished ticket past 14 days still shows inside the ordinary limits', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { state: 'done', closedAt: now - 1000, closedOut: true }),
      ticket('t2', { state: 'done', closedAt: now - 2 * HOUR, mergeWaiting: 'queued', reviewedAt: now - 20 * 24 * HOUR }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.deepEqual(res.recent.map((t) => [t.id, t.ticketStep.text]), [['t1', 'done'], ['t2', 'accepted: merge queued (20d)']]);
  } finally { cleanup(); }
});

test('tickets-viewer: a state this app never writes is surfaced, not swallowed', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [ticket('t1'), ticket('t2', { state: 'archived' })]);
    const res = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(res.open.length, 1);
    // Invisible in every other listing too — the board is where it shows up.
    assert.equal(res.counts.unknownState, 1);
  } finally { cleanup(); }
});

test('tickets-viewer: the per-project open count agrees with the board it opens', async () => {
  const { host, teams, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    const now = Date.now();
    writeTickets(dir, [
      ticket('t1', { lastActivityAt: now - 5 * HOUR }),
      ticket('t2', { lastActivityAt: now - 10 * 1000 }),
      ticket('t3', { state: 'done', closedAt: now }),
    ]);
    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    const row = list.projects.find((p) => p.key === keyOfTeam(dir));
    const board = await host.dispatch('tickets-viewer', 'board', [keyOfTeam(dir)], 'desktop');
    assert.equal(row.open, board.open.length, 'the sidebar count is the board it opens');
    assert.equal(row.stalled, board.open.filter((t) => t.stalled).length);
    assert.equal(row.stalled, 1);
  } finally { cleanup(); }
});

// ── the project's own identity ──────────────────────────────────────────────

test('tickets-viewer: a .project marker is believed only when it still hashes to its directory', async () => {
  const { host, home, cleanup } = boot();
  try {
    // The honest case: the marker names the path this directory is named for.
    const good = mkProject(home, '/proj/honest');
    fs.writeFileSync(path.join(home, 'projects', good, '.project'),
      JSON.stringify({ path: '/proj/honest' }));
    // The stale case: a marker left behind by a checkout that MOVED. Its path
    // hashes to a different directory, so displaying it would name a project
    // whose tickets these are not.
    const stale = mkProject(home, '/proj/moved');
    fs.writeFileSync(path.join(home, 'projects', stale, '.project'),
      JSON.stringify({ path: '/somewhere/else' }));
    assert.notEqual(keyFor(home, '/somewhere/else'), stale,
      'ENTER: the stale marker must really hash elsewhere, or this case proves nothing');

    const list = await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    const byKey = Object.fromEntries(list.projects.map((p) => [p.key, p]));
    assert.equal(byKey[good].root, '/proj/honest', 'a marker that checks out is used');
    assert.equal(byKey[stale].root, '', 'a marker that does not is discarded, not displayed');
  } finally { cleanup(); }
});

test('tickets-viewer: a team manifest OUTRANKS a .project marker', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    // Core writes team.json; nothing in the app writes .project. When the two
    // disagree the authored one wins, or a stale marker would rename a live
    // project under the operator.
    const dir = mkTeam(teams, 'alpha');
    const key = keyOfTeam(dir);
    fs.mkdirSync(path.join(home, 'projects', key), { recursive: true });
    fs.writeFileSync(path.join(home, 'projects', key, '.project'),
      JSON.stringify({ path: '/a/lie' }));

    const board = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(board.root, '/proj/alpha', 'the manifest is the authored source of truth');
  } finally { cleanup(); }
});

// ── the write half ──────────────────────────────────────────────────────────
//
// Every case here asserts the BOARD ON DISK changed, re-read through onDisk().
// A handler that returned `{ok:true}` and wrote nothing satisfies a
// return-value assertion perfectly, so the return value is never the evidence.

test('tickets-viewer: add writes a ticket to the project board, with no team anywhere', async () => {
  const { host, home, teams, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/checkout');
    assert.deepEqual(fs.readdirSync(teams), [], 'ENTER: no team exists — this is the solo path');
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'tasks/the-work — do the thing\n\nbody' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(res.id, 't1', 'the first ticket on an empty board');

    const board = onDisk(home, key);
    assert.equal(board.length, 1, 'the record reached the disk, not just the response');
    const t = board[0];
    // The record must be one session-manager would have written, field for
    // field: another reader (the CLI, the intent path, clodex-team) reads this
    // file, and a viewer-shaped record is a record they mis-handle.
    assert.equal(t.id, 't1');
    assert.equal(t.title, 'tasks/the-work — do the thing', 'the title is the first non-empty line');
    assert.equal(t.spec, 'tasks/the-work — do the thing\n\nbody');
    assert.equal(t.state, 'open');
    assert.equal(t.assignee, '', 'no assignee given, so it opens to the backlog');
    assert.equal(t.opener, VIEWER_ACTOR);
    assert.equal(t.closedAt, null);
    assert.equal(t.nudgedAt, null);
    assert.equal(t.taskDir, 'tasks/the-work', 'the artifact link is extracted from the first line');
    assert.ok(Number.isFinite(t.openedAt) && Number.isFinite(t.lastActivityAt));
    // `parked: false` is a state core never writes and every reader tests for
    // truthiness — storing one would be a shape core cannot produce.
    assert.equal('parked' in t, false, 'an unparked ticket carries NO parked key');
    // The key is written EXPLICITLY, against the convention `parked` follows one
    // line up, and that asymmetry is the whole point: `ticketStarted` reads an
    // absent `startedAt` as a pre-upgrade record that the old `add` dispatched,
    // so omitting it here would file every viewer-minted ticket as already
    // STARTED — from the writer that also reads that shape as legacy.
    assert.equal('startedAt' in t, true, 'the key is explicit, or a fresh ticket reads as legacy-started');
    assert.equal(t.startedAt, null, 'nothing was dispatched, so nothing started');
  } finally { cleanup(); }
});

test('tickets-viewer: a ticket added WITH an assignee is stamped as started (t329)', async () => {
  const { host, home, sessions, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/add-started');
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);
    const before = Date.now();

    // This is where the viewer parts from core's `add`, which always writes
    // null: core split dispatch out into `_taskStart`, but the viewer DELIVERS
    // the spec in this same call. A delivered spec whose record says unstarted
    // is exempt from the stall gate and from core's watchdog for as long as the
    // seat holds it — the silent direction, and worse than over-flagging.
    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'do it', assignee: 'hand-1' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'ENTER: the spec was actually delivered — that is what makes it started');

    const t = onDisk(home, key)[0];
    assert.ok(t.startedAt >= before, 'a delivered ticket records WHEN it started');
    assert.equal(viewerEngine._internals.ticketStarted(t), true,
      'and reads as started, so the stall gate can still see it go quiet');
  } finally { cleanup(); }
});

test('tickets-viewer: add honours the archive meta high-water over a lower board max', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/meta');
    writeTicketsAt(home, key, [ticket('t1'), ticket('t3', { state: 'done', closedAt: Date.now() })]);
    fs.writeFileSync(path.join(home, 'projects', key, 'tickets-archive.meta.json'), JSON.stringify({ maxId: 40 }));
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec: 'next' }], 'desktop');
    assert.equal(res.id, 't41');
    assert.deepEqual(onDisk(home, key).map((t) => t.id), ['t1', 't3', 't41']);
  } finally { cleanup(); }
});

function writeArchiveAt(home, key, lines) {
  fs.writeFileSync(path.join(home, 'projects', key, 'tickets-archive.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

function archiveOpsAt(home, key) {
  return fs.readFileSync(path.join(home, 'projects', key, 'tickets-archive.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

test('tickets-viewer: add refuses when the archive meta exists but cannot be read', { skip: process.getuid && process.getuid() === 0 }, async (t) => {
  const { host, home, cleanup } = boot();
  const metaFile = () => path.join(home, 'projects', key, 'tickets-archive.meta.json');
  let key;
  t.after(() => { try { fs.chmodSync(metaFile(), 0o600); } catch (_) {} cleanup(); });
  key = mkProject(home, '/solo/meta-eacces');
  writeTicketsAt(home, key, [ticket('t1')]);
  fs.writeFileSync(metaFile(), JSON.stringify({ maxId: 40 }));
  fs.chmodSync(metaFile(), 0o000);
  assertWritesLandInFixture(home, key);
  const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec: 'next' }], 'desktop');
  assert.equal(res.ok, false);
  assert.match(res.error, /EACCES/);
  assert.deepEqual(onDisk(home, key).map((x) => x.id), ['t1'], 'no id was issued');
});

test('tickets-viewer: editSpec on an archived ticket restores it, then edits it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/restore');
    const archived = ticket('t4', { state: 'done', closedAt: 1_700_000_000_000, report: 'r' });
    writeTicketsAt(home, key, [ticket('t9')]);
    writeArchiveAt(home, key, [{ op: 'archive', at: 'x', row: archived }]);
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'editSpec', [{ project: key, id: 't4', spec: 'fixed record' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    const back = onDisk(home, key).find((x) => x.id === 't4');
    assert.ok(back, 'the row is back on the board');
    assert.equal(back.spec, 'fixed record');
    assert.equal(back.report, 'r', 'with its other fields');
    assert.deepEqual(archiveOpsAt(home, key).map((o) => o.op), ['archive', 'restore'], "the archive's last op for t4 is restore");
    assert.equal(archiveOpsAt(home, key)[1].id, 't4');
  } finally { cleanup(); }
});

test('tickets-viewer: counts, closed, search and detail read archived rows too', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/history');
    writeTicketsAt(home, key, [ticket('t9'), ticket('t8', { state: 'cancelled', closedAt: 1_700_000_000_000 }), ticket('t3')]);
    writeArchiveAt(home, key, [
      { op: 'archive', at: 'x', row: ticket('t4', { state: 'done', closedAt: 1_700_000_000_000, spec: 'zorblax' }) },
      { op: 'archive', at: 'x', row: ticket('t3', { state: 'done', closedAt: 1_700_000_000_000 }) },
      { op: 'restore', at: 'x', id: 't3' },
    ]);
    const b = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(b.counts.done, 1, 'the archived done row is counted; the restored one is not');
    assert.equal(b.counts.cancelled, 1, 'ENTER: the board row is still counted');
    const c = await host.dispatch('tickets-viewer', 'closed', [{ project: key }], 'desktop');
    assert.deepEqual(c.rows.map((r) => r.id).sort(), ['t4', 't8']);
    assert.equal(c.total, 2);
    const s = await host.dispatch('tickets-viewer', 'search', [{ project: key, q: 'zorblax' }], 'desktop');
    assert.deepEqual(s.hits.map((h) => h.id), ['t4']);
    const d = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't4' }], 'desktop');
    assert.equal(d.ok, true, d.error);
    assert.equal(d.ticket.id, 't4');
    assert.deepEqual(onDisk(home, key).map((x) => x.id), ['t9', 't8', 't3'], 'reading restored nothing');
  } finally { cleanup(); }
});

test('tickets-viewer: a crashed half-restore stays visible in detail, and editSpec repairs it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/half-restore');
    writeTicketsAt(home, key, [ticket('t9')]);
    writeArchiveAt(home, key, [
      { op: 'archive', at: 'x', row: ticket('t4', { state: 'done', closedAt: 1_700_000_000_000 }) },
      { op: 'restore', at: 'x', id: 't4' },
    ]);
    assertWritesLandInFixture(home, key);
    const d = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't4' }], 'desktop');
    assert.equal(d.ok, true, d.error);
    assert.equal(d.ticket.id, 't4');
    const res = await host.dispatch('tickets-viewer', 'editSpec', [{ project: key, id: 't4', spec: 'fixed record' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(onDisk(home, key).map((x) => [x.id, x.spec]), [['t9', ticket('t9').spec], ['t4', 'fixed record']]);
    assert.deepEqual(archiveOpsAt(home, key).map((o) => o.op), ['archive', 'restore'], 'the repair writes no second restore line');
  } finally { cleanup(); }
});

test('tickets-viewer: add floors the id at the highest id ever archived when the meta is garbage', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/garbage-meta');
    writeTicketsAt(home, key, [ticket('t1'), ticket('t3', { state: 'done', closedAt: Date.now() })]);
    writeArchiveAt(home, key, [
      { op: 'archive', at: 'x', row: ticket('t20', { state: 'done', closedAt: 1_700_000_000_000 }) },
      { op: 'archive', at: 'x', row: ticket('t50', { state: 'done', closedAt: 1_700_000_000_000 }) },
      { op: 'restore', at: 'x', id: 't50' },
    ]);
    fs.writeFileSync(path.join(home, 'projects', key, 'tickets-archive.meta.json'), 'garbage');
    assertWritesLandInFixture(home, key);
    const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec: 'next' }], 'desktop');
    assert.equal(res.id, 't51');
  } finally { cleanup(); }
});

test('tickets-viewer: the archive scan is cached on an unchanged file and re-read after an append', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/archive-cache');
    const dir = path.join(home, 'projects', key);
    writeTicketsAt(home, key, [ticket('t9')]);
    writeArchiveAt(home, key, [{ op: 'archive', at: 'x', row: ticket('t4', { state: 'done', closedAt: 1_700_000_000_000 }) }]);
    const first = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    const scan = viewerEngine._internals.scanArchiveAt(dir);
    const second = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.strictEqual(viewerEngine._internals.scanArchiveAt(dir), scan, 'an unchanged archive is not re-parsed');
    assert.deepEqual(second.counts, first.counts);
    assert.equal(first.counts.done, 1, 'ENTER: the archived row is counted');
    fs.appendFileSync(path.join(dir, 'tickets-archive.jsonl'), `${JSON.stringify({ op: 'archive', at: 'x', row: ticket('t5', { state: 'done', closedAt: 1_700_000_000_000 }) })}\n`);
    assert.notStrictEqual(viewerEngine._internals.scanArchiveAt(dir), scan, 'an appended archive is re-parsed');
    const third = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(third.counts.done, 2, 'the appended row is counted');
  } finally { cleanup(); }
});

test('tickets-viewer: add refuses when the archive file exists but cannot be read', { skip: process.getuid && process.getuid() === 0 }, async (t) => {
  const { host, home, cleanup } = boot();
  const archiveFile = () => path.join(home, 'projects', key, 'tickets-archive.jsonl');
  let key;
  t.after(() => { try { fs.chmodSync(archiveFile(), 0o600); } catch (_) {} cleanup(); });
  key = mkProject(home, '/solo/archive-eacces');
  writeTicketsAt(home, key, [ticket('t1')]);
  writeArchiveAt(home, key, [{ op: 'archive', at: 'x', row: ticket('t40', { state: 'done', closedAt: 1_700_000_000_000 }) }]);
  fs.chmodSync(archiveFile(), 0o000);
  assertWritesLandInFixture(home, key);
  const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec: 'next' }], 'desktop');
  assert.equal(res.ok, false);
  assert.match(res.error, /EACCES/);
  assert.match(res.error, /tickets-archive\.jsonl/);
  assert.deepEqual(onDisk(home, key).map((x) => x.id), ['t1'], 'no id was issued');
});

test('tickets-viewer: add mints the next id over the WHOLE board, closed records included', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/ids');
    // An id is a public reference — branch names, artifact dirs, commit
    // messages — so reusing a closed ticket's id still resolves, to the wrong
    // work. max+1 over every record, not over the open ones.
    writeTicketsAt(home, key, [
      ticket('t1', { state: 'done', closedAt: Date.now() }),
      ticket('t7', { state: 'cancelled', closedAt: Date.now() }),
      ticket('t3'),
    ]);
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec: 'next' }], 'desktop');
    assert.equal(res.id, 't8', 'the cancelled t7 still holds its number');
    assert.deepEqual(onDisk(home, key).map((t) => t.id), ['t1', 't7', 't3', 't8']);
  } finally { cleanup(); }
});

test('tickets-viewer: add DELIVERS the spec to a live assignee, and says when it could not', async () => {
  const { host, home, sessions, injected, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/deliver');
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);

    const live = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'do the thing', assignee: 'hand-1' }], 'desktop');
    assert.equal(live.ok, true, live.error);
    assert.equal(live.delivered, true);
    // The seat must be TOLD, in the shape core uses, or an assignment nobody
    // saw looks exactly like one that was picked up.
    assert.deepEqual(injected.map((i) => ({ name: i.name, text: i.text })),
      [{ name: 'hand-1', text: `[ticket t1] ${viewerCloseLine('t1')}do the thing` }]);
    assert.equal(onDisk(home, key)[0].assignee, 'hand-1', 'and the record says who holds it');

    // The seat is not running. The ticket is still written — that is the point
    // of a backlog — but the caller is told nobody was notified, because this
    // is the half-success an ok/error pair cannot express.
    const dead = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'later', assignee: 'ghost' }], 'desktop');
    assert.equal(dead.ok, true, 'a ticket for an absent seat is still a ticket');
    assert.equal(dead.delivered, false, 'and the caller learns it was not delivered');
    assert.equal(injected.length, 1, 'nothing was sent to a session that does not exist');
    assert.equal(onDisk(home, key).length, 2, 'the record is on disk regardless');
  } finally { cleanup(); }
});

test('tickets-viewer: add refuses an empty spec, and writes nothing', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/empty');
    writeTicketsAt(home, key, [ticket('t1')]);
    const before = fs.readFileSync(boardFileFor(home, key), 'utf8');

    for (const spec of ['', '   ', '\n\n', null, undefined]) {
      const res = await host.dispatch('tickets-viewer', 'add', [{ project: key, spec }], 'desktop');
      assert.equal(res.ok, false, `add(${JSON.stringify(spec)}) must be refused`);
      assert.match(res.error, /needs a spec/);
    }
    // The refusal is only worth anything if the board is untouched: a refusal
    // that still rewrote the file would have bumped ids and timestamps.
    assert.equal(fs.readFileSync(boardFileFor(home, key), 'utf8'), before,
      'a refused add leaves the registry byte-identical');
  } finally { cleanup(); }
});

// t339: core's `task respec` records each supersession on the ticket. The board
// is the surface the lead actually reads, so it carries the COUNT — a history
// no reader ever surfaces satisfies "show the spec was superseded" literally and
// not actually. A count, not the entries: the row renders no titles.
test('tickets-viewer: shape surfaces respecCount, defaulting to 0', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/respec');
    writeTicketsAt(home, key, [
      ticket('t1'),
      ticket('t2', { respecs: [{ at: Date.now(), by: 'lead', title: 'superseded' }] }),
      ticket('t3', { respecs: [{ at: 1, by: 'lead', title: 'a' }, { at: 2, by: 'lead', title: 'b' }] }),
    ]);

    const res = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    const byId = Object.fromEntries(res.open.map((t) => [t.id, t]));
    // ENTER: all three rows survive the reduction — the assertions below are a
    // 0 and two positives, and a dropped row would satisfy the 0 vacuously.
    assert.ok(byId.t1 && byId.t2 && byId.t3, 'every fixture reached the board');

    assert.strictEqual(byId.t1.respecCount, 0, 'an uncorrected ticket reads 0, not undefined');
    assert.strictEqual(byId.t2.respecCount, 1);
    assert.strictEqual(byId.t3.respecCount, 2, 'the count tracks repeated corrections');
    assert.ok(!('respecs' in byId.t3), 'the entries themselves stay off the wire — the row shows a count');
  } finally { cleanup(); }
});

// t392 put the full superseded BODY on each respec entry, which the test above
// cannot speak to: its fixture entries carry a title and no spec, so they would
// stay off the wire even if the shape shipped the array. This one writes the
// field that now exists. The leak matters more than the old one did — a
// superseded body is kilobytes of spec text, and crossing to a renderer that
// draws none of it would trade this ticket's record gap for a data leak.
test('tickets-viewer: superseded spec BODIES never cross to the renderer', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/respec-bodies');
    writeTicketsAt(home, key, [
      ticket('t1', {
        spec: 'the current spec',
        respecs: [
          { at: 1, by: 'lead', title: 'first', spec: 'SUPERSEDED-BODY-ONE and its many lines' },
          { at: 2, by: 'lead', title: 'second', spec: 'SUPERSEDED-BODY-TWO and its many lines' },
        ],
      }),
    ]);

    const res = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    const row = res.open.find((t) => t.id === 't1');
    // ENTER: the row reached the board carrying the CURRENT spec. Without this the
    // absence assertions below are equally true of a row that never arrived.
    assert.ok(row, 'the fixture reached the board');
    assert.strictEqual(row.spec, 'the current spec', 'and the current revision does cross — that field is drawn');
    assert.strictEqual(row.respecCount, 2, 'the count still crosses');

    assert.ok(!('respecs' in row), 'the entries stay off the wire now that they carry bodies');
    // Serialized, not just shape-checked: `shape()` is an allowlist today, but a
    // future spread would put the bodies on the wire while `'respecs' in row`
    // above kept passing only if the key were named exactly that.
    assert.doesNotMatch(JSON.stringify(res), /SUPERSEDED-BODY-/,
      'no superseded body appears anywhere in what crosses, under any key');
  } finally { cleanup(); }
});

test('tickets-viewer: editSpec rewrites the spec AND everything derived from it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/edit');
    writeTicketsAt(home, key, [ticket('t1', {
      spec: 'tasks/old-dir — the old title\n\nold body', title: 'the old title', taskDir: 'tasks/old-dir',
    })]);
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'editSpec',
      [{ project: key, id: 't1', spec: 'tasks/new-dir — the new title\n\nnew body' }], 'desktop');
    assert.equal(res.ok, true, res.error);

    const t = onDisk(home, key)[0];
    assert.equal(t.spec, 'tasks/new-dir — the new title\n\nnew body');
    // Title and taskDir are DERIVED. Leaving either stale would make the board's
    // summary line and its artifact path describe a spec that no longer exists —
    // and the artifact path is what a fresh seat follows to pick the work up.
    assert.equal(t.title, 'tasks/new-dir — the new title', 'the title is recomputed');
    assert.equal(t.taskDir, 'tasks/new-dir', 'and so is the artifact link');
  } finally { cleanup(); }
});

test('tickets-viewer: an edit that removes the task dir REMOVES it, rather than leaving a stale one', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/untask');
    writeTicketsAt(home, key, [ticket('t1', { spec: 'tasks/some-dir — x', taskDir: 'tasks/some-dir' })]);
    assertWritesLandInFixture(home, key);

    await host.dispatch('tickets-viewer', 'editSpec',
      [{ project: key, id: 't1', spec: 'no artifact path here' }], 'desktop');
    const t = onDisk(home, key)[0];
    // A path pointing at ANOTHER ticket's artifacts is worse than the absence
    // the row already knows how to render.
    assert.equal('taskDir' in t, false, 'the stale artifact link is gone, not merely blanked');
  } finally { cleanup(); }
});

test('tickets-viewer: assign re-points a ticket, clears the nudge and the park, and delivers', async () => {
  const { host, home, sessions, injected, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/assign');
    const now = Date.now();
    writeTicketsAt(home, key, [ticket('t1', {
      assignee: 'old-hand', role: 'hand', parked: true, nudgedAt: now - HOUR, spec: 'the work',
    })]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'assign',
      [{ project: key, id: 't1', assignee: 'new-hand' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true);

    const t = onDisk(home, key)[0];
    assert.equal(t.assignee, 'new-hand');
    // Each of these mirrors a specific line of core's assign, and each has its
    // own failure: a surviving `role` makes the board render the OLD role over
    // the new holder; a surviving `nudgedAt` marks the new holder as already
    // chased; a surviving `parked` leaves it held out of dispatch after the act
    // that is supposed to release it.
    assert.equal('role' in t, false, 'the stale role is dropped, or shownFor names the wrong holder');
    assert.equal(t.nudgedAt, null, 'the new holder has not been chased');
    assert.equal('parked' in t, false, 'assigning is what releases a parked ticket');
    assert.ok(t.lastActivityAt >= now, 'the clock moved');
    assert.deepEqual(injected.map((i) => i.text), [`[ticket t1] ${viewerCloseLine('t1')}the work`]);
  } finally { cleanup(); }
});

test('tickets-viewer: assign STAMPS the dispatch it performs, and never restates it (t329)', async () => {
  const { host, home, sessions, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/assign-started');
    const now = Date.now();
    // The exact shape this ticket is about: `startedAt` present and null, no
    // `role`, no `worktree` — a ticket filed and never dispatched. Assigning it
    // from the board delivers the spec, so it HAS started; leaving it unstamped
    // exempts it from the stall gate above and from core's watchdog forever,
    // and t329's own gate is what makes that silence possible.
    writeTicketsAt(home, key, [
      ticket('t1', { assignee: 'hand', startedAt: null, spec: 'the work' }),
      ticket('t2', { assignee: 'hand', startedAt: now - 40 * HOUR, spec: 'older work' }),
    ]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    for (const id of ['t1', 't2']) {
      const res = await host.dispatch('tickets-viewer', 'assign',
        [{ project: key, id, assignee: 'new-hand' }], 'desktop');
      assert.equal(res.ok, true, res.error);
      assert.equal(res.delivered, true, `ENTER: ${id}'s spec was delivered — the dispatch this stamps`);
    }

    const byId = Object.fromEntries(onDisk(home, key).map((t) => [t.id, t]));
    assert.ok(byId.t1.startedAt >= now, 'the undispatched ticket is stamped by the assign that dispatched it');
    assert.equal(viewerEngine._internals.ticketStarted(byId.t1), true,
      'so the stall gate can see this seat go quiet');
    // The other half of core's `if (!ticketStarted(...))`: this is the moment
    // work FIRST started, so a re-assignment must not restate it. Without the
    // guard every re-send would reset the clock §4/§5 measure from.
    assert.equal(byId.t2.startedAt, now - 40 * HOUR, 'an already-started ticket keeps its ORIGINAL start');
  } finally { cleanup(); }
});

// ── assign makes the same dispatch-time refusal the intent verbs make (t435) ─
//
// t431 gated `_taskStart` and `_taskAssign` on the ticket having a task dir,
// because a ticket whose spec names no `tasks/…` path has nowhere for the review
// step to write its diff and dies at VERIFY — after the hand has done the whole
// job. On t429 that cost two no-op rounds. The viewer's assign is the other
// dispatch path, so until this gate it was the one remaining door into that
// state: the same act, typed as an intent, refused; clicked on the board,
// allowed. The three tests below are the door and its two exemptions, and all
// three are needed — the first alone passes against a viewer that refuses
// everything.

test('tickets-viewer: assign REFUSES a task-dir-less ticket on a team board, writing nothing (t435)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // A TEAM board, because a project no team names is the viewer's solo
    // equivalent and is exempt by design — see the next test.
    const teamDir = mkTeam(teams, 'gated');
    const key = keyOfTeam(teamDir);
    const now = Date.now();
    // No `taskDir` key: the shape `add` writes when extractTaskDir found nothing
    // in the spec. No worktree and no startedAt either, so neither exemption can
    // be what the refusal is measured against.
    writeTickets(teamDir, [ticket('t1', {
      assignee: 'old-hand', spec: 'do the thing', startedAt: null,
      nudgedAt: now - HOUR, lastActivityAt: now - HOUR,
    })]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    const before = onDisk(home, key)[0];
    assert.equal('taskDir' in before, false, 'ENTER: the fixture ticket really has no task dir');
    assert.ok(teamIndex().get(key), 'ENTER: a team names this project, so the solo carve-out is not in play');

    const res = await host.dispatch('tickets-viewer', 'assign',
      [{ project: key, id: 't1', assignee: 'new-hand' }], 'desktop');

    assert.equal(res.ok, false, 'the assign is refused');
    assert.match(res.error, /^ticket t1 has no task dir, so nothing was assigned/);
    assert.match(res.error, /\[agent:task respec t1\]/,
      'and names the fix — a refusal the lead cannot act on is a worse failure than the gap');

    // "Nothing was changed" is a promise about DISK, and the return value cannot
    // keep it: mutateBoard refuses before the save only if the gate sits inside
    // the mutate callback. Asserted field by field against the record as filed,
    // because a gate placed one line late still returns this exact string having
    // already re-pointed the assignee and cleared the park.
    assert.deepEqual(onDisk(home, key)[0], before, 'not one byte of the record moved');
    assert.deepEqual(injected, [], 'and no seat was told to start work that would die at verify');
  } finally { cleanup(); }
});

test('tickets-viewer: a SOLO board assigns a task-dir-less ticket as before (t435)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // The carve-out core spells `team.solo`, which is set only by _soloContext,
    // in memory, and never written to a manifest — so the viewer can never read
    // it. Its observable equivalent is that NO team names this project: a solo
    // ticket mints no worktree and gets no loop step, so it cannot reach the
    // verify-time refusal, and gating it would be pure cost on a shipped path.
    const key = mkProject(home, '/solo/no-task-dir');
    writeTicketsAt(home, key, [ticket('t1', { assignee: 'old-hand', spec: 'do the thing', startedAt: null })]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    assert.equal('taskDir' in onDisk(home, key)[0], false,
      'ENTER: task-dir-less, so this passes because of the carve-out and not because the gate had nothing to refuse');
    assert.deepEqual(fs.readdirSync(teams), [], 'ENTER: no team exists, which IS the solo case here');

    const res = await host.dispatch('tickets-viewer', 'assign',
      [{ project: key, id: 't1', assignee: 'new-hand' }], 'desktop');

    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'the spec still reaches the seat');
    assert.equal(onDisk(home, key)[0].assignee, 'new-hand', 'and the board still moved');
    assert.equal(injected.length, 1, 'exactly the one delivery');
  } finally { cleanup(); }
});

test('tickets-viewer: a re-send to a ticket that owns a TREE is exempt from the gate (t435)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // Core's re-send test is `ownSeat || the ticket's tree`. The viewer has no
    // `ownSeat` — that is read off persisted records the plugin cannot see — so
    // this half is the whole of the viewer's exemption, and it is NARROWER than
    // core's on purpose. The tree is the work: the cost this gate avoids was
    // already paid when the tree was minted, and refusing here would strand the
    // redelivery a respawned or stuck seat recovers through.
    const teamDir = mkTeam(teams, 'resend');
    const key = keyOfTeam(teamDir);
    writeTickets(teamDir, [ticket('t1', {
      assignee: 'old-hand', spec: 'do the thing',
      worktree: { path: '/tmp/tree-t1', branch: 't1' },
    })]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    assert.equal('taskDir' in onDisk(home, key)[0], false,
      'ENTER: still task-dir-less, so only the re-send exemption can be letting this through');
    assert.ok(teamIndex().get(key), 'ENTER: and a team names it, so the solo carve-out is not what passes it');

    const res = await host.dispatch('tickets-viewer', 'assign',
      [{ project: key, id: 't1', assignee: 'new-hand' }], 'desktop');

    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'the redelivery a stuck seat recovers through still lands');
    assert.equal(onDisk(home, key)[0].assignee, 'new-hand');
    assert.equal(injected.length, 1);
  } finally { cleanup(); }
});

// ── add-with-an-assignee is a DISPATCH, and gated like one (t438) ────────────
//
// t435 gated `assign` on the premise that it was the one remaining dispatch
// door. That premise was wrong. This `add` delivers the spec itself and stamps
// `startedAt` when an assignee is given — core's `_taskAdd` is writes-only and
// says so — so "New ticket + pick an assignee + a spec naming no `tasks/…`"
// reaches exactly the state `assign` now refuses, and a lead refused at assign
// can walk around the gate by re-filing.
//
// The three cases are the door and the two shapes that must stay open. The
// door test alone passes against a viewer that refuses every add, which is why
// the backlog case below is not optional: filing an unassigned ticket for later
// dispatches nothing and must never be refused.

test('tickets-viewer: add REFUSES a task-dir-less ticket WITH an assignee, writing nothing (t438)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // A TEAM board, because a project no team names is the solo equivalent and
    // is exempt by design — see the third test.
    const teamDir = mkTeam(teams, 'add-gated');
    const key = keyOfTeam(teamDir);
    // A pre-existing record, so "nothing was written" is asserted against a
    // board with content: an empty board that stayed empty is also what a
    // handler which failed to resolve the project at all would leave behind.
    writeTickets(teamDir, [ticket('t1')]);
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);

    const before = fs.readFileSync(boardFileFor(home, key), 'utf8');
    assert.ok(teamIndex().get(key), 'ENTER: a team names this project, so the solo carve-out is not in play');
    assert.equal(viewerEngine._internals.extractTaskDir('do the thing'), null,
      'ENTER: the spec really names no tasks/… path, so the gate has something to refuse');

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'do the thing', assignee: 'hand-1' }], 'desktop');

    assert.equal(res.ok, false, 'the add is refused');
    assert.match(res.error, /^nothing was filed — the spec names no `tasks\/…` path/);
    assert.match(res.error, /file it again/,
      'and names the fix — a refusal the operator cannot act on is worse than the gap');

    // The regression this pins is INVISIBLE until someone acts on it. The
    // shared refusal sentence names the ticket id and offers `respec`, and both
    // are wrong here: the id was minted before the gate but never filed, so
    // `nextTicketId` hands that same id to the NEXT real add — an operator
    // following `respec t2` would edit unrelated work. Asserted as "no t<N>
    // anywhere" rather than "not t2", because any id in this sentence is the
    // bug, whatever the board's numbering happens to make it.
    assert.doesNotMatch(res.error, /\bt\d+\b/,
      'the refusal names NO ticket id: nothing was filed, so every id it could name belongs to other work');
    assert.doesNotMatch(res.error, /respec/,
      'and offers no respec: there is nothing on the board to respec');

    // The gate must sit INSIDE the mutate callback. Placed after it, the handler
    // returns this exact string having already pushed the new record onto the
    // board and saved it — a refused add that filed the ticket anyway.
    assert.equal(fs.readFileSync(boardFileFor(home, key), 'utf8'), before,
      'the board is byte-identical: no ticket was filed by a refused add');
    assert.deepEqual(injected, [],
      'and no seat was told to start work that would die at verify');
  } finally { cleanup(); }
});

test('tickets-viewer: add with NO assignee is ungated — filing a backlog ticket dispatches nothing (t438)', async () => {
  const { host, home, teams, injected, cleanup } = boot();
  try {
    // The case that stops this fix being a viewer which refuses ordinary filing.
    // A backlog ticket delivers no spec and stamps no startedAt, so it cannot
    // reach the verify-time refusal the gate exists to prevent — and a lead
    // filing work for later has no assignee to name yet, by definition.
    const teamDir = mkTeam(teams, 'add-backlog');
    const key = keyOfTeam(teamDir);
    // An empty board, which is what mints the project dir — a team manifest
    // alone does not, and `add` resolves the project before it writes.
    writeTickets(teamDir, []);
    assertWritesLandInFixture(home, key);
    assert.ok(teamIndex().get(key),
      'ENTER: a team names this project, so this passes because there is no assignee and not because of the solo carve-out');

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'do the thing' }], 'desktop');

    assert.equal(res.ok, true, res.error);
    const board = onDisk(home, key);
    assert.equal(board.length, 1, 'the ticket really was filed, not merely reported ok');
    const t = board[0];
    assert.equal('taskDir' in t, false,
      'ENTER: task-dir-less, so the gate had something it COULD have refused and did not');
    assert.equal(t.assignee, '', 'it opens to the backlog');
    assert.equal(t.startedAt, null, 'which is why it is ungated: nothing started');
    assert.deepEqual(injected, [], 'and nothing was dispatched');
  } finally { cleanup(); }
});

test('tickets-viewer: a SOLO board still adds-and-dispatches a task-dir-less ticket (t438)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // The carve-out core spells `team.solo`, mapped here to "no team names this
    // project" — the observable equivalent, since team.solo is set only in
    // memory and never written to a manifest. A solo ticket mints no worktree
    // and gets no loop step, so it cannot reach the verify-time refusal.
    const key = mkProject(home, '/solo/add-no-task-dir');
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);
    assert.deepEqual(fs.readdirSync(teams), [], 'ENTER: no team exists, which IS the solo case here');

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'do the thing', assignee: 'hand-1' }], 'desktop');

    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'the spec still reaches the seat');
    const t = onDisk(home, key)[0];
    assert.equal('taskDir' in t, false,
      'ENTER: task-dir-less, so this passes because of the carve-out and not because the gate had nothing to refuse');
    assert.equal(t.assignee, 'hand-1', 'and the board still moved');
    assert.equal(injected.length, 1, 'exactly the one delivery');
  } finally { cleanup(); }
});

test('tickets-viewer: a team board WITH a task dir still adds-and-dispatches (t438)', async () => {
  const { host, home, teams, sessions, injected, cleanup } = boot();
  try {
    // The board's PRIMARY dispatch path, and the case the other three cannot
    // cover: every other add-with-assignee success test runs on a solo project,
    // so it passes through the carve-out and never reaches the predicate at all.
    // Without this, a gate that refused every team add would still be green.
    const teamDir = mkTeam(teams, 'add-ok');
    const key = keyOfTeam(teamDir);
    writeTickets(teamDir, []);
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);
    assert.ok(teamIndex().get(key),
      'ENTER: a team names this project, so this passes because the ticket HAS a dir and not because the carve-out fired');

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'tasks/the-work — do it', assignee: 'hand-1' }], 'desktop');

    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'the spec reaches the seat');
    const t = onDisk(home, key)[0];
    assert.equal(t.taskDir, 'tasks/the-work',
      'ENTER: the dir was extracted, which is WHY the gate let this through');
    assert.equal(t.assignee, 'hand-1');
    assert.ok(t.startedAt, 'and the dispatch is stamped');
    assert.equal(injected.length, 1, 'exactly the one delivery');
  } finally { cleanup(); }
});

const NO_FOLDER = 'The folder cannot be used. Ticket t9 was not assigned. Nothing was changed.';

for (const [verb, payload, args, error] of [
  ['assign', { id: 't1', assignee: 'hand-2' }, ['t1', 'hand-2', 'assign'], NO_FOLDER],
  ['add', { spec: 'tasks/second — do it', assignee: 'hand-2' }, ['t2', 'hand-2', 'assign'], `nothing was filed — ${NO_FOLDER}`],
]) {
  test(`tickets-viewer: ${verb} to a seat is refused with the host's text, writing and sending nothing, and works once the host answers null or cannot answer`, async () => {
    for (const [name, answer, want] of [
      ['a text', { reason: 'mode', text: NO_FOLDER }, { ok: false, asked: [args], sent: [] }],
      ['null', null, { ok: true, asked: [args], sent: ['hand-2'] }],
      ['no method', undefined, { ok: true, asked: [], sent: ['hand-2'] }],
    ]) {
      const asked = [];
      const { host, home, teams, sessions, injected, cleanup } = boot(answer === undefined ? {} : {
        workRootRefusal: (t, who, v) => { asked.push([t.id, who, v]); return answer; },
      });
      try {
        const teamDir = mkTeam(teams, 'folder');
        const key = keyOfTeam(teamDir);
        writeTickets(teamDir, [ticket('t1', { assignee: 'hand-1', taskDir: 'tasks/first', startedAt: null, parked: true })]);
        addSession(sessions, 'hand-2');
        assertWritesLandInFixture(home, key);
        const before = fs.readFileSync(boardFileFor(home, key), 'utf8');

        const res = await host.dispatch('tickets-viewer', verb, [{ project: key, ...payload }], 'desktop');
        assert.deepStrictEqual({ ok: res.ok, asked, sent: injected.map((i) => i.name) }, want, `${name}: ${res.error}`);
        if (want.ok) {
          const row = onDisk(home, key).find((t) => t.id === args[0]);
          assert.deepStrictEqual([row.assignee, typeof row.startedAt, res.delivered], ['hand-2', 'number', true], name);
        } else {
          assert.deepStrictEqual(res, { ok: false, error });
          assert.strictEqual(fs.readFileSync(boardFileFor(home, key), 'utf8'), before);
        }
      } finally { cleanup(); }
    }
  });
}

test('tickets-viewer: the host is not asked about its work folder for an add with no assignee, nor for a re-send to the live holder', async () => {
  const asked = [];
  const { host, home, sessions, injected, cleanup } = boot({
    workRootRefusal: (t) => { asked.push(t.id); return { reason: 'mode', text: NO_FOLDER }; },
  });
  try {
    const key = mkProject(home, '/solo/folder');
    writeTicketsAt(home, key, [ticket('t1', { assignee: 'hand-1', worktree: { path: '/tmp/tree-t1', branch: 't1' } }), ticket('t2')]);
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);
    const act = async (verb, payload) => (await host.dispatch('tickets-viewer', verb, [{ project: key, ...payload }], 'desktop')).ok;
    assert.deepStrictEqual([
      await act('add', { spec: 'later' }),
      await act('assign', { id: 't1', assignee: 'hand-1' }),
    ], [true, true]);
    assert.deepStrictEqual([asked, injected.length], [[], 1]);
    assert.strictEqual(await act('assign', { id: 't2', assignee: 'hand-1' }), false, 'ENTER: this host refuses when asked');
    assert.deepStrictEqual(asked, ['t2']);
  } finally { cleanup(); }
});

for (const [name, over, to, want, absent] of [
  ['a ticket that owns a tree, moved to another seat, is asked about and refused',
    { worktree: { path: '/tmp/tree-t1', branch: 't1' } }, 'hand-2', { ok: false, asked: ['hand-2'], sent: [] }],
  ['a started ticket with no tree, re-sent to its live holder, is not asked about and goes through',
    { startedAt: 1000 }, 'hand-1', { ok: true, asked: [], sent: ['hand-1'] }],
  ['a ticket never started, re-sent to its live holder, is asked about and refused',
    { startedAt: null, parked: true }, 'hand-1', { ok: false, asked: ['hand-1'], sent: [] }],
  ['a started ticket with no tree, re-sent to a holder that is not live, is asked about and refused',
    { startedAt: 1000 }, 'hand-1', { ok: false, asked: ['hand-1'], sent: [] }, 'hand-1'],
]) {
  test(`tickets-viewer: ${name}`, async () => {
    const asked = [];
    const { host, home, sessions, injected, cleanup } = boot({
      workRootRefusal: (t, who) => { asked.push(who); return { reason: 'mode', text: NO_FOLDER }; },
    });
    try {
      const key = mkProject(home, '/solo/folder');
      writeTicketsAt(home, key, [ticket('t1', { assignee: 'hand-1', ...over })]);
      for (const seat of ['hand-1', 'hand-2']) if (seat !== absent) addSession(sessions, seat);
      assertWritesLandInFixture(home, key);
      const res = await host.dispatch('tickets-viewer', 'assign', [{ project: key, id: 't1', assignee: to }], 'desktop');
      assert.deepStrictEqual({ ok: res.ok, asked, sent: injected.map((i) => i.name) }, want, res.error);
    } finally { cleanup(); }
  });
}

// ── the dispatch carries the TASK DIR line (t458) ────────────────────
//
// `deliverSpec` is a THIRD renderer of a dispatch body, and it used to carry no
// TASK DIR line: a lead who ASSIGNED BY CLICKING dispatched the pre-t453 shape
// while the same assignment typed as an intent delivered the resolved pointer.
// Most live pointers are relative, and the repo carries a gitignored `tasks/`
// decoy many of them collide with by name, so the seat resolved its pointer
// against its cwd, found a directory, and read another ticket's artifacts.

test('tickets-viewer: a dispatched spec carries the RESOLVED task dir, ahead of the close line (t458)', async () => {
  const { host, home, sessions, injected, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/taskdir-line');
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec: 'tasks/the-work — do it', assignee: 'hand-1' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true, 'ENTER: the spec was delivered — there is a body to inspect');

    const t = onDisk(home, key)[0];
    assert.equal(t.taskDir, 'tasks/the-work', 'ENTER: the record carries the relative pointer this renders');

    const projectDir = path.join(home, 'projects', key);
    const line = viewerTaskDirLine(projectDir, t);
    // The renderer is the engine's own, so pin independently that it rendered
    // ANYTHING and that it names the fixture's project dir — without this the
    // body comparison below is satisfied by a renderer that returns ''.
    assert.ok(line.startsWith(`TASK DIR: ${path.join(projectDir, 'tasks', 'the-work')}`),
      `the line must resolve the pointer under the project dir, got ${JSON.stringify(line)}`);

    assert.deepEqual(injected.map((i) => i.text),
      [`[ticket t1] ${line}${viewerCloseLine('t1')}tasks/the-work — do it`]);
    // The ORDER, said separately: core renders taskDirLine before closeLine, and
    // a body that carries both in the other order would satisfy a `.includes`
    // pair while diverging from core for no reason.
    const body = injected[0].text;
    assert.ok(body.indexOf('TASK DIR: ') < body.indexOf('CLOSE WITH: '),
      'the task dir precedes the close line, as core composes it');
  } finally { cleanup(); }
});

test('tickets-viewer: assign renders the task dir too, not only add (t458)', async () => {
  const { host, home, sessions, injected, cleanup } = boot();
  try {
    // The OTHER dispatch path. Both call deliverSpec, and a fix threaded through
    // one call site only would leave this one on the pre-t458 shape.
    const key = mkProject(home, '/solo/taskdir-assign');
    writeTicketsAt(home, key, [ticket('t1', { taskDir: 'tasks/other-work', spec: 'tasks/other-work — the work' })]);
    addSession(sessions, 'new-hand');
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'assign',
      [{ project: key, id: 't1', assignee: 'new-hand' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(res.delivered, true);

    const projectDir = path.join(home, 'projects', key);
    const line = viewerTaskDirLine(projectDir, onDisk(home, key)[0]);
    assert.ok(line.includes(path.join(projectDir, 'tasks', 'other-work')),
      'ENTER: this ticket renders a line at all');
    assert.deepEqual(injected.map((i) => i.text),
      [`[ticket t1] ${line}${viewerCloseLine('t1')}tasks/other-work — the work`]);
  } finally { cleanup(); }
});

test('tickets-viewer: an ALREADY-PLACED pointer adds no line to the dispatch (t458)', async () => {
  const { host, home, sessions, injected, cleanup } = boot();
  try {
    // The gate, exercised through the real dispatch. An absolute pointer means
    // to a seat exactly what it means here, so the whole line is suppressed —
    // every dispatch already spills past the 500-byte threshold, and a line that
    // says nothing costs the seat a Read turn.
    const key = mkProject(home, '/solo/taskdir-absolute');
    const abs = path.join(home, 'projects', key, 'tasks', 'placed');
    const spec = `${abs} — do it`;
    addSession(sessions, 'hand-1');
    assertWritesLandInFixture(home, key);

    const res = await host.dispatch('tickets-viewer', 'add',
      [{ project: key, spec, assignee: 'hand-1' }], 'desktop');
    assert.equal(res.ok, true, res.error);
    assert.equal(onDisk(home, key)[0].taskDir, abs,
      'ENTER: the record carries an ABSOLUTE pointer — otherwise this asserts the empty case for the wrong reason');
    assert.deepEqual(injected.map((i) => i.text), [`[ticket t1] ${viewerCloseLine('t1')}${spec}`]);
  } finally { cleanup(); }
});

test('tickets-viewer: close and cancel write the SAME closing shape, differing only in state', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/close');
    writeTicketsAt(home, key, [ticket('t1'), ticket('t2')]);
    assertWritesLandInFixture(home, key);
    const before = Date.now();

    assert.equal((await host.dispatch('tickets-viewer', 'close', [{ project: key, id: 't1' }], 'desktop')).ok, true);
    assert.equal((await host.dispatch('tickets-viewer', 'cancel', [{ project: key, id: 't2' }], 'desktop')).ok, true);

    const byId = Object.fromEntries(onDisk(home, key).map((t) => [t.id, t]));
    assert.equal(byId.t1.state, 'done');
    assert.equal(byId.t2.state, 'cancelled');
    // One shape across both close verbs, as core writes them — the pair is what
    // keeps "what got shipped" and "what got dropped" countable apart while
    // still being closed the same way.
    for (const t of [byId.t1, byId.t2]) {
      assert.ok(t.closedAt >= before, `${t.id} is stamped with a close time`);
      assert.equal(t.closedBy, VIEWER_ACTOR, `${t.id} records who closed it`);
      assert.equal(t.lastActivityAt, t.closedAt, `${t.id} closes its activity clock with it`);
    }

    // And the board agrees on the read side, which is where the counts the
    // operator actually sees come from.
    const board = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.deepEqual(board.open, []);
    assert.equal(board.counts.done, 1);
    assert.equal(board.counts.cancelled, 1);
  } finally { cleanup(); }
});

test('tickets-viewer: the lifecycle verbs refuse a ticket that is not OPEN, and write nothing', async () => {
  const { host, home, sessions, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/refuse');
    const closedAt = Date.now() - HOUR;
    writeTicketsAt(home, key, [
      ticket('t1', { state: 'done', closedAt, closedBy: 'someone' }),
      ticket('t2', { state: 'cancelled', closedAt, closedBy: 'someone' }),
    ]);
    addSession(sessions, 'hand-1');
    const before = fs.readFileSync(boardFileFor(home, key), 'utf8');

    for (const [method, payload] of [
      ['assign', { project: key, id: 't1', assignee: 'hand-1' }],
      ['close', { project: key, id: 't1' }],
      ['cancel', { project: key, id: 't2' }],
    ]) {
      const res = await host.dispatch('tickets-viewer', method, [payload], 'desktop');
      assert.equal(res.ok, false, `${method} on a closed ticket must be refused`);
      assert.match(res.error, /not open/);
    }
    // Re-closing a done ticket would overwrite closedAt/closedBy with the
    // viewer's, rewriting who finished the work and when.
    assert.equal(fs.readFileSync(boardFileFor(home, key), 'utf8'), before,
      'a refused lifecycle verb leaves the registry byte-identical');

    // An id that is not there at all is its own refusal, not a silent no-op.
    for (const method of ['assign', 'close', 'cancel', 'editSpec']) {
      const res = await host.dispatch('tickets-viewer', method,
        [{ project: key, id: 'nope', assignee: 'hand-1', spec: 'x' }], 'desktop');
      assert.equal(res.ok, false, `${method} on an absent id must be refused`);
      assert.match(res.error, /no ticket/);
    }
  } finally { cleanup(); }
});

test('tickets-viewer: a write REFUSES a board it could not read, rather than erasing it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/corrupt');
    // The failure this guards is specific and silent: tickets-store's load()
    // answers `[]` for a file that did not parse, so a writer built on it would
    // push one record onto an empty array and save — erasing every ticket the
    // corrupt file still held. The bytes are recoverable by hand; a board
    // rewritten to a single record is not.
    const corrupt = '[{"id":"t1","state":"open"} TRUNCATED';
    writeRawBoardAt(home, key, corrupt);

    for (const [method, payload] of [
      ['add', { project: key, spec: 'new work' }],
      ['assign', { project: key, id: 't1', assignee: 'hand' }],
      ['close', { project: key, id: 't1' }],
      ['cancel', { project: key, id: 't1' }],
      ['editSpec', { project: key, id: 't1', spec: 'x' }],
    ]) {
      const res = await host.dispatch('tickets-viewer', method, [payload], 'desktop');
      assert.equal(res.ok, false, `${method} must refuse an unreadable board`);
      assert.match(res.error, /refusing to write/);
    }
    assert.equal(fs.readFileSync(boardFileFor(home, key), 'utf8'), corrupt,
      'the unreadable bytes are left exactly as found, for a human to repair');
  } finally { cleanup(); }
});

test('tickets-viewer: a write leaves the rest of the board untouched', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/neighbours');
    const others = [
      ticket('t1', { spec: 'first', assignee: 'a' }),
      ticket('t2', { spec: 'second', assignee: 'b', state: 'done', closedAt: 123, closedBy: 'b' }),
    ];
    writeTicketsAt(home, key, [...others, ticket('t3', { spec: 'third' })]);
    assertWritesLandInFixture(home, key);

    await host.dispatch('tickets-viewer', 'close', [{ project: key, id: 't3' }], 'desktop');

    const after = onDisk(home, key);
    // The whole array is rewritten on every save, so a neighbouring record is
    // exactly the thing a serialization bug drops or mangles silently.
    assert.deepEqual(after.slice(0, 2), others, 'every untouched record survives byte for byte');
    assert.equal(after.length, 3, 'and nothing was added or lost');
  } finally { cleanup(); }
});

test('tickets-viewer: the board a write lands in is the one that was ASKED for', async () => {
  const { host, home, cleanup } = boot();
  try {
    // Two projects, so a handler that ignored its `project` argument and wrote
    // to "the first one" would be caught. With one project on disk that bug
    // passes every other case in this file.
    const a = mkProject(home, '/proj/aaa');
    const b = mkProject(home, '/proj/bbb');
    writeTicketsAt(home, a, [ticket('t1')]);
    writeTicketsAt(home, b, [ticket('t1')]);
    const beforeA = fs.readFileSync(boardFileFor(home, a), 'utf8');

    await host.dispatch('tickets-viewer', 'add', [{ project: b, spec: 'only for b' }], 'desktop');

    assert.equal(fs.readFileSync(boardFileFor(home, a), 'utf8'), beforeA,
      'the project that was not named is untouched');
    assert.deepEqual(onDisk(home, b).map((t) => t.id), ['t1', 't2']);
    assert.equal(onDisk(home, b)[1].spec, 'only for b');
  } finally { cleanup(); }
});

// ── the write latch ─────────────────────────────────────────────────────────

test('tickets-viewer: a write REFUSES once the test home has been cleared', async () => {
  // The hazard this closes: clodexHome() falls back to the operator's REAL
  // root, which was harmless while this plugin only read. A mutating call
  // that lands outside a live boot()/cleanup() pair — a test that forgot to
  // boot, one whose cleanup already ran, an await resolving late — would
  // rewrite the operator's live board, and there is no undo.
  const { host, home, cleanup } = boot();
  const key = mkProject(home, '/solo/latched');
  writeTicketsAt(home, key, [ticket('t1')]);
  // Cleanup is the state under test, so it runs HERE rather than in a finally:
  // this case is about what happens after the fixture is gone.
  cleanup();

  // The precondition, without which this passes for the wrong reason — a
  // refusal because the project vanished is not a refusal because the home did.
  // Compared against the RESOLVER, not a bare homedir join: since t760 the
  // fallback is CLODEX_HOME when set, so a join would describe the operator's
  // real root only on an instance that never set the variable.
  assert.equal(viewerEngine._internals.clodexHome(), defaultClodexHome(),
    'ENTER: the override really is cleared, so an unlatched write would hit the real root');

  for (const [method, payload] of [
    ['add', { project: key, spec: 'this must never reach the real board' }],
    ['assign', { project: key, id: 't1', assignee: 'hand' }],
    ['close', { project: key, id: 't1' }],
    ['cancel', { project: key, id: 't1' }],
    ['editSpec', { project: key, id: 't1', spec: 'x' }],
  ]) {
    const res = await host.dispatch('tickets-viewer', method, [payload], 'desktop');
    assert.equal(res.ok, false, `${method} must refuse once the test home is cleared`);
    assert.match(res.error, /test clodex home was cleared/);
  }

  // Reads are deliberately NOT latched: the CLODEX_HOME case above reads with
  // the override cleared on purpose, and breaking that would trade one hazard
  // for a blind spot.
  const reads = await viewerEngine._internals.projects();
  assert.equal(reads.ok, true, 'reading the real home is still allowed');
});

// ── the shape of the surface ────────────────────────────────────────────────

test('tickets-viewer: the engine registers its reads and its writes, and nothing else', async () => {
  const { host, cleanup } = boot();
  try {
    const keys = host._dispatchKeys().filter((k) => k.startsWith('tickets-viewer:')).sort();
    // A row appearing here that the manifest also opens to the web surface is
    // the thing plugin-surface-gate.test.js cross-checks; a row appearing here
    // at all is a scope decision for the lead, not something to discover in
    // review.
    assert.deepEqual(keys, [
      'tickets-viewer:add',
      'tickets-viewer:assign',
      'tickets-viewer:board',
      'tickets-viewer:cancel',
      'tickets-viewer:close',
      'tickets-viewer:closed',
      'tickets-viewer:editSpec',
      'tickets-viewer:feed',
      'tickets-viewer:projects',
      'tickets-viewer:search',
      'tickets-viewer:sessions',
      'tickets-viewer:teamCost',
      'tickets-viewer:teams',
      'tickets-viewer:ticket',
    ]);
  } finally { cleanup(); }
});

test('tickets-viewer: the writers serve the web surface as they do the desktop', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/web');
    writeTicketsAt(home, key, [ticket('t1'), ticket('t2'), ticket('t3')]);
    assertWritesLandInFixture(home, key);

    for (const [method, payload] of [
      ['add', { project: key, spec: 'from a browser' }],
      ['assign', { project: key, id: 't1', assignee: 'web-hand' }],
      ['editSpec', { project: key, id: 't1', spec: 'edited from a browser' }],
      ['close', { project: key, id: 't2' }],
      ['cancel', { project: key, id: 't3' }],
    ]) {
      const res = await host.dispatch('tickets-viewer', method, [payload], 'web');
      assert.equal(res.ok, true, `${method} must serve the web surface: ${JSON.stringify(res)}`);
    }
    const board = onDisk(home, key);
    const byId = Object.fromEntries(board.map((t) => [t.id, t]));
    assert.equal(board.length, 4, 'add from the web appends a ticket');
    assert.ok(board.some((t) => t.spec === 'from a browser'), 'the added spec is on disk');
    assert.equal(byId.t1.assignee, 'web-hand', 'assign from the web lands');
    assert.equal(byId.t1.spec, 'edited from a browser', 'editSpec from the web lands');
    assert.equal(byId.t2.state, 'done', 'close from the web lands');
    assert.equal(byId.t3.state, 'cancelled', 'cancel from the web lands');

    const read = await host.dispatch('tickets-viewer', 'board', [key], 'web');
    assert.equal(read.ok, true, 'reads still serve the web surface');
  } finally { cleanup(); }
});

test('tickets-viewer: the session list offers seats a spec can actually reach', async () => {
  const { host, sessions, cleanup } = boot();
  try {
    addSession(sessions, 'zeta');
    addSession(sessions, 'alpha');
    // Bash sessions are private — no registry, no socket, not DM-able — so a
    // ticket assigned to one could never have its spec delivered.
    addSession(sessions, 'a-shell', { type: 'bash' });

    const res = await host.dispatch('tickets-viewer', 'sessions', [], 'desktop');
    assert.deepEqual(res.sessions, ['alpha', 'zeta'], 'sorted, and the bash shell is not offered');
  } finally { cleanup(); }
});

test('tickets-viewer: reading a board writes NOTHING to disk', async () => {
  const { host, home, teams, removals, cleanup } = boot();
  try {
    const dir = mkTeam(teams, 'alpha');
    writeTickets(dir, [ticket('t1')]);
    const key = keyOfTeam(dir);
    const file = boardFileFor(home, key);
    const boardDir = path.dirname(file);
    const before = fs.readFileSync(file, 'utf8');
    const beforeEntries = fs.readdirSync(boardDir).sort();

    await host.dispatch('tickets-viewer', 'projects', [], 'desktop');
    await host.dispatch('tickets-viewer', 'teams', [], 'desktop');
    await host.dispatch('tickets-viewer', 'sessions', [], 'desktop');
    await host.dispatch('tickets-viewer', 'board', [key], 'desktop');

    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the registry is byte-identical after a read');
    // A temp file left behind by the atomic writer would show up here, which is
    // the other thing this catches now that the module can write at all.
    assert.deepEqual(fs.readdirSync(boardDir).sort(), beforeEntries, 'no file was created beside it');
    assert.deepEqual(removals, [], 'the library seam is never touched');
  } finally { cleanup(); }
});

const SECRET_KEYS = ['token', 'auth', 'secret', 'password'];

function findSecretKey(value, trail = '$') {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findSecretKey(value[i], `${trail}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.includes(k.toLowerCase())) return `${trail}.${k}`;
    const hit = findSecretKey(v, `${trail}.${k}`);
    if (hit) return hit;
  }
  return null;
}

function histTicket(id, over = {}) {
  return {
    id,
    title: `title ${id}`,
    spec: 'the spec',
    assignee: 'hand',
    opener: 'lead',
    state: 'done',
    openedAt: null,
    lastActivityAt: null,
    closedAt: 1700000000000,
    nudgedAt: null,
    taskDir: `tasks/${id}-work`,
    ...over,
  };
}

function mkTaskDir(home, key, rel) {
  const dir = path.join(home, 'projects', key, rel);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const FIXTURE_DIFF = [
  'diff --git a/one.js b/one.js',
  'index 1111111..2222222 100644',
  '--- a/one.js',
  '+++ b/one.js',
  '@@ -1,3 +1,4 @@',
  '+added one',
  '+added two',
  '-removed one',
  ' context',
  'diff --git a/two.js b/two.js',
  'index 3333333..4444444 100644',
  '--- a/two.js',
  '+++ b/two.js',
  '@@ -1,2 +1,4 @@',
  '+added three',
  '+added four',
  '+added five',
  '-removed two',
  '-removed three',
  '',
].join('\n');

test('tickets-viewer: `ticket` serves a record\'s own rounds[] plus verdictText and diffStat, whole object', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/records');
    const dir = mkTaskDir(home, key, 'tasks/t7-work');
    fs.writeFileSync(path.join(dir, 'review-t7-r1.verdict.md'), 'VERDICT: REWORK\n\nfix the thing\n');
    fs.writeFileSync(path.join(dir, 'review-t7-r1.diff'), FIXTURE_DIFF);
    fs.writeFileSync(path.join(dir, 'merge-t7.msg'), 'Merge t7: the work\n');
    writeTicketsAt(home, key, [histTicket('t7', {
      taskDir: 'tasks/t7-work',
      report: 'the latest report',
      respecs: [{ at: 1699000000000, by: 'lead', title: 'old', spec: 'the old spec' }],
      rounds: [{
        round: 1,
        report: 'round one report',
        reportedBy: 'clodex-hand-7',
        reportedAt: 1699500000000,
        verdict: 'REWORK',
        mustFix: 'the thing',
        reviewedAt: 1699600000000,
        verdictFile: 'review-t7-r1.verdict.md',
        diffFile: 'review-t7-r1.diff',
      }],
    })]);

    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't7' }], 'desktop');
    assert.deepStrictEqual(res, {
      ok: true,
      ticket: {
        id: 't7',
        title: 'title t7',
        role: '',
        shownFor: 'hand',
        spec: 'the spec',
        state: 'done',
        assignee: 'hand',
        taskDir: 'tasks/t7-work',
        opener: 'lead',
        closedBy: '',
        openedAt: null,
        closedAt: 1700000000000,
        lastActivityAt: null,
        ageMs: null,
        quietMs: null,
        nudged: false,
        stalled: false,
        backlog: false,
        parked: false,
        respecCount: 1,
        mergeWaiting: '', mergeHomeMin: null,
        mergeError: '',
        mergeMark: null,
        ticketStep: { code: 'done', text: 'done', since: null },
        boxHold: '',
        cost: null,
        respecs: [{ at: 1699000000000, spec: 'the old spec' }],
        events: [],
        report: 'the latest report',
        rounds: [{
          round: 1,
          report: 'round one report',
          reportedBy: 'clodex-hand-7',
          reportedAt: 1699500000000,
          verdict: 'REWORK',
          mustFix: 'the thing',
          reviewedAt: 1699600000000,
          verdictFile: 'review-t7-r1.verdict.md',
          diffFile: 'review-t7-r1.diff',
          verdictText: 'VERDICT: REWORK\n\nfix the thing\n',
          diffStat: { files: 2, added: 5, removed: 3 },
        }],
        verifyPhase: null,
        mergeMsg: 'Merge t7: the work\n',
        taskDirPath: dir,
      },
    });
  } finally { cleanup(); }
});

test('tickets-viewer: a record with NO rounds[] derives them from the task dir, ordered by N', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/derived');
    const dir = mkTaskDir(home, key, 'tasks/t9-work');
    fs.writeFileSync(path.join(dir, 'review-t9-r2.verdict.md'), 'VERDICT: ACCEPT\n');
    fs.writeFileSync(path.join(dir, 'review-t9-r1.verdict.md'), '**VERDICT** — REWORK\n');
    fs.writeFileSync(path.join(dir, 'review-t9-r1.diff'), FIXTURE_DIFF);
    writeTicketsAt(home, key, [histTicket('t9', { taskDir: 'tasks/t9-work', report: 'the final report' })]);

    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't9' }], 'desktop');
    assert.equal(res.ok, true);
    assert.equal(res.ticket.rounds.length, 2,
      'ENTER: two rounds were derived from disk — with none, every assertion below is vacuous');
    assert.deepEqual(res.ticket.rounds.map((r) => r.round), [1, 2]);
    assert.deepEqual(res.ticket.rounds.map((r) => r.verdict), ['REWORK', 'ACCEPT']);
    assert.equal(res.ticket.rounds[0].report, null, 'the flat report is the LAST round\'s, not round one\'s');
    assert.equal(res.ticket.rounds[1].report, 'the final report');
    assert.deepEqual(res.ticket.rounds[0].diffStat, { files: 2, added: 5, removed: 3 });
    assert.equal(res.ticket.rounds[1].diffStat, null, 'round two wrote no diff, and that is not a zero stat');
    assert.equal(res.ticket.rounds[0].verdictFile, 'review-t9-r1.verdict.md');
    assert.equal(res.ticket.rounds[1].diffFile, null);
  } finally { cleanup(); }
});

test('tickets-viewer: the detail reads a report ticket\'s folder by id when it names none', async (t) => {
  const work = mkTmpRoot('clodex-tv-work-');
  try {
    for (const [name, over, seatWorkRoot, rel, rounds, merge, dirOf, unresolved = false] of [
      ['report, no pointer, switch off', { done: 'report', taskDir: '' }, null, 'tasks/t1', 1, 'Merge t1\n', () => null],
      ['code, no pointer, switch off', { taskDir: '' }, null, 'tasks/t1', 0, null, () => null],
      ['named folder, switch off', { done: 'report', taskDir: 'tasks/t1-work' }, null, 'tasks/t1-work', 1, 'Merge t1\n', (dir) => dir],
      ['report, no pointer, switch on', { done: 'report', taskDir: '' }, work, 'tasks/t1', 1, 'Merge t1\n',
        (dir, key) => path.join(work, key, 'tasks', 't1')],
      ['report, no pointer, switch off, a folder that does not resolve', { done: 'report', taskDir: '' }, null, 'tasks/t1', 0, null, () => null, true],
    ]) {
      const { host, home, cleanup } = boot({ seatWorkRoot });
      try {
        const key = mkProject(home, '/hist/byid');
        const dir = mkTaskDir(home, key, rel);
        fs.writeFileSync(path.join(dir, 'review-t1-r1.verdict.md'), 'VERDICT: ACCEPT\n');
        fs.writeFileSync(path.join(dir, 'merge-t1.msg'), 'Merge t1\n');
        writeTicketsAt(home, key, [histTicket('t1', over)]);

        const homeless = unresolved ? t.mock.method(os, 'homedir', () => { throw new Error('no home'); }) : null;
        const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't1' }], 'desktop');
        if (homeless) {
          assert.ok(homeless.mock.callCount() > 0, 'ENTER: the folder was looked for');
          homeless.mock.restore();
        }
        assert.equal(res.ok, true, `${name}: ${res.error}`);
        assert.deepStrictEqual(
          [res.ticket.rounds.length, res.ticket.mergeMsg, res.ticket.taskDirPath],
          [rounds, merge, dirOf(dir, key)], name);
      } finally { cleanup(); }
    }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('tickets-viewer: an EMPTY rounds[] still derives from disk, so a legacy ticket keeps its history', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/emptyrounds');
    const dir = mkTaskDir(home, key, 'tasks/t7-work');
    fs.writeFileSync(path.join(dir, 'review-t7-r1.verdict.md'), 'VERDICT: ACCEPT\n');
    writeTicketsAt(home, key, [histTicket('t7', { taskDir: 'tasks/t7-work', rounds: [], report: 'the report' })]);

    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't7' }], 'desktop');
    assert.equal(res.ok, true);
    assert.equal(res.ticket.rounds.length, 1,
      'an empty array is the absence of a statement, not a claim of zero rounds — the verdicts are in the task dir');
    assert.equal(res.ticket.rounds[0].verdict, 'ACCEPT');
    assert.equal(res.ticket.rounds[0].report, 'the report');
  } finally { cleanup(); }
});

test('tickets-viewer: diffStat counts files and +/- lines without the ---/+++ headers', () => {
  assert.deepStrictEqual(viewerEngine._internals.diffStat(FIXTURE_DIFF), { files: 2, added: 5, removed: 3 });
});

test('tickets-viewer: an oversized verdict is truncated, and the raw diff body is never served', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/caps');
    const dir = mkTaskDir(home, key, 'tasks/t3-work');
    const { TEXT_CAP, TEXT_CAP_MARKER } = viewerEngine._internals;
    const big = `VERDICT: ACCEPT\n${'x'.repeat(TEXT_CAP * 2)}`;
    fs.writeFileSync(path.join(dir, 'review-t3-r1.verdict.md'), big);
    const sentinel = '+SENTINEL_DIFF_BODY_LINE';
    fs.writeFileSync(path.join(dir, 'review-t3-r1.diff'), `${FIXTURE_DIFF}${sentinel}\n`);
    writeTicketsAt(home, key, [histTicket('t3', { taskDir: 'tasks/t3-work' })]);

    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't3' }], 'desktop');
    assert.equal(res.ok, true);
    const [round] = res.ticket.rounds;
    assert.equal(round.verdictText.length, TEXT_CAP + TEXT_CAP_MARKER.length);
    assert.ok(round.verdictText.endsWith(TEXT_CAP_MARKER), 'the truncation is marked, not silent');
    assert.ok(big.length > TEXT_CAP, 'ENTER: the fixture verdict really is over the cap');
    assert.equal(JSON.stringify(res).includes(sentinel), false,
      'the diff BODY never rides the response — only its stat does');
  } finally { cleanup(); }
});

test('tickets-viewer: a teamless project\'s recently-closed ticket still reads its COST.json', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/solo/cost');
    const dir = mkTaskDir(home, key, 'tasks/t1-w');
    fs.writeFileSync(path.join(dir, 'COST.json'), JSON.stringify({ usd: 2.5, sessions: { attribution: 'ticket' } }));
    writeTicketsAt(home, key, [ticket('t1', { state: 'done', taskDir: 'tasks/t1-w', closedAt: Date.now() - 1000 })]);
    const res = await host.dispatch('tickets-viewer', 'board', [key], 'desktop');
    assert.equal(res.recent.length, 1);
    assert.equal(res.root, '', 'ENTER: no manifest names this project');
    const cost = { usd: 2.5, reviewsUsd: null, rounds: 0, attribution: 'ticket', live: false };
    assert.deepEqual(res.recent[0].cost, cost);
    const detail = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't1' }], 'desktop');
    assert.deepEqual(detail.ticket.cost, cost, 'the detail pane agrees with the board');
  } finally { cleanup(); }
});

test('tickets-viewer: a search snippet contains the match even when lowercasing lengthens the text before it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/search/fold');
    writeTicketsAt(home, key, [ticket('t1', { spec: 'İ'.repeat(200) + 'NeedLe' + 'x'.repeat(500) })]);
    const res = await host.dispatch('tickets-viewer', 'search', [{ project: key, q: 'needle' }], 'desktop');
    assert.equal(res.hits.length, 1);
    assert.ok(res.hits[0].snippet.includes('NeedLe'), res.hits[0].snippet);
    const lit = await host.dispatch('tickets-viewer', 'search', [{ project: key, q: 'x.x' }], 'desktop');
    assert.equal(lit.hits.length, 0, 'the query is a literal, not a pattern');
  } finally { cleanup(); }
});

test('tickets-viewer: `search` matches a word only in a closed ticket\'s report, and caps at 50', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/search');
    const pad = 'filler words that push the match away from both ends of the field so the snippet has to be cut. ';
    const tickets = [histTicket('t1', {
      title: 'nothing to see',
      spec: 'nothing here either',
      report: `${pad}${pad}the fix was a ZORBLAX in the parser${pad}`,
    })];
    tickets.push(histTicket('t2', { title: 'a ZORBLAX row with no state at all', state: '', closedAt: 1600000000000 }));
    for (let i = 0; i < 60; i += 1) {
      tickets.push(histTicket(`c${i}`, { title: `common WIDGETY row ${i}`, spec: 'x', report: 'y', closedAt: 1700000000000 + i }));
    }
    writeTicketsAt(home, key, tickets);

    const hit = await host.dispatch('tickets-viewer', 'search', [{ project: key, q: 'zorblax' }], 'desktop');
    assert.equal(hit.ok, true);
    assert.deepEqual(hit.hits.map((h) => h.id), ['t1', 't2'], 'the word lives only in t1\'s report, and the report is searched');
    assert.equal(hit.hits[0].state, 'done');
    assert.equal(hit.hits[1].state, '(no state)',
      'a stateless record reads as it does on the board — shape() names the gap, and a blank here would be the same ticket wearing two states');
    assert.equal(hit.hits[0].closedAt, 1700000000000);
    assert.ok(hit.hits[0].snippet.includes('ZORBLAX'), 'the snippet is the window AROUND the match');
    assert.equal(hit.hits[0].snippet.length, 160);

    const many = await host.dispatch('tickets-viewer', 'search', [{ project: key, q: 'widgety' }], 'desktop');
    assert.equal(many.hits.length, 50, '60 tickets match; the wire carries 50');
    assert.equal(many.hits[0].id, 'c59', 'newest first');
  } finally { cleanup(); }
});

test('tickets-viewer: a taskDir that escapes the projects root is REFUSED and no file outside is opened', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/escape');
    const outside = mkTmpRoot('clodex-tv-outside-');
    const sentinelFile = path.join(outside, 'review-t5-r1.verdict.md');
    fs.writeFileSync(sentinelFile, 'VERDICT: ACCEPT\n');
    writeTicketsAt(home, key, [histTicket('t5', { taskDir: outside })]);

    const touched = [];
    const realRead = fs.readFileSync;
    const realReaddir = fs.readdirSync;
    fs.readFileSync = function (p, ...rest) {
      if (String(p).startsWith(outside)) touched.push(String(p));
      return realRead.call(this, p, ...rest);
    };
    fs.readdirSync = function (p, ...rest) {
      if (String(p).startsWith(outside)) touched.push(String(p));
      return realReaddir.call(this, p, ...rest);
    };
    let res;
    try {
      res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't5' }], 'desktop');
    } finally {
      fs.readFileSync = realRead;
      fs.readdirSync = realReaddir;
      fs.rmSync(outside, { recursive: true, force: true });
    }

    assert.equal(res.ok, false, 'the escape is a refusal, never a throw and never a served ticket');
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0);
    assert.equal('ticket' in res, false, 'a refusal carries no ticket');
    assert.deepEqual(touched, [], 'nothing outside the projects root was opened');
  } finally { cleanup(); }
});

test('tickets-viewer: the `ticket` response carries no token/auth/secret/password key at any depth', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/secrets');
    const dir = mkTaskDir(home, key, 'tasks/t8-work');
    fs.writeFileSync(path.join(dir, 'review-t8-r1.verdict.md'), 'VERDICT: ACCEPT\n');
    fs.writeFileSync(path.join(dir, 'review-t8-r1.diff'), FIXTURE_DIFF);
    fs.writeFileSync(path.join(dir, 'merge-t8.msg'), 'Merge t8\n');
    writeTicketsAt(home, key, [histTicket('t8', {
      taskDir: 'tasks/t8-work',
      report: 'done',
      token: 'sk-do-not-serve-this',
      respecs: [{ at: 1, by: 'lead', spec: 's', secret: 'nope' }],
      events: [{ at: 1, kind: 'add', by: 'lead', token: 'sk-do-not-serve-this' }],
    })]);

    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't8' }], 'desktop');
    assert.equal(res.ok, true);
    assert.ok(res.ticket.rounds.length > 0, 'ENTER: the response really has a rounds subtree to walk');
    assert.equal(findSecretKey(res), null, 'a secret-named key anywhere in the response');
  } finally { cleanup(); }
});

test('t1273: tickets-viewer `ticket` serves the events list, sanitized, and [] for a record without one', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/events');
    writeTicketsAt(home, key, [
      histTicket('t1', {
        taskDir: '',
        events: [
          { at: 1699000000000, kind: 'add', by: 'lead' },
          'not an event',
          [1, 2],
          { at: 'soon', kind: 'start', by: 'lead', to: 'hand-1', note: { deep: true } },
          { at: 1699000000002, kind: 'done', by: 'hand-1', round: 1, reason: 'y'.repeat(300) },
          { at: 1699000000003, kind: 'accept', by: 'lead', closedOut: true },
        ],
      }),
      histTicket('t2', { taskDir: '' }),
    ]);
    const res = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't1' }], 'desktop');
    assert.equal(res.ok, true);
    assert.deepStrictEqual(res.ticket.events, [
      { at: 1699000000000, kind: 'add', by: 'lead' },
      { at: null, kind: 'start', by: 'lead', to: 'hand-1' },
      { at: 1699000000002, kind: 'done', by: 'hand-1', round: 1, reason: 'y'.repeat(200) },
      { at: 1699000000003, kind: 'accept', by: 'lead', closedOut: true },
    ]);
    const old = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't2' }], 'desktop');
    assert.equal(old.ok, true);
    assert.deepStrictEqual(old.ticket.events, [], 'a pre-upgrade record with no events key reads as an empty list');
  } finally { cleanup(); }
});

test('tickets-viewer: `ticket`, `search` and `closed` serve the WEB surface, unlike the writers beside them', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/hist/web');
    writeTicketsAt(home, key, [histTicket('t1', { taskDir: '' })]);
    for (const [method, payload] of [['ticket', { project: key, id: 't1' }], ['search', { project: key, q: 't1' }], ['closed', { project: key }]]) {
      assert.equal((await host.dispatch('tickets-viewer', method, [payload], 'web')).ok, true,
        `${method} must serve the web surface`);
      assert.equal((await host.dispatch('tickets-viewer', method, [payload], 'desktop')).ok, true,
        `${method} serves the desktop too`);
    }
  } finally { cleanup(); }
});

test('tickets-viewer: `closed` counts the rounds `ticket` would serve, including ones derived from disk', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/closed/derived');
    const dir = mkTaskDir(home, key, 'tasks/t9-work');
    fs.writeFileSync(path.join(dir, 'review-t9-r1.verdict.md'), 'VERDICT: REWORK\n');
    fs.writeFileSync(path.join(dir, 'review-t9-r2.verdict.md'), 'VERDICT: ACCEPT\n');
    writeTicketsAt(home, key, [histTicket('t9', { taskDir: 'tasks/t9-work' })]);
    const detail = await host.dispatch('tickets-viewer', 'ticket', [{ project: key, id: 't9' }], 'desktop');
    assert.equal(detail.ticket.rounds.length, 2, 'ENTER: the detail pane derives two rounds');
    const res = await host.dispatch('tickets-viewer', 'closed', [{ project: key }], 'desktop');
    assert.equal(res.rows[0].rounds, 2);
  } finally { cleanup(); }
});

test('tickets-viewer: `closed` lists done AND cancelled newest-first, and `state` narrows it', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/closed/order');
    writeTicketsAt(home, key, [
      histTicket('t1', { state: 'done', closedAt: 1000 }),
      histTicket('t2', { state: 'cancelled', closedAt: 3000 }),
      histTicket('t3', { state: 'done', closedAt: 2000 }),
      histTicket('t4', { state: 'open', closedAt: null }),
    ]);

    const all = await host.dispatch('tickets-viewer', 'closed', [{ project: key }], 'desktop');
    assert.equal(all.ok, true);
    assert.equal(all.total, 3, 'ENTER: the open record is not in the population this pages over');
    assert.deepEqual(all.rows.map((r) => r.id), ['t2', 't3', 't1'], 'newest closing first');
    assert.deepEqual(all.rows[0], {
      id: 't2', title: 'title t2', state: 'cancelled', assignee: 'hand',
      closedAt: 3000, verdict: null, mergeMark: null, flake: '', rounds: 0,
    }, 'exactly the projected fields, and nothing the record carries beside them');

    const done = await host.dispatch('tickets-viewer', 'closed', [{ project: key, state: 'done' }], 'desktop');
    assert.deepEqual(done.rows.map((r) => r.id), ['t3', 't1']);
    assert.equal(done.total, 2, 'total counts the FILTERED population, not the board');
  } finally { cleanup(); }
});

test('tickets-viewer: `closed` pages with offset and limit, and total stays the whole population', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/closed/paging');
    writeTicketsAt(home, key, [
      histTicket('t1', { closedAt: 1000 }),
      histTicket('t2', { closedAt: 2000 }),
      histTicket('t3', { closedAt: 3000 }),
    ]);

    const first = await host.dispatch('tickets-viewer', 'closed', [{ project: key, limit: 2, offset: 0 }], 'desktop');
    assert.deepEqual(first.rows.map((r) => r.id), ['t3', 't2']);
    assert.equal(first.total, 3);
    assert.equal(first.offset, 0);
    assert.equal(first.limit, 2);

    const second = await host.dispatch('tickets-viewer', 'closed', [{ project: key, limit: 2, offset: 2 }], 'desktop');
    assert.deepEqual(second.rows.map((r) => r.id), ['t1'], 'the tail page is short, not wrapped');
    assert.equal(second.total, 3);

    const past = await host.dispatch('tickets-viewer', 'closed', [{ project: key, limit: 2, offset: 5 }], 'desktop');
    assert.deepEqual(past.rows, [], 'an offset past the end is empty, not an error');
    assert.equal(past.total, 3, 'and still reports how much there was');
  } finally { cleanup(); }
});

test('tickets-viewer: `closed` derives rounds for the page it returns, not for every closed ticket', async (t) => {
  const { host, home, cleanup } = boot();
  t.after(cleanup);
  const key = mkProject(home, '/closed/page-rounds');
  const dirs = {};
  for (const id of ['t1', 't2', 't3']) dirs[id] = mkTaskDir(home, key, `tasks/${id}-work`);
  writeTicketsAt(home, key, [
    histTicket('t1', { closedAt: 1000, taskDir: 'tasks/t1-work' }),
    histTicket('t2', { closedAt: 2000, taskDir: 'tasks/t2-work' }),
    histTicket('t3', { closedAt: 3000, taskDir: 'tasks/t3-work' }),
  ]);
  const read = [];
  const real = fs.readdirSync;
  fs.readdirSync = function spy(p, ...rest) { read.push(String(p)); return real.call(this, p, ...rest); };
  t.after(() => { fs.readdirSync = real; });
  const res = await host.dispatch('tickets-viewer', 'closed', [{ project: key, limit: 1, offset: 0 }], 'desktop');
  assert.deepEqual(res.rows.map((r) => r.id), ['t3']);
  assert.ok(read.includes(dirs.t3), `ENTER: the returned row's task dir was read: ${read.join(', ')}`);
  assert.deepEqual(read.filter((p) => p === dirs.t1 || p === dirs.t2), [], 'an off-page ticket\'s task dir was read');
});

test('tickets-viewer: `closed` clamps the page size and refuses a state that is not a closed one', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/closed/limits');
    writeTicketsAt(home, key, [histTicket('t1')]);

    const huge = await host.dispatch('tickets-viewer', 'closed', [{ project: key, limit: 500 }], 'desktop');
    assert.equal(huge.ok, true);
    assert.equal(huge.limit, 100);

    const dflt = await host.dispatch('tickets-viewer', 'closed', [{ project: key }], 'desktop');
    assert.equal(dflt.limit, 50);

    const open = await host.dispatch('tickets-viewer', 'closed', [{ project: key, state: 'open' }], 'desktop');
    assert.equal(open.ok, false, 'this verb pages CLOSED tickets; an open filter is a caller bug');
    assert.match(open.error, /done, cancelled, all/);
  } finally { cleanup(); }
});

test('tickets-viewer: the `closed` response carries no token/auth/secret/password key at any depth', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/closed/secrets');
    writeTicketsAt(home, key, [histTicket('t8', {
      token: 'sk-do-not-serve-this',
      cost: { usd: 1, auth: 'bearer nope' },
      rounds: [{ round: 1, secret: 'nope' }],
    })]);

    const res = await host.dispatch('tickets-viewer', 'closed', [{ project: key }], 'desktop');
    assert.equal(res.ok, true);
    assert.equal(res.rows.length, 1, 'ENTER: the record carrying those keys really came back as a row');
    assert.equal(res.rows[0].rounds, 1, 'and its rounds were counted, not copied');
    assert.equal(findSecretKey(res), null, 'a secret-named key anywhere in the response');
  } finally { cleanup(); }
});

test('tickets-viewer: `feed` flattens every ticket\'s events newest-first, and an eventless record contributes nothing', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/feed/order');
    const tickets = [
      histTicket('t1', { title: 'legacy' }),
      histTicket('t2', {
        title: 'closed one',
        events: [
          { at: 1000, kind: 'add', by: 'lead', to: 'hand', sha: 'x' },
          { at: 3000, kind: 'verdict', by: 'reviewer', verdict: 'ACCEPT', round: 1 },
          { at: 4000, kind: 'merged', by: 'ticket-loop', sha: 'abc' },
          { at: 'soon', kind: 'nudge', by: 'watchdog' },
        ],
      }),
      histTicket('t3', {
        title: 'open one',
        state: 'open',
        closedAt: null,
        events: [
          { at: 2000, kind: 'start', by: 'lead' },
          { at: 5000, kind: 'merge-failed', by: 'ticket-loop', step: 'verify' },
        ],
      }),
    ];
    assert.equal(tickets.filter((t) => !('events' in t)).length, 1, 'ENTER: the fixture holds one record without `events`');
    writeTicketsAt(home, key, tickets);

    const res = await host.dispatch('tickets-viewer', 'feed', [{ project: key }], 'web');
    assert.deepStrictEqual(res, {
      ok: true,
      limit: 200,
      rows: [
        { at: 5000, id: 't3', title: 'open one', kind: 'merge-failed', by: 'ticket-loop', step: 'verify' },
        { at: 4000, id: 't2', title: 'closed one', kind: 'merged', by: 'ticket-loop' },
        { at: 3000, id: 't2', title: 'closed one', kind: 'verdict', by: 'reviewer', verdict: 'ACCEPT', round: 1 },
        { at: 2000, id: 't3', title: 'open one', kind: 'start', by: 'lead' },
        { at: 1000, id: 't2', title: 'closed one', kind: 'add', by: 'lead' },
      ],
    });
  } finally { cleanup(); }
});

test('tickets-viewer: `feed` keeps the newest `limit` rows, defaults to 200 and caps at 1000', async () => {
  const { host, home, cleanup } = boot();
  try {
    const key = mkProject(home, '/feed/limit');
    const events = Array.from({ length: 1005 }, (_, i) => ({ at: i + 1, kind: 'nudge', by: 'watchdog' }));
    writeTicketsAt(home, key, [histTicket('t1', { state: 'open', closedAt: null, events })]);

    const two = await host.dispatch('tickets-viewer', 'feed', [{ project: key, limit: 2 }], 'desktop');
    assert.deepStrictEqual(two.rows.map((r) => r.at), [1005, 1004]);
    const dflt = await host.dispatch('tickets-viewer', 'feed', [{ project: key }], 'desktop');
    assert.equal(dflt.rows.length, 200);
    const big = await host.dispatch('tickets-viewer', 'feed', [{ project: key, limit: 5000 }], 'desktop');
    assert.equal(big.rows.length, 1000);
    assert.equal(big.limit, 1000);
  } finally { cleanup(); }
});

test('tickets-viewer: `feed` is a read listed in manifest surfaces, and the plugin is on by default', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'plugins', 'tickets-viewer', 'manifest.json'), 'utf8'));
  assert.equal(manifest.surfaces.feed, 'any');
  assert.equal(manifest.enabledByDefault, true);
});

test('t2382: shape() carries the stamped boxHoldReason and leaves a ticket without one empty', () => {
  const now = Date.now();
  const held = (over) => ticket('h1', { assignee: 'hand', state: 'done', loopStep: 'verify', closedAt: now - HOUR, ...over });
  const shape = (t) => viewerEngine._internals.shape(t, now, 30 * 60 * 1000).boxHold;
  assert.equal(shape(held({ boxHoldReason: 'no share' })), 'no share');
  assert.equal(shape(held({})), '');
});
