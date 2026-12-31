// Run: node --test
// The engine→ipc-handlers seam for the teams front door (teams-design.md [internal design doc, not in this repo],
// tasks/7-front-door REWORK 1). The green suite once masked a DEAD front door:
// createTeam/addRole/resolveTeam/listTeams were threaded into the SessionManager
// deps but NOT createEngine's return, so ipc-handlers destructured `undefined`
// and every team:* handler threw `not a function` internally — swallowed into
// {ok:false}. These tests drive the REGISTERED handlers with STUBBED writers and
// assert the handler REACHES the writer (arguments forwarded), not that it merely
// returns {ok:false}. Two guards in one: (a) createEngine must actually export
// the writers (the missing-seam regression), asserted separately below; (b) the
// handlers forward to them correctly.
'use strict';

const { test } = require('node:test');
require('./lib/engine-isolation');
const assert = require('node:assert');
const { mkTmpRoot } = require('./lib/tmp-roots');

// Register ipc-handlers with capturing transport seams + a Proxy of inert stubs
// for everything EXCEPT the named overrides, so a handler body can run against
// real stubbed writers. Returns { handlers, calls } — handlers keyed by channel.
function registerWith(overrides = {}) {
  const handlers = {};
  const capture = {
    handle: (ch, fn) => { handlers[ch] = fn; },
    on: (ch, fn) => { handlers[ch] = fn; },
  };
  const stub = () => () => {};
  const deps = new Proxy({
    ...capture,
    log: { info() {}, warn() {}, error() {} },
    ...(overrides.templates && !overrides.listAllTemplates ? { listAllTemplates: () => overrides.templates.list() } : {}),
    ...overrides,
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return stub();
    },
  });
  const { registerIpcHandlers } = require('../ipc-handlers');
  registerIpcHandlers(deps);
  return handlers;
}

// A minimal manager stub whose create() records the spawn params — the team
// handlers must fall through to it AFTER the manifest write.
function fakeManager(created) {
  return {
    create: async (...args) => { created.push(args); return { name: args[0], team: 'shop' }; },
    sessions: new Map(),
    list: () => [],
  };
}

test('team:create reaches createTeam with {name,root,lead} then spawns', async () => {
  const created = [];
  const writes = [];
  const handlers = registerWith({
    manager: fakeManager(created),
    createTeam: (arg) => { writes.push(['createTeam', arg]); return { name: arg.name }; },
    agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [], getStrip: () => 0 },
    persistence: { list: () => [], setStripLevel: () => {}, get: () => null },
    workspaceOfSender: () => 'ws1',
  });
  const res = await handlers['team:create']({}, { teamName: 'shop', name: 'clodex', type: 'claude', cwd: '/proj', kit: 'default' });
  // The handler REACHED the writer with the right shape — not a swallowed failure.
  assert.deepStrictEqual(writes, [['createTeam', { name: 'shop', root: '/proj', lead: 'clodex', kit: 'default', shareRoot: false }]]);
  assert.strictEqual(res.ok, true, 'handler returns ok after a successful write+spawn');

  assert.strictEqual(created.length, 1, 'falls through to the normal spawn');
  assert.strictEqual(created[0][0], 'clodex', 'seat name spawned');

  // t803: an IPC caller that names no kit must reach createTeam with the key
  // UNDEFINED rather than a value this handler picked — the default lives in
  // createTeam, and a second copy here is what would let the two disagree.
  writes.length = 0;
  await handlers['team:create']({}, { teamName: 'shop2', name: 'clodex2', type: 'claude', cwd: '/proj2' });
  assert.deepStrictEqual(writes, [['createTeam', { name: 'shop2', root: '/proj2', lead: 'clodex2', kit: undefined, shareRoot: false }]]);
  writes.length = 0;
  await handlers['team:create']({}, { teamName: 'shop3', name: 'clodex3', type: 'claude', cwd: '/proj', shareRoot: true });
  assert.deepStrictEqual(writes, [['createTeam', { name: 'shop3', root: '/proj', lead: 'clodex3', kit: undefined, shareRoot: true }]]);
});

function joinSeam(seedRoles = {}) {
  const created = [];
  const writes = [];
  const roles = { ...seedRoles };
  const loadManifest = (name) => ({ name, roles });
  const handlers = registerWith({
    manager: fakeManager(created),
    loadManifest,
    addRole: (team, role, def) => { writes.push([team, role, def]); roles[role] = def; return {}; },
    agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [], getStrip: () => 0 },
    persistence: { list: () => [], setStripLevel: () => {}, get: () => null },
    workspaceOfSender: () => 'ws1',
  });
  return { handlers, created, writes, loadManifest };
}

test('team:join MINTS the hand role (stock def) then REFUSES the standing seat', async () => {
  const { handlers, created, writes } = joinSeam();
  const res = await handlers['team:join']({}, { team: 'shop', role: 'hand', name: 'shop-hand', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(writes.length, 1, 'addRole reached');
  assert.strictEqual(writes[0][0], 'shop');
  assert.strictEqual(writes[0][1], 'hand');
  assert.strictEqual(writes[0][2].prompt, 'clodex-team-hand', 'stock hand def forwarded');
  assert.strictEqual(res.ok, false, 'a per-ticket role gets no standing seat');
  assert.match(res.error, /runs per ticket \(dispatch: worktree\)/);
  assert.match(res.error, /task add hand/, 'and the reply says how to dispatch instead');
  assert.strictEqual(created.length, 0, 'the spawn seam was NOT reached');
});

test('team:join as hand STILL SPAWNS when the manifest role carries no dispatch', async () => {
  const { handlers, created, writes } = joinSeam({
    hand: { prompt: 'clodex-team-hand', template: 'clodex-team-hand' },
  });
  const res = await handlers['team:join']({}, { team: 'old', role: 'hand', name: 'old-hand', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(writes.length, 0, 'an existing role is adopted, not minted');
  assert.strictEqual(res.ok, true, `expected the seam's ok (got: ${res.error})`);
  assert.strictEqual(created.length, 1, 'the spawn seam ran once');
});

test('team:join refuses a CUSTOM role the manifest marks dispatch: spawn', async () => {
  const { handlers, created } = joinSeam({
    analyst: { prompt: 'my-analyst', dispatch: 'spawn' },
  });
  const res = await handlers['team:join']({}, { team: 'shop', role: 'analyst', name: 'shop-analyst', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /dispatch: spawn/);
  assert.strictEqual(created.length, 0, 'the spawn seam was NOT reached');
});

test('team:join SPAWNS for lead even when the manifest hand-edits dispatch: worktree', async () => {
  const { handlers, created, writes, loadManifest } = joinSeam({
    lead: { prompt: 'clodex-team-lead', dispatch: 'worktree' },
  });
  assert.strictEqual(loadManifest('shop').roles.lead.dispatch, 'worktree', 'the fixture really seeds a non-standing dispatch on lead');
  const res = await handlers['team:join']({}, { team: 'shop', role: 'lead', name: 'shop-lead', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(writes.length, 0, 'an existing role is adopted, not minted');
  assert.strictEqual(res.ok, true, `expected the seam's ok (got: ${res.error})`);
  assert.strictEqual(created.length, 1, 'the spawn seam ran once');
});

test('team:join SPAWNS for reviewer even when the manifest hand-edits dispatch: spawn', async () => {
  const { handlers, created, writes, loadManifest } = joinSeam({
    reviewer: { prompt: 'clodex-team-reviewer', dispatch: 'spawn' },
  });
  assert.strictEqual(loadManifest('shop').roles.reviewer.dispatch, 'spawn', 'the fixture really seeds a non-standing dispatch on reviewer');
  const res = await handlers['team:join']({}, { team: 'shop', role: 'reviewer', name: 'shop-reviewer', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(writes.length, 0, 'an existing role is adopted, not minted');
  assert.strictEqual(res.ok, true, `expected the seam's ok (got: ${res.error})`);
  assert.strictEqual(created.length, 1, 'the spawn seam ran once');
});

test('team:join custom role forwards the picked prompt into the role def', async () => {
  const { handlers, writes } = joinSeam();
  await handlers['team:join']({}, { team: 'shop', role: 'analyst', prompt: 'my-analyst', name: 'shop-analyst', type: 'claude', cwd: '/proj/sub' });
  assert.strictEqual(writes[0][1], 'analyst');
  assert.deepStrictEqual(writes[0][2], { prompt: 'my-analyst' });
});

test('team:forCwd reaches resolveTeam and returns {team,root}', () => {
  const handlers = registerWith({
    resolveTeam: (cwd) => (cwd === '/proj/sub' ? { name: 'shop', root: '/proj' } : null),
  });
  assert.deepStrictEqual(handlers['team:forCwd']({}, '/proj/sub'), { team: 'shop', root: '/proj' });
  assert.deepStrictEqual(handlers['team:forCwd']({}, '/elsewhere'), { team: null, root: null });
});

test('team:names reaches listTeams; team:rolePrompts filters the library', () => {
  const handlers = registerWith({
    listTeams: () => ['shop', 'lab'],
    promptLibrary: { list: () => ([
      { name: 'clodex-team-hand', body: 'stock' },
      { name: 'clodex-team-lead', body: 'stock' },       // non-session → excluded
      { name: 'clodex-team-reviewer', body: 'stock' },   // non-session → excluded
      { name: 'house', body: 'no front matter' },        // undeclared → excluded
    ]) },
  });
  assert.deepStrictEqual(handlers['team:names']({}), { ok: true, names: ['shop', 'lab'] });
  // `prompts` is the picker's rail-filtered offering; `all` is everything on
  // disk. The popover needs both to tell "not installed" from "installed but off
  // the append rail" — one message for both facts sent the operator looking for
  // a file that was there the whole time (R3). Called with NO team, so `teamOwned`
  // is empty: this is the New Session join flow's library-only answer (t790).
  assert.deepStrictEqual(handlers['team:rolePrompts']({}), {
    ok: true,
    prompts: ['clodex-team-hand'],
    all: ['clodex-team-hand', 'clodex-team-lead', 'clodex-team-reviewer', 'house'],
    teamOwned: [],
  });
});

test('a write refusal surfaces as {ok:false} WITHOUT spawning', async () => {
  const created = [];
  const handlers = registerWith({
    manager: fakeManager(created),
    createTeam: () => { throw new Error('team "shop" already exists'); },
    agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [], getStrip: () => 0 },
    persistence: { list: () => [], setStripLevel: () => {}, get: () => null },
    workspaceOfSender: () => 'ws1',
  });
  const res = await handlers['team:create']({}, { teamName: 'shop', name: 'clodex', type: 'claude', cwd: '/proj' });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /already exists/);
  assert.strictEqual(created.length, 0, 'a refused write never spawns the session');
});

for (const name of ['.claude', 'CLAUDE.md', '.mcp.json', 'claude.md', '.MCP.JSON', 'Claude.Local.md']) {
  test(`team:create refuses the lead name ${name} before createTeam writes anything`, async () => {
    const created = [];
    const writes = [];
    const handlers = registerWith({
      manager: fakeManager(created),
      createTeam: (arg) => { writes.push(arg); return { name: arg.name }; },
      agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [], getStrip: () => 0 },
      persistence: { list: () => [], setStripLevel: () => {}, get: () => null },
      workspaceOfSender: () => 'ws1',
    });
    const res = await handlers['team:create']({}, { teamName: 'shop', name, type: 'claude', cwd: '/proj' });
    assert.deepStrictEqual(res, { ok: false, error: `"${name}" is a reserved name` });
    assert.deepStrictEqual(writes, []);
    assert.strictEqual(created.length, 0);
  });
}

// --- T29 Layer A Slice 2: the metadata-mutation IPC handlers (GUI backend) ---
// Operator-driven (no lead-gate here — the renderer IS the operator). removeRole/
// renameRole run manager._roleInUse (C5) BEFORE the mutator and return
// {ok:false, blockedBy} when a seat/ticket references the role.
test('team:setRole / team:setWatchdog forward to their mutators and return the reloaded team', () => {
  const writes = [];
  const handlers = registerWith({
    setRole: (t, r, patch) => { writes.push(['setRole', t, r, patch]); return { name: t, roles: {} }; },
    setTeamWatchdog: (t, ms) => { writes.push(['setTeamWatchdog', t, ms]); return { name: t, watchdogMs: ms }; },
  });
  const r1 = handlers['team:setRole']({}, 'shop', 'runner', { brief: 'new' });
  assert.deepStrictEqual(writes[0], ['setRole', 'shop', 'runner', { brief: 'new' }]);
  assert.strictEqual(r1.ok, true);
  assert.ok(r1.team, 'returns the reloaded manifest');
  const r2 = handlers['team:setWatchdog']({}, 'shop', 600000);
  assert.deepStrictEqual(writes[1], ['setTeamWatchdog', 'shop', 600000]);
  assert.strictEqual(r2.ok, true);
});

test('team:setLead forwards the SEAT name to setLead and returns the reloaded team', () => {
  const writes = [];
  const handlers = registerWith({
    setLead: (t, seat) => { writes.push(['setLead', t, seat]); return { name: t, lead: seat }; },
    // Wired alongside so a handler that reached the ROLE mutator instead of the
    // seat one fails loudly here rather than silently editing reserved topology.
    setRole: (t, r, patch) => { writes.push(['setRole', t, r, patch]); return { name: t, roles: {} }; },
  });
  const res = handlers['team:setLead']({}, 'shop', 'shop-lead-2');
  assert.deepStrictEqual(writes, [['setLead', 'shop', 'shop-lead-2']], 'setLead reached, and setRole was NOT');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.team.lead, 'shop-lead-2', 'the reloaded manifest carries the new pointer');
});

test('team:setLead surfaces a writer refusal as {ok:false} rather than throwing', () => {
  const handlers = registerWith({
    setLead: () => { throw new Error('team "shop" lead must be a seat name matching /re/'); },
  });
  const res = handlers['team:setLead']({}, 'shop', 'bad name!');
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /must be a seat name matching/);
});

test('team:removeRole runs the C5 guard: free role removes, a referenced role returns {ok:false, blockedBy}', () => {
  const writes = [];
  let inUse = { seats: [], tickets: [] };
  const handlers = registerWith({
    loadManifest: (t) => ({ name: t, roles: {} }),
    manager: { _roleInUse: () => inUse },
    removeRole: (...args) => { writes.push(['removeRole', ...args]); return { name: 'shop', roles: {} }; },
  });
  // Free role → removeRole reached, ok. The trailing `{operator:true}` is t421's
  // opt-in and is asserted here as part of the whole call.
  const ok = handlers['team:removeRole']({}, 'shop', 'runner');
  assert.deepStrictEqual(writes, [['removeRole', 'shop', 'runner', { operator: true }]]);
  assert.strictEqual(ok.ok, true);
  // Referenced role → blocked, mutator NOT called, blockedBy carried.
  writes.length = 0;
  inUse = { seats: ['shop-runner-1'], tickets: ['t3'] };
  const blocked = handlers['team:removeRole']({}, 'shop', 'runner');
  assert.deepStrictEqual(writes, [], 'removeRole not called when blocked');
  assert.strictEqual(blocked.ok, false);
  assert.deepStrictEqual(blocked.blockedBy, { seats: ['shop-runner-1'], tickets: ['t3'] });
});

test('team:renameRole runs the C5 guard on the from-role and forwards when free', () => {
  const writes = [];
  let inUse = { seats: [], tickets: [] };
  const handlers = registerWith({
    loadManifest: (t) => ({ name: t, roles: {} }),
    manager: { _roleInUse: () => inUse },
    renameRole: (t, from, to) => { writes.push(['renameRole', t, from, to]); return { name: t, roles: {} }; },
  });
  const ok = handlers['team:renameRole']({}, 'shop', 'runner', 'builder');
  assert.deepStrictEqual(writes, [['renameRole', 'shop', 'runner', 'builder']]);
  assert.strictEqual(ok.ok, true);
  writes.length = 0;
  inUse = { seats: ['shop-runner-1'], tickets: [] };
  const blocked = handlers['team:renameRole']({}, 'shop', 'runner', 'builder');
  assert.deepStrictEqual(writes, [], 'renameRole not called when the from-role is in use');
  assert.strictEqual(blocked.ok, false);
  assert.deepStrictEqual(blocked.blockedBy, { seats: ['shop-runner-1'], tickets: [] });
});

test('team:setRole surfaces a mutator refusal as {ok:false}', () => {
  const handlers = registerWith({
    setRole: () => { throw new Error('the "reviewer" role is operator-owned topology'); },
  });
  const res = handlers['team:setRole']({}, 'shop', 'reviewer', { brief: 'x' });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /operator-owned topology/);
});

// --- T29 Layer A Slice 3: the GUI read side (team:get) + the add-role IPC front.
test('team:get returns the loaded manifest (full role map) or {ok:false} on a bad name', () => {
  const handlers = registerWith({
    loadManifest: (name) => {
      if (name === 'shop') return { name: 'shop', lead: 'clodex', roles: { lead: {}, runner: {} }, watchdogMs: null };
      throw new Error(`no team manifest at ${name}`);
    },
  });
  const ok = handlers['team:get']({}, 'shop');
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(Object.keys(ok.team.roles), ['lead', 'runner'], 'full role map returned for the popover');
  const bad = handlers['team:get']({}, 'ghost');
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /no team manifest/);
});

test('team:stockRoles exposes every STOCK_ROLE_DEFS key with its dispatch', () => {
  const { STOCK_ROLE_DEFS } = require('../team-manifest');
  const handlers = registerWith({});
  const res = handlers['team:stockRoles']({});
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(Object.keys(res.roles), Object.keys(STOCK_ROLE_DEFS));
  assert.strictEqual(res.roles.hand.dispatch, 'worktree');
  assert.strictEqual(res.roles.reviewer.dispatch, null);
});

test('team:addRole forwards to addRole, succeeds on an ordinary role, surfaces the guard errors', () => {
  const writes = [];
  const handlers = registerWith({
    // Variadic for the same reason as team:removeRole above: the opt-in is a
    // trailing argument, and a three-parameter stub would drop it silently.
    addRole: (...args) => {
      const [team, role, def] = args;
      writes.push(args);
      if (def && def.template === '/tmp/evil.json') throw new Error('template must be a library-template name matching');
      return { name: team, roles: { [role]: def } };
    },
  });
  // Ordinary role → reaches addRole, ok, reloaded manifest returned.
  const ok = handlers['team:addRole']({}, 'shop', 'runner', { instantiate: 'session', brief: 'r' });
  assert.deepStrictEqual(writes[0], ['shop', 'runner', { instantiate: 'session', brief: 'r' }, { operator: true }]);
  assert.strictEqual(ok.ok, true);
  assert.ok(ok.team.roles.runner, 'reloaded manifest carries the new role');
  // C4 template refusal surfaced verbatim.
  const badTpl = handlers['team:addRole']({}, 'shop', 'runner', { template: '/tmp/evil.json' });
  assert.strictEqual(badTpl.ok, false);
  assert.match(badTpl.error, /library-template name/);
});

// t421. The opt-in is what makes an operator re-mint of a removed `reviewer`
// possible at all, and this channel is the ONLY caller that passes it — the
// `[agent:team role-add|role-rm]` intents call the same mutators without it
// (pinned in session-manager.test.js). Asserting the argument, not merely that
// the mutator was reached: the whole security property is in that fourth value.
test('team:addRole / team:removeRole pass the operator opt-in; team:join does NOT', async () => {
  const writes = [];
  const handlers = registerWith({
    manager: { _roleInUse: () => ({ seats: [], tickets: [] }), create: async () => ({}), sessions: new Map(), list: () => [] },
    // A manifest with NO `hand` role, so team:join takes its mint arm. It must
    // still LOAD: team:removeRole's C5 guard reads it first, and a throwing stub
    // would fail that handler before it ever reached its mutator.
    loadManifest: (t) => ({ name: t, roles: { lead: {} } }),
    addRole: (...args) => { writes.push(['addRole', ...args]); return { name: 'shop', roles: {} }; },
    removeRole: (...args) => { writes.push(['removeRole', ...args]); return { name: 'shop', roles: {} }; },
    agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [], getStrip: () => 0 },
    persistence: { list: () => [], setStripLevel: () => {}, get: () => null },
    workspaceOfSender: () => 'ws1',
  });

  handlers['team:addRole']({}, 'shop', 'reviewer', {});
  handlers['team:removeRole']({}, 'shop', 'reviewer');
  await handlers['team:join']({}, { team: 'shop', role: 'hand', name: 'shop-hand', type: 'claude', cwd: '/proj' });

  assert.strictEqual(writes.length, 3, 'ENTER: all three handlers reached their mutator — a swallowed {ok:false} would leave the assertions below true of an empty list');
  assert.deepStrictEqual(writes[0].at(-1), { operator: true }, 'team:addRole opts in');
  assert.deepStrictEqual(writes[1].at(-1), { operator: true }, 'team:removeRole opts in');
  // join is the case this MUST stay false for: it mints an absent role from a
  // stock def, and an opt-in here would let any join re-mint a reserved key.
  const join = writes[2];
  assert.strictEqual(join[0], 'addRole');
  assert.strictEqual(join.length, 4, 'team:join calls addRole with (team, role, def) and nothing more');
  assert.notDeepStrictEqual(join.at(-1), { operator: true }, 'team:join must never carry the operator opt-in');
});

// t414: the preflight handler is the popover's only source of findings, and it
// is where the pure leaf's probes get bound to real stores. Driven through
// the REGISTERED handler with stubbed stores, for the same reason as everything
// above it: a handler that reaches an undefined store returns {ok:false} with a
// swallowed message, which is indistinguishable from a team that owes nothing.
test('team:preflight binds the probes to the real stores and returns the leaf findings', async () => {
  const handlers = registerWith({
    loadManifest: (name) => {
      if (name !== 'shop') throw new Error(`no team manifest at ${name}`);
      return { name: 'shop', root: '/repo/shop', roles: { hand: { prompt: 'gone', template: 'hand-seat' } } };
    },
    templates: { list: () => [{ name: 'hand-seat', execCommands: ['run-tests'], appendPromptFiles: ['owed'] }] },
    execLibrary: { list: () => [{ name: 'run-tests', argv: ['bash', '${TEAM_ROOT}/scripts/t.sh'] }] },
    promptLibrary: { raw: () => null }, // nothing installed, either rail
    fs: { existsSync: () => false },
  });
  const res = await handlers['team:preflight']({}, 'shop');
  assert.strictEqual(res.ok, true);
  // The WHOLE findings array. Each bound probe must have been reached for
  // this to be the answer: a probe left unbound returns undefined, the leaf takes
  // its unresolved arm anyway, and a partial assertion would read right past it.
  assert.deepStrictEqual(res.findings, [
    {
      level: 'warn', kind: 'prompt', role: 'hand', ref: 'gone', resolvedFrom: null,
      message: 'role "hand": prompt "gone" is not installed under teams/shop/prompts/system or library/prompts/system — a seat spawned for this role boots unbriefed',
    },
    {
      level: 'warn', kind: 'exec', role: 'hand', ref: 'run-tests', resolvedFrom: 'library',
      message: 'role "hand": exec command "run-tests" needs /repo/shop/scripts/t.sh, which does not exist under this team\'s root',
    },
    {
      level: 'note', kind: 'append', role: 'hand', ref: 'owed', resolvedFrom: null,
      message: 'role "hand": template "hand-seat" composes append prompt "owed", which is not installed under library/prompts/append — write it, or drop it from the template',
    },
  ]);
});

test('team:preflight resolves against the stores rather than reporting everything missing', async () => {
  // The other direction, and the one that catches a probe wired to a constant:
  // the SAME team with everything installed must come back clean.
  const handlers = registerWith({
    loadManifest: () => ({ name: 'shop', root: '/repo/shop', roles: { hand: { prompt: 'p', template: 'hand-seat' } } }),
    templates: { list: () => [{ name: 'hand-seat', execCommands: ['run-tests'], appendPromptFiles: ['owed'] }] },
    execLibrary: { list: () => [{ name: 'run-tests', argv: ['bash', '${TEAM_ROOT}/scripts/t.sh'] }] },
    promptLibrary: { raw: () => 'body' },
    fs: { existsSync: (p) => p === '/repo/shop/scripts/t.sh' },
  });
  assert.deepStrictEqual(await handlers['team:preflight']({}, 'shop'), { ok: true, findings: [] });
});

test('team:preflight reads an unparseable mcp library entry as missing', async () => {
  const handlers = registerWith({
    loadManifest: () => ({ name: 'shop', root: '/repo/shop', roles: { hand: { template: 'hand-seat' } } }),
    templates: { list: () => [{ name: 'hand-seat', mcpServers: ['good', 'broken'] }] },
    mcpLibrary: { list: () => [{ name: 'good' }], raw: () => '{' },
  });
  const res = await handlers['team:preflight']({}, 'shop');
  assert.strictEqual(res.ok, true);
  const mcp = res.findings.filter((x) => x.kind === 'mcp');
  assert.strictEqual(mcp.length, 1);
  assert.strictEqual(mcp[0].level, 'warn');
  assert.strictEqual(mcp[0].ref, 'broken');
});

test('team:preflight surfaces an unreadable manifest as an error with an EMPTY findings array', async () => {
  const handlers = registerWith({
    loadManifest: () => { throw new Error('no team manifest at ghost'); },
  });
  const res = await handlers['team:preflight']({}, 'ghost');
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /no team manifest/);
  // `findings: []` rather than absent: the popover reads `res.findings` and an
  // undefined here would be an unrendered checklist that looks like a clean team.
  assert.deepStrictEqual(res.findings, []);
});

// The regression guard proper. The handler tests above inject the writer as a
// dep directly, so they prove the handler FORWARDS to it — but not that engine
// actually populates that dep. The original bug lived in engine's RETURN
// surface, so boot a real engine and read the writers off what it returns.

test('createEngine returns the front-door writers on the seam ipc-handlers spreads', () => {
  const path = require('path');
  const home = mkTmpRoot('clodex-t416-');
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  const { createEngine } = require('./lib/engine-isolation');
  const eng = createEngine({
    userDataPath: mkTmpRoot('clodex-t416-ud-'),
    seams: { noSeed: true, registryDir: path.join(home, '.clodex') },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  try {
    assert.strictEqual(eng.notAFrontDoorWriter, undefined,
      'ENTER: an unknown name is absent, so the engine is not a proxy that answers every key');
    for (const k of ['createTeam', 'addRole', 'resolveTeam', 'listTeams', 'loadManifest',
      'setRole', 'removeRole', 'renameRole', 'setTeamWatchdog', 'setLead', 'sandboxVerdict']) {
      assert.strictEqual(typeof eng[k], 'function',
        `createEngine must return ${k} on the ipc-handlers seam`);
    }
  } finally {
    try { eng.shutdown(); } catch {}
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

// The garbled-def split lives in the HANDLER's probe, not in the leaf: only the
// binding can tell "list() dropped it" from "there is no file", because only it
// holds raw(). A leaf-only test would pin half the fix and pass while the probe
// still returned null — the shape that made t415's first join test a false pass.
// So this drives the REGISTERED handler against a REAL execLibrary over a REAL
// temp registry with genuinely undecodable bytes on it.
const fsReal = require('fs');
const osReal = require('os');
const pathReal = require('path');
const { initStores } = require('../stores');

test('createEngine: sandboxVerdict looks at the claude on the host PATH', async () => {
  const bin = mkTmpRoot('clodex-seam-bin-');
  const home = mkTmpRoot('clodex-seam-home-');
  const prev = { HOME: process.env.HOME, PATH: process.env.PATH };
  process.env.HOME = home;
  const { createEngine } = require('./lib/engine-isolation');
  const eng = createEngine({
    userDataPath: mkTmpRoot('clodex-seam-ud-'),
    seams: { noSeed: true, registryDir: pathReal.join(home, '.clodex') },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  try {
    process.env.PATH = bin;
    assert.strictEqual((await eng.sandboxVerdict()).reasons.at(-1), 'no-executable');
    fsReal.writeFileSync(pathReal.join(bin, 'claude'), 'made-up claude\n', { mode: 0o755 });
    assert.strictEqual((await eng.sandboxVerdict()).reasons.at(-1), 'executable');
  } finally {
    process.env.PATH = prev.PATH;
    try { eng.shutdown(); } catch {}
    if (prev.HOME === undefined) delete process.env.HOME; else process.env.HOME = prev.HOME;
  }
});

// try/finally, not trailing rmSync: a failing assertion throws past the cleanup
// and leaks two mkdtemp dirs per run.
async function withRegistry(fn) {
  const registryDir = mkTmpRoot('clodex-t416-');
  const userData = mkTmpRoot('clodex-t416-ud-');
  fsReal.mkdirSync(pathReal.join(registryDir, 'library', 'exec'), { recursive: true });
  try {
    return await fn({ registryDir, userData, stores: initStores(userData, { log: console, registryDir }) });
  } finally {
    fsReal.rmSync(registryDir, { recursive: true, force: true });
    fsReal.rmSync(userData, { recursive: true, force: true });
  }
}

test('team:preflight: a def file that exists but does not decode reports REPAIR, end to end', async () => {
  await withRegistry(async ({ registryDir, stores }) => {
    // Real bytes that real JSON.parse really rejects — not a stub pretending to
    // fail. This is the file list() silently `continue`s past.
    fsReal.writeFileSync(pathReal.join(registryDir, 'library', 'exec', 'garbled.json'),
      '{ "argv": ["bash",  <<< truncated');

    // ENTER: the fixture must actually reach the state it names — the file is on
    // disk AND absent from the listing. If a future list() started surfacing it,
    // the assertion below would be about a case that no longer exists.
    assert.strictEqual(stores.execLibrary.list().some((d) => d.name === 'garbled'), false,
      'ENTER: list() must drop the garbled file — that is the lossiness under test');
    assert.ok(stores.execLibrary.raw('garbled') != null,
      'ENTER: the file must still be on disk — otherwise this is the no-def case');

    const handlers = registerWith({
      loadManifest: () => ({ name: 'shop', root: registryDir, roles: { hand: { prompt: 'p', template: 'hand-seat' } } }),
      templates: { list: () => [{ name: 'hand-seat', execCommands: ['garbled'] }] },
      execLibrary: stores.execLibrary, // the real store, over the real garbled file
      promptLibrary: { raw: () => 'body' },
      fs: fsReal,
    });
    const res = await handlers['team:preflight']({}, 'shop');
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(res.findings, [{
      level: 'warn', kind: 'exec', role: 'hand', ref: 'garbled', resolvedFrom: null,
      message: 'role "hand": exec command "garbled" has a def file under teams/shop/exec or library/exec that could not be read as a def object — the runner cannot read it, so every call fails; repair the file',
    }]);
    // The regression this exists to catch: revert the probe's raw() consult and
    // this message becomes "has no def installed under teams/shop/exec or library/exec", sending the
    // operator to write a file that is already sitting there.
    assert.ok(!/has no def installed/.test(res.findings[0].message),
      'a def file ON DISK must never be reported as one that was never installed');
  });
});

// The same arm, reached by the OTHER route stores.js:1050 drops a file through:
// valid JSON that is not an object. "repair the JSON" would have been a wrong
// instruction here — the JSON is fine, the shape is not.
test('team:preflight: a def file holding valid non-object JSON takes the same REPAIR arm', async () => {
  await withRegistry(async ({ registryDir, stores }) => {
    fsReal.writeFileSync(pathReal.join(registryDir, 'library', 'exec', 'scalar.json'), '42');
    assert.strictEqual(stores.execLibrary.list().some((d) => d.name === 'scalar'), false,
      'ENTER: list() must drop a non-object def — parses fine, still not a def');

    const handlers = registerWith({
      loadManifest: () => ({ name: 'shop', root: registryDir, roles: { hand: { prompt: 'p', template: 'hand-seat' } } }),
      templates: { list: () => [{ name: 'hand-seat', execCommands: ['scalar'] }] },
      execLibrary: stores.execLibrary,
      promptLibrary: { raw: () => 'body' },
      fs: fsReal,
    });
    assert.deepStrictEqual((await handlers['team:preflight']({}, 'shop')).findings, [{
      level: 'warn', kind: 'exec', role: 'hand', ref: 'scalar', resolvedFrom: null,
      message: 'role "hand": exec command "scalar" has a def file under teams/shop/exec or library/exec that could not be read as a def object — the runner cannot read it, so every call fails; repair the file',
    }]);
  });
});

test('team:preflight: a command with NO def file still reports install, through the same probe', async () => {
  // The other side of the split, driven through the same real store: with an
  // empty exec dir, raw() returns null and the probe must fall through to the
  // original message. A sentinel that leaked into this case would turn every
  // missing def into a phantom parse error.
  await withRegistry(async ({ registryDir, stores }) => {
    const handlers = registerWith({
      loadManifest: () => ({ name: 'shop', root: registryDir, roles: { hand: { prompt: 'p', template: 'hand-seat' } } }),
      templates: { list: () => [{ name: 'hand-seat', execCommands: ['ghost'] }] },
      execLibrary: stores.execLibrary,
      promptLibrary: { raw: () => 'body' },
      fs: fsReal,
    });
    assert.deepStrictEqual((await handlers['team:preflight']({}, 'shop')).findings, [{
      level: 'warn', kind: 'exec', role: 'hand', ref: 'ghost', resolvedFrom: null,
      message: 'role "hand": template "hand-seat" grants exec command "ghost", which has no def installed under teams/shop/exec or library/exec',
    }], 'the no-def message must survive byte for byte — nothing already asserted may move');
  });
});

function fakeLog() {
  const lines = [];
  return { lines, log: { info: (cat, msg) => lines.push([cat, msg]), warn() {}, error() {} } };
}

test('t1092: team:setRole logs one line naming only the patched keys, prose truncated to 40 chars', () => {
  const { lines, log } = fakeLog();
  const handlers = registerWith({
    log,
    setRole: (t, r) => ({ name: t, roles: { [r]: {} } }),
    accounts: { list: () => [{ label: 'work', configDir: '/w' }], configDirFor: (l) => (l === 'work' ? '/w' : null) },
  });
  const brief = 'x'.repeat(41);
  const ok = handlers['team:setRole']({}, 'shop', 'runner', { account: ' work ', brief });
  assert.strictEqual(ok.ok, true, `expected ok (got: ${ok.error})`);
  assert.deepStrictEqual(lines, [['team', `role "runner" on team "shop" saved: account=work, brief=${'x'.repeat(40)}…`]]);
  lines.length = 0;
  const refused = handlers['team:setRole']({}, 'shop', 'runner', { account: 'ghost' });
  assert.strictEqual(refused.ok, false);
  assert.deepStrictEqual(lines, [], 'a refused save logs nothing');
});

test('t1092: team:removeRole logs one line carrying the account the role had', () => {
  const { lines, log } = fakeLog();
  let roles = { reviewer: { account: 'work' } };
  const handlers = registerWith({
    log,
    loadManifest: (t) => ({ name: t, roles }),
    manager: { _roleInUse: () => ({ seats: [], tickets: [] }) },
    removeRole: (t) => ({ name: t, roles: {} }),
  });
  assert.strictEqual(handlers['team:removeRole']({}, 'shop', 'reviewer').ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "reviewer" removed from team "shop" (account was work)']]);
  lines.length = 0;
  roles = { runner: { account: null } };
  assert.strictEqual(handlers['team:removeRole']({}, 'shop', 'runner').ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "runner" removed from team "shop" (account was none)']]);
});

test('t1092: team:addRole logs one line naming the source, the account and a carry-forward', () => {
  const { lines, log } = fakeLog();
  let reply = { minted: 'stock', accountCarried: 'work', account: 'work' };
  const handlers = registerWith({
    log,
    loadManifest: (t) => ({ name: t, roles: {} }),
    accounts: { list: () => [{ label: 'other', configDir: '/o' }], configDirFor: (l) => (l === 'other' ? '/o' : null) },
    addRole: (t, r) => ({ name: t, roles: { [r]: { account: reply.account } }, minted: reply.minted, accountCarried: reply.accountCarried }),
  });
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'reviewer', {}).ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "reviewer" added to team "shop" (stock; account work, carried forward)']]);
  lines.length = 0;
  reply = { minted: 'kit:acme', accountCarried: null, account: null };
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'reviewer', {}).ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "reviewer" added to team "shop" (kit:acme; account none)']]);
  lines.length = 0;
  reply = { minted: undefined, accountCarried: null, account: 'other' };
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'runner', { brief: 'r', account: 'other' }).ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "runner" added to team "shop" (caller def; account other)']]);
  lines.length = 0;
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'runner', {}).ok, true);
  assert.deepStrictEqual(lines, [['team', 'role "runner" added to team "shop" (caller def; account other)']],
    'an empty def on a role with no stock definition stays a caller def');
});

test('t1096: team:addRole on a role already present with an identical def logs nothing', () => {
  const { lines, log } = fakeLog();
  let roles = {};
  const handlers = registerWith({
    log,
    loadManifest: (t) => ({ name: t, roles }),
    accounts: { list: () => [], configDirFor: () => null },
    addRole: (t, r, d) => ({ name: t, roles: { ...roles, [r]: { ...d } } }),
  });
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'runner', { brief: 'r' }).ok, true);
  assert.strictEqual(lines.length, 1, 'ENTER: the added-role case logs exactly once');
  lines.length = 0;
  roles = { runner: { brief: 'r' } };
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'runner', { brief: 'r' }).ok, true);
  assert.strictEqual(lines.length, 0, 'a no-op re-add is not reported as "added"');
});

test('t1096: team:addRole with an empty def on an absent stock role logs the stock source', () => {
  const { lines, log } = fakeLog();
  const handlers = registerWith({
    log,
    loadManifest: (t) => ({ name: t, roles: {} }),
    accounts: { list: () => [], configDirFor: () => null },
    addRole: (t, r, d) => ({ name: t, roles: { [r]: { ...d } } }),
  });
  assert.strictEqual(handlers['team:addRole']({}, 'shop', 'hand', {}).ok, true);
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0][1], /^role "hand" added to team "shop" \(stock; /);
});
