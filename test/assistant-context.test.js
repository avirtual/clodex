'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const card = require('../operator-assistant-card.js');
const context = require('../operator-assistant-context.js');

const root = path.join(__dirname, 'fixtures', 'assistant-records');
const now = new Date('2026-12-14T09:12:44.102Z');
const opts = { records, root, now };

const AVH_CARD = `=== cards/avh.md
# avh
Derived by code from 6 records at 2026-12-14T09:12Z. Not authoritative: a record wins over this card.

## ride-xp
- Ride XP is paid per 500 m of ground the horse has not covered that day. [avh-20261209-h4tn c1]
- (unresolved) Send the ladder numbers. [avh-20261210-q9zx c1]
- A horse earns ride XP for at most 2 hours of riding a day. [avh-20261212-k3fq c1]
- (unresolved) The ladder numbers were sent. [avh-20261213-a1b2 c1]
- (unresolved) The ladder is no longer needed. [avh-20261213-c3d4 c1]

## Owed
- commitment avh-20261210-q9zx: Send the ladder numbers. Owner avh-lead, due 2026-12-15T00:00:00Z.

## Terms
- ride xp = experience a horse earns while it is ridden [avh-20261212-k3fq]

## Unknown
- Whether the 2 hours are moving time or time in the world. [avh-20261212-k3fq c2]

## Not settled
- unresolved: avh-20261213-a1b2, avh-20261213-c3d4

Closed and not listed: 6 clauses in 2 records. Rejected files: 1.
`;

const HEADER = '[Dispatch context from the host, for this turn only: it will not be in your history. Now: 2026-12-14 09:12Z.]\n';
const ALL_SENTENCE = 'Attached: every record of avh (6 of 6).';
const PARTIAL_SENTENCE = 'Attached: 5 of 6 records, every record with an open clause and none of the 1 record superseded in full; 1 older record is not loaded and can be read with mcp__clodex__records.';
const NONE_SENTENCE = 'No record of avh is loaded for this dispatch: records exist and are not loaded, 6 of 6, as they do not fit. An answer that rests on them must say they are not loaded here, never that nothing was decided.';

test('the card of the fixture scope is the literal card', () => {
  const built = card.build('avh', opts);
  assert.strictEqual(built.text, AVH_CARD);
  assert.deepStrictEqual(built.counts, { records: 6, open: 7, closed: 6, closedRecords: 2, rejected: 1, issues: 1 });
});

test('a superseded clause is left out while an open clause of the same record is listed', () => {
  const { text } = card.build('avh', opts);
  assert.ok(text.includes('- Ride XP is paid per 500 m of ground the horse has not covered that day. [avh-20261209-h4tn c1]'));
  assert.ok(!text.includes('Each 500 m pays a flat 300 XP.'));
  assert.ok(!text.includes('avh-20261209-h4tn c2'));
});

test('a scope that does not exist gets the no-card-yet text', () => {
  assert.strictEqual(card.build('nothing', opts).text, '=== cards/nothing.md\n# nothing: no card yet\n\nNo records have been written in this scope yet. Anything asked here is not recorded.\n');
  assert.strictEqual(card.build('clodex', opts).text, '=== cards/clodex.md\n# clodex: no card yet\n\nNo records have been written in this scope yet. Anything asked here is not recorded.\n');
});

test('a scope whose records dir holds no record file gets the no-card-yet text', () => {
  const empty = mkTmpRoot('assistant-card-');
  try {
    fs.mkdirSync(path.join(empty, 'quiet', 'records'), { recursive: true });
    fs.writeFileSync(path.join(empty, 'quiet', 'records', 'notes.txt'), 'x\n');
    assert.strictEqual(card.build('quiet', { ...opts, root: empty }).text, '=== cards/quiet.md\n# quiet: no card yet\n\nNo records have been written in this scope yet. Anything asked here is not recorded.\n');
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the card sha ignores the derived-at line and follows the rest', () => {
  const a = card.build('avh', opts);
  const b = card.build('avh', { ...opts, now: new Date('2026-12-15T03:00:00Z') });
  assert.notStrictEqual(a.text, b.text);
  assert.strictEqual(a.sha, b.sha);
  assert.notStrictEqual(a.sha, card.build('cameras', opts).sha);
});

test('tier all attaches every record whole in id order', () => {
  const c = context.build('avh', { ...opts, maxBytes: 100000 });
  assert.strictEqual(c.tier, 'all');
  assert.deepStrictEqual(c.attached, ['avh-20261201-p7ma', 'avh-20261209-h4tn', 'avh-20261210-q9zx', 'avh-20261212-k3fq', 'avh-20261213-a1b2', 'avh-20261213-c3d4']);
  assert.ok(c.text.startsWith(`${HEADER}\n${ALL_SENTENCE}\n\n=== records/avh-20261201-p7ma.md, dated 2026-12-01 10:00Z\nid: avh-20261201-p7ma\n`));
  assert.ok(c.text.endsWith('=== records/avh-20261213-c3d4.md, dated 2026-12-13 08:30Z\nid: avh-20261213-c3d4\nscope: avh\nnode: murmur\nwriter: avh-lead\nrecorded_at: 2026-12-13T08:30:00Z\nkind: decision\ntopics: ride-xp\ntaken_by: self\nsupersedes: avh-20261210-q9zx c1 drops\n\nc1 statement: The ladder is no longer needed.\nrecorded 2026-12-13 08:30Z, not checked now\n'));
  assert.strictEqual(c.bytes, 2782);
});

test('tier partial drops the settled record and says what is not loaded', () => {
  const c = context.build('avh', { ...opts, maxBytes: 2520 });
  assert.strictEqual(c.tier, 'partial');
  assert.deepStrictEqual(c.attached, ['avh-20261209-h4tn', 'avh-20261210-q9zx', 'avh-20261212-k3fq', 'avh-20261213-a1b2', 'avh-20261213-c3d4']);
  assert.ok(c.text.startsWith(`${HEADER}\n${PARTIAL_SENTENCE}\n\n=== records/avh-20261209-h4tn.md, dated 2026-12-09 20:35Z\n`));
  assert.ok(!c.text.includes('=== records/avh-20261201-p7ma.md'));
  assert.strictEqual(c.bytes, 2319);
});

test('tier none attaches no record and says they exist', () => {
  const c = context.build('avh', { ...opts, maxBytes: 10 });
  assert.strictEqual(c.tier, 'none');
  assert.deepStrictEqual(c.attached, []);
  assert.strictEqual(c.text, `${HEADER}\n${NONE_SENTENCE}\n`);
});

test('the partial and none texts say not loaded and never not recorded', () => {
  for (const s of [PARTIAL_SENTENCE, NONE_SENTENCE]) {
    assert.ok(s.includes('not loaded'));
    assert.ok(!s.includes('not recorded'));
  }
  for (const maxBytes of [2300, 10]) {
    const { text } = context.build('avh', { ...opts, maxBytes });
    assert.ok(text.includes('not loaded'));
    assert.ok(!text.includes('not recorded'));
  }
});

test('the default bound is 32768 bytes', () => {
  assert.strictEqual(context.DEFAULT_MAX_BYTES, 32768);
  assert.strictEqual(context.build('avh', opts).tier, 'all');
});

test('a fan-out note follows the header when siblings are named', () => {
  const one = context.build('avh', { ...opts, siblings: ['cameras'], maxBytes: 10 });
  assert.strictEqual(one.text, `${HEADER}\nThis message was sent to the topics avh and cameras. Answer the part that concerns avh. The cameras thread answers its own part; do not answer for it.\n\n${NONE_SENTENCE}\n`);
  const two = context.build('avh', { ...opts, siblings: ['cameras', 'clodex'], maxBytes: 10 });
  assert.ok(two.text.includes('This message was sent to the topics avh, cameras and clodex. Answer the part that concerns avh. The cameras and clodex threads answer their own parts; do not answer for them.\n'));
});

test('a scope with no records gets the stage 2 sentence', () => {
  const c = context.build('nothing', opts);
  assert.deepStrictEqual(c, { text: `${HEADER}\nNo records were attached to this dispatch.\n`, attached: [], bytes: 154, tier: 'all' });
});

test('a whole record shows on its first line the date it happened: at when present, else recorded_at', () => {
  const { writeScope, text } = require('./lib/records-fixture');
  const tmp = mkTmpRoot('assistant-dated-');
  const base = (id, extra) => text([`id: ${id}`, 'scope: dated', 'node: murmur', 'writer: dated-lead', 'recorded_at: 2026-12-13T03:10:44Z', 'kind: outcome', 'topics: core', 'taken_by: self', ...extra, '', 'c1 statement: The release went out.']);
  writeScope(tmp, 'dated', { 'dated-20261213-at01': base('dated-20261213-at01', ['at: 2026-12-12T21:45:00Z']), 'dated-20261213-rec1': base('dated-20261213-rec1', []) });
  const h = context.head('dated', { records, root: tmp });
  assert.ok(h.text.includes('\n=== records/dated-20261213-at01.md, dated 2026-12-12 21:45Z\nid: dated-20261213-at01\n'), h.text);
  assert.ok(h.text.includes('\n=== records/dated-20261213-rec1.md, dated 2026-12-13 03:10Z\nid: dated-20261213-rec1\n'), h.text);
  assert.deepStrictEqual([...context.wholeIn([{ content: h.text }])].sort(), ['dated-20261213-at01', 'dated-20261213-rec1']);
  assert.ok(h.text.endsWith('read them with mcp__clodex__records. The newest record here is from 2026-12-13 03:10Z.\n'), h.text);
});

test('the head holds no clock: two builds at different times are byte-identical, and the time is in the turn context only', () => {
  const a = context.head('avh', { records, root });
  const b = context.head('avh', { records, root });
  assert.strictEqual(a.text, b.text);
  assert.ok(a.text.endsWith(' The newest record here is from 2026-12-13 08:30Z.\n'), a.text);
  const t1 = context.turnContext('avh', { now: new Date('2026-12-13T17:30:00Z'), newest: '2026-12-13T08:30:00Z' });
  const t2 = context.turnContext('avh', { now: new Date('2026-12-16T09:00:00Z'), newest: '2026-12-13T08:30:00Z' });
  assert.ok(!a.text.includes('2026-12-16') && !a.text.includes('Now:'));
  assert.strictEqual(t1, '[Dispatch context from the host, for this turn only: it will not be in your history. Now: 2026-12-13 17:30Z.]\n\nThe newest record of avh is 9 hours old (recorded 2026-12-13 08:30Z).\n');
  assert.strictEqual(t2, '[Dispatch context from the host, for this turn only: it will not be in your history. Now: 2026-12-16 09:00Z.]\n\nThe newest record of avh is 3 days old (recorded 2026-12-13 08:30Z).\n');
});
