'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { createOperatorClients } = require('../operator-clients');
const { createOperatorOps } = require('../operator-ops');
const { createOperatorEvents } = require('../operator-events');
const { createTeamManifest, TEAM_ID_RE } = require('../team-manifest');
const { run } = require('../scripts/operator-client');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0099';
const id = (c) => `tm-${c.repeat(32)}`;
const IDS = {};
const delivered = [];
let leadHook = null;
let dir, clients, events, server, port;

function req(pathname, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, body: data, json }); });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

function openStream(token) {
  const s = { text: '', waiters: [] };
  const frames = () => s.text.split('\n\n').map((b) => {
    const ev = /^event: (.+)$/m.exec(b);
    const data = /^data: (.+)$/m.exec(b);
    return ev ? { name: ev[1], data: data ? JSON.parse(data[1]) : null } : null;
  }).filter(Boolean);
  const check = () => { s.waiters = s.waiters.filter((w) => { const hit = frames().find(w.pred); if (hit) w.resolve(hit); return !hit; }); };
  s.frames = frames;
  s.waitFor = (pred) => new Promise((resolve) => { s.waiters.push({ pred, resolve }); check(); });
  s.req = http.request({ host: '127.0.0.1', port, path: '/api/op/v1/events', headers: { authorization: `Bearer ${token}` } }, (res) => {
    res.on('data', (d) => { s.text += d; check(); });
  });
  s.req.on('error', () => {});
  s.req.end();
  s.ready = s.waitFor((f) => f.name === 'ping');
  return s;
}

const storedGrants = (cid) => JSON.parse(fs.readFileSync(path.join(dir, 'operator-clients.json'), 'utf8')).clients.find((r) => r.id === cid).grants;

before(async () => {
  dir = mkTmpRoot('op-team-id-');
  clients = createOperatorClients({ dir, fs, crypto, now: () => 1, identityOf: (t) => IDS[t] || null });
  events = createOperatorEvents({ crypto, now: () => 5, bootId: '00000000000000ab' });
  server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP, hostLabel: 'node-x', version: '9.9.9', warn: () => {},
    getSessions: () => [], send: () => ({ ok: true }), teamOfSeat: () => null,
    listTickets: () => [],
    getTeam: (name) => (IDS[name] ? { name, roles: [], lead: `${name}-lead`, roster: [] } : null),
    opClients: clients, opEvents: events, teamIdentity: (t) => IDS[t] || null,
    opOps: createOperatorOps({ dir, fs, now: () => 1000 }),
    resolveLead: async (team) => { if (leadHook) await leadHook(team); return IDS[team] ? `${team}-lead` : null; },
    deliverOperatorAct: (...args) => { delivered.push(args); return { ok: true }; },
  });
  await server.start();
  port = server.port;
});

after(() => { server.stop(); });

test('a team gets an identity at creation, keeps it, and a recreation under the same name gets another', (t) => {
  const home = mkTmpRoot('team-id-home-');
  const root = mkTmpRoot('team-id-root-');
  t.after(() => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }); });
  const m = createTeamManifest({ fs, clodexHome: home });
  m.createTeam({ name: 'crew', root, lead: 'crew-lead' });
  const written = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'crew', 'team.json'), 'utf8')).id;
  assert.match(written, TEAM_ID_RE);
  const first = m.teamIdentity('crew');
  assert.strictEqual(first, written);
  assert.strictEqual(m.teamIdentity('crew'), first);
  m.deleteTeam('crew');
  assert.strictEqual(m.teamIdentity('crew'), null);
  m.createTeam({ name: 'crew', root, lead: 'crew-lead' });
  const second = m.teamIdentity('crew');
  assert.match(second, TEAM_ID_RE);
  assert.notStrictEqual(second, first);
});

test('a manifest written before identities gets one on first read, once, with its other keys kept', (t) => {
  const home = mkTmpRoot('team-id-old-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, 'teams', 'old', 'team.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 3, lead: 'old-lead', root: '/abs/old', roles: { lead: {} } }));
  const m = createTeamManifest({ fs, clodexHome: home });
  const got = m.teamIdentity('old');
  assert.match(got, TEAM_ID_RE);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 3, lead: 'old-lead', root: '/abs/old', roles: { lead: {} }, id: got });
  assert.strictEqual(m.teamIdentity('old'), got);
});

test('a read is refused after the team is deleted and recreated under the same name', async () => {
  IDS.ra = id('1');
  const c = clients.create({ label: 'reader' });
  clients.setGrants(c.id, [{ team: 'ra', verbs: ['board', 'team'] }]);
  assert.strictEqual((await req('/api/op/v1/teams/ra/board', { token: c.token })).status, 200);
  const team = await req('/api/op/v1/teams/ra', { token: c.token });
  assert.strictEqual(team.json.team.teamId, id('1'));
  const hello = await req('/api/op/v1/hello', { token: c.token });
  assert.deepStrictEqual(hello.json.grants, [{ team: 'ra', verbs: ['board', 'team'], teamId: id('1'), gone: false }]);
  IDS.ra = id('2');
  const r = await req('/api/op/v1/teams/ra/board', { token: c.token });
  assert.deepStrictEqual([r.status, r.json], [403, { ok: false, error: 'not granted', team: 'ra', verb: 'board' }]);
  assert.strictEqual((await req('/api/op/v1/teams/ra', { token: c.token })).status, 403);
  const listed = clients.list().find((x) => x.id === c.id);
  assert.deepStrictEqual(listed.grants, [{ team: 'ra', verbs: ['board', 'team'], teamId: null, gone: true }]);
  const again = await req('/api/op/v1/hello', { token: c.token });
  assert.deepStrictEqual(again.json.grants, [{ team: 'ra', verbs: ['board', 'team'], teamId: null, gone: true }]);
  assert.ok(!again.body.includes(c.token));
});

test('an act is refused after the team is replaced, at entry and again at dispatch', async () => {
  IDS.aa = id('3');
  const c = clients.create({ label: 'actor' });
  clients.setGrants(c.id, [{ team: 'aa', verbs: ['message_lead'] }]);
  delivered.length = 0;
  const ok = await req('/api/op/v1/teams/aa/acts', { method: 'POST', token: c.token, body: { op: 'op-ident-0001', verb: 'message_lead', text: 'hi' } });
  assert.strictEqual(ok.json.state, 'delivered', 'ENTER: the bound team takes the act');
  IDS.aa = id('4');
  const entry = await req('/api/op/v1/teams/aa/acts', { method: 'POST', token: c.token, body: { op: 'op-ident-0002', verb: 'message_lead', text: 'hi' } });
  assert.deepStrictEqual([entry.status, entry.json], [403, { ok: false, error: 'not granted', team: 'aa', verb: 'message_lead' }]);
  IDS.ab = id('5');
  clients.setGrants(c.id, [{ team: 'ab', verbs: ['message_lead'] }]);
  leadHook = async () => { IDS.ab = id('6'); };
  const mid = await req('/api/op/v1/teams/ab/acts', { method: 'POST', token: c.token, body: { op: 'op-ident-0003', verb: 'message_lead', text: 'hi' } });
  leadHook = null;
  assert.deepStrictEqual([mid.json.state, mid.json.reason], ['refused', 'not granted']);
  assert.strictEqual(delivered.length, 1);
});

test('an event of a replaced team is not sent on an open stream', async () => {
  IDS.ea = id('7');
  IDS.eb = id('8');
  const c = clients.create({ label: 'streamer' });
  clients.setGrants(c.id, [{ team: 'ea', verbs: ['events'] }, { team: 'eb', verbs: ['events'] }]);
  const s = openStream(c.token);
  await s.ready;
  events.pushTicket({ kind: 'add', team: 'ea', ticket: 't1', at: 1 });
  await s.waitFor((f) => f.data && f.data.ticket === 't1');
  IDS.ea = id('9');
  events.pushTicket({ kind: 'add', team: 'ea', ticket: 't2', at: 2 });
  events.pushTicket({ kind: 'add', team: 'eb', ticket: 't3', at: 3 });
  await s.waitFor((f) => f.data && f.data.ticket === 't3');
  assert.deepStrictEqual(s.frames().filter((f) => f.data && f.data.ticket === 't2'), []);
  s.req.destroy();
});

test('a grant row written before identities binds at first use, once, and refuses a second recreation', async () => {
  IDS.la = id('a');
  const token = `opc_${'cd'.repeat(32)}`;
  const file = path.join(dir, 'operator-clients.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.clients.push({ id: 'opc-00000000000000cd', label: 'legacy', hash: crypto.createHash('sha256').update(token).digest('hex'), created: 1, revoked: null, grants: [{ team: 'la', verbs: ['board'] }] });
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.strictEqual((await req('/api/op/v1/teams/la/board', { token })).status, 200);
  assert.deepStrictEqual(storedGrants('opc-00000000000000cd'), [{ team: 'la', verbs: ['board'], teamId: id('a') }]);
  IDS.la = id('b');
  assert.deepStrictEqual((await req('/api/op/v1/hello', { token })).json.grants, [{ team: 'la', verbs: ['board'], teamId: null, gone: true }]);
  assert.strictEqual((await req('/api/op/v1/teams/la/board', { token })).status, 403);
  assert.strictEqual((await req('/api/op/v1/teams/la/board', { token })).status, 403);
  assert.deepStrictEqual(storedGrants('opc-00000000000000cd'), [{ team: 'la', verbs: ['board'], teamId: id('a') }]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
});

test('a save keeps a replaced team\'s grant bound to the old team, takes no typed identity, and rebinds only when asked', () => {
  IDS.sa = id('c');
  const c = clients.create({ label: 'saver' });
  clients.setGrants(c.id, [{ team: 'sa', verbs: ['board'], teamId: id('f') }]);
  assert.deepStrictEqual(storedGrants(c.id), [{ team: 'sa', verbs: ['board'], teamId: id('c') }]);
  IDS.sa = id('d');
  clients.setGrants(c.id, [{ team: 'sa', verbs: ['board', 'team'] }]);
  assert.deepStrictEqual(storedGrants(c.id), [{ team: 'sa', verbs: ['board', 'team'], teamId: id('c') }]);
  assert.strictEqual(clients.allows(c.id, 'sa', 'board'), false);
  clients.setGrants(c.id, [{ team: 'sa', verbs: ['board'], rebind: true }]);
  assert.deepStrictEqual(storedGrants(c.id), [{ team: 'sa', verbs: ['board'], teamId: id('d') }]);
  assert.strictEqual(clients.allows(c.id, 'sa', 'board'), true);
  assert.deepStrictEqual(clients.setGrants(c.id, [{ team: 'sa', verbs: ['board'], rebind: 'yes' }]), { ok: false, error: 'rebind for sa must be true or false' });
});

test('the owner command stamps the identity on grant, lists a replaced team and removes it with ungrant', (t) => {
  const reg = mkTmpRoot('op-team-id-reg-');
  t.after(() => fs.rmSync(reg, { recursive: true, force: true }));
  const file = path.join(reg, 'teams', 'oa', 'team.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 3, id: id('e'), lead: 'oa-lead', root: '/abs/oa', roles: { lead: {} } }));
  const out = [];
  const io = { out: (s) => out.push(s), err: (s) => out.push(s) };
  run(['--registry', reg, 'create', 'cli'], io);
  const cid = out[0].slice(4);
  assert.strictEqual(run(['--registry', reg, 'grant', cid, 'oa', 'board'], io), 0);
  const rows = () => JSON.parse(fs.readFileSync(path.join(reg, 'operator-clients.json'), 'utf8')).clients[0].grants;
  assert.deepStrictEqual(rows(), [{ team: 'oa', verbs: ['board'], teamId: id('e') }]);
  fs.writeFileSync(file, JSON.stringify({ version: 3, id: id('0'), lead: 'oa-lead', root: '/abs/oa', roles: { lead: {} } }));
  out.length = 0;
  assert.strictEqual(run(['--registry', reg, 'list'], io), 0);
  assert.match(out[0], /grants: oa=board\(team no longer exists\)/);
  assert.ok(!out[0].includes(id('e')));
  assert.strictEqual(run(['--registry', reg, 'grant', cid, 'oa', 'board'], io), 0);
  assert.deepStrictEqual(rows(), [{ team: 'oa', verbs: ['board'], teamId: id('0') }]);
  assert.strictEqual(run(['--registry', reg, 'ungrant', cid, 'oa'], io), 0);
  assert.deepStrictEqual(rows(), []);
  assert.notStrictEqual(run(['--registry', reg, 'ungrant', cid, 'oa'], io), 0);
});
