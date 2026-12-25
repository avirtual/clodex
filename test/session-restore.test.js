// Run: node --test
// Behavioral test for the restore-on-launch core (session-restore.js), the
// electron-free leaf lifted out of the app:restore-sessions IPC handler (Phase 2
// of the engine extraction). Drives it with fake manager/persistence so the three
// load-bearing behaviors are pinned without an Electron host:
//   * a MISSING session is spawned (manager.create) and returned with its badges;
//   * an ALREADY-RUNNING session is reported as-is (no re-spawn) with its buffered
//     replay flushed;
//   * a FAILING spawn is NOT removed from persistence and comes back `failed:true`
//     in the RETURN VALUE (what the retry/forget UI renders from) — the pre-v0.5.3
//     "upgrade kills my agents" regression guard.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { restoreSessionsForWorkspace, stampConfigFlags } = require('../session-restore');

// A persistence fake that records every method touched, so a test can assert the
// failure path never mutates the store (only listForWorkspace is legitimate here).
function fakePersistence(entries) {
  const calls = [];
  return {
    calls,
    listForWorkspace(wsId) { calls.push(['listForWorkspace', wsId]); return entries; },
    // Any mutation the code should NOT perform on a restore — present so a stray
    // call is observable rather than a silent undefined-is-not-a-function.
    upsert(e) { calls.push(['upsert', e && e.name]); },
    remove(n) { calls.push(['remove', n]); },
    delete(n) { calls.push(['delete', n]); },
  };
}

const noopDeps = {
  proxyPoller: { snapshot: () => null },
  maybeCompactBeforeResume: async () => {},
  readCtxFor: () => ({ ctx: null, ctxTok: null, ctxSize: null, ctxCost: null, ctxModel: null }),
  log: { error: () => {} },
};

test('restores a missing session — spawns it and returns its row', async () => {
  const created = [];
  const manager = {
    sessions: new Map(),
    async create(name, type, cwd, ...rest) {
      created.push({ name, type, cwd, rest });
      manager.sessions.set(name, { backend: 'claude-code' });
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: (cwd) => (cwd === '/w/a' ? 'shop' : null), // cwd-in-team resolves
  };
  const persistence = fakePersistence([
    { name: 'alpha', type: 'claude', cwd: '/w/a', label: 'A', sessionId: 'sid-1' },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager,
    proxyPoller: { snapshot: () => ({ pct: 12 }) },
    maybeCompactBeforeResume: async () => {},
    readCtxFor: () => ({ ctx: 5 }),
    log: { error: () => {} },
  });

  assert.strictEqual(created.length, 1, 'create called exactly once for the missing session');
  assert.strictEqual(created[0].name, 'alpha');
  assert.deepStrictEqual(out, [{
    name: 'alpha', type: 'claude', cwd: '/w/a', label: 'A',
    backend: 'claude-code', team: 'shop', createdAt: null, ctx: 5, proxy: { pct: 12 }, voice: 'tap', posture: 'default',
  }]);
  // No persistence mutation on the happy path.
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

test('skips an already-running session — no re-spawn, flushes buffered replay', async () => {
  const running = { backend: 'codex', pendingOutput: 'buffered-while-detached',
    activityState: 'thinking', needsAttention: 'permission' };
  const created = [];
  const manager = {
    sessions: new Map([['beta', running]]),
    async create(name) { created.push(name); },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 3,
    teamNameFor: (cwd) => (cwd === '/w/b' ? 'shop' : null),
  };
  const persistence = fakePersistence([
    { name: 'beta', type: 'codex', cwd: '/w/b', label: null },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  assert.strictEqual(created.length, 0, 'a running session is never re-created');
  assert.strictEqual(running.pendingOutput, '', 'buffered output is flushed on reattach');
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].replay, 'buffered-while-detached');
  assert.strictEqual(out[0].activity, 'thinking', 'current activity seeds the sidebar dot');
  assert.strictEqual(out[0].attention, 'permission');
  assert.strictEqual(out[0].pendingCount, 3);
  assert.strictEqual(out[0].backend, 'codex');
  assert.strictEqual(out[0].team, 'shop', 'a reattached row carries its team key');
  assert.ok(!('failed' in out[0]));
});

test('archived session is NOT spawned and comes back archived:true', async () => {
  const created = [];
  const manager = {
    sessions: new Map(),
    async create(name) { created.push(name); },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: (cwd) => (cwd === '/w/z' ? 'shop' : null),
  };
  const persistence = fakePersistence([
    { name: 'zed', type: 'claude', cwd: '/w/z', label: 'Z', archivedAt: 1234, createdAt: 1000 },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  assert.strictEqual(created.length, 0, 'an archived session is never spawned');
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].archived, true);
  assert.strictEqual(out[0].archivedAt, 1234);
  assert.strictEqual(out[0].createdAt, 1000);
  assert.strictEqual(out[0].team, 'shop', 'an archived row still carries its team key');
  assert.ok(!('replay' in out[0]), 'no PTY, no replay');
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']], 'store untouched');
});

test('keeps a failed spawn in persistence and returns failed:true', async () => {
  const manager = {
    sessions: new Map(),
    async create() { throw new Error('boom: spawn refused'); },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null, // teamless failed entry
  };
  const persistence = fakePersistence([
    { name: 'gamma', type: 'claude', cwd: '/w/g', label: 'G', sessionId: 'sid-g' },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  // The RETURN VALUE marks it failed — this is what the retry/forget UI renders.
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual(out[0], {
    name: 'gamma', type: 'claude', cwd: '/w/g', label: 'G',
    team: null, failed: true, error: 'boom: spawn refused', voice: 'tap', posture: 'default',
  });
  // And the store was NEVER mutated — no upsert/remove/delete. Silently wiping a
  // failed entry was the "agents vanish after upgrade" bug (CLAUDE.md gotcha).
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

test('mixed batch — one running, one restored, one failed — order preserved', async () => {
  const running = { backend: 'claude-code', pendingOutput: null, activityState: 'idle' };
  const manager = {
    sessions: new Map([['run', running]]),
    async create(name) {
      if (name === 'bad') throw new Error('nope');
      manager.sessions.set(name, { backend: 'claude-code' });
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'run', type: 'claude', cwd: '/w/r' },
    { name: 'ok', type: 'claude', cwd: '/w/o' },
    { name: 'bad', type: 'claude', cwd: '/w/x' },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  assert.deepStrictEqual(out.map((e) => e.name), ['run', 'ok', 'bad'], 'return order matches persistence order');
  assert.ok(!('failed' in out[0]) && 'replay' in out[0], 'first is the running one');
  assert.ok(!('failed' in out[1]), 'second restored cleanly');
  assert.strictEqual(out[2].failed, true, 'third is the failure');
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

// t189 — wire-off is persisted config, and the sidebar needs it on EVERY row
// shape this loop emits, not just the freshly-spawned one. The four pushes are
// separate literals, so a per-push stamp drifts the first time one is touched;
// the flag is applied once after the loop, and this pins that it reaches all of
// them. The archived and failed rows matter as much as the live ones: a wire-off
// seat that fails to spawn must still render as wire-off in the retry row, or
// the operator retries it not knowing what they are restarting.
test('t189: noWire reaches every row shape — running, restored, archived and failed', async () => {
  const createArgs = new Map();
  const manager = {
    sessions: new Map([['run', { backend: null, pendingOutput: '' }]]),
    async create(name, ...rest) {
      createArgs.set(name, rest);
      if (name === 'bad') throw new Error('spawn refused');
      manager.sessions.set(name, { backend: null, noWire: true });
      return { name };
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'run', type: 'claude', cwd: '/w/r', noWire: true },
    { name: 'ok', type: 'claude', cwd: '/w/o', noWire: true },
    { name: 'arch', type: 'claude', cwd: '/w/a', noWire: true, archivedAt: 123 },
    { name: 'bad', type: 'claude', cwd: '/w/x', noWire: true },
    { name: 'wired', type: 'claude', cwd: '/w/w' },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  // ENTER: all five rows survived, and each is the shape its name claims. Every
  // assertion below is a per-row lookup, so a loop that dropped one would leave
  // the flag check inspecting `undefined` and reporting a difference that is
  // really an absence.
  assert.deepStrictEqual(out.map((e) => e.name), ['run', 'ok', 'arch', 'bad', 'wired'],
    'ENTER: every row shape is present to be checked');
  assert.ok('replay' in out[0], 'ENTER: "run" is the already-running shape');
  assert.strictEqual(out[2].archived, true, 'ENTER: "arch" is the archived shape');
  assert.strictEqual(out[3].failed, true, 'ENTER: "bad" is the failed shape');

  assert.deepStrictEqual(out.map((e) => e.noWire), [true, true, true, true, undefined],
    'the flag rides all four wire-off shapes, and a wired seat carries no key at all');

  // The RETURN row is only the sidebar's copy. The respawn itself must carry the
  // flag as create()'s 21st positional, or the process comes back wired while the
  // row still claims otherwise — the failure that would look like a UI bug.
  // Indexed, not read off the tail: create() grew a 22nd positional (`plugins`),
  // a 23rd (`shellDeny`) and a 24th (`fixFor`), and a tail read would then assert
  // about the wrong argument entirely. The spy captures `...rest`, so `name` is
  // not in this array and every index is one below create()'s own.
  const NOWIRE_IDX = 19;
  const okArgs = createArgs.get('ok');
  assert.ok(okArgs, 'ENTER: the restored seat was actually spawned, so there are arguments to inspect');
  assert.strictEqual(okArgs.length, 27, 'ENTER: every positional past name was passed, so the index below is the flag');
  assert.strictEqual(okArgs[NOWIRE_IDX], true,
    'the restore respawn passes noWire through to create()');
  const wiredArgs = createArgs.get('wired');
  assert.strictEqual(wiredArgs[NOWIRE_IDX], false,
    'control: an ordinary seat respawns with the flag explicitly off, not merely absent');

  // The restore respawn's 23rd positional: a shell reviewer restored at launch
  // must rebuild the same deny block, and this path never filters on `ephemeral`
  // so a reviewer seat does reach it.
  assert.strictEqual(okArgs[21], null, 'an ordinary seat restores with no shell deny rules');

  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']],
    'and the restore path still mutates nothing');
});

// The restore path must spawn where `resumeCwdOf` says, not where the record
// says, and must REPORT the same directory. A ticket seat's cwd IS its worktree
// and the record outlives the tree, so the fallback fires on a real board — and a
// row still naming the vanished tree is what "Reveal Working Directory in Finder"
// would open, and what the record is rebuilt from at the next launch.
//
// The stub answers a path that appears NOWHERE on the entry, so a call site that
// went back to `entry.cwd` cannot produce it by coincidence.
test('a restore spawns in the resolved cwd, and reports that one — not the record cwd', async () => {
  const created = [];
  const asked = [];
  const manager = {
    sessions: new Map(),
    async create(name, type, cwd) {
      created.push({ name, cwd });
      manager.sessions.set(name, { backend: 'claude-code' });
    },
    resumeCwdOf: (e) => { asked.push(e.name); return '/w/main'; },
    pendingCountFor: () => 0,
    teamNameFor: (cwd) => (cwd === '/w/main' ? 'shop' : null),
  };
  const persistence = fakePersistence([
    { name: 'hand', type: 'claude', cwd: '/w/tree-gone', label: null },
  ]);

  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
  });

  // ENTER: the helper was consulted at all. Without this the two assertions below
  // would also pass against a call site that hardcoded '/w/main'.
  assert.deepStrictEqual(asked, ['hand'], 'ENTER: resumeCwdOf was asked about this entry');
  assert.deepStrictEqual(created, [{ name: 'hand', cwd: '/w/main' }],
    'create() gets the resolved cwd — booting into the record\'s vanished tree is the ENOENT this closes');
  assert.strictEqual(out[0].cwd, '/w/main',
    'and the row reports it, or the sidebar points at a directory the seat is not in');
  assert.strictEqual(out[0].team, 'shop',
    'the team is resolved from the same directory — a stale cwd can resolve a different team, or none');
});

test('io passes through to create() as the last positional, pty by default, and rides every row shape', async () => {
  const createArgs = new Map();
  const manager = {
    sessions: new Map([['run', { backend: null, pendingOutput: '' }]]),
    async create(name, ...rest) {
      createArgs.set(name, rest);
      manager.sessions.set(name, { backend: null });
      return { name };
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'run', type: 'claude', cwd: '/w/r', io: 'stream' },
    { name: 'st', type: 'claude', cwd: '/w/s', io: 'stream', sessionId: 'sid-1' },
    { name: 'arch', type: 'claude', cwd: '/w/a', io: 'stream', archivedAt: 1 },
    { name: 'pty', type: 'claude', cwd: '/w/p' },
  ]);
  const out = await restoreSessionsForWorkspace({ workspaceId: 'ws1', persistence, manager, ...noopDeps });
  assert.deepStrictEqual([...createArgs.keys()], ['st', 'pty']);
  assert.deepStrictEqual(createArgs.get('st').slice(3, 4).concat(createArgs.get('st').slice(23)), ['sid-1', 'stream', null, null, []]);
  assert.deepStrictEqual(createArgs.get('pty').slice(23), ['pty', null, null, []]);
  assert.deepStrictEqual(out.map((e) => [e.name, e.io]), [['run', 'stream'], ['st', 'stream'], ['arch', 'stream'], ['pty', undefined]]);
});

test('each restored row carries its seat voice mode, tap when the record has none', async () => {
  const manager = {
    sessions: new Map([['run', { backend: null, pendingOutput: '' }]]),
    async create(name) { manager.sessions.set(name, { backend: null }); return { name }; },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'run', type: 'codex', cwd: '/w/r', voice: 'hold' },
    { name: 'off', type: 'bash', cwd: '/w/o', voice: 'off' },
    { name: 'plain', type: 'claude', cwd: '/w/p' },
  ]);
  const out = await restoreSessionsForWorkspace({ workspaceId: 'ws1', persistence, manager, ...noopDeps });
  assert.deepStrictEqual(out.map((e) => [e.name, e.voice]), [['run', 'tap'], ['off', 'off'], ['plain', 'tap']]);
});

test('each restored row carries the effort level its record was spawned with, null on a live row without one', async () => {
  const manager = {
    sessions: new Map([
      ['run', { backend: null, pendingOutput: '' }],
      ['plain', { backend: null, pendingOutput: '' }],
    ]),
    async create(name) { manager.sessions.set(name, { backend: null }); return { name }; },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'run', type: 'claude', cwd: '/w/r', effort: 'low' },
    { name: 'plain', type: 'claude', cwd: '/w/p' },
    { name: 'arch', type: 'codex', cwd: '/w/a', effort: 'high', archivedAt: 1 },
  ]);
  const out = await restoreSessionsForWorkspace({ workspaceId: 'ws1', persistence, manager, ...noopDeps });
  assert.deepStrictEqual(out.map((e) => [e.name, e.effort]), [['run', 'low'], ['plain', null], ['arch', 'high']]);
});

test('each restored row carries the approval posture its launch argv implies', async () => {
  const manager = {
    sessions: new Map(),
    async create(name) { manager.sessions.set(name, { backend: null }); return { name }; },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([
    { name: 'yolo', type: 'codex', cwd: '/w/y', extraArgs: ['--dangerously-bypass-approvals-and-sandbox'] },
    { name: 'rev', type: 'codex', cwd: '/w/r', extraArgs: ['--sandbox', 'read-only', '--ask-for-approval', 'never'] },
    { name: 'plain', type: 'claude', cwd: '/w/p' },
  ]);
  const out = await restoreSessionsForWorkspace({ workspaceId: 'ws1', persistence, manager, ...noopDeps });
  assert.deepStrictEqual(out.map((e) => [e.name, e.posture]), [['yolo', 'bypass'], ['rev', 'read-only'], ['plain', 'default']]);
});

test('stampConfigFlags stamps the worktree path a forget confirm names', () => {
  assert.strictEqual(stampConfigFlags({}, { worktree: { path: '/wt/t1', branch: 't1' } }).worktreePath, '/wt/t1');
  assert.strictEqual('worktreePath' in stampConfigFlags({}, {}), false);
});

test('stampConfigFlags copies the entry effort onto the row', () => {
  assert.strictEqual(stampConfigFlags({}, { effort: 'medium' }).effort, 'medium');
  assert.strictEqual('effort' in stampConfigFlags({}, {}), false);
});

test('stampConfigFlags stamps the approval posture from the entry argv', () => {
  assert.strictEqual(stampConfigFlags({}, { type: 'codex', extraArgs: ['--dangerously-bypass-approvals-and-sandbox'] }).posture, 'bypass');
  assert.strictEqual(stampConfigFlags({}, { type: 'claude' }).posture, 'default');
});

test('restore restamps awokeAt on a re-spawned assistant and leaves other entries untouched', async () => {
  const store = new Map([
    ['asst', { name: 'asst', type: 'claude', cwd: '/w', class: 'assistant', awokeAt: 1000 }],
    ['plain', { name: 'plain', type: 'claude', cwd: '/w', awokeAt: 1000 }],
  ]);
  const persistence = {
    listForWorkspace: () => [...store.values()].map((e) => ({ ...e })),
    upsert(e) { store.set(e.name, { ...store.get(e.name), ...e }); },
  };
  const manager = {
    sessions: new Map(),
    async create(name) { manager.sessions.set(name, {}); },
    resumeCwdOf: (e) => e.cwd,
    teamNameFor: () => null,
  };
  const before = Date.now();
  await restoreSessionsForWorkspace({ workspaceId: 'ws', persistence, manager, ...noopDeps });
  assert.strictEqual(manager.sessions.size, 2, 'ENTER: both entries were re-spawned');
  assert.ok(store.get('asst').awokeAt >= before, `awokeAt ${store.get('asst').awokeAt}`);
  assert.strictEqual(store.get('plain').awokeAt, 1000);
});

function racingManager() {
  const created = [];
  const manager = {
    sessions: new Map(),
    _creating: new Set(),
    async create(name) {
      created.push(name);
      if (manager.sessions.has(name) || manager._creating.has(name)) throw Object.assign(new Error(`Session "${name}" already exists`), { code: 'ESESSIONEXISTS' });
      manager.sessions.set(name, { backend: 'claude-code' });
    },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 2,
    teamNameFor: () => 'shop',
  };
  return { manager, created };
}

function recordingLog() {
  const lines = [];
  return {
    lines,
    info: (tag, msg) => lines.push(['info', tag, msg]),
    warn: (tag, msg) => lines.push(['warn', tag, msg]),
    error: (tag, msg) => lines.push(['error', tag, msg]),
  };
}

const startedElsewhereRow = {
  name: 'hand-r2', type: 'claude', cwd: '/w/h', label: null, effort: null, posture: 'default',
  backend: 'claude-code', team: 'shop', replay: 'early-output', activity: 'thinking',
  compacting: null, attention: null, pendingCount: 2, createdAt: null,
  ctx: null, ctxTok: null, ctxSize: null, ctxCost: null, ctxModel: null, proxy: null, voice: 'tap',
};

const startedElsewhereLog = [['info', 'session', 'restore hand-r2: already started by another path — reported as running']];

test('a session another path starts while the resume bake is pending is reported as running, not failed', async () => {
  const { manager, created } = racingManager();
  const log = recordingLog();
  const persistence = fakePersistence([{ name: 'hand-r2', type: 'claude', cwd: '/w/h', sessionId: 'sid-h' }]);
  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps, log,
    maybeCompactBeforeResume: async () => {
      manager.sessions.set('hand-r2', { backend: 'claude-code', pendingOutput: 'early-output', activityState: 'thinking' });
    },
  });
  assert.deepStrictEqual(out, [startedElsewhereRow]);
  assert.deepStrictEqual(created, [], 'the restore loop does not create a seat that is already live');
  assert.strictEqual(manager.sessions.get('hand-r2').pendingOutput, '', 'buffered output is flushed');
  assert.deepStrictEqual(log.lines, startedElsewhereLog);
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

test('a create() that throws already-exists while another path is still creating the name waits for it and reports it running', async () => {
  const { manager, created } = racingManager();
  const log = recordingLog();
  const sleeps = [];
  const realCreate = manager.create;
  manager.create = async (name, ...rest) => {
    manager._creating.add(name);
    return realCreate(name, ...rest);
  };
  const sleepFn = async (ms) => {
    sleeps.push(ms);
    manager._creating.delete('hand-r2');
    manager.sessions.set('hand-r2', { backend: 'claude-code', pendingOutput: 'early-output', activityState: 'thinking' });
  };
  const persistence = fakePersistence([{ name: 'hand-r2', type: 'claude', cwd: '/w/h', sessionId: 'sid-h' }]);
  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps, log, sleepFn,
  });
  assert.deepStrictEqual(created, ['hand-r2'], 'ENTER: create was called and threw');
  assert.deepStrictEqual(sleeps, [50], 'the loop waited for the other creation to land');
  assert.deepStrictEqual(out, [startedElsewhereRow]);
  assert.deepStrictEqual(log.lines, startedElsewhereLog);
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

test('a name another path is still creating when the resume bake ends is waited on before create() and reported running', async () => {
  const { manager, created } = racingManager();
  const log = recordingLog();
  const sleeps = [];
  const sleepFn = async (ms) => {
    sleeps.push(ms);
    manager._creating.delete('hand-r2');
    manager.sessions.set('hand-r2', { backend: 'claude-code', pendingOutput: 'early-output', activityState: 'thinking' });
  };
  const persistence = fakePersistence([{ name: 'hand-r2', type: 'claude', cwd: '/w/h', sessionId: 'sid-h' }]);
  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps, log, sleepFn,
    maybeCompactBeforeResume: async () => { manager._creating.add('hand-r2'); },
  });
  assert.deepStrictEqual(created, []);
  assert.deepStrictEqual(sleeps, [50]);
  assert.deepStrictEqual(out, [startedElsewhereRow]);
  assert.deepStrictEqual(log.lines, startedElsewhereLog);
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

test('our own create() that throws after the seat went live reports it running and warns with the error, not as another path', async () => {
  const { manager, created } = racingManager();
  const log = recordingLog();
  const realCreate = manager.create;
  manager.create = async (name, ...rest) => {
    await realCreate(name, ...rest);
    Object.assign(manager.sessions.get(name), { pendingOutput: 'early-output', activityState: 'thinking' });
    throw new Error('intent socket bind failed');
  };
  const persistence = fakePersistence([{ name: 'hand-r2', type: 'claude', cwd: '/w/h', sessionId: 'sid-h' }]);
  const out = await restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps, log,
    sleepFn: async () => { throw new Error('no wait expected'); },
  });
  assert.deepStrictEqual(created, ['hand-r2'], 'ENTER: our create ran and seated the session');
  assert.deepStrictEqual(out, [startedElsewhereRow]);
  assert.deepStrictEqual(log.lines, [['warn', 'session',
    'restore hand-r2: create() threw after the seat went live (intent socket bind failed) — reported as running']]);
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
});

for (const { title, message } of [
  { title: 'an already-exists throw with the name neither live nor being created', message: 'Session "hand-r2" already exists' },
  { title: 'any other create() throw', message: 'Directory does not exist: /w/h' },
]) {
  test(`${title} is still a failed restore with an ERROR line`, async () => {
    const log = recordingLog();
    const manager = {
      sessions: new Map(),
      _creating: new Set(),
      async create() { throw new Error(message); },
      resumeCwdOf: (e) => e.cwd,
      pendingCountFor: () => 0,
      teamNameFor: () => 'shop',
    };
    const persistence = fakePersistence([{ name: 'hand-r2', type: 'claude', cwd: '/w/h', sessionId: 'sid-h' }]);
    const out = await restoreSessionsForWorkspace({
      workspaceId: 'ws1', persistence, manager, ...noopDeps, log,
      sleepFn: async () => { throw new Error('no wait expected'); },
    });
    assert.deepStrictEqual(out, [{
      name: 'hand-r2', type: 'claude', cwd: '/w/h', label: null, team: 'shop',
      failed: true, error: message, voice: 'tap', posture: 'default',
    }]);
    assert.deepStrictEqual(log.lines, [['error', 'session', `restore failed hand-r2: ${message}`]]);
    assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
  });
}

function typelessFixture(record) {
  const created = [];
  const manager = {
    sessions: new Map(),
    async create(name, type) { created.push([name, type]); manager.sessions.set(name, {}); },
    resumeCwdOf: (e) => e.cwd,
    pendingCountFor: () => 0,
    teamNameFor: () => null,
  };
  const persistence = fakePersistence([record]);
  const run = () => restoreSessionsForWorkspace({
    workspaceId: 'ws1', persistence, manager, ...noopDeps,
    log: { error: () => {}, info: () => {} },
  });
  return { created, persistence, run };
}

test('a record with no type is not started and stays in persistence', async () => {
  const record = { name: 'hand', label: 'H', ticketId: 't1' };
  const { created, persistence, run } = typelessFixture(record);

  const out = await run();

  assert.deepStrictEqual(created, []);
  assert.deepStrictEqual(out, []);
  assert.deepStrictEqual(persistence.calls, [['listForWorkspace', 'ws1']]);
  assert.deepStrictEqual(persistence.listForWorkspace('ws1'), [record]);
});

test('a skipped record is restored by a later pass once its type is set', async () => {
  const record = { name: 'hand', ticketId: 't1' };
  const { created, run } = typelessFixture(record);
  await run();

  record.type = 'claude';
  record.cwd = '/w/t';
  const out = await run();

  assert.deepStrictEqual(created, [['hand', 'claude']]);
  assert.deepStrictEqual(out.map((r) => [r.name, r.type, r.cwd]), [['hand', 'claude', '/w/t']]);
});
