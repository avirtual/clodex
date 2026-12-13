'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { readRecord, buildIndex, formatCheck } = require('../scripts/clodex-records.js');
const { FIXTURE } = require('./lib/records-fixture');

function rec({ id, kind = 'decision', taken_by = 'self', supersedes = [], depends_on = [], clauses = ['statement: It is so.'] }) {
  const d = id.split('-')[1];
  const lines = [
    `id: ${id}`, 'scope: avh', 'node: murmur', 'writer: avh-lead',
    `recorded_at: ${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T09:00:00Z`,
    `kind: ${kind}`, 'topics: ride-xp', `taken_by: ${taken_by}`,
  ];
  if (kind === 'commitment') lines.push('owner: avh-lead', 'due: 2026-12-31T00:00:00Z');
  for (const s of supersedes) lines.push(`supersedes: ${s}`);
  for (const dep of depends_on) lines.push(`depends_on: ${dep}`);
  lines.push('', ...clauses.map((c, i) => `c${i + 1} ${c}`));
  const r = readRecord(`${lines.join('\n')}\n`);
  assert.strictEqual(r.ok, true, `${id}: ${JSON.stringify(r)}`);
  return r.record;
}

const fixtureRecords = () => Object.values(FIXTURE).map((t) => readRecord(t).record);

function permutations(xs) {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

const row = (clause, type, quoted, state, by_records = []) => ({ clause, record: clause.split('#')[0], type, quoted, state, by_records });
const stateOf = (index, clause) => index.rows.find((r) => r.clause === clause);

test('the 4.5 fixture: p7ma#c1 and h4tn#c4 superseded by k3fq, every sibling clause live', () => {
  assert.deepStrictEqual(buildIndex(fixtureRecords()), {
    rows: [
      row('avh-20261201-p7ma#c1', 'statement', false, 'superseded', ['avh-20261212-k3fq']),
      row('avh-20261209-h4tn#c1', 'statement', true, 'live'),
      row('avh-20261209-h4tn#c2', 'reason', false, 'live'),
      row('avh-20261209-h4tn#c3', 'statement', false, 'live'),
      row('avh-20261209-h4tn#c4', 'rejected', false, 'superseded', ['avh-20261212-k3fq']),
      row('avh-20261212-k3fq#c1', 'statement', true, 'live'),
      row('avh-20261212-k3fq#c2', 'statement', false, 'live'),
      row('avh-20261212-k3fq#c3', 'unknown', false, 'live'),
    ],
    issues: [],
  });
});

test('the 4.5 fixture gives one index in all six input orders', () => {
  const orders = permutations(fixtureRecords());
  assert.strictEqual(orders.length, 6);
  const first = buildIndex(orders[0]);
  for (const o of orders) assert.deepStrictEqual(buildIndex(o), first, o.map((r) => r.id).join(' '));
});

const CMT = () => rec({ id: 'avh-20261210-cmt1', kind: 'commitment', clauses: ['statement: Ship the cap by Friday.'] });

test('fulfils from one record and drops from another leave the commitment unresolved, whichever id is smaller', () => {
  const a = buildIndex([CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 c1 fulfils'] }), rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261210-cmt1 c1 drops'] })]);
  const b = buildIndex([CMT(), rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261210-cmt1 c1 fulfils'] }), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 c1 drops'] })]);
  const rows = [
    row('avh-20261210-cmt1#c1', 'statement', false, 'unresolved', ['avh-20261211-aaaa', 'avh-20261211-bbbb']),
    row('avh-20261211-aaaa#c1', 'statement', false, 'unresolved'),
    row('avh-20261211-bbbb#c1', 'statement', false, 'unresolved'),
  ];
  assert.deepStrictEqual(a, { rows, issues: [{ code: 'unresolved', clause: 'avh-20261210-cmt1#c1', positions: [{ record: 'avh-20261211-aaaa', how: 'fulfils' }, { record: 'avh-20261211-bbbb', how: 'drops' }] }] });
  assert.deepStrictEqual(b, { rows, issues: [{ code: 'unresolved', clause: 'avh-20261210-cmt1#c1', positions: [{ record: 'avh-20261211-aaaa', how: 'drops' }, { record: 'avh-20261211-bbbb', how: 'fulfils' }] }] });
});

const FORKERS = () => [CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 c1 fulfils'] }), rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261210-cmt1 c1 drops'] })];

test('a record that supersedes both forkers but names no outcome leaves the fork, with resolver-states-no-outcome', () => {
  const z = rec({ id: 'avh-20261212-zzzz', supersedes: ['avh-20261211-aaaa all replaces', 'avh-20261211-bbbb all replaces'] });
  const index = buildIndex([...FORKERS(), z]);
  assert.deepStrictEqual(stateOf(index, 'avh-20261210-cmt1#c1'), row('avh-20261210-cmt1#c1', 'statement', false, 'unresolved', ['avh-20261211-aaaa', 'avh-20261211-bbbb']));
  assert.deepStrictEqual(stateOf(index, 'avh-20261211-aaaa#c1').state, 'superseded');
  assert.deepStrictEqual(index.issues, [
    { code: 'unresolved', clause: 'avh-20261210-cmt1#c1', positions: [{ record: 'avh-20261211-aaaa', how: 'fulfils' }, { record: 'avh-20261211-bbbb', how: 'drops' }] },
    { code: 'resolver-states-no-outcome', clause: 'avh-20261210-cmt1#c1', resolver: 'avh-20261212-zzzz' },
  ]);
});

test('the same resolver with its own drops edge gives dropped by that record alone', () => {
  const z = rec({ id: 'avh-20261212-zzzz', supersedes: ['avh-20261211-aaaa all replaces', 'avh-20261211-bbbb all replaces', 'avh-20261210-cmt1 c1 drops'] });
  const index = buildIndex([...FORKERS(), z]);
  assert.deepStrictEqual(stateOf(index, 'avh-20261210-cmt1#c1'), row('avh-20261210-cmt1#c1', 'statement', false, 'dropped', ['avh-20261212-zzzz']));
  assert.deepStrictEqual(index.issues, []);
});

test('two fulfils give fulfilled with both ids listed', () => {
  const index = buildIndex([CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 all fulfils'] }), rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261210-cmt1 c1 fulfils'] })]);
  assert.deepStrictEqual(stateOf(index, 'avh-20261210-cmt1#c1'), row('avh-20261210-cmt1#c1', 'statement', false, 'fulfilled', ['avh-20261211-aaaa', 'avh-20261211-bbbb']));
  assert.deepStrictEqual(index.issues, []);
});

test('each how gives its state', () => {
  const table = [
    ['replaces', 'superseded'], ['reverses', 'superseded'], ['narrows', 'superseded'], ['answers', 'answered'],
    ['fulfils', 'fulfilled'], ['drops', 'dropped'], ['withdraws', 'withdrawn'],
  ];
  for (const [how, state] of table) {
    const index = buildIndex([CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: [`avh-20261210-cmt1 c1 ${how}`] })]);
    assert.strictEqual(stateOf(index, 'avh-20261210-cmt1#c1').state, state, how);
  }
});

test('a supersession naming a record not held is pending, and its edges are not applied', () => {
  const index = buildIndex([CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 c1 drops', 'avh-20261101-gone all replaces'], depends_on: ['avh-20261102-lost'] })]);
  assert.deepStrictEqual(index, {
    rows: [
      row('avh-20261210-cmt1#c1', 'statement', false, 'live'),
      row('avh-20261211-aaaa#c1', 'statement', false, 'pending'),
    ],
    issues: [{ code: 'pending', record: 'avh-20261211-aaaa', missing: ['avh-20261101-gone', 'avh-20261102-lost'] }],
  });
});

test('two records each superseding the other are a cycle and both are unresolved', () => {
  const index = buildIndex([rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261211-bbbb all replaces'] }), rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261211-aaaa all replaces'] })]);
  assert.deepStrictEqual(index, {
    rows: [
      row('avh-20261211-aaaa#c1', 'statement', false, 'unresolved', ['avh-20261211-bbbb']),
      row('avh-20261211-bbbb#c1', 'statement', false, 'unresolved', ['avh-20261211-aaaa']),
    ],
    issues: [{ code: 'cycle', records: ['avh-20261211-aaaa', 'avh-20261211-bbbb'] }],
  });
});

test('three records superseding each other in a loop are one cycle and all three are unresolved', () => {
  const records = [
    rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261211-bbbb all replaces'] }),
    rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261211-cccc all replaces'] }),
    rec({ id: 'avh-20261211-cccc', supersedes: ['avh-20261211-aaaa all replaces'] }),
  ];
  const index = buildIndex(records);
  assert.deepStrictEqual(index, {
    rows: [
      row('avh-20261211-aaaa#c1', 'statement', false, 'unresolved', ['avh-20261211-bbbb', 'avh-20261211-cccc']),
      row('avh-20261211-bbbb#c1', 'statement', false, 'unresolved', ['avh-20261211-aaaa', 'avh-20261211-cccc']),
      row('avh-20261211-cccc#c1', 'statement', false, 'unresolved', ['avh-20261211-aaaa', 'avh-20261211-bbbb']),
    ],
    issues: [{ code: 'cycle', records: ['avh-20261211-aaaa', 'avh-20261211-bbbb', 'avh-20261211-cccc'] }],
  });
  const text = formatCheck({ records: records.map((record) => ({ record, file: `avh/records/${record.id}.md`, text: '' })), rejected: [] }, index, null);
  assert.ok(text.includes('  cycle avh-20261211-aaaa, avh-20261211-bbbb and avh-20261211-cccc supersede each other in a loop\n'), text);
});

test('a chain that does not close is no cycle', () => {
  const index = buildIndex([
    rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261211-bbbb all replaces'] }),
    rec({ id: 'avh-20261211-bbbb', supersedes: ['avh-20261211-cccc all replaces'] }),
    rec({ id: 'avh-20261211-cccc' }),
  ]);
  assert.deepStrictEqual(index.issues, []);
  assert.deepStrictEqual(index.rows.map((r) => r.state), ['live', 'superseded', 'superseded']);
});

test('an edge onto a clause the target does not have is reported and not applied', () => {
  const index = buildIndex([CMT(), rec({ id: 'avh-20261211-aaaa', supersedes: ['avh-20261210-cmt1 c9 drops'] })]);
  assert.strictEqual(stateOf(index, 'avh-20261210-cmt1#c1').state, 'live');
  assert.deepStrictEqual(index.issues, [{ code: 'missing-clause', record: 'avh-20261211-aaaa', edge: 'e1', target: 'avh-20261210-cmt1#c9' }]);
});
