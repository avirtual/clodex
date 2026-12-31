'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const T = require('../src/transport');
const { CliError } = require('../src/errors');
const { run } = require('../src/main');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
const BLOB_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const BLOB_B = 'AAAAC3NzaC1lZDI1NTE5AAAAICGWduk7Bf7CKWtUF1mBPPox2CN7lwXbk1O0sPU9oqbl';
const PIN = { keyType: 'ssh-ed25519', blob: BLOB_A, host: 'box.example', user: 'user', port: 22 };
const PIN_NAME = '622986cb107e864d873a9e5d782f1967.pin';
const CTX = { ssh: 'user@box.example', sshPin: PIN, token: 'tok-made-up-1' };
const DEST = 'user@box.example';
const asRoot = process.getuid && process.getuid() === 0;

const refusal = (reason) => (e) => {
  assert.ok(e instanceof CliError, String(e && e.stack));
  assert.deepStrictEqual([e.exitCode, e.message, e.pinReason], [3, `the ssh host key pin of this context could not be used (${reason}), nothing was sent`, reason]);
  return true;
};
const unfinished = (e) => {
  assert.ok(e instanceof CliError, String(e && e.stack));
  assert.deepStrictEqual([e.exitCode, e.message], [3, 'the pinned ssh call of this context did not finish (run-failed); the remote command may have run']);
  return true;
};
const badCommand = (e) => {
  assert.ok(e instanceof CliError, String(e && e.stack));
  assert.deepStrictEqual([e.exitCode, e.message, e.pinReason], [3, 'the ssh host key pin of this context could not be used (command), nothing was sent', 'command']);
  return true;
};
const ended = (e) => { assert.match(e.message, /^tunnel command exited before the (?:port|socket) opened$/); return true; };

function world(t, { settings = 'GP-pinned.txt', plain = 'G-default.txt', plainCode = 0, pinnedCode = 0, known = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const w = { root, tmp: path.join(root, 't'), events: [], pinDir: path.join(root, 'pins') };
  fs.mkdirSync(w.tmp);
  w.pinPath = path.join(w.pinDir, PIN_NAME);
  w.file = (name) => path.join(root, name);
  for (const [name, text] of Object.entries(known)) fs.writeFileSync(w.file(name), text);
  w.plainText = () => fixture(plain)
    .replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${w.file('user-1')} ${w.file('user-2')}`)
    .replace(/^globalknownhostsfile .*$/m, `globalknownhostsfile ${w.file('global-1')} ${w.file('global-2')}`);
  w.pinnedText = () => fixture(settings).replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${w.pinPath}`);
  w.sshRunFn = async (args) => {
    w.events.push(['run', ...args]);
    if (w.onRun) await w.onRun(args);
    return args[1] === '-o' && args[2].startsWith('UserKnownHostsFile=')
      ? { code: pinnedCode, stdout: w.pinnedText(), stderr: '' }
      : { code: plainCode, stdout: w.plainText(), stderr: '' };
  };
  w.spawnFn = (cmd, args) => {
    w.events.push(['spawn', cmd, ...args]);
    const child = new EventEmitter();
    child.pid = null;
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('exit', 255, null));
    return child;
  };
  w.open = (ctx = CTX, opts = {}) => T.openTransport(ctx, { spawnFn: w.spawnFn, sshRunFn: w.sshRunFn, tmpRoot: w.tmp, pinDir: w.pinDir, ...opts });
  w.count = (kind) => w.events.filter((e) => e[0] === kind).length;
  return w;
}

const pinnedCall = (w, forward, sshOpts = []) => [
  '-o', `UserKnownHostsFile=${w.pinPath}`,
  '-o', 'GlobalKnownHostsFile=/dev/null',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'HostKeyAlias=clodex-pin',
  '-o', 'KnownHostsCommand=none',
  '-o', 'VerifyHostKeyDNS=no',
  '-o', 'ControlPath=none',
  '-o', 'UpdateHostKeys=no',
  '-N',
  '-o', 'BatchMode=yes',
  '-o', 'ExitOnForwardFailure=yes',
  '-o', 'StrictHostKeyChecking=accept-new',
  '-o', 'ServerAliveInterval=15',
  '-o', 'ServerAliveCountMax=2',
  '-o', 'ConnectTimeout=10',
  '-L', forward,
  ...sshOpts,
  'user@box.example',
];

for (const [label, extra, far, tcp, sshOpts] of [
  ['a local socket file', {}, '127.0.0.1:7900', false, []],
  ['a local socket file, with caller options', {}, '127.0.0.1:7900', false, ['-o', 'Compression=yes']],
  ['a local port', { remotePort: 7911 }, '127.0.0.1:7911', true, []],
  ['a local socket file to a remote socket', { remoteSocket: '/run/user/1000/w.sock' }, '/run/user/1000/w.sock', false, []],
  ['a local port to a remote socket', { remoteSocket: '/run/user/1000/w.sock' }, '/run/user/1000/w.sock', true, []],
]) {
  test(`a pinned context, ${label}: settings are read, the exact call is checked, then that call is made`, async (t) => {
    const w = world(t);
    const localPort = tcp ? await T.pickFreePort() : null;
    await assert.rejects(w.open({ ...CTX, ...extra }, { localPort, sshOpts }), ended);
    assert.strictEqual(w.events.length, 3, 'ENTER: two settings runs and one call');
    const forward = w.events[2][w.events[2].indexOf('-L') + 1];
    if (tcp) assert.strictEqual(forward, `127.0.0.1:${localPort}:${far}`);
    else assert.match(forward.slice(w.tmp.length), /^\/cx-[A-Za-z0-9]{6}\/w\.sock:/);
    assert.strictEqual(forward.endsWith(`:${far}`), true);
    const call = pinnedCall(w, forward, sshOpts);
    assert.deepStrictEqual(w.events, [
      ['run', '-G', ...sshOpts, DEST],
      ['run', '-G', ...call],
      ['spawn', 'ssh', ...call],
    ]);
    assert.strictEqual(fs.readFileSync(w.pinPath, 'utf8'), `clodex-pin ssh-ed25519 ${BLOB_A}\n`);
    assert.deepStrictEqual(fs.readdirSync(w.tmp), []);
  });
}

const revokedB = fixture('known_hosts.markers');
const ctxB = { ...CTX, sshPin: { ...PIN, blob: BLOB_B } };

for (const [label, make, ctx, opts, reason, runs] of [
  ['a revoked line in a user file', { known: { 'user-2': revokedB } }, ctxB, {}, 'revoked', 1],
  ['a revoked line in a global file', { known: { 'user-1': '', 'global-1': revokedB } }, ctxB, {}, 'revoked', 1],
  ['the settings run fails', { plainCode: 255 }, CTX, {}, 'settings-unreadable', 1],
  ['the settings run of the call fails', { pinnedCode: 255 }, CTX, {}, 'settings-unreadable', 2],
  ['a control path after the pin', { settings: 'GP-S-after.txt' }, CTX, { sshOpts: ['-S', '/tmp/other.sock'] }, 'control-path', 2],
  ['a jump host after the pin', { settings: 'GP-J-after.txt' }, CTX, { sshOpts: ['-J', 'jump.example'] }, 'jump-host', 2],
  ['another port', { settings: 'GP-p-after.txt' }, CTX, { sshOpts: ['-p', '2200'] }, 'destination', 2],
  ['another host', { settings: 'GP-hostname-after.txt' }, CTX, {}, 'destination', 2],
  ['another user', { settings: 'GP-l-after.txt' }, CTX, {}, 'destination', 2],
  ['a pinned port the call does not use', {}, { ...CTX, sshPin: { ...PIN, port: 2222 } }, {}, 'destination', 2],
  ['a pin with no destination', {}, { ...CTX, sshPin: { keyType: PIN.keyType, blob: BLOB_A } }, {}, 'destination', 2],
  ['a null pin', {}, { ...CTX, sshPin: null }, {}, 'key-type', 0],
  ['a pin beside a url', {}, { url: 'http://127.0.0.1:7900', sshPin: PIN }, {}, 'transport', 0],
  ['a pin beside a tunnel command', {}, { tunnel: ['ssh', '-L', '{port}:127.0.0.1:7900', 'box'], sshPin: PIN }, {}, 'transport', 0],
]) {
  test(`a pinned context is refused and nothing is spawned: ${label}`, async (t) => {
    const w = world(t, make);
    await assert.rejects(w.open(ctx, opts), refusal(reason));
    assert.deepStrictEqual([w.count('run'), w.count('spawn')], [runs, 0]);
    assert.deepStrictEqual(fs.readdirSync(w.tmp), []);
  });
}

test('a pinned call whose port is the pinned one passes with that port', async (t) => {
  const w = world(t, { settings: 'GP-pinned-port.txt', plain: 'G-port.txt' });
  await assert.rejects(w.open({ ...CTX, sshPin: { ...PIN, port: 2222 } }, { sshOpts: ['-p', '2222'] }), ended);
  assert.deepStrictEqual([w.count('run'), w.count('spawn')], [2, 1]);
});

test('a pin file with other bytes is refused before any ssh run, and keeps them', async (t) => {
  const w = world(t);
  fs.mkdirSync(w.pinDir, { mode: 0o700 });
  fs.writeFileSync(w.pinPath, 'other\n');
  await assert.rejects(w.open(), refusal('pin-file-differs'));
  assert.deepStrictEqual(w.events, []);
  assert.strictEqual(fs.readFileSync(w.pinPath, 'utf8'), 'other\n');
});

test('a known-hosts file that cannot be read is refused', { skip: asRoot ? 'uid 0 ignores file modes' : false }, async (t) => {
  const w = world(t, { known: { 'global-2': '' } });
  fs.chmodSync(w.file('global-2'), 0);
  await assert.rejects(w.open(), refusal('known-hosts-unreadable'));
  assert.deepStrictEqual([w.count('run'), w.count('spawn')], [1, 0]);
});

test('a folder in the place of a known-hosts file is refused, and a name that is not a whole path is too', async (t) => {
  const w = world(t);
  fs.mkdirSync(w.file('user-1'));
  await assert.rejects(w.open(), refusal('known-hosts-unreadable'));
  const rel = world(t);
  const text = rel.plainText();
  rel.plainText = () => text.replace(/^userknownhostsfile .*$/m, 'userknownhostsfile ~/kh');
  await assert.rejects(rel.open(), refusal('known-hosts-path'));
  assert.deepStrictEqual([w.count('spawn'), rel.count('spawn')], [0, 0]);
});

test('ssh that cannot be run for the settings is a refusal, in either run', async (t) => {
  for (const at of [1, 2]) {
    const w = world(t);
    w.onRun = () => { if (w.count('run') === at) throw Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' }); };
    await assert.rejects(w.open(), refusal('settings-unreadable'));
    assert.deepStrictEqual([w.count('run'), w.count('spawn')], [at, 0]);
    assert.deepStrictEqual(fs.readdirSync(w.tmp), []);
  }
});

test('a signal while the call is checked leaves no folder', async (t) => {
  const w = world(t, { pinnedCode: 255 });
  const seen = [];
  w.onRun = () => {
    if (w.count('run') !== 2) return;
    seen.push(fs.readdirSync(w.tmp).length);
    T.reapAll();
    seen.push(fs.readdirSync(w.tmp).length);
  };
  await assert.rejects(w.open(), refusal('settings-unreadable'));
  assert.deepStrictEqual(seen, [1, 0]);
});

test('a local port taken while the call is checked is refused before the spawn', async (t) => {
  const w = world(t);
  const localPort = await T.pickFreePort();
  const other = net.createServer();
  t.after(() => new Promise((r) => other.close(r)));
  w.onRun = () => (w.count('run') === 2 ? new Promise((r) => other.listen(localPort, '127.0.0.1', r)) : null);
  await assert.rejects(w.open(CTX, { localPort }), (e) => { assert.strictEqual(e.message, `local port ${localPort} is already in use`); return true; });
  assert.deepStrictEqual([w.count('run'), w.count('spawn')], [2, 0]);
});

test('by default the settings runs are the ssh on PATH, with its arguments as they are', async (t) => {
  const w = world(t);
  const bin = w.file('bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(w.file('plain'), w.plainText());
  fs.writeFileSync(w.file('pinned'), w.pinnedText());
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
printf '%s\\n' "$@" >> '${w.file('log')}'
if [ "$2" = -o ] && [ "$3" != 'X=$(exit) y' ]; then exec /bin/cat '${w.file('pinned')}'; fi
exec /bin/cat '${w.file('plain')}'
`, { mode: 0o755 });
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = bin;
  await assert.rejects(w.open(CTX, { sshRunFn: undefined, sshOpts: ['-o', 'X=$(exit) y'] }), ended);
  assert.strictEqual(w.events.length, 1);
  const call = w.events[0].slice(2);
  assert.deepStrictEqual(fs.readFileSync(w.file('log'), 'utf8').trimEnd().split('\n'), ['-G', '-o', 'X=$(exit) y', DEST, '-G', ...call]);
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\n/bin/cat '${w.file('plain')}'\nexit 3\n`);
  await assert.rejects(w.open(CTX, { sshRunFn: undefined }), refusal('settings-unreadable'));
  fs.unlinkSync(path.join(bin, 'ssh'));
  await assert.rejects(w.open(CTX, { sshRunFn: undefined }), refusal('settings-unreadable'));
  assert.strictEqual(w.events.length, 1);
});

test('a verb on a pinned context whose pin cannot be used sends nothing and prints no value', async (t) => {
  const w = world(t);
  t.mock.method(os, 'homedir', () => w.root);
  const contextsFile = w.file('contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { box: CTX } }), { mode: 0o600 });
  let out = '';
  const say = (s) => { out += s; };
  fs.writeFileSync(w.pinDir, '');
  const code = await run(['info', '--ctx', 'box'], { stdout: say, stderr: say, env: {}, contextsFile, spawnFn: w.spawnFn, sshRunFn: w.sshRunFn });
  assert.strictEqual(code, 3, out);
  assert.match(out, /the ssh host key pin of this context could not be used \(pin-folder\), nothing was sent/);
  for (const value of [BLOB_A, 'tok-made-up-1', 'box.example', w.root]) assert.strictEqual(out.includes(value), false);
  assert.deepStrictEqual(w.events, []);
});

test('no pin: no settings run and no pin folder, for either local end', async (t) => {
  const w = world(t);
  await assert.rejects(w.open({ ssh: DEST }), ended);
  await assert.rejects(w.open({ ssh: DEST }, { localPort: await T.pickFreePort() }), ended);
  assert.deepStrictEqual([w.count('run'), w.count('spawn')], [0, 2]);
  assert.deepStrictEqual(w.events.map((e) => e.slice(0, 5)), Array(2).fill(['spawn', 'ssh', '-N', '-o', 'BatchMode=yes']));
  assert.strictEqual(fs.existsSync(w.pinDir), false);
});

test('inside openTransport there is one spawn, and a pinned context gives it the checked argv', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'transport.js'), 'utf8');
  const start = src.indexOf('async function openTransport(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const all = (re) => [...body.matchAll(re)].map((m) => m[1]);
  assert.deepStrictEqual(all(/\b(spawnDial|spawn|spawnFn|execFile|exec|fork)\(/g), ['spawnDial']);
  assert.deepStrictEqual(all(/spawnDial\((\w+),/g), ['call']);
  assert.deepStrictEqual(all(/\bcall = (.+);/g), [
    'local ? sshForward(local.socketPath) : substitutePort(argv, port)',
    'await checkedPinnedArgv(call, pinFilePath, ctx.sshPin, sshRunFn)',
  ]);
  assert.match(body, /if \(pinned\) \{\n\s+call = await checkedPinnedArgv\(/);
  assert.deepStrictEqual(all(/\b(sshArgv)\(/g), ['sshArgv']);
  assert.deepStrictEqual([...src.matchAll(/\b(spawnDial)\(/g)].length, 1);
});

const COMMAND = 'cat made-up-file';
const RUN_LIMITS = { timeoutMs: 30000, maxBytes: 65536 };

const runCall = (w, sshOpts = []) => [
  ...pinnedCall(w, '').slice(0, 16),
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=10',
  ...sshOpts,
  'user@box.example',
  COMMAND,
];

function runner(w, answer = () => ({ code: 0, stdout: Buffer.from('tok-made-up-1\n') })) {
  const seen = [];
  const runFn = async (args, limits) => {
    w.events.push(['exec', ...args]);
    seen.push({ args, limits });
    return answer();
  };
  const go = (ctx = CTX, command = COMMAND, opts = {}) => T.pinnedSshRun(ctx, command, { sshRunFn: w.sshRunFn, pinDir: w.pinDir, runFn, ...opts });
  return { seen, go };
}

test('a pinned run reads the settings, checks the exact argv, then runs that argv', async (t) => {
  const w = world(t);
  const r = runner(w);
  const sshOpts = ['-o', 'Compression=yes'];
  const result = await r.go(CTX, COMMAND, { sshOpts });
  const call = runCall(w, sshOpts);
  assert.deepStrictEqual(w.events, [
    ['run', '-G', ...sshOpts, DEST],
    ['run', '-G', ...call],
    ['exec', ...call],
  ]);
  assert.deepStrictEqual(r.seen, [{ args: call, limits: RUN_LIMITS }]);
  assert.deepStrictEqual(result, { code: 0, stdout: Buffer.from('tok-made-up-1\n') });
});

test('a pinned run returns the exit code and the stdout as they are, and no stderr', async (t) => {
  const bytes = Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x0a]);
  const r = runner(world(t), () => ({ code: 7, stdout: bytes, stderr: 'x' }));
  const result = await r.go();
  assert.deepStrictEqual(result, { code: 7, stdout: bytes });
});

for (const [label, make, ctx, command, opts, reason, runs] of [
  ['no pin', {}, { ssh: DEST }, COMMAND, {}, 'transport', 0],
  ['a pin beside a url', {}, { ...CTX, url: 'http://127.0.0.1:7900' }, COMMAND, {}, 'transport', 0],
  ['a pin beside a tunnel command', {}, { ...CTX, tunnel: ['x'] }, COMMAND, {}, 'transport', 0],
  ['a pin beside ssm', {}, { ...CTX, ssm: {} }, COMMAND, {}, 'transport', 0],
  ['a pin beside kubectl', {}, { ...CTX, kubectl: {} }, COMMAND, {}, 'transport', 0],
  ['a pin beside gcloud', {}, { ...CTX, gcloud: {} }, COMMAND, {}, 'transport', 0],
  ['a pin beside az', {}, { ...CTX, az: {} }, COMMAND, {}, 'transport', 0],
  ['a pin with no ssh', {}, { sshPin: PIN }, COMMAND, {}, 'transport', 0],
  ['an empty command', {}, CTX, '', {}, 'command', 0],
  ['a command that is not a string', {}, CTX, ['x'], {}, 'command', 0],
  ['a command with a newline', {}, CTX, 'a\nb', {}, 'argv-control', 1],
  ['a revoked line', { known: { 'user-2': revokedB } }, ctxB, COMMAND, {}, 'revoked', 1],
  ['a control path', { settings: 'GP-S-after.txt' }, CTX, COMMAND, { sshOpts: ['-S', '/tmp/other.sock'] }, 'control-path', 2],
  ['the settings run fails', { plainCode: 255 }, CTX, COMMAND, {}, 'settings-unreadable', 1],
  ['the settings run of the call fails', { pinnedCode: 255 }, CTX, COMMAND, {}, 'settings-unreadable', 2],
]) {
  test(`a pinned run is refused and nothing is run: ${label}`, async (t) => {
    const w = world(t, make);
    const r = runner(w);
    await assert.rejects(r.go(ctx, command, opts), refusal(reason));
    assert.deepStrictEqual([w.count('run'), r.seen.length], [runs, 0]);
  });
}

test('a command that ssh would read as an option is refused before any run', async (t) => {
  const w = world(t);
  const r = runner(w);
  await assert.rejects(r.go(CTX, '-4'), badCommand);
  assert.deepStrictEqual([w.events, r.seen], [[], []]);
});

test('a null beside the pin is not another transport', async (t) => {
  const w = world(t);
  const r = runner(w);
  const ctx = { ...CTX, url: null, tunnel: null, ssm: null, kubectl: null, gcloud: null, az: null };
  assert.deepStrictEqual(await r.go(ctx), { code: 0, stdout: Buffer.from('tok-made-up-1\n') });
  assert.deepStrictEqual(r.seen, [{ args: runCall(w), limits: RUN_LIMITS }]);
});

const HEAD = ['-o', 'BatchMode=yes'];
const TAIL = ['cat', 'made-up-file'];

test('the pinned argv is the pin options, head, the caller options, the destination and tail', async (t) => {
  const w = world(t);
  const argv = await T.pinnedSshArgv(CTX, ['-T'], TAIL, { sshOpts: ['-4'], sshRunFn: w.sshRunFn, pinDir: w.pinDir });
  assert.deepStrictEqual(argv, [
    '-o', `UserKnownHostsFile=${w.pinPath}`,
    '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'HostKeyAlias=clodex-pin',
    '-o', 'KnownHostsCommand=none',
    '-o', 'VerifyHostKeyDNS=no',
    '-o', 'ControlPath=none',
    '-o', 'UpdateHostKeys=no',
    '-T',
    '-4',
    'user@box.example',
    'cat',
    'made-up-file',
  ]);
  assert.deepStrictEqual(w.events.map((e) => e.slice(0, 2)), [['run', '-G'], ['run', '-G']]);
});

for (const [label, make, ctx, head, tail, reason, runs] of [
  ['no pin', {}, { ssh: DEST }, HEAD, TAIL, 'transport', 0],
  ['no pin and an empty tail', {}, { ssh: DEST }, HEAD, [], 'transport', 0],
  ['a pin beside a url', {}, { ...CTX, url: 'http://127.0.0.1:7900' }, HEAD, TAIL, 'transport', 0],
  ['a head that is not an array', {}, CTX, '-T', TAIL, 'command', 0],
  ['an empty head item', {}, CTX, [''], TAIL, 'command', 0],
  ['a head item that is not a string', {}, CTX, [7], TAIL, 'command', 0],
  ['a tail that is not an array', {}, CTX, HEAD, 'cat', 'command', 0],
  ['an empty tail', {}, CTX, HEAD, [], 'command', 0],
  ['an empty tail item', {}, CTX, HEAD, ['cat', ''], 'command', 0],
  ['a tail item that is not a string', {}, CTX, HEAD, [7], 'command', 0],
  ['a first tail item read as an option', {}, CTX, HEAD, ['-4'], 'command', 0],
  ['a later tail item read as an option', {}, CTX, HEAD, ['cat', '-4'], 'command', 0],
  ['a revoked line', { known: { 'user-2': revokedB } }, ctxB, HEAD, TAIL, 'revoked', 1],
  ['a tail item with a newline', {}, CTX, HEAD, ['a\nb'], 'argv-control', 1],
  ['another host', { settings: 'GP-hostname-after.txt' }, CTX, HEAD, TAIL, 'destination', 2],
]) {
  test(`no pinned argv is handed out: ${label}`, async (t) => {
    const w = world(t, make);
    await assert.rejects(T.pinnedSshArgv(ctx, head, tail, { sshRunFn: w.sshRunFn, pinDir: w.pinDir }), refusal(reason));
    assert.deepStrictEqual([w.count('run'), w.events.length], [runs, runs]);
    if (reason === 'transport' || reason === 'command') assert.strictEqual(fs.existsSync(w.pinDir), false);
  });
}

test('a pinned run with a pin file of other bytes is refused before any ssh run', async (t) => {
  const w = world(t);
  fs.mkdirSync(w.pinDir, { mode: 0o700 });
  fs.writeFileSync(w.pinPath, 'other\n');
  const r = runner(w);
  await assert.rejects(r.go(), refusal('pin-file-differs'));
  assert.deepStrictEqual(w.events, []);
});

for (const [label, fields] of [
  ['a time-out', { killed: true, code: null, signal: 'SIGTERM' }],
  ['an output over the limit', { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }],
  ['a spawn failure', { code: 'ENOENT' }],
]) {
  test(`a pinned run that does not finish is refused with no value: ${label}`, async (t) => {
    const r = runner(world(t), () => { throw Object.assign(new Error(`ssh ${COMMAND} tok-made-up-1`), fields); });
    await assert.rejects(r.go(), unfinished);
    assert.strictEqual(r.seen.length, 1);
  });
}

test('by default the pinned run is the ssh on PATH: exact bytes, the exit code, the output limit', async (t) => {
  const w = world(t);
  const bin = w.file('bin');
  fs.mkdirSync(bin);
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = bin;
  const go = () => T.pinnedSshRun(CTX, COMMAND, { sshRunFn: w.sshRunFn, pinDir: w.pinDir });
  const fake = (body) => fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fake(`printf '%s\\n' "$@" > '${w.file('log')}'\nprintf 'tok-made-up-1\\000\\377\\n'\nprintf noise >&2\nexit 4`);
  assert.deepStrictEqual(await go(), { code: 4, stdout: Buffer.concat([Buffer.from('tok-made-up-1'), Buffer.from([0, 255, 10])]) });
  assert.deepStrictEqual(fs.readFileSync(w.file('log'), 'utf8').trimEnd().split('\n'), runCall(w));
  fake('/usr/bin/head -c 65536 /dev/zero');
  assert.strictEqual((await go()).stdout.length, 65536);
  fake('/usr/bin/head -c 65537 /dev/zero');
  await assert.rejects(go(), unfinished);
  fake('kill -9 $$');
  await assert.rejects(go(), unfinished);
  fs.unlinkSync(path.join(bin, 'ssh'));
  await assert.rejects(go(), unfinished);
});

test('the pinned run takes its argv from the helper openTransport uses, and runs the checked array', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'transport.js'), 'utf8');
  const bodyOf = (name) => {
    const start = src.indexOf(`async function ${name}(`);
    assert.notStrictEqual(start, -1, `ENTER: ${name}`);
    return src.slice(start, src.indexOf('\n}\n', start));
  };
  const body = bodyOf('pinnedSshRun');
  const checking = bodyOf('pinnedSshArgv');
  for (const helper of ['usablePinFile', 'checkedPinnedArgv']) {
    assert.match(checking, new RegExp(`await ${helper}\\(`));
    assert.match(bodyOf('openTransport'), new RegExp(`await ${helper}\\(`));
  }
  assert.deepStrictEqual([...checking.matchAll(/\bcall = (await \w+)\(/g)].map((m) => m[1]), ['await checkedPinnedArgv']);
  assert.deepStrictEqual([...checking.matchAll(/\breturn (call[^;]*);/g)].map((m) => m[1]), ['call.slice(1)']);
  assert.deepStrictEqual([...body.matchAll(/\bcall = (await \w+)\(/g)].map((m) => m[1]), ['await pinnedSshArgv']);
  assert.deepStrictEqual([...body.matchAll(/\brunFn\(([^,]+),/g)].map((m) => m[1]), ['call']);
});

test('runSsh is exported and ends at the time limit it is given', async (t) => {
  const w = world(t);
  const bin = w.file('bin');
  fs.mkdirSync(bin);
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = bin;
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nprintf made-up\n', { mode: 0o755 });
  assert.deepStrictEqual(await T.runSsh(['x']), { code: 0, stdout: 'made-up', stderr: '' });
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nexec /bin/sleep 5\n');
  await assert.rejects(T.runSsh(['x'], { timeoutMs: 1 }), (e) => e.killed === true);
});

for (const [label, body] of [
  ['a child of ssh holds stdout while ssh waits', '/bin/sleep 5 &\necho $! > "$0.pid"\nwait'],
  ['ssh ends at once and a child it left holds stdout', '/bin/sleep 5 &\necho $! > "$0.pid"\nexit 0'],
]) {
  test(`the time limit of the pinned run holds: ${label}`, async (t) => {
    const w = world(t);
    const bin = w.file('bin');
    fs.mkdirSync(bin);
    const PATH = process.env.PATH;
    const pidFile = path.join(bin, 'ssh.pid');
    t.after(() => {
      process.env.PATH = PATH;
    });
    process.env.PATH = bin;
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const start = Date.now();
    try {
      await assert.rejects(T.runSshBytes(['x'], { timeoutMs: 1000, maxBytes: 16 }), /^Error: ssh did not finish$/);
    } finally {
      let pid = 0;
      try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch {}
      if (pid > 0) try { process.kill(pid); } catch {}
    }
    assert.ok(Date.now() - start < 4000, 'ended before the sleeper');
  });
}
