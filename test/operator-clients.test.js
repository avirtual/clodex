'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createOperatorClients, FILE_NAME } = require('../operator-clients');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { registerIpcHandlers } = require('../ipc-handlers');

function store(t, start = 1000) {
  const dir = mkTmpRoot('opc-store-');
  let clock = start;
  const clients = createOperatorClients({ dir, fs, crypto, now: () => clock++ });
  return { dir, clients, file: path.join(dir, FILE_NAME) };
}

function countIn(hay, needle) {
  return hay.split(needle).length - 1;
}

test('create returns a token once and the file holds only its hash', (t) => {
  const { clients, file } = store(t);
  const made = clients.create({ label: 'phone' });
  assert.strictEqual(made.ok, true);
  assert.match(made.token, /^opc_[0-9a-f]{64}$/);
  assert.match(made.id, /^opc-[0-9a-f]{16}$/);
  const bytes = fs.readFileSync(file, 'utf8');
  assert.ok(bytes.includes(made.id), 'ENTER: the written file carries the created row');
  assert.strictEqual(countIn(bytes, made.token), 0);
  assert.strictEqual(countIn(bytes, made.token.slice(4)), 0);
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepStrictEqual(clients.list(), [{ id: made.id, label: 'phone', created: 1000, revoked: null, grants: [], records: [], inbox: false }]);
  assert.strictEqual(countIn(JSON.stringify(clients.list()), made.token), 0);
});

test('identify matches the token only, and a revoked client identifies as nobody', (t) => {
  const { clients } = store(t);
  const a = clients.create({ label: 'a' });
  const b = clients.create({ label: 'b' });
  assert.deepStrictEqual(clients.identify(a.token), { id: a.id, label: 'a', created: 1000, revoked: null, grants: [], records: [], inbox: false });
  assert.strictEqual(clients.identify(b.token).id, b.id);
  assert.strictEqual(clients.identify(`opc_${'0'.repeat(64)}`), null);
  assert.strictEqual(clients.identify(a.token.slice(4)), null);
  assert.strictEqual(clients.identify(null), null);
  assert.deepStrictEqual(clients.revoke(a.id), { ok: true, client: { id: a.id, label: 'a', created: 1000, revoked: 1002, grants: [], records: [], inbox: false } });
  assert.strictEqual(clients.identify(a.token), null);
  assert.strictEqual(clients.identify(b.token).id, b.id);
});

test('setGrants refuses a wildcard or empty team and an unknown verb, and stores a valid table', (t) => {
  const { clients } = store(t);
  const { id } = clients.create({ label: 'x' });
  assert.deepStrictEqual(clients.setGrants(id, [{ team: '*', verbs: ['board'] }]), { ok: false, error: 'bad team name: "*"' });
  assert.deepStrictEqual(clients.setGrants(id, [{ team: '', verbs: ['board'] }]), { ok: false, error: 'bad team name: ""' });
  assert.deepStrictEqual(clients.setGrants(id, [{ team: 'a', verbs: ['input'] }]), { ok: false, error: 'unknown verb: "input"' });
  assert.deepStrictEqual(clients.list()[0].grants, []);
  const set = clients.setGrants(id, [{ team: 'a', verbs: ['seats', 'board', 'message_lead'] }, { team: 'b', verbs: [] }]);
  assert.deepStrictEqual(set, { ok: true, client: { id, label: 'x', created: 1000, revoked: null, grants: [{ team: 'a', verbs: ['board', 'seats', 'message_lead'], teamId: null }, { team: 'b', verbs: [], teamId: null }], records: [], inbox: false } });
  assert.deepStrictEqual(clients.list(), [{ ...set.client, grants: set.client.grants.map((g) => ({ ...g, gone: false })) }]);
});

test('allows answers per team and verb from the file as it stands, and nothing after revoke', (t) => {
  const { clients } = store(t);
  const { id } = clients.create({ label: 'x' });
  clients.setGrants(id, [{ team: 'a', verbs: ['board'] }]);
  const rows = [['a', 'board', true], ['a', 'seats', false], ['b', 'board', false], ['c', 'board', false]];
  assert.deepStrictEqual(rows.map(([team, verb]) => clients.allows(id, team, verb)), rows.map((r) => r[2]));
  clients.setGrants(id, []);
  assert.strictEqual(clients.allows(id, 'a', 'board'), false);
  clients.setGrants(id, [{ team: 'a', verbs: ['board'] }]);
  assert.strictEqual(clients.allows(id, 'a', 'board'), true);
  clients.revoke(id);
  assert.strictEqual(clients.allows(id, 'a', 'board'), false);
  assert.deepStrictEqual(clients.setGrants(id, [{ team: 'a', verbs: ['board'] }]), { ok: false, error: 'client is revoked' });
});

function ipc(t, surface) {
  const { clients, file } = store(t);
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, warn() {}, error() {} },
    notifications: { list: () => [], onChange() {} },
    operatorClients: clients,
    surfaceOfSender: () => surface,
  });
  return { clients, file, call: (ch, ...a) => handlers.get(ch)({ id: 'sender' }, ...a) };
}

test('the five opClients channels refuse a non-desktop caller and write nothing', (t) => {
  for (const surface of ['web', undefined]) {
    const f = ipc(t, surface);
    const seeded = f.clients.create({ label: 'seed' });
    const gone = f.clients.create({ label: 'gone' });
    f.clients.revoke(gone.id);
    const before = fs.readFileSync(f.file, 'utf8');
    const refusal = { ok: false, error: 'operator clients are managed from the desktop app only' };
    assert.deepStrictEqual([
      f.call('opClients:list'),
      f.call('opClients:create', { label: 'web' }),
      f.call('opClients:revoke', seeded.id),
      f.call('opClients:remove', gone.id),
      f.call('opClients:setGrants', seeded.id, [{ team: 'a', verbs: ['board'] }]),
    ], [refusal, refusal, refusal, refusal, refusal], String(surface));
    assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
  }
});

test('the desktop creates, grants, lists and revokes through the four channels', (t) => {
  const f = ipc(t, 'desktop');
  const made = f.call('opClients:create', { label: 'assistant' });
  assert.match(made.token, /^opc_/);
  assert.deepStrictEqual(f.call('opClients:setGrants', made.id, [{ team: 'a', verbs: ['board'] }]).ok, true);
  assert.deepStrictEqual(f.call('opClients:revoke', made.id).ok, true);
  assert.deepStrictEqual(f.call('opClients:list'), { ok: true, clients: [{ id: made.id, label: 'assistant', created: 1000, revoked: 1001, grants: [{ team: 'a', verbs: ['board'], teamId: null, gone: false }], records: [], inbox: false }] });
});

test('an unparseable file is never overwritten, and a row this build cannot read survives a write', (t) => {
  const { clients, file } = store(t);
  fs.writeFileSync(file, '{"clients": [');
  assert.deepStrictEqual(clients.create({ label: 'x' }), { ok: false, error: 'operator-clients.json is unreadable; refusing to overwrite it' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"clients": [');
  const future = { id: 'opc-00000000000000ff', label: 'later', hash: 'a'.repeat(64), created: 1, revoked: null, grants: [{ team: 'a', verbs: ['future_verb'] }] };
  fs.writeFileSync(file, JSON.stringify({ v: 1, clients: [future] }));
  const made = clients.create({ label: 'now' });
  assert.strictEqual(made.ok, true);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).clients[0], future);
  assert.deepStrictEqual(clients.list().map((r) => r.id), [made.id]);
  assert.strictEqual(clients.allows(future.id, 'a', 'board'), false);
});

test('setGrants validates records and inbox, keeps them when omitted, and allowsRecords/allowsInbox read them', (t) => {
  const { clients } = store(t);
  const { id } = clients.create({ label: 'x' });
  assert.deepStrictEqual(clients.setGrants(id, [], { records: ['*'] }), { ok: false, error: 'bad record scope: "*"' });
  assert.deepStrictEqual(clients.setGrants(id, [], { records: [''] }), { ok: false, error: 'bad record scope: ""' });
  assert.deepStrictEqual(clients.setGrants(id, [], { records: 'avh' }), { ok: false, error: 'records must be a list of scopes' });
  assert.deepStrictEqual(clients.setGrants(id, [], { inbox: 'yes' }), { ok: false, error: 'inbox must be true or false' });
  const set = clients.setGrants(id, [{ team: 'a', verbs: ['seat_files'] }], { records: ['avh', 'avh', 'ops'], inbox: true });
  assert.deepStrictEqual(set, { ok: true, client: { id, label: 'x', created: 1000, revoked: null, grants: [{ team: 'a', verbs: ['seat_files'], teamId: null }], records: ['avh', 'ops'], inbox: true } });
  const rows = [['avh', true], ['ops', true], ['other', false], ['*', false]];
  assert.deepStrictEqual(rows.map(([s]) => clients.allowsRecords(id, s)), [true, true, false, false]);
  assert.strictEqual(clients.allowsInbox(id), true);
  assert.deepStrictEqual(clients.setGrants(id, [{ team: 'a', verbs: ['board'] }]).client.records, ['avh', 'ops']);
  clients.setGrants(id, [], { records: [], inbox: false });
  assert.deepStrictEqual([clients.allowsRecords(id, 'avh'), clients.allowsInbox(id)], [false, false]);
  clients.setGrants(id, [], { records: ['avh'], inbox: true });
  clients.revoke(id);
  assert.deepStrictEqual([clients.allowsRecords(id, 'avh'), clients.allowsInbox(id)], [false, false]);
});

test('a stored row without records or inbox reads as no records and no inbox', (t) => {
  const { clients, file } = store(t);
  const old = { id: 'opc-00000000000000aa', label: 'old', hash: 'b'.repeat(64), created: 1, revoked: null, grants: [{ team: 'a', verbs: ['board'] }] };
  fs.writeFileSync(file, JSON.stringify({ v: 1, clients: [old] }));
  assert.deepStrictEqual(clients.get(old.id), { id: old.id, label: 'old', created: 1, revoked: null, grants: [{ team: 'a', verbs: ['board'], teamId: null }], records: [], inbox: false });
  assert.deepStrictEqual([clients.allowsRecords(old.id, 'a'), clients.allowsInbox(old.id)], [false, false]);
});

test('opClients:setGrants carries records and inbox from the desktop', (t) => {
  const f = ipc(t, 'desktop');
  const made = f.call('opClients:create', { label: 'assistant' });
  const out = f.call('opClients:setGrants', made.id, [], { records: ['avh'], inbox: true });
  assert.deepStrictEqual([out.ok, out.client.records, out.client.inbox], [true, ['avh'], true]);
});

function fakeTimers() {
  const t = { started: [], cleared: [], fns: [] };
  t.setIntervalFn = (fn, ms) => { const h = { ms, unref() {} }; t.started.push(h); t.fns.push(fn); return h; };
  t.clearIntervalFn = (h) => { t.cleared.push(h); };
  t.tick = () => { for (const fn of t.fns) fn(); };
  return t;
}

test('a write by another store instance on the same file fires the listeners on the next poll; no timer without a listener', () => {
  const dir = mkTmpRoot('opc-watch-');
  const timers = fakeTimers();
  const node = createOperatorClients({ dir, fs, crypto, now: () => 1, pollMs: 1000, setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn });
  const owner = createOperatorClients({ dir, fs, crypto, now: () => 2 });
  const made = owner.create({ label: 'watched' });
  assert.deepStrictEqual(timers.started, [], 'no listener, no timer');
  let fired = 0;
  const off = node.on(() => { fired += 1; });
  assert.strictEqual(timers.started.length, 1);
  assert.strictEqual(timers.started[0].ms, 1000);
  timers.tick();
  assert.strictEqual(fired, 0, 'an unchanged file does not fire');
  assert.ok(node.identify(made.token));
  owner.revoke(made.id);
  assert.strictEqual(fired, 0, 'nothing fires before the poll');
  timers.tick();
  assert.strictEqual(fired, 1);
  assert.strictEqual(node.identify(made.token), null);
  timers.tick();
  assert.strictEqual(fired, 1, 'one change fires once');
  node.create({ label: 'own write' });
  assert.strictEqual(fired, 2, 'an own write fires at once');
  timers.tick();
  assert.strictEqual(fired, 2, 'and is not fired again by the poll');
  off();
  assert.strictEqual(timers.cleared.length, 1);
  assert.strictEqual(timers.cleared[0], timers.started[0]);
});

test('remove refuses a client that is not revoked and leaves the file as it was', (t) => {
  const { clients, file } = store(t);
  const { id, token } = clients.create({ label: 'live' });
  const before = fs.readFileSync(file, 'utf8');
  assert.deepStrictEqual(clients.remove(id), { ok: false, error: 'revoke the client before removing it' });
  assert.deepStrictEqual(clients.remove('opc-0000000000000000'), { ok: false, error: 'no such client' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.strictEqual(clients.identify(token).id, id);
});

test('remove deletes a revoked row with its grants, keeps the rest, and the token stays dead beside a same-named client', (t) => {
  const { clients, file } = store(t);
  const future = { id: 'opc-00000000000000ff', label: 'later', hash: 'a'.repeat(64), created: 1, revoked: null, grants: [{ team: 'a', verbs: ['future_verb'] }] };
  fs.writeFileSync(file, JSON.stringify({ v: 1, clients: [future] }));
  const old = clients.create({ label: 'phone' });
  clients.setGrants(old.id, [{ team: 'a', verbs: ['board'] }]);
  clients.revoke(old.id);
  assert.deepStrictEqual(clients.remove(old.id), { ok: true });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).clients, [future]);
  const again = clients.create({ label: 'phone' });
  assert.strictEqual(clients.identify(again.token).id, again.id, 'ENTER: the new client authenticates');
  assert.strictEqual(clients.identify(old.token), null);
  assert.strictEqual(clients.allows(old.id, 'a', 'board'), false);
});

test('remove refuses an unparsable or unreadable store and leaves it untouched', (t) => {
  const { clients, file } = store(t);
  const { id } = clients.create({ label: 'x' });
  clients.revoke(id);
  const refusal = { ok: false, error: 'operator-clients.json is unreadable; refusing to overwrite it' };
  const broken = fs.readFileSync(file, 'utf8').slice(0, -4);
  fs.writeFileSync(file, broken);
  assert.deepStrictEqual(clients.remove(id), refusal);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), broken);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepStrictEqual(clients.remove(id), refusal);
  assert.ok(fs.statSync(file).isDirectory());
});
