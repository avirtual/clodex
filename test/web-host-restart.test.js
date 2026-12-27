'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');

const silentLog = { info() {}, warn() {}, error() {} };
const ARMED_AT = Date.UTC(2026, 11, 27, 14, 20);
const BUSY_SEAT = { name: 'a', agentType: 'claude', activityState: 'thinking' };
const IDLE_SEAT = { name: 'b', agentType: 'claude', activityState: 'idle' };
const PENDING = {
  phase: 'waiting', armedAt: ARMED_AT, at: ARMED_AT + 90_000, requesters: ['lead'],
  blockers: [{ type: 'seat', name: 'a', team: 'red', since: ARMED_AT }],
};
const CHANGED = 'The pending restart changed before you answered, so nothing was done. Choose Restart Clodex… to see where it stands.';

async function mkPage({ pending = null, sessions = [], jobs = [], engine = {} } = {}) {
  const st = { pending, did: [], frames: [], settled: null };
  const host = createWebHost({
    engine: {
      stores: {},
      manager: {
        registerWindow: () => {}, unregisterWindow: () => {}, listForWorkspace: () => [],
        sessions: new Map(sessions.map((s) => [s.name, s])),
      },
      suiteRestartJobs: () => jobs,
      restartUnavailable: () => null,
      restartClodex: () => { st.did.push(['restart']); },
      ...engine,
    },
    log: silentLog, port: 0, host: '127.0.0.1', userDataPath: os.tmpdir(), registerHandlers: () => {},
    restartWaiter: {
      isArmed: () => st.pending !== null,
      state: () => st.pending,
      arm: (...a) => { st.did.push(['arm', ...a]); return true; },
      disarm: (...a) => { st.did.push(['disarm', ...a]); st.pending = null; },
    },
  });
  const run = host._handlers.get('app:restart');
  assert.ok(run, 'ENTER: web-host registers app:restart');
  host._handlers.set('app:restart', (...a) => { st.settled = Promise.resolve(run(...a)); return st.settled; });
  if (!host._server.listening) await new Promise((r) => host._server.once('listening', r));

  const ws = new WebSocket(`ws://127.0.0.1:${host._server.address().port}`);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const f = JSON.parse(raw);
    if (f.t === 'event') return;
    st.frames.push(f.t);
    if (waiters.length) waiters.shift()(f); else queue.push(f);
  });
  st.next = async (t) => {
    const f = queue.length ? queue.shift() : await new Promise((res) => waiters.push(res));
    assert.strictEqual(f.t, t, `the page got ${JSON.stringify(f)}`);
    return f;
  };
  st.send = (f) => ws.send(JSON.stringify(f));
  st.leave = () => ws.close();
  st.close = () => { ws.terminate(); host.close(); };
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  st.send({ t: 'hello', workspaceId: 'default' });
  await st.next('welcome');
  st.send({ t: 'invoke', id: 1, channel: 'app:restart', args: [] });
  return st;
}

const PLAIN_QUESTION = {
  type: 'question', buttons: ['Restart', 'Cancel'], defaultId: 0, cancelId: 1,
  message: 'Restart Clodex?', detail: '1 idle session will be restored after the restart.',
};
const BUSY_QUESTION = {
  type: 'question', buttons: ['Restart When Idle', 'Restart Now', 'Cancel'], defaultId: 0, cancelId: 2,
  message: 'Restart Clodex?',
  detail: '1 session is mid-turn. Restart When Idle waits until work settles; Restart Now interrupts.',
};
const PENDING_QUESTION = {
  type: 'question', buttons: ['Restart Now', 'Cancel Pending Restart', 'Keep Waiting'], defaultId: 2, cancelId: 2,
  message: 'A restart is already pending.',
  detail: 'Restart waiting since 14:20Z, asked by lead; waiting on: a (team red, busy 1m).\n'
    + 'Clodex will restart once every session and the keyboard are idle. Restart now anyway, cancel the pending restart, or keep waiting?',
};

const ANSWERS = [
  { name: 'idle node, Restart', on: { sessions: [IDLE_SEAT] }, asks: PLAIN_QUESTION, answer: 0, did: [['restart']] },
  { name: 'busy node, Restart When Idle', on: { sessions: [BUSY_SEAT] }, asks: BUSY_QUESTION, answer: 0, did: [['arm']] },
  { name: 'busy node, Restart Now', on: { sessions: [BUSY_SEAT] }, asks: BUSY_QUESTION, answer: 1, did: [['restart']] },
  { name: 'pending, Restart Now', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 0, did: [['disarm'], ['restart']] },
  { name: 'pending, Cancel Pending Restart', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 1, did: [['disarm', { abandoned: true }]] },
  { name: 'pending, Keep Waiting', on: { pending: PENDING }, asks: PENDING_QUESTION, answer: 2, did: [] },
];
for (const c of ANSWERS) {
  test(`app:restart: ${c.name}`, async () => {
    const st = await mkPage(c.on);
    try {
      const ask = await st.next('dialog-show');
      assert.strictEqual(ask.kind, 'message');
      assert.deepStrictEqual(ask.opts, c.asks);
      assert.deepStrictEqual(st.did, [], 'nothing happens before the answer');
      st.send({ t: 'dialog-reply', dialogId: ask.dialogId, value: { response: c.answer } });
      assert.deepStrictEqual((await st.next('reply')).value, { ok: true });
      assert.deepStrictEqual(st.did, c.did);
    } finally { st.close(); }
  });
}

for (const [label, answer] of [['Restart Now', 0], ['Cancel Pending Restart', 1]]) {
  test(`app:restart: ${label} to a pending restart that was replaced does nothing and says so`, async () => {
    const st = await mkPage({ pending: PENDING });
    try {
      const ask = await st.next('dialog-show');
      assert.deepStrictEqual(ask.opts, PENDING_QUESTION);
      st.pending = { ...PENDING, armedAt: ARMED_AT + 60_000 };
      st.send({ t: 'dialog-reply', dialogId: ask.dialogId, value: { response: answer } });
      assert.deepStrictEqual((await st.next('reply')).value, { ok: false, error: CHANGED });
      assert.deepStrictEqual(st.did, []);
      assert.strictEqual(st.pending.armedAt, ARMED_AT + 60_000);
    } finally { st.close(); }
  });
}

const DISMISSED = [
  { name: 'the plain question', on: { sessions: [IDLE_SEAT] }, asks: PLAIN_QUESTION, cancelId: 1, pending: null },
  { name: 'the busy question', on: { sessions: [BUSY_SEAT] }, asks: BUSY_QUESTION, cancelId: 2, pending: null },
  { name: 'the pending question', on: { pending: PENDING }, asks: PENDING_QUESTION, cancelId: 2, pending: PENDING },
];
for (const c of DISMISSED) {
  test(`app:restart: a page that goes away on ${c.name} starts and cancels nothing`, async () => {
    const st = await mkPage(c.on);
    try {
      const ask = await st.next('dialog-show');
      assert.deepStrictEqual(ask.opts, c.asks);
      assert.strictEqual(ask.opts.cancelId, c.cancelId);
      st.leave();
      assert.deepStrictEqual(await st.settled, { ok: true });
      assert.deepStrictEqual(st.did, []);
      assert.strictEqual(st.pending, c.pending);
    } finally { st.close(); }
  });
}

test('app:restart: a node that cannot restart answers why before any question', async () => {
  const st = await mkPage({ pending: PENDING, sessions: [BUSY_SEAT], engine: { restartUnavailable: () => 'set CLODEX_SUPERVISED' } });
  try {
    assert.deepStrictEqual((await st.next('reply')).value, { ok: false, error: 'set CLODEX_SUPERVISED' });
    assert.deepStrictEqual(st.frames.filter((t) => t === 'dialog-show'), []);
    assert.deepStrictEqual(st.did, []);
  } finally { st.close(); }
});

test('app:restart: an engine with no restartUnavailable seam is asked, not refused', async () => {
  const st = await mkPage({ sessions: [IDLE_SEAT], engine: { restartUnavailable: undefined } });
  try {
    const ask = await st.next('dialog-show');
    assert.deepStrictEqual(ask.opts, PLAIN_QUESTION);
    st.send({ t: 'dialog-reply', dialogId: ask.dialogId, value: { response: 0 } });
    assert.deepStrictEqual((await st.next('reply')).value, { ok: true });
    assert.deepStrictEqual(st.did, [['restart']]);
  } finally { st.close(); }
});

const UNUSABLE = [
  ['no response', {}],
  ['a text response', { response: 'x' }],
  ['button -1', { response: -1 }],
  ['button 99', { response: 99 }],
];
for (const c of DISMISSED) {
  for (const [label, value] of UNUSABLE) {
    test(`app:restart: ${label} to ${c.name} starts and cancels nothing`, async () => {
      const st = await mkPage(c.on);
      try {
        const ask = await st.next('dialog-show');
        assert.deepStrictEqual(ask.opts, c.asks);
        st.send({ t: 'dialog-reply', dialogId: ask.dialogId, value });
        assert.deepStrictEqual((await st.next('reply')).value, { ok: true });
        assert.deepStrictEqual(st.did, []);
        assert.strictEqual(st.pending, c.pending);
      } finally { st.close(); }
    });
  }
}

const OTHER_BOXES = [
  { name: 'a cancelId', opts: { buttons: ['Delete', 'Keep', 'Later'], cancelId: 1 }, cancel: 1, last: 2 },
  { name: 'no cancelId', opts: { buttons: ['Delete', 'Later', 'Keep'] }, cancel: 2, last: 2 },
  { name: 'no buttons', opts: { message: 'Done.' }, cancel: 0, last: 0 },
];
for (const c of OTHER_BOXES) {
  test(`showMessageBox with ${c.name}: an unusable reply is the cancel button, a real one is kept`, async () => {
    const got = [];
    const host = createWebHost({
      engine: { stores: {}, manager: { registerWindow: () => {}, unregisterWindow: () => {}, listForWorkspace: () => [], sessions: new Map() } },
      log: silentLog, port: 0, host: '127.0.0.1', userDataPath: os.tmpdir(),
      registerHandlers: (deps) => { deps.handle('box', async () => deps.showMessageBox(c.opts)); },
    });
    if (!host._server.listening) await new Promise((r) => host._server.once('listening', r));
    const ws = new WebSocket(`ws://127.0.0.1:${host._server.address().port}`);
    ws.on('message', (raw) => {
      const f = JSON.parse(raw);
      if (f.t === 'welcome') ws.send(JSON.stringify({ t: 'invoke', id: 1, channel: 'box', args: [] }));
      if (f.t === 'dialog-show') ws.send(JSON.stringify({ t: 'dialog-reply', dialogId: f.dialogId, value: got.shift() }));
      if (f.t === 'reply') ws.emit('answered', f.value);
    });
    try {
      await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
      const answer = (value) => new Promise((res) => {
        got.push(value);
        ws.once('answered', res);
        ws.send(JSON.stringify(ws.greeted ? { t: 'invoke', id: 1, channel: 'box', args: [] } : { t: 'hello', workspaceId: 'default' }));
        ws.greeted = true;
      });
      for (const [label, value] of UNUSABLE) {
        assert.deepStrictEqual(await answer(value), { response: c.cancel }, label);
      }
      assert.deepStrictEqual(await answer({ response: 0 }), { response: 0 });
      assert.deepStrictEqual(await answer({ response: c.last }), { response: c.last });
    } finally { ws.terminate(); host.close(); }
  });
}
