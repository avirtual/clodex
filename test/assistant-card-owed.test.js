'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const records = require('../scripts/clodex-records.js');
const card = require('../operator-assistant-card.js');
const context = require('../operator-assistant-context.js');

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

test('a small scope\'s head holds every record whole, open first, and a slug head starts from its slug', () => {
  const all = context.head('owed', { records, root });
  assert.deepStrictEqual([all.tier, all.whole, all.listed], ['all', ['owed-20261204-dddd', 'owed-20261203-cccc', 'owed-20261202-bbbb', 'owed-20261201-aaaa'], []]);
  assert.ok(all.text.endsWith('\nLoaded whole above: every record of owed (4 of 4). Records written later are named in the dispatch context; read them with mcp__clodex__records. The newest record here is from 2026-12-04 10:00Z.\n'));
  const slug = context.head('owed', { records, root, topic: 'ladder' });
  assert.deepStrictEqual(slug.whole, ['owed-20261203-cccc', 'owed-20261202-bbbb', 'owed-20261201-aaaa', 'owed-20261204-dddd']);
  assert.ok(slug.text.startsWith('=== cards/owed/ladder.md\n# owed/ladder\n'));
  assert.ok(slug.text.endsWith('\nThis thread is about owed/ladder: its head starts from the 3 records whose topics name ladder; the host-selected records and mcp__clodex__records reach the whole scope owed. Loaded whole above: every record of owed (4 of 4). Records written later are named in the dispatch context; read them with mcp__clodex__records. The newest record here is from 2026-12-04 10:00Z.\n'));
  assert.notStrictEqual(slug.key, all.key);
});
