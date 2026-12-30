'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createPluginHostEngine } = require('../plugin-host-engine');
const { HOST_API_VERSION } = require('../plugin-api');
const viewer = require('../plugins/tickets-viewer/engine');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { seatWorld, dispatchToAccept, HAND } = require('./lib/seat-lines-fixture');

const PEER = 'x@peer';
const NEW_HAND = { id: 't2', spec: 'the second — tasks/second', taskDir: 'tasks/second', assignee: 'hand', role: undefined, startedAt: null };
const STARTED = { startedAt: 5, assignee: HAND, role: 'hand' };
const sentence = (w) => `The seat work folder ${w.workRoot} can be written by its group or by others; remove write access for group and others.`;
const peerDeps = { getPeerManager: () => ({ statuses: () => [{ id: 'peer', label: 'peer', online: true, caps: ['dm'] }] }) };

function world(opts = {}, dispatch = null) {
  const w = seatWorld({ on: true, ...opts });
  w.spawned = [];
  w.m._spawnTicketSeat = (opener, team, ticket, roleKey, minted) => { w.spawned.push(minted.name); };
  w.m.archive = async () => {};
  if (dispatch) w.team.roles.hand.dispatch = dispatch;
  w.rows = () => w.f.tstore.load(w.team.root);
  w.repair = () => { w.work.state = { ...w.work.state, usable: true, reason: null }; };
  w.lead = (intent) => { w.m._handleTask(w.sess('lead'), { type: 'task', who: null, ...intent }); };
  return w;
}

const VERBS = [
  ['start', '_taskStart', {}, 'was not started'],
  ['assign', '_taskAssign', { who: 'hand' }, 'was not assigned'],
];
const MODES = [['a standing seat', null, [[HAND], []]], ['a seat of its own', 'worktree', [[], ['team-hand-2']]]];

for (const [verb, method, intent, not] of VERBS) {
  for (const [mode, dispatch, [heard, spawned]] of MODES) {
    test(`task ${verb} to ${mode}: refused with the folder and the remedy while the root is unusable, and the same verb works after the repair`, async () => {
      const w = world({ reason: 'mode' }, dispatch);
      w.add(NEW_HAND);
      const before = w.rows();
      assert.strictEqual(await w.verb(method, 'lead', { id: 't2', ...intent }), `${sentence(w)} Ticket t2 ${not}. Nothing was changed.`);
      assert.deepStrictEqual(w.rows(), before);
      assert.deepStrictEqual([w.said, w.spawned, w.f.created, w.work.checks], [[], [], [], 1]);
      assert.deepStrictEqual(w.f.logs.filter((l) => /work folder/.test(l.msg)).map((l) => l.msg), [`task ${verb} by lead: t2 refused — work folder: mode`]);

      w.repair();
      const said = await w.verb(method, 'lead', { id: 't2', ...intent });
      assert.deepStrictEqual([w.said.map((s) => s.to), w.spawned, w.work.checks], [heard, spawned, 2], said);
      assert.strictEqual(typeof w.f.one('t2').startedAt, 'number');
    });
  }
}

test('task add with start: the ticket is filed and not started while the root is unusable, and starts after the repair', async () => {
  const w = world({ reason: 'mode' }, 'worktree');
  const said = await w.verb('_taskAdd', 'lead', { id: null, who: 'hand', start: true, body: 'the next one — tasks/next' });
  assert.strictEqual(said, `ticket t2 created but NOT started — the ticket exists and is unstarted. Start leg: ${sentence(w)} Ticket t2 was not started. Nothing was changed.`);
  const { state, startedAt, assignee, parked } = w.f.one('t2');
  assert.deepStrictEqual([state, startedAt, assignee, parked, w.spawned], ['open', null, 'hand', undefined, []]);
  w.repair();
  await w.verb('_taskStart', 'lead', { id: 't2' });
  assert.deepStrictEqual(w.spawned, ['team-hand-2']);
});

for (const [what, opts] of [
  ['on, of a root that is not split', { on: true, split: false, reason: 'mode' }],
  ['off, of a root that is not usable', { on: false, split: true, reason: 'link' }],
]) {
  test(`switch ${what}: start and assign dispatch as ever`, async () => {
    for (const [, method, intent] of VERBS) {
      const w = world(opts, 'worktree');
      w.add(NEW_HAND);
      const said = await w.verb(method, 'lead', { id: 't2', ...intent });
      assert.deepStrictEqual([w.spawned, typeof w.f.one('t2').startedAt], [['team-hand-2'], 'number'], said);
    }
  });
}

test('a remote assignee is not refused, by start or by assign, and the folder is not checked for it', async () => {
  for (const [, method, over, intent, heard] of [
    ['start', '_taskStart', { assignee: PEER, worktree: undefined }, {}, [PEER]],
    ['assign', '_taskAssign', {}, { who: PEER }, [HAND, PEER]],
  ]) {
    const w = world({ reason: 'mode', extraDeps: peerDeps, ticketOver: over });
    w.m._mintRemoteTicketTree = async () => w.rows();
    const said = await w.verb(method, 'lead', intent);
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual([w.said.map((s) => s.to), w.work.checks], [heard, 0], said);
  }
});

test('assign of a started ticket: a re-send to the live seat that holds it goes out unchecked', async () => {
  for (const [name, dispatch, who] of [[HAND, null, 'hand'], [HAND, null, HAND], ['team-hand-1', 'worktree', 'hand']]) {
    const w = world({ reason: 'mode', ticketOver: { ...STARTED, assignee: name } }, dispatch);
    if (name !== HAND) w.f.seat(name);
    const said = await w.verb('_taskAssign', 'lead', { who });
    assert.deepStrictEqual([[...new Set(w.said.map((s) => s.to))], w.spawned, w.work.checks], [[name], [], 0], said);
  }
});

test('assign of a started ticket to another seat, or to a new one because its own is gone, is refused', async () => {
  for (const [assignee, dispatch, who] of [[HAND, null, 'team-hand-9'], ['team-hand-1', 'worktree', 'hand']]) {
    const w = world({ reason: 'mode', ticketOver: { ...STARTED, assignee } }, dispatch);
    w.f.seat('team-hand-9');
    const before = w.rows();
    assert.ok(before[0].worktree.path, 'ENTER: the ticket owns a tree');
    assert.strictEqual(await w.verb('_taskAssign', 'lead', { who }), `${sentence(w)} Ticket t1 was not assigned. Nothing was changed.`);
    assert.deepStrictEqual([w.rows(), w.said, w.spawned, w.work.checks], [before, [], [], 1]);
  }
});

test('_startCapParked: a refused ticket stays as it was, the lead is told once per reason, and the first pass after the repair starts it', () => {
  const w = world({ reason: 'mode' }, 'worktree');
  w.add({ ...NEW_HAND, parked: true, parkedBy: 'cap', parkedCap: '1/1' });
  const before = w.rows();
  const pass = () => { w.f.injected.length = 0; w.m._startCapParked(w.team, w.sess('lead')); return [...w.f.injected]; };
  const told = `[agent:task] cap freed: ${sentence(w)} Ticket t2 was not started. Nothing was changed.`;
  assert.deepStrictEqual([pass(), pass(), pass()], [[told], [], []]);
  assert.strictEqual(w.work.checks, 3, 'ENTER: every pass tried it');
  w.work.state = { ...w.work.state, reason: 'owner' };
  assert.deepStrictEqual([pass().length, pass().length], [1, 0]);
  assert.deepStrictEqual([w.rows(), w.spawned], [before, []]);
  w.repair();
  pass();
  assert.deepStrictEqual([w.spawned, w.f.one('t2').parked], [['team-hand-2'], undefined]);
  assert.strictEqual(w.m._capWorkRootTold.size, 0);
});

const CAP_PARKED = { ...NEW_HAND, parked: true, parkedBy: 'cap', parkedCap: '1/1' };
const sweeps = (w) => () => { w.f.injected.length = 0; w.m._startCapParked(w.team, w.sess('lead')); return w.f.injected.length; };
const refusals = (w) => w.f.logs.filter((l) => /^task start by lead: t2 refused/.test(l.msg)).map((l) => l.msg);
const breaks = (w, reason) => { w.work.state = { ...w.work.state, usable: false, reason }; };

test('_capWorkRootTold: a folder that is repaired and breaks again with the same reason is told again, even when no pass ran in between', async () => {
  const w = world({ reason: 'mode' }, 'worktree');
  w.add(CAP_PARKED);
  w.add({ ...NEW_HAND, id: 't3' });
  const pass = sweeps(w);
  assert.deepStrictEqual([pass(), pass()], [1, 0]);
  w.repair();
  await w.verb('_taskStart', 'lead', { id: 't3' });
  assert.deepStrictEqual(w.spawned, ['team-hand-3'], 'ENTER: a check answered usable');
  breaks(w, 'mode');
  assert.deepStrictEqual([pass(), pass(), w.f.one('t2').parkedBy], [1, 0, 'cap']);
});

test('_capWorkRootTold: a restart-held row that is refused leaves no entry, and a start that gets past the check into a cap park drops the one there is', async () => {
  const held = world({ reason: 'mode' }, 'worktree');
  held.add({ ...NEW_HAND, parked: true, parkedBy: 'restart' });
  assert.deepStrictEqual([sweeps(held)(), held.m._capWorkRootTold.size, held.f.one('t2').parkedBy], [1, 0, undefined]);

  const w = world({ reason: 'mode', ticketOver: STARTED }, 'worktree');
  w.add(CAP_PARKED);
  assert.deepStrictEqual([sweeps(w)(), w.m._capWorkRootTold.size], [1, 1]);
  w.team.maxHands = 1;
  w.f.tstore.save(w.team.root, w.rows().map((t) => (t.id === 't2' ? { ...t, startedAt: 5, assignee: 'team-hand-2', role: 'hand' } : t)));
  const said = await w.verb('_taskStart', 'lead', { id: 't2' });
  assert.match(said, /^ticket t2 parked: hand cap reached \(1\/1 live hands\)/);
  assert.deepStrictEqual([w.m._capWorkRootTold.size, w.work.checks], [0, 1]);
});

test('_startCapParked: the refused line is logged once per row and reason, and the lead\'s own start always logs it; with the switch off the pass starts the row and says none of it', async () => {
  const w = world({ reason: 'mode' }, 'worktree');
  w.add(CAP_PARKED);
  const pass = sweeps(w);
  const line = (reason) => `task start by lead: t2 refused — work folder: ${reason}`;
  pass(); pass(); pass();
  assert.deepStrictEqual([refusals(w), w.work.checks], [[line('mode')], 3]);
  breaks(w, 'owner');
  pass(); pass();
  assert.deepStrictEqual(refusals(w), [line('mode'), line('owner')]);
  await w.verb('_taskStart', 'lead', { id: 't2' });
  assert.deepStrictEqual(refusals(w), [line('mode'), line('owner'), line('owner')]);

  const off = world({ on: false, reason: 'mode' }, 'worktree');
  off.add(CAP_PARKED);
  sweeps(off)();
  assert.deepStrictEqual([off.spawned, refusals(off), off.m._capWorkRootTold.size, off.work.checks], [['team-hand-2'], [], 0, 0]);
});

function heavy(opts) {
  const w = world({ ticketOver: { ...STARTED, state: 'done', closedAt: 6, report: 'did it' }, ...opts });
  w.sess(HAND).ctxInfo = { tok: 900000 };
  w.f.persistence.upsert({ name: HAND, ephemeral: true });
  return w;
}

test('_reworkSeatFor: the running seat is kept and gets the rework while the root is unusable, else it is replaced', async () => {
  for (const [reason, spawned, heard, assignee] of [['mode', [], [HAND], HAND], [null, ['team-hand-1-r2'], [], 'team-hand-1-r2']]) {
    const w = heavy({ reason });
    const said = await w.verb('_taskReject', 'lead', { body: 'fix it' });
    assert.deepStrictEqual([w.spawned, w.said.map((s) => s.to), w.f.one().assignee, w.f.one().state, w.work.checks], [spawned, heard, assignee, 'open', 1], said);
    assert.deepStrictEqual(w.f.logs.filter((l) => /work folder/.test(l.msg)).map((l) => l.msg),
      reason ? [`ticket t1: no replacement for seat ${HAND} — work folder: mode`] : []);
  }
});

test('a rework whose seat has retired: nobody gets it while the root is unusable, the lead is told so, and a reject after the repair sends it', async () => {
  const w = heavy({ reason: 'mode' });
  w.m.sessions.delete(HAND);
  w.f.persistence.upsert({ name: HAND, archivedAt: 7 });
  const why = `${sentence(w)} Ticket t1 got no replacement seat.`;
  const first = await w.verb('_taskReject', 'lead', { body: 'fix it' });
  assert.ok(first.endsWith(` — NOTE: the rework was sent to nobody. ${why} After the repair, [agent:task reject t1] <reason> sends it.`), first);
  const again = await w.verb('_taskReject', 'lead', { body: 'fix it' });
  assert.ok(again.startsWith(`error: t1 is already open for rework and the follow-up did NOT reach ${HAND} (${why})`), again);
  const rows = w.rows();
  rows[0].state = 'done';
  w.f.tstore.save(w.team.root, rows);
  const looped = w.m._rejectTicketFromLoop(w.team, 't1', 'red');
  assert.deepStrictEqual([looped.ok, looped.reopened, looped.error], [false, true, `the ticket was reopened but the rework message did not reach ${HAND} (${why})`]);
  assert.deepStrictEqual(w.f.logs.filter((l) => /rejected by the loop/.test(l.msg)).map((l) => l.msg), [`ticket t1 rejected by the loop (suite red) → ${HAND}`]);
  assert.deepStrictEqual([w.spawned, w.said], [[], []]);
  w.repair();
  await w.verb('_taskReject', 'lead', { body: 'fix it' });
  assert.deepStrictEqual(w.spawned, ['team-hand-1-r2']);
});

test('reject, respec, list and cancel work while the root is unusable, and none of them checks it', async () => {
  const w = world({ reason: 'mode', ticketOver: { ...STARTED, state: 'done', closedAt: 6, report: 'did it' } });
  w.add(NEW_HAND);
  w.lead({ sub: 'reject', id: 't1', body: 'fix it' });
  w.lead({ sub: 'respec', id: 't1', body: 'another text — tasks/first' });
  w.lead({ sub: 'respec', id: 't2', body: 'a third text — tasks/third' });
  assert.deepStrictEqual(w.rows().map((t) => [t.id, t.state, t.taskDir, t.startedAt]), [['t1', 'open', 'tasks/first', 5], ['t2', 'open', 'tasks/third', null]]);
  assert.deepStrictEqual(w.said.map((s) => s.to), [HAND, HAND]);
  w.f.injected.length = 0;
  w.lead({ sub: 'list' });
  assert.ok(/t1[\s\S]*t2/.test(w.f.injected.join('\n')), w.f.injected.join('\n'));
  w.lead({ sub: 'cancel', id: 't2', body: 'not needed' });
  w.lead({ sub: 'cancel', id: 't1', body: 'not needed' });
  assert.deepStrictEqual([w.rows().map((t) => t.state), w.work.checks], [['cancelled', 'cancelled'], 0]);
});

test('a root that turns unusable after the dispatch: replay, hold, review, rework, redelivery and merge go on without a check', async () => {
  let checks = 0;
  const state = (root, reason) => ({ root, split: true, usable: reason === null, reason });
  const w = seatWorld({ on: true, extraDeps: {
    getWorkRoot: () => state(w.workRoot, w.said.length ? 'mode' : null),
    recheckWorkRoot: () => { checks += 1; return state(w.workRoot, 'mode'); },
  } });
  await dispatchToAccept(w);
  assert.deepStrictEqual([checks, w.toHand().length, w.toReviewer().length], [0, 8, 4]);
});

test('the folder is re-checked by the start, the assign, the rework replacement, and the close, the ACCEPT and the reviewer retry of a report ticket only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'team-tickets.js'), 'utf8');
  assert.deepStrictEqual([...src.matchAll(/this\._ticketWorkRootRefusal\([^']*'([a-z]+)'/g)].map((m) => m[1]), ['start', 'assign', 'rework']);
  assert.deepStrictEqual(['recheckWorkRoot(', 'this._workRootUnusable('].map((call) => src.split(call).length - 1), [1, 4]);
});

test('the board viewer asks the same helper: its assign and add to a local seat are refused while the root is unusable, a peer seat is asked about and not refused', async () => {
  const w = world({ reason: 'mode' });
  w.add(NEW_HAND);
  const asked = [];
  const helper = w.m._ticketWorkRootRefusal;
  w.m._ticketWorkRootRefusal = function spied(ticket, assignee, verb) {
    const out = helper.call(this, ticket, assignee, verb);
    asked.push([ticket.id, assignee, verb, out && out.reason]);
    return out;
  };
  const host = createPluginHostEngine({
    manager: w.m, getUiSettings: () => ({ get: () => ({}), set() {} }), log: { info() {}, error() {} },
    userDataPath: mkTmpRoot('clodex-hold-viewer-'), fs, path, gitWorktree: {}, libraryKinds: {},
  });
  viewer._internals.setClodexHomeForTest(w.f.home);
  try {
    host.register('tickets-viewer', viewer, { hostApi: HOST_API_VERSION });
    const key = path.basename(w.host);
    const file = viewer._internals.boardPathForTest(key);
    assert.ok(file.startsWith(w.f.home + path.sep), 'ENTER: the board is in the temp home');
    const before = fs.readFileSync(file, 'utf8');
    const act = (verb, payload) => host.dispatch('tickets-viewer', verb, [{ project: key, ...payload }], 'desktop');

    assert.deepStrictEqual(await act('assign', { id: 't2', assignee: HAND }),
      { ok: false, error: `${sentence(w)} Ticket t2 was not assigned. Nothing was changed.` });
    assert.deepStrictEqual(await act('add', { spec: 'one more — tasks/more', assignee: HAND }),
      { ok: false, error: `nothing was filed — ${sentence(w)} Ticket t3 was not assigned. Nothing was changed.` });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
    assert.strictEqual(w.work.checks, 2);

    assert.deepStrictEqual(await act('assign', { id: 't2', assignee: PEER }), { ok: true, delivered: false });
    assert.strictEqual(w.f.one('t2').assignee, PEER);
    assert.strictEqual(w.work.checks, 2);
    assert.deepStrictEqual(asked, [['t2', HAND, 'assign', 'mode'], ['t3', HAND, 'assign', 'mode'], ['t2', PEER, 'assign', null]]);
  } finally { viewer._internals.setClodexHomeForTest(null); }
});
