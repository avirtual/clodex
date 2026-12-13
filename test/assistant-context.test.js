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
const PARTIAL_SENTENCE = 'Attached: 5 of 6 records, every record with an open clause and none of the 1 record superseded in full; 1 older record is not loaded and can be read with the records tool.';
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
  assert.ok(c.text.startsWith(`${HEADER}\n${ALL_SENTENCE}\n\n=== records/avh-20261201-p7ma.md\nid: avh-20261201-p7ma\n`));
  assert.ok(c.text.endsWith('=== records/avh-20261213-c3d4.md\nid: avh-20261213-c3d4\nscope: avh\nnode: murmur\nwriter: avh-lead\nrecorded_at: 2026-12-13T08:30:00Z\nkind: decision\ntopics: ride-xp\ntaken_by: self\nsupersedes: avh-20261210-q9zx c1 drops\n\nc1 statement: The ladder is no longer needed.\n'));
  assert.strictEqual(c.bytes, 2368);
});

test('tier partial drops the settled record and says what is not loaded', () => {
  const c = context.build('avh', { ...opts, maxBytes: 2300 });
  assert.strictEqual(c.tier, 'partial');
  assert.deepStrictEqual(c.attached, ['avh-20261209-h4tn', 'avh-20261210-q9zx', 'avh-20261212-k3fq', 'avh-20261213-a1b2', 'avh-20261213-c3d4']);
  assert.ok(c.text.startsWith(`${HEADER}\n${PARTIAL_SENTENCE}\n\n=== records/avh-20261209-h4tn.md\n`));
  assert.ok(!c.text.includes('=== records/avh-20261201-p7ma.md'));
  assert.strictEqual(c.bytes, 1970);
});

function fillScope() {
  const dir = mkTmpRoot('assistant-context-fill-');
  fs.mkdirSync(path.join(dir, 'fill', 'records'), { recursive: true });
  const rec = (day, sfx, sup) => {
    const id = `fill-202612${day}-${sfx}`;
    const head = [`id: ${id}`, 'scope: fill', 'node: murmur', 'writer: fill-lead', `recorded_at: 2026-12-${day}T10:00:00Z`, 'kind: decision', 'topics: ladder', 'taken_by: self'];
    if (sup) head.push(`supersedes: ${sup}`);
    fs.writeFileSync(path.join(dir, 'fill', 'records', `${id}.md`), `${[...head, '', `c1 statement: The ladder has step ${sfx}.`].join('\n')}\n`);
  };
  rec('01', 'aaaa');
  rec('02', 'bbbb', 'fill-20261201-aaaa c1 drops');
  rec('03', 'cccc');
  rec('04', 'dddd', 'fill-20261203-cccc c1 drops');
  rec('05', 'eeee');
  rec('06', 'ffff', 'fill-20261205-eeee all replaces');
  rec('07', 'gggg');
  rec('08', 'hhhh', 'fill-20261207-gggg c1 drops');
  return dir;
}

test('a partial fill takes every open record, then the newest closed, and a record superseded in full last', () => {
  const dir = fillScope();
  const whole = context.seedRecords('fill', { records, root: dir });
  assert.deepStrictEqual([whole.tier, whole.bytes], ['all', 1931]);
  const six = context.seedRecords('fill', { records, root: dir, maxBytes: 1500 });
  assert.deepStrictEqual([six.tier, six.bytes], ['partial', 1489]);
  assert.deepStrictEqual(six.attached, ['fill-20261202-bbbb', 'fill-20261203-cccc', 'fill-20261204-dddd', 'fill-20261206-ffff', 'fill-20261207-gggg', 'fill-20261208-hhhh']);
  assert.strictEqual(six.sentence, 'Attached: 6 of 8 records, every record with an open clause, the newest of the rest back to 2026-12-03 and none of the 1 record superseded in full; 2 records are not loaded and can be read with the records tool.\n');
  const five = context.seedRecords('fill', { records, root: dir, maxBytes: 1488 });
  assert.deepStrictEqual(five.attached, ['fill-20261202-bbbb', 'fill-20261204-dddd', 'fill-20261206-ffff', 'fill-20261207-gggg', 'fill-20261208-hhhh']);
  assert.strictEqual(five.sentence, 'Attached: 5 of 8 records, every record with an open clause, the newest of the rest back to 2026-12-07 and none of the 1 record superseded in full; 3 records are not loaded and can be read with the records tool.\n');
  const one = context.seedRecords('fill', { records, root: dir, maxBytes: 300 });
  assert.deepStrictEqual(one.attached, ['fill-20261208-hhhh']);
  assert.strictEqual(one.sentence, 'Attached: 1 of 8 records, 1 of 4 records with an open clause, none of the rest and none of the 1 record superseded in full; 7 older records are not loaded and can be read with the records tool.\n');
});

test('a newer closed record skipped for its size is named as a gap in the run of the rest', () => {
  const dir = fillScope();
  const write = (id, sup, clause) => fs.writeFileSync(path.join(dir, 'fill', 'records', `${id}.md`), `${[`id: ${id}`, 'scope: fill', 'node: murmur', 'writer: fill-lead', `recorded_at: 2026-12-${id.slice(11, 13)}T10:00:00Z`, 'kind: decision', 'topics: ladder', 'taken_by: self', ...(sup ? [`supersedes: ${sup}`] : []), '', `c1 statement: ${clause}`].join('\n')}\n`);
  write('fill-20261209-kbig', null, `${'y'.repeat(280)}.`);
  write('fill-20261210-mmmm', 'fill-20261209-kbig c1 drops', 'The ladder has step mmmm.');
  const gap = context.seedRecords('fill', { records, root: dir, maxBytes: 1760 });
  assert.deepStrictEqual([gap.tier, gap.bytes], ['partial', 1750]);
  assert.deepStrictEqual(gap.attached, ['fill-20261202-bbbb', 'fill-20261203-cccc', 'fill-20261204-dddd', 'fill-20261206-ffff', 'fill-20261207-gggg', 'fill-20261208-hhhh', 'fill-20261210-mmmm']);
  assert.strictEqual(gap.sentence, 'Attached: 7 of 10 records, every record with an open clause, the newest of the rest back to 2026-12-03 except 1 newer record that does not fit whole and none of the 1 record superseded in full; 3 records are not loaded and can be read with the records tool.\n');
});

test('a budget smaller than the smallest record gives tier none', () => {
  const dir = fillScope();
  const none = context.seedRecords('fill', { records, root: dir, maxBytes: 200 });
  assert.deepStrictEqual([none.tier, none.attached, none.text], ['none', [], '']);
  assert.strictEqual(none.sentence, 'No record of fill is loaded for this dispatch: records exist and are not loaded, 8 of 8, as they do not fit. An answer that rests on them must say they are not loaded here, never that nothing was decided.\n');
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

test('the seed cap is 600000 bytes', () => {
  assert.strictEqual(context.SEED_MAX_BYTES, 600000);
});

test('a 172 KB scope seeds whole under the default, a lower cap fills part of it, and loadAll seeds it whole under its own key', () => {
  const big = mkTmpRoot('assistant-context-big-');
  fs.cpSync(path.join(root, 'avh'), path.join(big, 'avh'), { recursive: true });
  const id = (i) => `avh-20261220-b${String(i).padStart(3, '0')}`;
  for (let i = 0; i < 65; i++) {
    const head = [`id: ${id(i)}`, 'scope: avh', 'node: murmur', 'writer: avh-lead', `recorded_at: 2026-12-20T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`, 'kind: decision', 'topics: ride-xp', 'taken_by: self'];
    if (i) head.push(`supersedes: ${id(i - 1)} all replaces`);
    const clauses = Array.from({ length: 8 }, (_, k) => `c${k + 1} statement: ${'x'.repeat(280)} ${i}.`);
    fs.writeFileSync(path.join(big, 'avh', 'records', `${id(i)}.md`), `${[...head, '', ...clauses].join('\n')}\n`);
  }
  const seeded = context.seedRecords('avh', { records, root: big });
  assert.deepStrictEqual([seeded.tier, seeded.attached.length, seeded.bytes], ['all', 71, 171938]);
  const capped = context.seedRecords('avh', { records, root: big, maxBytes: 100000 });
  assert.deepStrictEqual([capped.tier, capped.attached.includes(id(0)), capped.attached.includes(id(64)), /not loaded/.test(capped.sentence)], ['partial', false, true, true]);
  const whole = context.seedRecords('avh', { records, root: big, maxBytes: 100000, loadAll: true });
  assert.deepStrictEqual([whole.tier, whole.attached.includes(id(0)), whole.bytes], ['all', true, seeded.bytes]);
  assert.notStrictEqual(whole.key, capped.key);
  assert.strictEqual(context.seedRecords('avh', { records, root: big, maxBytes: 100000 }).key, capped.key);
});
