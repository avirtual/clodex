'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const WebSocket = require('ws');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { until, turns } = require('./lib/poll');
const { hostRoots, backgroundRoots, launchHeadless, launchHeadlessBackground } = require('./helpers/host-launch');
const { MAX_SOCKET_PATH } = require('../web-socket-path');
const { createWebHost, viewerOnHost } = require('../web-host');
const { RemoteServer } = require('../remote');

function box(t, mode = 0o700) {
  let dir = mkTmpRoot('whs-');
  if (Buffer.byteLength(path.join(dir, 'priv', 'web.sock')) > MAX_SOCKET_PATH) {
    fs.rmdirSync(dir);
    dir = mkTmpRoot('whs-', '/tmp');
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parent = path.join(dir, 'priv');
  if (mode) { fs.mkdirSync(parent); fs.chmodSync(parent, mode); }
  return { dir, parent, sock: path.join(parent, 'web.sock') };
}

const kindOf = (p) => {
  try {
    const st = fs.lstatSync(p);
    return st.isSocket() ? 'socket' : st.isDirectory() ? 'folder' : 'other';
  } catch (e) { return e.code; }
};

async function freePort() {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address();
  await new Promise((resolve) => { srv.close(resolve); });
  return port;
}

function tcpAnswer(port) {
  return new Promise((resolve) => {
    const c = net.connect({ port, host: '127.0.0.1' });
    c.on('connect', () => { c.destroy(); resolve('connected'); });
    c.on('error', (e) => resolve(e.code));
  });
}

function spyListen(t) {
  const real = net.Server.prototype.listen;
  const calls = [];
  t.mock.method(net.Server.prototype, 'listen', function listen(...args) {
    if (this instanceof http.Server) calls.push(args.filter((a) => typeof a !== 'function'));
    return real.apply(this, args);
  });
  return calls;
}

function mkHost(t, opts) {
  const lines = [];
  const log = {};
  for (const level of ['info', 'warn', 'error']) log[level] = (_c, m) => lines.push([level, m]);
  const engine = { manager: { registerWindow() {}, unregisterWindow() {}, listForWorkspace: () => [] }, stores: {} };
  const host = createWebHost({ engine, log, token: null, userDataPath: '/nonexistent', registerHandlers: () => {}, ...opts });
  t.after(() => host.close());
  return { host, lines };
}

async function socketHost(t, sock, opts) {
  const port = await freePort();
  const listens = spyListen(t);
  const made = mkHost(t, { socket: sock, port, host: '0.0.0.0', ...opts });
  return { ...made, port, listens, answer: await made.host.listened };
}

function get(target, headers = {}, url = '/') {
  return new Promise((resolve, reject) => {
    http.get({ ...target, path: url, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

const wsUrl = (target, query = '') => (target.socketPath ? `ws+unix://${target.socketPath}:/${query}` : `ws://127.0.0.1:${target.port}/${query}`);

function upgrade(target, { headers, query } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl(target, query), { headers });
    ws.once('open', () => { ws.terminate(); resolve('open'); });
    ws.once('error', () => resolve('refused'));
  });
}

async function openPage(t, sock) {
  const ws = new WebSocket(wsUrl({ socketPath: sock }), { headers: { host: 'localhost:4100', origin: 'http://localhost:4100' } });
  t.after(() => ws.terminate());
  const frames = [];
  ws.on('message', (raw) => frames.push(JSON.parse(raw)));
  await once(ws, 'open');
  const next = async (type) => {
    assert.ok(await until(() => frames.some((f) => f.t === type)), `the page got a ${type} frame`);
    return frames.find((f) => f.t === type);
  };
  ws.send(JSON.stringify({ t: 'hello', workspaceId: 'default' }));
  return { ws, next, welcome: await next('welcome') };
}

test('socket mode: the page and the WebSocket answer over the socket file, nothing listens on a port, and close removes the file only', async (t) => {
  const { parent, sock } = box(t, null);
  const { host, lines, port, listens, answer } = await socketHost(t, sock);
  assert.deepStrictEqual(answer, { listening: true, socket: sock, refusing: false });
  assert.deepStrictEqual(host.info, { socket: sock, tokenGated: false });
  assert.deepStrictEqual(listens, [[sock]], 'one listen, on the path alone');
  assert.strictEqual(await tcpAnswer(port), 'ECONNREFUSED');
  assert.strictEqual(fs.lstatSync(sock).mode & 0o777, 0o600);
  assert.deepStrictEqual(lines, [['info', `web host listening on ${sock} (no token, every process of the node's user can open it)`]]);

  const page = await get({ socketPath: sock });
  assert.strictEqual(page.status, 200);
  assert.match(page.body, /<html/i);

  host._handlers.set('probe', (e) => {
    const { viewerOnHost: onHost, secureTransport, proxied } = e.sender.conn;
    return { onHost, secureTransport, proxied };
  });
  const { ws, next, welcome } = await openPage(t, sock);
  assert.strictEqual(welcome.viewerOnHost, true);
  ws.send(JSON.stringify({ t: 'invoke', id: 1, channel: 'probe', args: [] }));
  assert.deepStrictEqual((await next('reply')).value, { onHost: true, secureTransport: true, proxied: true });

  host.close();
  assert.strictEqual(kindOf(sock), 'ENOENT');
  assert.strictEqual(kindOf(parent), 'folder');
  assert.strictEqual(host.info, null);
});

test('port mode: a connection with no remote address is not on the host', () => {
  assert.strictEqual(viewerOnHost(undefined), false);
  assert.strictEqual(viewerOnHost('127.0.0.1'), true);
});

const ORIGIN_ROWS = [
  ['a loopback Host and its own Origin', { host: 'localhost:4100', origin: 'http://localhost:4100' }, 200, 'open'],
  ['a foreign Host', { host: 'evil.example' }, 403, 'refused'],
  ['a LAN Host', { host: '192.168.1.20:4100', origin: 'http://192.168.1.20:4100' }, 403, 'refused'],
  ['a loopback Host and a foreign Origin', { host: 'localhost:4100', origin: 'https://evil.example' }, 403, 'refused'],
  ['a loopback Host and an Origin of another port', { host: 'localhost:4100', origin: 'http://localhost:4200' }, 403, 'refused'],
];

test('the Host and Origin checks answer the same over the socket and over a port', async (t) => {
  const { sock } = box(t);
  await socketHost(t, sock);
  const onPort = mkHost(t, { port: 0, host: '127.0.0.1' }).host;
  const { port } = await onPort.listened;
  for (const [name, headers, status, ws] of ORIGIN_ROWS) {
    for (const target of [{ socketPath: sock }, { host: '127.0.0.1', port }]) {
      const over = target.socketPath ? 'socket' : 'port';
      assert.strictEqual((await get(target, headers)).status, status, `${name}, ${over}`);
      assert.strictEqual(await upgrade(target, { headers }), ws, `${name}, WebSocket, ${over}`);
    }
  }
});

test('the token gate and the Origin check with a token answer the same over the socket and over a port', async (t) => {
  const { sock } = box(t);
  const { host, lines } = await socketHost(t, sock, { token: 'sekret' });
  assert.deepStrictEqual(host.info, { socket: sock, tokenGated: true });
  assert.deepStrictEqual(lines, [['info', `web host listening on ${sock} (token required)`]]);
  const { port } = await mkHost(t, { port: 0, host: '127.0.0.1', token: 'sekret' }).host.listened;
  const foreign = { host: 'localhost:4100', origin: 'https://evil.example' };
  for (const target of [{ socketPath: sock }, { host: '127.0.0.1', port }]) {
    const over = target.socketPath ? 'socket' : 'port';
    assert.strictEqual((await get(target)).status, 401, over);
    assert.strictEqual((await get(target, {}, '/?token=wrong!')).status, 401, over);
    assert.strictEqual((await get(target, {}, '/?token=sekret')).status, 200, over);
    assert.strictEqual((await get(target, foreign, '/?token=sekret')).status, 403, over);
    assert.strictEqual(await upgrade(target), 'refused', over);
    assert.strictEqual(await upgrade(target, { query: '?token=sekret' }), 'open', over);
  }
});

async function refused(t, sock, { reason, listens }) {
  const r = await socketHost(t, sock);
  assert.deepStrictEqual(r.answer, { listening: false, reason });
  assert.strictEqual(r.host.info, null);
  assert.deepStrictEqual(r.lines, [['warn', `web page did not start on its socket file: ${reason}; the node runs on without it`]]);
  assert.deepStrictEqual(r.listens, listens);
  assert.strictEqual(await tcpAnswer(r.port), 'ECONNREFUSED');
  return r;
}

for (const [name, value] of [['a relative path', 'run/web.sock'], ['a number', 8080], ['an empty string', ''], ['a space', ' ']]) {
  test(`refused, no listener of any kind: ${name}`, async (t) => {
    await refused(t, value, { reason: 'bad-path', listens: [] });
  });
}

test('refused, no listener of any kind: a folder other accounts can enter', async (t) => {
  const { parent, sock } = box(t, 0o755);
  await refused(t, sock, { reason: 'parent-mode', listens: [] });
  assert.deepStrictEqual(fs.readdirSync(parent), []);
  assert.strictEqual(fs.lstatSync(parent).mode & 0o777, 0o755);
});

test('refused, no listener of any kind: an ordinary file at the path, which is kept', async (t) => {
  const { sock } = box(t);
  fs.writeFileSync(sock, 'keep');
  await refused(t, sock, { reason: 'not-a-socket', listens: [] });
  assert.strictEqual(fs.readFileSync(sock, 'utf8'), 'keep');
});

test('refused, no listener of any kind: another node answers at the path, and it goes on answering', async (t) => {
  const { sock } = box(t);
  await mkHost(t, { socket: sock }).host.listened;
  const second = await refused(t, sock, { reason: 'in-use', listens: [] });
  second.host.close();
  assert.strictEqual((await get({ socketPath: sock })).status, 200);
});

test('two nodes that start on one path at once: the second is refused by the listen and does not remove the first one\'s file', async (t) => {
  const { sock } = box(t);
  const first = mkHost(t, { socket: sock });
  const second = mkHost(t, { socket: sock });
  assert.strictEqual((await first.host.listened).listening, true);
  assert.deepStrictEqual(await second.host.listened, { listening: false, reason: 'listen EADDRINUSE' });
  assert.deepStrictEqual(second.lines, [['warn', 'web page did not start on its socket file: listen EADDRINUSE; the node runs on without it']]);
  second.host.close();
  assert.strictEqual((await get({ socketPath: sock })).status, 200);
});

test('refused, no listener left: the socket file cannot be made private after the listen', async (t) => {
  const { parent, sock } = box(t);
  t.mock.method(fs, 'chmodSync', () => { throw Object.assign(new Error(`EPERM ${sock}`), { code: 'EPERM' }); });
  const r = await refused(t, sock, { reason: 'error EPERM', listens: [[sock]] });
  assert.strictEqual(r.host._server.listening, false);
  assert.strictEqual(kindOf(sock), 'ENOENT');
  assert.strictEqual(kindOf(parent), 'folder');
});

test('the page is not announced before the socket file is private', async (t) => {
  const { sock } = box(t);
  const real = fs.chmodSync;
  const seen = [];
  let host = null;
  t.mock.method(fs, 'chmodSync', (...args) => { seen.push([host._server.listening, host.info]); return real(...args); });
  host = mkHost(t, { socket: sock }).host;
  assert.strictEqual((await host.listened).listening, true);
  assert.deepStrictEqual(seen, [[true, null]]);
});

async function leaveStaleSocket(sock) {
  const child = spawn(process.execPath, [
    '-e', "require('net').createServer().listen(process.argv[1], () => process.stdout.write('up'))", sock,
  ], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  await Promise.race([once(child.stdout, 'data'), exited]);
  child.kill('SIGKILL');
  await exited;
  assert.strictEqual(kindOf(sock), 'socket', 'ENTER: the killed child left its socket behind');
}

function vanishingUnlink(t, sock, { remove }) {
  const real = fs.unlinkSync;
  const calls = [];
  t.mock.method(fs, 'unlinkSync', (p) => {
    if (p !== sock) return real(p);
    calls.push(p);
    if (remove) real(p);
    throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
  });
  return calls;
}

test('a stale socket file that vanishes under the check is checked once more, and the page comes up', async (t) => {
  const { sock } = box(t);
  await leaveStaleSocket(sock);
  const calls = vanishingUnlink(t, sock, { remove: true });
  const { answer, lines } = await socketHost(t, sock);
  assert.strictEqual(answer.listening, true);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(lines.map(([level]) => level), ['info']);
});

test('the check is repeated once and not again', async (t) => {
  const { sock } = box(t);
  await leaveStaleSocket(sock);
  const calls = vanishingUnlink(t, sock, { remove: false });
  await refused(t, sock, { reason: 'error ENOENT', listens: [] });
  assert.strictEqual(calls.length, 2);
});

test('a host closed while the path is being checked never listens', async (t) => {
  const { sock } = box(t);
  const listens = spyListen(t);
  const { host, lines } = mkHost(t, { socket: sock });
  host.close();
  assert.deepStrictEqual(await host.listened, { listening: false, reason: 'closed' });
  await turns(2);
  assert.deepStrictEqual({ listens, lines, file: kindOf(sock) }, { listens: [], lines: [], file: 'ENOENT' });
});

test('a server error on a running socket page logs its code, never the path', async (t) => {
  const { sock } = box(t);
  const { host, lines } = await socketHost(t, sock);
  host._server.emit('error', Object.assign(new Error(`accept EMFILE ${sock}`), { code: 'EMFILE' }));
  assert.deepStrictEqual(lines.slice(1), [['error', 'web server: error EMFILE']]);
});

const HELLO_ROWS = [
  ['a socket page', { socket: '/run/clodex/web.sock', tokenGated: false }, { socket: '/run/clodex/web.sock', tokenGated: false }],
  ['a socket page with a token', { socket: '/run/clodex/web.sock', tokenGated: true }, { socket: '/run/clodex/web.sock', tokenGated: true }],
  ['a socket page that also names a port', { socket: '/run/clodex/web.sock', port: 8081, tokenGated: false }, { socket: '/run/clodex/web.sock', tokenGated: false }],
  ['a path that would split an ssh argument', { socket: '/run/a b.sock', tokenGated: false }, null],
  ['a bad path beside a good port', { socket: 'web.sock', port: 8081, tokenGated: false }, null],
  ['a null socket beside a good port', { socket: null, port: 8081, tokenGated: false }, null],
  ['a port page', { port: 8081, tokenGated: true }, { port: 8081, tokenGated: true }],
  ['a port out of range', { port: 70000, tokenGated: true }, null],
  ['no page', null, null],
];
for (const [name, info, want] of HELLO_ROWS) {
  test(`the peer hello's webHost: ${name}`, () => {
    assert.deepStrictEqual(RemoteServer.prototype._webHost.call({ _getWebInfo: () => info }), want);
  });
}

test('the three files gained no call that removes, renames or re-modes a file', () => {
  const count = (file) => (fs.readFileSync(path.join(__dirname, '..', file), 'utf8').match(/\b(?:unlink|chmod|rm|rmdir|rename)(?:Sync)?\(/g) || []).length;
  assert.deepStrictEqual({ headless: count('headless-main.js'), web: count('web-host.js'), remote: count('remote.js') }, { headless: 0, web: 4, remote: 0 }, 'only prepareSocket/finishSocket touch the socket path');
});

const logLines = (F) => fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8').split('\n').map((l) => l.replace(/^\S+ {2}/, ''));
const webLines = (F) => logLines(F).filter((l) => /^\w+ +\[web\]|startup (?:in)?complete/.test(l));

test('a real headless node with the port and the host set too: page on the socket only, peers are told the socket, SIGTERM removes the file', async (t) => {
  const { sock } = box(t);
  const { root, folders } = hostRoots('web-sock-');
  const F = folders();
  const web = await freePort();
  const wire = await freePort();
  const host = launchHeadless(t, root, {
    ...F,
    extra: { CLODEX_WEB_SOCKET: sock, CLODEX_WEB_PORT: String(web), CLODEX_WEB_HOST: '127.0.0.1', CLODEX_REMOTE_ENABLE: '1', CLODEX_REMOTE_PORT: String(wire) },
  });
  await host.waitFor(/startup (?:in)?complete/);
  assert.strictEqual((await get({ socketPath: sock })).status, 200);
  assert.strictEqual(await tcpAnswer(web), 'ECONNREFUSED');
  const hello = JSON.parse((await get({ host: '127.0.0.1', port: wire }, {}, '/api/peer/hello')).body);
  assert.deepStrictEqual(hello.webHost, { socket: sock, tokenGated: false });
  host.proc.kill('SIGTERM');
  assert.ok(await until(() => host.out.closed, 60000));
  assert.deepStrictEqual({ code: host.out.code, file: kindOf(sock) }, { code: 0, file: 'ENOENT' }, host.dump());
  assert.deepStrictEqual(webLines(F), [
    'WARN  [web]  CLODEX_WEB_SOCKET is set, so CLODEX_WEB_PORT and CLODEX_WEB_HOST are ignored',
    `INFO  [web]  web host listening on ${sock} (no token, every process of the node's user can open it)`,
    `INFO  [startup]  startup complete — peer wire on ${wire}, web on a socket file, 0 sessions restored`,
  ]);
  assert.strictEqual(logLines(F).filter((l) => l.includes(sock)).length, 1);
});

test('a real headless node with a bad socket path and a good port: no page, no port, and the node runs on', async (t) => {
  const { root, folders } = hostRoots('web-sock-');
  const F = folders();
  const web = await freePort();
  const host = launchHeadless(t, root, { ...F, extra: { CLODEX_WEB_SOCKET: 'web.sock', CLODEX_WEB_PORT: String(web) } });
  await host.waitFor(/startup (?:in)?complete/);
  assert.strictEqual(await tcpAnswer(web), 'ECONNREFUSED');
  assert.strictEqual(host.out.closed, false);
  assert.deepStrictEqual(webLines(F), [
    'WARN  [web]  CLODEX_WEB_SOCKET is set, so CLODEX_WEB_PORT is ignored',
    'WARN  [web]  web page did not start on its socket file: bad-path; the node runs on without it',
    'WARN  [startup]  startup incomplete — web not listening on a socket file (bad-path), 0 sessions restored',
  ]);
});

test('background start on a socket file: the report says so without the path; on a path in use it fails with the reason', async (t) => {
  const { sock } = box(t);
  const { root, folders } = backgroundRoots();
  const F = folders();
  const first = await launchHeadlessBackground(t, root, { ...F, extra: { CLODEX_WEB_SOCKET: sock } }).exited;
  assert.strictEqual(first.code, 0, first.stderr);
  assert.strictEqual(first.stdout.split('\n')[2], 'listening: web on a socket file');
  assert.strictEqual((await get({ socketPath: sock })).status, 200);

  const second = await launchHeadlessBackground(t, root, { ...folders(), extra: { CLODEX_WEB_SOCKET: sock } }).exited;
  assert.strictEqual(second.code, 1);
  assert.strictEqual(second.stderr.split('\n')[0], 'background start failed: startup incomplete — web not listening on a socket file (in-use), 0 sessions restored');
  assert.strictEqual((await get({ socketPath: sock })).status, 200);
});
