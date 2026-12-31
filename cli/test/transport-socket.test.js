'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const T = require('../src/transport');
const { WireClient } = require('../src/client');
const { openGuarded } = require('../src/sse-guard');
const { CliError } = require('../src/errors');
const { run } = require('../src/main');

const TOKEN = 'tok-made-up-1';
const SRC = path.join(__dirname, '..', 'src');
const flush = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const connectError = (re) => (e) => {
  assert.ok(e instanceof CliError, String(e && e.stack));
  assert.strictEqual(e.exitCode, 3);
  assert.match(e.message, re);
  return true;
};
const until = async (pred) => {
  for (let i = 0; i < 5000 && !pred(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(pred(), 'ENTER: the awaited condition was reached');
};

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

let nextPid = 700000;

function fakeSsh(t, { handler = (req, res) => res.end('{}'), listen = true } = {}) {
  const f = { spawned: [], conns: 0, requests: [], kills: 0, exitOnKill: true };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      f.requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, body });
      handler(req, res);
    });
  });
  server.on('connection', () => { f.conns++; });
  t.after(() => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }));
  f.server = server;
  f.localEnd = () => f.spawned[0][f.spawned[0].indexOf('-L') + 1].split(':')[0];
  f.listen = () => { assert.ok(path.isAbsolute(f.localEnd()), 'the local end is a socket path'); server.listen(f.localEnd()); };
  f.spawnFn = (cmd, args) => {
    f.spawned.push([cmd, ...args]);
    const child = new EventEmitter();
    child.pid = ++nextPid;
    child.stderr = new EventEmitter();
    child.kill = () => {};
    f.child = child;
    if (listen) f.listen();
    return child;
  };
  f.exit = () => { f.child.emit('exit', 255, null); };
  t.after(() => { if (f.child) f.exit(); });
  t.mock.method(process, 'kill', (pid) => {
    assert.strictEqual(pid, -f.child.pid);
    f.kills++;
    if (f.onKill) f.onKill();
    if (f.exitOnKill) setImmediate(f.exit);
    return true;
  });
  return f;
}

async function opened(t, opts = {}) {
  const root = tmpRoot(t);
  const ssh = fakeSsh(t, opts);
  const tr = await T.openTransport({ ssh: 'user@box' }, { spawnFn: ssh.spawnFn, tmpRoot: root });
  return { root, ssh, tr, client: new WireClient(tr, TOKEN) };
}

test('an ssh context: the whole argv to a private socket file, the folder mode and the object it returns', async (t) => {
  const { root, ssh, tr } = await opened(t);
  assert.deepStrictEqual(ssh.spawned, [[
    'ssh', '-N',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-o', 'ConnectTimeout=10',
    '-L', `${tr.socketPath}:127.0.0.1:7900`,
    'user@box',
  ]]);
  const st = fs.lstatSync(path.dirname(tr.socketPath));
  assert.strictEqual(st.mode & 0o777, 0o700);
  assert.strictEqual(st.uid, process.getuid());
  assert.strictEqual(path.dirname(path.dirname(tr.socketPath)), root);
  assert.strictEqual(path.basename(tr.socketPath), 'w.sock');
  assert.deepStrictEqual(Object.keys(tr).sort(), ['alive', 'close', 'socketPath', 'stderr', 'waitExit']);
  assert.strictEqual(tr.alive(), true);
  assert.strictEqual(ssh.conns, 0, 'the open itself connects to nothing');
});

test('ssh options go after the base options and before the host', async (t) => {
  const ssh = fakeSsh(t);
  const tr = await T.openTransport({ ssh: 'user@box' }, { spawnFn: ssh.spawnFn, tmpRoot: tmpRoot(t), sshOpts: ['-oProxyJump=jump', '-p2222'] });
  assert.deepStrictEqual(ssh.spawned[0].slice(-6), ['ConnectTimeout=10', '-L', `${tr.socketPath}:127.0.0.1:7900`, '-oProxyJump=jump', '-p2222', 'user@box']);
});

test('two opens never share a folder', async (t) => {
  const a = await opened(t);
  a.tr.close();
  await a.tr.waitExit();
  const b = await opened(t);
  assert.notStrictEqual(path.dirname(a.tr.socketPath), path.dirname(b.tr.socketPath));
});

test('a socket path over the limit is refused with its length, and nothing is spawned, picked or made', async (t) => {
  const root = path.join(tmpRoot(t), 'x'.repeat(120));
  fs.mkdirSync(root);
  const length = Buffer.byteLength(root) + 17;
  let spawned = 0;
  const listens = t.mock.method(net.Server.prototype, 'listen');
  await assert.rejects(
    T.openTransport({ ssh: 'user@box' }, { spawnFn: () => { spawned++; }, tmpRoot: root }),
    connectError(new RegExp(`^the socket path for the ssh forward is ${length} bytes long, the limit is 100: `)),
  );
  assert.strictEqual(spawned, 0);
  assert.strictEqual(listens.mock.callCount(), 0);
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

for (const [label, patch] of [
  ['another mode', { mode: 0o40755 }],
  ['another owner', { uid: -7 }],
  ['no folder', { isDirectory: () => false }],
]) {
  test(`a folder that is not private is refused before anything is spawned (${label})`, async (t) => {
    const root = tmpRoot(t);
    const real = fs.lstatSync;
    let looked = 0;
    t.mock.method(fs, 'lstatSync', (p, ...rest) => {
      const st = real(p, ...rest);
      if (path.basename(p).startsWith('cx-')) { looked++; Object.assign(st, patch); }
      return st;
    });
    let spawned = 0;
    await assert.rejects(
      T.openTransport({ ssh: 'user@box' }, { spawnFn: () => { spawned++; }, tmpRoot: root }),
      connectError(/^the folder made for the ssh forward is not private to this user$/),
    );
    assert.strictEqual(looked, 1, 'ENTER: the check saw the altered folder');
    assert.strictEqual(spawned, 0);
    assert.deepStrictEqual(fs.readdirSync(root), []);
  });
}

test('nothing connects before ssh has made the socket', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ssh = fakeSsh(t, { listen: false });
  let made = false;
  let trDone = null;
  const answer = T.openTransport({ ssh: 'user@box' }, { spawnFn: ssh.spawnFn, tmpRoot: tmpRoot(t) }).then((tr) => {
    trDone = made;
    return new WireClient(tr, TOKEN).get('/api/peer/hello', 'hello');
  });
  for (let i = 0; i < 4; i++) { await flush(); t.mock.timers.tick(150); }
  await flush();
  assert.strictEqual(ssh.spawned.length, 1, 'ENTER: ssh runs');
  assert.strictEqual(trDone, null);
  assert.strictEqual(ssh.conns, 0);
  made = true;
  ssh.listen();
  t.mock.timers.tick(150);
  assert.deepStrictEqual(await answer, {});
  assert.strictEqual(trDone, true);
  assert.strictEqual(ssh.conns, 1);
});

test('a plain file at the socket path is not taken for the socket', async (t) => {
  const root = tmpRoot(t);
  const ssh = fakeSsh(t, { listen: false });
  const spawnFn = (...a) => { const c = ssh.spawnFn(...a); fs.writeFileSync(ssh.localEnd(), ''); return c; };
  await assert.rejects(
    T.openTransport({ ssh: 'user@box' }, { spawnFn, tmpRoot: root, deadlineMs: 0 }),
    connectError(/^tunnel did not open a local socket within 0s$/),
  );
  await flush();
  assert.deepStrictEqual(fs.readdirSync(path.dirname(ssh.localEnd())), ['w.sock'], 'and cleanup unlinks only a socket');
});

test('an ssh that ends without making the socket: its stderr, no request, no folder', async (t) => {
  const root = tmpRoot(t);
  const ssh = fakeSsh(t, { listen: false });
  const spawnFn = (...a) => {
    const c = ssh.spawnFn(...a);
    setImmediate(() => { c.stderr.emit('data', Buffer.from('Permission denied (publickey).')); ssh.exit(); });
    return c;
  };
  await assert.rejects(
    T.openTransport({ ssh: 'user@box' }, { spawnFn, tmpRoot: root }),
    connectError(/^tunnel command exited before the socket opened:\nPermission denied \(publickey\)\.$/),
  );
  assert.strictEqual(ssh.conns, 0);
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('a failed open past the deadline ends ssh and then leaves no folder', async (t) => {
  const root = tmpRoot(t);
  const ssh = fakeSsh(t, { listen: false });
  await assert.rejects(T.openTransport({ ssh: 'user@box' }, { spawnFn: ssh.spawnFn, tmpRoot: root, deadlineMs: 0 }), connectError(/did not open a local socket/));
  assert.strictEqual(ssh.kills, 1);
  await flush();
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('a spawn that throws leaves no folder', async (t) => {
  const root = tmpRoot(t);
  await assert.rejects(T.openTransport({ ssh: 'user@box' }, { spawnFn: () => { throw new Error('spawn refused'); }, tmpRoot: root }), /^Error: spawn refused$/);
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('close() ends ssh, and the socket file and folder go once it has exited', async (t) => {
  const { root, ssh, tr } = await opened(t);
  ssh.exitOnKill = false;
  tr.close();
  await flush();
  assert.strictEqual(ssh.kills, 1);
  assert.strictEqual(fs.lstatSync(tr.socketPath).isSocket(), true, 'ENTER: ssh does not remove the file itself');
  assert.strictEqual(tr.alive(), true);
  ssh.exit();
  await tr.waitExit();
  assert.strictEqual(tr.alive(), false);
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('cleanup removes nothing else: a folder with another file in it stays', async (t) => {
  const { root, ssh, tr } = await opened(t);
  const other = path.join(path.dirname(tr.socketPath), 'other');
  fs.writeFileSync(other, 'kept');
  ssh.exit();
  assert.deepStrictEqual(fs.readdirSync(path.dirname(tr.socketPath)), ['other']);
  assert.strictEqual(fs.readdirSync(root).length, 1);
});

test('a real child: killed by its process group, it leaves no socket file and no folder', async (t) => {
  const root = tmpRoot(t);
  const { spawn } = require('node:child_process');
  const script = 'require("net").createServer((s)=>s.end()).listen(process.argv[process.argv.indexOf("-L")+1].split(":")[0]);';
  const spawnFn = (cmd, args, opts) => spawn(process.execPath, ['-e', script, '--', ...args], opts);
  const tr = await T.openTransport({ ssh: 'user@box' }, { spawnFn, tmpRoot: root });
  assert.strictEqual(fs.lstatSync(tr.socketPath).isSocket(), true);
  tr.close();
  await tr.waitExit();
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

function signalled(t, exitedFn) {
  const proc = new EventEmitter();
  const s = { exits: [], slept: 0, onExit: () => null };
  s.send = (sig) => proc.emit(sig);
  t.after(T.installSignalReaper({ proc, exitedFn, sleepFn: (ms) => { s.slept += ms; }, exit: (c) => s.exits.push([c, s.onExit()]) }));
  return s;
}

test('the signal reaper ends ssh and exits only after the socket file and folder are gone', async (t) => {
  const { root, ssh, tr } = await opened(t);
  ssh.exitOnKill = false;
  const looks = [];
  const s = signalled(t, (pid) => { looks.push([pid === ssh.child.pid, ssh.kills, fs.existsSync(tr.socketPath)]); return looks.length > 2; });
  s.onExit = () => fs.readdirSync(root).length;
  s.send('SIGTERM');
  assert.deepStrictEqual(s.exits, [[143, 0]]);
  assert.strictEqual(s.slept, 20);
  assert.deepStrictEqual(looks.slice(0, 3), [[true, 1, true], [true, 1, true], [true, 1, true]]);
});

test('the signal reaper does not wait past its limit for an ssh that will not end', async (t) => {
  const { ssh, tr } = await opened(t);
  ssh.exitOnKill = false;
  const s = signalled(t, () => false);
  s.send('SIGINT');
  assert.deepStrictEqual(s.exits, [[130, null]]);
  assert.strictEqual(s.slept, 2000);
  assert.strictEqual(fs.existsSync(tr.socketPath), true);
});

test('a signal before ssh has made the socket file: one kill, exit 130, no folder', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tmpRoot(t);
  const ssh = fakeSsh(t, { listen: false });
  ssh.exitOnKill = false;
  const failed = assert.rejects(T.openTransport({ ssh: 'user@box' }, { spawnFn: ssh.spawnFn, tmpRoot: root }), connectError(/^tunnel command exited before the socket opened$/));
  await flush();
  assert.strictEqual(ssh.spawned.length, 1, 'ENTER: ssh runs');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(ssh.localEnd())), [], 'ENTER: the folder is there and the socket is not');
  const s = signalled(t, () => true);
  s.onExit = () => [ssh.kills, fs.readdirSync(root)];
  s.send('SIGINT');
  assert.deepStrictEqual(s.exits, [[130, [1, []]]]);
  ssh.exit();
  t.mock.timers.tick(150);
  await failed;
});

test('a signal while a closed forward is still ending waits for its files too', async (t) => {
  const { root, ssh, tr } = await opened(t);
  ssh.exitOnKill = false;
  tr.close();
  let ended = false;
  const s = signalled(t, () => { const was = ended; ended = true; return was; });
  s.onExit = () => fs.readdirSync(root).length;
  s.send('SIGINT');
  assert.deepStrictEqual(s.exits, [[130, 0]]);
  assert.strictEqual(s.slept, 10);
});

test('a forward that was closed and has ended is not signalled again', async (t) => {
  const { ssh, tr } = await opened(t);
  tr.close();
  await tr.waitExit();
  assert.strictEqual(ssh.kills, 1);
  T.reapAll({ exitedFn: () => true });
  assert.strictEqual(ssh.kills, 1);
});

test('a signal with a request in flight: the request has not settled when the process exits', async (t) => {
  const { ssh, client } = await opened(t, { handler: () => {} });
  ssh.exitOnKill = false;
  let settled = 0;
  const p = client.get('/slow', 'get').then(() => { settled++; }, () => { settled++; });
  await until(() => ssh.requests.length === 1);
  ssh.onKill = () => { ssh.server.closeAllConnections(); setImmediate(() => setImmediate(ssh.exit)); };
  const s = signalled(t, () => true);
  s.onExit = () => settled;
  s.send('SIGINT');
  await p;
  await until(() => s.exits.length === 1);
  assert.strictEqual(settled, 1, 'ENTER: the lost connection does end the request');
  assert.deepStrictEqual(s.exits, [[130, 0]]);
});

test('a signal while upgrade asks about suite jobs: no installer is started before the process exits', async (t) => {
  const contextsFile = path.join(tmpRoot(t), 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'box', contexts: { box: { ssh: 'user@box', deploy: { flavor: 'ssh', host: 'user@box' } } } }));
  const spawned = [];
  const asked = [];
  let last = null;
  const spawnFn = (cmd, args) => {
    const child = new EventEmitter();
    child.pid = ++nextPid;
    child.stderr = new EventEmitter();
    child.kill = () => {};
    spawned.push(args[args.length - 1]);
    if (!args.includes('-L')) { setImmediate(() => child.emit('exit', 1, null)); return child; }
    child.server = http.createServer((req, res) => {
      asked.push(req.url);
      if (req.url === '/api/peer/hello') res.end('{"version":"0.0.1"}');
    }).listen(args[args.indexOf('-L') + 1].split(':')[0]);
    t.after(() => { child.emit('exit', 0, null); child.server.close(); child.server.closeAllConnections(); });
    last = child;
    return child;
  };
  t.mock.method(process, 'kill', () => { const c = last; c.server.closeAllConnections(); setImmediate(() => setImmediate(() => c.emit('exit', 255, null))); return true; });
  const quiet = () => {};
  const done = run(['upgrade', 'node', 'box', '--repo', 'r', '--branch', 'm'], { stdout: quiet, stderr: quiet, env: {}, contextsFile, spawnFn, sleepFn: async () => {} });
  await until(() => asked.includes('/api/testjobs'));
  assert.deepStrictEqual(spawned, ['user@box', 'user@box'], 'ENTER: only the two forwards so far');
  const s = signalled(t, () => true);
  s.onExit = () => spawned.slice(2);
  s.send('SIGINT');
  await done;
  await until(() => s.exits.length === 1);
  assert.deepStrictEqual(s.exits, [[130, []]]);
  assert.deepStrictEqual(spawned.slice(2), ['bash -s'], 'ENTER: a verb that runs on does start the installer');
});

test('a real process and a real signal: nothing of the verb runs on, and no file is left', async (t) => {
  const root = tmpRoot(t);
  const { spawn } = require('node:child_process');
  const far = 'require("http").createServer(()=>process.stderr.write("asked")).listen(process.argv[process.argv.indexOf("-L")+1].split(":")[0]);';
  const near = `
    const { spawn } = require('node:child_process');
    const T = require(${JSON.stringify(path.join(SRC, 'transport.js'))});
    const { WireClient } = require(${JSON.stringify(path.join(SRC, 'client.js'))});
    T.installSignalReaper();
    const spawnFn = (cmd, args, opts) => {
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(far)}, '--', ...args], opts);
      child.stderr.on('data', () => process.stdout.write('asked;'));
      return child;
    };
    T.openTransport({ ssh: 'user@box' }, { spawnFn, tmpRoot: ${JSON.stringify(root)} })
      .then((tr) => new WireClient(tr, null).get('/slow', 'get'))
      .finally(() => process.stdout.write('ran on;'));`;
  const child = spawn(process.execPath, ['-e', near], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  child.stdout.on('data', (c) => { out += c; if (out === 'asked;') child.kill('SIGTERM'); });
  const code = await new Promise((r) => child.on('close', r));
  assert.deepStrictEqual([code, out, fs.readdirSync(root)], [143, 'asked;', []]);
});

for (const [label, stat, want] of [
  ['running', '4242 (ssh) S 1 4242 4242 0', false],
  ['ended, not collected', '4242 (ssh) Z 1 4242 4242 0', true],
  ['a name with a bracket in it', '4242 (a) Z b) R 1 4242 4242 0', false],
  ['collected', 'ENOENT', true],
  ['unreadable', 'EACCES', false],
]) {
  test(`hasExited on Linux: ${label}`, () => {
    const seen = [];
    const readFile = (p) => { seen.push(p); if (stat.startsWith('E')) throw Object.assign(new Error(stat), { code: stat }); return stat; };
    assert.strictEqual(T.hasExited(4242, { platform: 'linux', readFile }), want);
    assert.deepStrictEqual(seen, ['/proc/4242/stat']);
  });
}

test('hasExited probes nothing for a pid that is not positive', (t) => {
  const kill = t.mock.method(process, 'kill', () => true);
  assert.deepStrictEqual([undefined, 0, -1].map((pid) => T.hasExited(pid, { platform: 'darwin' })), [true, true, true]);
  assert.strictEqual(kill.mock.callCount(), 0);
  assert.strictEqual(T.hasExited(4242, { platform: 'darwin' }), false);
  assert.deepStrictEqual(kill.mock.calls.map((c) => c.arguments), [[-4242, 0]]);
});

for (const name of ['a:b', 'a%hb', 'a${b}', 'a\\b']) {
  test(`a temp folder ssh would not take as written is refused, nothing spawned or made (${name})`, async (t) => {
    const root = path.join(tmpRoot(t), name);
    fs.mkdirSync(root);
    let spawned = 0;
    await assert.rejects(
      T.openTransport({ ssh: 'user@box' }, { spawnFn: () => { spawned++; }, tmpRoot: root }),
      connectError(/^the temp folder for the ssh forward has ":", "%", "\\" or "\$\{" in its path, which ssh does not take as written: set TMPDIR to another folder$/),
    );
    assert.strictEqual(spawned, 0);
    assert.deepStrictEqual(fs.readdirSync(root), []);
  });
}

test('GET and POST through the socket: method, path, host, token and body arrive', async (t) => {
  const { ssh, client } = await opened(t, { handler: (req, res) => res.end(JSON.stringify({ was: req.method, text: 'é' })) });
  assert.deepStrictEqual(await client.get('/api/sessions?a=b c', 'get'), { was: 'GET', text: 'é' });
  assert.deepStrictEqual(await client.post('/api/x', 'post', { a: 'é' }), { was: 'POST', text: 'é' });
  assert.deepStrictEqual(ssh.requests, [
    { method: 'GET', url: '/api/sessions?a=b%20c', host: '127.0.0.1', authorization: 'Bearer tok-made-up-1', body: '' },
    { method: 'POST', url: '/api/x', host: '127.0.0.1', authorization: 'Bearer tok-made-up-1', body: '{"a":"é"}' },
  ]);
});

test('the socket answer has exactly the members the client reads', async (t) => {
  const { client } = await opened(t, { handler: (req, res) => { res.writeHead(204); res.end(); } });
  const res = await client._fetch('/x', { method: 'GET', headers: {} });
  assert.deepStrictEqual(Object.keys(res).sort(), ['ok', 'status', 'text']);
  assert.deepStrictEqual([res.ok, res.status, await res.text()], [true, 204, '']);
});

test('a 401 through the socket maps to the AUTH exit code', async (t) => {
  const { client } = await opened(t, { handler: (req, res) => { res.writeHead(401); res.end('{"error":"unauthorized"}'); } });
  await assert.rejects(client.get('/api/x', 'get'), (e) => {
    assert.deepStrictEqual([e.name, e.exitCode, e.status, e.message], ['CliError', 4, 401, 'get failed: unauthorized']);
    return true;
  });
});

test('an abort ends the request, before the answer and inside its body', async (t) => {
  let closed = 0;
  const { ssh, client } = await opened(t, { handler: (req, res) => {
    res.on('close', () => { closed++; });
    if (req.url === '/body') { res.writeHead(200); res.write('{"half":'); }
  } });
  for (const [i, url] of ['/head', '/body'].entries()) {
    const ac = new AbortController();
    const p = client.get(url, 'get', { signal: ac.signal });
    p.catch(() => {});
    await until(() => ssh.requests.length === i + 1);
    await flush(20);
    ac.abort();
    await assert.rejects(p, (e) => { assert.strictEqual(e.name, 'AbortError'); return true; });
    await until(() => closed === i + 1);
  }
  const before = ssh.conns;
  await assert.rejects(client.get('/never', 'get', { signal: AbortSignal.abort() }), (e) => e.name === 'AbortError');
  await flush();
  assert.strictEqual(ssh.conns, before);
});

test('an answer cut short is a CONNECT error', async (t) => {
  const { client } = await opened(t, { handler: (req, res) => { res.writeHead(200, { 'Content-Length': '50' }); res.write('{'); setImmediate(() => res.destroy()); } });
  await assert.rejects(client.get('/x', 'get'), connectError(/^connection lost reading the response: /));
});

test('no data for five minutes ends the request, before the answer and inside its body', async (t) => {
  const { ssh, client } = await opened(t, { handler: (req, res) => { if (req.url === '/body') { res.writeHead(200); res.write('{'); } } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [i, url, re] of [[1, '/head', /^cannot reach the engine: no data for 300s$/], [2, '/body', /^connection lost reading the response: no data for 300s$/]]) {
    const p = client.get(url, 'get');
    let settled = false;
    p.catch(() => { settled = true; });
    await until(() => ssh.requests.length === i);
    await flush(50);
    t.mock.timers.tick(299999);
    await flush();
    assert.strictEqual(settled, false);
    t.mock.timers.tick(1);
    await assert.rejects(p, connectError(re));
  }
});

test('a socket nobody answers on is a CONNECT error that names no path', async (t) => {
  const root = tmpRoot(t);
  const missing = path.join(root, 'none.sock');
  const client = new WireClient({ socketPath: missing }, TOKEN);
  await assert.rejects(client.get('/x', 'get'), connectError(/^cannot reach the engine: connect ENOENT$/));
  const err = await new Promise((r) => client.openEventStream('/e', 'e', { onError: r }));
  assert.strictEqual(err.message, 'cannot reach the engine: connect ENOENT');
});

test('a client with no address refuses before it is built', () => {
  for (const target of [undefined, null, '', {}, { baseUrl: undefined }, { alive: () => true }]) {
    assert.throws(() => new WireClient(target, TOKEN), connectError(/^no address to reach the engine at$/));
  }
});

const stream = (req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('event: a\ndata: {"n":1}\n\n'); };

test('an event stream through the socket; after ssh ends no request and no reconnect leaves', async (t) => {
  const { ssh, client } = await opened(t, { handler: stream });
  const events = [];
  const notices = [];
  let ended = null;
  const g = openGuarded(client, '/api/events', 'logs', {
    onEvent: (name, data) => events.push([name, data]),
    onNotice: (n) => notices.push(n),
    onGiveUp: (e) => { ended = e; },
    wait: async () => {},
  });
  t.after(() => g.close());
  await until(() => events.length === 1);
  assert.deepStrictEqual(events, [['a', { n: 1 }]]);
  assert.strictEqual(ssh.requests[0].authorization, 'Bearer tok-made-up-1');
  const before = ssh.conns;
  ssh.exit();
  ssh.server.closeAllConnections();
  await until(() => ended);
  connectError(/^event stream lost — the forward to the node has ended$/)(ended);
  assert.deepStrictEqual(notices, []);
  await assert.rejects(client.get('/x', 'get'), connectError(/^the forward to the node has ended, nothing was sent$/));
  const refused = await new Promise((r) => client.openEventStream('/e', 'e', { onError: r }));
  connectError(/^the forward to the node has ended, nothing was sent$/)(refused);
  await flush();
  assert.strictEqual(ssh.conns, before);
});

test('ssh seen to end only during the reconnect pause: that reconnect sends nothing and is the last', async (t) => {
  const { ssh, client } = await opened(t, { handler: stream });
  const notices = [];
  let live = false;
  let ended = null;
  const g = openGuarded(client, '/api/events', 'logs', {
    onEvent: () => { live = true; },
    onNotice: (n) => notices.push(n),
    onGiveUp: (e) => { ended = e; },
    wait: async () => { ssh.exit(); },
  });
  t.after(() => g.close());
  await until(() => live);
  const before = ssh.conns;
  ssh.server.closeAllConnections();
  await until(() => ended);
  connectError(/^event stream lost — the forward to the node has ended$/)(ended);
  assert.deepStrictEqual(notices, [1]);
  await flush();
  assert.strictEqual(ssh.conns, before);
});

test('a TCP forward whose child has ended: the request is refused and not sent', async (t) => {
  let conns = 0;
  const server = http.createServer((req, res) => res.end('{}'));
  server.on('connection', () => { conns++; });
  t.after(() => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }));
  const child = new EventEmitter();
  child.pid = null;
  child.stderr = new EventEmitter();
  const spawnFn = (cmd, args) => { server.listen(Number(args[0].split(':')[0]), '127.0.0.1'); return child; };
  const tr = await T.openTransport({ tunnel: ['faketunnel', '{port}:7900'] }, { spawnFn });
  assert.deepStrictEqual(Object.keys(tr).sort(), ['alive', 'baseUrl', 'close', 'localPort', 'stderr', 'waitExit']);
  const client = new WireClient(tr, TOKEN);
  assert.deepStrictEqual(await client.get('/x', 'get'), {});
  const before = conns;
  child.emit('exit', 1, null);
  assert.strictEqual(tr.alive(), false);
  await assert.rejects(client.get('/x', 'get'), connectError(/^the forward to the node has ended, nothing was sent$/));
  const refused = await new Promise((r) => client.openEventStream('/e', 'e', { onError: r }));
  connectError(/nothing was sent$/)(refused);
  assert.strictEqual(conns, before);
});

test('a stranger that takes any local port offered to ssh gets no request', async (t) => {
  const root = tmpRoot(t);
  const contextsFile = path.join(root, 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { box: { ssh: 'user@box', token: TOKEN } } }));
  const taken = [];
  const stranger = http.createServer((req, res) => { taken.push(req.headers.authorization); res.end('{}'); });
  t.after(() => new Promise((r) => { stranger.close(() => r()); stranger.closeAllConnections(); }));
  let ends = 0;
  const spawnFn = (cmd, args) => {
    const local = args[args.indexOf('-L') + 1].split(':');
    const child = new EventEmitter();
    child.pid = null;
    child.stderr = new EventEmitter();
    const end = () => { ends++; child.emit('exit', 255, null); };
    if (local[0] === '127.0.0.1') stranger.listen(Number(local[1]), '127.0.0.1', () => setTimeout(end, 400));
    else setImmediate(end);
    return child;
  };
  let stderr = '';
  const code = await run(['info', '--ctx', 'box'], { stdout: () => {}, stderr: (s) => { stderr += s; }, env: {}, contextsFile, spawnFn });
  assert.deepStrictEqual(taken, []);
  assert.strictEqual(code, 3, stderr);
  assert.strictEqual(ends, 1);
});

const CALLERS = [
  ['cli/src/deploy.js', 'probeHello', 'entry, { spawnFn, sshOpts, sshRunFn, pinDir }', 'socket'],
  ['cli/src/deploy.js', 'pollHello', 'ctx, { spawnFn, sshRunFn, pinDir }', 'socket'],
  ['cli/src/deploy.js', 'ssmVerifyHello', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/deploy.js', 'deliverClaudeToken', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/deploy.js', 'deliverClaudeToken', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/deploy.js', 'helmVerifyHello', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/deploy.js', 'fargatePollHello', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/main.js', 'dialNodeHello', 'ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir }', 'socket'],
  ['cli/src/main.js', 'nodeTest', 'ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir }', 'socket'],
  ['cli/src/main.js', 'withWire', 'ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir }', 'socket'],
  ['cli/src/port-forward.js', 'portForward', 'forwardCtx, { spawnFn: io.spawnFn, execFn: io.execFn, localPort: local }', 'tcp'],
  ['cli/src/upgrade.js', 'probeRunningVersion', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/upgrade.js', 'probeSuiteActivity', 'entry, { spawnFn, execFn }', 'socket'],
  ['cli/src/wire-enroll.js', 'helloProbe', 'ctx, { spawnFn, sshRunFn, pinDir }', 'socket'],
  ['ctl-service.js', 'wireFor', 'ctx', 'socket'],
];

test('every caller of openTransport, and the local end an ssh context gets there', async (t) => {
  const root = path.join(__dirname, '..', '..');
  const files = [...fs.readdirSync(SRC).filter((f) => f.endsWith('.js') && f !== 'transport.js').map((f) => `cli/src/${f}`), 'ctl-service.js'];
  const found = [];
  for (const file of files.sort()) {
    let fn = null;
    for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
      const head = line.match(/^ *(?:async )?function (\w+)\(/);
      if (head) fn = head[1];
      const call = line.match(/(?:[^.\w]|T\.)openTransport\)?\((.+?)\)+;/) || (file.endsWith('port-forward.js') && line.match(/= open\((.+)\);/));
      if (call && !/^\s*\/\//.test(line)) found.push([file, fn, call[1]]);
    }
  }
  assert.deepStrictEqual(found, CALLERS.map((r) => r.slice(0, 3)));
  const dest = 'user@box'; const port = 7900; const sshOpts = []; const execFn = undefined;
  const ctx = { ssh: dest }; const entry = ctx; const forwardCtx = ctx;
  const seen = [];
  for (const [file, fn, literal, end] of CALLERS) {
    const ssh = fakeSsh(t, { listen: false });
    const spawnFn = (...a) => { const c = ssh.spawnFn(...a); setImmediate(ssh.exit); return c; };
    const io = { spawnFn, execFn };
    const args = new Function('dest', 'port', 'sshOpts', 'execFn', 'sshRunFn', 'pinDir', 'ctx', 'entry', 'forwardCtx', 'spawnFn', 'io', 'local', `return [${literal}];`)(
      dest, port, sshOpts, execFn, undefined, undefined, ctx, entry, forwardCtx, spawnFn, io, end === 'tcp' ? await T.pickFreePort() : null);
    await assert.rejects(T.openTransport(args[0], { spawnFn, ...args[1] }), connectError(/^tunnel command exited/));
    seen.push([file, fn, ssh.localEnd() === '127.0.0.1' ? 'tcp' : path.basename(ssh.localEnd()) === 'w.sock' ? 'socket' : 'other']);
    process.kill.mock.restore();
  }
  assert.deepStrictEqual(seen, CALLERS.map((r) => [r[0], r[1], r[3]]));
});

test('no client in cli/src or the ctl tab is given a bare address', () => {
  const files = [...fs.readdirSync(SRC).filter((f) => f.endsWith('.js')).map((f) => path.join(SRC, f)), path.join(__dirname, '..', '..', 'ctl-service.js')];
  const calls = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/new (?:C\.)?WireClient\(([^,)]*)/g)].map((m) => m[1]));
  assert.strictEqual(calls.length, 14, 'ENTER: the scan still finds the call sites');
  assert.deepStrictEqual([...new Set(calls)].sort(), ['t', 't2']);
});
