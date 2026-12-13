'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const records = require('../scripts/clodex-records.js');
const card = require('../plugins/operator-assistant/card.js');
const context = require('../plugins/operator-assistant/context.js');

const root = path.join(__dirname, 'fixtures', 'assistant-records');
const opts = { records, root, now: new Date('2026-12-14T09:12:44.102Z') };

const OWED_CARD = `=== cards/owed.md
# owed
Derived by code from 4 records at 2026-12-14T09:12Z. Not authoritative: a record wins over this card.

## ladder
- Ship the ladder table. [owed-20261201-aaaa c1]
- The band limits were sent. [owed-20261203-cccc c1]

## runners
- Which runner should drop to one slot. [owed-20261204-dddd c1]

## Owed
- commitment owed-20261201-aaaa: Ship the ladder table. Owner owed-lead, due 2026-12-20T00:00:00Z.
- question owed-20261204-dddd: Which runner should drop to one slot. Owner operator, no due date.

## Unknown
- The source gives no due time; the due field is a placeholder the record format requires. [owed-20261204-dddd c2]

Closed and not listed: 1 clauses in 1 records. Rejected files: 0.
`;

test('a commitment whose statement is fulfilled is not owed although its reason clause is live', () => {
  const loaded = records.loadScope(root, 'owed');
  const { rows } = records.buildIndex(loaded.records.map((e) => e.record));
  const states = rows.filter((r) => r.record === 'owed-20261202-bbbb').map((r) => [r.clause, r.type, r.state]);
  assert.deepStrictEqual(states, [['owed-20261202-bbbb#c1', 'statement', 'fulfilled'], ['owed-20261202-bbbb#c2', 'reason', 'live']]);
  const { text } = card.build('owed', opts);
  assert.ok(text.includes('- commitment owed-20261201-aaaa: Ship the ladder table. Owner owed-lead, due 2026-12-20T00:00:00Z.\n'));
  assert.ok(!text.includes('commitment owed-20261202-bbbb'));
  assert.strictEqual(text, OWED_CARD);
});

test('an item whose due field is a placeholder is owed with no date', () => {
  const { text } = card.build('owed', opts);
  assert.ok(text.includes('- question owed-20261204-dddd: Which runner should drop to one slot. Owner operator, no due date.\n'));
  assert.ok(!text.includes('due 2026-12-31T00:00:00Z'));
});

test('a card narrowed to one topic slug lists only its records', () => {
  assert.strictEqual(card.build('owed', { ...opts, topic: 'runners' }).text, `=== cards/owed/runners.md
# owed/runners
Derived by code from 1 records at 2026-12-14T09:12Z. Not authoritative: a record wins over this card.

## runners
- Which runner should drop to one slot. [owed-20261204-dddd c1]

## Owed
- question owed-20261204-dddd: Which runner should drop to one slot. Owner operator, no due date.

## Unknown
- The source gives no due time; the due field is a placeholder the record format requires. [owed-20261204-dddd c2]

Closed and not listed: 0 clauses in 0 records. Rejected files: 0.
`);
});

test('the seed records take the tiers against their cap and name the other topics of a slug', () => {
  const all = context.seedRecords('owed', { records, root });
  assert.deepStrictEqual([all.tier, all.attached], ['all', ['owed-20261201-aaaa', 'owed-20261202-bbbb', 'owed-20261203-cccc', 'owed-20261204-dddd']]);
  assert.strictEqual(all.sentence, 'Attached: every record of owed (4 of 4).\n');
  const avhAll = context.seedRecords('avh', { records, root });
  assert.strictEqual(avhAll.attached.length, 6);
  const open = context.seedRecords('avh', { records, root, maxBytes: avhAll.bytes - 1 });
  assert.deepStrictEqual([open.tier, open.attached], ['open', ['avh-20261209-h4tn', 'avh-20261210-q9zx', 'avh-20261212-k3fq', 'avh-20261213-a1b2', 'avh-20261213-c3d4']]);
  const none = context.seedRecords('owed', { records, root, maxBytes: 10 });
  assert.deepStrictEqual([none.tier, none.attached, none.text], ['none', [], '']);
  const slug = context.seedRecords('owed', { records, root, topic: 'ladder' });
  assert.ok(slug.text.startsWith('This thread holds only the records of owed whose topics name ladder (3 of 4). The scope\'s other topics exist and are not loaded in this thread: runners (1).\n\n=== records/owed-20261201-aaaa.md\n'));
  assert.strictEqual(slug.sentence, 'Attached: every record of owed/ladder (3 of 3).\n');
  assert.notStrictEqual(slug.key, all.key);
});
