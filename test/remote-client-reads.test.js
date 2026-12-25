'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createRemoteWiring } = require('../remote-wiring');
const { RemoteServer } = require('../remote');
const { createTicketsStore } = require('../tickets-store');
const { createOperatorClients } = require('../operator-clients');
const { peekFile } = require('../file-peek');
const { remoteEnvPath } = require('../remote-token');

const TICKETS = [
  { id: 't1', team: 'a', state: 'open', title: 'a open', assignee: 'a-hand' },
  { id: 't2', team: 'b', state: 'open', title: 'b open', assignee: 'b-hand' },
];
const OTHER_TICKETS = [
  { id: 't3', state: 'open', title: 'c unstamped', assignee: null },
  { id: 't4', team: 'b', state: 'open', title: 'left behind by b', assignee: null },
];

function req(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    r.on('error', reject);
    r.end();
  });
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });
const enc = (p) => encodeURIComponent(p);

function fixture() {
  const home = mkTmpRoot('clx-client-reads-');
  const registry = path.join(home, '.clodex');
  const userData = path.join(home, 'Library', 'Application Support', 'Clodex');
  const shared = path.join(home, 'proj');
  for (const d of [registry, userData, shared, path.join(home, 'sub')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(remoteEnvPath(userData), 'CLODEX_REMOTE_TOKEN=fake-token-for-this-test-only\n', { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'notes.txt'), 'plain notes\n');
  fs.symlinkSync(remoteEnvPath(userData), path.join(home, 'link-to-token'));
  fs.symlinkSync(userData, path.join(home, 'linkdir'));
  fs.mkdirSync(path.join(registry, 'assistant'), { recursive: true });
  fs.writeFileSync(path.join(registry, 'assistant', 'op-tokens.json'), '{"v":1,"nodes":{"n":{"token":"opc_fake-token-x"}}}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(registry, 'assistant', '.op-tokens.json.tmp.1.2'), '{"token":"opc_fake-token-y"}\n', { mode: 0o600 });
  const other = path.join(home, 'other');
  fs.mkdirSync(other);
  const store = createTicketsStore({ fs, path, clodexHome: registry });
  store.save(shared, TICKETS);
  store.save(other, OTHER_TICKETS);
  const teams = {
    a: { name: 'a', root: shared, lead: 'a-lead', roles: [], roster: [], sharedRoot: true },
    b: { name: 'b', root: shared, lead: 'b-lead', roles: [], roster: [], sharedRoot: true },
    c: { name: 'c', root: other, lead: 'c-lead', roles: [], roster: [] },
  };
  const seatTeam = { 'a-hand': 'a', 'b-hand': 'b' };
  const clients = createOperatorClients({ dir: registry, fs, crypto, now: () => 1 });
  const tokenA = clients.create({ label: 'a-reader' });
  clients.setGrants(tokenA.id, [{ team: 'a', verbs: ['board', 'ticket', 'seat_files'] }]);
  const manager = {
    sessions: new Map([
      ['a-hand', { name: 'a-hand', agentType: 'claude', type: 'claude', cwd: home }],
      ['b-hand', { name: 'b-hand', agentType: 'claude', type: 'claude', cwd: shared }],
    ]),
    teamActivity: () => ({}),
    _sendToSession: () => {},
  };
  let srv = null;
  const deps = {
    path, fs, os: { ...os, homedir: () => home },
    log: { info() {}, error() {}, warn() {} },
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: registry, MSG_DIR: path.join(registry, 'messages'), OUTBOX_DIR: path.join(registry, 'outbox'), SELF_LABEL: 'testnode',
    parseCtxFile: () => null, ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager, proxyPoller: { snapshot: () => null },
    loadManifest: (n) => { if (!teams[n]) throw new Error(`no such team "${n}"`); return teams[n]; },
    listTeams: () => Object.keys(teams).sort(),
    operatorClients: clients,
    teamOfSeat: (seat) => seatTeam[seat] || null,
    getUserDataPath: () => userData,
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => ({ ok: true }),
    fetchFilePeek: (p, opts) => peekFile(p, opts),
    fetchFileDiff: () => ({ ok: true, diff: '' }),
    CLAUDE_TOOLS: [],
    getPromptLibrary: () => ({ list: () => [] }), getAgentLibrary: () => ({ list: () => [] }), getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ get: () => undefined }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}), list: () => [] }),
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readRemoteEnvToken: () => null, resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
  };
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  return { home, userData, shared, opts, token: tokenA.token };
}

async function withNode(fn) {
  const f = fixture();
  const s = new RemoteServer({ ...f.opts, host: '127.0.0.1', port: 0 });
  await s.start();
  try { return await fn(s.port, f); } finally { s.stop(); }
}

test('two teams on one root: a client token for team a lists only a\'s rows, and b\'s ticket by id is the answer a missing ticket gets', async () => {
  await withNode(async (port, f) => {
    const board = await req(port, '/api/op/v1/teams/a/board', bearer(f.token));
    assert.strictEqual(board.status, 200);
    assert.deepStrictEqual(board.json.tickets.map((t) => `${t.team}/${t.id}`), ['a/t1']);
    const own = await req(port, '/api/op/v1/teams/a/tickets/t1', bearer(f.token));
    assert.strictEqual(own.status, 200);
    assert.deepStrictEqual(own.json, { ok: true, ticket: { ...TICKETS[0] } });
    const other = await req(port, '/api/op/v1/teams/a/tickets/t2', bearer(f.token));
    const missing = await req(port, '/api/op/v1/teams/a/tickets/t404', bearer(f.token));
    assert.deepStrictEqual([other.status, other.json], [404, { ok: false, error: 'Ticket not found' }]);
    assert.deepStrictEqual([other.status, other.json], [missing.status, missing.json]);
  });
});

test('a full peer credential lists every board once, each row labelled with its own team; a sole root labels an unstamped row with its team and a row stamped with a team rooted elsewhere with none', async () => {
  await withNode(async (port) => {
    const all = await req(port, '/api/tickets');
    assert.deepStrictEqual(all.json, { ok: true, tickets: [{ ...TICKETS[0] }, { ...TICKETS[1] }, { ...OTHER_TICKETS[0], team: 'c' }, { ...OTHER_TICKETS[1], team: null }] });
  });
});

test('a seat whose folder is the home folder: the seat-files read refuses the node token file, a link to it and a .. path to it, and still serves an ordinary file', async () => {
  await withNode(async (port, f) => {
    const files = (p) => req(port, `/api/op/v1/teams/a/seats/a-hand/files?path=${enc(p)}`, bearer(f.token));
    const tokenFile = remoteEnvPath(f.userData);
    const dotdot = path.join(f.home, 'sub', '..', 'Library', 'Application Support', 'Clodex', 'remote.env');
    const cased = path.join(f.home, 'Library', 'application support', 'Clodex', 'REMOTE.ENV');
    const opTokens = path.join(f.home, '.clodex', 'assistant', 'op-tokens.json');
    const record = path.join(f.userData, '.node-record.json');
    fs.writeFileSync(record, '{"key":"fake-token"}\n', { mode: 0o600 });
    const rows = [
      ['by name', tokenFile], ['by link', path.join(f.home, 'link-to-token')], ['by ..', dotdot],
      ['through a directory link', path.join(f.home, 'linkdir', 'remote.env')],
      ['case variant', cased],
      ['the background node record', record],
      ['op-tokens', opTokens], ['op-tokens temp', path.join(f.home, '.clodex', 'assistant', '.op-tokens.json.tmp.1.2')],
    ];
    for (const [label, p] of rows) {
      const r = await files(p);
      assert.strictEqual(r.json.ok, false, label);
      assert.strictEqual(r.json.code, 'outside', label);
      assert.ok(!JSON.stringify(r.json).includes('fake-token'), label);
    }
    const plain = await files(path.join(f.home, 'notes.txt'));
    assert.strictEqual(plain.status, 200);
    assert.deepStrictEqual(plain.json, { ...peekFile(fs.realpathSync(path.join(f.home, 'notes.txt'))), path: path.join(f.home, 'notes.txt') });
  });
});

test('a full peer credential\'s filePeek of an ordinary file in the home-folder seat is the same reply the seat-files read gives', async () => {
  await withNode(async (port, f) => {
    const notes = path.join(f.home, 'notes.txt');
    const peer = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ kind: 'filePeek', args: { path: notes } });
      const r = http.request({ host: '127.0.0.1', port, path: '/api/sessions/a-hand/query', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        let data = '';
        res.on('data', (d) => { data += d; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
      });
      r.on('error', reject);
      r.end(body);
    });
    assert.strictEqual(peer.status, 200);
    assert.deepStrictEqual(peer.json, { ...peekFile(fs.realpathSync(notes)), path: notes });
  });
});
