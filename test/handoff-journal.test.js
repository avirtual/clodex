'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createSessionManager } = require('../session-manager');
const { createHandoffJournal } = require('../handoff-journal');
const { intentEnabled } = require('../intent-catalog');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { pathFor, runDirFor } = require('../clodex-paths');
const { spillDirFor, writeSpill, SPILL_MIN_BYTES, SPILL_MAX_BYTES } = require('../intent-spill');
const { DEFAULT_COMPACT_CONTINUATION } = require('../ipc-prompt');

const T = Date.UTC(2026, 0, 2, 3, 4, 5, 6);
const AT = '2026-01-02T03:04:05.006Z';

const throwingFs = new Proxy({}, { get: () => () => { throw new Error('disk gone'); } });

function mkJournal(over = {}) {
  return createHandoffJournal({ fs, path, now: () => T, spillDirFor, ...over });
}

function mkHarness({ journal = mkJournal(), withTeam = true, name = 'lead', agentType = 'claude' } = {}) {
  const root = mkTmpRoot('clodex-journal-');
  const proj = mkTmpRoot('clodex-journal-');
  const team = { name: 'team', root: proj, lead: 'lead', roles: { lead: { instantiate: 'session' }, hand: { instantiate: 'session' } } };
  const injected = [];
  const warnings = [];
  let typed = () => {};
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => [], get: () => null }),
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    fs,
    path,
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    peerStatusLabel: require('../proxy-util').peerStatusLabel,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    REGISTRY_DIR: root,
    MSG_DIR: path.join(root, 'messages'),
    PENDING_DIR: path.join(root, 'pending'),
    pathFor,
    runDirFor,
    appVersion: '9.9.9',
    DEFAULT_COMPACT_CONTINUATION,
    handoffJournal: journal,
    COMPACT_CONTINUATION_DELAY: 0,
    RELOAD_CONTINUATION_DELAY: 0,
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    resolveTeam: (cwd) => (withTeam && cwd === proj ? team : null),
    findProjectRoot: (cwd) => (cwd === proj ? proj : null),
    log: { info: () => {}, debug: () => {}, error: () => {}, warn: (tag, msg) => warnings.push([tag, msg]) },
  };
  const SM = createSessionManager(deps);
  const m = new SM();
  const nextTyped = new Promise((resolve) => { typed = resolve; });
  m._injectText = (s, text) => { injected.push(text); typed(); };
  m._broadcast = () => {};
  m._maybeFlushInjectQueue = () => {};
  m._resumeSnapshot = () => 'State at resume (stub)';
  const seat = { name, agentType, type: agentType, cwd: proj, workspaceId: 'ws1', createdAt: 111, incarnation: 999 };
  m.sessions.set(seat.name, seat);
  return { m, root, proj, seat, injected, warnings, nextTyped };
}

const folder = (root, seat = 'lead') => path.join(spillDirFor(root, seat), 'handoffs');
const names = (root) => { try { return fs.readdirSync(folder(root)).sort(); } catch { return []; } };
const read = (root, name) => JSON.parse(fs.readFileSync(path.join(folder(root), name), 'utf8'));
const onlyEntry = (root) => {
  const files = names(root);
  assert.strictEqual(files.length, 1, `one journal file: ${files.join(', ')}`);
  assert.match(files[0], /^\d{13}-\d{4}-(compact|clear|reload)\.json$/);
  return read(root, files[0]);
};

for (const [label, size, agentType] of [['300-byte', 300, 'claude'], ['5000-byte', 5000, 'claude'], ['Codex-seat', 5000, 'codex']]) {
  test(`a lead's ${label} compact body is kept whole in one private file`, () => {
    const h = mkHarness({ agentType });
    const body = 'b'.repeat(size);
    h.m._handoffText(h.seat, body, { kind: 'compact' });

    assert.deepStrictEqual(onlyEntry(h.root), {
      v: 1, at: AT, kind: 'compact', seat: 'lead', team: 'team', role: 'lead', born: 111, bytes: size, body,
    });
    assert.strictEqual(fs.statSync(folder(h.root)).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(path.join(folder(h.root), names(h.root)[0])).mode & 0o777, 0o600);
  });
}

test('the return value of _handoffText is the same with the journal present, absent and broken', () => {
  const cases = [['claude', 'short note'], ['claude', 'n'.repeat(SPILL_MIN_BYTES + 100)], ['codex', 'n'.repeat(5000)]];
  for (const [agentType, body] of cases) {
    const run = (journal) => {
      const h = mkHarness({ journal, agentType });
      const out = h.m._handoffText(h.seat, body, { kind: 'compact' }).replace(h.root, '<root>');
      return { out, h };
    };
    const present = run(mkJournal());
    const absent = run(null);
    const broken = run(mkJournal({ fs: throwingFs }));
    const throwing = run({ write: () => { throw new Error('boom'); } });
    assert.strictEqual(names(present.h.root).length, 1, 'ENTER: the present journal wrote');
    for (const other of [absent, broken, throwing]) assert.strictEqual(other.out, present.out);
    for (const failed of [broken, throwing]) {
      assert.deepStrictEqual(failed.h.warnings, [['intent', 'handoff journal for lead failed']]);
    }
    assert.deepStrictEqual(present.h.warnings, []);
    assert.deepStrictEqual(absent.h.warnings, []);
  }
});

test('nothing is kept for a non-lead, a teamless or unresolvable seat, or a body that is not a handoff', () => {
  const control = mkHarness({ agentType: 'codex' });
  control.m._handoffText(control.seat, 'x'.repeat(SPILL_MAX_BYTES), { kind: 'compact' });
  assert.strictEqual(names(control.root).length, 1, 'ENTER: a lead body at the size limit is kept');

  const broken = mkHarness();
  broken.m._teamOf = () => { throw new Error('no manifest'); };
  const rows = [
    ['a hand', mkHarness({ name: 'team-hand' }), 'real text'],
    ['no team', mkHarness({ withTeam: false }), 'real text'],
    ['_teamOf throwing', broken, 'real text'],
    ['empty', mkHarness(), ''],
    ['whitespace', mkHarness(), '  \n\t '],
    ['the default continuation', mkHarness(), DEFAULT_COMPACT_CONTINUATION],
    ['one byte over', mkHarness({ agentType: 'codex' }), 'x'.repeat(SPILL_MAX_BYTES + 1)],
  ];
  for (const [label, h, body] of rows) {
    h.m._handoffText(h.seat, body, { kind: 'compact' });
    assert.ok(!fs.existsSync(folder(h.root, h.seat.name)), label);
    assert.deepStrictEqual(h.warnings, [], label);
  }
});

test('a long body is journaled as the author wrote it, without the resume snapshot', () => {
  const h = mkHarness();
  const body = `pick up the thread:\n${'h'.repeat(1000)}\n`;
  const line = h.m._handoffText(h.seat, body, { kind: 'compact' });
  const spill = fs.readFileSync(line.slice('Continue from your handoff: @'.length).trimEnd(), 'utf8');
  assert.match(spill, /State at resume/, 'ENTER: the spilled copy carries the snapshot');
  assert.strictEqual(onlyEntry(h.root).body, body);
});

test('each caller hands its kind down', async () => {
  const compact = mkHarness();
  compact.seat._compactContinuation = 'compact note';
  compact.m._fireCompactContinuation(compact.seat);
  await compact.nextTyped;
  assert.strictEqual(onlyEntry(compact.root).kind, 'compact');

  const clear = mkHarness();
  clear.seat._postClearContinuation = 'clear note';
  clear.m._firePostClearContinuation(clear.seat);
  await clear.nextTyped;
  assert.strictEqual(onlyEntry(clear.root).kind, 'clear');

  for (const why of ['clear', 'reload']) {
    const h = mkHarness();
    const link = pathFor(h.root, 'lead', 'transcript');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(h.root, 'conv.jsonl'), link);
    await h.m._injectReloadHandoff(h.seat, `${why} note`, 1000, why);
    assert.strictEqual(onlyEntry(h.root).kind, why);
  }
});

const put = (journal, root, extra = {}) => journal.write({ root, seat: 'lead', team: 'team', role: 'lead', born: 1, kind: 'compact', body: 'note', ...extra });

test('the newest 40 are kept and a foreign file is neither counted nor removed', () => {
  const root = mkTmpRoot('clodex-journal-');
  const journal = mkJournal();
  const first = put(journal, root);
  fs.writeFileSync(path.join(folder(root), '0000-foreign.json'), '{}');
  for (let i = 1; i < 40; i++) put(journal, root);
  assert.ok(fs.existsSync(first), 'ENTER: 40 journal files beside the foreign one keep the first');
  put(journal, root);
  assert.strictEqual(names(root).filter((n) => n !== '0000-foreign.json').length, 40);
  assert.ok(!fs.existsSync(first));
  assert.ok(fs.existsSync(path.join(folder(root), '0000-foreign.json')));
});

test('two writes in one millisecond give two files whose name order is the write order', () => {
  const root = mkTmpRoot('clodex-journal-');
  const journal = mkJournal();
  const a = put(journal, root, { body: 'first' });
  const b = put(journal, root, { body: 'second', kind: 'clear' });
  assert.ok(path.basename(a) < path.basename(b));
  assert.deepStrictEqual(names(root).map((n) => read(root, n).body), ['first', 'second']);
});

test('an unknown kind is written as reload', () => {
  const root = mkTmpRoot('clodex-journal-');
  const file = put(mkJournal(), root, { kind: 'account' });
  assert.match(file, /-reload\.json$/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).kind, 'reload');
});

test('newest returns newest first up to the limit and counts what it skips', () => {
  const root = mkTmpRoot('clodex-journal-');
  let clock = T;
  const journal = mkJournal({ now: () => clock++ });
  for (const body of ['one', 'two', 'three']) put(journal, root, { body });
  fs.writeFileSync(path.join(folder(root), `${T + 10}-0001-compact.json`), '{broken');
  const outside = path.join(root, 'outside.json');
  fs.writeFileSync(outside, JSON.stringify({ v: 1, body: 'outside' }));
  fs.symlinkSync(outside, path.join(folder(root), `${T + 11}-0001-compact.json`));

  const out = journal.newest({ root, seat: 'lead', limit: 2 });
  assert.deepStrictEqual(out.entries.map((e) => e.body), ['three', 'two']);
  assert.strictEqual(out.skipped, 2);
  assert.deepStrictEqual(journal.newest({ root, seat: 'nobody', limit: 2 }), { entries: [], skipped: 0 });
});

test('the filed ring of a seat reads the same with a handoffs folder present', () => {
  const h = mkHarness();
  writeSpill(h.root, 'lead', 'a filed body');
  const before = h.m._seedFiledRing('lead').list();
  assert.strictEqual(before.length, 1, 'ENTER: the ring has the spill entry');
  put(mkJournal(), h.root);
  assert.strictEqual(names(h.root).length, 1, 'ENTER: the folder exists');
  assert.deepStrictEqual(h.m._seedFiledRing('lead').list(), before);
});

test('a write after 40 names from a clock that was ahead is the last name, survives its own prune and is the newest', () => {
  const root = mkTmpRoot('clodex-journal-');
  const ahead = T + 86400000;
  const early = mkJournal({ now: () => ahead });
  for (let i = 0; i < 40; i++) put(early, root, { body: `ahead ${i}` });
  assert.strictEqual(names(root).length, 40, 'ENTER: 40 names dated ahead');
  const journal = mkJournal();
  const file = put(journal, root, { body: 'written now' });
  assert.ok(fs.existsSync(file));
  assert.strictEqual(names(root).length, 40);
  assert.strictEqual(names(root).pop(), path.basename(file));
  const { entries } = journal.newest({ root, seat: 'lead', limit: 1 });
  assert.deepStrictEqual(entries.map((e) => [e.body, e.at]), [['written now', AT]]);

  fs.writeFileSync(path.join(folder(root), `${ahead}-9999-compact.json`), '{}');
  assert.strictEqual(path.basename(put(journal, root)), `${ahead + 1}-0001-compact.json`);
});

test('newest with limit 1 opens one file, with O_NOFOLLOW, and a name swapped for a link after the listing is skipped; latest opens none', () => {
  const root = mkTmpRoot('clodex-journal-');
  const opened = [];
  let swap = null;
  const spying = new Proxy(fs, { get: (t, k) => {
    if (k === 'openSync') return (file, flags) => { opened.push([path.basename(file), (flags & fs.constants.O_NOFOLLOW) !== 0]); if (swap) swap(file); return t.openSync(file, flags); };
    if (k === 'readFileSync') return (f, ...a) => { assert.strictEqual(typeof f, 'number', 'a read goes through the opened descriptor'); return t.readFileSync(f, ...a); };
    return t[k];
  } });
  let clock = T;
  const journal = mkJournal({ fs: spying, now: () => clock++ });
  for (const body of ['one', 'two', 'three']) put(journal, root, { body, kind: 'clear' });
  opened.length = 0;
  assert.deepStrictEqual(journal.latest({ root, seat: 'lead' }), { at: '2026-01-02T03:04:05.008Z', kind: 'clear' });
  assert.strictEqual(journal.latest({ root, seat: 'nobody' }), null);
  assert.deepStrictEqual(opened, []);
  assert.deepStrictEqual(journal.newest({ root, seat: 'lead', limit: 1 }).entries.map((e) => e.body), ['three']);
  assert.deepStrictEqual(opened, [[`${T + 2}-0001-clear.json`, true]]);

  const outside = path.join(root, 'outside.json');
  fs.writeFileSync(outside, JSON.stringify({ v: 1, body: 'outside' }));
  swap = (file) => { if (file.includes(`${T + 2}-`)) { fs.unlinkSync(file); fs.symlinkSync(outside, file); } };
  const out = journal.newest({ root, seat: 'lead', limit: 1 });
  assert.deepStrictEqual([out.entries.map((e) => e.body), out.skipped], [['two'], 1]);
});
