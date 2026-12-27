'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

process.env.CLODEX_HOME = mkTmpRoot('clodex-t3452-home-');
process.env.CLODEX_DATA_DIR = mkTmpRoot('clodex-t3452-data-');
const { createEngine } = require('./lib/engine-isolation');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createRemoteWiring } = require('../remote-wiring');

const CRED = 'http://u1:p1@127.0.0.1:9/';
const SHOWN = 'http://127.0.0.1:9/';

const reg = mkTmpRoot('clodex-t3452-reg-');
const plugin = path.join(reg, 'plugins', 'mine');
const file = path.join(plugin, 'templates', 'audit.json');
const notes = path.join(plugin, 'notes.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(path.join(plugin, 'manifest.json'), '{}');
fs.writeFileSync(file, `{"type":"claude","proxy":"${CRED}"}\n`);
fs.writeFileSync(notes, `{"proxy":"${CRED}"}\r\n`);
const RUN = { timeout: 30000, killSignal: 'SIGKILL' };
const git = (...args) => execFileSync('git', ['-C', plugin, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], RUN);
git('init', '-q');
git('add', 'templates', 'notes.json', 'manifest.json');
git('commit', '-qm', 'one');
fs.writeFileSync(file, `{"type":"codex","proxy":"${CRED}"}\n`);
fs.writeFileSync(notes, `{"proxy":"${CRED}"}\n`);

const engine = createEngine({
  userDataPath: mkTmpRoot('clodex-t3452-ud-'), seams: { noSeed: true, registryDir: reg }, log: { info() {}, warn() {}, error() {} },
});

function localCall(operator) {
  const handlers = {};
  const base = {
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    fs, path, manager: engine.manager,
    fetchFilePeek: engine.fetchFilePeek, fetchFileDiff: engine.fetchFileDiff,
    writeFilePeek: (_name, at, content) => { fs.writeFileSync(at, content); return { ok: true }; },
    getPluginLoader: () => ({ isTemplateFile: (at) => at === file }),
    surfaceOfSender: () => (operator ? 'desktop' : 'web'), terminalWriteOfSender: () => false,
    log: { info() {}, warn() {}, error() {} },
  };
  registerIpcHandlers(new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => () => {}) }));
  return (channel, ...args) => handlers[channel]({}, ...args);
}

function peerQuery() {
  let srv = null;
  let query = null;
  const manager = {
    sessions: new Map([['seat', { name: 'seat', agentType: 'claude', cwd: plugin }]]),
    list: () => [], write: () => {}, resize: () => {}, injectTracked: () => {}, injectText: () => {},
    deliverPeerDm: () => {}, gateUserMessage: () => {}, writeUserMessage: () => {}, parkedCount: () => 0,
    listOperatorParked: () => [], cancelParked: () => {}, _sendToSession: () => {}, _broadcast: () => {},
  };
  const stub = () => () => {};
  const deps = new Proxy({
    REGISTRY_DIR: reg, MSG_DIR: path.join(reg, 'messages'), fs, path, os, log: { info() {}, warn() {}, error() {} }, manager,
    fetchFilePeek: engine.fetchFilePeek, fetchFileDiff: engine.fetchFileDiff,
    getPersistence: () => ({ get: () => undefined }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readRemoteEnvToken: () => null, resolveRemoteToken: () => null,
  }, { get: (t, k) => (k in t ? t[k] : stub()) });
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  remoteMod.RemoteServer = function (o) {
    query = o.query;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  return (kind, at, more) => query('seat', kind, { path: at, ...more });
}

async function asSeat(fn) {
  engine.manager.sessions.set('seat', { name: 'seat', cwd: plugin });
  try { return await fn(); } finally { engine.manager.sessions.delete('seat'); }
}

const clean = (got) => !/u1:|:p1/.test(JSON.stringify(got));
const NO_FILE = { ok: false, error: 'Only a file can be diffed' };

test('a diff of a folder is refused and a path relative to the session folder is redacted or refused', () => asSeat(async () => {
  for (const operator of [true, false]) {
    const call = localCall(operator);
    for (const at of [path.dirname(file), plugin, 'templates', 'templates/', '.', path.join(plugin, 'none'), '*', 'templates/*.json']) {
      assert.deepStrictEqual(await call('file:diff', 'seat', at), NO_FILE, `${operator} ${at}`);
    }
    const rel = await call('file:diff', 'seat', 'templates/audit.json');
    assert.ok(clean(rel));
    if (operator) assert.ok(rel.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the diff reached the page');
    else assert.strictEqual(rel.ok, false);
  }
}));

test('a file whose name is a git pattern is diffed alone', () => asSeat(async () => {
  const star = path.join(plugin, 't*');
  fs.writeFileSync(star, 'x');
  try {
    assert.deepStrictEqual(await engine.fetchFileDiff('seat', star), { ok: true, untracked: true, clean: false, diff: '' });
  } finally { fs.rmSync(star); }
}));

test('a deleted file is still diffed, without the password, and a deleted folder is not', () => asSeat(async () => {
  const kept = fs.readFileSync(file);
  fs.rmSync(file);
  try {
    const got = await engine.fetchFileDiff('seat', file);
    assert.ok(got.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the deletion is in the diff');
    assert.ok(clean(got));
    fs.rmdirSync(path.dirname(file));
    for (const at of ['templates', 'templates/']) assert.deepStrictEqual(await engine.fetchFileDiff('seat', at), NO_FILE);
  } finally {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, kept);
  }
}));

test('a linked node reads a plugin template without the password and any other file as it is', () => asSeat(async () => {
  const query = peerQuery();
  const peek = query('filePeek', file);
  assert.strictEqual(JSON.parse(peek.content).proxy, SHOWN, 'ENTER: the peer read the template');
  assert.ok(clean(peek));
  const raw = query('filePeek', file, { raw: true, offset: 0, length: 4096 });
  assert.strictEqual(JSON.parse(Buffer.from(raw.content, 'base64')).proxy, SHOWN);
  const before = fs.readFileSync(file, 'utf8').indexOf('http');
  for (const range of [{ offset: 1 }, { offset: before - 1 }, { offset: 0, length: 40 }]) {
    assert.ok(clean(query('filePeek', file, range)), JSON.stringify(range));
  }
  const whole = fs.readFileSync(notes, 'utf8');
  assert.strictEqual(query('filePeek', notes, { offset: 1 }).content, whole.slice(1));
  const diff = await query('fileDiff', file);
  assert.ok(diff.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the peer got the diff');
  assert.ok(clean(diff));
  assert.deepStrictEqual(await query('fileDiff', path.dirname(file)), NO_FILE);
  assert.strictEqual(query('filePeek', notes).content, fs.readFileSync(notes, 'utf8'));
  assert.strictEqual((await query('fileDiff', notes)).diff, execFileSync('git', ['-C', plugin, 'diff', 'HEAD', '--no-color', '--', notes], { ...RUN, encoding: 'utf8' }));
}));

test('the text a linked node or a local page was shown, saved by the file tab, keeps the password on disk', () => asSeat(async () => {
  const call = localCall(true);
  const before = fs.readFileSync(file);
  try {
    for (const read of [() => peerQuery()('filePeek', file), () => call('file:peek', file)]) {
      const { content } = await read();
      assert.ok(clean(content), 'ENTER: the shown text holds no password');
      await call('file:write', 'seat', file, content, 1);
      assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).proxy, CRED);
    }
  } finally { fs.writeFileSync(file, before); }
}));
