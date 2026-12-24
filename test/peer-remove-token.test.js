'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPeerWiring } = require('../peer-wiring');
const { createOperatorClient, FILE_NAME } = require('../operator-client');

const TOKEN_A = `opc_${'a'.repeat(64)}`;
const TOKEN_B = `opc_${'b'.repeat(64)}`;
const row = (id, extra) => ({ id, label: id, url: `http://127.0.0.1:1/${id}`, ...extra });

function world(t, { tokenStore } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-remove-token-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const real = createOperatorClient({ home, fs });
  const settings = { peers: [row('a'), row('b')], peerAttached: { a: ['x'], b: ['y'] } };
  const synced = [];
  const logs = [];
  const note = (level) => (tag, m) => logs.push([level, tag, m]);
  const wiring = createPeerWiring({
    manager: { _broadcast() {}, _deliverClaimedDms() {} },
    log: { info: note('info'), warn: note('warn'), error: note('error') },
    SELF_LABEL: 'self',
    scheduleAppMenuRefresh: () => {},
    getUiSettings: () => ({ get: () => settings, set: (p) => Object.assign(settings, p) }),
    getPeerManager: () => ({ sync: (rows) => synced.push(rows.map((p) => p.id)) }),
    setPeerManager: () => {},
    getTunnelManager: () => ({ sync() {}, urlFor: () => null, statuses: () => [] }),
    setTunnelManager: () => {},
    peerTokenStore: tokenStore || real,
  });
  wiring.syncPeerManager();
  const file = path.join(home, FILE_NAME);
  const keys = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).nodes);
  const remove = (id) => { settings.peers = settings.peers.filter((p) => p.id !== id); wiring.syncPeerManager(); };
  return { real, settings, synced, logs, file, keys, remove, wiring };
}

test('removing a peer removes its stored token and leaves the others', (t) => {
  const w = world(t);
  w.real.setToken('a', TOKEN_A);
  w.real.setToken('b', TOKEN_B);
  assert.deepStrictEqual(w.keys(), ['a', 'b']);
  w.remove('a');
  assert.deepStrictEqual(w.keys(), ['b']);
  assert.strictEqual(w.real.has('b'), true);
  assert.deepStrictEqual(w.logs, []);
});

test('a disabled peer keeps its stored token', (t) => {
  const w = world(t);
  w.real.setToken('a', TOKEN_A);
  w.settings.peers = [row('a', { disabled: true }), row('b')];
  w.wiring.syncPeerManager();
  assert.deepStrictEqual(w.synced.at(-1), ['b']);
  assert.deepStrictEqual(w.keys(), ['a']);
});

for (const [name, clearToken] of [
  ['throws', () => { throw new Error(`cannot write ${TOKEN_A}`); }],
  ['reports failure', () => ({ ok: false, error: `cannot write ${TOKEN_A}` })],
]) {
  test(`a token store whose remove ${name}: the peer is still removed and one log line carries no token`, (t) => {
    const w = world(t, { tokenStore: { clearToken } });
    w.remove('a');
    w.wiring.syncPeerManager();
    assert.deepStrictEqual(w.synced.at(-1), ['b']);
    assert.deepStrictEqual(w.settings.peerAttached, { b: ['y'] });
    assert.deepStrictEqual(w.logs, [['warn', 'peer', "the Assistant's stored token for removed peer a could not be removed"]]);
  });
}

test('a peer with no stored token is removed with no log line and no token file', (t) => {
  const w = world(t);
  w.remove('a');
  assert.deepStrictEqual(w.synced.at(-1), ['b']);
  assert.deepStrictEqual(w.settings.peerAttached, { b: ['y'] });
  assert.deepStrictEqual(w.logs, []);
  assert.strictEqual(fs.existsSync(w.file), false);
});

test('engine.js hands peer wiring the token store in the Assistant home', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.ok(src.includes("peerTokenStore: createOperatorClient({ home: path.join(REGISTRY_DIR, 'assistant'), fs }),"));
});
