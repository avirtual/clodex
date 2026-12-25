'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runCli } = require('../scripts/clodex-records.js');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { FIXTURE, P7MA, text, writeScope } = require('./lib/records-fixture');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-records.js');

const CHECK = `all 3 records are unattested: no host has vouched for any author
topic ride-xp
  live
    statement: Ride XP is paid by the hour. [avh-20261209-h4tn#c1 avh-lead 2026-12-09] quoted
    reason: Players asked for a simple rule. [avh-20261209-h4tn#c2 avh-lead 2026-12-09] writer's reading
    statement: The pay formula is kept as it is. [avh-20261209-h4tn#c3 avh-lead 2026-12-09] writer's reading
    statement: A horse earns ride XP for at most 2 hours of riding a day. [avh-20261212-k3fq#c1 avh-lead 2026-12-12] quoted
    statement: The pay formula is kept as it is. [avh-20261212-k3fq#c2 avh-lead 2026-12-12] writer's reading
    unknown: Whether the 2 hours are moving time or time in the world. [avh-20261212-k3fq#c3 avh-lead 2026-12-12] writer's reading
  closed
    avh-20261201-p7ma#c1 statement: A horse earns ride XP for every hour ridden. superseded by avh-20261212-k3fq (replaces)
    avh-20261209-h4tn#c4 rejected: A daily cap on ride XP. superseded by avh-20261212-k3fq (reverses)
conflicts: none
`;

const SHOW_K3FQ = `record avh-20261212-k3fq (avh/records/avh-20261212-k3fq.md)
unattested: no host has vouched for any author
file
  id: avh-20261212-k3fq
  scope: avh
  node: murmur
  writer: avh-lead
  recorded_at: 2026-12-12T17:59:16Z
  kind: decision
  topics: ride-xp
  taken_by: principal
  at: 2026-12-12T17:57:01Z
  supersedes: avh-20261201-p7ma all replaces
  supersedes: avh-20261209-h4tn c4 reverses
  depends_on: avh-20261209-h4tn
  name: ride xp = experience a horse earns while it is ridden

  c1 statement: A horse earns ride XP for at most 2 hours of riding a day.
  c1 quote: a horse earns ride xp for at most 2 hours of riding a day
  c2 statement: The pay formula is kept as it is.
  c3 unknown: Whether the 2 hours are moving time or time in the world.
clauses
  c1 statement live, quoted
  c2 statement live, writer's reading
  c3 unknown live, writer's reading
sources
  c1 quote: a horse earns ride xp for at most 2 hours of riding a day
history
  closes
    e1 replaces avh-20261201-p7ma all
      c1 statement: A horse earns ride XP for every hour ridden.
    e2 reverses avh-20261209-h4tn c4
      c4 rejected: A daily cap on ride XP.
  closed by: none
  depends on: avh-20261209-h4tn
  depended on by: none
conflicts: none
`;

const SHOW_H4TN = `record avh-20261209-h4tn (avh/records/avh-20261209-h4tn.md)
unattested: no host has vouched for any author
file
  id: avh-20261209-h4tn
  scope: avh
  node: murmur
  writer: avh-lead
  recorded_at: 2026-12-09T12:00:00Z
  kind: decision
  topics: ride-xp
  taken_by: principal

  c1 statement: Ride XP is paid by the hour.
  c1 quote: pay ride xp by the hour
  c2 reason: Players asked for a simple rule.
  c3 statement: The pay formula is kept as it is.
  c4 rejected: A daily cap on ride XP.
clauses
  c1 statement live, quoted
  c2 reason live, writer's reading
  c3 statement live, writer's reading
  c4 rejected superseded by avh-20261212-k3fq, writer's reading
sources
  c1 quote: pay ride xp by the hour
history
  closes: none
  closed by
    c4 avh-20261212-k3fq e2 reverses: closes it
  depends on: none
  depended on by: avh-20261212-k3fq
conflicts: none
`;

function fixtureRoot() {
  const root = mkTmpRoot('records-cli-');
  writeScope(root, 'avh', FIXTURE);
  return root;
}

test('check on the 4.5 fixture prints the pinned text and exits 0; a rejected file then exits 1', () => {
  const root = fixtureRoot();
  const clean = runCli(['check', 'avh', '--root', root]);
  assert.deepStrictEqual(clean, { code: 0, stdout: CHECK, stderr: '' });

  const bad = P7MA.slice();
  bad[0] = 'id: avh-20261202-bad1';
  bad[4] = 'recorded_at: 2026-12-02T10:00:00Z';
  bad[5] = 'kind: verdict';
  writeScope(root, 'avh', { 'avh-20261202-bad1': text(bad) });
  const dirty = runCli(['check', 'avh', '--root', root]);
  assert.strictEqual(dirty.code, 1);
  assert.strictEqual(dirty.stdout, CHECK.replace(
    'vouched for any author\n',
    'vouched for any author\nrejected\n  avh/records/avh-20261202-bad1.md bad-kind line 6: kind is one of decision, rule, commitment, question, outcome, observation\n',
  ));
});

test('the binary exits by the same rule: 0 clean, 1 on a reject', () => {
  const root = fixtureRoot();
  const ok = spawnSync(process.execPath, [SCRIPT, 'check', 'avh'], { timeout: 30000, killSignal: 'SIGKILL', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: root }, encoding: 'utf8' });
  assert.strictEqual(ok.status, 2, 'ENTER: CLODEX_HOME without memory/ has no scope');
  fs.renameSync(path.join(root, 'avh'), path.join(root, 'keep'));
  fs.mkdirSync(path.join(root, 'memory'));
  fs.renameSync(path.join(root, 'keep'), path.join(root, 'memory', 'avh'));
  const clean = spawnSync(process.execPath, [SCRIPT, 'check', 'avh'], { timeout: 30000, killSignal: 'SIGKILL', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: root }, encoding: 'utf8' });
  assert.deepStrictEqual([clean.status, clean.stdout], [0, CHECK]);
  writeScope(path.join(root, 'memory'), 'avh', { 'avh-20261203-xxxx': 'id: nonsense\n' });
  const dirty = spawnSync(process.execPath, [SCRIPT, 'check', 'avh'], { timeout: 30000, killSignal: 'SIGKILL', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: root }, encoding: 'utf8' });
  assert.strictEqual(dirty.status, 1);
  assert.match(dirty.stdout, /^ {2}avh\/records\/avh-20261203-xxxx\.md no-clauses: /m);
});

test('show on the 4.5 fixture prints each pinned record whole', () => {
  const root = fixtureRoot();
  assert.deepStrictEqual(runCli(['show', 'avh-20261212-k3fq', '--root', root]), { code: 0, stdout: SHOW_K3FQ, stderr: '' });
  assert.deepStrictEqual(runCli(['show', 'avh', 'avh-20261209-h4tn', '--root', root]), { code: 0, stdout: SHOW_H4TN, stderr: '' });
});

test('show states a fork as a conflict with the text of both positions', () => {
  const root = mkTmpRoot('records-cli-');
  const base = (id, extra, clause) => text([
    `id: ${id}`, 'scope: avh', 'node: murmur', 'writer: avh-lead', `recorded_at: 2026-12-${id.slice(10, 12)}T09:00:00Z`,
    'kind: decision', 'topics: ride-xp', 'taken_by: self', ...extra, '', `c1 statement: ${clause}`,
  ]);
  writeScope(root, 'avh', {
    'avh-20261210-cmt1': base('avh-20261210-cmt1', [], 'Ship the cap by Friday.'),
    'avh-20261211-aaaa': base('avh-20261211-aaaa', ['supersedes: avh-20261210-cmt1 c1 fulfils'], 'The cap shipped.'),
    'avh-20261211-bbbb': base('avh-20261211-bbbb', ['supersedes: avh-20261210-cmt1 c1 drops'], 'The cap is not wanted.'),
  });
  const r = runCli(['show', 'avh-20261210-cmt1', '--root', root]);
  assert.strictEqual(r.code, 0);
  assert.ok(r.stdout.endsWith([
    '  closed by',
    '    c1 avh-20261211-aaaa e1 fulfils: in conflict',
    '    c1 avh-20261211-bbbb e1 drops: in conflict',
    '  depends on: none',
    '  depended on by: none',
    'conflicts',
    '  unresolved avh-20261210-cmt1#c1 statement: Ship the cap by Friday.',
    '    avh-20261211-aaaa fulfils:',
    '      c1 The cap shipped.',
    '    avh-20261211-bbbb drops:',
    '      c1 The cap is not wanted.',
    '',
  ].join('\n')), r.stdout);
  assert.ok(r.stdout.includes('  c1 statement unresolved by avh-20261211-aaaa, avh-20261211-bbbb, writer\'s reading\n'), r.stdout);
});

test('check and show write nothing under the root', () => {
  const root = fixtureRoot();
  const list = () => fs.readdirSync(root, { recursive: true }).sort();
  const before = list();
  assert.ok(before.includes(path.join('avh', 'records', 'avh-20261212-k3fq.md')), 'ENTER: the fixture is on disk');
  runCli(['check', 'avh', '--root', root]);
  runCli(['show', 'avh', '--root', root]);
  runCli(['check', 'avh', '--root', root, '--json']);
  assert.deepStrictEqual(list(), before);
});

test('a bad invocation exits 2 with usage', () => {
  const root = fixtureRoot();
  for (const argv of [['check'], ['check', 'avh', '--colour'], ['check', '../x', '--root', root], ['check', 'nope', '--root', root], ['frobnicate']]) {
    const r = runCli(argv);
    assert.strictEqual(r.code, 2, argv.join(' '));
    assert.match(r.stderr, /usage: clodex-records\.js check <scope>/);
  }
  assert.deepStrictEqual(runCli(['show', 'avh-20261111-none', '--root', root]), { code: 1, stdout: '', stderr: 'clodex-records: no record avh-20261111-none in scope avh\n' });
});
