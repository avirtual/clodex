'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { mk } = require('./lib/session-fixtures');
const { AGENT_NAME_RE } = require('../catalogs');
const { computeRosterFor, isLoopMadeSeat } = require('../relay-protocol');

const RECORDS = {
  lead: { name: 'lead' },
  standing: { name: 'standing' },
  'team-hand-t1': { name: 'team-hand-t1', ephemeral: true, ticketId: 't1' },
  'team-reviewer-1-r1': { name: 'team-reviewer-1-r1', ephemeral: true, reviewFor: 'lead', reviewTicket: 't1' },
  'spawned-kid': { name: 'spawned-kid' },
};

function rig() {
  const sent = [];
  const delivered = [];
  const conn = { dm: (item, cb) => { sent.push(item); cb({ ok: true, delivered: true }); } };
  const m = mk({
    AGENT_NAME_RE,
    getPersistence: () => ({ list: () => Object.values(RECORDS), get: (n) => RECORDS[n] || null }),
    getUiSettings: () => ({ get: () => ({ peers: [{ id: 'p1', label: 'box', url: 'http://box', shareAgents: true }] }) }),
    getPeerManager: () => ({ statuses: () => [{ id: 'p1', label: 'box', online: true, caps: ['dm'] }], get: () => conn }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  m._broadcast = () => {};
  m._teamOf = () => null;
  m._gatedDeliver = (to, from, body) => { delivered.push({ to, from, body }); return { queued: true }; };
  for (const name of Object.keys(RECORDS)) m.sessions.set(name, { name, type: 'claude', agentType: 'claude' });
  return { m, sent, delivered };
}

test('a sharing peer is sent the lead, the standing seat and the spawned seat, not the ticket hand or the reviewer', () => {
  const { m } = rig();
  const local = m.list();
  assert.deepStrictEqual(local.map((s) => [s.name, s.ephemeral]), [
    ['lead', false], ['standing', false], ['team-hand-t1', true], ['team-reviewer-1-r1', true], ['spawned-kid', false],
  ], 'ENTER: the two loop-made seats are in the input');
  assert.deepStrictEqual(computeRosterFor('p1', [], new Set(), local, 'hub', new Set(['p1'])).map((r) => r.name),
    ['lead', 'standing', 'spawned-kid']);
});

test('isLoopMadeSeat reads only ephemeral: true', () => {
  assert.deepStrictEqual(
    [{ ephemeral: true }, { ephemeral: false }, {}, { ephemeral: 'yes' }, null].map(isLoopMadeSeat),
    [true, false, false, false, false]);
});

test('share off still sends nothing', () => {
  const { m } = rig();
  assert.deepStrictEqual(computeRosterFor('p1', [], new Set(), m.list(), 'hub', new Set()), []);
});

test('an unlisted ticket hand dms a peer and the peer\'s reply reaches it', () => {
  const { m, sent, delivered } = rig();
  const roster = computeRosterFor('p1', [], new Set(), m.list(), 'hub', new Set(['p1']));
  assert.ok(!roster.some((r) => r.name === 'team-hand-t1'), 'ENTER: the hand is not in the shared roster');
  const r = m._sendToFederatedTarget('team-hand-t1', 'worker@box', 'ping', false, {});
  assert.strictEqual(r.queued, true);
  assert.deepStrictEqual(sent.map((s) => [s.to, s.from, s.body]), [['worker', 'team-hand-t1', 'ping']]);
  m._deliverClaimedDms('p1', [{ from: 'worker', to: 'team-hand-t1', body: 'pong' }]);
  assert.deepStrictEqual(delivered, [{ to: 'team-hand-t1', from: 'worker@box', body: 'pong' }]);
});
