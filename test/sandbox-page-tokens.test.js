'use strict';

const { test } = require('node:test');
require('./lib/engine-isolation');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createSandboxManager } = require('../sandbox');
const { registerIpcHandlers } = require('../ipc-handlers');
const { mkTmpRoot } = require('./lib/tmp-roots');

const TOKENS = { CLODEX_WEB_TOKEN: 'FAKEweb0123456789', CLODEX_REMOTE_TOKEN: 'FAKEwire0123456789', CLAUDE_CODE_OAUTH_TOKEN: 'FAKElogin0123456789' };
const leaks = (value) => Object.keys(TOKENS).filter((k) => JSON.stringify(value === undefined ? null : value).includes(TOKENS[k]));

function dockerStub() {
  return (_cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write() {}, end() {} };
    child.kill = () => {};
    setImmediate(() => {
      const out = args.includes('logs') ? `printed ${Object.values(TOKENS).join(' ')}\n` : '';
      if (out) child.stdout.emit('data', Buffer.from(out));
      if (args.includes('logs')) child.stderr.emit('data', Buffer.from(`warn ${TOKENS.CLODEX_WEB_TOKEN}\n`));
      child.emit('exit', 0);
      child.emit('close', 0);
    });
    return child;
  };
}

test('t3044: no sandbox channel answers a page with a box\'s tokens', async () => {
  const ud = mkTmpRoot('clodex-box-page-');
  let settings = { peers: [], boxes: [{ id: 'sandbox', label: 'sandbox', config: {} }] };
  const store = { get: () => settings, set: (patch) => { settings = { ...settings, ...patch }; return settings; } };
  const mgr = createSandboxManager({
    registryDir: path.join(ud, 'registry'), spawn: dockerStub(), getUiSettings: () => store, getUserDataPath: () => ud,
    isPortInUse: async () => false, syncPeerManager() {}, syncRemoteServer() {}, log: { info() {}, warn() {}, error() {} },
    fetch: async () => ({ ok: true, status: 200 }), sleep: async () => {},
  });
  const box = mgr.get('sandbox');
  assert.ok(box, 'ENTER: the default box exists');
  fs.mkdirSync(box.sandboxDir(), { recursive: true });
  fs.writeFileSync(path.join(box.sandboxDir(), 'auth.env'), Object.entries(TOKENS).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
  assert.strictEqual(box.webToken(), TOKENS.CLODEX_WEB_TOKEN, 'ENTER: the box holds the web token');
  const setup = path.join(box.stateDir(), 'data', '.clodex-setup');
  fs.mkdirSync(setup, { recursive: true });
  fs.writeFileSync(path.join(setup, 'last.log'), `env\nCLODEX_WEB_TOKEN=${TOKENS.CLODEX_WEB_TOKEN}\n`);

  const handlers = new Map();
  const windows = [];
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn),
    manager: { _broadcast() {} }, persistence: {}, uiSettings: store, surfaceOfSender: (e) => e.surface || 'desktop',
    terminalWriteOfSender: (e) => e.surface === 'web',
    getSandboxManager: () => mgr, getSandbox: (id) => {
      const b = mgr.get(id || 'sandbox');
      return b && { ...b, status: async (o) => ({ ...await b.status(o), ports: { web: 7810 } }) };
    },
    openRemoteWindow: (key, url) => windows.push([key, url]),
    log: { info() {}, warn() {}, error() {} },
  });
  const args = {
    'sandbox:up': ['sandbox'], 'sandbox:logsTail': [50, 'sandbox'], 'sandbox:setToken': [TOKENS.CLAUDE_CODE_OAUTH_TOKEN, 'sandbox'],
    'sandbox:setConfig': [{}, 'sandbox'], 'sandbox:translatePath': ['/tmp', 'sandbox'], 'sandbox:createBox': ['second', 'Second'], 'sandbox:deleteBox': ['second'],
    'sandbox:detect': [], 'sandbox:self': [], 'sandbox:figures': [], 'sandbox:listBoxes': [],
  };
  const channels = [...handlers.keys()].filter((c) => c.startsWith('sandbox:'));
  assert.ok(channels.includes('sandbox:status') && channels.length >= 18, 'ENTER: the sandbox channels are registered');
  const said = {};
  const toWeb = {};
  const openedForWeb = [];
  for (const ch of channels.sort((a, b) => (a === 'sandbox:clearToken') - (b === 'sandbox:clearToken'))) {
    const before = windows.length;
    toWeb[ch] = await handlers.get(ch)({ surface: 'web' }, ...(args[ch] || ['sandbox']));
    if (windows.length !== before) openedForWeb.push(ch);
    said[ch] = await handlers.get(ch)({}, ...(args[ch] || ['sandbox']));
  }
  assert.deepStrictEqual(openedForWeb, [], 'the window opener is handed the box token, so no web call may reach it');
  assert.deepStrictEqual(Object.entries(said).filter(([, v]) => leaks(v).length).map(([ch, v]) => [ch, leaks(v)]), []);
  assert.match(said['sandbox:logsTail'].output, /printed \[redacted\] \[redacted\] \[redacted\]/, 'ENTER: the log text came through');
  assert.match(said['sandbox:bootstrapLog'].text, /CLODEX_WEB_TOKEN=\[redacted\]/);
  assert.deepStrictEqual(windows, [['sandbox:sandbox', 'http://localhost:7810']]);
  assert.deepStrictEqual(leaks(settings.boxes), []);

  assert.ok(toWeb['sandbox:status'].state, 'ENTER: a web connection was sent the box state');
  assert.deepStrictEqual(Object.entries(toWeb).filter(([, v]) => leaks(v).length).map(([ch, v]) => [ch, leaks(v)]), []);
  assert.strictEqual(toWeb['sandbox:openWeb'].ok, false);
  assert.match(toWeb['sandbox:bootstrapLog'].text, /CLODEX_WEB_TOKEN=\[redacted\]/);
});

test('t3044: a browser page is sent a box address with no token, the desktop window alone composes it', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('web-host.js'), /openRemoteWindow: \(_key, url\) => openExternal\(url\),/);
  const main = read('main.js');
  assert.strictEqual(main.split('opts.token').length - 1, 2);
  assert.match(main, /const page = opts\.token \? `\$\{url\}\?token=\$\{encodeURIComponent\(opts\.token\)\}` : url;/);
  const users = fs.readdirSync(path.join(__dirname, '..')).filter((f) => f.endsWith('.js') && /\bwebToken\b/.test(read(f)));
  assert.deepStrictEqual(users, ['app-menus.js', 'ipc-handlers.js', 'sandbox.js', 'team-tickets.js'], 'a new reader of a box web token needs a look at where it sends it');
});

test('t3053: a web page shows no control that opens a box web page', () => {
  const root = path.join(__dirname, '..', 'renderer');
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js'));
  const callers = files.filter((f) => /\bsandboxOpenWeb\(/.test(fs.readFileSync(path.join(root, f), 'utf8'))).sort();
  assert.deepStrictEqual(callers, ['peers-ui.js', 'renderer.js'], 'a new caller needs its own web gate');
  const peers = fs.readFileSync(path.join(root, 'peers-ui.js'), 'utf8');
  assert.match(peers, /\(isBox && !window\.__CLODEX_WEB__ \? `<button class="peer-select peer-web"/);
  const main = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
  assert.match(main, /sbOpenRow\.classList\.toggle\('hidden', Boolean\(window\.__CLODEX_WEB__\)\);/);
  assert.strictEqual(main.split("sbOpenRow.classList.remove('hidden')").length, 1);
});
