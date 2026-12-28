'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createSessionManager } = require('../session-manager');
const { QuotaStore } = require('../wire/quota');

const P = 'anthropic-ratelimit-unified-';

function host() {
  const records = {
    'seat-blue': { name: 'seat-blue', type: 'claude', env: { CLAUDE_CONFIG_DIR: '/acct/blue' } },
    'seat-plain': { name: 'seat-plain', type: 'claude', env: {} },
  };
  const SessionManager = createSessionManager({
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => Object.values(records), get: (n) => records[n] || null }),
    countPending: () => 0,
    getAccounts: () => ({ labelFor: (dir) => (dir === '/acct/blue' ? 'blue' : null) }),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  });
  const m = new SessionManager();
  m._broadcast = () => {};
  m._shadowLog = (e) => { throw new Error(`unexpected shadow log: ${JSON.stringify(e)}`); };
  m.accountShadow = () => ({ observe: () => {} });
  const add = (name, more = {}) => m.sessions.set(name, { name, agentType: 'claude', ...more });
  add('seat-blue');
  add('seat-plain');
  const store = new QuotaStore();
  const reply = (agent, org, used) => m._noteQuotaResponse(store, {
    agent,
    status: 200,
    headers: { 'anthropic-organization-id': org, [`${P}status`]: 'allowed', [`${P}5h-utilization`]: String(used), [`${P}5h-reset`]: '4000000000' },
  });
  const rows = () => Object.fromEntries(store.snapshotAll().map((r) => [r.account, r.windows['5h'].utilization]));
  return { m, records, add, reply, rows };
}

test('the reply of a probe of a registered account is stored under that account', () => {
  const h = host();
  h.reply('seat-plain', 'org-one', 0.11);
  h.add('seat-blue-probe', { clone: 'seat-blue' });
  h.reply('seat-blue-probe', 'org-two', 0.62);
  assert.deepStrictEqual(h.rows(), { default: 0.11, blue: 0.62 });
  assert.deepStrictEqual(h.m._quotaSeats('blue').map((s) => s.name), ['seat-blue', 'seat-blue-probe']);
  assert.deepStrictEqual(h.m._quotaSeats('default').map((s) => s.name), ['seat-plain']);
});

test('the reply of a probe of a default login seat is stored under default', () => {
  const h = host();
  h.add('seat-plain-probe', { clone: 'seat-plain' });
  h.reply('seat-plain-probe', 'org-one', 0.33);
  assert.deepStrictEqual(h.rows(), { default: 0.33 });
});

test('a probe whose parent is gone answers default without throwing', () => {
  const h = host();
  delete h.records['seat-blue'];
  h.m.sessions.delete('seat-blue');
  h.add('seat-blue-probe', { clone: 'seat-blue' });
  assert.strictEqual(h.m.accountFor('seat-blue-probe'), 'default');
  h.reply('seat-blue-probe', 'org-one', 0.4);
  assert.deepStrictEqual(h.rows(), { default: 0.4 });
});

test('list() carries the parent account on a probe row and on its parent row', () => {
  const h = host();
  h.add('seat-blue-probe', { clone: 'seat-blue' });
  const rows = Object.fromEntries(h.m.list().map((r) => [r.name, r.account]));
  assert.deepStrictEqual([rows['seat-blue'], rows['seat-blue-probe']], ['blue', 'blue']);
});
