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
    manager: {}, persistence: {}, uiSettings: store, surfaceOfSender: () => 'desktop',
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
  for (const ch of channels.sort((a, b) => (a === 'sandbox:clearToken') - (b === 'sandbox:clearToken'))) {
    said[ch] = await handlers.get(ch)({}, ...(args[ch] || ['sandbox']));
  }
  assert.deepStrictEqual(Object.entries(said).filter(([, v]) => leaks(v).length).map(([ch, v]) => [ch, leaks(v)]), []);
  assert.match(said['sandbox:logsTail'].output, /printed \[redacted\] \[redacted\] \[redacted\]/, 'ENTER: the log text came through');
  assert.match(said['sandbox:bootstrapLog'].text, /CLODEX_WEB_TOKEN=\[redacted\]/);
  assert.deepStrictEqual(windows, [['sandbox:sandbox', 'http://localhost:7810']]);
  assert.deepStrictEqual(leaks(settings.boxes), []);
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
