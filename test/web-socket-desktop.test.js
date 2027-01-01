'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const { EventEmitter } = require('node:events');

const rootRule = require('../web-socket-path');
const cliRule = require('../cli/src/socket-path');
const { sshTunnelArgv } = require('../cli/src/dial');
const { PeerConnection } = require('../peer-client');
const webTunnelModule = require('../web-tunnel');
const { WebTunnelManager, httpAnswers } = webTunnelModule;
const { createPeerWiring } = require('../peer-wiring');

const SOCK = '/run/user/1000/clodex-web/web.sock';
const OTHER = '/run/user/1000/clodex-web/other.sock';
const REASON = '(web page is on a socket file: reachable only through an ssh peer, not opened)';

const PATHS = [
  ['a runtime folder path', '/run/user/1000/clodex-web/web.sock', true],
  ['a path at the root', '/w.sock', true],
  ['every allowed character', '/A-z_0.9/web-1_a.sock', true],
  ['a folder whose name starts with a dot', '/srv/.node/web.sock', true],
  ['a folder whose name is three dots', '/srv/.../web.sock', true],
  ['100 bytes', `/${'a'.repeat(94)}.sock`, true],
  ['101 bytes', `/${'a'.repeat(95)}.sock`, false],
  ['undefined', undefined, false],
  ['null', null, false],
  ['a number', 7901, false],
  ['an array holding a valid path', ['/run/web.sock'], false],
  ['empty', '', false],
  ['relative', 'run/web.sock', false],
  ['relative with a dot', './run/web.sock', false],
  ['a space', '/run/we b.sock', false],
  ['a semicolon', '/run/web;x.sock', false],
  ['a dollar sign', '/run/$X/web.sock', false],
  ['a backtick', '/run/`x`/web.sock', false],
  ['a single quote', "/run/we'b.sock", false],
  ['a double quote', '/run/we"b.sock', false],
  ['a colon', '/run/web:80.sock', false],
  ['a letter outside ASCII', '/run/wéb.sock', false],
  ['a newline inside', '/run/we\nb.sock', false],
  ['a newline at the end', '/run/web.sock\n', false],
  ['an empty segment', '/run//web.sock', false],
  ['a dot segment', '/run/./web.sock', false],
  ['a dot-dot segment', '/run/../web.sock', false],
  ['a trailing slash', '/run/web.sock/', false],
  ['no .sock ending', '/run/web', false],
  ['.sock with a suffix', '/run/web.sock.old', false],
  ['a last segment that is only .sock', '/run/.sock', false],
  ['the root folder', '/', false],
];

test('one path table gives the same answers in the app and in the CLI', () => {
  assert.ok(PATHS.length >= 20, 'ENTER: the table has its rows');
  for (const [name, value, want] of PATHS) {
    assert.strictEqual(rootRule.validSocketPath(value), want, `app: ${name}`);
    assert.strictEqual(cliRule.validSocketPath(value), want, `cli: ${name}`);
  }
  assert.strictEqual(rootRule.MAX_SOCKET_PATH, 100);
  assert.strictEqual(cliRule.MAX_SOCKET_PATH, 100);
});

test('sshTunnelArgv forwards an explicit loopback port to a socket', () => {
  assert.deepStrictEqual(sshTunnelArgv('user@box', { socket: SOCK }, 51234), [
    'ssh', '-N',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-o', 'ConnectTimeout=10',
    '-L', '127.0.0.1:51234:/run/user/1000/clodex-web/web.sock',
    'user@box',
  ]);
});

test('sshTunnelArgv builds nothing for a bad socket path and does not repeat it', () => {
  for (const socket of ['/run/x y.sock', '-oProxyCommand=x', undefined, '/run/web.sock:1']) {
    assert.throws(() => sshTunnelArgv('user@box', { socket }, 1), (e) => e.message === 'invalid remote socket path');
  }
});

async function until(pred, what) {
  for (let i = 0; i < 4000; i++) {
    const hit = pred();
    if (hit) return hit;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`never happened: ${what}`);
}

async function withHello(first, fn) {
  let webHost = first;
  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': on\n\n'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(p === '/api/peer/hello'
      ? { ok: true, app: 'clodex', host: 'raw', version: '1', caps: [], webHost }
      : { ok: true, sessions: [] }));
  });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  const states = [];
  const conn = new PeerConnection({
    id: 'raw', label: 'raw', url: `http://127.0.0.1:${port}`, selfLabel: 'me', helloIntervalMs: 5,
    emit: (channel, ...args) => { if (channel === 'peer-state') states.push(args[1]); },
  });
  const online = new Promise((resolve) => {
    const tick = () => (conn.online ? resolve() : setTimeout(tick, 2));
    tick();
  });
  conn.start();
  try { await online; return await fn({ conn, states, set: (v) => { webHost = v; } }); } finally {
    conn.stop();
    server.closeAllConnections();
    server.close();
  }
}

const HELLOS = [
  ['a socket page', { socket: SOCK, tokenGated: false }, { socket: SOCK, tokenGated: false }],
  ['a gated socket page', { socket: SOCK, tokenGated: true, extra: 1 }, { socket: SOCK, tokenGated: true }],
  ['a gate that is not a boolean', { socket: SOCK, tokenGated: 'yes' }, { socket: SOCK, tokenGated: false }],
  ['a port page', { port: 7901, tokenGated: true }, { port: 7901, tokenGated: true }],
  ['both keys', { port: 7901, socket: SOCK, tokenGated: false }, null],
  ['both keys, the port null', { port: null, socket: SOCK, tokenGated: false }, null],
  ['a port beside a null socket', { port: 7901, socket: null, tokenGated: false }, null],
  ['a port beside an invalid path', { port: 7901, socket: '/run/../x.sock', tokenGated: false }, null],
  ['an invalid path', { socket: '/run/x y.sock', tokenGated: false }, null],
  ['a path that is not a string', { socket: 7, tokenGated: false }, null],
];

for (const [name, sent, want] of HELLOS) {
  test(`the hello's web page: ${name}`, async () => {
    await withHello(sent, async ({ conn }) => assert.deepStrictEqual(conn.status().webHost, want));
  });
}

test('a node whose page moves between a port and a socket is seen as changed', async () => {
  await withHello({ port: 7901, tokenGated: false }, async ({ states, set }) => {
    for (const next of [{ socket: SOCK, tokenGated: false }, { socket: OTHER, tokenGated: false }, { port: 7901, tokenGated: false }]) {
      const seen = states.length;
      set(next);
      const hit = await new Promise((resolve, reject) => {
        const end = Date.now() + 3000;
        const tick = () => {
          const s = states.slice(seen).find((x) => x.webHost && x.webHost.socket === next.socket && x.webHost.port === next.port);
          if (s) return resolve(s);
          return Date.now() > end ? reject(new Error('no peer-state after the page moved')) : setTimeout(tick, 2);
        };
        tick();
      });
      assert.strictEqual(hit.online, true);
    }
  });
});

function fakeSsh() {
  const calls = [];
  const children = [];
  const spawnFn = (cmd, args) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('exit', 0); };
    calls.push([cmd, ...args]);
    children.push(child);
    return child;
  };
  return { calls, children, spawnFn };
}

const forwardOf = (argv) => argv[argv.indexOf('-L') + 1];

test('open carries a socket target to ssh and reports it without a port', async (t) => {
  const { calls, spawnFn } = fakeSsh();
  const mgr = new WebTunnelManager({ spawnFn, probeFn: async () => true });
  t.after(() => mgr.stopAll());
  assert.strictEqual(mgr.open({ id: 'p1', sshHost: 'user@box', remoteSocket: SOCK }).ok, true);
  const st = await until(() => mgr.statusFor('p1').state === 'up' && mgr.statusFor('p1'), 'up');
  assert.strictEqual(forwardOf(calls[0]), `127.0.0.1:${st.localPort}:${SOCK}`);
  assert.deepStrictEqual(st, {
    id: 'p1', sshHost: 'user@box', remoteSocket: SOCK,
    state: 'up', localPort: st.localPort, error: null, url: `http://127.0.0.1:${st.localPort}`,
  });
});

test('open refuses a bad target, two targets, and a socket with no ssh host', () => {
  const { calls, spawnFn } = fakeSsh();
  const mgr = new WebTunnelManager({ spawnFn });
  for (const target of [
    { remoteSocket: '/run/x y.sock' }, { remoteSocket: '' }, { remoteSocket: { socket: SOCK } },
    { remoteSocket: SOCK, remotePort: 7901 }, { remotePort: 0 }, { remotePort: 70000 }, {},
  ]) {
    assert.deepStrictEqual(mgr.open({ id: 'p1', sshHost: 'user@box', ...target }), { ok: false, error: 'peer reports no web frontend' });
  }
  assert.deepStrictEqual(mgr.open({ id: 'p1', kubectl: { target: 'svc/x' }, remoteSocket: SOCK }),
    { ok: false, error: 'a socket file is reachable only through ssh' });
  assert.deepStrictEqual(mgr.statuses(), []);
  assert.deepStrictEqual(calls, []);
});

test('re-opening keeps a tunnel to the same socket and replaces one whose target moved', async (t) => {
  const { calls, children, spawnFn } = fakeSsh();
  const mgr = new WebTunnelManager({ spawnFn, probeFn: async () => true });
  t.after(() => mgr.stopAll());
  const targets = [{ remotePort: 7901 }, { remoteSocket: SOCK }, { remoteSocket: OTHER }, { remotePort: 7901 }];
  const ends = ['127.0.0.1:7901', SOCK, OTHER, '127.0.0.1:7901'];
  for (const [i, target] of targets.entries()) {
    mgr.open({ id: 'p1', sshHost: 'user@box', ...target });
    await until(() => calls.length === i + 1 && mgr.statusFor('p1').state === 'up', `spawn ${i}`);
    assert.ok(forwardOf(calls[i]).endsWith(`:${ends[i]}`));
    if (i) assert.ok(children[i - 1].killed, 'the old forward is gone');
    const again = mgr.open({ id: 'p1', sshHost: 'user@box', ...target });
    assert.strictEqual(again.url, mgr.urlFor('p1'));
    assert.strictEqual(children[i].killed, false, 'the same target is kept');
  }
  assert.strictEqual(calls.length, 4);
});

async function withServer(server, fn) {
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('error', () => {}); });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  try { return await fn(port); } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => server.close(r));
  }
}

test('the page answers with any status, to one request that carries no token', async () => {
  for (const status of [200, 401, 403, 404, 503]) {
    const seen = [];
    const server = http.createServer((req, res) => { seen.push([req.method, req.url, req.headers]); res.writeHead(status).end('x'); });
    await withServer(server, async (port) => {
      assert.strictEqual(await httpAnswers(port), true, `status ${status}`);
      assert.deepStrictEqual(seen, [['HEAD', '/', { host: `127.0.0.1:${port}`, connection: 'close' }]]);
    });
  }
});

const NO_ANSWER = [
  ['closes at once', (s) => s.end()],
  ['closes after the request', (s) => s.once('data', () => s.end())],
  ['resets after the request', (s) => s.once('data', () => s.resetAndDestroy())],
  ['cuts the status line', (s) => s.once('data', () => s.end('HTTP/1.1 200 OK'))],
  ['answers something else', (s) => s.once('data', () => s.write('SSH-2.0-x\r\n'))],
  ['echoes the request', (s) => s.once('data', (d) => s.write(d))],
  ['never ends its first line', (s) => s.once('data', () => s.write(`HTTP/1.1 200 ${'a'.repeat(600)}`))],
];

for (const [name, serve] of NO_ANSWER) {
  test(`a listener that ${name} is not an answer`, async () => {
    let connections = 0;
    await withServer(net.createServer((s) => { connections += 1; serve(s); }), async (port) => {
      assert.strictEqual(await httpAnswers(port), false);
      assert.strictEqual(connections, 1, 'ENTER: the listener was reached');
    });
  });
}

test('a listener that accepts and stays silent is given two seconds', async () => {
  let asked = false;
  await withServer(net.createServer((s) => s.once('data', () => { asked = true; })), async (port) => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let answer = null;
      const done = httpAnswers(port).then((v) => { answer = v; });
      await until(() => asked, 'the request');
      mock.timers.tick(1999);
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(answer, null);
      mock.timers.tick(1);
      await done;
      assert.strictEqual(answer, false);
    } finally { mock.timers.reset(); }
  });
});

test('the default probe of a web tunnel is the request, not a connect', async (t) => {
  let answering = false;
  let reached = 0;
  await withServer(net.createServer((s) => s.once('data', () => { reached += 1; s.end(answering ? 'HTTP/1.1 401 Unauthorized\r\n\r\n' : ''); })), async (port) => {
    const { spawnFn } = fakeSsh();
    const emits = [];
    const mgr = new WebTunnelManager({ spawnFn, onState: (_id, st) => emits.push(st) });
    t.after(() => mgr.stopAll());
    mgr.open({ id: 'p1', sshHost: 'user@box', remoteSocket: SOCK });
    mgr._tunnels.get('p1').localPort = port;
    mgr._tunnels.get('p1')._spawnTunnel();
    await until(() => reached === 1, 'the first request');
    assert.deepStrictEqual(emits, []);
    answering = true;
    const end = Date.now() + 3000;
    while (!emits.some((e) => e.firstUp) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(emits.map((e) => [e.state, e.firstUp === true, e.url]),
      [['up', false, `http://127.0.0.1:${port}`], ['up', true, `http://127.0.0.1:${port}`]]);
  });
});

function clockedTunnel(t, { answer, ...opts }) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ssh = fakeSsh();
  const emits = [];
  const mgr = new WebTunnelManager({ spawnFn: ssh.spawnFn, probeFn: answer, onState: (_id, st) => emits.push(st), ...opts });
  t.after(() => { mgr.stopAll(); mock.timers.reset(); });
  mgr.open({ id: 'p1', sshHost: 'user@box', remoteSocket: SOCK });
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  const pass = async (ms) => { for (let i = 0; i < ms; i += 250) { mock.timers.tick(250); await settle(); } };
  return { ...ssh, mgr, emits, settle, pass };
}

test('no answer: the forward is retried on the backoff schedule and given up at the cap', async (t) => {
  const { calls, children, mgr, emits, pass } = clockedTunnel(t, { answer: async () => false });
  await until(() => calls.length === 1, 'spawn');
  await pass(19000);
  assert.strictEqual(children[0].killed, false, 'one attempt has twenty seconds');
  await pass(1500);
  assert.strictEqual(children[0].killed, true);
  assert.strictEqual(calls.length, 1, 'the retry waits for the backoff');
  await pass(1000);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(forwardOf(calls[1]), forwardOf(calls[0]), 'on the same local port');
  assert.deepStrictEqual(emits.map((e) => ({ state: e.state, error: e.error, url: e.url, firstUp: e.firstUp })),
    [{ state: 'down', error: 'nothing answered through the tunnel', url: null, firstUp: undefined }], 'never up, nothing opened');
  await pass(140000);
  assert.strictEqual(mgr.statusFor('p1').state, 'gave-up');
  assert.strictEqual(mgr.statusFor('p1').error, 'nothing answered through the tunnel');
  assert.deepStrictEqual(emits.map((e) => e.state), ['down', 'gave-up']);
  assert.deepStrictEqual(emits.map((e) => [e.url, e.firstUp]), [[null, undefined], [null, undefined]]);
  assert.ok(children.every((c) => c.killed), 'no forward is left behind');
  const spawns = calls.length;
  await pass(60000);
  assert.strictEqual(calls.length, spawns);
});

test('a forward that never answered does not count as one that worked, however long ssh lived', async (t) => {
  const { calls, children, mgr, pass, settle } = clockedTunnel(t, { answer: async () => false, giveUpMs: 1000, probeMs: 60000 });
  await until(() => calls.length === 1, 'spawn');
  await pass(2000);
  children[0].emit('exit', 255);
  await settle();
  assert.strictEqual(mgr.statusFor('p1').state, 'gave-up');
});

test('a respawned forward is up again only after a new answer, and announces no second first-up', async (t) => {
  let answering = true;
  const { calls, children, mgr, emits, pass } = clockedTunnel(t, { answer: async () => answering });
  await until(() => emits.some((e) => e.firstUp), 'the first up');
  await pass(31000);
  answering = false;
  children[0].emit('exit', 255);
  await pass(2000);
  assert.strictEqual(calls.length, 2, 'ENTER: respawned');
  assert.strictEqual(mgr.statusFor('p1').state, 'down');
  assert.strictEqual(mgr.urlFor('p1'), null);
  answering = true;
  await pass(500);
  assert.strictEqual(mgr.statusFor('p1').state, 'up');
  assert.deepStrictEqual(emits.map((e) => [e.state, e.firstUp === true]), [['up', false], ['up', true], ['down', false], ['up', false]]);
});

test('closing while a request is out leaves the tunnel closed when it answers', async (t) => {
  let release;
  const { calls, children, mgr, emits, settle } = clockedTunnel(t, { answer: () => new Promise((r) => { release = r; }) });
  await until(() => calls.length === 1 && release, 'the request');
  mgr.close('p1');
  release(true);
  await settle();
  assert.strictEqual(children[0].killed, true);
  assert.deepStrictEqual(emits.map((e) => e.state), ['closed']);
});

function wire(t, peer, status, { real = false, probeFn } = {}) {
  const store = { peers: [peer], peerAttached: {}, peerControlled: {}, peerVisible: {}, peerWebOpen: {} };
  const ssh = fakeSsh();
  const built = [];
  const opened = [];
  const windows = [];
  const logs = [];
  let onClosed = null;
  webTunnelModule.WebTunnelManager = function (opts) {
    built.push(opts);
    if (real) return new WebTunnelManager({ ...opts, spawnFn: ssh.spawnFn, probeFn });
    return { open: (o) => { opened.push(o); return { ok: true, status: { state: 'down' }, url: null }; }, close: () => ({ ok: true }), statusFor: () => null, stopAll() {} };
  };
  let web = null;
  const wiring = createPeerWiring({
    manager: { _broadcast() {}, _deliverClaimedDms() {} },
    log: { info: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    SELF_LABEL: 'self', scheduleAppMenuRefresh() {},
    getUiSettings: () => ({ get: () => store, set: (p) => Object.assign(store, p) }),
    getPeerManager: () => ({ sync() {}, get: () => ({ status: () => status }) }), setPeerManager() {},
    getTunnelManager: () => ({ sync() {}, urlFor: () => null, statuses: () => [] }), setTunnelManager() {},
    getWebTunnelManager: () => web, setWebTunnelManager: (v) => { web = v; },
    openRemoteWindow: (key, url) => windows.push([key, url]), closeRemoteWindow() {},
    onRemoteWindowClosed: (cb) => { onClosed = cb; }, persistWebWindows: true,
  });
  t.after(() => { if (web && web.stopAll) web.stopAll(); webTunnelModule.WebTunnelManager = WebTunnelManager; });
  return { wiring, store, ssh, built, opened, windows, logs, web: () => web, closeWindow: (k) => onClosed(k) };
}

const SSH_PEER = { id: 'p1', label: 'box', sshHost: 'user@box' };
const SOCKET_PAGE = { online: true, webHost: { socket: SOCK, tokenGated: false } };

test('an ssh peer with a socket page gets the tunnel with the socket target', (t) => {
  const h = wire(t, SSH_PEER, SOCKET_PAGE);
  assert.deepStrictEqual(h.wiring.openPeerWeb('p1'), { ok: true, status: { state: 'down' }, url: null, tokenGated: false, opened: false });
  assert.deepStrictEqual(h.opened, [{ id: 'p1', sshHost: 'user@box', remoteSocket: SOCK }]);
});

test('a socket page of a peer with no ssh host is not opened, with one fixed reason', (t) => {
  const peers = [
    ['a url peer', { id: 'p1', label: 'box', url: 'http://192.0.2.7:7900' }],
    ['a kubectl peer', { id: 'p1', label: 'box', kubectl: { target: 'svc/x' } }],
    ['a peer with no transport', { id: 'p1', label: 'box' }],
  ];
  for (const [name, peer] of peers) {
    for (const tokenGated of [false, true]) {
      for (const viewer of [null, { onNode: false, send() {} }]) {
        const h = wire(t, peer, { online: true, webHost: { socket: SOCK, tokenGated } });
        h.store.peerWebOpen = { p1: {} };
        assert.deepStrictEqual(h.wiring.openPeerWeb('p1', viewer), { ok: false, opened: false, error: REASON }, name);
        assert.deepStrictEqual([h.built, h.windows], [[], []], name);
        assert.deepStrictEqual(h.store.peerWebOpen, {}, `${name}: not tried again at the next start`);
        assert.deepStrictEqual(h.logs, [`peer web view for p1: ${REASON}`], name);
      }
    }
  }
});

test('a socket page opens its window at the local address, and closing the window ends the forward', async (t) => {
  const h = wire(t, SSH_PEER, SOCKET_PAGE, { real: true, probeFn: async () => true });
  h.wiring.openPeerWeb('p1');
  await until(() => h.windows.length, 'the window');
  const { localPort } = h.web().statusFor('p1');
  assert.deepStrictEqual(h.windows, [['peer:p1', `http://127.0.0.1:${localPort}?via=tunnel`]]);
  assert.strictEqual(h.ssh.calls.length, 1);
  assert.strictEqual(h.ssh.children[0].killed, false);
  h.closeWindow('peer:p1');
  assert.strictEqual(h.ssh.children[0].killed, true, 'the ssh child is gone');
  assert.deepStrictEqual(h.web().statuses(), []);
});

test('a token-gated socket page gets its forward and no window', async (t) => {
  const h = wire(t, SSH_PEER, { online: true, webHost: { socket: SOCK, tokenGated: true } }, { real: true, probeFn: async () => true });
  assert.strictEqual(h.wiring.openPeerWeb('p1').tokenGated, true);
  await until(() => h.logs.some((l) => l.includes('token required')), 'the notice');
  const url = h.web().urlFor('p1');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(h.logs.includes(`peer web view up for p1 → ${url} (token required — not opened)`));
  assert.deepStrictEqual(h.windows, []);
});

test('the companion wirescope forward keeps its own rule: up when its child lives', (t) => {
  const h = wire(t, SSH_PEER, { ...SOCKET_PAGE, wirescope: { port: 7811 } });
  h.wiring.openPeerWeb('p1');
  assert.deepStrictEqual(h.built.map((o) => o.upOnSpawn === true), [true, false]);
  assert.deepStrictEqual(h.opened.map((o) => [o.remotePort, o.remoteSocket]), [[7811, undefined], [undefined, SOCK]]);
});

test('a forward that is up on spawn announces before any answer', async (t) => {
  const { emits, calls } = clockedTunnel(t, { answer: async () => false, upOnSpawn: true });
  await until(() => calls.length === 1, 'spawn');
  assert.deepStrictEqual(emits.map((e) => e.state), ['up']);
});

async function pressArrow(status, reply) {
  const made = [];
  const el = () => {
    const found = new Map();
    const node = {
      style: {}, dataset: {}, listeners: {}, innerHTML: '',
      set textContent(v) { node.innerHTML = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { node.listeners[type] = fn; },
      appendChild() {}, insertBefore() {}, remove() {}, setAttribute() {},
      querySelector(sel) { if (!found.has(sel)) found.set(sel, el()); return found.get(sel); },
      querySelectorAll: () => [],
    };
    return node;
  };
  const toasts = [];
  const none = () => {};
  const prev = [global.document, global.window];
  const answers = { peerOpenWeb: reply, getSidebarView: { ok: true, view: { expandedPeers: [] } } };
  const api = new Proxy({}, { get: (_, p) => () => Promise.resolve(answers[p] || null) });
  global.window = { api, addEventListener: none };
  global.document = { getElementById: el, createElement: () => { const n = el(); made.push(n); return n; }, addEventListener: none };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  try {
    delete require.cache[require.resolve('../renderer/peers-ui')];
    require('../renderer/peers-ui').initPeersUi({
      sessions: new Map(), sessionList: el(), showToast: (msg) => toasts.push(msg), getOurAppVersion: () => null,
      peerStatuses: new Map([['p1', { online: true, label: 'box', sessions: [], ...status }]]),
      peerTunnels: new Map(), peerWebTunnels: new Map(), peerFilesCount: new Map(), filesUnseen: new Map(),
      updateSidebarActive: none, syncSeatAvailability: none, renderProxyBar: none, getActiveSession: none,
    });
    await settle();
    const header = made.find((n) => n.innerHTML.includes('peer-webview'));
    const button = header.innerHTML.match(/<button class="peer-select peer-webview[^>]*>/)[0];
    header.querySelector('.peer-webview').listeners.click({ stopPropagation: none });
    await settle();
    return { button, toasts };
  } finally { [global.document, global.window] = prev; }
}

test('the arrow of a url peer with a socket page can be pressed, and the reason is the toast text', async () => {
  const refused = { ok: false, opened: false, error: REASON };
  const { button, toasts } = await pressArrow({ direct: true, url: 'http://192.0.2.7:7900', webHost: { socket: SOCK, tokenGated: false } }, refused);
  assert.doesNotMatch(button, /disabled/);
  assert.match(button, /data-tip="box&#39;s web page is on a socket file"/);
  assert.deepStrictEqual(toasts, [`Can't open box's web UI: ${REASON}`]);
});

test('the arrow of a url peer whose address cannot be read stays off for a port page', async () => {
  const { button } = await pressArrow({ direct: true, url: 'nope', webHost: { port: 7901, tokenGated: false } }, null);
  assert.match(button, /disabled/);
});
