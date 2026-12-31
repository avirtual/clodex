'use strict';
// web.test.js — the `web` headline verb WITHOUT real ssh/aws/browser. Local-port
// pick policy, the URL announcement, the best-effort browser pop and its gates
// (--no-open, non-TTY, platform), and the delegation onto portForward's tunnel
// machinery — all through injected seams so nothing touches the network or spawns
// a real browser.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/main');
const { pickLocalPort, openBrowser, waitForAnswer, ANSWER_TRY_MS, ANSWER_TOTAL_MS } = require('../src/web');

const NOFILE = path.join(os.tmpdir(), 'nonexistent-clodexctl-web', 'contexts.json');

// A fake transport whose waitExit is controllable (mirrors port-forward.test.js).
function fakeTransport() {
  let resolveExit;
  const rec = { closed: false, openedWith: null };
  const t = {
    localPort: null,
    close() { rec.closed = true; },
    stderr: () => '',
    waitExit: () => new Promise((r) => { resolveExit = r; }),
  };
  return { t, rec, die: () => resolveExit && resolveExit() };
}

// Drive main.run for `web ...` with an ssh ctx from flags + injected seams.
async function runWeb(args, { ctxFlags = ['--ssh', 'user@box'], transport, io = {} } = {}) {
  let stdout = '', stderr = '';
  let signalCb = null;
  const { t, rec } = transport || fakeTransport();
  const browserSpawns = [];
  const code = await run(['web', ...args, ...ctxFlags], {
    stdout: (s) => (stdout += s),
    stderr: (s) => (stderr += s),
    env: {},
    contextsFile: NOFILE,
    openTransport: async (ctx, opts) => { rec.openedWith = { ctx, opts }; t.localPort = opts.localPort; return t; },
    onSignal: (cb) => { signalCb = cb; return () => {}; },
    // web-verb seams: force TTY on, canned free-port probe, capture browser spawns.
    isTTY: io.isTTY != null ? io.isTTY : true,
    platform: io.platform || 'darwin',
    probeListen: io.probeListen,
    spawnFn: (cmd, a) => { browserSpawns.push({ cmd, args: a }); return { unref() {}, on() {} }; },
    ...io,
  });
  return { code, stdout, stderr, rec, browserSpawns, fireSignal: () => signalCb && signalCb() };
}

// ── pickLocalPort (pure, seamed) ─────────────────────────────────────────────

test('pickLocalPort: returns 8080 when it is free', async () => {
  const p = await pickLocalPort({ probeListen: async (port) => port === 8080 });
  assert.strictEqual(p, 8080);
});

test('pickLocalPort: walks to the first free port in 8080..8090', async () => {
  const p = await pickLocalPort({ probeListen: async (port) => port === 8083 });
  assert.strictEqual(p, 8083);
});

test('pickLocalPort: whole range busy → falls back to 8080 (openTransport surfaces the real conflict)', async () => {
  const p = await pickLocalPort({ probeListen: async () => false });
  assert.strictEqual(p, 8080);
});

// ── openBrowser (pure, seamed) ───────────────────────────────────────────────

test('openBrowser: darwin uses `open`', () => {
  const spawns = [];
  openBrowser('http://127.0.0.1:8080', { platform: 'darwin', spawnFn: (cmd, a) => { spawns.push({ cmd, a }); return { unref() {}, on() {} }; } });
  assert.deepStrictEqual(spawns, [{ cmd: 'open', a: ['http://127.0.0.1:8080'] }]);
});

test('openBrowser: linux uses `xdg-open`', () => {
  const spawns = [];
  openBrowser('http://127.0.0.1:8080', { platform: 'linux', spawnFn: (cmd, a) => { spawns.push({ cmd, a }); return { unref() {}, on() {} }; } });
  assert.deepStrictEqual(spawns, [{ cmd: 'xdg-open', a: ['http://127.0.0.1:8080'] }]);
});

test('openBrowser: unknown platform is a no-op', () => {
  const spawns = [];
  openBrowser('http://127.0.0.1:8080', { platform: 'win32', spawnFn: (cmd, a) => { spawns.push({ cmd, a }); return {}; } });
  assert.strictEqual(spawns.length, 0);
});

test('openBrowser: a throwing spawn is swallowed (best-effort)', () => {
  assert.doesNotThrow(() => openBrowser('http://127.0.0.1:8080', { platform: 'darwin', spawnFn: () => { throw new Error('nope'); } }));
});

// ── the verb end-to-end (seamed) ─────────────────────────────────────────────

test('web: prints the browser URL prominently and holds until signal', async () => {
  const transport = fakeTransport();
  const p = runWeb([], { transport, io: { probeListen: async (port) => port === 8080 } });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.match(out.stdout, /Clodex web GUI:\s+http:\/\/127\.0\.0\.1:8080\/\?via=tunnel\n/);
  assert.ok(!out.stderr.includes(WAITING), 'a port target waits for no answer');
});

test('web: opens the tunnel to the wire+1 fallback (ctx without webPort) with the picked LOCAL', async () => {
  const transport = fakeTransport();
  const p = runWeb([], { ctxFlags: ['--ssh', 'user@box', '--remote-port', '7900'], transport, io: { probeListen: async (port) => port === 8080 } });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  await p;
  // web sugar → remote = wire+1 = 7901; local = picked 8080
  assert.strictEqual(transport.rec.openedWith.ctx.remotePort, 7901);
  assert.strictEqual(transport.rec.openedWith.opts.localPort, 8080);
});

test('web: --port pins the LOCAL end', async () => {
  const transport = fakeTransport();
  const p = runWeb(['--port', '9090'], { transport });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.strictEqual(transport.rec.openedWith.opts.localPort, 9090);
  assert.match(out.stdout, /http:\/\/127\.0\.0\.1:9090\/\?via=tunnel\n/);
});

test('web: pops the browser by default on a TTY', async () => {
  const transport = fakeTransport();
  const p = runWeb([], { transport, io: { isTTY: true, platform: 'darwin', probeListen: async (port) => port === 8080 } });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.deepStrictEqual(out.browserSpawns, [{ cmd: 'open', args: ['http://127.0.0.1:8080/?via=tunnel'] }]);
});

test('web: --no-open suppresses the browser pop but still prints the URL', async () => {
  const transport = fakeTransport();
  const p = runWeb(['--no-open'], { transport, io: { isTTY: true, probeListen: async (port) => port === 8080 } });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.strictEqual(out.browserSpawns.length, 0);
  assert.match(out.stdout, /http:\/\/127\.0\.0\.1:8080\/\?via=tunnel\n/);
});

test('web: a non-TTY stdout suppresses the browser pop (scripts) but prints the URL', async () => {
  const transport = fakeTransport();
  const p = runWeb([], { transport, io: { isTTY: false, probeListen: async (port) => port === 8080 } });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.strictEqual(out.browserSpawns.length, 0);
  assert.match(out.stdout, /http:\/\/127\.0\.0\.1:8080\/\?via=tunnel\n/);
});

test('web: a url (direct) context has no tunnel → usage error', async () => {
  let stderr = '';
  const code = await run(['web', '--url', 'http://x'], {
    stdout: () => {}, stderr: (s) => (stderr += s), env: {}, contextsFile: NOFILE,
  });
  assert.strictEqual(code, 2);
  assert.match(stderr, /needs a tunnel context/);
});

test('web: --port out of range is a usage error', async () => {
  let stderr = '';
  const code = await run(['web', '--port', '70000', '--ssh', 'user@box'], {
    stdout: () => {}, stderr: (s) => (stderr += s), env: {}, contextsFile: NOFILE,
  });
  assert.strictEqual(code, 2);
  assert.match(stderr, /--port must be an integer/);
});

test('web: the keep-alive probe is armed BY DEFAULT — a dead node ends the hold with CONNECT', async () => {
  // No io.probe passed: web's own default must arm it. The probeFetch always
  // fails, so with tiny probeOpts the hold must end 3 without any signal or
  // child death — dropping web.js's probe default to false fails this test.
  const transport = fakeTransport();
  const out = await runWeb([], {
    transport,
    io: {
      probeListen: async (port) => port === 8080,
      probeOpts: { intervalMs: 5, fails: 2 },
      probeFetch: async () => { throw new Error('node gone'); },
    },
  });
  assert.strictEqual(out.code, 3); // EXIT.CONNECT
  assert.match(out.stderr, /stopped answering/);
});

const SOCK = '/run/user/1000/clodex-web/web.sock';
const NO_ANSWER = "the tunnel is up but the node's web page did not answer";
const WAITING = 'waiting for the web page to answer through the tunnel';
const FAST = { tryMs: 40, totalMs: 200, pauseMs: 5 };

async function listening(t, srv) {
  const conns = new Set();
  srv.on('connection', (c) => { conns.add(c); c.on('error', () => {}); c.on('close', () => conns.delete(c)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { srv.close(() => r()); for (const c of conns) c.destroy(); }));
  return srv.address().port;
}

async function runSocketWeb(t, port, { args = [], io = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodexctl-web-sock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'contexts.json');
  fs.writeFileSync(file, JSON.stringify({ current: 'n', contexts: { n: { ssh: 'user@box', token: 'fake-token', webSocket: SOCK } } }), { mode: 0o600 });
  const transport = fakeTransport();
  const events = [];
  const out = { stdout: '', stderr: '', events, rec: transport.rec };
  out.code = await run(['web', '--port', String(port), ...args], {
    stdout: (s) => { out.stdout += s; }, stderr: (s) => { out.stderr += s; },
    env: {}, contextsFile: file, isTTY: true, platform: 'darwin', probe: false, answerOpts: FAST,
    openTransport: async (ctx, opts) => { transport.rec.openedWith = { ctx, opts }; transport.t.localPort = opts.localPort; return transport.t; },
    onSignal: (cb) => { out.fire = cb; return () => {}; },
    spawnFn: (cmd, a) => { events.push([cmd, ...a]); setImmediate(transport.die); return { unref() {}, on() {} }; },
    ...(typeof io === 'function' ? io(transport, out) : io),
  });
  return out;
}

test('web on a socket file: opens the browser only after an answer of any status, asked without a token', async (t) => {
  const seen = [];
  const port = await listening(t, http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(500); res.end('x');
  }));
  let atOpen = null;
  const out = await runSocketWeb(t, port, { io: (transport) => ({
    spawnFn: (cmd, a) => { atOpen = seen.length; assert.deepStrictEqual([cmd, ...a], ['open', `http://127.0.0.1:${port}/?via=tunnel`]); setImmediate(transport.die); return { unref() {}, on() {} }; },
  }) });
  assert.strictEqual(atOpen, 1);
  assert.strictEqual(out.stderr.split(WAITING).length, 2);
  assert.deepStrictEqual(seen, [{ method: 'GET', url: '/', headers: { host: `127.0.0.1:${port}`, connection: 'close' } }]);
  assert.strictEqual(out.rec.openedWith.ctx.remoteSocket, SOCK);
  assert.match(out.stdout, /Clodex web GUI:/);
});

test('web on a socket file: a page that resets the first tries is asked again', async (t) => {
  let n = 0;
  const port = await listening(t, net.createServer((c) => {
    if (++n < 3) return c.destroy();
    c.once('data', () => c.write('HTTP/1.1 401 Unauthorized\r\n'));
  }));
  const out = await runSocketWeb(t, port, { io: { answerOpts: { ...FAST, tryMs: 1000, totalMs: 5000 } } });
  assert.strictEqual(n, 3);
  assert.strictEqual(out.events.length, 1);
});

const PATIENT = { tryMs: 1000, totalMs: 200, pauseMs: 5 };
const SILENT = { tryMs: 40, totalMs: 1000, pauseMs: 5 };
for (const [label, onConn, answerOpts = FAST] of [
  ['accepts and closes', (c) => c.end(), PATIENT],
  ['accepts and says nothing', () => {}, SILENT],
  ['sends half a status line', (c) => c.write('HTTP/1.1 200'), SILENT],
  ['answers something that is not HTTP', (c) => c.write('SSH-2.0-x\r\n'), PATIENT],
  ['sends a line without an end', (c) => c.write('H'.repeat(2000)), PATIENT],
]) {
  test(`web on a socket file: a far end that ${label} fails by the fixed text, closes the forward and opens nothing`, async (t) => {
    let conns = 0;
    const port = await listening(t, net.createServer((c) => { conns++; onConn(c); }));
    const out = await runSocketWeb(t, port, { io: { answerOpts } });
    assert.strictEqual(out.code, 3);
    assert.ok(out.stderr.includes(NO_ANSWER));
    assert.ok(!out.stderr.includes(SOCK));
    assert.strictEqual(out.stdout, '');
    assert.deepStrictEqual(out.events, []);
    assert.strictEqual(out.rec.closed, true);
    assert.ok(conns > 1, `asked ${conns} times`);
  });
}

test('web on a socket file: --no-open still needs the answer', async (t) => {
  const port = await listening(t, net.createServer((c) => c.end()));
  const out = await runSocketWeb(t, port, { args: ['--no-open'] });
  assert.strictEqual(out.code, 3);
  assert.ok(out.stderr.includes(NO_ANSWER));
});

for (const [label, end, code] of [
  ['a signal', (transport, out) => out.fire(), 0],
  ['the end of the tunnel', (transport) => transport.die(), 3],
]) {
  test(`web on a socket file: ${label} ends the wait for an answer at once`, async (t) => {
    let fire;
    let gone;
    const closed = new Promise((r) => { gone = r; });
    const port = await listening(t, net.createServer((c) => { c.on('close', gone); fire(); }));
    const out = await runSocketWeb(t, port, { io: (transport, o) => {
      fire = () => end(transport, o);
      return { answerOpts: { tryMs: 3000, totalMs: 3000, pauseMs: 5 } };
    } });
    assert.strictEqual(await Promise.race([closed.then(() => 'closed'), new Promise((r) => setTimeout(() => r('left open'), 1000))]), 'closed');
    assert.strictEqual(out.code, code);
    assert.strictEqual(out.rec.closed, true);
    assert.strictEqual(out.stdout, '');
    assert.ok(out.stderr.includes(`${WAITING}\n`));
    assert.ok(!out.stderr.includes(NO_ANSWER));
    assert.deepStrictEqual(out.events, []);
  });
}

test('waitForAnswer: a try gets 2 s and the whole wait 20 s', async (t) => {
  assert.deepStrictEqual([ANSWER_TRY_MS, ANSWER_TOTAL_MS], [2000, 20000]);
  const port = await listening(t, net.createServer(() => {}));
  let now = 0;
  const asked = [];
  const realTimeout = setTimeout;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { asked.push(ms); now += ms; return realTimeout(fn, 5); });
  assert.strictEqual(await waitForAnswer(port, { signal: new AbortController().signal, pauseMs: 0 }), false);
  assert.deepStrictEqual(asked, Array(10).fill(2000));
});

test('web on a port: never asks before it opens the browser', async (t) => {
  let conns = 0;
  const port = await listening(t, net.createServer((c) => { conns++; c.end(); }));
  const transport = fakeTransport();
  const p = runWeb(['--port', String(port)], { transport, io: { probe: false } });
  await new Promise((r) => setTimeout(r, 30));
  transport.die();
  const out = await p;
  assert.strictEqual(out.browserSpawns.length, 1);
  assert.strictEqual(conns, 0);
});
