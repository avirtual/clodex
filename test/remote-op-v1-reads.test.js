'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorRecords } = require('../operator-records');
const { createRemoteWiring } = require('../remote-wiring');
const { createTeamManifest } = require('../team-manifest');
const { peekFile } = require('../file-peek');
const clodexRecords = require('../scripts/clodex-records');
const { FIXTURE, P7MA, text, writeScope } = require('./lib/records-fixture');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0002';
const SEAT_TEAM = { 'a-lead': 'a', 'a-hand': 'a', 'b-lead': 'b', loose: null };
const NOTES = [{ id: 'n2', from: 'a-lead', body: 'second', createdAt: 2 }, { id: 'n1', from: 'b-lead', body: 'first', createdAt: 1 }];
const ZED = text(P7MA.map((l) => l.replace('avh-20261201-p7ma', 'zed-20261201-p7ma').replace('scope: avh', 'scope: zed')));

const seen = [];
const pages = [];
const grouped = [];
const GROUPED = { total: 3, atLeast: false, notes: [{ id: 'n2', from: 'a-lead', read: false, closed: null }], tally: { open: 0, unknown: 3, settled: 0 }, mayNeed: [{ id: 'n2', from: 'a-lead', ageMs: 1, text: 'second' }] };
const lookups = { factory: 0, perSeat: 0 };
let registry, cwd, outside, clients, server, port;
let full, bare;
const HAND = { name: 'a-hand', agentType: 'claude', cwd: null, needsAttention: null };

function req(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        seen.push(JSON.stringify(res.headers), data);
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, body: data });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

function wiredQuery() {
  const sessions = new Map([
    ['a-hand', HAND],
    ['b-lead', { name: 'b-lead', agentType: 'claude', cwd: outside }],
  ]);
  let srv = null;
  const deps = {
    path, fs, os: tmpHomeOs(),
    log: { info() {}, error() {}, warn() {} },
    DEFAULT_WORKSPACE_ID: 'default', AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: registry, MSG_DIR: path.join(registry, 'messages'), OUTBOX_DIR: path.join(registry, 'outbox'), SELF_LABEL: 'testbox',
    parseCtxFile: () => null, ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager: { sessions }, proxyPoller: { snapshot: () => null },
    loadManifest: () => { throw new Error('no team'); },
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: (name) => ({ ok: true, files: [`${name}-changed.js`] }),
    fetchFilePeek: (p, opts) => peekFile(p, opts),
    fetchFileDiff: () => ({ ok: true, diff: '' }),
    CLAUDE_TOOLS: [],
    getPromptLibrary: () => ({ list: () => [] }), getAgentLibrary: () => ({ list: () => [] }), getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ get: () => undefined }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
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
  return opts;
}

before(async () => {
  registry = mkTmpRoot('op-v1-reads-');
  cwd = mkTmpRoot('op-v1-reads-cwd-');
  outside = mkTmpRoot('op-v1-reads-out-');
  fs.writeFileSync(path.join(cwd, 'inside.txt'), 'inside text');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside secret');
  const memory = path.join(registry, 'memory');
  writeScope(memory, 'avh', FIXTURE);
  writeScope(memory, 'zed', { 'zed-20261201-p7ma': ZED });
  clients = createOperatorClients({ dir: registry, fs, crypto, now: () => 1 });
  full = clients.create({ label: 'reader' });
  clients.setGrants(full.id, [{ team: 'a', verbs: ['seats', 'seat_files'] }], { records: ['avh', 'nothing-here'], inbox: true });
  bare = clients.create({ label: 'bare' });
  clients.setGrants(bare.id, [{ team: 'a', verbs: ['seats'] }]);
  HAND.cwd = cwd;
  HAND.needsAttention = { kind: 'permission', ts: 1, message: 'rm -rf the secret thing' };
  const wired = wiredQuery();
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP,
    hostLabel: 'node-r', version: '9.9.9', startedAt: 1234, packaged: true,
    getSessions: () => Object.keys(SEAT_TEAM).map((name) => ({ name, type: 'claude' })),
    getTranscript: async () => ({ ok: true, messages: [] }),
    send: () => ({ ok: true }),
    opClients: clients,
    teamOfSeat: (seat) => { lookups.perSeat += 1; return SEAT_TEAM[seat] || null; },
    seatTeams: () => { lookups.factory += 1; return (seat) => SEAT_TEAM[seat] || null; },
    opRecords: createOperatorRecords({ fs, path, recordsLib: clodexRecords, root: memory }),
    notifications: {
      page: (q) => { pages.push(q); return { items: NOTES.slice(0, q.limit) }; },
      unreadCount: () => 2,
    },
    getAssistant: () => ({ waitingInbox: async (q) => { grouped.push(q); return GROUPED; } }),
    query: wired.query,
    attentionOf: wired.attentionOf,
  });
  await server.start();
  port = server.port;
});

after(() => server.stop());

test('each read answers with its grant and refuses without it, naming what is missing', async () => {
  const insidePath = encodeURIComponent(path.join(cwd, 'inside.txt'));
  const rows = [
    ['/api/op/v1/teams/a/seats/a-hand/files', 200, 403, { ok: false, error: 'not granted', team: 'a', verb: 'seat_files' }],
    [`/api/op/v1/teams/a/seats/a-hand/files?path=${insidePath}`, 200, 403, { ok: false, error: 'not granted', team: 'a', verb: 'seat_files' }],
    ['/api/op/v1/records/avh', 200, 403, { ok: false, error: 'not granted', scope: 'avh', verb: 'records' }],
    ['/api/op/v1/records/avh/avh-20261212-k3fq', 200, 403, { ok: false, error: 'not granted', scope: 'avh', verb: 'records' }],
    ['/api/op/v1/inbox', 200, 403, { ok: false, error: 'not granted', verb: 'inbox' }],
  ];
  for (const [p, granted, refused, body] of rows) {
    assert.strictEqual((await req(p, bearer(full.token))).status, granted, p);
    const r = await req(p, bearer(bare.token));
    assert.deepStrictEqual([r.status, r.json], [refused, body], p);
  }
  const files = (await req('/api/op/v1/teams/a/seats/a-hand/files', bearer(full.token))).json;
  assert.deepStrictEqual(files, { ok: true, files: ['a-hand-changed.js'] });
  const peek = (await req(`/api/op/v1/teams/a/seats/a-hand/files?path=${insidePath}`, bearer(full.token))).json;
  assert.deepStrictEqual([peek.content, peek.path], ['inside text', path.join(cwd, 'inside.txt')]);
});

test('a seat file of an ungranted team is refused, and a seat of another team is 404 under a granted path', async () => {
  const other = await req('/api/op/v1/teams/b/seats/b-lead/files', bearer(full.token));
  assert.deepStrictEqual([other.status, other.json], [403, { ok: false, error: 'not granted', team: 'b', verb: 'seat_files' }]);
  const later = await req('/api/op/v1/teams/created-later/seats/x/files', bearer(full.token));
  assert.deepStrictEqual([later.status, later.json], [403, { ok: false, error: 'not granted', team: 'created-later', verb: 'seat_files' }]);
  const cross = await req('/api/op/v1/teams/a/seats/b-lead/files', bearer(full.token));
  assert.deepStrictEqual([cross.status, cross.json], [404, { ok: false, error: 'Seat not found' }]);
});

test('a seat-file path outside what the seat may read is refused and its bytes never leave', async () => {
  const rows = [
    path.join(outside, 'secret.txt'),
    path.join(cwd, '..', path.basename(outside), 'secret.txt'),
    '/etc/hosts',
  ];
  for (const p of rows) {
    const r = await req(`/api/op/v1/teams/a/seats/a-hand/files?path=${encodeURIComponent(p)}`, bearer(full.token));
    assert.deepStrictEqual([r.status, r.json && r.json.code], [403, 'outside'], p);
    assert.ok(!r.body.includes('outside secret'), p);
  }
});

test('records list newest first with q and limit; another scope\'s record is 404; an ungranted scope is 403', async () => {
  const all = (await req('/api/op/v1/records/avh', bearer(full.token))).json;
  assert.deepStrictEqual([all.total, all.records.map((r) => r.id)], [3, ['avh-20261212-k3fq', 'avh-20261209-h4tn', 'avh-20261201-p7ma']]);
  assert.deepStrictEqual(all.records[0], {
    id: 'avh-20261212-k3fq', kind: 'decision', topics: ['ride-xp'], taken_by: 'principal',
    writer: 'avh-lead', recorded_at: '2026-12-12T17:59:16Z', at: '2026-12-12T17:57:01Z',
  });
  const q = (await req('/api/op/v1/records/avh?q=daily%20CAP', bearer(full.token))).json;
  assert.deepStrictEqual([q.total, q.records.map((r) => r.id)], [1, ['avh-20261209-h4tn']]);
  const lim = (await req('/api/op/v1/records/avh?limit=1', bearer(full.token))).json;
  assert.deepStrictEqual([lim.total, lim.records.map((r) => r.id)], [3, ['avh-20261212-k3fq']]);
  const one = (await req('/api/op/v1/records/avh/avh-20261201-p7ma', bearer(full.token))).json;
  assert.strictEqual(one.record.text, FIXTURE['avh-20261201-p7ma']);
  const cross = await req('/api/op/v1/records/avh/zed-20261201-p7ma', bearer(full.token));
  assert.deepStrictEqual([cross.status, cross.json], [404, { ok: false, error: 'Record not found' }]);
  const zed = await req('/api/op/v1/records/zed', bearer(full.token));
  assert.deepStrictEqual([zed.status, zed.json], [403, { ok: false, error: 'not granted', scope: 'zed', verb: 'records' }]);
  const zedOne = await req('/api/op/v1/records/zed/zed-20261201-p7ma', bearer(full.token));
  assert.deepStrictEqual([zedOne.status, zedOne.json], [403, { ok: false, error: 'not granted', scope: 'zed', verb: 'records' }]);
  const empty = await req('/api/op/v1/records/nothing-here', bearer(full.token));
  assert.deepStrictEqual([empty.status, empty.json], [404, { ok: false, error: 'Scope not found' }]);
  const peerZed = await req('/api/op/v1/records/zed', bearer(OP));
  assert.deepStrictEqual([peerZed.status, peerZed.json.records.map((r) => r.id)], [200, ['zed-20261201-p7ma']]);
  const peerOne = await req('/api/op/v1/records/zed/zed-20261201-p7ma', bearer(OP));
  assert.deepStrictEqual([peerOne.status, peerOne.json.record.id], [200, 'zed-20261201-p7ma']);
  const seeded = await req(`/api/op/v1/records/zed?token=${OP}`);
  const session = String(seeded.headers['set-cookie'][0]).split(';')[0];
  assert.strictEqual((await req('/api/op/v1/records/zed', { cookie: session })).status, 200);
  assert.strictEqual((await req('/api/op/v1/records/zed', { cookie: `clodex_remote_token=${OP}` })).status, 401);
});

test('a stored client token lacking a record scope stays 403 although the peer credential reads it', async () => {
  const rows = [
    [bearer(OP), 200],
    [bearer(full.token), 403],
    [bearer(bare.token), 403],
  ];
  const got = [];
  for (const [h] of rows) got.push([h, (await req('/api/op/v1/records/zed', h)).status]);
  assert.deepStrictEqual(got, rows);
});

test('the peer principal hello lists every record scope the node has', async () => {
  const hello = (await req('/api/op/v1/hello', bearer(OP))).json;
  assert.deepStrictEqual([hello.client, hello.records], [{ id: 'peer', label: 'peer link' }, ['avh', 'zed']]);
});

test('the inbox pages with limit and before, read only', async () => {
  pages.length = 0;
  const r = (await req('/api/op/v1/inbox?limit=1&before=5', bearer(full.token))).json;
  assert.deepStrictEqual(r, { ok: true, notes: [NOTES[0]], unread: 2 });
  assert.deepStrictEqual(pages, [{ limit: 1, before: 5 }]);
});

test('a row stored without records or inbox reads as neither, in hello and on the routes', async () => {
  const stored = JSON.parse(fs.readFileSync(path.join(registry, 'operator-clients.json'), 'utf8')).clients.find((c) => c.id === bare.id);
  assert.deepStrictEqual(['records' in stored, 'inbox' in stored], [false, false]);
  const hello = (await req('/api/op/v1/hello', bearer(bare.token))).json;
  assert.deepStrictEqual([hello.records, hello.inbox], [[], false]);
  assert.strictEqual((await req('/api/op/v1/inbox', bearer(bare.token))).status, 403);
});

test('hello carries startedAt and packaged', async () => {
  const hello = (await req('/api/op/v1/hello', bearer(full.token))).json;
  assert.deepStrictEqual([hello.startedAt, hello.packaged, hello.records, hello.inbox], [1234, true, ['avh', 'nothing-here'], true]);
});

test('the seats route resolves seat teams with one lookup per request, not one per seat', async () => {
  lookups.factory = 0;
  lookups.perSeat = 0;
  const r = (await req('/api/op/v1/teams/a/seats', bearer(full.token))).json;
  assert.deepStrictEqual(r.seats.map((s) => s.name), ['a-lead', 'a-hand']);
  assert.deepStrictEqual(lookups, { factory: 1, perSeat: 0 });
});

test('seatTeamLookup reads each team manifest once however many seats it resolves', () => {
  const home = mkTmpRoot('op-v1-reads-teams-');
  for (const [name, lead] of [['a', 'a-lead'], ['b', 'b-lead']]) {
    fs.mkdirSync(path.join(home, 'teams', name), { recursive: true });
    fs.writeFileSync(path.join(home, 'teams', name, 'team.json'), JSON.stringify({ version: 3, lead, root: mkTmpRoot('op-v1-reads-root-'), roles: { lead: { brief: 'lead' } } }));
  }
  const reads = [];
  const counting = { ...fs, readFileSync: (p, ...a) => { if (String(p).endsWith('team.json')) reads.push(p); return fs.readFileSync(p, ...a); } };
  const tm = createTeamManifest({ fs: counting, clodexHome: home, log: { info() {}, warn() {}, error() {} } });
  const of = tm.seatTeamLookup();
  const names = ['a-lead', 'b-lead', 'loose', 'a-lead'].map((s) => { const t = of(s); return t ? t.name : null; });
  assert.deepStrictEqual(names, ['a', 'b', null, 'a']);
  assert.strictEqual(reads.length, 2);
});

test('no client token appears in any reply or header of this file', () => {
  const all = seen.join('\n');
  assert.ok(seen.length > 20, 'ENTER: replies were captured');
  for (const tok of [full.token, bare.token]) {
    assert.strictEqual(all.includes(tok), false);
    assert.strictEqual(all.includes(tok.slice(4)), false);
  }
});

test('the seats route names a seat already held when the server was built, read from the session itself, by kind only, and clears it on release', async () => {
  const held = await req('/api/op/v1/teams/a/seats', bearer(full.token));
  assert.deepStrictEqual(held.json.seats.map((s) => [s.name, s.attention]), [['a-lead', null], ['a-hand', 'permission']]);
  assert.ok(!JSON.stringify(held.json).includes('secret thing'));
  HAND.needsAttention = null;
  const released = (await req('/api/op/v1/teams/a/seats', bearer(full.token))).json;
  assert.deepStrictEqual(released.seats.map((s) => [s.name, s.attention]), [['a-lead', null], ['a-hand', null]]);
});

test('the inbox answers a grouped waiting read from the Assistant over the whole inbox beside the page, and a bad team gets the page alone', async () => {
  grouped.length = 0;
  const r = (await req('/api/op/v1/inbox?limit=1&waiting=1&listed=3&team=a', bearer(full.token))).json;
  assert.deepStrictEqual(r, { ok: true, notes: [NOTES[0]], unread: 2, waiting: GROUPED });
  assert.deepStrictEqual(grouped.map((q) => [q.team, q.limit, typeof q.may.tickets, typeof q.may.records]), [['a', 3, 'function', 'function']]);
  const bad = (await req('/api/op/v1/inbox?limit=1&waiting=1&team=..', bearer(full.token))).json;
  assert.deepStrictEqual(bad, { ok: true, notes: [NOTES[0]], unread: 2 });
  assert.strictEqual(grouped.length, 1);
});
