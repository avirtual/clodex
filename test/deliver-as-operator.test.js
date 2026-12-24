'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { mkPark } = require('./lib/session-fixtures');

const ROOT = path.join(__dirname, '..');

function rig(overrides = {}) {
  const note = { id: 'n1', from: 'alice', body: 'need a decision', createdAt: 0, readAt: null };
  const store = {
    list: () => [note],
    markReplied: () => ({ repliedAt: 1 }),
  };
  const r = mkPark({ getNotifications: () => store, ...overrides });
  r.m._sendToSession = () => {};
  return r;
}

function streamSeat(sent) {
  return {
    name: 'alice', agentType: 'claude', io: 'stream', activityState: 'thinking', streamBusy: true, createdAt: 1, outbox: [],
    streamCodec: { encodeUser: (text) => ({ text }) },
    stream: { pid: 1, send: (msg) => { sent.push(msg); return Promise.resolve(); } },
  };
}

test('deliverAsOperator writes the literal operator line to a terminal seat, byte-equal to replyToNote\'s head, and leaves the operator clock alone', () => {
  const { m, injected } = rig();
  m.sessions.set('alice', { name: 'alice', agentType: 'claude', activityState: 'idle' });
  m._lastOperatorInputAt = 0;
  assert.strictEqual(m.replyToNote('n1', 'ship it').ok, true);
  const stamped = m._lastOperatorInputAt;
  assert.ok(stamped > 0);
  const r = m.deliverAsOperator('alice', 'ship it', { ref: 'r-1' });
  assert.deepStrictEqual(r, { ok: true, io: 'pty', ref: 'r-1', status: 'delivered' });
  assert.strictEqual(m._lastOperatorInputAt, stamped);
  assert.strictEqual(injected.length, 2);
  assert.strictEqual(injected[1], '[agent:from user] ship it');
  assert.ok(injected[0].startsWith('[agent:from user] ship it\n> replying to your shout from '), injected[0]);
  assert.deepStrictEqual(Buffer.from(injected[0]).subarray(0, Buffer.byteLength(injected[1])), Buffer.from(injected[1]));
});

test('deliverAsOperator enqueues the literal operator line on a stream seat with the ref and origin operator', () => {
  const { m } = rig();
  const s = streamSeat([]);
  m.sessions.set('alice', s);
  m.replyToNote('n1', 'ship it');
  const r = m.deliverAsOperator('alice', 'ship it', { ref: 'r-2' });
  assert.deepStrictEqual(r, { ok: true, io: 'stream', ref: 'r-2', status: 'queued' });
  assert.strictEqual(s.outbox.length, 2);
  const item = s.outbox.find((q) => q.ref === 'r-2');
  assert.ok(item);
  assert.strictEqual(item.text, '[agent:from user] ship it');
  assert.strictEqual(item.origin, 'operator');
  const reply = s.outbox.find((q) => q !== item);
  assert.ok(reply.text.startsWith(item.text + '\n> replying to your shout from '), reply.text);
});

test('deliverAsOperator reports parked through onWrite for a terminal seat being typed in', () => {
  const { m, injected } = rig();
  const s = { name: 'alice', agentType: 'claude', activityState: 'idle', lastUserInputTs: Date.now() };
  m.sessions.set('alice', s);
  const seen = [];
  const r = m.deliverAsOperator('alice', 'ship it', { onWrite: (d) => seen.push(d) });
  clearTimeout(s._parkCapTimer);
  assert.deepStrictEqual(seen, ['parked']);
  assert.deepStrictEqual(r, { ok: true, io: 'pty', ref: null, status: 'queued' });
  assert.deepStrictEqual(injected, []);
});

test('deliverAsOperator refuses without delivering: unknown, gone, not-replyable, held and empty', () => {
  const assistantRecord = { getPersistence: () => ({ list: () => [], get: (n) => (n === 'alice' ? { class: 'assistant' } : null) }) };
  const rows = [
    { seat: { name: 'alice', agentType: 'claude', _assistant: true }, text: 'x', code: 'not-replyable' },
    { seat: { name: 'alice', agentType: 'claude' }, deps: assistantRecord, text: 'x', code: 'not-replyable' },
    { seat: null, text: 'x', code: 'unknown' },
    { seat: { name: 'alice', agentType: 'claude', _dead: true }, text: 'x', code: 'gone' },
    { seat: { name: 'alice', agentType: 'claude', clone: true }, text: 'x', code: 'gone' },
    { seat: { name: 'alice' }, text: 'x', code: 'gone' },
    { seat: { name: 'alice', agentType: 'claude', io: 'stream', stream: null }, text: 'x', code: 'gone' },
    { seat: { name: 'alice', agentType: 'claude', needsAttention: { kind: 'permission', ts: 1 } }, text: 'x', code: 'held' },
    { seat: { name: 'alice', agentType: 'claude' }, text: '  ', code: 'empty' },
  ];
  for (const row of rows) {
    const { m } = rig(row.deps);
    const calls = [];
    m._deliverMessage = (...a) => calls.push(a);
    if (row.seat) m.sessions.set('alice', row.seat);
    m._lastOperatorInputAt = 7;
    assert.deepStrictEqual(m.deliverAsOperator('alice', row.text), { ok: false, code: row.code });
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(m._lastOperatorInputAt, 7);
  }
});

test('deliverAsOperator passes the plan\'s exact _deliverMessage arguments and never a second copy', () => {
  const { m } = rig();
  m.sessions.set('alice', { name: 'alice', agentType: 'claude' });
  const calls = [];
  m._deliverMessage = (...a) => calls.push(a);
  m.deliverAsOperator('alice', 'ship it', { ref: 'r-3' });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(typeof calls[0][5], 'function');
  assert.deepStrictEqual([...calls[0].slice(0, 5), ...calls[0].slice(6)], ['alice', 'user', 'ship it', 'dm', '', null, null, null, 'r-3']);
});

test('_setAttention: the attention tap receives a stream seat\'s permission request and null when it clears', () => {
  mock.timers.enable({ apis: ['Date'], now: 1000 });
  try {
    const taps = [];
    const { m } = rig({ onAttention: (name, attn) => taps.push([name, attn]) });
    m._relayPermissionToLead = () => {};
    m.windowForSession = () => null;
    const s = streamSeat([]);
    m.sessions.set('alice', s);
    m._onStreamPermission(s, { id: 'p1', displayName: 'Bash', preview: 'ls' });
    m._cancelStreamPermission(s, 'p1');
    assert.deepStrictEqual(taps, [['alice', { kind: 'permission', ts: 1000, message: 'Bash: ls' }], ['alice', null]]);
  } finally {
    mock.timers.reset();
  }
});

test('deliverAsOperator is reachable from no module but session-manager.js, the Assistant act gate, the engine and the service that inject it, the remote wiring that serves operator-client acts and the terminal and evaluation script stubs', () => {
  const files = execFileSync('git', ['ls-files', '*.js'], { timeout: 30000, killSignal: 'SIGKILL', cwd: ROOT, encoding: 'utf-8' })
    .split('\n').filter((f) => f && !f.startsWith('test/'));
  assert.ok(files.includes('plugin-host-engine.js'));
  const hits = files.filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes('deliverAsOperator'));
  assert.deepStrictEqual(hits, ['engine.js', 'operator-assistant-acts.js', 'operator-assistant-service.js', 'remote-wiring.js', 'scripts/assistant-chat.js', 'scripts/assistant-eval-run.js', 'session-manager.js']);
});

test('the plugin host\'s dep key list is unchanged', () => {
  const src = fs.readFileSync(path.join(ROOT, 'plugin-host-engine.js'), 'utf8');
  const block = src.slice(src.indexOf('function createPluginHostEngine(deps) {'));
  const body = block.slice(block.indexOf('const {') + 'const {'.length, block.indexOf('} = deps;'));
  const keys = body.split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean)
    .flatMap((l) => l.split(',').map((k) => k.trim().split(/\s*=/)[0]))
    .filter((k) => /^[A-Za-z_$][\w$]*$/.test(k));
  assert.deepStrictEqual(keys, [
    'manager', 'getUiSettings', 'log', 'userDataPath', 'fs', 'path', 'gitWorktree',
    'libraryKinds', 'libraryPinKinds', 'libraryAddKinds', 'libraryEditKinds', 'libraryFireKinds',
    'telemetrySnapshot', 'getLoader', 'getPluginUpdates', 'refreshPluginUpdates', 'onPluginUpdated',
    'getPersistence', 'onPluginStateChanged', 'getNotifications', 'notifyOS', 'broadcast', 'electronChild',
    'onRowsChanged',
  ]);
});
