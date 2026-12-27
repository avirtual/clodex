'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { askRestart } = require('../restart-waiter');
const { createHeadlessRestart } = require('../headless-restart');

const ARMED_AT = Date.UTC(2026, 11, 27, 14, 20);
const CHANGED = 'The pending restart changed before you answered, so nothing was done. Choose Restart Clodex… to see where it stands.';
const BUSY_SEAT = { name: 'a', agentType: 'claude', activityState: 'thinking' };
const IDLE_SEAT = { name: 'b', agentType: 'claude', activityState: 'idle' };
const PENDING = {
  phase: 'waiting', armedAt: ARMED_AT, at: ARMED_AT + 90_000, requesters: ['lead'],
  blockers: [{ type: 'seat', name: 'a', team: 'red', since: ARMED_AT }],
};

function rig({ pending = null, sessions = [], jobs = [], answer, whileOpen = () => {} } = {}) {
  const st = { pending, did: [], asked: [] };
  st.waiter = {
    isArmed: () => st.pending !== null,
    state: () => st.pending,
    arm: (...a) => { st.did.push(['arm', ...a]); return true; },
    disarm: (...a) => { st.did.push(['disarm', ...a]); st.pending = null; },
  };
  st.deps = {
    showMessageBox: async (...a) => { st.asked.push(a); whileOpen(st); return { response: answer }; },
    waiter: st.waiter,
    getSessions: () => sessions,
    suiteJobs: () => jobs,
    restartNow: (...a) => { st.did.push(['restart', ...a]); },
  };
  return st;
}

const PLAIN_QUESTION = {
  type: 'question',
  buttons: ['Restart', 'Cancel'],
  defaultId: 0,
  cancelId: 1,
  message: 'Restart Clodex?',
  detail: '1 idle session will be restored after the restart.',
};
const BUSY_QUESTION = {
  type: 'question',
  buttons: ['Restart When Idle', 'Restart Now', 'Cancel'],
  defaultId: 0,
  cancelId: 2,
  message: 'Restart Clodex?',
  detail: '1 session is mid-turn; 1 idle session will be restored cleanly. Restart When Idle waits until work settles; Restart Now interrupts.',
};
const PENDING_QUESTION = {
  type: 'question',
  buttons: ['Restart Now', 'Cancel Pending Restart', 'Keep Waiting'],
  defaultId: 2,
  cancelId: 2,
  message: 'A restart is already pending.',
  detail: 'Restart waiting since 14:20Z, asked by lead; waiting on: a (team red, busy 1m).\n'
    + 'Clodex will restart once every session and the keyboard are idle. Restart now anyway, cancel the pending restart, or keep waiting?',
};

const CASES = [
  { name: 'plain, Restart', on: { sessions: [IDLE_SEAT] }, asks: PLAIN_QUESTION, answer: 0, did: [['restart']] },
  { name: 'plain, Cancel', on: { sessions: [IDLE_SEAT] }, asks: PLAIN_QUESTION, answer: 1, did: [] },
  { name: 'busy, Restart When Idle', on: { sessions: [BUSY_SEAT, IDLE_SEAT] }, asks: BUSY_QUESTION, answer: 0, did: [['arm']] },
  { name: 'busy, Restart Now', on: { sessions: [BUSY_SEAT, IDLE_SEAT] }, asks: BUSY_QUESTION, answer: 1, did: [['restart']] },
  { name: 'busy, Cancel', on: { sessions: [BUSY_SEAT, IDLE_SEAT] }, asks: BUSY_QUESTION, answer: 2, did: [] },
  { name: 'pending, Restart Now', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 0, did: [['disarm'], ['restart']] },
  { name: 'pending, Cancel Pending Restart', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 1, did: [['disarm', { abandoned: true }]] },
  { name: 'pending, Keep Waiting', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 2, did: [] },
];

for (const c of CASES) {
  test(`askRestart: ${c.name}`, async () => {
    const st = rig({ ...c.on, answer: c.answer });
    assert.deepStrictEqual(await askRestart(st.deps), { ok: true });
    assert.deepStrictEqual(st.asked, [[c.asks]]);
    assert.deepStrictEqual(st.did, c.did);
  });
}

test('askRestart: no session at all, and suite jobs alone', async () => {
  const none = rig({ answer: 1 });
  await askRestart(none.deps);
  assert.deepStrictEqual(none.asked, [[{ ...PLAIN_QUESTION, detail: 'The app will quit and reopen.' }]]);

  const jobs = rig({ sessions: [IDLE_SEAT], jobs: [{ id: 'j1', team: 'alpha' }], answer: 2 });
  await askRestart(jobs.deps);
  assert.deepStrictEqual(jobs.asked, [[{
    ...BUSY_QUESTION,
    detail: '1 idle session will be restored cleanly.\n1 suite job this machine is running is in flight (alpha).\n'
      + 'Restart When Idle waits until work settles and the suite jobs finish; Restart Now interrupts and cuts the suite jobs.',
  }]]);
});

const CHANGES = [
  { how: 'was replaced', whileOpen: (st) => { st.pending = { ...PENDING, armedAt: ARMED_AT + 60_000 }; } },
  { how: 'is gone', whileOpen: (st) => { st.pending = null; } },
];
for (const { how, whileOpen } of CHANGES) {
  for (const [label, answer] of [['Restart Now', 0], ['Cancel Pending Restart', 1], ['Keep Waiting', 2]]) {
    test(`askRestart: the pending restart ${how} while the question was open, ${label} does nothing`, async () => {
      const st = rig({ pending: PENDING, answer, whileOpen });
      assert.deepStrictEqual(await askRestart(st.deps), { ok: false, error: CHANGED });
      assert.deepStrictEqual(st.asked, [[PENDING_QUESTION]]);
      assert.deepStrictEqual(st.did, []);
    });
  }
}

test('askRestart: a request that joins the same pending restart does not void the answer', async () => {
  const whileOpen = (st) => { st.pending = { ...PENDING, at: ARMED_AT + 120_000, requesters: ['lead', 'other'] }; };
  const st = rig({ pending: PENDING, answer: 1, whileOpen });
  assert.deepStrictEqual(await askRestart(st.deps), { ok: true });
  assert.deepStrictEqual(st.did, [['disarm', { abandoned: true }]]);
});

function desktopConfirm(st, { quitting = false } = {}) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const fn = /^async function confirmRestartClodex\(\) \{\n[\s\S]*?^\}\n/m.exec(src);
  assert.ok(fn, 'ENTER: main.js declares confirmRestartClodex');
  return new Function('askRestart', 'dialog', 'idleWaiter', 'manager', 'suiteRestartJobs', 'restartClodex', 'appQuitting',
    `${fn[0]}; return confirmRestartClodex;`)(askRestart, { showMessageBox: st.deps.showMessageBox }, st.waiter,
    { sessions: new Map(st.deps.getSessions().map((s) => [s.name, s])) }, st.deps.suiteJobs, st.deps.restartNow, quitting);
}

test('main.js: the desktop menu asks through Electron\'s dialog, with nothing added', async () => {
  for (const c of CASES) {
    const st = rig({ ...c.on, answer: c.answer });
    await desktopConfirm(st)();
    assert.deepStrictEqual(st.asked, [[c.asks]], c.name);
    assert.deepStrictEqual(st.did, c.did, c.name);
  }
});

test('main.js: a dropped answer is told in a box, unless the app is already quitting', async () => {
  const whileOpen = CHANGES[0].whileOpen;
  const st = rig({ pending: PENDING, answer: 1, whileOpen });
  await desktopConfirm(st)();
  assert.deepStrictEqual(st.asked, [[PENDING_QUESTION], [{ type: 'info', buttons: ['OK'], message: CHANGED }]]);
  assert.deepStrictEqual(st.did, []);

  const quitting = rig({ pending: PENDING, answer: 2, whileOpen });
  await desktopConfirm(quitting, { quitting: true })();
  assert.deepStrictEqual(quitting.asked, [[PENDING_QUESTION]]);
});

test('headless-main.js hands the web host the node\'s own waiter', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8');
  const call = src.slice(src.indexOf('webHost = createWebHost({'));
  const literal = /^ {6}restartWaiter: (\{[\s\S]*?^ {6}\}),$/m.exec(call);
  assert.ok(literal, 'ENTER: createWebHost is given restartWaiter');
  const exits = [];
  const hr = createHeadlessRestart({
    env: { CLODEX_SUPERVISED: '1' }, log: { info() {}, warn() {} }, getSessions: () => [], restart: () => exits.push(64),
    lastInputAt: () => 0, inFlightRuns: () => [], now: () => ARMED_AT, setTimer: () => 1, clearTimer: () => {},
  });
  const waiter = new Function('headlessRestart', `return ${literal[1]};`)(hr);
  assert.deepStrictEqual(Object.keys(waiter).sort(), ['arm', 'disarm', 'isArmed', 'state']);
  assert.strictEqual(waiter.isArmed(), false);
  assert.strictEqual(waiter.state(), null);
  waiter.arm();
  assert.strictEqual(hr.isArmed(), true);
  assert.strictEqual(waiter.isArmed(), true);
  assert.deepStrictEqual(waiter.state(), { phase: 'waiting', armedAt: ARMED_AT, at: ARMED_AT, requesters: [], blockers: [] });
  const told = [];
  hr.restartHostWhenIdle({ requester: 'lead', onAbandon: (why) => told.push(why) });
  waiter.disarm({ abandoned: true });
  assert.strictEqual(hr.isArmed(), false);
  assert.deepStrictEqual(told, ['cancelled']);
  assert.deepStrictEqual(exits, []);
});
