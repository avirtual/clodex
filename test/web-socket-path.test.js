'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const { mkTmpRoot } = require('./lib/tmp-roots.js');
const mod = require('../web-socket-path.js');

const { validSocketPath, prepareSocket, finishSocket, MAX_SOCKET_PATH } = mod;

const PATH_ROWS = [
  ['not a string', 42, false],
  ['a relative path', 'run/web.sock', false],
  ['a .. segment', '/run/../web.sock', false],
  ['a . segment', '/run/./web.sock', false],
  ['a double slash', '/run//web.sock', false],
  ['a trailing slash', '/run/web.sock/', false],
  ['a space', '/run/my web.sock', false],
  ['a single quote', "/run/it's.sock", false],
  ['a command substitution', '/run/$(x).sock', false],
  ['a semicolon', '/run/a;b.sock', false],
  ['101 bytes', '/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.sock', false],
  ['a last segment not ending in .sock', '/run/web.socket', false],
  ['the bare last segment .sock', '/run/.sock', false],
  ['an ordinary path', '/run/clodex/web.sock', true],
  ['an ordinary path with every allowed kind of character', '/Var/lib_1/my-node.d/Web-2.sock', true],
  ['100 bytes', '/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.sock', true],
];

function box(t) {
  let dir = mkTmpRoot('wsp-');
  if (Buffer.byteLength(path.join(dir, 'priv', 'web.sock')) > MAX_SOCKET_PATH) {
    fs.rmdirSync(dir);
    dir = mkTmpRoot('wsp-', '/tmp');
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parent = path.join(dir, 'priv');
  return { dir, parent, sock: path.join(parent, 'web.sock') };
}

function privateBox(t, mode = 0o700) {
  const b = box(t);
  fs.mkdirSync(b.parent);
  fs.chmodSync(b.parent, mode);
  return b;
}

const modeOf = (p) => fs.lstatSync(p).mode & 0o777;

async function listen(t, sock) {
  const server = net.createServer((c) => { c.on('error', () => {}); c.end('hello'); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(sock);
  await once(server, 'listening');
  return server;
}

async function ask(sock) {
  const c = net.createConnection({ path: sock });
  let text = '';
  c.on('data', (d) => { text += d; });
  await once(c, 'close');
  return text;
}

async function leaveStaleSocket(sock) {
  const child = spawn(process.execPath, [
    '-e',
    "require('net').createServer().listen(process.argv[1], () => process.stdout.write('up'))",
    sock,
  ], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  await Promise.race([once(child.stdout, 'data'), exited]);
  child.kill('SIGKILL');
  await exited;
}

test('the module exports exactly its four names', () => {
  assert.deepStrictEqual(Object.keys(mod).sort(), ['MAX_SOCKET_PATH', 'finishSocket', 'prepareSocket', 'validSocketPath']);
  assert.strictEqual(MAX_SOCKET_PATH, 100);
});

test('ENTER: the two length rows are 101 and 100 bytes long', () => {
  const bytes = (label) => Buffer.byteLength(PATH_ROWS.find((r) => r[0] === label)[1]);
  assert.strictEqual(bytes('101 bytes'), 101);
  assert.strictEqual(bytes('100 bytes'), 100);
});

for (const [label, value, want] of PATH_ROWS) {
  test(`validSocketPath: ${label} is ${want}`, () => {
    assert.strictEqual(validSocketPath(value), want);
  });
}

test('prepareSocket: an invalid path is refused before any file call', async (t) => {
  const { dir, parent } = box(t);
  assert.deepStrictEqual(await prepareSocket(path.join(parent, 'web.txt')), { ok: false, reason: 'bad-path' });
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('prepareSocket: an absent parent is made with mode 0700', async (t) => {
  const { parent, sock } = box(t);
  assert.deepStrictEqual(await prepareSocket(sock), { ok: true, replacedStale: false });
  assert.ok(fs.lstatSync(parent).isDirectory());
  assert.strictEqual(modeOf(parent), 0o700);
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

test('prepareSocket: an absent folder above the parent is parent-missing', async (t) => {
  const { dir } = box(t);
  const got = await prepareSocket(path.join(dir, 'no', 'priv', 'w.sock'));
  assert.deepStrictEqual(got, { ok: false, reason: 'parent-missing', code: 'ENOENT' });
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

for (const mode of [0o755, 0o500]) {
  test(`prepareSocket: a parent with mode 0${mode.toString(8)} is parent-mode and is not repaired`, async (t) => {
    const { parent, sock } = privateBox(t, mode);
    assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'parent-mode' });
    assert.strictEqual(modeOf(parent), mode);
  });
}

test('prepareSocket: a parent that is a link to a 0700 folder is parent-not-dir', async (t) => {
  const { dir, parent, sock } = box(t);
  const real = path.join(dir, 'real');
  fs.mkdirSync(real);
  fs.chmodSync(real, 0o700);
  fs.symlinkSync(real, parent);
  assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'parent-not-dir' });
  assert.strictEqual(fs.readlinkSync(parent), real);
  assert.deepStrictEqual(fs.readdirSync(real), []);
});

test('prepareSocket: a parent that is a regular file is parent-not-dir', async (t) => {
  const { parent, sock } = box(t);
  fs.writeFileSync(parent, 'keep');
  assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'parent-not-dir' });
  assert.strictEqual(fs.readFileSync(parent, 'utf8'), 'keep');
});

test('prepareSocket: a parent another uid owns is parent-owner', async (t) => {
  const { parent, sock } = privateBox(t);
  const got = await prepareSocket(sock, { getuid: () => process.getuid() + 1 });
  assert.deepStrictEqual(got, { ok: false, reason: 'parent-owner' });
  assert.strictEqual(modeOf(parent), 0o700);
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

test('prepareSocket: a regular file at the path is not-a-socket and is kept', async (t) => {
  const { sock } = privateBox(t);
  fs.writeFileSync(sock, 'keep');
  assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'not-a-socket' });
  assert.ok(fs.lstatSync(sock).isFile());
  assert.strictEqual(fs.readFileSync(sock, 'utf8'), 'keep');
});

test('prepareSocket: a link at the path is not-a-socket and is kept, even over a stale socket', async (t) => {
  const { parent, sock } = privateBox(t);
  const target = path.join(parent, 't.sock');
  await leaveStaleSocket(target);
  fs.symlinkSync(target, sock);
  assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'not-a-socket' });
  assert.strictEqual(fs.readlinkSync(sock), target);
  assert.ok(fs.lstatSync(target).isSocket());
});

test('prepareSocket: a live listener is in-use and still answers', async (t) => {
  const { sock } = privateBox(t);
  await listen(t, sock);
  assert.deepStrictEqual(await prepareSocket(sock), { ok: false, reason: 'in-use' });
  assert.ok(fs.lstatSync(sock).isSocket());
  assert.strictEqual(await ask(sock), 'hello');
});

test('prepareSocket: a stale socket is removed', async (t) => {
  const { parent, sock } = privateBox(t);
  await leaveStaleSocket(sock);
  assert.ok(fs.lstatSync(sock).isSocket(), 'ENTER: the killed child left its socket behind');
  assert.deepStrictEqual(await prepareSocket(sock), { ok: true, replacedStale: true });
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

function fakeNet(code) {
  const seen = { paths: [], destroyed: 0 };
  return {
    seen,
    createConnection({ path: p }) {
      seen.paths.push(p);
      return {
        on(event, fn) {
          if (code && event === 'error') queueMicrotask(() => fn(Object.assign(new Error('x'), { code })));
          return this;
        },
        destroy() { seen.destroyed += 1; },
      };
    },
  };
}

test('prepareSocket: a connect that never settles is in-use at the time limit', async (t) => {
  const { sock } = privateBox(t);
  await leaveStaleSocket(sock);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = fakeNet(null);
  let got = null;
  prepareSocket(sock, { net: fake, connectTimeoutMs: 50 }).then((r) => { got = r; });
  t.mock.timers.tick(49);
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(got, null);
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(got, { ok: false, reason: 'in-use' });
  assert.deepStrictEqual(fake.seen, { paths: [sock], destroyed: 1 });
  assert.ok(fs.lstatSync(sock).isSocket());
});

test('prepareSocket: a connect refused for any other cause is in-use and removes nothing', async (t) => {
  const { sock } = privateBox(t);
  await leaveStaleSocket(sock);
  const got = await prepareSocket(sock, { net: fakeNet('EACCES') });
  assert.deepStrictEqual(got, { ok: false, reason: 'in-use' });
  assert.ok(fs.lstatSync(sock).isSocket());
});

test('prepareSocket: an entry that vanished before the connect is ok and removes nothing', async (t) => {
  const { sock } = privateBox(t);
  await leaveStaleSocket(sock);
  const got = await prepareSocket(sock, { net: fakeNet('ENOENT') });
  assert.deepStrictEqual(got, { ok: true, replacedStale: false });
  assert.ok(fs.lstatSync(sock).isSocket());
});

test('prepareSocket: an unexpected file failure is an error with its code only', async (t) => {
  const { dir, sock } = box(t);
  const denied = {
    ...fs,
    lstatSync: () => { throw Object.assign(new Error('a message with a path'), { code: 'EACCES' }); },
  };
  assert.deepStrictEqual(await prepareSocket(sock, { fs: denied }), { ok: false, reason: 'error', code: 'EACCES' });
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

async function listening(t) {
  const b = box(t);
  assert.deepStrictEqual(await prepareSocket(b.sock), { ok: true, replacedStale: false });
  await listen(t, b.sock);
  return b;
}

test('finishSocket: a listening socket in a prepared folder ends with mode 0600', async (t) => {
  const { sock } = await listening(t);
  fs.chmodSync(sock, 0o755);
  assert.deepStrictEqual(finishSocket(sock), { ok: true });
  assert.strictEqual(modeOf(sock), 0o600);
  assert.strictEqual(await ask(sock), 'hello');
});

test('finishSocket: a parent widened after the listen is parent-mode', async (t) => {
  const { parent, sock } = await listening(t);
  fs.chmodSync(parent, 0o755);
  assert.deepStrictEqual(finishSocket(sock), { ok: false, reason: 'parent-mode' });
  assert.strictEqual(modeOf(parent), 0o755);
});

test('finishSocket: a regular file in place of the socket is socket-mode', async (t) => {
  const { sock } = await listening(t);
  fs.unlinkSync(sock);
  fs.writeFileSync(sock, 'keep');
  assert.deepStrictEqual(finishSocket(sock), { ok: false, reason: 'socket-mode' });
  assert.strictEqual(fs.readFileSync(sock, 'utf8'), 'keep');
});

test('finishSocket: a link in place of the socket is socket-mode and its target keeps its mode', async (t) => {
  const { dir, sock } = await listening(t);
  const target = path.join(dir, 'other');
  fs.writeFileSync(target, 'keep');
  fs.chmodSync(target, 0o644);
  fs.unlinkSync(sock);
  fs.symlinkSync(target, sock);
  assert.deepStrictEqual(finishSocket(sock), { ok: false, reason: 'socket-mode' });
  assert.strictEqual(modeOf(target), 0o644);
});

test('finishSocket: a socket swapped for a file during the chmod is socket-mode', async (t) => {
  const { sock } = await listening(t);
  const swapping = {
    ...fs,
    chmodSync: (p, mode) => { fs.unlinkSync(p); fs.writeFileSync(p, ''); fs.chmodSync(p, mode); },
  };
  assert.deepStrictEqual(finishSocket(sock, { fs: swapping }), { ok: false, reason: 'socket-mode' });
});

test('finishSocket: a chmod that did not take is socket-mode', async (t) => {
  const { sock } = await listening(t);
  fs.chmodSync(sock, 0o666);
  assert.deepStrictEqual(finishSocket(sock, { fs: { ...fs, chmodSync: () => {} } }), { ok: false, reason: 'socket-mode' });
});

test('finishSocket: a socket another uid owns is socket-mode', async (t) => {
  const { sock } = await listening(t);
  const got = finishSocket(sock, { getuid: () => process.getuid() + 1 });
  assert.deepStrictEqual(got, { ok: false, reason: 'socket-mode' });
});

test('finishSocket: an absent socket is an error with its code only', (t) => {
  const { sock } = privateBox(t);
  assert.deepStrictEqual(finishSocket(sock), { ok: false, reason: 'error', code: 'ENOENT' });
});

test('the module text holds one unlink, one chmod and no other way to remove, rename, own or follow', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'web-socket-path.js'), 'utf8');
  const count = (re) => (text.match(re) || []).length;
  assert.ok(count(/lstatSync\(/g) > 0, 'ENTER: the scan reads the module');
  assert.strictEqual(count(/unlinkSync/g), 1);
  assert.strictEqual(count(/chmodSync/g), 1);
  for (const word of [/rmSync/g, /rmdirSync/g, /recursive/g, /force/g, /chownSync/g, /renameSync/g, /realpath/g, /(?<!l)statSync\(/g]) {
    assert.strictEqual(count(word), 0, String(word));
  }
});
