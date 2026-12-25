'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { RemoteServer } = require('../remote');
const {
  LISTEN_WAIT_MS, listenFailure, peerWireAsked, webAsked, awaitListeners,
  restoreRow, notRestoredRow, buildStartupReport, startupLine,
} = require('../headless-startup-report');

const wire = { name: 'peer wire', port: 7900, settled: Promise.resolve({ listening: true, port: 7900, refusing: false }) };
const web = (listened) => webAsked({ port: 8080, webHost: { listened }, error: null });
const inUse = Object.assign(new Error('listen EADDRINUSE: address already in use 10.1.2.3:8080'), { code: 'EADDRINUSE' });
const defaultRow = (restored, failed) => [{ workspace: 'default', restored, failed }];

async function report({ asked, restore, engine = {}, signals = true }) {
  return buildStartupReport({ engine, signals, listeners: await awaitListeners(asked), restore });
}

test('all up: the whole report and its line', async () => {
  const r = await report({ asked: [wire, web(Promise.resolve({ listening: true, port: 8080, refusing: false }))], restore: defaultRow(3, 0) });
  assert.deepStrictEqual(r, {
    engine: true,
    signals: true,
    listeners: [{ name: 'peer wire', port: 7900, listening: true }, { name: 'web', port: 8080, listening: true }],
    web: { listening: true },
    restore: [{ workspace: 'default', restored: 3, failed: 0 }],
    complete: true,
  });
  assert.strictEqual(startupLine(r), 'startup complete — peer wire on 7900, web on 8080, 3 sessions restored');
});

test('web port in use: the whole report and its line, which carries no bind address', async () => {
  const r = await report({ asked: [wire, web(Promise.resolve({ listening: false, error: inUse }))], restore: defaultRow(1, 0) });
  assert.deepStrictEqual(r, {
    engine: true,
    signals: true,
    listeners: [{ name: 'peer wire', port: 7900, listening: true }, { name: 'web', port: 8080, listening: false, reason: 'port already in use' }],
    web: { listening: false, reason: 'port already in use' },
    restore: [{ workspace: 'default', restored: 1, failed: 0 }],
    complete: false,
  });
  assert.strictEqual(startupLine(r), 'startup incomplete — peer wire on 7900, web not listening on 8080 (port already in use), 1 session restored');
});

test('a web page that answers 503 to everything makes the start incomplete', async () => {
  const r = await report({ asked: [web(Promise.resolve({ listening: true, port: 8080, refusing: true }))], restore: defaultRow(0, 0) });
  assert.deepStrictEqual(r.web, { listening: true, refusing: true });
  assert.deepStrictEqual(r.listeners, [{ name: 'web', port: 8080, listening: true, refusing: true }]);
  assert.strictEqual(startupLine(r), 'startup incomplete — web on 8080 answers 503 (no token on a non-loopback address), 0 sessions restored');
});

test('failed restores are counted and leave the start complete', async () => {
  const r = await report({ asked: [wire], restore: [{ workspace: 'default', restored: 2, failed: 1 }, { workspace: 'w2', restored: 1, failed: 0 }, notRestoredRow('w3', 'restore failed')] });
  assert.strictEqual(r.complete, true);
  assert.deepStrictEqual(r.restore, [
    { workspace: 'default', restored: 2, failed: 1 },
    { workspace: 'w2', restored: 1, failed: 0 },
    { workspace: 'w3', restored: 0, failed: 0, error: 'restore failed' },
  ]);
  assert.strictEqual(startupLine(r), 'startup complete — peer wire on 7900, 3 sessions restored (1 failed), 1 workspace not restored (restore failed)');
});

test('a listener that neither completes nor fails is reported as a timeout at the bound, and a late answer changes nothing', async () => {
  let fire = null;
  let answer = null;
  const waits = [];
  const late = new Promise((resolve) => { answer = resolve; });
  const pending = awaitListeners([web(late)], { setTimer: (fn, ms) => { fire = fn; waits.push(ms); return 1; }, clearTimer: () => {} });
  assert.deepStrictEqual(waits, [LISTEN_WAIT_MS]);
  fire();
  const listeners = await pending;
  answer({ listening: true, port: 8080, refusing: false });
  await late;
  const r = buildStartupReport({ engine: {}, signals: true, listeners, restore: defaultRow(0, 0) });
  assert.deepStrictEqual(r.web, { listening: false, reason: 'timeout' });
  assert.strictEqual(startupLine(r), 'startup incomplete — web not listening on 8080 (timeout), 0 sessions restored');
});

test('a listener that settles clears its bound', async () => {
  const cleared = [];
  await awaitListeners([wire], { setTimer: () => 'h1', clearTimer: (h) => cleared.push(h) });
  assert.deepStrictEqual(cleared, ['h1']);
});

test('no engine, no signal handlers and no listeners: each is said, and no web field is present', async () => {
  const r = await report({ asked: [null], restore: [], engine: null, signals: false });
  assert.deepStrictEqual(r, { engine: false, signals: false, listeners: [], restore: [], complete: false });
  assert.strictEqual(startupLine(r), 'startup incomplete — engine not up, signal handlers not installed, no listeners asked for, 0 sessions restored');
  for (const [engine, signals] of [[null, true], [{}, false]]) {
    assert.strictEqual(buildStartupReport({ engine, signals, listeners: [], restore: [] }).complete, false);
  }
});

test('restoreRow counts neither archived nor exited rows as restored', () => {
  const rows = [{ name: 'a' }, { name: 'b', failed: true }, { name: 'c', archived: true }, { name: 'd', exited: true }, { name: 'e' }];
  assert.deepStrictEqual(restoreRow('default', rows), { workspace: 'default', restored: 2, failed: 1 });
  assert.deepStrictEqual(restoreRow('w2', null), { workspace: 'w2', restored: 0, failed: 0 });
});

test('listenFailure: words for the known codes, never the error message', () => {
  const rows = [
    ['EADDRINUSE', 'port already in use'],
    ['EACCES', 'permission denied'],
    ['EADDRNOTAVAIL', 'address not available on this machine'],
    ['ENOTFOUND', 'address not found'],
    ['ERR_SOCKET_BAD_PORT', 'not a valid port'],
    ['EMFILE', 'could not listen: EMFILE'],
    ['http://u:p@h', 'could not listen'],
    [undefined, 'could not listen'],
  ];
  for (const [code, words] of rows) {
    assert.strictEqual(listenFailure(Object.assign(new Error('secret detail'), { code })), words);
  }
});

test('peer wire: off is not asked for, an unreadable token is a reason, a stopped or failed start is not listening', async () => {
  assert.strictEqual(peerWireAsked({ server: null, error: null, port: 7900 }), null);
  const server = (start, running) => ({ port: 7900, running, refusing: false, start });
  const rows = [
    [{ server: null, error: 'not serving: x', port: 7900 }, 'its token could not be read'],
    [{ server: server(() => Promise.resolve(), false), error: null, port: 7900 }, 'stopped before it was listening'],
    [{ server: server(() => Promise.reject(inUse), false), error: null, port: 7900 }, 'port already in use'],
  ];
  for (const [input, reason] of rows) {
    assert.deepStrictEqual(await awaitListeners([peerWireAsked(input)]), [{ name: 'peer wire', port: 7900, listening: false, reason }]);
  }
});

test('peer wire: a real server is waited for, and one with no token on a non-loopback address is refusing', async (t) => {
  const rows = [
    [{ host: '127.0.0.1' }, false],
    [{ host: '0.0.0.0' }, true],
    [{ host: '0.0.0.0', token: 'tok' }, false],
    [{ host: '0.0.0.0', insecure: true }, false],
    [{ host: '0.0.0.0', suiteToken: 'suite' }, false],
  ];
  for (const [opts, refusing] of rows) assert.strictEqual(new RemoteServer({ port: 0, ...opts }).refusing, refusing, JSON.stringify(opts));
  const server = new RemoteServer({ port: 0, host: '127.0.0.1' });
  t.after(() => server.stop());
  server.start();
  const [row] = await awaitListeners([peerWireAsked({ server, error: null, port: 0 })]);
  assert.ok(row.port > 0, 'ENTER: the bound port, not the asked-for 0');
  assert.deepStrictEqual(row, { name: 'peer wire', port: server.port, listening: true });
});

test('web page: a host that could not be constructed is not listening, with the reason', async () => {
  const error = Object.assign(new RangeError('options.port should be >= 0 and < 65536'), { code: 'ERR_SOCKET_BAD_PORT' });
  assert.deepStrictEqual(await awaitListeners([webAsked({ port: 99999, webHost: null, error })]),
    [{ name: 'web', port: 99999, listening: false, reason: 'not a valid port' }]);
});
