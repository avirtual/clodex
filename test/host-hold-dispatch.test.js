'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { createSessionManager } = require('../session-manager');
const { createHostHold } = require('../host-hold');
const ticketsMod = require('../tickets-store');
const { intentEnabled } = require('../intent-catalog');
const { mkTmpRoot } = require('./lib/tmp-roots');

function mkBoard({ maxHands } = {}) {
  const home = mkTmpRoot('clodex-t2496-');
  const root = mkTmpRoot('clodex-t2496-root-');
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const teamsDir = pathReal.join(home, 'teams');
  const team = {
    name: 'team', root, lead: 'lead', watchdogMs: null, file: pathReal.join(teamsDir, 'team', 'team.json'),
    roles: {
      lead: { brief: 'the lead', dispatch: 'standing' },
      hand: { brief: 'the hand', dispatch: 'worktree', template: 'clodex-team-hand' },
    },
    trunk: 'master', ...(maxHands !== undefined ? { maxHands } : {}),
  };
  const settings = {};
  return { home, root, tstore, teamsDir, team, settings };
}

function mkManager(board) {
  const { home, root, teamsDir, team, settings } = board;
  const releases = [];
  let m = null;
  const hostHold = createHostHold({
    now: () => Date.now(),
    setTimer: () => null,
    clearTimer: () => {},
    getUiSettings: () => ({ get: () => ({ ...settings }), set: (p) => Object.assign(settings, p) }),
    onRelease: (reason) => { releases.push(reason); m._releaseHostHold(reason); },
  });
  const persistence = {
    list: () => [], get: (n) => (n === 'lead' ? { name: 'lead', extraArgs: [] } : null),
    upsert: () => {}, remove: () => {}, setWorktree: () => {}, setArchived: () => {},
  };
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({ ...settings }), set: (p) => Object.assign(settings, p) }),
    getPersistence: () => persistence,
    getTemplates: () => ({ list: () => [] }),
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
    os: { cpus: () => new Array(6).fill({}) },
    cpuMaxFile: pathReal.join(root, 'no-cpu.max'),
    ensureDir: () => {},
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    resolveTeam: (cwd) => (cwd && cwd.startsWith(root) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(root) ? root : null),
    teamsDir,
    refreshAppMenu: () => {},
    env: {},
    setTeamMaxHands: (name, v) => { team.maxHands = v; return team; },
    gitWorktree: require('../git-worktree'),
    hostHold,
  };
  const SessionManager = createSessionManager(deps);
  m = new SessionManager();
  const acks = [];
  const creates = [];
  const injected = [];
  m._injectText = (s, text) => { injected.push(text); };
  m._taskAck = (s, line) => { acks.push(line); };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._spawnTicketSeat = (opener, t, ticket, roleKey, minted) => {
    creates.push({ id: ticket.id, name: minted.name });
    m.sessions.set(minted.name, { name: minted.name, type: 'claude', agentType: 'claude', cwd: root, pty: { pid: 1 }, activityState: 'thinking' });
  };
  const seat = (name) => {
    if (!m.sessions.has(name)) m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd: root, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  const add = (extra = {}) => {
    m._handleTask(seat('lead'), { type: 'task', sub: 'add', who: 'hand', id: null, body: 'build it', ...extra });
    const all = board.tstore.load(root);
    for (const x of all) if (!x.taskDir) x.taskDir = `tasks/${x.id}-fixture/SPEC.md`;
    board.tstore.save(root, all);
  };
  const start = (id) => m._handleTask(seat('lead'), { type: 'task', sub: 'start', who: null, id, body: '' });
  const one = (id) => board.tstore.load(root).find((t) => t.id === id);
  const wait = (phase) => m.restartWaitEvent({ phase, requesters: ['avh-ride-lead'], armedAt: Date.now(), blockers: [] });
  return { m, deps, hostHold, releases, acks, creates, injected, seat, add, start, one, wait };
}

const HELD_ACK = '[agent:task] ticket t1 held until the waiting restart ends (asked by avh-ride-lead) — it starts by itself then';

test('t2496: the manager is built with the hostHold dep, and its forwarded wait events drive the coordinator', () => {
  const f = mkManager(mkBoard());
  assert.deepStrictEqual(
    Object.keys(f.deps).filter((k) => /hold/i.test(k)).map((k) => [k, typeof f.deps[k].held]),
    [['hostHold', 'function']]);
  f.wait('armed');
  assert.deepStrictEqual(f.hostHold.state(), { phase: 'HOLDING', since: f.hostHold.state().since, freeAt: 0, requesters: ['avh-ride-lead'], counts: {} });
});

test('t2496: _holdDispatch: task start while holding parks the ticket for the restart, unstarted, with no seat created', () => {
  const f = mkManager(mkBoard());
  f.add();
  f.wait('armed');
  f.acks.length = 0;
  f.start('t1');
  const t = f.one('t1');
  assert.deepStrictEqual([t.parked, t.parkedBy, t.startedAt], [true, 'restart', null]);
  assert.deepStrictEqual(f.creates, []);
  assert.deepStrictEqual(f.acks, [HELD_ACK]);
});

test('t2496: task add … start while holding replies held, beside the cap reply', () => {
  const f = mkManager(mkBoard());
  f.wait('armed');
  f.add({ start: true, body: 'build it\ntasks/t1-fixture/SPEC.md' });
  assert.deepStrictEqual(f.acks, ['[agent:task] ticket t1 created and held until the waiting restart ends (asked by avh-ride-lead) — it starts by itself then']);
  assert.strictEqual(f.one('t1').parkedBy, 'restart');
});

test('t2496: one-shot task assign while holding parks for the restart and creates no seat', () => {
  const f = mkManager(mkBoard());
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'add', who: null, id: null, body: 'build it\ntasks/t1-fixture/SPEC.md' });
  f.wait('armed');
  f.acks.length = 0;
  f.m._handleTask(f.seat('lead'), { type: 'task', sub: 'assign', id: 't1', who: 'hand', body: '' });
  const t = f.one('t1');
  assert.deepStrictEqual([t.parked, t.parkedBy, t.startedAt || null, t.assignee], [true, 'restart', null, 'hand']);
  assert.deepStrictEqual(f.creates, []);
  assert.deepStrictEqual(f.acks, [HELD_ACK]);
  f.wait('dropped');
  assert.deepStrictEqual(f.creates, [{ id: 't1', name: 'team-hand-1' }], JSON.stringify([f.injected, f.acks]));
});

test('t2496: release (_startCapParked) starts the held ticket with one create, and a second _releaseHostHold adds none', () => {
  const f = mkManager(mkBoard());
  f.add();
  f.wait('armed');
  f.start('t1');
  assert.deepStrictEqual(f.creates, [], 'ENTER: held');
  f.wait('dropped');
  assert.deepStrictEqual(f.releases, ['dropped']);
  assert.deepStrictEqual(f.creates, [{ id: 't1', name: 'team-hand-1' }], JSON.stringify([f.injected, f.acks]));
  const t = f.one('t1');
  assert.deepStrictEqual([t.parked, t.parkedBy, typeof t.startedAt], [undefined, undefined, 'number']);
  f.m._releaseHostHold('dropped');
  assert.deepStrictEqual(f.creates, [{ id: 't1', name: 'team-hand-1' }], JSON.stringify([f.injected, f.acks]));
});

test('t2496: the sweep does not start a held ticket while holding', async () => {
  const f = mkManager(mkBoard());
  f.add();
  f.wait('armed');
  f.start('t1');
  const parkedAt = f.one('t1').lastActivityAt;
  f.acks.length = 0;
  await new Promise((r) => setImmediate(r));
  await f.m._sweepTickets();
  assert.deepStrictEqual(f.creates, []);
  assert.deepStrictEqual(f.acks, [], 'the sweep does not re-hold it with a fresh held reply');
  assert.strictEqual(f.one('t1').parkedBy, 'restart');
  assert.strictEqual(f.one('t1').lastActivityAt, parkedAt);
});

test('t2496: a new manager over the same store (boot) starts the held ticket once', async () => {
  const board = mkBoard();
  const before = mkManager(board);
  before.add();
  before.wait('armed');
  before.start('t1');
  assert.strictEqual(before.one('t1').parkedBy, 'restart', 'ENTER: held when the process went away');
  const after = mkManager(board);
  after.seat('lead');
  assert.strictEqual(after.hostHold.active(), false, 'a booted process is OPEN');
  await after.m._sweepTickets();
  await after.m._sweepTickets();
  assert.deepStrictEqual(after.creates, [{ id: 't1', name: 'team-hand-1' }]);
});

test('t2496: cap 1 with two held tickets: release starts one and leaves the other parked by the cap', () => {
  const f = mkManager(mkBoard({ maxHands: 1 }));
  f.add({ body: 'first' });
  f.add({ body: 'second' });
  f.wait('armed');
  f.start('t1');
  f.start('t2');
  assert.deepStrictEqual([f.one('t1').parkedBy, f.one('t2').parkedBy], ['restart', 'restart'], 'ENTER: both held');
  f.acks.length = 0;
  f.wait('cancelled');
  assert.deepStrictEqual(f.creates, [{ id: 't1', name: 'team-hand-1' }], JSON.stringify([f.injected, f.acks]));
  assert.strictEqual(f.one('t2').parkedBy, 'cap');
  assert.match(f.acks[1], /^\[agent:task\] restart hold ended: ticket t2 parked: hand cap reached \(1\/1 live hands\)/);
});

test('t2496: the reboot reply (_hostHoldClause) says new ticket work is held, passively to a busy requester', () => {
  const f = mkManager(mkBoard());
  const parks = [];
  f.m._injectTextPassive = (s, text) => parks.push(text);
  const asker = f.seat('avh-ride-lead');
  asker.activityState = 'thinking';
  f.wait('armed');
  f.m._handleRebootIntent(asker, 'nightly');
  assert.deepStrictEqual(parks, ['[agent:reboot] reboot queued — restarting once every session and the keyboard are idle; sessions resume on relaunch; new ticket work on this host is held until the restart happens or the wait ends']);
  assert.deepStrictEqual(f.injected, []);
});

test('t2496: inside the cooldown the reboot reply and the who line say not held until HH:MMZ', () => {
  const board = mkBoard();
  board.settings.hostHoldFreeAt = Date.UTC(2099, 0, 1, 15, 42);
  const f = mkManager(board);
  const asker = f.seat('avh-ride-lead');
  f.wait('armed');
  assert.strictEqual(f.hostHold.state().phase, 'UNHELD', 'ENTER: armed inside the cooldown');
  f.m._handleRebootIntent(asker, 'nightly');
  assert.deepStrictEqual(f.injected, ['[agent:reboot] reboot queued — restarting once every session and the keyboard are idle; sessions resume on relaunch; new ticket work is not held until 15:42Z (the host was held recently)']);
  assert.strictEqual(f.m._hostHoldWhoClause(), '; new ticket work not held until 15:42Z');
});

test('t2496: the who line under a held wait says new ticket work held', () => {
  const f = mkManager(mkBoard());
  f.wait('armed');
  assert.strictEqual(f.m._hostHoldWhoClause(), '; new ticket work held');
  f.wait('dropped');
  assert.strictEqual(f.m._hostHoldWhoClause(), '; new ticket work not held');
});
