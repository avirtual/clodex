'use strict';
// contexts.test.js — the contexts store: parse/validate, 0600 create + mode
// warn, and the file<env<flags resolution precedence (incl. url-switches-to-
// direct and independent token overlay).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../src/contexts');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

function tmpFile() {
  const d = mkTmpRoot('ctx-');
  return path.join(d, 'contexts.json');
}

test('load of an absent file returns an empty store', () => {
  const store = C.load(path.join(os.tmpdir(), 'does-not-exist-xyz', 'c.json'));
  assert.deepStrictEqual(store, { current: null, contexts: {} });
});

test('save writes 0600 and round-trips', () => {
  const f = tmpFile();
  C.save({ current: 'home', contexts: { home: { url: 'http://h', token: 't' } } }, f);
  const mode = fs.statSync(f).mode & 0o777;
  assert.strictEqual(mode, 0o600);
  const back = C.load(f, { warn: () => {} });
  assert.strictEqual(back.current, 'home');
  assert.strictEqual(back.contexts.home.url, 'http://h');
});

test('loose mode triggers a warning', () => {
  const f = tmpFile();
  C.save({ current: null, contexts: {} }, f);
  fs.chmodSync(f, 0o644);
  let warned = '';
  C.load(f, { warn: (m) => { warned = m; } });
  assert.match(warned, /group\/world-readable/);
});

test('invalid JSON is a usage error', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '{ not json');
  assert.throws(() => C.load(f, { warn: () => {} }), /not valid JSON/);
});

test('save leaves no *.tmp-* behind', () => {
  const f = tmpFile();
  C.save({ current: null, contexts: { a: { url: 'http://a' } } }, f);
  C.save({ current: 'a', contexts: { a: { url: 'http://a' } } }, f);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(f)), ['contexts.json']);
  assert.strictEqual(C.load(f, { warn: () => {} }).current, 'a');
});

test('save through a symlink writes the link target and keeps the link', () => {
  const d = mkTmpRoot('ctx-');
  const real = path.join(d, 'real.json');
  const link = path.join(d, 'contexts.json');
  fs.writeFileSync(real, JSON.stringify({ current: null, contexts: {} }), { mode: 0o600 });
  fs.symlinkSync(real, link);
  C.save({ current: 'a', contexts: { a: { url: 'http://a' } } }, link);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link survives the save');
  assert.strictEqual(C.load(real, { warn: () => {} }).current, 'a');
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['contexts.json', 'real.json']);
});

test('a save whose rename fails leaves the original bytes intact', (t) => {
  const f = tmpFile();
  C.save({ current: 'old', contexts: { old: { url: 'http://old' } } }, f);
  const before = fs.readFileSync(f, 'utf-8');
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); });
  assert.throws(() => C.save({ current: 'new', contexts: { new: { url: 'http://new' } } }, f), /EIO/);
  t.mock.restoreAll();
  assert.strictEqual(fs.readFileSync(f, 'utf-8'), before);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(f)), ['contexts.json']);
});

test('loadOrEmpty: a missing file is empty, an unparseable one throws unless the caller is readOnly', () => {
  const missing = path.join(mkTmpRoot('ctx-'), 'contexts.json');
  assert.deepStrictEqual(C.loadOrEmpty(missing), { current: null, contexts: {} });
  const f = tmpFile();
  fs.writeFileSync(f, '{ not json');
  assert.throws(() => C.loadOrEmpty(f), /not valid JSON/);
  assert.deepStrictEqual(C.loadOrEmpty(f, { readOnly: true }), { current: null, contexts: {}, unreadable: 'not-json' });
});

test('validateEntry: exactly one transport, {port} required for tunnel', () => {
  assert.throws(() => C.validateEntry({}), /needs one transport/);
  assert.throws(() => C.validateEntry({ url: 'http://h', ssh: 'x' }), /conflicting transports/);
  assert.throws(() => C.validateEntry({ tunnel: ['kubectl'] }), /\{port\} placeholder/);
  assert.throws(() => C.validateEntry({ tunnel: [] }), /non-empty argv/);
  C.validateEntry({ url: 'http://h' });
  C.validateEntry({ tunnel: ['x', '{port}:7900'] });
});

const SSH_PIN = {
  keyType: 'ssh-ed25519',
  blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
  host: 'box.example',
  user: 'user',
  port: 22,
};

test('validateEntry: an ssh destination beginning with a hyphen is refused', () => {
  const message = 'ssh refuses --ssh — the destination begins with a hyphen and would be read as an option';
  assert.throws(() => C.validateEntry({ ssh: '-x' }), { exitCode: 2, message });
  assert.throws(() => C.validateEntry({ ssh: '-oProxyCommand=x' }), { exitCode: 2, message });
  assert.deepStrictEqual(C.validateEntry({ ssh: 'x-' }), { ssh: 'x-' });
  assert.deepStrictEqual(C.validateEntry({ ssh: 'user@box' }), { ssh: 'user@box' });
  assert.throws(() => C.validateEntry({ url: 'http://h', ssh: '-x' }), /conflicting transports/);
});

test('validateEntry: a whole ssh host key pin beside the ssh transport is accepted, and is optional', () => {
  const entry = { ssh: 'user@box.example', sshPin: SSH_PIN };
  assert.strictEqual(C.validateEntry(entry), entry);
  for (const port of [1, 2222, 65535]) C.validateEntry({ ssh: 'user@box.example', sshPin: { ...SSH_PIN, port } });
});

const PIN_SHAPE = 'context "sshPin" must be an object with keyType, blob, host, user, port';
const PIN_KEY_TYPE = 'context "sshPin.keyType" must be an ssh host key type this build knows';
const PIN_BLOB = 'context "sshPin.blob" must be the public host key of that type, in base64';
const PIN_HOST = 'context "sshPin.host" must be a non-empty string with no blank that does not start with "-"';
const PIN_USER = 'context "sshPin.user" must be a non-empty string with no blank that does not start with "-"';
const PIN_PORT = 'context "sshPin.port" must be an integer from 1 to 65535';
const PIN_TRANSPORT = 'context "sshPin" goes only with the ssh transport';
const without = (key) => { const pin = { ...SSH_PIN }; delete pin[key]; return pin; };
for (const [label, pin, text, transport] of [
  ['null', null, PIN_SHAPE],
  ['false', false, PIN_SHAPE],
  ['a string', 'pin', PIN_SHAPE],
  ['a list', [SSH_PIN], PIN_SHAPE],
  ['an empty object', {}, PIN_KEY_TYPE],
  ['no keyType', without('keyType'), PIN_KEY_TYPE],
  ['no blob', without('blob'), PIN_BLOB],
  ['no host', without('host'), PIN_HOST],
  ['no user', without('user'), PIN_USER],
  ['no port', without('port'), PIN_PORT],
  ['keyType a number', { ...SSH_PIN, keyType: 7 }, PIN_KEY_TYPE],
  ['keyType a certificate', { ...SSH_PIN, keyType: 'ssh-ed25519-cert-v01@openssh.com' }, PIN_KEY_TYPE],
  ['blob a number', { ...SSH_PIN, blob: 7 }, PIN_BLOB],
  ['blob of another type', { ...SSH_PIN, keyType: 'ssh-rsa' }, PIN_BLOB],
  ['host a number', { ...SSH_PIN, host: 7 }, PIN_HOST],
  ['host empty', { ...SSH_PIN, host: '' }, PIN_HOST],
  ['host with a dash first', { ...SSH_PIN, host: '-box.example' }, PIN_HOST],
  ['host with a blank', { ...SSH_PIN, host: 'box .example' }, PIN_HOST],
  ['host with a line end', { ...SSH_PIN, host: 'box.example\n' }, PIN_HOST],
  ['user a number', { ...SSH_PIN, user: 7 }, PIN_USER],
  ['user empty', { ...SSH_PIN, user: '' }, PIN_USER],
  ['user with a dash first', { ...SSH_PIN, user: '-user' }, PIN_USER],
  ['user with a blank', { ...SSH_PIN, user: ' user' }, PIN_USER],
  ['port a string', { ...SSH_PIN, port: '22' }, PIN_PORT],
  ['port 0', { ...SSH_PIN, port: 0 }, PIN_PORT],
  ['port 65536', { ...SSH_PIN, port: 65536 }, PIN_PORT],
  ['port 22.5', { ...SSH_PIN, port: 22.5 }, PIN_PORT],
  ['an extra key', { ...SSH_PIN, fingerprint: 'x' }, 'context "sshPin" holds a field that is not one of keyType, blob, host, user, port'],
  ['beside a url', SSH_PIN, PIN_TRANSPORT, { url: 'http://127.0.0.1:7900' }],
  ['beside a tunnel', SSH_PIN, PIN_TRANSPORT, { tunnel: ['x', '{port}:7900'] }],
  ['beside a cloud kind', SSH_PIN, PIN_TRANSPORT, { kubectl: { target: 'pod/x' } }],
  ['null beside a url', null, PIN_TRANSPORT, { url: 'http://127.0.0.1:7900' }],
]) {
  test(`validateEntry: a malformed ssh host key pin refuses the entry (${label})`, () => {
    assert.throws(() => C.validateEntry({ ...(transport || { ssh: 'user@box.example' }), sshPin: pin }), (e) => {
      assert.deepStrictEqual([e.name, e.exitCode, e.message], ['CliError', 2, text]);
      return true;
    });
  });
}

const STORE = { current: 'home', contexts: {
  home: { url: 'http://127.0.0.1:7900', token: 'homeTok' },
  work: { ssh: 'user@box', remotePort: 7900, token: 'workTok' },
} };

test('resolve: current context, no env/flags', () => {
  const r = C.resolve(STORE, { env: {} });
  assert.strictEqual(r.url, 'http://127.0.0.1:7900');
  assert.strictEqual(r.token, 'homeTok');
  assert.strictEqual(r.name, 'home');
});

test('resolve: --ctx overrides current', () => {
  const r = C.resolve(STORE, { ctxName: 'work', env: {} });
  assert.strictEqual(r.ssh, 'user@box');
  assert.strictEqual(r.token, 'workTok');
});

test('resolve: unknown --ctx is a usage error', () => {
  assert.throws(() => C.resolve(STORE, { ctxName: 'nope', env: {} }), /no such node/);
});

test('resolve: env URL switches transport to direct, drops file ssh', () => {
  const r = C.resolve(STORE, { ctxName: 'work', env: { CLODEX_URL: 'http://env-host:1' } });
  assert.strictEqual(r.url, 'http://env-host:1');
  assert.strictEqual(r.ssh, undefined);
  // token still comes from the file entry? No — env URL replaced the entry.
});

test('resolve: env token overlays without changing transport', () => {
  const r = C.resolve(STORE, { env: { CLODEX_TOKEN: 'envTok' } });
  assert.strictEqual(r.url, 'http://127.0.0.1:7900');
  assert.strictEqual(r.token, 'envTok');
});

test('resolve: flags beat env and file; --url forces direct', () => {
  const r = C.resolve(STORE, {
    env: { CLODEX_URL: 'http://env', CLODEX_TOKEN: 'envTok' },
    flags: { url: 'http://flag', token: 'flagTok' },
  });
  assert.strictEqual(r.url, 'http://flag');
  assert.strictEqual(r.token, 'flagTok');
  assert.strictEqual(r.name, '(flags)');
});

function emptyDataDir(files = {}) {
  const d = mkTmpRoot('ctx-');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(d, name), body);
  return d;
}
const EMPTY = () => ({ current: null, contexts: {} });

test('resolve: no context anywhere is a usage error', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir() };
  assert.throws(() => C.resolve(EMPTY(), { env }), /no context selected/);
});

test('resolve: in a box the env wire token and ui-settings remotePort make the local engine the default', () => {
  const env = { CLODEX_REMOTE_TOKEN: 'abc', CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': JSON.stringify({ remotePort: 7912 }) }) };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env }), { url: 'http://127.0.0.1:7912', token: 'abc', name: '(local engine)' });
});

test('resolve: the local engine falls back to remote.env for the token and 7900 for the port', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'remote.env': 'CLODEX_REMOTE_TOKEN=filetok\n' }) };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env }), { url: 'http://127.0.0.1:7900', token: 'filetok', name: '(local engine)' });
});

test('resolve: the local engine reads the injected env, never the process CLODEX_REMOTE_TOKEN', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'remote.env': 'CLODEX_REMOTE_TOKEN=filetok\n' }) };
  const saved = process.env.CLODEX_REMOTE_TOKEN;
  process.env.CLODEX_REMOTE_TOKEN = 'leak';
  try {
    assert.strictEqual(C.resolve(EMPTY(), { env }).token, 'filetok');
  } finally {
    if (saved === undefined) delete process.env.CLODEX_REMOTE_TOKEN; else process.env.CLODEX_REMOTE_TOKEN = saved;
  }
});

test('resolve: a current context beats the local engine', () => {
  const env = { CLODEX_REMOTE_TOKEN: 'abc', CLODEX_DATA_DIR: emptyDataDir() };
  const r = C.resolve({ current: 'foo', contexts: { foo: { url: 'http://x.example' } } }, { env });
  assert.strictEqual(r.name, 'foo');
  assert.strictEqual(r.url, 'http://x.example');
  assert.strictEqual(r.token, undefined);
});

test('resolve: CLODEX_URL beats the local engine', () => {
  const env = { CLODEX_URL: 'http://env.example', CLODEX_REMOTE_TOKEN: 'abc', CLODEX_DATA_DIR: emptyDataDir() };
  const r = C.resolve(EMPTY(), { env });
  assert.strictEqual(r.name, '(env)');
  assert.strictEqual(r.url, 'http://env.example');
});

test('resolve: a tokenless current node on the local engine inherits the env wire token and keeps its name', () => {
  const env = { CLODEX_REMOTE_TOKEN: 'box-tok', CLODEX_DATA_DIR: emptyDataDir() };
  const r = C.resolve({ current: 'local', contexts: { local: { url: 'http://127.0.0.1:7900' } } }, { env });
  assert.deepStrictEqual(r, { url: 'http://127.0.0.1:7900', token: 'box-tok', name: 'local' });
});

test('resolve: a local-engine node carrying its own token keeps it over the engine token', () => {
  const env = { CLODEX_REMOTE_TOKEN: 'box-tok', CLODEX_DATA_DIR: emptyDataDir() };
  const r = C.resolve({ current: 'local', contexts: { local: { url: 'http://127.0.0.1:7900', token: 'own-tok' } } }, { env });
  assert.strictEqual(r.token, 'own-tok');
});

test('resolve: a tokenless url node on another port or another host inherits no token', () => {
  const env = { CLODEX_REMOTE_TOKEN: 'box-tok', CLODEX_DATA_DIR: emptyDataDir() };
  const store = { current: null, contexts: { port: { url: 'http://127.0.0.1:7901' }, host: { url: 'http://10.0.0.5:7900' } } };
  assert.strictEqual(C.resolve(store, { ctxName: 'port', env }).token, undefined);
  assert.strictEqual(C.resolve(store, { ctxName: 'host', env }).token, undefined);
});

test('resolve: a tokenless localhost node inherits the local engine token like 127.0.0.1', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'remote.env': 'CLODEX_REMOTE_TOKEN=filetok\n', 'ui-settings.json': JSON.stringify({ remotePort: 7912 }) }) };
  const r = C.resolve({ current: 'lh', contexts: { lh: { url: 'http://localhost:7912' } } }, { env });
  assert.strictEqual(r.token, 'filetok');
  assert.strictEqual(r.name, 'lh');
});

test('resolve: with no data dir and no token anywhere the usage error names the box', () => {
  const home = mkTmpRoot('ctx-');
  assert.throws(() => C.resolve(EMPTY(), { env: {}, home, platform: 'linux' }), /inside a Clodex box/);
});

const NO_CONTEXT = 'no context selected — set one with `clodexctl create node … && clodexctl use node …`, or pass --url/--token (or CLODEX_URL/CLODEX_TOKEN), or run inside a Clodex box, where the local engine is the default';

test('resolve: with no data dir and no token the usage error keeps its full text', () => {
  const home = mkTmpRoot('ctx-');
  assert.throws(() => C.resolve(EMPTY(), { env: {}, home, platform: 'linux' }), (e) => {
    assert.strictEqual(e.exitCode, 2);
    assert.strictEqual(e.message, NO_CONTEXT);
    return true;
  });
});

function loadedStore(body) {
  const file = tmpFile();
  if (body === null) fs.mkdirSync(file);
  else fs.writeFileSync(file, body, { mode: 0o600 });
  return C.loadOrEmpty(file, { readOnly: true });
}

const STORE_ROWS = [
  { title: 'an unreadable contexts store is named in the refusal', body: null,
    suffix: ' (the contexts file could not be used: unreadable)' },
  { title: 'a contexts store that does not parse is named in the refusal', body: '{ not json',
    suffix: ' (the contexts file could not be used: not-json)' },
  { title: 'a contexts store that is not an object is named in the refusal', body: 'null',
    suffix: ' (the contexts file could not be used: not-an-object)' },
  { title: 'a usable contexts store adds nothing', body: '{"current":null,"contexts":{}}', suffix: '' },
];
for (const row of STORE_ROWS) {
  test(`resolve: with no local engine, ${row.title}`, () => {
    const home = mkTmpRoot('ctx-');
    assert.throws(() => C.resolve(loadedStore(row.body), { env: {}, home, platform: 'linux' }), { message: NO_CONTEXT + row.suffix });
  });
}

const NAMED_ROWS = [
  { title: 'an unreadable contexts store is named', body: null,
    message: 'no such node: made-up (the contexts file could not be used: unreadable)' },
  { title: 'a contexts store that does not parse is named', body: '{ not json',
    message: 'no such node: made-up (the contexts file could not be used: not-json)' },
  { title: 'a contexts store that is not an object is named', body: 'null',
    message: 'no such node: made-up (the contexts file could not be used: not-an-object)' },
  { title: 'a usable contexts store adds nothing', body: '{"current":null,"contexts":{}}',
    message: 'no such node: made-up' },
];
for (const row of NAMED_ROWS) {
  test(`resolve: for a named node that is not held, ${row.title}`, () => {
    const home = mkTmpRoot('ctx-');
    assert.throws(() => C.resolve(loadedStore(row.body), { ctxName: 'made-up', env: {}, home, platform: 'linux' }), { message: row.message, exitCode: 2 });
  });
}

test('resolve: a platform data dir with ui-settings.json and no token anywhere is the tokenless local engine', () => {
  const home = mkTmpRoot('ctx-');
  fs.mkdirSync(path.join(home, '.config', 'clodex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'clodex', 'ui-settings.json'), '{}');
  const r = C.resolve(EMPTY(), { env: {}, home, platform: 'linux' });
  assert.deepStrictEqual(r, { url: 'http://127.0.0.1:7900', name: '(local engine)' });
});

test('resolve: the tokenless local engine honours the ui-settings remotePort', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': JSON.stringify({ remotePort: 7955 }) }) };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env }), { url: 'http://127.0.0.1:7955', name: '(local engine)' });
});

test('resolve: a data dir with ui-settings.json and a remote.env token keeps the token', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': '{}', 'remote.env': 'CLODEX_REMOTE_TOKEN=filetok\n' }) };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env }), { url: 'http://127.0.0.1:7900', token: 'filetok', name: '(local engine)' });
});

test('resolve: a selected context beats the tokenless local engine', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': '{}' }) };
  const r = C.resolve({ current: 'foo', contexts: { foo: { url: 'http://x.example' } } }, { env });
  assert.deepStrictEqual(r, { url: 'http://x.example', name: 'foo' });
});

test('resolve: a tokenless loopback node beside a tokenless local engine borrows no token', () => {
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': '{}' }) };
  const r = C.resolve({ current: 'local', contexts: { local: { url: 'http://127.0.0.1:7900' } } }, { env });
  assert.deepStrictEqual(r, { url: 'http://127.0.0.1:7900', name: 'local' });
});

async function runAgainstLocalEngine(port) {
  const { run } = require('../src/main');
  const env = { CLODEX_DATA_DIR: emptyDataDir({ 'ui-settings.json': JSON.stringify({ remotePort: port }) }) };
  let stderr = '';
  const code = await run(['get', 'sessions'], {
    stdout: () => {}, stderr: (s) => (stderr += s), env,
    contextsFile: path.join(mkTmpRoot('ctx-'), 'contexts.json'),
  });
  return { code, stderr };
}

const LOCAL_ENGINE_WAY_OUT = /went to the local engine at http:\/\/127\.0\.0\.1:\d+ with no token; pass --token \(or CLODEX_TOKEN\), or add the node with `clodexctl create node …`/;

test('withWire: a refused tokenless local-engine call names the local engine and the two ways out', async () => {
  const http = require('node:http');
  const server = http.createServer();
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  await new Promise((res) => server.close(res));
  const { code, stderr } = await runAgainstLocalEngine(port);
  assert.strictEqual(code, 3);
  assert.match(stderr, /cannot reach the engine/);
  assert.match(stderr, LOCAL_ENGINE_WAY_OUT);
  assert.ok(stderr.includes(`http://127.0.0.1:${port} with no token`));
});

test('withWire: a 401 on a tokenless local-engine call names the local engine and the two ways out', async (t) => {
  const http = require('node:http');
  const server = http.createServer((req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"ok":false,"error":"unauthorized"}'); });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  t.after(() => server.close());
  const { code, stderr } = await runAgainstLocalEngine(server.address().port);
  assert.strictEqual(code, 4);
  assert.match(stderr, LOCAL_ENGINE_WAY_OUT);
});

test('tokenlessLocalEngineError: only an unreached engine or a 401 gets the hint, and the error keeps its body', () => {
  const { tokenlessLocalEngineError } = require('../src/main');
  const { CliError, EXIT } = require('../src/errors');
  const ctx = { url: 'http://127.0.0.1:7900', name: '(local engine)' };
  const coded = (code, message, extra) => Object.assign(new CliError(code, message), extra);
  const shape = (e) => ({ exitCode: e.exitCode, message: e.message, status: e.status, body: e.body });
  const HINT = ' — no context is selected, so this call went to the local engine at http://127.0.0.1:7900 with no token; pass --token (or CLODEX_TOKEN), or add the node with `clodexctl create node …`';
  const rows = [
    { name: 'unreached', in: coded(EXIT.CONNECT, 'cannot reach the engine: fetch failed'), hinted: true },
    { name: '401', in: coded(EXIT.AUTH, 'get sessions failed: unauthorized', { status: 401, body: { ok: false, error: 'unauthorized' } }), hinted: true },
    { name: 'stream drop', in: coded(EXIT.CONNECT, 'event stream closed by the engine'), hinted: false },
    { name: '403', in: coded(EXIT.AUTH, 'input failed: not the control holder', { status: 403, body: { ok: false, error: 'not the control holder' } }), hinted: false },
  ];
  for (const r of rows) {
    const before = shape(r.in);
    const out = tokenlessLocalEngineError(ctx, r.in);
    assert.strictEqual(out, r.in, `${r.name}: the same error is returned`);
    assert.deepStrictEqual(shape(out), r.hinted ? { ...before, message: before.message + HINT } : before, r.name);
  }
  const tokened = coded(EXIT.AUTH, 'get sessions failed: unauthorized', { status: 401 });
  assert.strictEqual(tokenlessLocalEngineError({ ...ctx, token: 't' }, tokened).message, 'get sessions failed: unauthorized');
});

test('resolve: --url and --ssh together is rejected, not silently ordered', () => {
  assert.throws(
    () => C.resolve(STORE, { env: {}, flags: { url: 'http://flag', ssh: 'user@box' } }),
    /either --url or --ssh, not both/);
});

// ── t54: the deploy-flavor record ────────────────────────────────────────────
//
// `upgrade <ctx>` cannot route without knowing which flavor built the node. A
// kubectl transport answers it (t951), but ssh cannot: the ssh flavor and a
// REMOTE-DOCKER deploy both save `{ssh: user@host}` — hence a field.

test('validateEntry: a deploy record is accepted, and is OPTIONAL (old ctxs need no migration)', () => {
  // The no-migration property, stated as a test: every context written before
  // this field existed still validates. A consumer that needs the flavor must
  // say what it cannot determine rather than guess.
  assert.doesNotThrow(() => C.validateEntry({ ssh: 'user@box' }));
  assert.doesNotThrow(() => C.validateEntry({ ssh: 'user@box', deploy: { flavor: 'ssh', host: 'user@box' } }));
  assert.doesNotThrow(() => C.validateEntry({
    kubectl: { target: 'svc/n', namespace: 'clodex' },
    deploy: { flavor: 'helm', release: 'n', namespace: 'clodex', kubeContext: 'docker-desktop' },
  }));
  // Every case here goes through validateEntry, never a direct validateDeploy:
  // the per-kind validators are private by rule (test/stores.test.js pins the
  // export list), and reaching past the one door in a test is how the next
  // person justifies exporting it in product code.
});

test('validateDeploy: an UNKNOWN flavor is carried, not rejected (t55) — but a malformed one is', () => {
  // t55 reversed t54's enum check, on blast radius. validateEntry gates EVERY
  // verb, so rejecting a flavor string this build doesn't know would make a
  // context written by a NEWER clodexctl unusable for `sessions`, `web`,
  // `describe node --test` — against a node that is up and whose TRANSPORT this build
  // understands perfectly. A working context killed by an advisory field only
  // one verb reads. The refusal belongs at `upgrade` (which does dispatch on
  // it), and cli/test/upgrade.test.js pins that it happens there.
  assert.doesNotThrow(() => C.validateEntry({ ssh: 'h', deploy: { flavor: 'kubernetes' } }),
    'a flavor this build cannot route must still be STORED and carried — refusing it here would take down every verb that never reads the field, against a node that is perfectly reachable');
  // SHAPE stays strict — that is the half that makes DATA-not-CODE mechanical.
  assert.throws(() => C.validateEntry({ ssh: 'h', deploy: { release: 'n' } }),
    /"deploy" needs a non-empty string flavor/,
    'a deploy record with no flavor at all must be rejected — the names are meaningless without the flavor that interprets them, so it is malformed rather than forward-compatible');
  assert.throws(() => C.validateEntry({ ssh: 'h', deploy: { flavor: '' } }),
    /"deploy" needs a non-empty string flavor/,
    'an EMPTY flavor is the missing case wearing a different shape, and must be rejected the same way');
  assert.throws(() => C.validateEntry({ ssh: 'h', deploy: { flavor: 7 } }),
    /"deploy" needs a non-empty string flavor/,
    'a non-string flavor must be rejected before the scalar loop accepts it as a legal number — a consumer would compare it against flavor names and silently match nothing');
  assert.throws(() => C.validateEntry({ ssh: 'h', deploy: 'helm' }),
    /"deploy" must be an object/,
    'a bare string must be rejected rather than treated as a flavor by convention');
});

test('validateDeploy: an argv CANNOT fit through the shape — arrays and blobs are rejected', () => {
  // The constraint is "store DATA, not CODE", and the scalar rule is what makes
  // that mechanical rather than a convention someone has to remember: an argv is
  // an ARRAY and a flag blob is an OBJECT, so both are refused by the shape
  // itself. This file is user-editable, and a persisted argv is a command line
  // the tool would later execute.
  assert.throws(
    () => C.validateEntry({ ssh: 'h', deploy: { flavor: 'helm', argv: ['helm', 'upgrade', '--install', 'n'] } }),
    /"deploy\.argv" must be a scalar .*got an array — "deploy" records identifying NAMES, never an argv/,
    'a persisted ARGV was accepted — that is a command line the tool would later execute, sitting in a user-editable file; the scalar rule is what makes "data, not code" mechanical instead of a convention');
  assert.throws(
    () => C.validateEntry({ ssh: 'h', deploy: { flavor: 'helm', flags: { set: 'image.tag=4.5.0' } } }),
    /"deploy\.flags" must be a scalar .*got object/,
    'an opaque blob of flags-to-re-run was accepted — same defect as an argv, one indirection away');
  // scalars of every stripe are fine, and a null field is simply absent.
  assert.doesNotThrow(() => C.validateEntry({
    ssh: 'h', deploy: { flavor: 'ssm', target: 'i-1', port: 7900, persistent: true, region: null },
  }));
});

test('validateDeploy: an ssh-flavor and a docker-flavor context are DISTINGUISHABLE (the whole point)', () => {
  // Byte-identical transports. Before this field the only difference was
  // nothing — which is why an upgrade would have had to guess between re-running
  // the installer and pulling a new container image.
  const sshCtx = { ssh: 'user@box', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@box' } };
  const dockerCtx = { ssh: 'user@box', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' } };
  assert.strictEqual(sshCtx.ssh, dockerCtx.ssh, 'premise: the transports really are identical');
  assert.doesNotThrow(() => C.validateEntry(sshCtx));
  assert.doesNotThrow(() => C.validateEntry(dockerCtx));
  assert.notStrictEqual(sshCtx.deploy.flavor, dockerCtx.deploy.flavor,
    'the flavor is the only thing that tells these two apart — if this ever fails, upgrade routing is guessing again');
  assert.strictEqual(dockerCtx.deploy.container, 'clodexctl-edge',
    'and the docker record carries the container name, which the ctx key alone does not give you');
});

const NODE_TOKEN = 'tok-made-up-2';
const NODE_URL = 'http://127.0.0.1:7900';
const asRoot = !!process.getuid && process.getuid() === 0;

function nodeHome({ content = `${NODE_TOKEN}\n`, mode = 0o600, via = 'file', remoteEnv = null, port = 7900 } = {}) {
  const home = mkTmpRoot('ctx-');
  const data = path.join(home, '.config', 'clodex');
  const tokens = path.join(data, 'tokens');
  fs.mkdirSync(tokens, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(data, 'ui-settings.json'), JSON.stringify({ remotePort: port }));
  if (remoteEnv) fs.writeFileSync(path.join(data, 'remote.env'), remoteEnv);
  const file = path.join(tokens, 'remote-token');
  if (via === 'dir') fs.mkdirSync(file);
  if (via === 'link') fs.symlinkSync(path.join(tokens, 'elsewhere'), file);
  if (via === 'file' || via === 'link') {
    const real = via === 'link' ? path.join(tokens, 'elsewhere') : file;
    fs.writeFileSync(real, content);
    fs.chmodSync(real, mode);
  }
  return { home, data, file };
}

const implicit = { url: NODE_URL, name: '(local engine)' };
const NODE_TOKEN_ROWS = [
  { name: 'implicit in a shell', want: { ...implicit, token: 'tok-made-up-2' } },
  { name: 'CLODEX_SEAT set', env: { CLODEX_SEAT: 'a' }, want: { ...implicit, tokenFileReason: 'seat' } },
  { name: 'CLODEX_INTENT_SOCK set', env: { CLODEX_INTENT_SOCK: '/x/intent.sock' }, want: { ...implicit, tokenFileReason: 'seat' } },
  { name: 'CLODEX_SEAT_WORK set', env: { CLODEX_SEAT_WORK: '/x/work' }, want: { ...implicit, tokenFileReason: 'seat' } },
  { name: 'explicit url', flags: { url: 'http://127.0.0.1:7900' }, want: { url: NODE_URL, name: '(flags)' } },
  { name: 'CLODEX_URL', env: { CLODEX_URL: 'http://127.0.0.1:7900' }, want: { url: NODE_URL, name: '(env)' } },
  { name: 'explicit remote port', flags: { remotePort: '7900' }, want: implicit },
  { name: 'explicit port', flags: { port: '7900' }, want: implicit },
  { name: 'explicit host', flags: { host: '127.0.0.1' }, want: implicit },
  { name: 'explicit transport', flags: { kubectl: 'svc/n' }, want: implicit },
  { name: 'named context', ctxName: 'n', flags: { ctx: 'n' }, want: { url: NODE_URL, name: 'n' } },
  { name: 'current context', current: 'n', want: { url: NODE_URL, name: 'n' } },
  { name: 'current context that is gone', current: 'gone', want: implicit },
  { name: 'no file', file: { via: 'none' }, want: { ...implicit, tokenFileReason: 'missing' } },
  { name: 'a link', file: { via: 'link' }, want: { ...implicit, tokenFileReason: 'link' } },
  { name: 'a folder', file: { via: 'dir' }, want: { ...implicit, tokenFileReason: 'not-a-file' } },
  { name: 'mode 644', file: { mode: 0o644 }, modeRow: true, want: { ...implicit, tokenFileReason: 'mode' } },
  { name: 'mode 640', file: { mode: 0o640 }, modeRow: true, want: { ...implicit, tokenFileReason: 'mode' } },
  { name: 'empty', file: { content: '\n' }, want: { ...implicit, tokenFileReason: 'empty' } },
  { name: 'two lines', file: { content: 'tok-made-up-2\ntok-made-up-3\n' }, want: { ...implicit, tokenFileReason: 'lines' } },
  { name: 'CLODEX_REMOTE_TOKEN wins', env: { CLODEX_REMOTE_TOKEN: 'tok-made-up-env' }, unread: true, want: { ...implicit, token: 'tok-made-up-env' } },
  { name: 'remote.env wins', file: { remoteEnv: 'CLODEX_REMOTE_TOKEN=tok-made-up-renv\n' }, unread: true, want: { ...implicit, token: 'tok-made-up-renv' } },
];

for (const row of NODE_TOKEN_ROWS) {
  test(`node token file: ${row.name}`, { skip: row.modeRow && asRoot ? 'uid 0 ignores file modes' : false }, (t) => {
    const { home, file } = nodeHome(row.file);
    const looked = [];
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (p, ...rest) => { if (p === file) looked.push(p); return lstat(p, ...rest); });
    const store = { current: row.current || null, contexts: { n: { url: NODE_URL } } };
    const got = C.resolve(store, { ctxName: row.ctxName, env: row.env || {}, flags: row.flags || {}, home, platform: 'linux', nodeTokenFile: true });
    assert.deepStrictEqual(got, row.want);
    if (row.unread) assert.strictEqual(looked.length, 0, 'the file is not looked at');
  });
}

const STEERED_ROWS = [
  { name: 'CLODEX_DATA_DIR', port: 7901, url: 'http://127.0.0.1:7901', opts: ({ dir }) => ({ env: { CLODEX_DATA_DIR: dir } }) },
  { name: '--data-dir', port: 7902, url: 'http://127.0.0.1:7900', opts: ({ dir }) => ({ flags: { 'data-dir': dir } }) },
  { name: 'XDG_CONFIG_HOME', port: 7903, url: 'http://127.0.0.1:7903', opts: ({ other }) => ({ env: { XDG_CONFIG_HOME: other } }) },
  { name: 'APPDATA', port: 7904, url: 'http://127.0.0.1:7904', opts: ({ other }) => ({ platform: 'win32', env: { APPDATA: other } }) },
];
for (const row of STEERED_ROWS) {
  test(`node token file: off under ${row.name}`, () => {
    const { home } = nodeHome();
    const other = path.join(home, 'other');
    const dir = path.join(other, 'clodex');
    for (const [folder, settings] of [[dir, { remotePort: row.port }], [path.join(home, 'AppData', 'Roaming', 'clodex'), {}]]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'ui-settings.json'), JSON.stringify(settings));
    }
    const opts = { env: {}, home, platform: 'linux', nodeTokenFile: true, ...row.opts({ dir, other }) };
    assert.deepStrictEqual(C.resolve(EMPTY(), opts), { url: row.url, name: '(local engine)' });
  });
}

test('node token file: a variable naming the default folder steers nothing', () => {
  const { home } = nodeHome();
  const attached = { ...implicit, token: 'tok-made-up-2' };
  const env = { XDG_CONFIG_HOME: path.join(home, '.config'), CLODEX_DATA_DIR: '' };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env, home, platform: 'linux', nodeTokenFile: true }), attached);
  const appData = { APPDATA: path.join(home, 'AppData', 'Roaming') };
  assert.deepStrictEqual(C.resolve(EMPTY(), { env: appData, home, platform: 'win32', nodeTokenFile: true }), attached);
});

test('node token file: with no userData a refused file is named on the no-context error', { skip: asRoot ? 'uid 0 ignores file modes' : false }, () => {
  const { home, data, file } = nodeHome({ mode: 0o644 });
  fs.rmSync(path.join(data, 'ui-settings.json'));
  const ask = (env) => () => C.resolve(EMPTY(), { env, home, platform: 'linux', nodeTokenFile: true });
  assert.throws(ask({}), /no context selected .*\(the node's wire token file was not used: mode\)$/);
  assert.throws(ask({ CLODEX_SEAT: 'a' }), /the local engine is the default$/);
  fs.rmSync(file);
  assert.throws(ask({}), /the local engine is the default$/);
});

test('node token file: a file of another user is not used', { skip: asRoot ? 'uid 0 owns the row file under any uid check' : !process.getuid }, (t) => {
  const { home } = nodeHome();
  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  assert.deepStrictEqual(C.resolve(EMPTY(), { env: {}, home, platform: 'linux', nodeTokenFile: true }), { ...implicit, tokenFileReason: 'owner' });
});

test('node token file: used with no userData found, and read only for a caller that asks', () => {
  const { home, data } = nodeHome();
  assert.deepStrictEqual(C.resolve(EMPTY(), { env: {}, home, platform: 'linux' }), implicit);
  fs.rmSync(path.join(data, 'ui-settings.json'));
  assert.deepStrictEqual(C.resolve(EMPTY(), { env: {}, home, platform: 'linux', nodeTokenFile: true }), { ...implicit, token: 'tok-made-up-2' });
  assert.throws(() => C.resolve(EMPTY(), { env: { CLODEX_SEAT: 'a' }, home, platform: 'linux', nodeTokenFile: true }), /no context selected/);
});

async function runOnGatedNode(t, { env = {}, file = {}, argv = ['get', 'sessions'], home = true, store = null } = {}) {
  const http = require('node:http');
  const { run } = require('../src/main');
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization || null);
    const ok = req.headers.authorization === `Bearer ${NODE_TOKEN}`;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(ok ? '{"ok":true,"sessions":[]}' : '{"ok":false,"error":"unauthorized"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const node = nodeHome({ ...file, port: server.address().port });
  if (store) fs.writeFileSync(path.join(node.home, 'contexts.json'), store, { mode: 0o600 });
  if (!home) {
    const saved = process.env.HOME;
    process.env.HOME = node.home;
    t.after(() => { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; });
    assert.strictEqual(os.homedir(), node.home, 'ENTER: the run sees the temp home');
  }
  let out = '';
  const fixed = require('../src/import').platformDataDirs({}, process.platform, node.home)[0];
  fs.mkdirSync(fixed, { recursive: true });
  fs.copyFileSync(path.join(node.data, 'ui-settings.json'), path.join(fixed, 'ui-settings.json'));
  const code = await run(argv, {
    stdout: (s) => (out += s), stderr: (s) => (out += s),
    env, ...(home ? { home: node.home } : {}),
    contextsFile: path.join(node.home, 'contexts.json'),
  });
  assert.ok(!out.includes(NODE_TOKEN) && !out.includes(node.home), 'no token and no path in the output');
  return { code, out, seen };
}

test('withWire: in a node shell the token file opens the gated local engine', async (t) => {
  const { code, seen } = await runOnGatedNode(t);
  assert.strictEqual(code, 0);
  assert.deepStrictEqual([...new Set(seen)], ['Bearer tok-made-up-2']);
});

test('describe node --test: in a node shell the token file opens the gated local engine', async (t) => {
  const { code, seen } = await runOnGatedNode(t, { argv: ['describe', 'node', '--test'] });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual([...new Set(seen)], ['Bearer tok-made-up-2']);
});

const REFUSED_ROWS = [
  { name: 'in a seat', env: { CLODEX_INTENT_SOCK: '/x/intent.sock' },
    text: "clodexctl: get sessions failed: unauthorized — clodexctl inside a seat or a Clodex terminal tab does not read the node's wire token; use a context that holds one\n" },
  { name: 'with an empty file', file: { content: '' },
    text: "clodexctl: get sessions failed: unauthorized — the node's wire token file was not used (empty); pass a context that holds a token, or fix the file\n" },
  { name: 'with an injected env and no home', home: false, wayOut: true },
  { name: 'with a contexts store that does not parse', store: '{"current":"prod",}',
    text: /^clodexctl: get sessions failed: unauthorized — the contexts file could not be used \(not-json\), so this call went to the local engine at http:\/\/127\.0\.0\.1:\d+ with no token; fix the file, or pass --token \(or CLODEX_TOKEN\)\n$/ },
  { name: 'on describe node --test in a seat', argv: ['describe', 'node', '--test'], env: { CLODEX_SEAT: 'a' },
    text: "clodexctl: describe node --test failed: unauthorized — clodexctl inside a seat or a Clodex terminal tab does not read the node's wire token; use a context that holds one\n" },
  { name: 'with an explicit port', argv: ['get', 'sessions', '--remote-port', '7900'], wayOut: true },
];
for (const { name, text, wayOut, ...opts } of REFUSED_ROWS) {
  test(`withWire: a 401 ${name} sends no token and says why`, async (t) => {
    const { code, out, seen } = await runOnGatedNode(t, opts);
    assert.strictEqual(code, 4);
    assert.deepStrictEqual([...new Set(seen)], [null]);
    if (wayOut) assert.match(out, LOCAL_ENGINE_WAY_OUT);
    else if (text instanceof RegExp) assert.match(out, text);
    else assert.strictEqual(out, text);
  });
}

test('create node --import does not copy the node token file into a stored context', async (t) => {
  const { run } = require('../src/main');
  const { home, data } = nodeHome();
  const saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; });
  assert.strictEqual(os.homedir(), home, 'ENTER: the import sees the temp home');
  const contextsFile = path.join(home, 'contexts.json');
  const code = await run(['create', 'node', '--import'], { stdout: () => {}, stderr: () => {}, env: { CLODEX_DATA_DIR: data }, home, contextsFile });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, { local: { url: NODE_URL } });
});
