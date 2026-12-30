'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until, turns } = require('./lib/poll');

const NO_PID = 999999999;
const seats = [];
const binDir = mkTmpRoot('clx-tf-bin-');
fs.writeFileSync(path.join(binDir, 'clodent'), '#!/bin/sh\necho "clodent 99.0.0"\n', { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}/usr/bin${path.delimiter}/bin`;

let failSpawn = false;
require('../stream-seat').spawnStreamSeat = (opts) => {
  if (failSpawn) throw new Error('made up spawn failure');
  const seat = { args: opts.args, sends: [], kills: 0, line: (o) => opts.onLine(o) };
  seats.push(seat);
  return {
    pid: NO_PID, startedAt: 1, startTime: 1, stderrTail: '',
    send: (o) => { seat.sends.push(JSON.stringify(o)); return Promise.resolve(); },
    close() {},
    kill() { seat.kills += 1; if (seat.kills === 1) opts.onClose(0, 'SIGTERM'); },
  };
};

const agentTransport = require('../agent-transport');
const { createAgentTransport } = agentTransport;
agentTransport.createAgentTransport = (opts) => {
  const built = createAgentTransport(opts);
  Object.assign(built.Transport.prototype, { start: async () => {}, stop: async () => {} });
  built.Transport.isSocketLive = async () => false;
  return built;
};

const { createEngine } = require('./lib/engine-isolation');
const { projectDirFor } = require('../clodex-paths');
const { parseIntent } = require('../intent-scanner');
const { matchSeatRole } = require('../team-manifest');
const { parkDelivery } = require('../pending-store');

const FAILED = { type: 'result', subtype: 'success', is_error: true, duration_ms: 5, num_turns: 1, api_error_status: 400, result: 'API Error: 400 made up', total_cost_usd: 0 };
const CLEAN = { type: 'result', subtype: 'success', is_error: false, duration_ms: 5, num_turns: 1, result: 'done', total_cost_usd: 0 };
const INIT = (sid) => ({ type: 'system', subtype: 'init', session_id: sid, model: 'm', slash_commands: [] });
const argOf = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

async function boot(t) {
  const top = fs.realpathSync(mkTmpRoot('clx-tf-'));
  const home = path.join(top, 'home');
  const root = path.join(top, 'work');
  const far = path.join(top, 'far');
  for (const d of [root, far]) fs.mkdirSync(d, { recursive: true });
  for (const [name, lead, at] of [['t', 'boss', root], ['u', 'uboss', far]]) {
    const dir = path.join(home, 'teams', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({ version: 3, lead, root: at, roles: { lead: { brief: 'l' }, hand: { brief: 'h' }, scout: { brief: 's' } } }));
    fs.writeFileSync(path.join(dir, 'roster.json'), JSON.stringify({ version: 1, seats: [] }));
  }
  const logs = [];
  const rec = (level) => (scope, msg) => logs.push([level, scope, String(msg)]);
  const engine = createEngine({
    userDataPath: path.join(top, 'ud'),
    seams: { noSeed: true, registryDir: home },
    log: { info: rec('info'), warn: rec('warn'), error: rec('error'), debug() {} },
  });
  const m = engine.manager;
  const store = engine.stores.persistence;
  t.after(() => { failSpawn = false; try { engine.shutdown(); } catch {} });
  const replies = [];
  const inject = m._injectText.bind(m);
  m._injectText = (s, text, opts) => (typeof text === 'string' && text.startsWith('[agent:team]') ? replies.push([s.name, text]) : inject(s, text, opts));
  const wires = new Map();
  const spawn = async (name, cwd = root, turned = true) => {
    const args = [name, 'clodent', cwd, [], null, 'default'];
    args[18] = { DEMO_ONE: 'a', DEMO_TWO: 'b' };
    args[20] = true;
    args[24] = 'stream';
    args[26] = ['~/.demo-keys'];
    await m.create(...args);
    const s = ready(name);
    if (turned) turn(name, CLEAN);
    return s;
  };
  const ready = (name) => {
    const wire = seats[seats.length - 1];
    wires.set(name, wire);
    const s = m.sessions.get(name);
    if (s.streamBusy) turn(name, CLEAN);
    return s;
  };
  const board = (rows) => {
    const dir = projectDirFor(home, root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tickets.json'), JSON.stringify(rows));
  };
  const run = async (from, intent) => {
    const before = replies.length;
    await m._handleIntent(from, intent);
    assert.ok(await until(() => replies.length > before), 'ENTER: the request was answered');
    await turns(2);
    return replies.slice(before);
  };
  const fresh = (seat, from = 'boss') => run(from, parseIntent(`[agent:team fresh ${seat}]`));
  const turn = (name, line) => {
    const s = m.sessions.get(name);
    s.streamBusy = true;
    const { args } = wires.get(name);
    for (const l of [INIT(argOf(args, '--session-id') || argOf(args, '--resume')), line]) wires.get(name).line(l);
  };
  const freshLogs = () => logs.filter(([, scope, msg]) => scope === 'team' && msg.startsWith('fresh by'));
  await spawn('boss');
  await spawn('t-hand');
  assert.deepStrictEqual(['boss', 't-hand'].map((n) => !!m.sessions.get(n).streamBusy), [false, false], 'ENTER: both seats are idle');
  return { m, store, home, root, far, logs, replies, wires, spawn, ready, board, run, fresh, turn, freshLogs };
}

const TICKET = (over) => ({ id: 't1', title: 'one', body: 'b', state: 'open', openedAt: 1, startedAt: null, assignee: null, ...over });
const HOLDS = (id) => `t-hand holds ticket ${id}: reassign the ticket instead ([agent:task assign ${id} <role>])`;
const OFF = 'that is not a live local seat on your team';
const MOVING = 't-hand is being started, stopped, cleared or compacted; try again when that has ended';
const HAND = 't-hand';

for (const [label, seat, key, why, arrange = () => {}, from = 'boss'] of [
  ['a sender that is not the lead', 't-hand', 'not-lead', 'only the lead of a team can restart one of its seats', (app) => app.spawn('t-scout'), 't-scout'],
  ['the lead itself', 'boss', 'is-lead', 'the lead cannot restart itself with this verb'],
  ['a name with a peer', 't-hand@box', 'not-on-team', OFF],
  ['a seat of another team', 'stranger', 'not-on-team', OFF, (app) => app.spawn('stranger', app.far)],
  ['a name nobody has', 'nobody', 'not-on-team', OFF],
  ['a seat that is not a stream seat', HAND, 'not-stream', 't-hand is not a stream seat', (app, s) => { s.io = 'pty'; }],
  ['an open ticket assigned to the seat, not started', HAND, 'holds-ticket', HOLDS('t1'), (app) => app.board([TICKET({ assignee: HAND })])],
  ['an open ticket assigned to the seat under another role, started', HAND, 'holds-ticket', HOLDS('t2'), (app) => app.board([TICKET({ id: 't2', assignee: HAND, role: 'scout', startedAt: 2 })])],
  ['an open ticket assigned to the role the seat fills', HAND, 'holds-ticket', HOLDS('t1'), (app) => app.board([TICKET({ assignee: 'hand' })])],
  ['a ticket pinned to the seat that is still under review', HAND, 'holds-ticket', HOLDS('t2'), (app) => { app.store.upsert({ name: HAND, ticketId: 't2' }); app.board([TICKET({ id: 't2', state: 'done' })]); }],
  ['a board that cannot be read', HAND, 'holds-ticket', 'the ticket board could not be read, so t-hand may hold a ticket', (app) => { app.board([]); fs.writeFileSync(path.join(projectDirFor(app.home, app.root), 'tickets.json'), '{'); }],
  ['a compact that is running', HAND, 'in-transition', MOVING, (app, s) => { s._compactPending = true; }],
  ['an opening handshake that has no answer yet', HAND, 'in-transition', MOVING, (app, s) => { s.streamBusy = true; app.m._armStreamInitWatchdog(s); }],
  ['a permission request inside a turn', HAND, 'held', 't-hand waits on a permission request; answer it first', (app, s) => { s.streamBusy = true; s.streamPermissions = new Map([['r1', {}]]); }],
  ['a turn', HAND, 'in-turn', 't-hand is in a turn; try again when the turn has ended', (app, s) => { app.m._streamEnqueue(s, { text: 'go', images: [], origin: 'system' }); }],
  ['an exec command that runs', HAND, 'exec-running', 't-hand runs an exec command; try again when it has ended', (app) => { app.m._runningExecRuns = () => [{ name: 't-other' }, { name: HAND }]; }],
  ['operator input that waits', HAND, 'operator-input', 't-hand has input from the operator queued: it would be lost', (app, s) => {
    s._armWait = { until: Date.now() + 3600000, timer: null };
    app.m._streamEnqueue(s, { text: 'typed', images: [], origin: 'operator' });
    assert.deepStrictEqual([!!s.streamBusy, s.outbox.length], [false, 1], 'ENTER: the input waits and no turn runs');
  }],
]) {
  test(`refused: ${label}`, async (t) => {
    const app = await boot(t);
    const s = app.m.sessions.get(HAND);
    const sid = s.sessionId;
    await arrange(app, s);
    const spawned = seats.length;
    const queued = s.outbox.length;
    assert.deepStrictEqual(await app.fresh(seat, from), [[from, `[agent:team] team fresh: refused (${key}): ${why}`]]);
    assert.strictEqual(app.m.sessions.get(HAND), s);
    assert.deepStrictEqual([s.sessionId, app.store.get(HAND).sessionId, s._userKilled, app.wires.get(HAND).kills, seats.length, s.outbox.length], [sid, sid, undefined, 0, spawned, queued]);
    const target = app.m.sessions.get(seat);
    assert.deepStrictEqual(app.freshLogs(), [['info', 'team', `fresh by ${from} for ${seat}: conversation ${target ? target.sessionId : 'none'}, refused:${key}`]]);
  });
}

const VOLATILE = ['sessionId', 'sessionIds', 'retiredSessionIds', 'streamPid', 'cost', 'digested', 'rosterSentAt'];
const definition = (rec) => Object.fromEntries(Object.entries(rec).filter(([k]) => !VOLATILE.includes(k)));

test('a restart gives the seat a new conversation and keeps everything that defines the seat', async (t) => {
  const app = await boot(t);
  app.store.upsert({ name: HAND, template: 'bench' });
  const before = app.store.get(HAND);
  const old = { s: app.m.sessions.get(HAND), sid: before.sessionId, wire: app.wires.get(HAND) };
  assert.deepStrictEqual(
    [before.template, before.cwd, before.env, before.protectCredentials, before.io],
    ['bench', app.root, { DEMO_ONE: 'a', DEMO_TWO: 'b' }, ['~/.demo-keys'], 'stream'], 'ENTER: the record defines the seat');
  assert.deepStrictEqual(await app.fresh(HAND), [['boss', '[agent:team] team fresh: t-hand restarted with a new conversation. Its old conversation is kept on disk and no longer used.']]);
  const s = app.ready(HAND);
  app.turn(HAND, CLEAN);
  const wire = app.wires.get(HAND);
  const sid = argOf(wire.args, '--session-id');
  assert.strictEqual(old.wire.kills, 1);
  assert.notStrictEqual(s, old.s);
  assert.match(sid, /^[0-9a-f-]{36}$/);
  assert.notStrictEqual(sid, old.sid);
  assert.strictEqual(wire.args.includes('--resume'), false);
  assert.deepStrictEqual([s.sessionId, app.store.get(HAND).sessionId], [sid, sid]);
  assert.deepStrictEqual(definition(app.store.get(HAND)), definition(before));
  const team = app.m._teamOfOrNull(s);
  assert.deepStrictEqual([team.name, matchSeatRole(team, HAND)], ['t', 'hand']);
  assert.deepStrictEqual(app.freshLogs(), [['info', 'team', `fresh by boss for t-hand: conversation ${old.sid}, ok`]]);
});

test('a seat that has taken no turn since its process started restarts, and so does the seat that replaces it', async (t) => {
  const app = await boot(t);
  await app.spawn('t-scout', app.root, false);
  const sids = [argOf(app.wires.get('t-scout').args, '--session-id')];
  for (const round of [1, 2]) {
    const s = app.m.sessions.get('t-scout');
    assert.deepStrictEqual([!!s._streamInitSeen, !!s._streamInitTimer, !!s.streamBusy], [false, false, false], `ENTER: round ${round} starts on an idle process that sent no init`);
    assert.deepStrictEqual(await app.fresh('t-scout'), [['boss', '[agent:team] team fresh: t-scout restarted with a new conversation. Its old conversation is kept on disk and no longer used.']]);
    app.ready('t-scout');
    assert.notStrictEqual(app.m.sessions.get('t-scout'), s);
    sids.push(argOf(app.wires.get('t-scout').args, '--session-id'));
  }
  assert.deepStrictEqual([sids.length, new Set(sids).size, sids.includes(null)], [3, 3, false]);
});

test('a parked message whose delivery already waits in the queue is counted once', async (t) => {
  const app = await boot(t);
  const s = app.m.sessions.get(HAND);
  s._armWait = { until: Date.now() + 3600000, timer: null };
  parkDelivery(path.join(app.home, 'pending'), HAND, 'parked by a teammate', 1);
  app.m._drainPendingAtStreamInit(s);
  assert.deepStrictEqual([s.outbox.length, typeof s.outbox[0].produce], [1, 'function'], 'ENTER: the delivery waits and has not read the parked message');
  assert.match((await app.fresh(HAND))[0][1], / Queued messages that go to the new conversation: 1\.$/);
  app.ready(HAND);
  assert.ok(await until(() => app.wires.get(HAND).sends.some((l) => l.includes('parked by a teammate'))), 'the new process got the message');
});

test('after a restart the new conversation completes a turn and the count of failed turns starts at zero', async (t) => {
  const app = await boot(t);
  app.turn(HAND, FAILED);
  app.turn(HAND, FAILED);
  assert.strictEqual(app.m._streamFails.get(HAND).count, 2, 'ENTER: two failed turns were counted');
  await app.fresh(HAND);
  const s = app.ready(HAND);
  app.turn(HAND, FAILED);
  assert.deepStrictEqual([app.m._streamFails.get(HAND).conversation, app.m._streamFails.get(HAND).count], [s.sessionId, 1]);
  assert.deepStrictEqual(app.logs.filter(([, , msg]) => msg.includes('failed turns notice')), []);
  assert.deepStrictEqual(app.m.seatSend(HAND, 'go on'), { ok: true, queued: 0 });
  assert.strictEqual(s.streamBusy, true, 'ENTER: a turn runs');
  app.wires.get(HAND).line(CLEAN);
  assert.deepStrictEqual([s.streamBusy, s.turnFailed, app.m._streamFails.has(HAND)], [false, null, false]);
});

test('messages of other agents that wait go to the new conversation, and the reply counts them', async (t) => {
  const app = await boot(t);
  const s = app.m.sessions.get(HAND);
  s._armWait = { until: Date.now() + 3600000, timer: null };
  app.m._streamEnqueue(s, { text: 'from a teammate', images: [], origin: 'system' });
  assert.strictEqual(s.outbox.length, 1, 'ENTER: the message waits');
  assert.deepStrictEqual(await app.fresh(HAND), [['boss', '[agent:team] team fresh: t-hand restarted with a new conversation. Its old conversation is kept on disk and no longer used. Queued messages that go to the new conversation: 1.']]);
  const old = app.wires.get(HAND);
  app.ready(HAND);
  assert.ok(await until(() => app.wires.get(HAND).sends.some((l) => l.includes('from a teammate'))), 'the new process got the message');
  assert.strictEqual(old.sends.some((l) => l.includes('from a teammate')), false);
});

test('a ticket assigned between the parse of the intent and its execution refuses the restart', async (t) => {
  const app = await boot(t);
  const s = app.m.sessions.get(HAND);
  app.board([TICKET({ assignee: null })]);
  s.streamBusy = true;
  assert.match((await app.fresh(HAND))[0][1], /refused \(in-turn\)/, 'ENTER: the board was read while the ticket had no seat');
  s.streamBusy = false;
  const intent = parseIntent('[agent:team fresh t-hand]');
  assert.deepStrictEqual([intent.type, intent.sub, intent.name], ['team', 'fresh', HAND]);
  app.board([TICKET({ assignee: HAND })]);
  assert.deepStrictEqual(await app.run('boss', intent), [['boss', `[agent:team] team fresh: refused (holds-ticket): ${HOLDS('t1')}`]]);
  assert.strictEqual(app.m.sessions.get(HAND), s);
  assert.strictEqual(app.wires.get(HAND).kills, 0);
});

test('a new process that does not start is reported, and the record of the seat stays', async (t) => {
  const app = await boot(t);
  const before = app.store.get(HAND);
  failSpawn = true;
  assert.deepStrictEqual(await app.fresh(HAND), [['boss', '[agent:team] team fresh: t-hand was stopped and could NOT be started again: the new process did not start']]);
  assert.strictEqual(app.m.sessions.has(HAND), false, 'ENTER: the old process is gone and no new one runs');
  assert.deepStrictEqual(definition(app.store.get(HAND)), definition(before));
  assert.deepStrictEqual(app.freshLogs(), [['info', 'team', `fresh by boss for t-hand: conversation ${before.sessionId}, spawn-failed`]]);
});

test('_teamFresh: the checks and the stop happen in one synchronous step', async (t) => {
  const app = await boot(t);
  const s = app.m.sessions.get(HAND);
  assert.strictEqual(app.m._teamFreshTicket(app.m._teamOfOrNull(s), HAND, app.store.get(HAND)), null);
  assert.strictEqual(app.m._teamFreshRefusal(app.m.sessions.get('boss'), HAND).s, s, 'ENTER: nothing refuses the restart');
  assert.strictEqual(!!s._streamStopping, false);
  const done = app.m._teamFresh(app.m.sessions.get('boss'), { name: HAND });
  assert.strictEqual(s._streamStopping, true);
  await done;
  assert.notStrictEqual(app.m.sessions.get(HAND), s);
});
