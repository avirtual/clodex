'use strict';

const { test } = require('node:test');
require('./lib/engine-isolation');
const assert = require('node:assert');
const path = require('node:path');

const { initStores, publicPeer, PEER_SECRET_KEYS } = require('../stores');
const { registerIpcHandlers } = require('../ipc-handlers');
const { mkTmpRoot } = require('./lib/tmp-roots');

const FAKE = 'FAKE-peer-token-for-tests';
const GATED = { id: 'gated', label: 'gated', url: null, sshHost: 'gated.local', remotePort: 7900, deployFolder: null, token: FAKE };
const OPEN = { id: 'open', label: 'open', url: null, sshHost: 'open.local', remotePort: 7900, deployFolder: null };

function fixture(peers = [GATED, OPEN]) {
  const dir = mkTmpRoot('clodex-settings-redaction-');
  const stores = initStores(dir, {
    log: { info() {}, warn() {}, error() {} },
    registryDir: path.join(dir, 'registry'),
    resourcesDir: path.join(dir, '__no_seed__'),
    skillsResourcesDir: path.join(dir, '__no_seed_skills__'),
    envDefaultsFile: path.join(dir, '__no_env_defaults__.json'),
  });
  stores.uiSettings.set({ peers });
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    uiSettings: stores.uiSettings,
    agentDefaults: stores.agentDefaults,
    manager: { _broadcast() {} },
    wirescope: { autoStartWanted: () => false, stop() {} },
    log: { info() {}, warn() {}, error() {} },
    hasRemoteToken: () => false,
    syncTerminalReports() {},
    rebuildAllStatusScripts() {},
    syncRemoteServer() {},
    syncPeerManager() {},
  });
  const storedToken = (id) => stores.uiSettings.get().peers.find((p) => p.id === id).token;
  return { stores, handlers, storedToken };
}

const presence = (reply) => reply.peers.map((p) => [p.id, p.hasToken, 'token' in p]);

test('settings:get reports only that a peer token is set', () => {
  const { handlers, storedToken } = fixture();
  assert.strictEqual(storedToken('gated'), FAKE, 'ENTER: the store holds the token');
  const reply = handlers.get('settings:get')({});
  assert.deepStrictEqual(presence(reply), [['gated', true, false], ['open', false, false]]);
  assert.ok(!JSON.stringify(reply).includes(FAKE));
});

test('settings:set answers with the settings:get shape, carrying no peer token, and keeps the stored one', () => {
  const { handlers, storedToken } = fixture();
  assert.strictEqual(storedToken('gated'), FAKE, 'ENTER: the store holds the token');
  const reply = handlers.get('settings:set')({}, { sidebarWidth: 321 });
  assert.strictEqual(reply.sidebarWidth, 321, 'ENTER: the write landed');
  assert.deepStrictEqual(presence(reply), [['gated', true, false], ['open', false, false]]);
  assert.ok(!JSON.stringify(reply).includes(FAKE));
  assert.deepStrictEqual(reply, handlers.get('settings:get')({}));
  assert.strictEqual(storedToken('gated'), FAKE);
});

test('settings:set does not echo a token it was just handed', () => {
  const { handlers, storedToken } = fixture([OPEN]);
  const reply = handlers.get('settings:set')({}, { peers: [{ ...OPEN, token: FAKE }] });
  assert.strictEqual(storedToken('open'), FAKE, 'ENTER: the token was stored');
  assert.deepStrictEqual(presence(reply), [['open', true, false]]);
  assert.ok(!JSON.stringify(reply).includes(FAKE));
});

test('every key a peer record can hold is withheld as a secret or listed here as public', () => {
  const { stores } = fixture([]);
  const reads = new Set();
  const spy = (rec) => new Proxy(rec, { get(t, k) { if (typeof k === 'string') reads.add(k); return t[k]; } });
  stores.uiSettings.set({ peers: [spy(GATED), spy({ id: 'ssm', ssm: { target: 'i-1' } })] });
  assert.ok(reads.has('token') && reads.has('sshHost'), 'ENTER: the proxied records reached the store');
  const secret = ['token'];
  const open = [
    'az', 'deployFolder', 'disabled', 'gcloud', 'id', 'inbox', 'kubectl', 'label',
    'relayAllowed', 'remotePort', 'shareAgents', 'sshHost', 'ssm', 'url',
  ];
  assert.deepStrictEqual([...reads].sort(), [...secret, ...open].sort());
  assert.deepStrictEqual([...PEER_SECRET_KEYS], secret);
  const all = Object.fromEntries([...reads].map((k) => [k, 'x']));
  assert.deepStrictEqual(Object.keys(publicPeer(all)).sort(), [...open, 'hasToken', 'urlHasCredentials'].sort());
});

test('every stored settings key is returned to the page or listed here as withheld', () => {
  const { stores, handlers } = fixture();
  const stored = Object.keys(stores.uiSettings.get());
  assert.deepStrictEqual(stored.filter((k) => /^remote|token|secret|password|credential/i.test(k)).sort(),
    ['remoteBasePath', 'remoteEnabled', 'remotePort']);
  const reply = handlers.get('settings:set')({}, {});
  assert.deepStrictEqual(stored.filter((k) => !(k in reply)).sort(), [
    'boxOffer', 'boxes', 'hostHoldFreeAt', 'idlePauseDeclined', 'lastRebootAt', 'peerAttached',
    'peerControlled', 'peerVisible', 'peerWebOpen', 'pendingRebootNotice', 'plugins', 'recentCwds',
    'recentCwdsByWorkspace', 'sidebarFolded', 'suiteRunner',
  ]);
});
