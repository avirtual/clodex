'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { NOT_ON_THIS_SURFACE, HOST_API_VERSION } = require('../plugin-api');
const { createPluginLoader } = require('../plugin-loader');
const { createPluginHostEngine } = require('../plugin-host-engine');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createWebHost } = require('../web-host');
const { createEngine } = require('./lib/engine-isolation');
const WebSocket = require('ws');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { openPluginTemplate, templateDeps, formBody } = require('./lib/plugin-template-editor');
const { initStores } = require('../stores');

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const REFUSED = { ok: false, error: NOT_ON_THIS_SURFACE };

const WEB_CHANNELS = `
accounts:add
accounts:clearApiKey
accounts:list
accounts:move-by-model
accounts:remove
accounts:resync
accounts:setApiKey
accounts:update
agents:get
agents:list
agents:remove
agents:save
app:getVersion
app:openExternal
app:openWirescope
app:restore-sessions
console:live
console:read
ctl:context
ctl:help
ctl:run
defaults:setBuiltinDeny
defaults:setSkillDeny
defaults:setToolDeny
diagnostics:get
dialog:confirmDeployFix
dialog:confirmKill
dialog:confirmPeerKill
dialog:confirmPeerReload
dialog:confirmPeerRestart
dialog:confirmPeerUpdate
dialog:selectDirectory
discovery:scan
drawer:armSelection
drawer:inspectSelection
drawer:releaseSelection
envDefaults:get
envDefaults:restore
envScopes:delete
envScopes:get
envScopes:set
exec:get
exec:list
exec:remove
exec:save
file:diff
file:open
file:openBytes
file:peek
file:resolve
file:reveal
file:saveBytes
file:write
help:index
help:page
idlePause:answer
idlePause:current
intents:catalog
log:voice
mcp:appliedStale
mcp:discover
mcp:get
mcp:import
mcp:list
mcp:readiness
mcp:remove
mcp:save
messages:get
messages:search
messages:stats
notifications:handled
notifications:list
notifications:markAllRead
notifications:markRead
notifications:page
notifications:remove
notifications:reopen
notifications:reply
notifications:unreadCount
offer:directory
offer:get
offer:set
opClients:create
opClients:list
opClients:remove
opClients:revoke
opClients:setGrants
peer:attach
peer:attachedNames
peer:catalogs
peer:closeWeb
peer:context-menu
peer:control
peer:controlledNames
peer:createSession
peer:deploy
peer:deployConfig
peer:deployFix
peer:detach
peer:forgetAttached
peer:forgetControlled
peer:header-menu
peer:importApply
peer:importPreview
peer:input
peer:killSession
peer:list
peer:openWeb
peer:probe
peer:query
peer:resize
peer:restart
peer:restartSession
peer:sessionArgs
peer:setDisabled
peer:setRelayAllowed
peer:setSessionArgs
peer:setSessionSkills
peer:setShareAgents
peer:setShellAllowed
peer:setVisible
peer:skillCatalog
peer:visible
peer:visibleAdd
peer:visibleRemove
plugin:catalog
plugin:invoke
plugins:writeBundleFile
prompts:inject
prompts:list
prompts:remove
prompts:removeTeam
prompts:save
prompts:saveTeam
proxy:bust
proxy:context
proxy:hold
proxy:report
proxy:setStripLevel
proxy:snapshot
proxy:subagentFeed
pty-input
remote:setToken
remote:status
requests:count
requests:snapshot
sandbox:bootstrapLog
sandbox:clearToken
sandbox:createBox
sandbox:deleteBox
sandbox:detect
sandbox:down
sandbox:figures
sandbox:getConfig
sandbox:listBoxes
sandbox:logsTail
sandbox:openWeb
sandbox:ports
sandbox:rebuild
sandbox:self
sandbox:setConfig
sandbox:setToken
sandbox:status
sandbox:translatePath
sandbox:up
seat:commands
seat:control
seat:draft
seat:file-upload
seat:image-upload
seat:interrupt
seat:permission
seat:send
session:agentCatalog
session:archive
session:context-menu
session:create
session:cwdSuggestions
session:draftOpen
session:exportMarkdown
session:files
session:flushPending
session:focused
session:forget
session:getArgs
session:grantable
session:history
session:info
session:kill
session:list
session:markWorktree
session:move
session:move-to-peer
session:move-to-workspace
session:noteCwd
session:peekPending
session:pluginGrants
session:rename
session:reservedNames
session:resize
session:restart
session:retrySpawn
session:reveal
session:scratch-cancel
session:setAgents
session:setArgs
session:setAutoCompact
session:setGrantable
session:setIntents
session:setLabel
session:setPluginGrants
session:setPlugins
session:setSkills
session:setTools
session:setVoice
session:skillCatalog
session:unarchive
settings:get
settings:set
settings:setVoiceMode
settings:skillCatalogFor
settings:toolCatalogFor
settings:voiceMode
setup:complete
setup:state
sidebar:meta
skilllib:get
skilllib:list
skilllib:remove
skilllib:save
speech:own
suiteRunner:activity
suiteRunner:get
suiteRunner:output
suiteRunner:set
team:activity
team:addRole
team:create
team:createBare
team:delete
team:deleteCheck
team:forCwd
team:gather
team:get
team:join
team:names
team:preflight
team:removeRole
team:renameRole
team:rolePrompts
team:runner
team:runnerReach
team:setLead
team:setLeadExecGrants
team:setRole
team:setRunner
team:setTrunk
team:setWatchdog
team:stockRoles
team:trunk
templates:exportFromSession
templates:list
templates:remove
templates:removeTeam
templates:save
templates:saveByName
templates:saveTeam
theme:set
tools:check
tools:invalidate
transcript:pull
update:check
update:info
update:open
update:releases
voice:draft
voice:markOrigin
voice:record
voice:recording
voice:unmarkOrigin
wire:hold
wire:quota
wirescope:autoClearStatus
wirescope:prune
wirescope:pruneInfo
wirescope:restart
wirescope:start
wirescope:status
wirescope:stop
workspace:current
workspace:delete
workspace:getView
workspace:list
workspace:new
workspace:setName
workspace:setView
worktree:create
worktree:info
worktree:remove
wterm:resize
wterm:spawn
wterm:write
`.trim().split(/\s+/);

function webHostChannels() {
  const registered = [];
  const stub = () => () => {};
  const host = createWebHost({
    engine: { stores: {}, enablePluginAdmin: true },
    log: silentLog, port: 0, host: '127.0.0.1', userDataPath: os.tmpdir(),
    registerHandlers: (deps) => {
      const capture = { ...deps, handle: (ch) => registered.push(ch), on: (ch) => registered.push(ch) };
      registerIpcHandlers(new Proxy(capture, {
        get: (t, k) => (k in t || (typeof k === 'string' && k.startsWith('enable')) ? t[k] : stub()),
        has: (t, k) => k in t,
      }));
    },
  });
  host.close();
  return registered.sort();
}

function writePlugin(dir, id, extra = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id, name: id, version: '1.0.0', hostApi: HOST_API_VERSION, entry: { engine: 'engine.js' }, ...extra,
  }));
  fs.writeFileSync(path.join(dir, 'engine.js'), 'module.exports.activate = () => {};\n');
}

function tarball(base, sha, version) {
  const stage = path.join(base, `stage-${sha}`);
  const top = `owner-repo-${sha}`;
  writePlugin(path.join(stage, top), 'fetched', { version });
  execFileSync('tar', ['-czf', path.join(stage, 'out.tar.gz'), '-C', stage, top], { timeout: 30000, killSignal: 'SIGKILL' });
  return fs.readFileSync(path.join(stage, 'out.tar.gz'));
}

function httpsServing(current) {
  return {
    get(url, _opts, cb) {
      const req = new EventEmitter();
      req.setTimeout = () => req;
      const res = new EventEmitter();
      res.headers = {};
      res.resume = () => {};
      res.statusCode = /\/commits\//.test(url) ? 404 : 200;
      res.pipe = (dest) => { dest.write(current.bytes); dest.end(); return dest; };
      setImmediate(() => cb(res));
      return req;
    },
  };
}

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full);
      if (ent.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(full)}`;
      else if (ent.isDirectory()) { out[rel] = 'dir'; walk(full); }
      else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return out;
}

async function boot({ template } = {}) {
  const base = mkTmpRoot('clodex-web-admin-');
  const userDir = path.join(base, 'plugins');
  const fetchRoot = path.join(base, 'fetch');
  fs.mkdirSync(fetchRoot);
  writePlugin(path.join(base, 'core', 'built'), 'built');
  writePlugin(path.join(userDir, 'mine'), 'mine');
  if (template) {
    fs.mkdirSync(path.join(userDir, 'mine', 'templates'));
    fs.writeFileSync(path.join(userDir, 'mine', 'templates', 'audit.json'), JSON.stringify(template));
  }
  writePlugin(path.join(base, 'elsewhere', 'linked'), 'linked');
  writePlugin(path.join(base, 'elsewhere', 'candidate'), 'candidate');
  fs.symlinkSync(path.join(base, 'elsewhere', 'linked'), path.join(userDir, 'linked'));
  const v1 = tarball(base, 'abc1234', '1.0.0');
  const v2 = tarball(base, 'def5678', '2.0.0');
  const current = { bytes: v1 };

  let ui = { plugins: { enabled: ['built', 'mine'] } };
  const uiSettings = { get: () => ui, set: (patch) => { ui = { ...ui, ...patch }; return ui; } };
  const loader = createPluginLoader({
    fs, path,
    roots: [{ id: 'core', dir: path.join(base, 'core'), label: 'Built in' }, { id: 'user', dir: userDir, label: 'User' }],
    getUiSettings: () => uiSettings,
    log: silentLog,
    requireModule: (p) => require(p),
    https: httpsServing(current),
    execFile,
    os: { tmpdir: () => fetchRoot },
  });
  const sessions = new Map();
  const host = createPluginHostEngine({
    manager: { sessions, list: () => [], listForWorkspace: () => [], _broadcast() {}, _sendToSession() {}, windowForWorkspace: () => null, _injectText() {} },
    getUiSettings: () => uiSettings, log: silentLog, userDataPath: base, fs, path,
    gitWorktree: {}, telemetrySnapshot: () => null, getLoader: () => loader,
  });
  loader.loadAll(host);
  const installed = await loader.installFromSource('owner/repo');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  current.bytes = v2;

  const clientFor = (surface, over = {}) => {
    const handlers = new Map();
    const stub = () => () => {};
    registerIpcHandlers(new Proxy({
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => handlers.set(ch, fn),
      enablePluginAdmin: true,
      getPluginHost: () => host,
      getPluginLoader: () => loader,
      ...(surface ? { surfaceOfSender: () => surface } : { surfaceOfSender: undefined }),
      uiSettings,
      agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [] },
      manager: { sessions, list: () => [] },
      wirescope: { autoStartWanted: () => false, stop() {} },
      ...over,
      log: silentLog,
    }, { get: (t, k) => (k in t ? t[k] : stub()) }));
    return (ch, ...args) => handlers.get(ch)({}, ...args);
  };
  const state = () => ({
    enabled: ui.plugins.enabled, ui, running: host.catalog().map((p) => p.id).sort(),
    user: snapshot(userDir), core: snapshot(path.join(base, 'core')),
  });
  return { base, userDir, clientFor, state, host, loader };
}

const invoke = (method, ...args) => ['plugin:invoke', '_host', method, args];

const CALLS = (b) => [
  ['plugin:setEnabled', 'mine', false],
  ['plugin:setEnabled', 'fetched', true],
  ['plugins:writeBundleFile', 'mine', 'skills', 'note', 'written'],
  ['settings:set', { plugins: { enabled: ['built', 'mine', 'fetched'] } }],
  invoke('plugins.validateCandidate', path.join(b.base, 'elsewhere', 'candidate')),
  invoke('plugins.register', path.join(b.base, 'elsewhere', 'candidate')),
  invoke('plugins.unregister', 'linked'),
  invoke('plugins.rescan'),
  invoke('plugins.userRoot'),
  invoke('plugins.libraryCatalog'),
  invoke('plugins.resolveSource', 'owner/repo'),
  invoke('plugins.installFromSource', 'owner/repo'),
  invoke('plugins.resolveUpdate', 'fetched'),
  invoke('plugins.applyUpdate', 'fetched', 'def5678'),
  invoke('plugins.removeSourcePlugin', 'fetched'),
];

test('every plugin management call from a web surface without terminal rights or an undeclared one is refused and changes nothing', async () => {
  const b = await boot();
  const before = b.state();
  assert.deepStrictEqual(before.enabled, ['built', 'mine'], 'ENTER: a saved enabled list exists');
  assert.deepStrictEqual(before.running, ['built', 'mine'], 'ENTER: both enabled plugins run');
  assert.deepStrictEqual(Object.keys(before.user).filter((k) => !k.includes(path.sep)).sort(), ['fetched', 'linked', 'mine'],
    'ENTER: the plugins folder holds a hand-made, a linked and a fetched plugin');
  for (const surface of ['web', undefined]) {
    const call = b.clientFor(surface);
    for (const args of CALLS(b)) {
      assert.deepStrictEqual(await call(...args), REFUSED, `${surface}: ${JSON.stringify(args)}`);
      assert.deepStrictEqual(b.state(), before, `${surface}: ${JSON.stringify(args)} changed something`);
    }
  }
});

test('the same calls from the desktop surface take effect', async () => {
  const b = await boot();
  const call = b.clientFor('desktop');
  const host = (method, ...args) => call(...invoke(method, ...args));
  const candidate = path.join(b.base, 'elsewhere', 'candidate');

  assert.strictEqual((await call('plugin:setEnabled', 'mine', false)).ok, true);
  assert.deepStrictEqual(b.state().enabled, ['built']);
  assert.deepStrictEqual(b.state().running, ['built']);

  assert.strictEqual((await call('plugins:writeBundleFile', 'mine', 'skills', 'note', 'written')).ok, true);
  assert.strictEqual(b.state().user[path.join('mine', 'skills', 'note', 'SKILL.md')], 'written');

  assert.strictEqual((await host('plugins.validateCandidate', candidate)).ok, true);
  assert.strictEqual((await host('plugins.register', candidate)).ok, true);
  assert.strictEqual(b.state().user.candidate, `-> ${fs.realpathSync(candidate)}`);
  assert.strictEqual((await host('plugins.unregister', 'linked')).ok, true);
  assert.ok(!('linked' in b.state().user));

  call('settings:set', { plugins: { enabled: ['built', 'candidate'] } });
  assert.deepStrictEqual(b.state().enabled, ['built', 'candidate']);
  assert.deepStrictEqual((await host('plugins.rescan')).added, ['candidate']);
  assert.deepStrictEqual(b.state().running, ['built', 'candidate']);

  assert.deepStrictEqual(await host('plugins.userRoot'), { ok: true, dir: b.userDir });
  assert.notDeepStrictEqual(await host('plugins.libraryCatalog'), REFUSED);
  assert.strictEqual((await host('plugins.resolveUpdate', 'fetched')).changed, true);
  assert.strictEqual((await host('plugins.applyUpdate', 'fetched', 'def5678')).ok, true);
  assert.strictEqual(JSON.parse(b.state().user[path.join('fetched', 'manifest.json')]).version, '2.0.0');
  assert.strictEqual((await host('plugins.removeSourcePlugin', 'fetched')).ok, true);
  assert.ok(!('fetched' in b.state().user));
  assert.strictEqual((await host('plugins.resolveSource', 'owner/repo')).ok, true);
  assert.strictEqual((await host('plugins.installFromSource', 'owner/repo')).ok, true);
  assert.strictEqual(b.state().user.fetched, 'dir');
});

test('the web surface keeps the reads its plugin UI uses, and a plugin reads as editable only to a sender with terminal rights', async () => {
  const b = await boot();
  const web = b.clientFor('web');
  const desktop = b.clientFor('desktop');
  const status = await web(...invoke('plugins.status'));
  assert.deepStrictEqual(status.plugins.map((p) => p.id).sort(), ['built', 'fetched', 'linked', 'mine']);
  assert.deepStrictEqual((await web(...invoke('plugins.listUserRoot'))).entries.map((e) => e.name), ['fetched', 'linked', 'mine']);
  assert.deepStrictEqual(await web(...invoke('plugins.readme', 'mine')), { ok: false, error: 'no README.md' });
  assert.deepStrictEqual(await web(...invoke('plugins.updatesAvailable')), { ok: true, updates: [] });
  const editable = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.editable]));
  assert.deepStrictEqual(editable(await desktop('plugin:catalog')), { built: false, mine: true });
  assert.deepStrictEqual(editable(await web('plugin:catalog')), { built: false, mine: false });
  const page = b.clientFor('web', { terminalWriteOfSender: () => true });
  assert.deepStrictEqual(editable(await page('plugin:catalog')), { built: false, mine: true });
});

const SENDERS = [
  ['the desktop window', 'desktop', undefined, 'written'],
  ['a web connection with terminal rights', 'web', () => true, 'written'],
  ['a web connection without terminal rights', 'web', () => false, 'refused'],
  ['a sender with no surface', undefined, undefined, 'refused'],
];

for (const [who, surface, terminalWriteOfSender, outcome] of SENDERS) {
  test(`a plugin bundle save from ${who} is ${outcome}`, async () => {
    const b = await boot();
    const seen = [];
    const spy = { ...b.loader, writeBundleFile: (...args) => { seen.push(args.slice(0, 4)); return b.loader.writeBundleFile(...args); } };
    const call = b.clientFor(surface, { terminalWriteOfSender, getPluginLoader: () => spy });
    const file = path.join(b.userDir, 'mine', 'skills', 'note', 'SKILL.md');
    const got = await call('plugins:writeBundleFile', 'mine', 'skills', 'note', 'BODY');
    if (outcome === 'written') {
      assert.deepStrictEqual(got, { ok: true, id: 'mine', file });
      assert.deepStrictEqual(seen, [['mine', 'skills', 'note', 'BODY']]);
      assert.strictEqual(fs.readFileSync(file, 'utf8'), 'BODY');
    } else {
      assert.deepStrictEqual(got, REFUSED);
      assert.deepStrictEqual(seen, []);
      assert.strictEqual(fs.existsSync(file), false);
    }
  });
}

test('terminal rights open the bundle save alone: every other plugin management call is refused as before', async () => {
  const b = await boot();
  const call = b.clientFor('web', { terminalWriteOfSender: () => true });
  const before = b.state();
  const others = CALLS(b).filter(([ch]) => ch !== 'plugins:writeBundleFile');
  assert.strictEqual(others.length, CALLS(b).length - 1, 'ENTER: one call left out');
  for (const args of others) {
    assert.deepStrictEqual(await call(...args), REFUSED, JSON.stringify(args));
    assert.deepStrictEqual(b.state(), before, JSON.stringify(args));
  }
});

test('a bundle save approves and switches on nothing', async () => {
  const b = await boot();
  const before = b.state();
  const rows = b.host.catalog();
  assert.deepStrictEqual(rows.map((r) => r.id), ['built', 'mine'], 'ENTER: the catalog has rows');
  const linked = path.join(b.base, 'elsewhere', 'linked');
  for (const [surface, over] of [['desktop', {}], ['web', { terminalWriteOfSender: () => true }]]) {
    const call = b.clientFor(surface, over);
    assert.strictEqual((await call('plugins:writeBundleFile', 'mine', 'skills', 'note', surface)).ok, true);
    assert.strictEqual((await call('plugins:writeBundleFile', 'linked', 'agents', 'note', surface)).ok, true, 'a plugin that is off');
    const after = b.state();
    assert.deepStrictEqual([after.enabled, after.ui, after.running], [before.enabled, before.ui, before.running]);
    assert.deepStrictEqual(b.host.catalog(), rows);
    const { 'mine/skills': _a, 'mine/skills/note': _b, 'mine/skills/note/SKILL.md': body, ...rest } = after.user;
    assert.strictEqual(body, surface);
    assert.deepStrictEqual(rest, before.user, 'no other file in the plugins folder moved');
    assert.strictEqual(fs.readFileSync(path.join(linked, 'agents', 'note.md'), 'utf8'), surface);
  }
});

async function webPage(b, over = {}) {
  const stub = () => () => {};
  const web = createWebHost({
    engine: {
      stores: {}, enablePluginAdmin: true,
      manager: { sessions: new Map(), list: () => [], listForWorkspace: () => [], registerWindow() {}, unregisterWindow() {} },
      getPluginHost: () => b.host, getPluginLoader: () => b.loader,
    },
    log: silentLog, port: 0, host: '127.0.0.1', userDataPath: b.base,
    registerHandlers: (deps) => registerIpcHandlers(new Proxy({ ...deps, ...over }, {
      get: (t, k) => (k in t || (typeof k === 'string' && k.startsWith('enable')) ? t[k] : stub()),
      has: (t, k) => k in t,
    })),
  });
  if (!web._server.listening) await new Promise((res) => web._server.once('listening', res));
  const ws = new WebSocket(`ws://127.0.0.1:${web._server.address().port}`);
  const waiting = new Map();
  let welcomed;
  const welcome = new Promise((res) => { welcomed = res; });
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'welcome') welcomed();
    if (m.t === 'reply' && waiting.has(m.id)) waiting.get(m.id)(m);
  });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  ws.send(JSON.stringify({ t: 'hello', workspaceId: 'default' }));
  await welcome;
  let id = 0;
  return {
    call: (channel, ...args) => new Promise((res) => {
      id += 1;
      waiting.set(id, res);
      ws.send(JSON.stringify({ t: 'invoke', id, channel, args }));
    }),
    close: () => { ws.close(); web.close(); },
  };
}

test('a page of the web host edits a prompt of the user\'s own plugin, and no fetched or built-in one', async () => {
  const b = await boot();
  const file = path.join(b.userDir, 'mine', 'prompts', 'system', 'strict.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'before');
  const page = await webPage(b);
  try {
    const rows = await page.call('plugin:catalog');
    assert.deepStrictEqual(rows.value.map((r) => [r.id, r.editable]), [['built', false], ['mine', true]]);

    const wrote = await page.call('plugins:writeBundleFile', 'mine', 'prompts/system', 'strict', 'after');
    assert.deepStrictEqual([wrote.ok, wrote.value], [true, { ok: true, id: 'mine', file }]);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'after');

    const before = b.state();
    const fetched = await page.call('plugins:writeBundleFile', 'fetched', 'prompts/system', 'strict', 'after');
    assert.deepStrictEqual(fetched.value, {
      ok: false,
      error: '"fetched" was fetched from owner/repo and is read-only here — copy it into your plugins folder under a new id to edit it',
    });
    const built = await page.call('plugins:writeBundleFile', 'built', 'prompts/system', 'strict', 'after');
    assert.deepStrictEqual(built.value, {
      ok: false,
      error: '"built" comes from Built in and is read-only here — only a plugin in your own plugins folder can be edited in the app.',
    });
    assert.deepStrictEqual(b.state(), before);

    const off = await page.call('plugin:setEnabled', 'mine', false);
    assert.deepStrictEqual([off.ok, off.error], [false, 'no handler: plugin:setEnabled']);
  } finally { page.close(); }
});

const templateRig = (b) => {
  const { templates } = initStores(path.join(b.base, 'ud'), { registryDir: path.join(b.base, 'reg') });
  return { ...templateDeps({ fs, path, templates, bundles: () => b.host.bundles(), isTemplateFile: b.loader.isTemplateFile }), uiSettings: { get: () => ({}) } };
};

test('a page of the web host edits a plugin template twice and keeps both edits and the proxy password', async () => {
  const b = await boot({ template: { type: 'claude', extraArgs: ['--model', 'one'], effort: 'low', proxy: 'http://u1:p1@127.0.0.1:9/' } });
  const dir = path.join(b.userDir, 'mine');
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dir, 'templates', 'audit.json'), 'utf8'));
  const page = await webPage(b, templateRig(b));
  const call = async (...args) => (await page.call(...args)).value;
  const open = async () => {
    const got = await openPluginTemplate(call, { id: 'mine', dir, name: 'audit', web: true });
    assert.ok(got.tpl, `ENTER: the editor opened: ${got.alerts}`);
    assert.strictEqual(got.tpl.proxy, 'http://127.0.0.1:9/');
    assert.ok(!/:p[12]|u[12]:/.test(got.seen), 'the page got a password');
    return got.tpl;
  };
  const save = async (tpl, over) => {
    assert.strictEqual((await call('plugins:writeBundleFile', 'mine', 'templates', 'audit', formBody(tpl, over))).ok, true);
  };
  try {
    await save(await open(), { extraArgs: ['--model', 'two'] });
    const second = await open();
    assert.deepStrictEqual(second.extraArgs, ['--model', 'two']);
    await save(second, { effort: 'high' });
    assert.deepStrictEqual([onDisk().extraArgs, onDisk().effort, onDisk().proxy], [['--model', 'two'], 'high', 'http://u1:p1@127.0.0.1:9/']);
    await save(await open(), { proxy: 'http://u2:p2@127.0.0.1:9/' });
    await save(await open());
    assert.strictEqual(onDisk().proxy, 'http://u2:p2@127.0.0.1:9/');
  } finally { page.close(); }
});

test('a web connection without terminal rights gets no text of a plugin template', async () => {
  const b = await boot({ template: { type: 'claude', proxy: 'http://u1:p1@127.0.0.1:9/' } });
  const file = path.join(b.userDir, 'mine', 'templates', 'audit.json');
  const over = { ...templateRig(b), fetchFileDiff: async () => ({ ok: true, diff: 'TEXT' }) };
  const open = b.clientFor('web', { ...over, terminalWriteOfSender: () => true });
  assert.strictEqual(JSON.parse((await open('file:peek', file)).content).type, 'claude', 'ENTER: a connection with the right reads it');
  for (const refused of [b.clientFor('web', { ...over, terminalWriteOfSender: () => false }), b.clientFor(undefined, over)]) {
    for (const args of [['file:peek', file], ['file:peek', file, { raw: true, offset: 0, length: 99 }], ['file:peek', file, { tail: true }], ['file:diff', 'seat', file]]) {
      assert.deepStrictEqual(await refused(...args), REFUSED, JSON.stringify(args));
    }
  }
});

test('a web settings write without the plugins key still lands', async () => {
  const b = await boot();
  const next = await b.clientFor('web')('settings:set', { sidebarWidth: 321 });
  assert.strictEqual(next.sidebarWidth, 321);
  assert.deepStrictEqual(b.state().enabled, ['built', 'mine']);
});

test('the web host registers exactly these channels, and plugin:setEnabled is not among them', () => {
  const got = webHostChannels();
  assert.deepStrictEqual(got, WEB_CHANNELS);
  assert.ok(!got.includes('plugin:setEnabled'));
  for (const ch of ['plugin:invoke', 'plugin:catalog', 'plugins:writeBundleFile']) assert.ok(got.includes(ch), ch);
});

test('the engine grants plugin management by default, so the desktop registers it', () => {
  const tmp = mkTmpRoot('clodex-web-admin-eng-');
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'h') }, log: silentLog });
  try { assert.strictEqual(eng.enablePluginAdmin, true); } finally { eng.shutdown(); }
});

test('without the web surface, a headless host runs a plugin placed in the plugins folder and listed in ui-settings.json', () => {
  const tmp = mkTmpRoot('clodex-web-admin-headless-');
  const registryDir = path.join(tmp, 'h');
  writePlugin(path.join(registryDir, 'plugins', 'placed'), 'placed');
  writePlugin(path.join(registryDir, 'plugins', 'unlisted'), 'unlisted');
  fs.writeFileSync(path.join(tmp, 'ui-settings.json'), JSON.stringify({ plugins: { enabled: ['placed'] } }));
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir, enableOpAssistant: false }, log: silentLog });
  try { assert.deepStrictEqual(eng.getPluginHost().catalog().map((p) => p.id), ['placed']); } finally { eng.shutdown(); }
});
