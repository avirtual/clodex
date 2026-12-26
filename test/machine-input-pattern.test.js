'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { SYSTEM_SENDERS, HUMAN_WORD_SENDERS, MACHINE_INPUT_RE } = require('../system-senders');
const { AGENT_NAME_RE } = require('../catalogs');
const { mk } = require('./lib/session-fixtures');

const compiled = () => {
  assert.strictEqual(typeof MACHINE_INPUT_RE, 'string', 'system-senders.js exports MACHINE_INPUT_RE as a string');
  return new RegExp('^(?:' + MACHINE_INPUT_RE + ')');
};

const ROWS = [
  ['[agent:from ticket-loop] [ticket t1 MERGED] x', true],
  ['[agent:from team] roster', true],
  ['[agent:from reminder] [a1 in 15m] x', true],
  ['[agent:from monitor] [m1 x] done', true],
  ['[agent:from scratch] x', true],
  ['[agent:from worker] hello', true],
  ['[agent:from worker@lab] hello', true],
  ['[agent:from username] hello', true],
  ['[agent:from peer] hello', true],
  ['[agent:from worker] Message (3161 bytes) attached: @/x/y.txt', true],
  ['[agent:exec] clodex-run-tests: started (run #1)', true],
  ['[agent:task] ticket t1 created', true],
  ['[agent:dm] NOT delivered: no agent named x', true],
  ['[agent:from user] hello', false],
  ['[agent:from user] (via web) hello', false],
  ['[agent:from user@lab] hello', false],
  ['[agent:from operator-assistant] (ref a1) hello', false],
  ['hello', false],
  ['Continue from your handoff: @/x/y.md', false],
  ['[terminal] ls', false],
  ['[ctl local exit 0]', false],
  ['[clodex] the 900 B of prose you wrote after your last intent were removed', false],
  ['[dms] historical, read-only: 2 of 2 matching', false],
  ['[ticket t1] tasks/x', false],
  ['WORK IN: /x/y (git worktree, branch b)', false],
  ['You are a probe clone of worker.', false],
  ['[Your previous response had no visible output. Please continue and produce a user-visible response.]', false],
];

test('the machine input pattern matches what Clodex wrote and nothing a human said', () => {
  assert.ok(ROWS.some(([, m]) => m), 'the table has rows that must match');
  assert.ok(ROWS.some(([, m]) => !m), 'the table has rows that must not match');
  const re = compiled();
  for (const [text, expected] of ROWS) assert.strictEqual(re.test(text), expected, text);
});

const SENDER_KIND = {
  reminder: 'machine',
  reboot: 'machine',
  'ticket-loop': 'machine',
  'ticket-watchdog': 'machine',
  monitor: 'machine',
  memory: 'machine',
  exec: 'machine',
  terminal: 'machine',
  team: 'machine',
  'clodex-team': 'machine',
  wirescope: 'machine',
  'deploy-fix': 'machine',
  permission: 'machine',
  'operator-assistant': 'human',
  clodex: 'machine',
  user: 'human',
};

test('every system sender is classified, and the pattern agrees with the classification', () => {
  for (const name of new Set([...SYSTEM_SENDERS, ...Object.keys(SENDER_KIND)])) {
    assert.ok(SYSTEM_SENDERS.has(name) && Object.hasOwn(SENDER_KIND, name), `classify the new sender ${name}`);
  }
  const re = compiled();
  for (const [name, kind] of Object.entries(SENDER_KIND)) {
    assert.ok(kind === 'human' || kind === 'machine', `classify the new sender ${name}`);
    assert.strictEqual(re.test(`[agent:from ${name}] x`), kind === 'machine', name);
  }
  const human = Object.keys(SENDER_KIND).filter((n) => SENDER_KIND[n] === 'human');
  assert.deepStrictEqual([...HUMAN_WORD_SENDERS].sort(), human.sort());
});

test('the head line the delivery path builds is read the same way', () => {
  const got = [];
  const m = mk({ AGENT_NAME_RE, getPersistence: () => ({ list: () => [], get: () => null }) });
  m.sessions.set('b', { name: 'b', agentType: 'claude' });
  m._maybeParkDelivery = () => false;
  m._injectText = (_s, text) => { got.push(text); };
  m._deliverMessage('b', 'user', 'hi', 'dm');
  m._deliverMessage('b', 'ticket-loop', 'hi', 'dm');
  assert.strictEqual(got.length, 2);
  const re = compiled();
  assert.deepStrictEqual(got.map((t) => [t.startsWith('[agent:from '), re.test(t)]), [[true, false], [true, true]]);
});
