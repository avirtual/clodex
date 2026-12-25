'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./lib/engine-isolation');
const { createPeerWiring } = require('../peer-wiring');
const { createOperatorClient, FILE_NAME } = require('../operator-client');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createSandboxManager } = require('../sandbox');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');

const TOKEN_A = `opc_${'a'.repeat(64)}`;
const TOKEN_B = `opc_${'b'.repeat(64)}`;
const row = (id, extra) => ({ id, label: id, url: `http://127.0.0.1:1/${id}`, ...extra });

function world(t, { tokenStore, peers = [row('a'), row('b')] } = {}) {
  const dir = mkTmpRoot('clodex-peer-remove-token-');
  const stores = initStores(dir, {
    log: { info() {}, warn() {}, error() {} },
    registryDir: path.join(dir, 'registry'),
    resourcesDir: path.join(dir, '__no_seed__'),
    skillsResourcesDir: path.join(dir, '__no_seed_skills__'),
    envDefaultsFile: path.join(dir, '__no_env_defaults__.json'),
  });
  stores.uiSettings.set({ peers });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-remove-token-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const real = createOperatorClient({ home, fs });
  const logs = [];
  const note = (level) => (tag, m) => logs.push([level, tag, m]);
  const log = { info() {}, warn: note('warn'), error: note('error') };
  let blind = false;
  const uiSettings = {
    get _unreadable() { return stores.uiSettings._unreadable; },
    get: () => (blind ? { ...stores.uiSettings.get(), peers: [] } : stores.uiSettings.get()),
    set: (p) => stores.uiSettings.set(p),
  };
  const synced = [];
  const wiring = createPeerWiring({
    manager: { _broadcast() {}, _deliverClaimedDms() {} },
    log,
    SELF_LABEL: 'self',
    scheduleAppMenuRefresh: () => {},
    getUiSettings: () => uiSettings,
    getPeerManager: () => ({ sync: (rows) => synced.push(rows.map((p) => p.id)) }),
    setPeerManager: () => {},
    getTunnelManager: () => ({ sync() {}, urlFor: () => null, statuses: () => [] }),
    setTunnelManager: () => {},
    peerTokenStore: tokenStore || real,
  });
  wiring.syncPeerManager();
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    uiSettings, agentDefaults: stores.agentDefaults, templates: stores.templates, persistence: stores.persistence,
    manager: { _broadcast() {}, sessions: new Map() },
    workspaceOfSender: () => 'default',
    wirescope: { autoStartWanted: () => false, stop() {} },
    log,
    hasRemoteToken: () => false, refreshAppMenu() {},
    syncTerminalReports() {}, rebuildAllStatusScripts() {}, syncRemoteServer() {},
    syncPeerManager: wiring.syncPeerManager,
    forgetPeerToken: wiring.forgetPeerToken,
  });
  const file = path.join(home, FILE_NAME);
  const keys = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).nodes);
  const ids = () => stores.uiSettings.get().peers.map((p) => p.id);
  const save = (partial) => handlers.get('settings:set')({}, partial);
  return { real, uiSettings, synced, logs, file, keys, ids, save, wiring, blind: (v) => { blind = v; } };
}

function stored(w) {
  w.real.setToken('a', TOKEN_A);
  w.real.setToken('b', TOKEN_B);
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
}

test('a Manage Peers save that drops a peer removes its stored token and leaves the others', (t) => {
  const w = world(t);
  stored(w);
  w.save({ peers: [row('b')] });
  assert.deepStrictEqual(w.keys(), ['b']);
  assert.deepStrictEqual(w.logs, []);
  w.save({ peers: [row('a'), row('b')] });
  assert.deepStrictEqual(w.keys(), ['b']);
});

test('pausing a peer, or a save without peers, keeps every stored token', (t) => {
  const w = world(t);
  stored(w);
  w.save({ peers: [row('a', { disabled: true }), row('b')] });
  w.save({ sidebarWidth: 321 });
  assert.deepStrictEqual(w.synced.at(-1), ['b']);
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
});

test('a sync that reads no peers, and then the same rows again, keeps every stored token', (t) => {
  const w = world(t);
  stored(w);
  w.blind(true);
  w.wiring.syncPeerManager();
  assert.deepStrictEqual(w.synced.at(-1), []);
  w.blind(false);
  w.wiring.syncPeerManager();
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
});

test('a peer row removed and re-added outside a delete keeps its stored token', (t) => {
  const w = world(t);
  stored(w);
  w.uiSettings.set({ peers: [row('b')] });
  w.wiring.syncPeerManager();
  w.uiSettings.set({ peers: [row('a'), row('b')] });
  w.wiring.syncPeerManager();
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
});

test('a save whose write did not land keeps the token of the peer still on disk', (t) => {
  const w = world(t);
  stored(w);
  const set = w.uiSettings.set;
  w.uiSettings.set = () => ({ ...w.uiSettings.get(), peers: [row('b')] });
  w.save({ peers: [row('b')] });
  w.uiSettings.set = set;
  assert.deepStrictEqual(w.ids(), ['a', 'b']);
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
});

test('an unreadable settings read never clears a stored token', (t) => {
  const w = world(t);
  stored(w);
  Object.defineProperty(w.uiSettings, '_unreadable', { get: () => true });
  w.blind(true);
  w.wiring.forgetPeerToken('a');
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
});

for (const [name, clearToken] of [
  ['throws', () => { throw new Error(`cannot write ${TOKEN_A}`); }],
  ['reports failure', () => ({ ok: false, error: `cannot write ${TOKEN_A}` })],
]) {
  test(`a token store whose remove ${name}: the peer is still removed and one log line carries no token`, (t) => {
    const w = world(t, { tokenStore: { clearToken } });
    w.save({ peers: [row('b')] });
    w.wiring.syncPeerManager();
    assert.deepStrictEqual(w.ids(), ['b']);
    assert.deepStrictEqual(w.synced.at(-1), ['b']);
    assert.deepStrictEqual(w.logs, [['warn', 'peer', "the Assistant's stored token for removed peer a could not be removed"]]);
  });
}

test('a peer with no stored token is removed with no log line and no token file', (t) => {
  const w = world(t);
  w.save({ peers: [row('b')] });
  assert.deepStrictEqual(w.ids(), ['b']);
  assert.deepStrictEqual(w.synced.at(-1), ['b']);
  assert.deepStrictEqual(w.logs, []);
  assert.strictEqual(fs.existsSync(w.file), false);
});

test('Delete Sandbox forgets the box peer token; dropping its peer row alone does not', async () => {
  const forgotten = [];
  const state = { boxes: [{ id: 'proj', label: 'proj', config: {} }], peers: [row('proj')] };
  const ud = mkTmpRoot('clodex-peer-remove-box-');
  const mgr = createSandboxManager({
    registryDir: path.join(ud, 'registry'),
    spawn: () => { throw new Error('no docker here'); },
    getUiSettings: () => ({ get: () => state, set: (p) => Object.assign(state, p) }),
    getUserDataPath: () => ud,
    syncPeerManager: () => {},
    forgetPeerToken: (id) => forgotten.push(id),
  });
  mgr.get('proj').unregisterPeer();
  assert.deepStrictEqual([state.peers, forgotten], [[], []]);
  mgr.get('proj').down = async () => ({ ok: true });
  assert.strictEqual((await mgr.remove('proj')).ok, true);
  assert.deepStrictEqual(forgotten, ['proj']);
});

test('engine.js hands the token store to peer wiring and the remove hook to both deleters', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.ok(src.includes("peerTokenStore: createOperatorClient({ home: path.join(REGISTRY_DIR, 'assistant'), fs }),"));
  assert.ok(src.includes('  syncPeerManager,\n  forgetPeerToken,\n  appVersion,'));
  assert.ok(src.includes('rememberPeerControlled, forgetPeerToken,\n    ticketEvents,'));
});
