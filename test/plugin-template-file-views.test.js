'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

process.env.CLODEX_HOME = mkTmpRoot('clodex-t3452-home-');
process.env.CLODEX_DATA_DIR = mkTmpRoot('clodex-t3452-data-');
const { createEngine } = require('./lib/engine-isolation');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createRemoteWiring } = require('../remote-wiring');
const { createLocalPorts } = require('../operator-assistant-ports');
const { createPluginTemplateView } = require('../plugin-template-view');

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

function localCall(operator, over = {}) {
  const handlers = {};
  const base = {
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    fs, path, manager: engine.manager,
    fetchFilePeek: engine.fetchFilePeek, fetchFileDiff: engine.fetchFileDiff,
    writeFilePeek: (_name, at, content) => { fs.writeFileSync(at, content); return { ok: true }; },
    getPluginLoader: () => ({ isTemplateFile: (at) => at === file }),
    isHiddenTemplate: engine.isHiddenTemplate,
    surfaceOfSender: () => (operator ? 'desktop' : 'web'), terminalWriteOfSender: () => false,
    log: { info() {}, warn() {}, error() {} },
    ...over,
  };
  registerIpcHandlers(new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => () => {}) }));
  return (channel, ...args) => handlers[channel]({}, ...args);
}

function peerQuery(cwd = plugin) {
  let srv = null;
  let query = null;
  const manager = {
    sessions: new Map([['seat', { name: 'seat', agentType: 'claude', cwd }]]),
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

async function asSeat(fn, cwd = plugin) {
  engine.manager.sessions.set('seat', { name: 'seat', cwd });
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
    const got = query('filePeek', file, range);
    assert.ok(clean(got), JSON.stringify(range));
    assert.strictEqual(got.error, 'this template can only be shown whole', JSON.stringify(range));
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

test('a save to a relative template path, or one with outer spaces, keeps the password', () => asSeat(async () => {
  const call = localCall(true, { writeFilePeek: engine.writeFilePeek });
  const before = fs.readFileSync(file);
  try {
    for (const at of ['templates/audit.json', `  ${file}  `]) {
      const sent = `{"type":"claude","proxy":"${SHOWN}"}\n`;
      assert.strictEqual((await call('file:write', 'seat', at, sent, Math.trunc(fs.statSync(file).mtimeMs))).ok, true, 'ENTER: the save landed');
      assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).proxy, CRED, at);
    }
  } finally { fs.writeFileSync(file, before); }
}));

test('a diff of a file that replaced a folder of HEAD is refused', () => asSeat(async () => {
  const dir = path.dirname(file);
  const kept = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, 'x');
  try {
    assert.deepStrictEqual(await engine.fetchFileDiff('seat', 'templates'), NO_FILE);
  } finally {
    fs.rmSync(dir);
    fs.mkdirSync(dir);
    fs.writeFileSync(file, kept);
  }
}));

test('a deleted template is diffed without the password when its templates folder or its plugin folder is gone', async () => {
  const root = path.join(reg, 'plugins');
  const gone = path.join(root, 'gone');
  const tpl = path.join(gone, 'templates', 'audit.json');
  fs.mkdirSync(path.dirname(tpl), { recursive: true });
  fs.writeFileSync(path.join(gone, 'manifest.json'), '{}');
  fs.writeFileSync(tpl, `{"proxy":"${CRED}"}\n`);
  const run = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], RUN);
  run('init', '-q');
  run('add', 'gone');
  run('commit', '-qm', 'one');
  engine.manager.sessions.set('seat', { name: 'seat', cwd: root });
  try {
    for (const removed of [path.dirname(tpl), gone]) {
      fs.rmSync(removed, { recursive: true });
      const got = await engine.fetchFileDiff('seat', tpl);
      assert.ok(got.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the deletion is in the diff');
      assert.ok(clean(got));
    }
  } finally {
    engine.manager.sessions.delete('seat');
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    fs.rmSync(gone, { recursive: true, force: true });
  }
});

test('a file that replaced a staged folder is refused in a repo with no commit, and a staged file there is diffed', async () => {
  const root = mkTmpRoot('clodex-t3467-unborn-');
  const dir = path.join(root, 'templates');
  const other = path.join(root, 'plain.txt');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'audit.json'), `{"proxy":"${CRED}"}\n`);
  fs.writeFileSync(other, 'one\n');
  const run = (...args) => execFileSync('git', ['-C', root, ...args], { ...RUN, encoding: 'utf8' });
  run('init', '-q');
  run('add', 'templates', 'plain.txt');
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, 'x');
  fs.writeFileSync(other, 'two\n');
  assert.ok(run('diff', '--', 'templates').includes(CRED), 'ENTER: git shows the staged child as deleted');
  engine.manager.sessions.set('seat', { name: 'seat', cwd: root });
  try {
    const got = await engine.fetchFileDiff('seat', 'templates');
    assert.ok(clean(got));
    assert.deepStrictEqual(got, NO_FILE);
    const plain = await engine.fetchFileDiff('seat', 'plain.txt');
    assert.ok(plain.ok && plain.diff.includes('+two'));
  } finally { engine.manager.sessions.delete('seat'); }
});

for (const [form, target] of [['full', (dev) => dev], ['relative', (dev, root) => path.relative(fs.realpathSync(root), fs.realpathSync(dev))]]) {
  test(`a template of a registered plugin is still known by its real path when the linked folder is gone: a ${form} link`, async () => {
    const root = path.join(reg, 'plugins');
    const repo = mkTmpRoot('clodex-t3467-dev-');
    const dev = path.join(repo, 'linked');
    const link = path.join(root, 'linked');
    const tpl = path.join(dev, 'templates', 'audit.json');
    fs.mkdirSync(path.dirname(tpl), { recursive: true });
    fs.writeFileSync(tpl, `{"proxy":"${CRED}"}\n`);
    fs.symlinkSync(target(dev, root), link, 'dir');
    const run = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], RUN);
    run('init', '-q');
    run('add', 'linked');
    run('commit', '-qm', 'one');
    assert.ok(fs.existsSync(path.join(link, 'templates', 'audit.json')), 'ENTER: the link leads to the folder');
    fs.rmSync(dev, { recursive: true });
    engine.manager.sessions.set('seat', { name: 'seat', cwd: repo });
    try {
      const got = await engine.fetchFileDiff('seat', tpl);
      assert.ok(got.diff.includes(`"proxy":"${SHOWN}"`), 'the deletion is shown without the credential');
      assert.ok(clean(got));
    } finally {
      engine.manager.sessions.delete('seat');
      fs.unlinkSync(link);
    }
  });
}

test('the Assistant reads a plugin template of a seat without the password and any other file as it is', async () => {
  const ports = createLocalPorts({
    sessions: () => [{ name: 'seat', cwd: plugin }], loadManifest: () => null, execFile, fs, path,
    templateView: createPluginTemplateView({ fs, isTemplateFile: (at) => at === file }),
  });
  const read = (kind, at) => ports.seatFiles({ seat: 'seat', kind, path: at });
  const peek = await read('filePeek', 'templates/audit.json');
  assert.ok(peek.includes(SHOWN), 'ENTER: the template was read');
  assert.ok(clean(peek));
  for (const at of ['templates/audit.json', 'templates']) {
    const diff = await read('fileDiff', at);
    assert.ok(diff.includes(SHOWN), `ENTER: ${at}`);
    assert.ok(clean(diff), at);
  }
  assert.strictEqual(await read('filePeek', 'notes.json'), `notes.json:\n${fs.readFileSync(notes, 'utf8')}`);
  const dir = path.dirname(file);
  const kept = fs.readFileSync(file);
  fs.writeFileSync(notes, `{"proxy":"${CRED}","n":1}\n`);
  assert.ok((await read('fileDiff', 'notes.json')).includes(CRED), 'another file\'s diff is as git wrote it');
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, 'x');
  try {
    const diff = await read('fileDiff', 'templates');
    assert.ok(diff.includes(SHOWN), 'ENTER: the old child is in the diff');
    assert.ok(clean(diff));
  } finally {
    fs.rmSync(dir);
    fs.mkdirSync(dir);
    fs.writeFileSync(file, kept);
    fs.writeFileSync(notes, `{"proxy":"${CRED}"}\n`);
  }
});

const teamDir = path.join(reg, 'teams', 'crew');
const libraryDir = path.join(reg, 'library', 'templates');
const teamFile = path.join(teamDir, 'templates', 'audit.json');
const libraryFile = path.join(libraryDir, 'audit.json');
const TEMPLATE = `{"type":"claude","proxy":"${CRED}"}\n`;
const put = (at, text = TEMPLATE) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); return at; };
const repoOf = (root, only = '.') => {
  const run = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], RUN);
  run('init', '-q');
  run('add', only);
  run('commit', '-qm', 'one');
};

test('ENTER: the made team folder is the one the engine reads teams from', () => {
  assert.strictEqual(engine.teamsDir, path.dirname(teamDir));
});

for (const [kind, at] of [['team', teamFile], ['library', libraryFile]]) {
  test(`a ${kind} template is peeked without the password, whole, raw and from an offset`, () => {
    put(at);
    const whole = engine.fetchFilePeek(at);
    assert.strictEqual(JSON.parse(whole.content).proxy, SHOWN, 'ENTER: the template was read');
    assert.ok(clean(whole));
    const raw = engine.fetchFilePeek(at, { raw: true });
    assert.strictEqual(JSON.parse(Buffer.from(raw.content, 'base64')).proxy, SHOWN);
    const part = engine.fetchFilePeek(at, { raw: true, offset: 5 });
    const text = Buffer.from(part.content, 'base64').toString('utf8');
    assert.ok(text.includes(SHOWN), 'ENTER: the chunk holds the address');
    assert.strictEqual(text, Buffer.from(raw.content, 'base64').toString('utf8').slice(5));
    const sliced = engine.fetchFilePeek(at, { offset: 5 });
    assert.strictEqual(sliced.error, 'this template can only be shown whole');
    assert.ok(clean(sliced));
  });

  test(`the shown text of a ${kind} template, saved by the file tab, keeps the password on disk`, () => asSeat(async () => {
    put(at);
    const call = localCall(true, { writeFilePeek: engine.writeFilePeek });
    const relative = path.relative(path.dirname(path.dirname(at)), at);
    for (const to of [at, relative, `  ${at}  `]) {
      const { content } = await call('file:peek', at);
      assert.ok(clean(content), 'ENTER: the shown text holds no password');
      const mtime = Math.trunc(fs.statSync(at).mtimeMs);
      assert.strictEqual((await call('file:write', 'seat', to, content, mtime)).ok, true, 'ENTER: the save landed');
      assert.strictEqual(JSON.parse(fs.readFileSync(at, 'utf8')).proxy, CRED);
    }
  }, path.dirname(path.dirname(at))));

  test(`a ${kind} template is read by a web page as by the desktop, without the password`, () => {
    put(at);
    const got = localCall(false)('file:peek', at);
    assert.strictEqual(JSON.parse(got.content).proxy, SHOWN);
  });
}

test('a modified and a deleted team template are diffed without the password', () => {
  const root = path.dirname(teamDir);
  put(teamFile);
  repoOf(root);
  return asSeat(async () => {
    try {
      put(teamFile, TEMPLATE.replace('claude', 'codex'));
      const changed = await engine.fetchFileDiff('seat', teamFile);
      assert.ok(changed.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the change is in the diff');
      assert.ok(clean(changed));
      for (const removed of [teamFile, path.dirname(teamFile), teamDir]) {
        fs.rmSync(removed, { recursive: true });
        const got = await engine.fetchFileDiff('seat', teamFile);
        assert.ok(got.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the deletion is in the diff');
        assert.ok(clean(got));
        put(teamFile);
      }
    } finally { fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }); }
  }, root);
});

test('a linked folder of templates does not get around the redaction, also when its target is gone', async () => {
  const target = mkTmpRoot('clodex-t3488-target-');
  put(path.join(target, 'templates', 'audit.json'));
  const link = path.join(path.dirname(teamDir), 'linked');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, 'dir');
  const direct = path.join(target, 'templates', 'audit.json');
  try {
    assert.strictEqual(JSON.parse(engine.fetchFilePeek(direct).content).proxy, SHOWN);
    fs.rmSync(target, { recursive: true });
    assert.strictEqual(engine.isHiddenTemplate(direct), true);
  } finally { fs.unlinkSync(link); }
});

test('a linked node reads and diffs a team template of a seat in the team folder without the password', () => asSeat(async () => {
  put(teamFile);
  repoOf(teamDir);
  put(teamFile, TEMPLATE.replace('claude', 'codex'));
  const query = peerQuery(teamDir);
  try {
    const peek = query('filePeek', teamFile);
    assert.strictEqual(JSON.parse(peek.content).proxy, SHOWN, 'ENTER: the peer read the template');
    assert.ok(clean(peek));
    const diff = await query('fileDiff', teamFile);
    assert.ok(diff.diff.includes(`"proxy":"${SHOWN}"`), 'ENTER: the peer got the diff');
    assert.ok(clean(diff));
  } finally { fs.rmSync(path.join(teamDir, '.git'), { recursive: true, force: true }); }
}, teamDir));

test('a deleted team or library template is diffed without the password when its folder was replaced', async () => {
  const gone = path.join(mkTmpRoot('clodex-t3491-gone-'), 'no');
  const teams = path.dirname(teamDir);
  const library = path.dirname(libraryDir);
  const rows = [
    ['team folder replaced by a file', teams, teamFile, teamDir, (at) => fs.writeFileSync(at, 'x')],
    ['team templates folder replaced by a dangling link', teams, teamFile, path.dirname(teamFile), (at) => fs.symlinkSync(gone, at)],
    ['library templates folder replaced by a dangling link', library, libraryFile, libraryDir, (at) => fs.symlinkSync(gone, at)],
    ['teams folder replaced by a dangling link', reg, teamFile, teams, (at) => fs.symlinkSync(gone, at), 'teams'],
  ];
  for (const [row, root, at, folder, replace, only] of rows) {
    put(at);
    repoOf(root, only);
    try {
      fs.rmSync(folder, { recursive: true });
      replace(folder);
      const got = await asSeat(() => engine.fetchFileDiff('seat', at), root);
      assert.ok(got.diff.includes(`"proxy":"${SHOWN}"`), `ENTER: ${row}`);
      assert.ok(clean(got), row);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
      put(at);
    }
  }
});

test('the Assistant reads and diffs a team template of a seat without the password', async () => {
  put(teamFile);
  repoOf(teamDir);
  put(teamFile, TEMPLATE.replace('claude', 'codex'));
  const ports = createLocalPorts({
    sessions: () => [{ name: 'seat', cwd: teamDir }], loadManifest: () => null, execFile, fs, path,
    templateView: createPluginTemplateView({ fs, isTemplateFile: engine.isHiddenTemplate }),
  });
  try {
    for (const kind of ['filePeek', 'fileDiff']) {
      const got = await ports.seatFiles({ seat: 'seat', kind, path: 'templates/audit.json' });
      assert.ok(got.includes(SHOWN), `ENTER: ${kind}`);
      assert.ok(clean(got), kind);
    }
  } finally { fs.rmSync(path.join(teamDir, '.git'), { recursive: true, force: true }); }
});

test('a json file with a proxy outside the template folders is shown as it is', () => {
  const root = mkTmpRoot('clodex-t3488-other-');
  for (const at of [path.join(root, 'templates', 'a.json'), path.join(teamDir, 'a.json'), path.join(libraryDir, 'deep', 'a.json')]) {
    put(at);
    assert.strictEqual(engine.fetchFilePeek(at).content, TEMPLATE);
  }
});

test('a save to a json file outside the template folders lands byte for byte', async () => {
  const root = mkTmpRoot('clodex-t3491-write-');
  for (const at of [path.join(root, 'templates', 'a.json'), path.join(teamDir, 'a.json'), path.join(libraryDir, 'deep', 'a.json')]) {
    put(at);
    const sent = `{ "type":"claude", "proxy":"${SHOWN}" }\n`;
    assert.strictEqual((await localCall(true)('file:write', 'seat', at, sent, 1)).ok, true, 'ENTER: the save landed');
    assert.strictEqual(fs.readFileSync(at, 'utf8'), sent);
  }
});
