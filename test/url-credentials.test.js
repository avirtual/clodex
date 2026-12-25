'use strict';

const { test } = require('node:test');
require('./lib/engine-isolation');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { redactUrl, hasUrlCredentials, restoreUrl } = require('../url-credentials');
const { maskSecrets } = require('../log-mask');
const { initStores } = require('../stores');
const { registerIpcHandlers } = require('../ipc-handlers');
const { PeerManager } = require('../peer-client');
const { collectCandidates } = require('../peer-import');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const PASS = 'FAKEpass';
const PROXY = `http://bob:${PASS}@proxy.test:7800/base`;
const PROXY_SHOWN = 'http://proxy.test:7800/base';
const CUSTOM = `https://amy:${PASS}@custom.test`;
const CUSTOM_SHOWN = 'https://custom.test';
const PEER = `http://eve:${PASS}@peer.test:7900/x`;
const PEER_SHOWN = 'http://peer.test:7900/x';

test('t3044: a url loses its credentials and nothing else', () => {
  for (const [url, shown] of [
    [PROXY, PROXY_SHOWN],
    ['http://tokenonly@h:1/p?q=a@b#c@d', 'http://h:1/p?q=a@b#c@d'],
    ['http://:FAKEpass@h', 'http://h'],
    ['http://u:FAKE@pass@h/', 'http://h/'],
    ['HTTP:\\\\u:FAKEpass@h', 'HTTP:\\\\h'],
    ['u:FAKEpass@h:7800', 'h:7800'],
  ]) {
    assert.strictEqual(redactUrl(url), shown);
    assert.strictEqual(hasUrlCredentials(url), true, url);
    assert.strictEqual(hasUrlCredentials(shown), false, shown);
  }
  for (const same of ['http://127.0.0.1:7800', 'http://h/a@b', 'http://h?x=a:b@c', '', null, false, undefined]) {
    assert.strictEqual(redactUrl(same), same);
    assert.strictEqual(hasUrlCredentials(same), false);
  }
});

test('t3044: a shown url saved back takes the stored credentials, a different address or new credentials do not', () => {
  assert.strictEqual(restoreUrl(PROXY_SHOWN, [null, PROXY]), PROXY);
  assert.strictEqual(restoreUrl(PROXY_SHOWN, [null], [PROXY_SHOWN, PROXY]), PROXY);
  assert.strictEqual(restoreUrl(PROXY_SHOWN, [PROXY_SHOWN], [PROXY]), PROXY_SHOWN, 'an own value without credentials stays without');
  assert.strictEqual(restoreUrl(`${PROXY_SHOWN}/`, [PROXY]), PROXY);
  assert.strictEqual(restoreUrl('http://proxy.test:7801/base', [PROXY]), 'http://proxy.test:7801/base');
  assert.strictEqual(restoreUrl('https://proxy.test:7800/base', [PROXY]), 'https://proxy.test:7800/base');
  assert.strictEqual(restoreUrl('http://new:FAKE2@proxy.test:7800/base', [PROXY]), 'http://new:FAKE2@proxy.test:7800/base');
  assert.strictEqual(restoreUrl('http://@proxy.test:7800/base', [PROXY]), PROXY_SHOWN, 'an empty user part removes them');
  assert.strictEqual(restoreUrl('', [PROXY]), '');
  assert.strictEqual(restoreUrl(false, [PROXY]), false);
});

test('t3044: the log mask hides every credential form in a web url', () => {
  assert.strictEqual(maskSecrets(`dial ${PROXY} failed`), 'dial http://[redacted]@proxy.test:7800/base failed');
  assert.strictEqual(maskSecrets('dial http://:FAKEpass@h failed'), 'dial http://[redacted]@h failed');
  assert.strictEqual(maskSecrets('dial https://FAKEonly@h failed'), 'dial https://[redacted]@h failed');
  assert.strictEqual(maskSecrets('dial http://u:FAKE@pass@h failed'), 'dial http://[redacted]@h failed');
  assert.strictEqual(maskSecrets('dial http://FAKEkey:@h failed'), 'dial http://[redacted]@h failed');
  assert.strictEqual(maskSecrets('clone ssh://git@h/r'), 'clone ssh://git@h/r');
  const t = process.hrtime.bigint();
  maskSecrets(`://${'a'.repeat(200000)}`);
  maskSecrets('a'.repeat(200000));
  assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 1500, 'a long run without an @ stays linear');
});

function openStores(dir) {
  return initStores(dir, {
    log: { info() {}, warn() {}, error() {} },
    registryDir: path.join(dir, 'registry'),
    resourcesDir: path.join(dir, '__no_seed__'),
    skillsResourcesDir: path.join(dir, '__no_seed_skills__'),
    envDefaultsFile: path.join(dir, '__no_env_defaults__.json'),
  });
}

function fixture(extra = {}) {
  const dir = mkTmpRoot('clodex-url-credentials-');
  const stores = openStores(dir);
  stores.uiSettings.set({
    proxyEnabled: true, proxyUrl: PROXY, lastCustomProxyUrl: CUSTOM,
    peers: [{ id: 'p1', label: PEER, url: PEER, remotePort: 7900 }, { id: 'p2', label: 'plain', url: 'http://plain.test', remotePort: 7900 }],
  });
  const handlers = new Map();
  const created = [];
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    uiSettings: stores.uiSettings, agentDefaults: stores.agentDefaults, templates: stores.templates, persistence: stores.persistence,
    manager: { _broadcast() {}, sessions: new Map(), create: async (...a) => { created.push(a[8]); return { name: a[0] }; } },
    nameConflict: () => null,
    workspaceOfSender: () => 'default',
    wirescope: { autoStartWanted: () => false, stop() {} },
    log: { info() {}, warn() {}, error() {} },
    hasRemoteToken: () => false, refreshAppMenu() {},
    syncTerminalReports() {}, rebuildAllStatusScripts() {}, syncRemoteServer() {}, syncPeerManager() {}, forgetPeerToken() {},
    ...extra,
  });
  const call = (ch, ...args) => handlers.get(ch)({}, ...args);
  return { dir, stores, call, created };
}

test('t3044: settings:get and settings:set show the addresses, a flag for the credentials, and never the credentials', () => {
  const { stores, call } = fixture();
  assert.deepStrictEqual([stores.uiSettings.get().proxyUrl, stores.uiSettings.get().peers[0].url], [PROXY, PEER], 'ENTER: the store holds them');
  for (const reply of [call('settings:get'), call('settings:set', { sidebarWidth: 321 })]) {
    assert.deepStrictEqual([reply.proxyUrl, reply.proxyUrlHasCredentials], [PROXY_SHOWN, true]);
    assert.deepStrictEqual([reply.lastCustomProxyUrl, reply.lastCustomProxyUrlHasCredentials], [CUSTOM_SHOWN, true]);
    assert.deepStrictEqual(reply.peers.map((p) => [p.id, p.label, p.url, p.urlHasCredentials]),
      [['p1', PEER_SHOWN, PEER_SHOWN, true], ['p2', 'plain', 'http://plain.test', false]]);
    assert.ok(!JSON.stringify(reply).includes(PASS));
  }
});

test('t3044: saving the shown settings back keeps the stored credentials', () => {
  const { stores, call } = fixture();
  const shown = call('settings:get');
  const peers = shown.peers.map((p) => ({ ...p, label: `${p.id} renamed` }));
  const reply = call('settings:set', { proxyUrl: shown.proxyUrl, lastCustomProxyUrl: shown.lastCustomProxyUrl, peers });
  assert.ok(!JSON.stringify(reply).includes(PASS));
  const kept = stores.uiSettings.get();
  assert.deepStrictEqual([kept.proxyUrl, kept.lastCustomProxyUrl], [PROXY, CUSTOM]);
  assert.deepStrictEqual(kept.peers.map((p) => [p.label, p.url]), [['p1 renamed', PEER], ['p2 renamed', 'http://plain.test']]);
  call('settings:set', { proxyUrl: 'http://@proxy.test:7800/base', peers: [{ ...peers[0], url: 'http://other.test' }] });
  assert.deepStrictEqual([stores.uiSettings.get().proxyUrl, stores.uiSettings.get().peers[0].url], [PROXY_SHOWN, 'http://other.test']);
});

test('t3044: a template shows its proxy without credentials, keeps them on save, and a session created from it gets them', async () => {
  const { stores, call, created } = fixture();
  const own = `http://tim:${PASS}@tpl.test:1`;
  stores.templates.save({ name: 'tpl', type: 'claude', proxy: own });
  stores.templates.save({ name: 'off', type: 'claude', proxy: false });
  const rows = call('templates:list');
  assert.deepStrictEqual(rows.map((t) => [t.name, t.proxy, t.proxyHasCredentials]), [['off', false, undefined], ['tpl', 'http://tpl.test:1', true]]);
  for (const reply of [call('templates:save', { ...rows[1], cwd: '/tmp' }), call('templates:saveByName', { ...rows[1], cwd: '/tmp' })]) {
    assert.strictEqual(reply.ok, true);
    assert.ok(!JSON.stringify(reply).includes(PASS));
    const { id, ...kept } = stores.templates.list().find((t) => t.name === 'tpl');
    assert.deepStrictEqual(kept, { name: 'tpl', type: 'claude', cwd: '/tmp', proxy: own });
  }
  for (const proxy of ['http://tpl.test:1', CUSTOM_SHOWN, 'http://unknown.test', null, false]) {
    const r = await call('session:create', 's', 'claude', '/tmp', [], null, null, false, proxy);
    assert.strictEqual(r.ok, true, r.error);
  }
  assert.deepStrictEqual(created, [own, CUSTOM, 'http://unknown.test', null, false]);
});

test('t3044: a template or last custom proxy stored without credentials stays without, whatever another row holds for that address', () => {
  const team = [{ id: 'team:red:tpl', name: 'tpl', team: 'red', proxy: `http://red:${PASS}@tpl.test:1` }];
  let stores;
  const teamsDir = mkTmpRoot('clodex-url-credentials-teams-');
  fs.mkdirSync(path.join(teamsDir, 'red', 'templates'), { recursive: true });
  const f = fixture({ fs, path, teamsDir, listTeams: () => ['red'], listAllTemplates: () => [...stores.templates.list(), ...team] });
  ({ stores } = f);
  stores.templates.save({ id: 'tpl', name: 'tpl', type: 'claude', proxy: CUSTOM_SHOWN });
  for (const [given, kept] of [[CUSTOM_SHOWN, CUSTOM_SHOWN], [CUSTOM, CUSTOM], ['https://@custom.test', CUSTOM_SHOWN], [CUSTOM_SHOWN, CUSTOM_SHOWN]]) {
    for (const ch of ['templates:save', 'templates:saveByName']) {
      const { id } = stores.templates.list()[0];
      assert.strictEqual(f.call(ch, { id, name: 'tpl', type: 'claude', proxy: given }).ok, true);
      assert.deepStrictEqual(stores.templates.list().map((t) => t.proxy), [kept], `${ch} ${given}`);
    }
  }
  assert.strictEqual(f.call('templates:saveByName', { name: 'TPL', type: 'claude', proxy: CUSTOM_SHOWN }).ok, true);
  assert.deepStrictEqual(stores.templates.list().map((t) => [t.name, t.proxy]), [['tpl', CUSTOM_SHOWN]], 'a name in another case is the same row');
  stores.templates.save({ id: stores.templates.list()[0].id, name: 'tpl', type: 'claude', proxy: `http://lib:${PASS}@tpl.test:1` });
  const saved = f.call('templates:saveTeam', 'red', 'tpl', { name: 'tpl', type: 'claude', proxy: 'http://tpl.test:1' });
  assert.strictEqual(saved.ok, true, saved.error);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(teamsDir, 'red', 'templates', 'tpl.json'), 'utf8')).proxy, team[0].proxy, 'the team row is its own prior');
  stores.persistence.upsert({ name: 'seat', type: 'claude', cwd: '/tmp', workspaceId: 'default', extraArgs: [], proxy: CUSTOM });
  f.call('settings:set', { lastCustomProxyUrl: 'https://@custom.test' });
  f.call('settings:set', { lastCustomProxyUrl: CUSTOM_SHOWN });
  assert.strictEqual(stores.uiSettings.get().lastCustomProxyUrl, CUSTOM_SHOWN);
});

test('t3044: a peer label that is not a web url survives load, save and the page untouched; a url label is redacted on the way out only', () => {
  const sent = [];
  const { dir, stores, call } = fixture({ manager: { sessions: new Map(), _broadcast: (...a) => sent.push(a) } });
  stores.uiSettings.set({ peers: [
    { id: 's1', sshHost: 'root@box', remotePort: 7900 },
    { id: 's2', label: 'me@work', sshHost: 'dev@box', remotePort: 7900 },
    { id: 'u1', url: PEER, remotePort: 7900 },
  ] });
  const labels = (rows) => rows.map((p) => [p.id, p.label]);
  const stored = [['s1', 'root@box'], ['s2', 'me@work'], ['u1', PEER]];
  assert.deepStrictEqual(labels(stores.uiSettings.get().peers), stored);
  assert.deepStrictEqual(labels(openStores(dir).uiSettings.get().peers), stored, 'a load keeps them');
  const shown = [['s1', 'root@box'], ['s2', 'me@work'], ['u1', PEER_SHOWN]];
  assert.deepStrictEqual(labels(call('settings:get').peers), shown);
  assert.strictEqual(call('peer:setDisabled', 'u1', true).ok, true);
  assert.deepStrictEqual(sent, [['peer-disabled', 'u1', true, PEER_SHOWN]]);
  call('settings:set', { peers: call('settings:get').peers });
  assert.deepStrictEqual(labels(openStores(dir).uiSettings.get().peers).slice(0, 2), stored.slice(0, 2));
});

test('t3044: a session\'s saved options show its proxy without credentials and keep them when saved back', async () => {
  const { createEngine } = require('./lib/engine-isolation');
  const dir = mkTmpRoot('clodex-url-credentials-eng-');
  const engine = createEngine({
    userDataPath: dir, log: { info() {}, warn() {}, error() {} },
    seams: { noSeed: true, registryDir: path.join(dir, 'clodex-home') },
  });
  try {
    engine.stores.persistence.upsert({ name: 'worker', type: 'claude', cwd: dir, workspaceId: 'default', extraArgs: [], proxy: CUSTOM });
    const deps = engine.ipcDeps || engine;
    const shown = deps.readSessionArgs('worker');
    assert.deepStrictEqual([shown.proxy, shown.proxyHasCredentials], [CUSTOM_SHOWN, true]);
    assert.ok(!JSON.stringify(shown).includes(PASS));
    const r = await deps.applySessionArgs('worker', { extraArgs: ['--x'], restart: false, proxy: shown.proxy });
    assert.strictEqual(r.ok, true, r.error);
    const entry = engine.stores.persistence.get('worker');
    assert.deepStrictEqual([entry.extraArgs, entry.proxy], [['--x'], CUSTOM]);
    engine.stores.uiSettings.set({ lastCustomProxyUrl: CUSTOM });
    engine.stores.persistence.upsert({ name: 'other', type: 'claude', cwd: dir, workspaceId: 'default', extraArgs: [], proxy: CUSTOM });
    for (const [given, kept] of [['https://@custom.test', CUSTOM_SHOWN], [CUSTOM_SHOWN, CUSTOM_SHOWN], [CUSTOM_SHOWN, CUSTOM_SHOWN], [CUSTOM, CUSTOM]]) {
      const res = await deps.applySessionArgs('worker', { extraArgs: ['--x'], restart: false, proxy: given });
      assert.strictEqual(res.ok, true, res.error);
      assert.strictEqual(engine.stores.persistence.get('worker').proxy, kept);
    }
  } finally { engine.shutdown(); }
});

test('t3044: a peer connection reports its address without credentials and dials the stored one', () => {
  const states = [];
  const pm = new PeerManager({ emit: (ch, id, st) => { if (ch === 'peer-state') states.push(st); }, selfLabel: 'me' });
  try {
    pm.sync([{ id: 'p1', label: PEER, url: PEER }, { id: 'p2', label: 'me@work', url: 'http://plain.test' }]);
    assert.deepStrictEqual([...pm.statuses()].map((s) => s.label), [PEER_SHOWN, 'me@work']);
    assert.strictEqual(pm.get('p1').url, PEER);
    assert.ok(states.length >= 1, 'ENTER: the peer announced itself');
    assert.deepStrictEqual([states[0].url, states[0].urlHasCredentials], [PEER_SHOWN, true]);
    assert.ok(!JSON.stringify(states).includes(PASS));
  } finally { pm.stopAll(); }
});

test('t3044: the contexts import preview names addresses without credentials and still imports the stored one', () => {
  const rows = collectCandidates({ contexts: { a: { url: PEER }, b: { url: `ftp://u:${PASS}@h` } } }, []);
  assert.deepStrictEqual(rows.map((r) => [r.action, r.target]), [['add', PEER_SHOWN], ['skip', '']]);
  const { peer: _none, ...again } = collectCandidates({ contexts: { a: { url: PEER } } }, [{ id: 'p', label: PEER, url: PEER }])[0];
  assert.deepStrictEqual(again, { name: 'a', kind: 'url', target: PEER_SHOWN, tokenState: 'none', action: 'skip', reason: `already a peer ("${PEER_SHOWN}")` });
  assert.strictEqual(rows[0].peer.url, PEER);
  assert.ok(!JSON.stringify(rows.map(({ peer, ...shown }) => shown)).includes(PASS));
});

test('t3044: every other place a proxy address leaves for a page or another node sends it redacted', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const sent = (f) => read(f).split('\n').map((l) => l.trim()).filter((l) => /proxyUrl(?:HasCredentials)?:|proxyBase = s\.|wirescopePublicBase:|payload\.base = |const base = redactUrl\(|wirescope at \$\{/.test(l) && !/typeof raw/.test(l));
  assert.deepStrictEqual(['remote-wiring.js', 'web-host.js', 'wirescope-proxy.js', 'proxy-util.js', 'session-manager.js'].flatMap(sent), [
    'proxyUrl: redactUrl(getUiSettings().get().proxyUrl),', 'proxyUrlHasCredentials: hasUrlCredentials(getUiSettings().get().proxyUrl),',
    'proxyUrl: redactUrl(getUiSettings().get().proxyUrl),', 'proxyUrlHasCredentials: hasUrlCredentials(getUiSettings().get().proxyUrl),',
    "const proxyBase = s.proxyEnabled ? redactUrl(s.proxyUrl || '').trim().replace(/\\/+$/, '') : '';",
    "return { proxyBase, wirescopePublicBase: redactUrl(process.env.CLODEX_WIRESCOPE_PUBLIC_URL || '').trim().replace(/\\/+$/, '') };",
    'payload.base = redactUrl(base); // poller context, not record shape — for the session-page link',
    "const base = redactUrl(publicUrl || '').trim().replace(/\\/+$/, '');",
    'warnings.push(`muse: wirescope at ${redactUrl(proxyBase)} does not report capabilities.muse — this seat talks to Meta directly, unrouted.`);',
  ]);
  assert.match(read('remote-wiring.js'), /typeof b\.proxy === 'string' \? restoreProxy\(b\.proxy\) : b\.proxy \?\? null,/);
});

test('t3074: the catalogs and saved options a peer is sent carry no proxy credentials', () => {
  const { createRemoteWiring } = require('../remote-wiring');
  const list = () => [];
  let srv = null;
  const deps = {
    manager: { sessions: new Map() }, log: { info() {}, warn() {}, error() {} }, fs, path, os: tmpHomeOs(), homeRelativize: (p) => p,
    REGISTRY_DIR: mkTmpRoot('clodex-url-credentials-remote-'),
    getPromptLibrary: () => ({ list }), getAgentLibrary: () => ({ list }), getSkillLibrary: () => ({ list }),
    getPersistence: () => ({ list, get: () => null }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0, proxyUrl: PROXY, proxyEnabled: true }) }),
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readSessionArgs: () => ({ ok: true, extraArgs: [] }), CLAUDE_TOOLS: [],
    readRemoteEnvToken: () => null, resolveRemoteToken: () => null, appVersion: '0.0.0', isPackaged: () => false,
  };
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  for (const [name, catalogs] of [['getCatalogs', opts.getCatalogs()], ['argsProjection', opts.getSessionArgs('worker').catalogs]]) {
    assert.deepStrictEqual([catalogs.proxyUrl, catalogs.proxyUrlHasCredentials], [PROXY_SHOWN, true], name);
    assert.ok(!JSON.stringify(catalogs).includes(PASS), name);
  }
});

test('t3074: a peer web window is titled with the label without its credentials', () => {
  const { createPeerWiring } = require('../peer-wiring');
  const store = { peers: [{ id: 'p1', label: PEER, url: 'http://plain.test:7900' }], peerWebOpen: {} };
  const opened = [];
  const wiring = createPeerWiring({
    manager: { _broadcast() {} },
    log: { info() {}, warn() {}, error() {} },
    getUiSettings: () => ({ get: () => store, set: (p) => Object.assign(store, p) }),
    getPeerManager: () => ({ get: () => ({ status: () => ({ webHost: { port: 7810, tokenGated: false } }) }) }),
    openRemoteWindow: (key, url, o) => opened.push([key, o.title]),
  });
  assert.strictEqual(wiring.openPeerWeb('p1').ok, true);
  assert.deepStrictEqual(opened, [['peer:p1', `${PEER_SHOWN} — Clodex`]]);
});

test('t3074: claimed dm rows name the peer without its credentials', () => {
  const { mk } = require('./lib/session-fixtures');
  const { AGENT_NAME_RE } = require('../catalogs');
  const m = mk({
    AGENT_NAME_RE,
    getUiSettings: () => ({ get: () => ({ peers: [{ id: 'p1', label: PEER, url: PEER }] }) }),
    getPeerManager: () => ({ statuses: () => [] }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  const rows = [];
  m._gatedDeliver = () => ({ queued: true });
  m._broadcast = (ch, row) => { if (ch === 'ipc-message') rows.push(row.body); };
  m.sessions.set('alpha', { name: 'alpha', agentType: 'claude' });
  m._deliverClaimedDms('p1', [{ from: 'lead', to: 'alpha', body: 'real' }, { from: 'lead', to: 'nobody', body: 'lost' }]);
  assert.deepStrictEqual(rows, [`WIRE←${PEER_SHOWN}: real`, `WIRE←${PEER_SHOWN} DROPPED (no local agent "nobody"): lost`]);
});

test('t3074: a session args reply that arrives after a proxy save was sent is not kept once the save is answered', () => {
  const pm = new PeerManager({ emit() {}, selfLabel: 'me' });
  try {
    pm.sync([{ id: 'p1', label: 'box', url: 'http://plain.test' }]);
    const conn = pm.get('p1');
    const calls = [];
    conn._request = (method, p, body, cb) => { calls.push({ method, body, cb }); };
    conn.sessionArgs('worker', () => {});
    conn.setSessionArgs('worker', { proxy: CUSTOM }, () => {});
    calls[0].cb(null, { ok: true, proxy: PROXY });
    calls[1].cb(null, { ok: true });
    conn.setSessionArgs('worker', { proxy: PROXY_SHOWN }, () => {});
    assert.deepStrictEqual(calls.map((c) => c.method), ['GET', 'PATCH', 'GET']);
  } finally { pm.stopAll(); }
});
