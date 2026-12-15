// Run: node --test
// t303 — the ticket verbs work with NO team. Covers project-root.js (the
// git-root walk, including the worktree→main-checkout rule) and the seven
// `[agent:task …]` handlers driven through a SOLO session-manager fixture.
//
// Every solo test asserts its PRECONDITION first: the fixture's `resolveTeam`
// really answers null for the cwd under test. A solo assertion in a fixture
// that happens to resolve a team runs the TEAM path and proves nothing — the
// behaviours are similar enough that most such assertions still pass.
const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');
const osReal = require('node:os');

const { createSessionManager, ticketCloseLine } = require('../session-manager');
const { mkTmpRoot } = require('./lib/tmp-roots');
// t353: the dispatch head carries the close verb. Imported, not copied — the
// pins in this file are ENTER/setup assertions about WHICH delivery happened,
// not about the verb's wording. The wording is pinned once in
// session-manager.test.js (a deliberate copy) and against the tickets-viewer
// duplicate in tickets-viewer-path-parity.test.js; a third hand-copy here would
// just be a third place to forget.
const specBody = (id, spec) => `[ticket ${id}] ${ticketCloseLine(id)}${spec}`;
const { findRepoRoot } = require('../project-root');
const { projectDirFor } = require('../clodex-paths');
const ticketsMod = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');

function tmp(prefix) {
  return fsReal.realpathSync(mkTmpRoot(prefix));
}

// ---------------------------------------------------------------- project-root

test('findRepoRoot: a `.git` DIRECTORY makes that ancestor the root, from any depth', () => {
  const repo = tmp('clodex-pr-');
  fsReal.mkdirSync(pathReal.join(repo, '.git'));
  const deep = pathReal.join(repo, 'a', 'b', 'c');
  fsReal.mkdirSync(deep, { recursive: true });
  assert.strictEqual(findRepoRoot(repo), repo);
  assert.strictEqual(findRepoRoot(deep), repo, 'walks up to the repo root');
});

// The rule that keeps every ticket seat on the lead's board: seats work in
// worktrees, and a worktree answering with its own path would key a board dir
// (hashed over this string) that nothing else reads.
test('findRepoRoot: a linked WORKTREE resolves to the MAIN checkout, not to itself', () => {
  const base = tmp('clodex-pr-');
  const main = pathReal.join(base, 'repo');
  const wt = pathReal.join(base, 'repo-feature');
  fsReal.mkdirSync(pathReal.join(main, '.git', 'worktrees', 'feature'), { recursive: true });
  fsReal.mkdirSync(wt);
  fsReal.writeFileSync(pathReal.join(wt, '.git'),
    `gitdir: ${pathReal.join(main, '.git', 'worktrees', 'feature')}\n`);
  assert.strictEqual(findRepoRoot(wt), main, 'worktree keys the main checkout');
  assert.strictEqual(findRepoRoot(wt), findRepoRoot(main), 'both agree on one root');
});

test('findRepoRoot: outside any repo → null (no cwd fallback)', () => {
  const bare = tmp('clodex-pr-');
  assert.strictEqual(findRepoRoot(bare), null);
  assert.strictEqual(findRepoRoot(''), null);
  assert.strictEqual(findRepoRoot(null), null);
});

// A submodule's `.git` FILE has no `worktrees/` segment. It must not be read as
// a worktree pointer; the walk continues to the containing repo.
test('findRepoRoot: a `.git` file WITHOUT a worktrees segment does not resolve as a worktree', () => {
  const repo = tmp('clodex-pr-');
  fsReal.mkdirSync(pathReal.join(repo, '.git'));
  const sub = pathReal.join(repo, 'vendor', 'sub');
  fsReal.mkdirSync(sub, { recursive: true });
  fsReal.writeFileSync(pathReal.join(sub, '.git'), `gitdir: ${pathReal.join(repo, '.git', 'modules', 'sub')}\n`);
  assert.strictEqual(findRepoRoot(sub), repo, 'falls through to the containing repo');
});

// ------------------------------------------------------------- solo fixture

// A REAL git repo on disk: findRepoRoot walks the filesystem, so a stubbed fs
// would test the stub and not the rule the board key depends on.
function mkSolo({ team = null, cwdSub = null } = {}) {
  const home = tmp('clodex-solo-home-');
  const repo = tmp('clodex-solo-repo-');
  fsReal.mkdirSync(pathReal.join(repo, '.git'));
  const cwd = cwdSub ? pathReal.join(repo, cwdSub) : repo;
  if (cwdSub) fsReal.mkdirSync(cwd, { recursive: true });

  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const injected = [];
  const gated = [];
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => [], get: () => null }),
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
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    // The SOLO precondition, wired as production behaves: no team.json owns the
    // cwd, and `findProjectRoot` is itself team-derived so it answers null too.
    resolveTeam: (c) => (team && c && c.startsWith(team.root) ? team : null),
    findProjectRoot: (c) => (team && c && c.startsWith(team.root) ? team.root : null),
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out == null || out === '') return;
    injected.push(out);
  };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._gatedDeliver = (target, sender, body) => { gated.push({ target, sender, body }); return { queued: true }; };

  const seat = (name, c = cwd) => {
    m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd: c, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  const boardPath = (root) => pathReal.join(projectDirFor(home, root), 'tickets.json');
  return {
    m, home, repo, cwd, tstore, injected, gated, seat, deps, boardPath,
    load: () => tstore.load(repo),
    one: (id) => tstore.load(repo).find((t) => t.id === id),
    last: () => injected[injected.length - 1],
  };
}

// The precondition every solo test below leans on, asserted once as its own
// test so a fixture that silently starts resolving a team fails HERE — loudly
// and in one place — rather than turning each solo test into a team test.
test('solo fixture precondition: no team resolves for the session cwd', () => {
  const f = mkSolo();
  assert.strictEqual(f.deps.resolveTeam(f.cwd), null, 'resolveTeam answers null — this is the solo path');
  assert.strictEqual(f.deps.findProjectRoot(f.cwd), null, 'findProjectRoot is team-derived and null too');
});

// ------------------------------------------------------------------ the verbs

test('solo add: an unassigned ticket opens on the project board with no team', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');

  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'note to self\ndetail' });

  const t = f.one('t1');
  assert.ok(t, 'ticket persisted to the project board');
  assert.strictEqual(t.state, 'open');
  assert.strictEqual(t.assignee, null, 'unassigned — solo add opens backlog');
  assert.strictEqual(t.title, 'note to self');
  assert.strictEqual(t.opener, 'solo');
  assert.match(f.last(), /ticket t1 \(backlog\)/);
});

// The funnel's whole purpose. Not a path-formatting assertion: it pins that the
// SOLO write and the TEAM read land on one file, which is the failure the
// ruling called silent-split.
test('solo add writes the SAME board file a team rooted at that repo resolves', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'shared board' });

  const soloBoard = f.boardPath(f.repo);
  assert.ok(fsReal.existsSync(soloBoard), 'solo verb wrote the project board');
  // The path a team whose root IS this repo would key — same derivation, same file.
  assert.strictEqual(soloBoard, f.boardPath(findRepoRoot(f.cwd)),
    'solo and team-rooted derivations agree on one board');
  const onDisk = JSON.parse(fsReal.readFileSync(soloBoard, 'utf-8'));
  assert.strictEqual(onDisk.length, 1);
  assert.strictEqual(onDisk[0].id, 't1');
});

test('solo add from a SUBDIR keys the repo root, not the cwd', () => {
  const f = mkSolo({ cwdSub: 'src/deep' });
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  assert.notStrictEqual(f.cwd, f.repo, 'PRECONDITION: cwd is below the repo root');

  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'from a subdir' });

  assert.strictEqual(f.load().length, 1, 'landed on the repo-root board');
  assert.ok(!fsReal.existsSync(f.boardPath(f.cwd)), 'no second board keyed to the subdir');
});

test('solo add: no git repo → refuses, naming why, and writes no board', () => {
  const f = mkSolo();
  const bare = tmp('clodex-norepo-');
  const s = f.seat('solo', bare);
  assert.strictEqual(f.deps.resolveTeam(bare), null, 'PRECONDITION: no team');
  assert.strictEqual(findRepoRoot(bare), null, 'PRECONDITION: not inside a repo');

  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'nowhere' });

  assert.match(f.last(), /not on a team and is not inside a git repository/);
  assert.ok(!fsReal.existsSync(f.boardPath(bare)), 'no board minted outside a repo');
});

test('solo add on a malformed board replies the refusal and leaves the board bytes intact', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  const file = f.boardPath(f.repo);
  fsReal.mkdirSync(pathReal.dirname(file), { recursive: true });
  fsReal.writeFileSync(file, '{ not json');

  assert.doesNotThrow(() => f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'lost?' }));

  assert.strictEqual(f.last(), `[agent:task] error: task add failed: tickets board at ${file} is not valid JSON; refusing to overwrite`);
  assert.strictEqual(fsReal.readFileSync(file, 'utf-8'), '{ not json');
});

test('solo assign: the target names a LIVE SESSION (no roles exist to match)', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  const worker = f.seat('worker');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');

  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'work' });
  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'worker', id: 't1', body: '' });

  assert.strictEqual(f.one('t1').assignee, 'worker', 'assigned to the live session');
  assert.ok(f.gated.some((g) => g.target === 'worker'), 'spec delivered to that session');
  assert.ok(worker, 'the live session was the resolution target');
});

test('solo assign: an unknown target is refused in session vocabulary, not role vocabulary', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'work' });

  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'ghost', id: 't1', body: '' });

  assert.match(f.last(), /"ghost" is not a live session/);
  assert.doesNotMatch(f.last(), /team role/, 'solo must not offer a vocabulary it has no members of');
  assert.strictEqual(f.one('t1').assignee, null, 'unchanged');
});

// The lead gates are a no-op solo, not a refusal: there is exactly one actor.
test('solo done: the sender closes its own ticket with no lead in the system', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'finish me' });

  f.m._handleTask(s, { type: 'task', sub: 'done', who: null, id: 't1', body: 'did it' });

  const t = f.one('t1');
  assert.strictEqual(t.state, 'done');
  assert.strictEqual(t.closedBy, 'solo');
  assert.match(f.last(), /ticket t1 closed \(done\)/);
});

test('solo done: the ASSIGNEE may close, and no spec is dispatched onward', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  const worker = f.seat('worker');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'first' });
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'second' });
  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'worker', id: 't1', body: '' });
  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'worker', id: 't2', body: '' });
  const before = f.gated.length;
  // ENTER: the payoff below is an ABSENCE, and an absence is equally true of a
  // board where the assign never landed at all — which is exactly what a gate
  // refusing these tickets would produce. Pinning the assignment first is what
  // makes the empty slice mean "did not auto-advance" rather than "never ran".
  assert.strictEqual(f.one('t1').assignee, 'worker', 'ENTER: t1 really reached the assignee');
  assert.strictEqual(f.one('t2').assignee, 'worker', 'ENTER: and t2 is queued on that same seat, or nothing could advance');

  f.m._handleTask(worker, { type: 'task', sub: 'done', who: null, id: 't1', body: 'done by assignee' });

  assert.strictEqual(f.one('t1').state, 'done', 'the assignee closed it');
  // _advanceSeat no-ops solo: t2 is open and assigned to `worker`, so a team
  // context would hand it over here. Solo must not auto-dispatch.
  assert.strictEqual(f.one('t2').state, 'open', 'the next ticket stays open');
  // `\b`, not `]`: the advance's delivery carries a REPLAY head, so an anchor
  // closing on `]` cannot match the only shape this path could ever emit, and the
  // filter empties for the wrong reason. Any head naming t2 must be caught.
  //
  // What this actually guards is NOT the solo early-return above it: solo
  // synthesises `lead: session.name` (session-manager.js, `solo: true`), so the
  // closer IS the lead and `_deliverTicketSpec` returns `{self:true}` before it
  // can deliver. Deleting either guard alone leaves the other holding the line —
  // measured, at this commit and at 6eee69f. Removing BOTH is what reds this, and
  // it reds ONLY with this widened anchor.
  assert.deepStrictEqual(f.gated.slice(before).filter((g) => /^\[ticket t2\b/.test(g.body)), [],
    'no spec auto-advanced to a session that never enrolled');
});

test('solo reject / cancel: operate on the project board', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'a' });
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'b' });

  f.m._handleTask(s, { type: 'task', sub: 'cancel', who: null, id: 't2', body: 'not needed' });
  assert.strictEqual(f.one('t2').state, 'cancelled');

  f.m._handleTask(s, { type: 'task', sub: 'done', who: null, id: 't1', body: 'report' });
  f.m._handleTask(s, { type: 'task', sub: 'reject', who: null, id: 't1', body: 'redo it' });
  assert.strictEqual(f.one('t1').state, 'open', 'reject reopens on the solo board');
});

test('solo list: reads the project board and heads it with the repo basename', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'alpha task' });
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'beta task' });

  f.m._handleTask(s, { type: 'task', sub: 'list', who: null, id: null, body: '' });

  const out = f.last();
  assert.match(out, /alpha task/);
  assert.match(out, /beta task/);
  assert.match(out, new RegExp(`tickets on ${pathReal.basename(f.repo)}`),
    'headed by the derived root basename, locatable on disk');
});

test('solo park: parks and unparks without a team', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  assert.strictEqual(f.deps.resolveTeam(s.cwd), null, 'PRECONDITION: no team');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'later' });

  f.m._handleTask(s, { type: 'task', sub: 'park', who: null, id: 't1', body: '' });
  assert.strictEqual(f.one('t1').parked, true);
  f.m._handleTask(s, { type: 'task', sub: 'park', who: null, id: 't1', body: '' });
  assert.strictEqual(f.one('t1').parked, undefined, 'unparked clears the flag, not stores false');
});

// ------------------------------------------------- the compatibility line

// The team path must not move. Same repo on disk, but a team OWNS it: the board
// key comes from team.root and the role vocabulary is back.
test('team path unchanged: with a team resolved, the board keys team.root and roles still resolve', () => {
  const base = tmp('clodex-team-repo-');
  const root = pathReal.join(base, 'proj');
  fsReal.mkdirSync(pathReal.join(root, '.git'), { recursive: true });
  const team = {
    name: 'team', root, lead: 'lead', watchdogMs: null,
    roles: { lead: { instantiate: 'session' }, hand: { instantiate: 'session' } },
  };
  const f = mkSolo({ team });
  // Point the fixture's sessions at the TEAM's root rather than its own repo.
  const lead = f.seat('lead', root);
  f.seat('team-hand', root);
  assert.strictEqual(f.deps.resolveTeam(root), team, 'PRECONDITION: a team DOES resolve here');

  f.m._handleTask(lead, { type: 'task', sub: 'add', who: 'hand', id: null, body: 'team work' });
  // A REAL team resolves here, so unlike every other test in this file the t431
  // dispatch gate applies. Stamped on the record rather than written into the
  // spec, because the delivered body is pinned byte-for-byte below.
  {
    const ts = f.tstore.load(root);
    ts[0].taskDir = 'tasks/team-work/SPEC.md';
    f.tstore.save(root, ts);
  }
  // t308 split the dispatch half out of `add`, so the re-pin and the delivery
  // this test pins now happen at `start`. What it is actually checking is
  // unchanged and still worth checking: on the TEAM path the board keys
  // team.root and the role vocabulary resolves, where the solo path has neither.
  f.m._handleTask(lead, { type: 'task', sub: 'start', who: null, id: 't1', body: '' });

  const board = f.tstore.load(root);
  assert.strictEqual(board.length, 1, 'written to the team.root board');
  assert.strictEqual(board[0].assignee, 'team-hand', 'role resolved and re-pinned to the seat');
  assert.strictEqual(board[0].role, 'hand', 'the filed role survives — team semantics intact');
  assert.deepStrictEqual(f.gated, [{ target: 'team-hand', sender: 'lead', body: specBody('t1', 'team work') }],
    'spec delivered through the unchanged team path');
});

test('team path unchanged: a non-lead still cannot open a ticket', () => {
  const base = tmp('clodex-team-repo-');
  const root = pathReal.join(base, 'proj');
  fsReal.mkdirSync(pathReal.join(root, '.git'), { recursive: true });
  const team = {
    name: 'team', root, lead: 'lead', watchdogMs: null,
    roles: { lead: { instantiate: 'session' }, hand: { instantiate: 'session' } },
  };
  const f = mkSolo({ team });
  const hand = f.seat('team-hand', root);
  assert.strictEqual(f.deps.resolveTeam(root), team, 'PRECONDITION: a team DOES resolve here');

  f.m._handleTask(hand, { type: 'task', sub: 'add', who: null, id: null, body: 'sneaky' });

  assert.match(f.last(), /only the team lead \(lead\) can open a ticket/,
    'the lead gate still refuses where a team exists');
  assert.strictEqual(f.tstore.load(root).length, 0, 'nothing written');
});

test('solo: a spec the seat never turned on is redelivered at the deadline', () => {
  const f = mkSolo();
  const s = f.seat('solo');
  const worker = f.seat('worker');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'work' });
  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'worker', id: 't1', body: '' });
  assert.strictEqual(f.deps.resolveTeam(worker.cwd), null, 'PRECONDITION: no team');
  worker._specUnconfirmed = { ticketId: 't1', kind: 'spec', retried: false, since: 0 };
  f.gated.length = 0;
  f.m._checkSpecConfirm(worker);
  assert.ok(f.gated.some((g) => g.target === 'worker' && /REPLAY/.test(g.body)),
    `the spec is redelivered to the seat: ${JSON.stringify(f.gated)}`);
});

test('t2750: a spec still unconfirmed after its redelivery writes an escalated event and the Assistant queues exactly one ticket-escalated', () => {
  const { tapAssistant } = require('./lib/assistant-tap');
  const f = mkSolo();
  const s = f.seat('solo');
  const worker = f.seat('worker');
  f.m._handleTask(s, { type: 'task', sub: 'add', who: null, id: null, body: 'work' });
  f.m._handleTask(s, { type: 'task', sub: 'assign', who: 'worker', id: 't1', body: '' });
  const tap = tapAssistant(f.tstore, f.repo, 'solo');
  worker._specUnconfirmed = { ticketId: 't1', kind: 'spec', retried: true, since: 0, at: Date.now() };
  f.gated.length = 0;
  f.m._checkSpecConfirm(worker);
  assert.ok(f.gated.some((g) => /\[ticket t1 ESCALATED\] the loop stopped at: spec-undelivered/.test(g.body)), `ENTER: it escalated: ${JSON.stringify(f.gated)}`);
  const rows = f.one('t1').events.filter((e) => e.kind === 'escalated').map(({ at, ...e }) => ({ ...e, at: typeof at }));
  assert.deepStrictEqual(rows, [{ kind: 'escalated', by: 'ticket-loop', step: 'spec-undelivered', at: 'number' }]);
  assert.deepStrictEqual(tap.kinds('t1'), ['ticket-escalated']);
  tap.dispose();
});
