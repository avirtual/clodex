'use strict';
// port-forward.test.js — the foreground-tunnel verb WITHOUT real ssh/aws. Spec
// parsing, url-kind rejection, the `web` sugar, the signal→exit-0 hold, and the
// tunnel-died→CONNECT path — all driven through injected openTransport/onSignal
// seams so nothing touches the network.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/main');
const { parseForwardSpec } = require('../src/port-forward');

const NOFILE = path.join(os.tmpdir(), 'nonexistent-clodexctl-pf', 'contexts.json');

// A fake transport whose waitExit is controllable — resolve it to simulate the
// tunnel child dying; leave it pending to simulate a healthy hold.
function fakeTransport({ stderr = '' } = {}) {
  let resolveExit;
  const rec = { closed: false, openedWith: null };
  const t = {
    localPort: null, // filled per-open below
    close() { rec.closed = true; },
    stderr: () => stderr,
    waitExit: () => new Promise((r) => { resolveExit = r; }),
  };
  return { t, rec, die: () => resolveExit && resolveExit() };
}

// Drive main.run for `port-forward SPEC` with an ssh ctx from flags + injected
// seams. Returns { code, stdout, stderr, rec, fireSignal }.
async function runPF(spec, { ctxFlags = ['--ssh', 'user@box'], transport, onSignalCapture } = {}) {
  let stdout = '', stderr = '';
  let signalCb = null;
  const { t, rec } = transport || fakeTransport();
  const code = await run(['port-forward', spec, ...ctxFlags], {
    stdout: (s) => (stdout += s),
    stderr: (s) => (stderr += s),
    env: {},
    contextsFile: NOFILE,
    openTransport: async (ctx, opts) => {
      rec.openedWith = { ctx, opts };
      t.localPort = opts.localPort;
      return t;
    },
    onSignal: (cb) => { signalCb = cb; if (onSignalCapture) onSignalCapture(() => cb()); return () => {}; },
  });
  return { code, stdout, stderr, rec, fireSignal: () => signalCb && signalCb() };
}

// ── parseForwardSpec (pure) ──────────────────────────────────────────────────

test('parseForwardSpec: LOCAL:REMOTE numeric', () => {
  assert.deepStrictEqual(parseForwardSpec('8080:7900', {}), { local: 8080, remote: 7900, remoteLabel: '7900' });
});

test('parseForwardSpec: web sugar → wire+1 by default', () => {
  const r = parseForwardSpec('8080:web', { remotePort: 7900 });
  assert.strictEqual(r.remote, 7901);
  assert.strictEqual(r.remoteLabel, 'web(7901)');
});

test('parseForwardSpec: web sugar honors an explicit ctx.webPort', () => {
  assert.strictEqual(parseForwardSpec('8080:web', { remotePort: 7900, webPort: 9000 }).remote, 9000);
});

test('parseForwardSpec: web sugar defaults wire to 7900 when ctx has no remotePort', () => {
  assert.strictEqual(parseForwardSpec('8080:web', {}).remote, 7901);
});

test('parseForwardSpec: rejects a missing colon', () => {
  assert.throws(() => parseForwardSpec('8080', {}), (e) => e.exitCode === 2);
});

test('parseForwardSpec: rejects an empty half', () => {
  assert.throws(() => parseForwardSpec('8080:', {}), (e) => e.exitCode === 2);
  assert.throws(() => parseForwardSpec(':7900', {}), (e) => e.exitCode === 2);
});

test('parseForwardSpec: rejects a non-numeric / out-of-range port', () => {
  assert.throws(() => parseForwardSpec('8080:notaport', {}), (e) => e.exitCode === 2);
  assert.throws(() => parseForwardSpec('0:7900', {}), (e) => e.exitCode === 2);
  assert.throws(() => parseForwardSpec('8080:70000', {}), (e) => e.exitCode === 2);
});

const SOCK = '/run/user/1000/clodex-web/web.sock';
const BAD_WEB_SOCKET = 'this context has an invalid webSocket: it must be the absolute path of a .sock file';

test('parseForwardSpec: web on a context with webSocket is a socket target, also beside a webPort', () => {
  const want = { local: 8081, remote: { socket: SOCK }, remoteLabel: 'web(socket file)' };
  assert.deepStrictEqual(parseForwardSpec('8081:web', { webSocket: SOCK }), want);
  assert.deepStrictEqual(parseForwardSpec('8081:web', { webSocket: SOCK, webPort: 9000, remotePort: 7900 }), want);
});

test('parseForwardSpec: a numeric REMOTE ignores webSocket', () => {
  assert.deepStrictEqual(parseForwardSpec('8081:7900', { webSocket: SOCK }), { local: 8081, remote: 7900, remoteLabel: '7900' });
});

test('parseForwardSpec: an invalid webSocket is a usage error by a fixed text, never a port', () => {
  for (const webSocket of ['', null, 0, false, 7901, {}, 'web.sock', '/run/a:b.sock', '/run/../web.sock', '-oProxyCommand=x.sock']) {
    assert.throws(() => parseForwardSpec('8081:web', { webSocket, webPort: 9000 }),
      (e) => { assert.strictEqual(e.exitCode, 2); assert.strictEqual(e.message, BAD_WEB_SOCKET); return true; }, JSON.stringify(webSocket));
  }
});

function storeWith(t, node) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodexctl-pf-sock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'contexts.json');
  fs.writeFileSync(file, JSON.stringify({ current: 'n', contexts: { n: node } }), { mode: 0o600 });
  return file;
}

async function runStored(t, node, spec) {
  const transport = fakeTransport();
  let stdout = '', stderr = '';
  const code = await run(['port-forward', spec], {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile: storeWith(t, node),
    openTransport: async (ctx, opts) => { transport.rec.openedWith = { ctx, opts }; transport.t.localPort = opts.localPort; return transport.t; },
    onSignal: (cb) => { setTimeout(cb, 10); return () => {}; },
  });
  return { code, stdout, stderr, rec: transport.rec };
}

test('port-forward: <local>:web hands the stored socket to the transport and says it is a socket file', async (t) => {
  const out = await runStored(t, { ssh: 'user@box', webSocket: SOCK }, '8081:web');
  assert.strictEqual(out.code, 0);
  assert.deepStrictEqual(out.rec.openedWith.ctx, { ssh: 'user@box', webSocket: SOCK, name: 'n', remoteSocket: SOCK });
  assert.strictEqual(out.stdout, 'forwarding 127.0.0.1:8081 -> user@box:web(socket file) — Ctrl-C to stop\n');
});

test('port-forward: a numeric REMOTE never carries a socket target to the transport', async (t) => {
  const out = await runStored(t, { ssh: 'user@box', webSocket: SOCK, remoteSocket: SOCK }, '8081:7900');
  assert.strictEqual(out.code, 0);
  assert.deepStrictEqual(out.rec.openedWith.ctx, { ssh: 'user@box', webSocket: SOCK, name: 'n', remotePort: 7900 });
});

test('port-forward: an invalid stored webSocket opens nothing and prints the fixed text only', async (t) => {
  const out = await runStored(t, { ssh: 'user@box', webSocket: '/run/a:b.sock', webPort: 9000 }, '8081:web');
  assert.strictEqual(out.code, 2);
  assert.strictEqual(out.rec.openedWith, null);
  assert.ok(out.stderr.includes(BAD_WEB_SOCKET));
  assert.ok(!out.stderr.includes('/run/'));
});

// ── the verb end-to-end (seamed) ─────────────────────────────────────────────

test('port-forward: prints the kubectl-style local address banner once up', async () => {
  const transport = fakeTransport();
  const p = runPF('8080:7900', { transport });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const out = await p;
  assert.match(out.stdout, /forwarding 127\.0\.0\.1:8080 -> user@box:7900 — Ctrl-C to stop/);
});

test('port-forward: opens the transport with remotePort=REMOTE and localPort=LOCAL', async () => {
  const transport = fakeTransport();
  const p = runPF('12345:7900', { transport });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  await p;
  assert.strictEqual(transport.rec.openedWith.ctx.remotePort, 7900);
  assert.strictEqual(transport.rec.openedWith.ctx.ssh, 'user@box');
  assert.strictEqual(transport.rec.openedWith.opts.localPort, 12345);
  assert.strictEqual(transport.rec.closed, true);
});

test('port-forward: signal releases the hold with exit 0', async () => {
  const transport = fakeTransport();
  const res = await runPF('8080:7900', { transport, onSignalCapture: (fire) => setTimeout(fire, 10) });
  assert.strictEqual(res.code, 0);
  assert.strictEqual(transport.rec.closed, true);
});

test('port-forward: tunnel death exits CONNECT with the child stderr', async () => {
  const transport = fakeTransport({ stderr: 'ssh: connection refused' });
  const p = runPF('8080:7900', { transport });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const res = await p;
  assert.strictEqual(res.code, 3); // EXIT.CONNECT
  assert.match(res.stderr, /tunnel closed/);
  assert.match(res.stderr, /connection refused/);
});

test('port-forward: web sugar forwards wire+1', async () => {
  const transport = fakeTransport();
  const p = runPF('8080:web', { transport, ctxFlags: ['--ssh', 'user@box', '--remote-port', '7900'] });
  await new Promise((r) => setTimeout(r, 10));
  transport.die();
  const res = await p;
  assert.strictEqual(transport.rec.openedWith.ctx.remotePort, 7901);
  assert.match(res.stdout, /-> user@box:web\(7901\)/);
});

test('port-forward: a url (direct) context is rejected — nothing to forward', async () => {
  let stderr = '';
  const code = await run(['port-forward', '8080:7900', '--url', 'http://h:7900'], {
    stdout: () => {}, stderr: (s) => (stderr += s), env: {}, contextsFile: NOFILE,
    openTransport: async () => { throw new Error('should not open a transport for a url ctx'); },
  });
  assert.strictEqual(code, 2); // EXIT.USAGE
  assert.match(stderr, /nothing to forward|url context/);
});

// ── the leak fixes: SIGHUP disposition + the signal-during-open window ───────

test('port-forward: default signal install covers SIGHUP (terminal death must not orphan the tunnel)', () => {
  // Drive installSignal WITHOUT the io.onSignal seam so the real process.on
  // path runs, and pin that all three signals gain (and then lose) a handler.
  const { installSignal } = require('../src/port-forward');
  const before = {};
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) before[sig] = process.listenerCount(sig);
  const off = installSignal(null, () => {});
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    assert.strictEqual(process.listenerCount(sig), before[sig] + 1, `${sig} handler installed`);
  }
  off();
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    assert.strictEqual(process.listenerCount(sig), before[sig], `${sig} handler removed`);
  }
});

test('port-forward: a signal DURING the transport open exits 0 and closes the late transport', async () => {
  // The open dangles until we let it finish; the signal fires first. The verb
  // must return 0 immediately and close the transport when it finally lands.
  const rec = { closed: false };
  let landTransport;
  const t = {
    localPort: 8080,
    close() { rec.closed = true; },
    stderr: () => '',
    waitExit: () => new Promise(() => {}),
  };
  let fire;
  const code = await run(['port-forward', '8080:7900', '--ssh', 'user@box'], {
    stdout: () => {}, stderr: () => {}, env: {}, contextsFile: NOFILE,
    openTransport: () => new Promise((res) => { landTransport = () => res(t); }),
    onSignal: (cb) => { fire = cb; setTimeout(() => cb(), 10); return () => {}; },
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.closed, false, 'transport not landed yet');
  landTransport();
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(rec.closed, true, 'late-landing transport closed');
});

// ── the silent-death keep-alive probe ────────────────────────────────────────

const { startProbe } = require('../src/port-forward');

test('startProbe: consecutive failures declare death; one failure does not', async () => {
  // fetchFn fails twice then would succeed — but with fails=2 the second
  // failure already declares death.
  let calls = 0;
  const probe = startProbe({
    url: 'http://127.0.0.1:1/',
    fetchFn: async () => { calls++; throw new Error('down'); },
    intervalMs: 5, fails: 2,
  });
  const outcome = await probe.dead;
  assert.strictEqual(outcome.reason, 'probe-dead');
  assert.strictEqual(calls, 2);
  probe.stop();
});

test('startProbe: any HTTP response resets the failure count (401 counts as alive)', async () => {
  // fail, respond, fail, respond… never two consecutive failures → dead never
  // fires within the window.
  let calls = 0;
  let dead = false;
  const probe = startProbe({
    url: 'http://127.0.0.1:1/',
    fetchFn: async () => { if (++calls % 2) throw new Error('blip'); return { status: 401 }; },
    intervalMs: 5, fails: 2,
  });
  probe.dead.then(() => { dead = true; });
  await new Promise((r) => setTimeout(r, 80));
  probe.stop();
  assert.strictEqual(dead, false, 'alternating blips never declare death');
  assert.ok(calls >= 4, 'probe kept polling');
});

test('port-forward: probe death ends the hold with CONNECT and an honest message', async () => {
  const transport = fakeTransport();
  let stdout = '', stderr = '';
  const code = await run(['port-forward', '8080:7900', '--ssh', 'user@box', '--probe-http'], {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile: NOFILE,
    openTransport: async (ctx, opts) => { transport.t.localPort = opts.localPort; return transport.t; },
    onSignal: () => () => {},
    probeOpts: { intervalMs: 5, fails: 2 },
    probeFetch: async () => { throw new Error('data channel dead'); },
  });
  assert.strictEqual(code, 3); // EXIT.CONNECT
  assert.match(stderr, /stopped answering/);
  assert.strictEqual(transport.rec.closed, true, 'tunnel closed on probe death');
});

test('port-forward: no probe without --probe-http (a non-HTTP remote must not be probed)', async () => {
  let probed = false;
  const transport = fakeTransport();
  const p = run(['port-forward', '8080:7900', '--ssh', 'user@box'], {
    stdout: () => {}, stderr: () => {}, env: {}, contextsFile: NOFILE,
    openTransport: async (ctx, opts) => { transport.t.localPort = opts.localPort; return transport.t; },
    onSignal: () => () => {},
    probeOpts: { intervalMs: 5, fails: 1 },
    probeFetch: async () => { probed = true; throw new Error('down'); },
  });
  await new Promise((r) => setTimeout(r, 40));
  transport.die();
  await p;
  assert.strictEqual(probed, false, 'probe never armed without the flag');
});
