'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseRecord, readRecord } = require('../scripts/clodex-records.js');
const { K3FQ, text } = require('./lib/records-fixture');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-records.js');

function mod(changes) {
  const lines = K3FQ.slice();
  for (const n of Object.keys(changes).map(Number).sort((a, b) => b - a)) {
    const v = changes[n];
    lines.splice(n - 1, 1, ...(v === null ? [] : Array.isArray(v) ? v : [v]));
  }
  return text(lines);
}

test('the complete example record of 4.2 parses to a literal object', () => {
  assert.deepStrictEqual(readRecord(text(K3FQ)), {
    ok: true,
    record: {
      id: 'avh-20261212-k3fq',
      scope: 'avh',
      node: 'murmur',
      writer: 'avh-lead',
      recorded_at: '2026-12-12T17:59:16Z',
      kind: 'decision',
      topics: ['ride-xp'],
      taken_by: 'principal',
      at: '2026-12-12T17:57:01Z',
      owner: null,
      due: null,
      supersedes: [
        { edge: 'e1', id: 'avh-20261201-p7ma', clause: 'all', how: 'replaces' },
        { edge: 'e2', id: 'avh-20261209-h4tn', clause: 'c4', how: 'reverses' },
      ],
      depends_on: ['avh-20261209-h4tn'],
      names: [{ term: 'ride xp', means: 'experience a horse earns while it is ridden' }],
      sources: [],
      clauses: [
        { id: 'c1', type: 'statement', text: 'A horse earns ride XP for at most 2 hours of riding a day.', quote: 'a horse earns ride xp for at most 2 hours of riding a day' },
        { id: 'c2', type: 'statement', text: 'The pay formula is kept as it is.', quote: null },
        { id: 'c3', type: 'unknown', text: 'Whether the 2 hours are moving time or time in the world.', quote: null },
      ],
    },
  });
});

test('optional keys and lists parse: owner, due, source, a commitment', () => {
  const r = readRecord(mod({
    6: 'kind: commitment',
    13: ['owner: avh-lead', 'due: 2026-12-20T00:00:00Z', 'source: ticket t2677', 'source: log avh-lead 2026-12-12 17:57'],
  }));
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([r.record.kind, r.record.owner, r.record.due, r.record.names, r.record.sources], [
    'commitment', 'avh-lead', '2026-12-20T00:00:00Z', [],
    [{ type: 'ticket', ref: 't2677' }, { type: 'log', ref: 'avh-lead 2026-12-12 17:57' }],
  ]);
});

const LONG_301 = 'x'.repeat(301);
const QUOTE_26 = Array.from({ length: 26 }, (_, i) => `w${i}`).join(' ');
const NINE = ['c3 unknown: a.', 'c4 reason: b.', 'c5 reason: c.', 'c6 reason: d.', 'c7 reason: e.', 'c8 reason: f.', 'c9 reason: g.'];

const REJECTS = [
  ['kind', mod({ 6: 'kind: verdict' }), 'bad-kind', 6],
  ['taken_by', mod({ 8: 'taken_by: operator' }), 'bad-taken-by', 8],
  ['topic slug', mod({ 7: 'topics: Ride-XP' }), 'bad-topics', 7],
  ['five topics', mod({ 7: 'topics: a b c d e' }), 'bad-topics', 7],
  ['repeated topic', mod({ 7: 'topics: ride-xp ride-xp' }), 'bad-topics', 7],
  ['id shape', mod({ 1: 'id: avh-20261212-K3FQ' }), 'bad-id', 1],
  ['id scope', mod({ 1: 'id: zzz-20261212-k3fq' }), 'id-scope-mismatch', 1],
  ['id date', mod({ 1: 'id: avh-20261213-k3fq' }), 'id-date-mismatch', 1],
  ['scope', mod({ 2: 'scope: ..' }), 'bad-scope', 2],
  ['recorded_at ms', mod({ 5: 'recorded_at: 2026-12-12T17:59:16.412Z' }), 'bad-time', 5],
  ['at no Z', mod({ 9: 'at: 2026-12-12 17:57:01' }), 'bad-time', 9],
  ['at impossible', mod({ 9: 'at: 2026-02-30T10:00:00Z' }), 'bad-time', 9],
  ['how', mod({ 10: 'supersedes: avh-20261201-p7ma all overrules' }), 'bad-how', 10],
  ['target', mod({ 10: 'supersedes: avh-20261201-p7ma 4 replaces' }), 'bad-target', 10],
  ['supersedes ref', mod({ 10: 'supersedes: p7ma all replaces' }), 'bad-ref', 10],
  ['supersedes shape', mod({ 10: 'supersedes: avh-20261201-p7ma all' }), 'bad-supersedes', 10],
  ['self edge', mod({ 10: 'supersedes: avh-20261212-k3fq all replaces' }), 'self-edge', 10],
  ['duplicate edge', mod({ 11: 'supersedes: avh-20261201-p7ma c1 reverses' }), 'duplicate-edge', 11],
  ['depends_on ref', mod({ 12: 'depends_on: h4tn' }), 'bad-ref', 12],
  ['name shape', mod({ 13: 'name: ride xp means experience' }), 'bad-name', 13],
  ['name term', mod({ 13: `name: ${'t'.repeat(49)} = x` }), 'name-term-too-long', 13],
  ['name meaning', mod({ 13: `name: t = ${'m'.repeat(161)}` }), 'name-meaning-too-long', 13],
  ['source type', mod({ 13: ['name: t = m', 'source: url https://example.com'] }), 'bad-source', 14],
  ['source shape', mod({ 13: ['name: t = m', 'source: ticket'] }), 'bad-source', 14],
  ['commitment owner', mod({ 6: 'kind: commitment' }), 'missing-owner', null],
  ['question due', mod({ 6: 'kind: question', 13: 'owner: avh-lead' }), 'missing-due', null],
  ['due date only', mod({ 6: 'kind: commitment', 13: ['owner: avh-lead', 'due: 2026-12-20'] }), 'bad-time', 14],
  ['quote words', mod({ 16: `c1 quote: ${QUOTE_26}` }), 'quote-too-long', 16],
  ['quote by self', mod({ 8: 'taken_by: self' }), 'quote-not-principal', 16],
  ['clause length', mod({ 15: `c1 statement: ${LONG_301}` }), 'clause-too-long', 15],
  ['nine clauses', mod({ 18: NINE }), 'too-many-clauses', 24],
  ['clause gap', mod({ 18: 'c4 unknown: Whether.' }), 'clause-gap', 18],
  ['clause type', mod({ 18: 'c3 verdict: Whether.' }), 'bad-clause-type', 18],
  ['quote after a quote', mod({ 17: 'c2 quote: the pay formula' }), 'quote-misplaced', 17],
  ['quote of another clause', mod({ 16: 'c2 quote: a horse' }), 'quote-misplaced', 16],
  ['unknown key', mod({ 13: 'colour: bay' }), 'unknown-key', 13],
  ['header order', mod({ 1: 'scope: avh', 2: 'id: avh-20261212-k3fq' }), 'header-order', 1],
  ['missing kind', mod({ 6: null }), 'missing-key', null],
  ['duplicate kind', mod({ 13: 'kind: rule' }), 'duplicate-key', 13],
  ['no separator', text(K3FQ.slice(0, 13)), 'no-clauses', null],
  ['crlf', `${K3FQ.join('\r\n')}\r\n`, 'crlf', 1],
  ['no final newline', K3FQ.join('\n'), 'no-trailing-newline', 18],
  ['trailing blank', `${text(K3FQ)}\n`, 'trailing-blank', 19],
  ['header without space', mod({ 7: 'topics:ride-xp' }), 'bad-line', 7],
  ['blank among clauses', mod({ 17: '' }), 'bad-line', 17],
  ['header line among clauses', mod({ 17: 'kind: rule' }), 'bad-line', 17],
  ['authority key by', mod({ 13: 'by: operator' }), 'authority-claim', 13],
  ['authority key attest', mod({ 13: 'attest: operator-local' }), 'authority-claim', 13],
  ['authority key derives_from', mod({ 13: 'derives_from: o-20261212-7f3a91c2' }), 'authority-claim', 13],
  ['authority on a clause', mod({ 17: 'c1 authority: operator' }), 'authority-claim', 17],
  ['stored state key', mod({ 13: 'state: live' }), 'stored-state', 13],
  ['stored state on a clause', mod({ 17: 'c2 state: superseded' }), 'stored-state', 17],
  ['stored basis', mod({ 13: 'basis: quoted' }), 'stored-state', 13],
];

test('every field rule rejects its literal bad value with its code and line', () => {
  assert.strictEqual(readRecord(text(K3FQ)).ok, true, 'ENTER: the unmodified example is accepted');
  for (const [name, body, code, line] of REJECTS) {
    const r = readRecord(body);
    assert.strictEqual(r.ok, false, `${name}: accepted`);
    assert.deepStrictEqual([r.code, r.line], [code, line], `${name}: ${JSON.stringify(r)}`);
    assert.strictEqual(typeof r.message, 'string', `${name}: carries a reason`);
  }
});

test('parseRecord alone keeps grammar and leaves field values to validateRecord', () => {
  const p = parseRecord(mod({ 6: 'kind: verdict' }));
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.record.kind, 'verdict');
  assert.strictEqual(p.lines.kind, 6);
});

test('the script has no local require, so its flat copy into ~/.clodex/bin runs', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const requires = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(requires, ['crypto', 'fs', 'os', 'path']);
});
