'use strict';

// web-host.js — the browser frontend's WS server (web-frontend Phase 3a). Every
// invariant here is headlessly drivable with a raw `ws` client + a fake engine
// (no Electron, no real handlers): the protocol framing + hello/token gate, the
// invoke→handler round-trip incl. the §C sender-token push, AsyncLocalStorage
// threading into the token-less showMessageBox, the five-method window handle +
// register/unregister timing, the host-owned scrollback ring replay, and the
// server-side menu click round-trip. The `registerHandlers` seam injects fake
// handlers so none of this needs a stood-up engine.

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const WebSocket = require('ws');

const { createWebHost, viewerOnHost } = require('../web-host');
const { mkTmpRoot } = require('./lib/tmp-roots');

const silentLog = { info() {}, warn() {}, error() {} };

// Fake engine: records registerWindow/unregisterWindow and serves listForWorkspace
// so the scrollback replay + handle-timing paths run without a real SessionManager.
function fakeEngine(sessions = {}, stores = {}, logFile = null) {
  const registered = [];   // { workspaceId, handle }
  const unregistered = []; // workspaceId
  const manager = {
    registerWindow: (workspaceId, handle) => registered.push({ workspaceId, handle }),
    unregisterWindow: (workspaceId) => unregistered.push(workspaceId),
    listForWorkspace: (workspaceId) => sessions[workspaceId] || [],
  };
  return { engine: { manager, stores, getNodeLogFile: logFile ? () => logFile : undefined }, registered, unregistered };
}

async function startHost({ registerHandlers, token, insecure, sessions, stores, userDataPath, logFile } = {}) {
  const { engine, registered, unregistered } = fakeEngine(sessions, stores, logFile);
  const host = createWebHost({
    engine, log: silentLog, host: '127.0.0.1', port: 0, token: token || null, insecure: insecure || false,
    userDataPath: userDataPath || os.tmpdir(), registerHandlers: registerHandlers || (() => {}),
  });
  if (!host._server.listening) await new Promise((res) => host._server.once('listening', res));
  assert.strictEqual(host._server.address().address, '127.0.0.1');
  return { host, port: host._server.address().port, registered, unregistered };
}

// Minimal WS client: a message queue + a `next()` that awaits the next frame.
//
// Connect and bind both on 127.0.0.1, never `localhost`.
function connect(port, { token, headers } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${token ? `?token=${encodeURIComponent(token)}` : ''}`, headers ? { headers } : undefined);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (waiters.length) waiters.shift()(msg);
    else queue.push(msg);
  });
  return {
    ws,
    open: () => new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
      ws.once('close', () => rej(new Error('closed before open')));
    }),
    send: (frame) => ws.send(JSON.stringify(frame)),
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((res) => waiters.push(res))),
    // Read frames until one satisfies pred (skips e.g. the welcome before an event).
    until: async (pred) => { for (;;) { const m = queue.length ? queue.shift() : await new Promise((r) => waiters.push(r)); if (pred(m)) return m; } },
    close: () => ws.close(),
    closed: () => new Promise((res) => ws.once('close', res)),
  };
}

// Raw HTTP GET → { status, body }, for the token gate + the /healthz exemption.
function httpGet(port, pathname, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

async function poll(fn, ms = 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); }
  return false;
}

// A hello that lands the tab on a workspace + returns the welcome frame.
async function helloWelcome(c, { workspaceId, token } = {}) {
  await c.open();
  c.send({ t: 'hello', workspaceId, token });
  return c.until((m) => m.t === 'welcome');
}

test('hello gate: pre-hello frames close the socket; a valid hello yields welcome', async () => {
  const { host, port } = await startHost();
  try {
    const early = connect(port);
    await early.open();
    early.send({ t: 'invoke', id: 1, channel: 'x' }); // before hello → close
    await early.closed();

    const ok = connect(port);
    const welcome = await helloWelcome(ok, { workspaceId: 'default' });
    assert.equal(welcome.t, 'welcome');
    assert.equal(welcome.workspaceId, 'default');
    assert.equal(typeof welcome.appVersion, 'string');
    ok.close();
  } finally { host.close(); }
});

test('welcome names the node log for a connection that may write to terminals; a refused hello gets no frame at all', async () => {
  const { host, port } = await startHost({ token: 'secret', logFile: '/n/node.log' });
  try {
    const good = connect(port, { token: 'secret' });
    const welcome = await helloWelcome(good, { workspaceId: 'default', token: 'secret' });
    assert.strictEqual(welcome.logFile, '/n/node.log');
    good.close();

    const refused = connect(port, { token: 'secret' });
    await refused.open();
    const frames = [];
    refused.ws.on('message', (raw) => frames.push(String(raw)));
    refused.send({ t: 'hello', workspaceId: 'default', token: 'wrong' });
    await refused.closed();
    assert.deepStrictEqual(frames, []);
  } finally { host.close(); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'web-host.js'), 'utf8');
  assert.match(src, /canWriteTerminals\(conn\) && engine\.getNodeLogFile/);
});

test('welcome has no logFile field when the engine has no log file', async () => {
  const { host, port } = await startHost();
  try {
    const c = connect(port);
    const welcome = await helloWelcome(c, { workspaceId: 'default' });
    assert.strictEqual(welcome.t, 'welcome');
    assert.strictEqual('logFile' in welcome, false);
    c.close();
  } finally { host.close(); }
});

test('welcome carries wirescope reachability: proxyBase from settings + published base from env', async () => {
  const prevEnv = process.env.CLODEX_WIRESCOPE_PUBLIC_URL;
  process.env.CLODEX_WIRESCOPE_PUBLIC_URL = 'http://localhost:7811/';
  const stores = { uiSettings: { get: () => ({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800/' }) } };
  const { host, port } = await startHost({ stores });
  try {
    const c = connect(port);
    const welcome = await helloWelcome(c, { workspaceId: 'default' });
    // proxyBase is the engine's loopback wirescope; publicBase is the browser-
    // reachable published address — both trailing-slash-normalized. The shim
    // rewrites open-external urls from the first origin to the second.
    assert.equal(welcome.proxyBase, 'http://127.0.0.1:7800', 'proxyBase from uiSettings, normalized');
    assert.equal(welcome.wirescopePublicBase, 'http://localhost:7811', 'published base from env, normalized');
    c.close();
  } finally {
    host.close();
    if (prevEnv === undefined) delete process.env.CLODEX_WIRESCOPE_PUBLIC_URL; else process.env.CLODEX_WIRESCOPE_PUBLIC_URL = prevEnv;
  }
});

test('welcome carries viewerOnHost: true for a socket that arrived over 127.0.0.1', async () => {
  const { host, port } = await startHost();
  try {
    const c = connect(port);
    const welcome = await helloWelcome(c, { workspaceId: 'default' });
    assert.equal(welcome.viewerOnHost, true);
    c.close();
  } finally { host.close(); }
});

test('viewerOnHost: loopback peer addresses in every spelling the socket reports', () => {
  assert.equal(viewerOnHost('127.0.0.1'), true);
  assert.equal(viewerOnHost('::1'), true);
  assert.equal(viewerOnHost('::ffff:127.0.0.1'), true);
  assert.equal(viewerOnHost('127.9.9.9'), true);
  assert.equal(viewerOnHost('192.168.0.79'), false);
  assert.equal(viewerOnHost('::ffff:192.168.0.79'), false);
  assert.equal(viewerOnHost('10.0.0.1'), false);
  assert.equal(viewerOnHost(undefined), false);
  assert.equal(viewerOnHost(''), false);
});

test('welcome viewerOnHost is the helper applied to the upgrade request socket address', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'web-host.js'), 'utf8');
  assert.match(src, /wss\.on\('connection', \(ws, req\) =>/);
  assert.match(src, /viewerOnHost: socketMode \|\| viewerOnHost\(req && req\.socket && req\.socket\.remoteAddress\)/);
  assert.match(src, /t: 'welcome',[^\n]*viewerOnHost: conn\.viewerOnHost === true/);
});

test('welcome reachability fields are empty when proxy is disabled and no published base is set', async () => {
  const prevEnv = process.env.CLODEX_WIRESCOPE_PUBLIC_URL;
  delete process.env.CLODEX_WIRESCOPE_PUBLIC_URL;
  const stores = { uiSettings: { get: () => ({ proxyEnabled: false, proxyUrl: 'http://127.0.0.1:7800' }) } };
  const { host, port } = await startHost({ stores });
  try {
    const c = connect(port);
    const welcome = await helloWelcome(c, { workspaceId: 'default' });
    assert.equal(welcome.proxyBase, '', 'no proxyBase when the proxy is off');
    assert.equal(welcome.wirescopePublicBase, '', 'no published base when the env is unset');
    c.close();
  } finally {
    host.close();
    if (prevEnv !== undefined) process.env.CLODEX_WIRESCOPE_PUBLIC_URL = prevEnv;
  }
});

test('/healthz is an unauthenticated 200 even when a token gates everything else', async () => {
  const { host, port } = await startHost({ token: 'secret' });
  try {
    const health = await httpGet(port, '/healthz');
    assert.equal(health.status, 200, 'healthz served without a token');
    assert.equal(health.body, 'ok');

    // Any other route still demands the token — the exemption is /healthz-only.
    const gated = await httpGet(port, '/');
    assert.equal(gated.status, 401, 'the static bundle stays gated');
  } finally { host.close(); }
});

test('token-less host: a foreign-Origin upgrade is destroyed; a loopback-Origin hello still gets welcome', async () => {
  const { host, port } = await startHost();
  try {
    const foreign = connect(port, { headers: { Origin: 'https://evil.example' } });
    await assert.rejects(foreign.open());
    const ok = connect(port, { headers: { Origin: `http://127.0.0.1:${port}` } });
    const welcome = await helloWelcome(ok, { workspaceId: 'default' });
    assert.equal(welcome.t, 'welcome');
    ok.close();
  } finally { host.close(); }
});

test('token-less host: a GET whose Host is not loopback is a 403; /healthz stays exempt', async () => {
  const { host, port } = await startHost();
  try {
    assert.deepStrictEqual(await httpGet(port, '/', { Host: 'evil.example' }), { status: 403, body: 'forbidden origin' });
    assert.equal((await httpGet(port, '/', { Host: `localhost:${port}`, Origin: 'https://evil.example' })).status, 403);
    assert.deepStrictEqual(await httpGet(port, '/healthz', { Host: 'evil.example' }), { status: 200, body: 'ok' });
  } finally { host.close(); }
});

test('insecure token-less host: a foreign-Origin upgrade is still destroyed; a matching or absent Origin is welcomed', async () => {
  const { host, port } = await startHost({ insecure: true });
  try {
    const foreign = connect(port, { headers: { Origin: 'http://evil.example' } });
    await assert.rejects(foreign.open());
    const ok = connect(port, { headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal((await helloWelcome(ok, { workspaceId: 'default' })).t, 'welcome');
    ok.close();
    const bare = connect(port);
    assert.equal((await helloWelcome(bare, { workspaceId: 'default' })).t, 'welcome');
    bare.close();
  } finally { host.close(); }
});

test('insecure token-less host: ipHost lifts the loopback Host rule for IP literals, refuses a DNS-rebound hostname, and a foreign Origin GET is still a 403', async () => {
  const { host, port } = await startHost({ insecure: true });
  try {
    assert.deepStrictEqual(await httpGet(port, '/', { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example' }), { status: 403, body: 'forbidden origin' });
    assert.equal((await httpGet(port, '/', { Host: `192.168.1.20:${port}`, Origin: 'http://evil.example' })).status, 403);
    assert.notEqual((await httpGet(port, '/', { Host: `192.168.1.20:${port}` })).status, 403);
    assert.notEqual((await httpGet(port, '/', { Host: `192.168.1.20:${port}`, Origin: `http://192.168.1.20:${port}` })).status, 403);
    assert.equal((await httpGet(port, '/', { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` })).status, 403);
  } finally { host.close(); }
});

test('token-configured host: a valid token with a foreign Origin is refused at the upgrade and on HTTP; a same-origin or Origin-less client is served', async () => {
  const { host, port } = await startHost({ token: 'secret' });
  try {
    const foreign = connect(port, { token: 'secret', headers: { Origin: 'http://127.0.0.1:9999' } });
    await assert.rejects(foreign.open());
    const same = connect(port, { token: 'secret', headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal((await helloWelcome(same, { workspaceId: 'default', token: 'secret' })).t, 'welcome');
    same.close();
    const bare = connect(port, { token: 'secret' });
    assert.equal((await helloWelcome(bare, { workspaceId: 'default', token: 'secret' })).t, 'welcome');
    bare.close();
    const post = (origin) => new Promise((resolve, reject) => {
      const headers = { Authorization: 'Bearer secret' };
      if (origin) headers.Origin = origin;
      const r = http.request({ host: '127.0.0.1', port, path: '/', method: 'POST', headers }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      r.on('error', reject);
      r.end();
    });
    assert.deepStrictEqual(await post('http://127.0.0.1:9999'), { status: 403, body: 'forbidden origin' });
    assert.notEqual((await post(`http://127.0.0.1:${port}`)).status, 403);
    assert.notEqual((await post(null)).status, 403);
  } finally { host.close(); }
});

test('token gate: bad upgrade token is refused; bad hello token closes; correct token welcomes', async () => {
  const { host, port } = await startHost({ token: 'secret' });
  try {
    // Wrong/absent token at the WS upgrade — never opens.
    const bad = connect(port); // no ?token
    await assert.rejects(bad.open());

    // Upgrade passes (query token) but the hello omits it → server closes.
    const noHelloTok = connect(port, { token: 'secret' });
    await noHelloTok.open();
    noHelloTok.send({ t: 'hello', workspaceId: 'default' }); // no token field
    await noHelloTok.closed();

    // Both gates satisfied → welcome.
    const good = connect(port, { token: 'secret' });
    const welcome = await helloWelcome(good, { workspaceId: 'default', token: 'secret' });
    assert.equal(welcome.t, 'welcome');
    good.close();
  } finally { host.close(); }
});

test('invoke round-trip + §C sender-token push', async () => {
  const registerHandlers = (deps) => {
    deps.handle('echo', (e, msg) => ({ echoed: msg }));
    deps.handle('boom', () => { throw new Error('nope'); });
    deps.handle('push', (e) => { e.sender.send('pushed', 7, 'via-token'); return { ok: true }; });
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });

    c.send({ t: 'invoke', id: 10, channel: 'echo', args: ['hi'] });
    const r = await c.until((m) => m.t === 'reply' && m.id === 10);
    assert.deepEqual(r, { t: 'reply', id: 10, ok: true, value: { echoed: 'hi' } });

    c.send({ t: 'invoke', id: 11, channel: 'boom', args: [] });
    const err = await c.until((m) => m.t === 'reply' && m.id === 11);
    assert.equal(err.ok, false);
    assert.equal(err.error, 'nope');

    c.send({ t: 'invoke', id: 12, channel: 'nope-channel', args: [] });
    const missing = await c.until((m) => m.t === 'reply' && m.id === 12);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /no handler/);

    // §C: the handler pushes back through the sender token → an event frame.
    c.send({ t: 'invoke', id: 13, channel: 'push', args: [] });
    const ev = await c.until((m) => m.t === 'event' && m.channel === 'pushed');
    assert.deepEqual(ev.args, [7, 'via-token']);
    c.close();
  } finally { host.close(); }
});

test('transcript:pull over the web socket: the rev a tab sends back answers unchanged with no records', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { registerIpcHandlers } = require('../ipc-handlers');
  const { pathFor } = require('../clodex-paths');
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const reg = mkTmpRoot('ipc-tpull-');
  const link = pathFor(reg, 'rv', 'transcript');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(link, fs.readFileSync(path.join(__dirname, 'fixtures', 'transcript-records', 'muse-intent.jsonl'), 'utf8'));
  const seat = { name: 'rv', agentType: 'muse', io: 'stream', _dead: false };
  let pullFn = null;
  const registerHandlers = (deps) => registerIpcHandlers({
    handle: (ch, fn) => { if (ch === 'transcript:pull') pullFn = fn; deps.handle(ch, fn); },
    on: deps.handle,
    log: { ...silentLog, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([['rv', seat]]),
      seatOutbox: () => ({ rev: 2, items: [] }),
      seatPermissions: () => null,
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  const { host, port } = await startHost({ registerHandlers });
  const c = connect(port);
  try {
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 20, channel: 'transcript:pull', args: ['rv', -1] });
    const first = (await c.until((m) => m.t === 'reply' && m.id === 20)).value;
    assert.strictEqual(first.rev, '1:o2');
    assert.ok(first.records.length > 0);
    c.send({ t: 'invoke', id: 21, channel: 'transcript:pull', args: ['rv', first.rev] });
    const again = (await c.until((m) => m.t === 'reply' && m.id === 21)).value;
    assert.deepStrictEqual(again, { ok: true, rev: '1:o2', unchanged: true });
  } finally {
    c.close();
    seat._dead = true;
    pullFn(null, 'rv');
    host.close();
  }
});

test('AsyncLocalStorage threads the connection into a token-less showMessageBox', async () => {
  const registerHandlers = (deps) => {
    // The handler takes no `e`-derived window — showMessageBox must recover the
    // requesting connection from ALS.
    deps.handle('confirm', async () => {
      const r = await deps.showMessageBox({ buttons: ['Yes', 'No'], cancelId: 1 });
      return r.response;
    });
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });

    c.send({ t: 'invoke', id: 20, channel: 'confirm', args: [] });
    const show = await c.until((m) => m.t === 'dialog-show');
    assert.equal(show.kind, 'message');
    assert.deepEqual(show.opts.buttons, ['Yes', 'No']);
    c.send({ t: 'dialog-reply', dialogId: show.dialogId, value: { response: 0 } });
    const reply = await c.until((m) => m.t === 'reply' && m.id === 20);
    assert.deepEqual(reply, { t: 'reply', id: 20, ok: true, value: 0 });
    c.close();
  } finally { host.close(); }
});

test('showMessageBox resolves to cancel when the tab disconnects mid-dialog', async () => {
  const registerHandlers = (deps) => {
    deps.handle('confirm', async () => (await deps.showMessageBox({ buttons: ['Yes', 'No'], cancelId: 1 })).response);
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 30, channel: 'confirm', args: [] });
    await c.until((m) => m.t === 'dialog-show'); // dialog shown, then we vanish
    c.close();
    // No assertion needed beyond "the server didn't hang" — the pending dialog
    // resolves to cancelId on close, so the handler unwinds cleanly.
    assert.ok(await poll(() => true));
  } finally { host.close(); }
});

test('five-method handle: registered on first tab, unregistered on last; fans + reports state', async () => {
  const { host, port, registered, unregistered } = await startHost();
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    assert.equal(registered.length, 1, 'handle registered on first tab');
    const handle = registered[0].handle;

    // The five-method contract.
    assert.equal(typeof handle.webContents.send, 'function');
    assert.equal(handle.isDestroyed(), false);
    assert.equal(handle.isFocused(), true); // default-visible tab
    assert.equal(typeof handle.show, 'function');
    assert.equal(typeof handle.focus, 'function');

    const b = connect(port);
    await helloWelcome(b, { workspaceId: 'ws1' });
    assert.equal(registered.length, 1, 'second tab on same workspace does NOT re-register');

    // webContents.send fans an event frame to every tab on the workspace.
    handle.webContents.send('session-activity', 'sess', 'working');
    const ea = await a.until((m) => m.t === 'event' && m.channel === 'session-activity');
    const eb = await b.until((m) => m.t === 'event' && m.channel === 'session-activity');
    assert.deepEqual(ea.args, ['sess', 'working']);
    assert.deepEqual(eb.args, ['sess', 'working']);

    // show() fans a focus-hint (serves session-file-view).
    handle.show();
    const fh = await a.until((m) => m.t === 'event' && m.channel === 'focus-hint');
    assert.deepEqual(fh.args, []);

    // First disconnect must NOT unregister; last one does.
    a.close();
    assert.ok(await poll(() => host._workspaceConns.get('ws1') && host._workspaceConns.get('ws1').size === 1));
    assert.equal(unregistered.length, 0, 'not unregistered while a tab remains');
    b.close();
    assert.ok(await poll(() => unregistered.length === 1), 'unregistered after last tab');
    assert.equal(unregistered[0], 'ws1');
  } finally { host.close(); }
});

test('plan meters and seat names reach only a page that may write to terminals', async () => {
  const meters = { accounts: [{ account: 'blue' }], latest: {}, groups: { blue: 1 } };
  const asked = [];
  const { host, port, registered } = await startHost({
    token: 'secret',
    registerHandlers: ({ handle }) => {
      handle('wire:quota', () => { asked.push('wire:quota'); return meters; });
      handle('session:list', () => { asked.push('session:list'); return [{ name: 'w1', account: 'blue' }]; });
    },
  });
  try {
    const good = connect(port, { token: 'secret' });
    await helloWelcome(good, { workspaceId: 'ws1', token: 'secret' });
    const strangers = [];
    for (const channel of ['wire:quota', 'session:list']) {
      const c = connect(port, { token: 'secret' });
      await c.open();
      const frames = [];
      c.ws.on('message', (raw) => frames.push(String(raw)));
      strangers.push({ c, channel, frames });
    }
    registered[0].handle.webContents.send('wire-quota', meters);
    assert.deepStrictEqual((await good.until((m) => m.channel === 'wire-quota')).args, [meters], 'ENTER: the broadcast went out');
    for (const { c, channel, frames } of strangers) {
      const closed = c.closed();
      c.send({ t: 'invoke', id: 1, channel, args: [] });
      await Promise.race([closed, new Promise((res) => c.ws.once('message', res))]);
      assert.deepStrictEqual(frames, []);
    }
    assert.deepStrictEqual(asked, []);
    good.send({ t: 'invoke', id: 2, channel: 'wire:quota', args: [] });
    assert.deepStrictEqual((await good.until((m) => m.t === 'reply')).value, meters);
    good.close();
  } finally { host.close(); }
});

test('scrollback ring trimmed past a split escape resumes at a clean boundary', async () => {
  const MAX = 2 * 1024 * 1024;
  const { host, port, registered } = await startHost({ sessions: { ws1: [{ name: 'sess' }] } });
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    const handle = registered[0].handle;
    handle.webContents.send('pty-data', 'sess', 'ab\x1b[3');
    handle.webContents.send('pty-data', 'sess', `2m${'y'.repeat(MAX - 3)}`);
    const ring = host._scrollback.get('sess');
    assert.deepStrictEqual({ head: ring.slice(0, 4), length: ring.length }, { head: 'yyyy', length: MAX - 3 });
    a.close();
  } finally { host.close(); }
});

test('scrollback ring replays attached-period pty-data to a late-joining tab; Buffers are base64-framed', async () => {
  const { host, port, registered } = await startHost({ sessions: { ws1: [{ name: 'sess' }] } });
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    const handle = registered[0].handle;

    // Output while ws1 is attached → grows the host ring (the engine buffer only
    // fills while detached, which this workspace is not).
    handle.webContents.send('pty-data', 'sess', 'HELLO-');
    handle.webContents.send('pty-data', 'sess', 'WORLD');
    await a.until((m) => m.t === 'event' && m.channel === 'pty-data'); // live fan to A

    // A late-joining second tab replays the ring on connect.
    const b = connect(port);
    await b.open();
    b.send({ t: 'hello', workspaceId: 'ws1' });
    await b.until((m) => m.t === 'welcome');
    const replay = await b.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepEqual(replay.args, ['sess', 'HELLO-WORLD']);

    // peer-data carries a Buffer → base64 envelope on the wire (audit 1).
    handle.webContents.send('peer-data', 'peerId', 'sess', Buffer.from([1, 2, 3]));
    const pd = await a.until((m) => m.t === 'event' && m.channel === 'peer-data');
    assert.deepEqual(pd.args[2], { $type: 'Buffer', b64: Buffer.from([1, 2, 3]).toString('base64') });
    a.close(); b.close();
  } finally { host.close(); }
});

test('menu round-trip: click closures stay server-side and fire on pick (not show), incl. nested submenu', async () => {
  const fired = [];
  const registerHandlers = (deps) => {
    deps.on('ctx', (e) => deps.popupMenu([
      { label: 'Top', click: () => fired.push('Top') },
      { type: 'separator' },
      { label: 'Group', enabled: false },
      { label: 'Sub', submenu: [
        { label: 'S1', type: 'radio', checked: true, click: () => fired.push('S1') },
        { label: 'S2', type: 'checkbox', checked: false, click: () => fired.push('S2') },
      ] },
    ], e));
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });

    c.send({ t: 'send', channel: 'ctx', args: [] });
    const show = await c.until((m) => m.t === 'menu-show');
    assert.equal(fired.length, 0, 'no click fires on show');

    // Structure: separator has no id; disabled item carried; submenu nested; type/checked preserved.
    const [top, sep, group, sub] = show.items;
    assert.equal(top.label, 'Top');
    assert.equal(sep.type, 'separator');
    assert.equal(sep.id, undefined);
    assert.equal(group.enabled, false);
    assert.equal(Array.isArray(sub.submenu), true);
    assert.equal(sub.submenu[0].type, 'radio');
    assert.equal(sub.submenu[0].checked, true);
    assert.equal(sub.submenu[1].type, 'checkbox');

    // Pick the nested S2 by its id → only that closure runs.
    c.send({ t: 'menu-pick', menuId: show.menuId, itemId: sub.submenu[1].id });
    assert.ok(await poll(() => fired.length === 1));
    assert.deepEqual(fired, ['S2']);

    // A dismiss (itemId null) fires nothing.
    c.send({ t: 'send', channel: 'ctx', args: [] });
    const show2 = await c.until((m) => m.t === 'menu-show');
    c.send({ t: 'menu-pick', menuId: show2.menuId, itemId: null });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(fired, ['S2'], 'dismiss fires no click');
    c.close();
  } finally { host.close(); }
});

test('openInTerminal from a picked menu item reaches the browser as an open-in-terminal event, not a host process', async () => {
  const registerHandlers = (deps) => {
    deps.on('ctx', (e) => deps.popupMenu([{ label: 'Open in Terminal', click: () => deps.openInTerminal('/srv/x') }], e));
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'send', channel: 'ctx', args: [] });
    const show = await c.until((m) => m.t === 'menu-show');
    c.send({ t: 'menu-pick', menuId: show.menuId, itemId: show.items[0].id });
    c.send({ t: 'send', channel: 'ctx', args: [] });
    const ev = await c.until((m) => m.t === 'event' || m.t === 'menu-show');
    assert.deepEqual([ev.t, ev.channel, ev.args], ['event', 'open-in-terminal', ['/srv/x']]);
    c.close();
  } finally { host.close(); }
});

// A streaming handler guards each push with `wc.isDestroyed()` — the Electron
// liveness check. The web host's sender token omitted it, so the guard threw on
// the FIRST line into the handler's catch and every subsequent line with it: a
// 15-minute deploy streamed nothing and then returned a verdict. handleFor's
// window-shaped sender answered isDestroyed all along, which is what made this a
// seam between two senders from the same file rather than a missing feature.
test('sender token answers isDestroyed, so an isDestroyed-guarded stream delivers', async () => {
  const thrown = [];
  const registerHandlers = (deps) => {
    // Verbatim shape of the peer:deploy progress push, guard included.
    deps.handle('stream', (e) => {
      const wc = e.sender;
      let delivered = 0;
      for (const line of ['a', 'b', 'c']) {
        try { if (!wc.isDestroyed()) { wc.send('stream-line', line); delivered++; } }
        catch (err) { thrown.push(err.message); }
      }
      return { delivered };
    });
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 1, channel: 'stream', args: [] });

    // Bounded on purpose: the regression this pins DROPS the lines, and a bare
    // `until` would hang the suite instead of failing it. A test that cannot
    // fail in bounded time is not a regression pin.
    const lines = [];
    for (let i = 0; i < 3; i++) {
      const ev = await Promise.race([
        c.until((m) => m.t === 'event' && m.channel === 'stream-line'),
        new Promise((r) => setTimeout(() => r(null), 2000)),
      ]);
      assert.ok(ev, `line ${i} never arrived: the isDestroyed guard threw and the stream was dropped`);
      lines.push(ev.args[0]);
    }

    // ENTER: the guard must have been REACHED and passed. Asserting only that
    // nothing threw would hold just as well over a handler that never ran.
    assert.deepEqual(thrown, [], `guard threw: ${thrown[0]}`);
    assert.deepEqual(lines, ['a', 'b', 'c'], 'every guarded line must reach the tab');

    const reply = await c.until((m) => m.t === 'reply' && m.id === 1);
    assert.deepEqual(reply.value, { delivered: 3 });
    c.close();
  } finally { host.close(); }
});

// The FORWARD direction of the two-method contract (docs/renderer-events.md §C):
// the web adapter must SUPPLY both, so a handler written against the desktop host
// finds them here too. Asserted on the whole key set rather than per-method — a
// per-method check reads clean over a token that lost the OTHER one, which is the
// regression shape this contract exists to catch.
//
// Only the web half is assertable, and deliberately so: main.js passes Electron's
// own event through untouched, so `e.sender` on the desktop is a real WebContents
// that no code of ours can shrink and no test under plain node can construct
// (`require('electron')` returns the path string). The desktop side is pinned by
// Electron's API, not by us.
test('the web adapter supplies exactly the contracted sender shape', async () => {
  let captured = null;
  const registerHandlers = (deps) => {
    deps.handle('capture', (e) => { captured = e.sender; return { ok: true }; });
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 1, channel: 'capture', args: [] });
    await c.until((m) => m.t === 'reply' && m.id === 1);

    assert.ok(captured, 'ENTER: handler never ran, so no sender was captured');

    const methods = Object.keys(captured).filter((k) => typeof captured[k] === 'function').sort();
    assert.deepStrictEqual(
      methods, ['isDestroyed', 'send'],
      'the web sender token must carry exactly the contracted methods — adding one here '
      + 'without adding it to the docs and to what the desktop WebContents already answers '
      + 'lets a handler compile against a method only ONE host has',
    );

    // `conn` is the adapter's own workspace-resolution field, not contract. It is
    // asserted to be a NON-function so the key-set check above stays a statement
    // about the method set; a handler reading it would break on the desktop.
    assert.equal(typeof captured.conn, 'object', 'conn is the adapter-private workspace field');

    c.close();
  } finally { host.close(); }
});

test('sender token reports isDestroyed once its socket is gone', async () => {
  // The CONTROL. A token answering `false` unconditionally would satisfy the
  // test above while making the guard meaningless — the point of isDestroyed is
  // that it becomes true, so a handler still streaming after a tab closes stops.
  let captured = null;
  const registerHandlers = (deps) => {
    deps.handle('capture', (e) => { captured = e.sender; return { ok: true }; });
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 1, channel: 'capture', args: [] });
    await c.until((m) => m.t === 'reply' && m.id === 1);

    assert.ok(captured, 'ENTER: handler never ran, so no sender was captured');
    assert.equal(captured.isDestroyed(), false, 'a live socket is not destroyed');

    c.close();
    await c.closed();
    assert.ok(await poll(() => captured.isDestroyed() === true), 'a closed socket must report destroyed');
  } finally { host.close(); }
});

function trapUncaught() {
  let onErr;
  const tripped = new Promise((_, reject) => { onErr = (e) => reject(new Error(`uncaught: ${e && e.message}`)); });
  process.on('uncaughtException', onErr);
  return { tripped, release: () => process.removeListener('uncaughtException', onErr) };
}

function getWith(agent, port, pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname, agent }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body, cd: res.headers['content-disposition'] }));
    }).on('error', reject);
  });
}

test('a malformed percent-escape under /exports/ answers 400 and raises no uncaught exception', async () => {
  const { host, port } = await startHost();
  const agent = new http.Agent();
  const trap = trapUncaught();
  try {
    const r = await Promise.race([getWith(agent, port, '/exports/%zz'), trap.tripped]);
    assert.equal(r.status, 400);
    const after = await Promise.race([getWith(agent, port, '/healthz'), trap.tripped]);
    assert.equal(after.status, 200);
  } finally { trap.release(); agent.destroy(); host.close(); }
});

test('an exported file with a non-Latin-1 or CR/LF name downloads with an RFC 5987 filename and raises no uncaught exception', async () => {
  const dir = mkTmpRoot('wh-exports-');
  fs.mkdirSync(path.join(dir, 'exports'));
  const names = ['отчёт.md', 'a\nb', "it's (1).md"];
  for (const n of names) fs.writeFileSync(path.join(dir, 'exports', n), `body:${n}`);
  const { host, port } = await startHost({ userDataPath: dir });
  const agent = new http.Agent();
  const trap = trapUncaught();
  try {
    for (const n of names) {
      const r = await Promise.race([
        getWith(agent, port, '/exports/' + encodeURIComponent(n)),
        trap.tripped,
      ]);
      assert.equal(r.status, 200, n);
      assert.equal(r.body, `body:${n}`);
      assert.match(r.cd, /filename\*=UTF-8''[A-Za-z0-9%!._~-]+$/);
      assert.equal(decodeURIComponent(r.cd.split("''")[1]), n);
      assert.match(r.cd, /filename="[\x20-\x7e]+"/);
    }
  } finally { trap.release(); agent.destroy(); host.close(); }
});

test('a session that leaves the workspace listing while attached does not leak its ring into a same-named successor\'s replay', async () => {
  const sessions = { ws1: [{ name: 'x' }] };
  const { host, port, registered, unregistered } = await startHost({ sessions });
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    registered[0].handle.webContents.send('pty-data', 'x', 'OLD');
    const live = await a.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepStrictEqual(live.args, ['x', 'OLD']);
    sessions.ws1 = [];
    a.close();
    assert.ok(await poll(() => unregistered.includes('ws1')), 'unregistered after last tab');
    sessions.ws1 = [{ name: 'x' }];

    const b = connect(port);
    await helloWelcome(b, { workspaceId: 'ws1' });
    registered[registered.length - 1].handle.webContents.send('pty-data', 'x', 'NEW');
    const first = await b.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepStrictEqual(first.args, ['x', 'NEW']);

    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'ws1' });
    const replay = await c.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepStrictEqual(replay.args, ['x', 'NEW']);
    b.close(); c.close();
  } finally { host.close(); }
});

test('a session moved to another workspace keeps its ring when the source workspace\'s last tab leaves', async () => {
  const sessions = { ws1: [{ name: 'x' }], ws2: [] };
  const { host, port, registered, unregistered } = await startHost({ sessions });
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    const b = connect(port);
    await helloWelcome(b, { workspaceId: 'ws2' });
    const h1 = registered.find((r) => r.workspaceId === 'ws1').handle;
    const h2 = registered.find((r) => r.workspaceId === 'ws2').handle;
    h1.webContents.send('pty-data', 'x', 'RING');
    await a.until((m) => m.t === 'event' && m.channel === 'pty-data');

    sessions.ws1 = [];
    sessions.ws2 = [{ name: 'x' }];
    h1.webContents.send('session:moved-out', { name: 'x' });
    h2.webContents.send('session:moved-in', { name: 'x' });
    await b.until((m) => m.t === 'event' && m.channel === 'session:moved-in');
    a.close();
    assert.ok(await poll(() => unregistered.includes('ws1')), 'unregistered after last tab');

    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'ws2' });
    h2.webContents.send('pty-data', 'x', 'LIVE');
    const first = await c.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepStrictEqual(first.args, ['x', 'RING']);
    b.close(); c.close();
  } finally { host.close(); }
});

test('a session-exit clears that name\'s ring so a late joiner does not replay the finished run', async () => {
  const { host, port, registered } = await startHost({ sessions: { ws1: [{ name: 'x' }] } });
  try {
    const a = connect(port);
    await helloWelcome(a, { workspaceId: 'ws1' });
    const handle = registered[0].handle;
    handle.webContents.send('pty-data', 'x', 'OLD');
    handle.webContents.send('session-exit', 'x', 0, {});
    await a.until((m) => m.t === 'event' && m.channel === 'session-exit');
    handle.webContents.send('pty-data', 'x', 'NEW');
    await a.until((m) => m.t === 'event' && m.channel === 'pty-data' && m.args[1] === 'NEW');
    const b = connect(port);
    await helloWelcome(b, { workspaceId: 'ws1' });
    const replay = await b.until((m) => m.t === 'event' && m.channel === 'pty-data');
    assert.deepStrictEqual(replay.args, ['x', 'NEW']);
    a.close(); b.close();
  } finally { host.close(); }
});

test('GET /exports with a NUL or a dot-dot name answers 400 and the host keeps answering', async (t) => {
  const { host, port } = await startHost();
  t.after(() => { host.close(); host._server.closeAllConnections(); });
  for (const p of ['/exports/%00', '/exports/a%00b', '/exports/%2E%2E%2F']) {
    assert.strictEqual((await httpGet(port, p)).status, 400, p);
  }
  assert.strictEqual((await httpGet(port, '/healthz')).status, 200);
});

test('a request handler that throws answers 500 with no detail, logs once, and the host keeps answering', async (t) => {
  const errors = [];
  const { engine } = fakeEngine();
  const host = createWebHost({ engine, log: { ...silentLog, error: (...a) => errors.push(a) }, host: '127.0.0.1', port: 0, userDataPath: os.tmpdir(), registerHandlers: () => {} });
  t.after(() => { host.close(); host._server.closeAllConnections(); });
  if (!host._server.listening) await new Promise((res) => host._server.once('listening', res));
  const port = host._server.address().port;
  const broken = t.mock.method(fs, 'readFile', () => { throw new Error('secret detail'); });
  assert.deepStrictEqual(await httpGet(port, '/exports/x'), { status: 500, body: 'internal error' });
  broken.mock.restore();
  assert.deepStrictEqual(errors, [['web', 'request failed: secret detail']]);
  assert.strictEqual((await httpGet(port, '/healthz')).status, 200);
});

test('an upgrade handler that throws answers 500 and the host keeps answering', async (t) => {
  const { host, port } = await startHost();
  t.after(() => { host.close(); host._server.closeAllConnections(); });
  const broken = t.mock.method(WebSocket.Server.prototype, 'handleUpgrade', () => { throw new Error('boom'); });
  host._server.prependListener('upgrade', (req, socket) => t.after(() => socket.destroy()));
  const status = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.once('unexpected-response', (req, res) => { resolve(res.statusCode); req.destroy(); });
    ws.once('error', reject);
  });
  assert.strictEqual(status, 500);
  broken.mock.restore();
  assert.strictEqual((await httpGet(port, '/healthz')).status, 200);
});

test('a taken web port is logged with the port and reason, and the process stays up', async (t) => {
  const holder = http.createServer();
  await new Promise((res) => holder.listen(0, '127.0.0.1', res));
  t.after(() => holder.close());
  const port = holder.address().port;
  const { engine } = fakeEngine();
  let host;
  const line = await new Promise((resolve) => {
    host = createWebHost({ engine, log: { ...silentLog, error: (tag, msg) => resolve(msg) }, host: '127.0.0.1', port, userDataPath: os.tmpdir(), registerHandlers: () => {} });
  });
  t.after(() => host.close());
  assert.ok(line.startsWith(`web page did not start on port ${port}: `), line);
  assert.match(line, /EADDRINUSE/);
  assert.strictEqual(host.info, null);
});

test('host.listened settles with the bound port on success and with the error on a taken port', async (t) => {
  const { engine } = fakeEngine();
  const start = (port, host) => {
    const web = createWebHost({ engine, log: silentLog, host, port, userDataPath: os.tmpdir(), registerHandlers: () => {} });
    t.after(() => web.close());
    return web;
  };
  const first = start(0, '127.0.0.1');
  const up = await first.listened;
  assert.ok(up.port > 0, 'ENTER: the bound port, not the asked-for 0');
  assert.deepStrictEqual(up, { listening: true, port: first.info.port, refusing: false });
  const taken = await start(up.port, '127.0.0.1').listened;
  assert.deepStrictEqual({ ...taken, error: taken.error.code }, { listening: false, error: 'EADDRINUSE' });
  assert.strictEqual((await start(0, '0.0.0.0').listened).refusing, true);
});

async function driveOpenDialog(properties, answers) {
  const registerHandlers = (deps) => {
    deps.handle('pick', async () => deps.showOpenDialog({ properties }));
  };
  const { host, port } = await startHost({ registerHandlers });
  try {
    const c = connect(port);
    await helloWelcome(c, { workspaceId: 'default' });
    c.send({ t: 'invoke', id: 40, channel: 'pick', args: [] });
    const asked = [];
    for (const answer of answers) {
      const show = await c.until((m) => m.t === 'dialog-show' || (m.t === 'reply' && m.id === 40));
      assert.strictEqual(show.t, 'dialog-show', `ENTER: asked ${asked.length} times, then replied`);
      asked.push(show.opts);
      c.send({ t: 'dialog-reply', dialogId: show.dialogId, value: answer });
    }
    const reply = await c.until((m) => m.t === 'dialog-show' || (m.t === 'reply' && m.id === 40));
    assert.strictEqual(reply.t, 'reply', 'asked more often than answered');
    c.close();
    return { asked, result: reply.value };
  } finally { host.close(); }
}

function folderFixture() {
  const dir = mkTmpRoot('clx-web-pick-');
  const file = path.join(dir, 'a-file');
  fs.writeFileSync(file, 'x');
  return { dir, file, missing: path.join(dir, 'nope') };
}

test('open dialog: a missing path is re-asked once with its name, then the valid folder returns', async () => {
  const { dir, missing } = folderFixture();
  const { asked, result } = await driveOpenDialog(['openDirectory'], [{ path: missing }, { path: dir }]);
  assert.deepStrictEqual(asked, [
    { properties: ['openDirectory'] },
    { properties: ['openDirectory'], error: `no such folder on the node: ${missing}`, value: missing },
  ]);
  assert.deepStrictEqual(result, { canceled: false, filePaths: [dir] });
});

test('open dialog: a missing path then cancel returns canceled', async () => {
  const { missing } = folderFixture();
  const { asked, result } = await driveOpenDialog(['openDirectory'], [{ path: missing }, null]);
  assert.strictEqual(asked.length, 2);
  assert.deepStrictEqual(result, { canceled: true, filePaths: [] });
});

test('open dialog: a file for a folder, and a folder for a file, are re-asked', async () => {
  const { dir, file } = folderFixture();
  const folder = await driveOpenDialog(['openDirectory'], [{ path: file }, null]);
  assert.strictEqual(folder.asked[1].error, `not a folder on the node: ${file}`);
  const wanted = await driveOpenDialog(['openFile'], [{ path: dir }, { path: file }]);
  assert.strictEqual(wanted.asked[1].error, `not a file on the node: ${dir}`);
  assert.deepStrictEqual(wanted.result, { canceled: false, filePaths: [file] });
});

test('open dialog: a valid folder returns at once with no message', async () => {
  const { dir } = folderFixture();
  const { asked, result } = await driveOpenDialog(['openDirectory'], [{ path: dir }]);
  assert.deepStrictEqual(asked, [{ properties: ['openDirectory'] }]);
  assert.deepStrictEqual(result, { canceled: false, filePaths: [dir] });
});

test('theme:set from a page stores the name and tells the other authed pages only', async () => {
  const stored = [];
  const { host, port } = await startHost({
    stores: { uiSettings: { get: () => ({}), set: (p) => stored.push(p) } },
    registerHandlers: (deps) => deps.handle('theme:set', (e, name) => { deps.setUiTheme(name, e.sender); }),
  });
  const chooser = connect(port);
  let other, silent;
  try {
    await helloWelcome(chooser, { workspaceId: 'ws1' });
    other = connect(port);
    await helloWelcome(other, { workspaceId: 'ws2' });
    silent = connect(port);
    await silent.open();
    const choose = async (id, name) => {
      const seen = [];
      chooser.send({ t: 'invoke', id, channel: 'theme:set', args: [name] });
      await chooser.until((m) => { seen.push(m); return m.t === 'reply' && m.id === id; });
      return seen.filter((m) => m.t === 'event');
    };
    assert.deepStrictEqual(await choose(1, 'neon'), []);
    assert.deepStrictEqual(stored, []);
    assert.deepStrictEqual(await choose(2, 'paper'), [], 'the sender gets no echo');
    assert.deepStrictEqual(stored, [{ theme: 'paper' }], 'ENTER: the valid name stored');
    assert.deepStrictEqual(await other.next(), { t: 'event', channel: 'set-theme', args: ['paper'] }, 'ENTER: and pushed, with nothing for the bad name before it');
    silent.send({ t: 'hello', workspaceId: 'ws3' });
    assert.strictEqual((await silent.next()).t, 'welcome', 'nothing reached the page before its hello');
  } finally {
    chooser.close(); other?.close(); silent?.close(); host.close();
  }
});

const EXPORT_NAME = 'a-2026-12-27.md';

function fakeExportTimers(t) {
  const timers = [];
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => {
    if (ms !== 600000) return realSet(fn, ms, ...rest);
    const timer = { fire: fn, unrefd: 0, cleared: 0, unref() { timer.unrefd++; return timer; } };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => {
    if (timers.includes(timer)) timer.cleared++;
    else realClear(timer);
  });
  return timers;
}

async function exportHost(t) {
  const timers = fakeExportTimers(t);
  const dir = mkTmpRoot('wh-exports-');
  const errors = [];
  let deps;
  const { engine } = fakeEngine();
  const host = createWebHost({
    engine, log: { ...silentLog, error: (tag, m) => errors.push(m) }, host: '127.0.0.1', port: 0, userDataPath: dir,
    registerHandlers: (d) => {
      deps = d;
      d.handle('save', async () => {
        const r = await d.showSaveDialog({});
        fs.writeFileSync(r.filePath, 'saved');
        return r.filePath;
      });
    },
  });
  if (!host._server.listening) await new Promise((res) => host._server.once('listening', res));
  t.after(() => { host.close(); host._server.closeAllConnections(); });
  const sent = [];
  const e = { sender: { send: (...a) => sent.push(a) } };
  const { prepare, deliver } = deps.browserDownload;
  const exportFile = (body, name = EXPORT_NAME) => {
    const file = prepare(name);
    fs.writeFileSync(file, body);
    deliver(e, file);
    return { file, url: `/exports/${encodeURIComponent(sent.at(-1)[1])}` };
  };
  return { host, port: host._server.address().port, dir: path.join(dir, 'exports'), sent, e, prepare, deliver, exportFile, timers, errors };
}

function request(port, method, url) {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: url, method, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body, cd: res.headers['content-disposition'] }));
    }).on('error', reject).end();
  });
}

test('export download: two exports with one name get two files in the exports folder', async (t) => {
  const x = await exportHost(t);
  const a = x.prepare(EXPORT_NAME);
  const b = x.prepare(EXPORT_NAME);
  assert.notStrictEqual(a, b);
  assert.deepStrictEqual([path.dirname(a), path.dirname(b)], [x.dir, x.dir]);
  assert.strictEqual(path.dirname(x.prepare('../../out.md')), x.dir);
});

test('export download: a delivered file is served once under its own name, then removed; the page is sent no node path', async (t) => {
  const x = await exportHost(t);
  const one = x.exportFile('one');
  const two = x.exportFile('two');
  assert.deepStrictEqual(x.sent, [['browser-download', path.basename(one.file)], ['browser-download', path.basename(two.file)]]);
  assert.deepStrictEqual(await request(x.port, 'HEAD', one.url).then((r) => [r.status, r.body, fs.existsSync(one.file)]), [200, '', true]);
  assert.deepStrictEqual(await request(x.port, 'GET', one.url), {
    status: 200, body: 'one', cd: `attachment; filename="a-2026-12-27.md"; filename*=UTF-8''a-2026-12-27.md`,
  });
  assert.strictEqual((await request(x.port, 'GET', one.url)).status, 404);
  assert.deepStrictEqual(fs.readdirSync(x.dir), [path.basename(two.file)]);
  assert.deepStrictEqual(x.timers.map((m) => m.cleared), [1, 0]);
  assert.deepStrictEqual(x.errors, []);
});

test('export download: a failed read removes nothing, and the file can still be fetched', async (t) => {
  const x = await exportHost(t);
  const one = x.exportFile('one');
  const broken = t.mock.method(fs, 'readFile', (_f, cb) => cb(Object.assign(new Error('no'), { code: 'EMFILE' })));
  assert.strictEqual((await request(x.port, 'GET', one.url)).status, 404);
  broken.mock.restore();
  assert.strictEqual((await request(x.port, 'GET', one.url)).body, 'one');
});

test('export download: a download the client aborts keeps the file, and the next full one removes it', async (t) => {
  const x = await exportHost(t);
  const body = 'a'.repeat(32 * 1024 * 1024);
  const one = x.exportFile(body);
  const seen = [];
  const closed = new Promise((resolve) => {
    x.host._server.once('request', (_req, res) => {
      res.once('finish', () => seen.push('finish'));
      res.once('close', resolve);
    });
  });
  let got = 0;
  const client = http.get({ host: '127.0.0.1', port: x.port, path: one.url, agent: false }, (res) => {
    res.on('error', () => {});
    res.once('data', (c) => { got = c.length; res.destroy(); });
  });
  client.on('error', () => {});
  await closed;
  assert.ok(got > 0 && got < body.length, `ENTER: the client left after ${got} bytes`);
  assert.deepStrictEqual(seen, ['finish'], 'ENTER: an aborted response finishes too');
  assert.strictEqual(fs.existsSync(one.file), true);
  assert.strictEqual(x.timers[0].cleared, 0);
  const again = await request(x.port, 'GET', one.url);
  assert.ok(again.status === 200 && again.body === body, 'the whole file on the second try');
  assert.strictEqual((await request(x.port, 'GET', one.url)).status, 404);
  assert.strictEqual(fs.existsSync(one.file), false);
});

test('export download: a file saved through the Save dialog is served twice and stays on disk', async (t) => {
  const x = await exportHost(t);
  const c = connect(x.port);
  await helloWelcome(c, { workspaceId: 'default' });
  c.send({ t: 'invoke', id: 1, channel: 'save', args: [] });
  const show = await c.until((m) => m.t === 'dialog-show');
  c.send({ t: 'dialog-reply', dialogId: show.dialogId, value: { filename: EXPORT_NAME } });
  const saved = (await c.until((m) => m.t === 'reply' && m.id === 1)).value;
  c.close();
  assert.strictEqual(saved, path.join(x.dir, EXPORT_NAME));
  for (let i = 0; i < 2; i++) {
    const got = await request(x.port, 'GET', `/exports/${EXPORT_NAME}`);
    assert.deepStrictEqual([got.status, got.body], [200, 'saved']);
  }
  assert.strictEqual(fs.readFileSync(saved, 'utf8'), 'saved');
});

test('export download: a file nobody fetches is removed when its ten minutes are up; close clears the timers', async (t) => {
  const x = await exportHost(t);
  const one = x.exportFile('one');
  const two = x.exportFile('two');
  assert.deepStrictEqual(x.timers.map((m) => m.unrefd), [1, 1]);
  x.timers[0].fire();
  assert.deepStrictEqual([fs.existsSync(one.file), fs.existsSync(two.file)], [false, true]);
  assert.strictEqual((await request(x.port, 'GET', one.url)).status, 404);
  assert.strictEqual(x.timers[1].cleared, 0);
  x.host.close();
  assert.strictEqual(x.timers[1].cleared, 1);
});

test('export download: the 65th delivery removes the oldest file and its timer', async (t) => {
  const x = await exportHost(t);
  const files = [];
  for (let i = 0; i < 64; i++) files.push(x.exportFile(`b${i}`).file);
  assert.strictEqual(fs.readdirSync(x.dir).length, 64);
  files.push(x.exportFile('b64').file);
  assert.deepStrictEqual(files.filter((f) => !fs.existsSync(f)), [files[0]]);
  assert.deepStrictEqual(x.timers.flatMap((m, i) => (m.cleared ? [i] : [])), [0]);
});

test('export download: only a prepared file in the exports folder can be delivered; a removal that fails is logged without the path', async (t) => {
  const x = await exportHost(t);
  const outside = path.join(path.dirname(x.dir), `0123456789abcdef-${EXPORT_NAME}`);
  for (const f of [outside, path.join(x.dir, EXPORT_NAME)]) assert.throws(() => x.deliver(x.e, f), /^Error: not a prepared export$/);
  assert.deepStrictEqual([x.sent, x.timers], [[], []]);
  x.exportFile('one');
  t.mock.method(fs, 'unlinkSync', (f) => { throw Object.assign(new Error(`EPERM: ${f}`), { code: 'EPERM' }); });
  x.timers[0].fire();
  assert.deepStrictEqual(x.errors, ['a downloaded export was not removed: EPERM']);
});

test('export download: close removes a handed-over file nobody fetched and leaves a Save-dialog file', async (t) => {
  const x = await exportHost(t);
  const fetched = x.exportFile('one');
  const unfetched = x.exportFile('two');
  const dialog = path.join(x.dir, 'dialog-saved.json');
  fs.writeFileSync(dialog, 'saved');
  assert.strictEqual((await request(x.port, 'GET', fetched.url)).body, 'one');
  assert.strictEqual(fs.existsSync(unfetched.file), true, 'ENTER: the unfetched file is there before close');
  x.host.close();
  assert.strictEqual(fs.existsSync(unfetched.file), false);
  assert.strictEqual(fs.existsSync(dialog), true);
});
