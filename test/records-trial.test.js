'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { runCli, trialRows, normalForm } = require('../scripts/records-trial');
const { mkTmpRoot } = require('./lib/tmp-roots');

const R1 = [
  'id: trial-20261207-aaaa', 'scope: trial', 'node: n1', 'writer: lead', 'recorded_at: 2026-12-07T10:01:00Z',
  'kind: decision', 'topics: store', 'taken_by: principal', '',
  'c1 statement: The store is postgres.', 'c1 quote: use postgres for the store',
];
const R2 = [
  'id: trial-20261207-bbbb', 'scope: trial', 'node: n1', 'writer: lead', 'recorded_at: 2026-12-07T11:07:30Z',
  'kind: decision', 'topics: store', 'taken_by: principal', 'supersedes: trial-20261207-aaaa all replaces', '',
  'c1 statement: The store is sqlite.', 'c1 quote: switch to sqlite',
];
const R3 = [
  'id: trial-20261208-cccc', 'scope: trial', 'node: n1', 'writer: lead', 'recorded_at: 2026-12-08T09:02:00Z',
  'kind: rule', 'topics: release', 'taken_by: principal', '',
  'c1 statement: No push on a Friday.', 'c1 quote: never push on friday', 'c2 reason: Weekend cover is thin.',
];

const ROWS = [
  { id: 'h1', ts: '2026-12-07T10:00:00.000Z', conversation: 'conv-a', shape: 'typed', client: null, text: 'ok, use postgres   for the store.' },
  { id: 'h2', ts: '2026-12-07T10:30:00.000Z', conversation: 'conv-a', shape: 'from-user', client: 'ios', text: 'deploy daily from now on' },
  { id: 'p1', ts: '2026-12-07T10:31:00.000Z', conversation: 'conv-a', shape: 'prose', client: null, text: 'Noted: daily deploys.' },
  { id: 'h3', ts: '2026-12-07T11:00:00.000Z', conversation: 'conv-a', shape: 'typed', client: null, text: 'no wait, <pasted_content id="x">switch to\nsqlite</pasted_content> instead' },
  { id: 'h4', ts: '2026-12-08T09:00:00.000Z', conversation: 'conv-b', shape: 'typed', client: null, text: 'never push on friday' },
  { id: 'h5', ts: '2026-12-08T09:30:00.000Z', conversation: 'conv-b', shape: 'typed', client: null, text: 'never push on friday' },
];

const LIST = [
  { n: 1, row: 'h1', class: 'ruling', text: 'postgres is the store', corrects: null },
  { n: 2, row: 'h2', class: 'ruling', text: 'deploy daily', corrects: null },
  { n: 3, row: 'h3', class: 'correction', text: 'sqlite, not postgres', corrects: 1 },
  { n: 4, row: 'h4', class: 'correction', text: 'no friday pushes', corrects: 2 },
];

function week() {
  const dir = mkTmpRoot('records-trial-');
  const recs = path.join(dir, 'memory', 'trial', 'records');
  fs.mkdirSync(recs, { recursive: true });
  for (const r of [R1, R2, R3]) fs.writeFileSync(path.join(recs, `${r[0].slice(4)}.md`), `${r.join('\n')}\n`);
  const jsonl = (xs) => xs.map((x) => `${JSON.stringify(x)}\n`).join('');
  fs.writeFileSync(path.join(dir, 'rows.jsonl'), jsonl(ROWS));
  fs.writeFileSync(path.join(dir, 'list.jsonl'), jsonl(LIST));
  return { dir, root: path.join(dir, 'memory'), rows: path.join(dir, 'rows.jsonl'), list: path.join(dir, 'list.jsonl') };
}

test('reconcile on the fixture week lists the omission, both corrections, the twice-found quote and the repeated rows', (t) => {
  const w = week();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const res = runCli(['reconcile', 'trial', '--rows', w.rows, '--list', w.list, '--root', w.root]);
  assert.deepStrictEqual([res.code, res.stderr], [0, '']);
  const lines = res.stdout.split('\n');
  const omission = lines.indexOf('    #2 h2: deploy daily');
  assert.ok(omission >= 0, res.stdout);
  assert.ok(lines.indexOf('records with no item: none') > omission, res.stdout);
  assert.deepStrictEqual(lines, [
    'matched: 3 of 4 (75%) items',
    '  #1 ruling h1 -> trial-20261207-aaaa',
    '  #3 correction h3 -> trial-20261207-bbbb',
    '  #4 correction h4 -> trial-20261208-cccc',
    'omissions: 1 of 4 (25%) items',
    '  ruling: 1 of 2 (50%)',
    '    #2 h2: deploy daily',
    '  decision: 0 of 0',
    '  commitment: 0 of 0',
    '  closure: 0 of 0',
    '  correction: 0 of 2 (0%)',
    'records with no item: none',
    'corrections: 2',
    '  #3 h3: trial-20261207-bbbb supersedes yes, onto the corrected yes, 7.5 min',
    '  #4 h4: trial-20261208-cccc supersedes no, onto the corrected unknown, 2 min',
    'clause quotes: 3; in 0 human-shaped rows: 0, in 1: 2, in more: 1',
    '  trial-20261207-aaaa#c1 1',
    '  trial-20261207-bbbb#c1 1',
    '  trial-20261208-cccc#c1 2',
    'repeated human-shaped rows: 2 of 5 (40%)',
    '',
  ]);
});

test('a record no item reaches is listed as a record with no item', (t) => {
  const w = week();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  fs.writeFileSync(w.list, `${JSON.stringify(LIST[0])}\n`);
  const res = runCli(['reconcile', 'trial', '--rows', w.rows, '--list', w.list, '--root', w.root, '--json']);
  assert.deepStrictEqual(JSON.parse(res.stdout).unmatchedRecords, ['trial-20261207-bbbb', 'trial-20261208-cccc']);
});

test('a list item of an unknown class is refused with its line', (t) => {
  const w = week();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  fs.writeFileSync(w.list, `${JSON.stringify(LIST[0])}\n${JSON.stringify({ ...LIST[1], class: 'vibe' })}\n`);
  const res = runCli(['reconcile', 'trial', '--rows', w.rows, '--list', w.list, '--root', w.root]);
  assert.deepStrictEqual([res.code, res.stdout, res.stderr], [1, '', 'records-trial: list line 2: class is one of ruling, decision, commitment, closure, correction\n']);
});

const REFUSED = [
  ['a repeated n', [LIST[0], { ...LIST[1], n: 1 }], 'list line 2: n is a unique positive integer'],
  ['a missing n', [LIST[0], { row: 'h2', class: 'ruling', text: 'x', corrects: null }], 'list line 2: n is a unique positive integer'],
  ['a corrects naming no n', [LIST[0], { ...LIST[2], corrects: 9 }], 'list line 2: corrects names no n in the list'],
];

for (const [name, items, message] of REFUSED) {
  test(`a list with ${name} is refused with its line`, (t) => {
    const w = week();
    t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
    fs.writeFileSync(w.list, items.map((x) => `${JSON.stringify(x)}\n`).join(''));
    const res = runCli(['reconcile', 'trial', '--rows', w.rows, '--list', w.list, '--root', w.root]);
    assert.deepStrictEqual([res.code, res.stdout, res.stderr], [1, '', `records-trial: ${message}\n`]);
  });
}

test('rows names every tracked session with no transcript, and fails when none is found', (t) => {
  const w = week();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const home = path.join(w.dir, 'home');
  const projects = path.join(w.dir, 'projects');
  fs.mkdirSync(path.join(home, 'sessions', 'lead'), { recursive: true });
  fs.mkdirSync(path.join(projects, '-w-p'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', 'lead', 'seat.json'), JSON.stringify({ name: 'lead', cwd: '/w/p', sessionIds: ['gone'], sessionId: 'here' }));
  const args = ['rows', 'lead', '--since', at(0), '--until', at(60), '--home', home, '--claude-projects', projects];
  const tried = path.join(projects, '-w-p', 'gone.jsonl');
  const none = runCli(args);
  assert.deepStrictEqual([none.code, none.stdout, none.stderr], [1, '', `records-trial: no transcript for session gone (tried ${tried})\nrecords-trial: no transcript for session here (tried ${path.join(projects, '-w-p', 'here.jsonl')})\nrecords-trial: no transcript found for lead\n`]);
  fs.writeFileSync(path.join(projects, '-w-p', 'here.jsonl'), `${typed('h1', 0, 'go')}\n`);
  const some = runCli(args);
  assert.deepStrictEqual([some.code, some.stderr], [0, `records-trial: no transcript for session gone (tried ${tried})\n`]);
  assert.deepStrictEqual(some.stdout.trim().split('\n').map((l) => JSON.parse(l).id), ['h1']);
});

test('stats counts records per day, kind and taken_by, quoted clauses and edges', (t) => {
  const w = week();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const res = runCli(['stats', 'trial', '--root', w.root]);
  assert.deepStrictEqual(res.stdout.split('\n'), [
    'records: 3 (rejected files: 0)',
    'per day: 2026-12-07 2, 2026-12-08 1',
    'per kind: decision 2, rule 1',
    'per taken_by: principal 3',
    'clauses: 3 with a quote, 1 without',
    'edges: 1; by how: replaces 1',
    'edges whose target clause has a quote: 1 (target not held: 0)',
    '',
  ]);
});

const at = (min) => new Date(Date.parse('2026-12-07T10:00:00.000Z') + min * 60000).toISOString();
const tline = (o) => JSON.stringify({ sessionId: 'conv-a', ...o });
const typed = (uuid, min, content) => tline({ type: 'user', uuid, timestamp: at(min), message: { role: 'user', content } });
const said = (uuid, min, text) => tline({ type: 'assistant', uuid, timestamp: at(min), message: { role: 'assistant', content: [{ type: 'text', text }] } });

const EXEC_REPLY = '[agent:exec] clodex-records: added trial-20261207-aaaa';

test('rows keeps human and prose rows in the window and drops every records request and reply', () => {
  const text = [
    typed('before', -1, 'too early'),
    typed('h1', 0, 'use postgres for the store'),
    said('p1', 1, 'Recording it.\n[agent:exec clodex-records] {"action":"add"}'),
    typed('reply', 2, EXEC_REPLY),
    typed('merged', 3, `go on\n${EXEC_REPLY}`),
    said('p2', 4, 'Done.'),
    typed('peer', 5, '[agent:from bob] hi'),
    typed('after', 60, 'too late'),
  ].join('\n');
  const tally = {};
  const rows = trialRows([{ conversation: 'file-sid', text }, { conversation: 'resumed', text }], Date.parse(at(0)), Date.parse(at(60)), tally);
  assert.ok(rows.some((r) => r.id === 'h1'), 'ENTER: the in-window typed row is present');
  assert.strictEqual(tally.dropped, 2);
  assert.deepStrictEqual(rows, [
    { id: 'h1', ts: at(0), conversation: 'conv-a', shape: 'typed', client: null, text: 'use postgres for the store' },
    { id: 'p2', ts: at(4), conversation: 'file-sid', shape: 'prose', client: null, text: 'Done.' },
  ]);
});

test('normalForm drops hook context, unwraps pastes and folds whitespace', () => {
  assert.strictEqual(normalForm('  a\n\n<hook-context event="x">secret</hook-context>b <pasted_content id="q">c\n d</pasted_content id="q">  '), 'a b c d');
});
