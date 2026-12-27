'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createTicketsStore, nextTicketId, recordEvent, titleLine, ticketTitle, extractTaskDir, branchSlug, countMustFix, extractMustFix, scanVerdict, mustFixTitles, suiteProvenanceOf } = require('../tickets-store');
const { projectDirFor } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

function tmpHome() {
  return mkTmpRoot('clodex-tickets-');
}

// A project ROOT is now the store's key — any absolute path will do, since the
// board dir is derived from it by hashing, not by existing on disk.
function tmpRoot() {
  return mkTmpRoot('clodex-proj-');
}

test('tickets-store: a missing registry loads as empty (never throws)', () => {
  const store = createTicketsStore({ clodexHome: tmpHome() });
  assert.deepStrictEqual(store.load(tmpRoot()), []);
});

test('tickets-store: the board resolves to the PROJECT dir, not any team dir', () => {
  const home = tmpHome();
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  // The one authority on the grammar is clodex-paths; this asserts the store
  // agrees with it rather than re-deriving <leaf>-<hash8> in a second place.
  assert.strictEqual(store.ticketsPath(root), path.join(projectDirFor(home, root), 'tickets.json'));
  store.save(root, [{ id: 't1' }]);
  assert.ok(fs.existsSync(path.join(projectDirFor(home, root), 'tickets.json')));
});

test('tickets-store: two projects under one home get two separate boards', () => {
  const home = tmpHome();
  const a = tmpRoot();
  const b = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  store.save(a, [{ id: 't1', title: 'a-work' }]);
  store.save(b, [{ id: 't1', title: 'b-work' }]);
  assert.deepStrictEqual(store.load(a), [{ id: 't1', title: 'a-work' }]);
  assert.deepStrictEqual(store.load(b), [{ id: 't1', title: 'b-work' }]);
});

test('tickets-store: save then load round-trips, atomic write leaves no temp file', () => {
  const home = tmpHome();
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  const tickets = [{ id: 't1', title: 'a', state: 'open' }];
  store.save(root, tickets);
  assert.deepStrictEqual(store.load(root), tickets);
  assert.deepStrictEqual(fs.readdirSync(projectDirFor(home, root)), ['tickets.json'],
    'no lingering .tmp from the atomic rename');
});

test('tickets-store: save creates the project dir if absent (ensureDir)', () => {
  const home = path.join(tmpHome(), 'nested', 'home');
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  store.save(root, [{ id: 't1' }]);
  assert.ok(fs.existsSync(path.join(projectDirFor(home, root), 'tickets.json')));
});

test('tickets-store: a corrupt registry loads as empty, not a throw', () => {
  const home = tmpHome();
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  fs.mkdirSync(projectDirFor(home, root), { recursive: true });
  fs.writeFileSync(path.join(projectDirFor(home, root), 'tickets.json'), '{ not json');
  assert.deepStrictEqual(store.load(root), []);
});

const SAVE_REFUSAL_ROWS = [
  { name: 'malformed', bytes: '{ not json', mode: null, reason: 'not valid JSON' },
  { name: 'non-array', bytes: '{}', mode: null, reason: 'not an array' },
  { name: 'unreadable', bytes: '[{"id":"t1"}]', mode: 0o000, reason: 'unreadable (EACCES)', skip: typeof process.getuid === 'function' && process.getuid() === 0 },
];

for (const row of SAVE_REFUSAL_ROWS) {
  test(`tickets-store: save refuses to overwrite a ${row.name} board and leaves its bytes intact`, { skip: row.skip }, (t) => {
    const home = tmpHome();
    const root = tmpRoot();
    const store = createTicketsStore({ clodexHome: home });
    const file = store.ticketsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, row.bytes);
    if (row.mode !== null) {
      fs.chmodSync(file, row.mode);
      t.after(() => fs.chmodSync(file, 0o600));
    }
    const before = Buffer.from(row.bytes);
    if (row.mode === null) assert.ok(fs.readFileSync(file).equals(before), 'ENTER: the fixture board holds the row bytes');
    assert.throws(
      () => store.save(root, [{ id: 't2' }]),
      (e) => e.message === `tickets board at ${file} is ${row.reason}; refusing to overwrite`,
    );
    fs.chmodSync(file, 0o600);
    assert.ok(fs.readFileSync(file).equals(before), `${row.name}: board bytes changed`);
  });
}

test('tickets-store: save on a missing board creates it with the given array', () => {
  const home = tmpHome();
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  const file = store.ticketsPath(root);
  assert.strictEqual(fs.existsSync(file), false);
  store.save(root, [{ id: 't1' }, { id: 't2' }]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), [{ id: 't1' }, { id: 't2' }]);
});

// Three states, not two. A later refactor that reads `parked` as "the same as
// unassigned" collapses the middle one, and the record on disk is the only place
// the distinction lives: `parked` is written ONLY when true, so absent-vs-false
// must round-trip as absent (every pre-field record on the live board has no
// `parked` key at all).
test('tickets-store: null-assignee, parked-assigned and delivered-assigned are three DISTINCT round-tripping shapes', () => {
  const home = tmpHome();
  const root = tmpRoot();
  const store = createTicketsStore({ clodexHome: home });
  const backlog = { id: 't1', state: 'open', assignee: null };
  const parked = { id: 't2', state: 'open', assignee: 'hand', parked: true };
  const delivered = { id: 't3', state: 'open', assignee: 'hand' };
  store.save(root, [backlog, parked, delivered]);
  const back = store.load(root);
  assert.deepStrictEqual(back, [backlog, parked, delivered]);
  // `parked` absent stays ABSENT, never normalized to false.
  assert.ok(!Object.prototype.hasOwnProperty.call(back[0], 'parked'));
  assert.ok(!Object.prototype.hasOwnProperty.call(back[2], 'parked'));
  // The two "nobody is working on this right now" states are not each other.
  assert.notDeepStrictEqual(back[0], back[1]);
  assert.notDeepStrictEqual(back[1], back[2]);
});

test('nextTicketId: monotonic from the max, never reuses even past a gap', () => {
  assert.strictEqual(nextTicketId([]), 't1');
  assert.strictEqual(nextTicketId([{ id: 't1' }]), 't2');
  // A cancelled/removed middle id doesn't lower the ceiling — max+1 always.
  assert.strictEqual(nextTicketId([{ id: 't1' }, { id: 't3' }]), 't4');
  assert.strictEqual(nextTicketId([{ id: 't3' }, { id: 't1' }, { id: 'bogus' }]), 't4');
});

test('nextTicketId: a floor above the board max wins, a floor below it does not', () => {
  assert.strictEqual(nextTicketId([{ id: 't5' }], 9), 't10');
  assert.strictEqual(nextTicketId([{ id: 't5' }], 0), 't6');
  assert.strictEqual(nextTicketId([{ id: 't5' }], 3), 't6');
  assert.strictEqual(nextTicketId([], 40), 't41');
});

test('ticketTitle: first non-empty line, trimmed and capped; empty → (untitled)', () => {
  assert.strictEqual(ticketTitle('  build the widget\nmore detail'), 'build the widget');
  assert.strictEqual(ticketTitle('\n\n   second-first line'), 'second-first line');
  assert.strictEqual(ticketTitle('   \n  '), '(untitled)');
  assert.strictEqual(ticketTitle(''), '(untitled)');
  const long = 'x'.repeat(200);
  assert.ok(ticketTitle(long).length <= 80 && ticketTitle(long).endsWith('…'));
});

test('titleLine: the same line ticketTitle reads, but UNCAPPED', () => {
  assert.strictEqual(titleLine('  build the widget\nmore detail'), 'build the widget');
  assert.strictEqual(titleLine('\n\n   second-first line'), 'second-first line');
  // The empty answer is '' and not '(untitled)': the placeholder is a display
  // string, and slugging it would mint `tN-untitled` where the caller's
  // empty-slug fallback mints the readable `tN`.
  assert.strictEqual(titleLine('   \n  '), '');
  assert.strictEqual(titleLine(''), '');
  assert.strictEqual(titleLine(null), '');
  assert.strictEqual(titleLine(undefined), '');
  // The whole point: no cap, where ticketTitle cuts at 80.
  const long = `${'x'.repeat(200)}\nsecond`;
  assert.strictEqual(titleLine(long), 'x'.repeat(200));
  assert.strictEqual(ticketTitle(long).length, 78, 'ENTER: the title still caps, so the two genuinely differ');
});

test('extractTaskDir: captures a tasks/<dir> path on ANY line of the spec', () => {
  assert.strictEqual(extractTaskDir('do tasks/25-team-tickets/spec.md now'), 'tasks/25-team-tickets/spec.md');
  assert.strictEqual(extractTaskDir('no path here'), null);
  assert.strictEqual(extractTaskDir(''), null);
  // Artifacts moved out of the repo, so the absolute form must survive WHOLE.
  // `tasks/` occurs inside it, so a bare-pattern-first implementation would
  // silently truncate an absolute path to its tail — the failure this pins.
  const abs = '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/durable-state';
  assert.strictEqual(extractTaskDir(`sweep ${abs} now`), abs);
  assert.strictEqual(extractTaskDir('~/.clodex/projects/api-1a2b3c4d/tasks/foo'),
    '~/.clodex/projects/api-1a2b3c4d/tasks/foo');
});

// THE defect this widening fixes. Measured over the live board at 03:30: six of
// seven queued tickets had taskDir=None, all of them written this way — a title,
// a blank, then the path. The loop reached its verify step, computed a diff (up
// to 78625 bytes) and had nowhere to write it.
test('extractTaskDir: a path under a title — line 3, the natural place — resolves', () => {
  const spec = [
    't320 — the loop hard-fails a finished ticket',
    '',
    '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/taskdir-line1 — the artifact',
    '',
    'Body prose.',
  ].join('\n');
  assert.strictEqual(extractTaskDir(spec),
    '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/taskdir-line1');
  // The bare form, equally far down.
  assert.strictEqual(extractTaskDir('a title\n\nsee tasks/9-foo for the spec'), 'tasks/9-foo');
  // A spec whose FIRST line is blank used to extract null even with the path on
  // line 2: the title comes from the first NON-EMPTY line but the scan read
  // lines[0] literally, so the two disagreed about where the ticket starts.
  assert.strictEqual(extractTaskDir('\ntasks/9-foo — go'), 'tasks/9-foo');
});

// The tie-break, stated so a rewrite cannot quietly pick the other one. It is
// EARLIEST LINE first — not "the absolute form anywhere beats a bare one". A
// whole-text scan applying abs-before-rel globally would return the line-4 path
// below, which changes the answer for a ticket that resolves correctly TODAY.
test('extractTaskDir: the earliest line wins, and abs beats rel only WITHIN a line', () => {
  const twoLines = [
    'tasks/first-one/spec.md — the title',
    'body mentions /Users/x/.clodex/projects/api-1a2b3c4d/tasks/second-one too',
  ].join('\n');
  assert.strictEqual(extractTaskDir(twoLines), 'tasks/first-one/spec.md',
    'the line-1 path wins even though the later one is absolute');
  // Within ONE line the absolute form still wins wherever it sits, because
  // `tasks/` occurs inside it: this is the anti-truncation ordering, unchanged.
  assert.strictEqual(
    extractTaskDir('tasks/bare and /Users/x/.clodex/projects/api-1a2b3c4d/tasks/abs'),
    '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/abs');
});

// The regression this widening could plausibly cause, and the reason the fix is
// line-by-line inside extractTaskDir rather than anywhere near the title.
// The slug sees line 1 and nothing else: it runs on `titleLine`, the first
// NON-EMPTY line, so a path found on line 3 must be invisible to it. If it ever
// is not, a hand's worktree, its branch and the lead's merge target stop
// agreeing, silently.
test('branchSlug: a tasks/ path on a LATER line does not reach the branch name', () => {
  const spec = [
    't321 — trim the output buffer',
    '',
    'Artifact: /Users/x/.clodex/projects/api-1a2b3c4d/tasks/trim-buffer/SPEC.md',
    'Also see tasks/older-work/notes.md for the earlier attempt.',
  ].join('\n');
  // ENTER: the fixture must actually be one where the widening changed the
  // extraction — otherwise this pins the slug over a spec the fix never touched.
  assert.strictEqual(extractTaskDir(spec),
    '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/trim-buffer/SPEC.md',
    'ENTER: the later-line path must be the one extractTaskDir now finds');
  assert.strictEqual(ticketTitle(spec), 't321 — trim the output buffer',
    'ENTER: the title must still be line 1');
  assert.strictEqual(branchSlug(titleLine(spec)), 'trim-the-output-buffer',
    'the branch is slugged from line 1 alone — no path, no line-3 words');
  // The composition production used before t463. Kept beside the live one so a
  // reader cannot mistake the old path for the shipped one, and so the guard
  // holds for both.
  assert.strictEqual(branchSlug(ticketTitle(spec)), 'trim-the-output-buffer',
    'and the pre-t463 composition agrees, since line 1 is under the 80-char cut');
});

// The three branch names below were MINTED, not invented: each is what the
// pre-strip slugger produced for a real dispatch. The caller prepends the real
// ticket id to whatever comes back, so every assertion here is on the half that
// follows it.
test('branchSlug: the task-dir path on the first line is stripped, not slugged', () => {
  // Minted for t302: `t302-tasks-t302-migration-resync-spec-md-the`. The
  // documented dispatch format puts the path on this line, so this is the
  // protocol being followed correctly and still producing a nonsense branch.
  assert.strictEqual(
    branchSlug('tasks/t302-migration-resync/spec.md — the migration re-sync'),
    'the-migration-re-sync');
  const abs = '/Users/x/.clodex/projects/api-1a2b3c4d/tasks/t7-thing/spec.md';
  assert.strictEqual(branchSlug(`${abs} — rebuild the index`), 'rebuild-the-index');
});

test('branchSlug: a LEADING ticket id is dropped — the caller prepends the real one', () => {
  // Duplicate case, minted for t303: `t303-t303-solo-verbs-the-ticket-intents`.
  assert.strictEqual(branchSlug('t303 — solo verbs: the ticket intents'),
    'solo-verbs-the-ticket-intents');
  // WRONG-id case, minted for t305: the lead guessed t306 before the board
  // minted t305, so the branch asserted two different ids and the wrong one was
  // the readable half. This is why the slug must never trust an id in the title.
  assert.strictEqual(branchSlug('t306 — accept-and-retire, merge-gated'),
    'accept-and-retire-merge-gated');
  // Only LEADING. An id inside the prose is part of what the title says.
  assert.strictEqual(branchSlug('revert the t99 regression'), 'revert-the-t99-regression');
  // Not an id: `t` followed by a non-digit, and a bare number.
  assert.strictEqual(branchSlug('trim the buffer'), 'trim-the-buffer');
  assert.strictEqual(branchSlug('305 things'), '305-things');
});

test('branchSlug: a long title truncates on a word boundary, not mid-word', () => {
  // Asserted as an exact value: every bound worth stating here (<= 40, no
  // dangling separator, a prefix of the full slug) is ALSO true of the plain
  // slice(0, 40) this replaced, so a bounds-only test passes against the bug.
  // The mid-word cut is what produced `…-migration-resync-spec-md-the`.
  assert.strictEqual(
    branchSlug('make the branch slugger stop trusting identifiers in titles'),
    'make-the-branch-slugger-stop-trusting');
  // A single word longer than the cap has no boundary to cut on, so the
  // character cap still applies rather than emptying the slug.
  assert.strictEqual(branchSlug('x'.repeat(80)), 'x'.repeat(40));
  assert.strictEqual(branchSlug(`${'y'.repeat(45)} tail`), 'y'.repeat(40));
});

// The defect fixed in t463, in the two shapes it took. Both first lines below
// are real dispatches, and both branch names in the ENTER assertions were
// MINTED — `t462-the-two-a` and `t460-the`. The cause is the ORDER: ticketTitle
// cuts at 80, a dispatch opens with a ~67-char task-dir path, so branchSlug was
// handed ~13 characters of prose and its own 40-char cap could never engage.
test('branchSlug: slugged from the UNTRUNCATED first line, so the 40-char cap engages', () => {
  const t462 = '~/.clodex/projects/wb-wrap-ui-5bc8ce0a/tasks/anchor-slice-guards/ — the two-anchor slice, unguarded at four sites';
  const t460 = '~/.clodex/projects/wb-wrap-ui-5bc8ce0a/tasks/census-rot-and-scope-nits/ — the deleted census survives in two test comments';

  // ENTER: the fixtures must actually reproduce the defect, or everything below
  // pins the fix over specs it never touched. These are what shipped.
  assert.strictEqual(branchSlug(ticketTitle(t462)), 'the-two-a', 'ENTER: t462 minted this');
  assert.strictEqual(branchSlug(ticketTitle(t460)), 'the', 'ENTER: t460 minted this');

  assert.strictEqual(branchSlug(titleLine(t462)), 'the-two-anchor-slice-unguarded-at-four');
  assert.strictEqual(branchSlug(titleLine(t460)), 'the-deleted-census-survives-in-two-test');

  // The cap DOING THE WORK is the fix's signature — "the cap never engages" was
  // the defect. Both slugs are cut, so both are shorter than the full slug of
  // the same line and neither ends mid-word or on a separator.
  for (const line of [t462, t460]) {
    const slug = branchSlug(titleLine(line));
    assert.ok(slug.length <= 40 && slug.length > 35, `cap engaged, not a remnant: ${slug}`);
    assert.ok(!slug.endsWith('-'), 'word-boundary cut leaves no dangling separator');
    assert.ok(line.toLowerCase().replace(/[^a-z0-9]+/g, '-').includes(slug),
      'the cut slug is a prefix-shaped piece of the same line, not a different string');
  }

  // Unbounded input is the price of dropping the 80-char cap, and the existing
  // word-boundary cap is what pays it — no new limit belongs in this path.
  assert.strictEqual(branchSlug(titleLine(`${'word '.repeat(200)}\nsecond line`)),
    Array(8).fill('word').join('-'));
});

test('branchSlug: a title that is ONLY an id or a task dir slugs to empty, not to junk', () => {
  // The caller falls back to the bare ticket id on empty, which is the correct
  // outcome — a branch named for the id alone beats one named for a path.
  assert.strictEqual(branchSlug('t305'), '');
  assert.strictEqual(branchSlug('tasks/t305-foo/spec.md'), '');
  assert.strictEqual(branchSlug(''), '');
  assert.strictEqual(branchSlug(null), '');
  assert.strictEqual(branchSlug(undefined), '');
});

test('countMustFix: "(empty)" and a qualified "none" are placeholders; a sentence opening with "none" is not', () => {
  const cases = [
    ['(empty)', 0],
    ['(none blocking)', 0],
    ['none — blocking', 0],
    ['**(empty)**', 0],
    ['(none this round)', 0],
    ['none of the guards are checked', 1],
    ['- empty string is passed to X', 1],
    ['nonexistent path is rejected', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

test('extractMustFix: a bare "empty" or qualified "none" body is null; a sentence opening with "none" is kept', () => {
  assert.strictEqual(extractMustFix('MUST-FIX: empty'), null);
  assert.strictEqual(extractMustFix('MUST-FIX: none blocking'), null);
  assert.strictEqual(extractMustFix('MUST-FIX: none — blocking'), null);
  assert.strictEqual(extractMustFix('MUST-FIX: none of the guards are checked'), 'none of the guards are checked');
});

test('a one-line verdict with inline bold section headers is unfolded before scanning', () => {
  const text = '**VERDICT**: REWORK. Both fixed, but two new bypasses. **MUST-FIX**: (1) a.js:1: first. (2) b.js:2: second. **NITS**: one nit. **CHECKED**: traced.';
  const scan = scanVerdict(text);
  assert.strictEqual(scan.verdict, 'REWORK');
  assert.strictEqual(scan.mustFixHeaders.length, 1);
  assert.strictEqual(scan.ambiguous, false);
  const mf = extractMustFix(text);
  assert.strictEqual(mf, '1. a.js:1: first.\n2. b.js:2: second.');
  assert.strictEqual(countMustFix(mf), 2);
  assert.deepStrictEqual(mustFixTitles(mf), ['a.js:1: first.', 'b.js:2: second.']);
});

test('a VERDICT line mentioning a header in prose is not unfolded when another line carries a MUST-FIX header', () => {
  const text = '**VERDICT**: ACCEPT. Prior **MUST-FIX**: items all resolved.\n\n**MUST-FIX**: (none)\n\n**CHECKED**: x';
  const scan = scanVerdict(text);
  assert.deepStrictEqual(scan.mustFixHeaders, [3]);
  assert.strictEqual(scan.ambiguous, false);
  assert.strictEqual(countMustFix(extractMustFix(text)), 0);
});

for (const [label, trailer] of [['a NITS section', '**NITS**:\n- rename y'], ['a plain Checked line', 'Checked: tests pass']]) {
  test(`an inline MUST-FIX on the VERDICT line is unfolded beside ${label} on its own line`, () => {
    const text = `**VERDICT**: ACCEPT **MUST-FIX**: the guard is inverted\n\n${trailer}`;
    const scan = scanVerdict(text);
    assert.deepStrictEqual(scan.mustFixHeaders, [1]);
    assert.strictEqual(scan.ambiguous, false);
    assert.strictEqual(extractMustFix(text), 'the guard is inverted');
    assert.strictEqual(countMustFix(extractMustFix(text)), 1);
  });
}

test('an empty inline MUST-FIX on the VERDICT line takes the items on the following lines', () => {
  const text = '**VERDICT**: REWORK. **MUST-FIX**:\n- a\n- b\n\n**NITS**: none';
  assert.strictEqual(extractMustFix(text), '- a\n- b');
  assert.strictEqual(countMustFix(extractMustFix(text)), 2);
});

test('an underscore-bold MUST-FIX on the VERDICT line is not unfolded', () => {
  assert.strictEqual(extractMustFix('**VERDICT**: REWORK. __MUST-FIX__: a'), null);
});

test('an (n) in prose on a line that is not unfolded is not split into items', () => {
  const text = '**VERDICT**: REWORK\n\n**MUST-FIX**:\n- see (1) above and (2) below\n\n**CHECKED**: x';
  assert.strictEqual(countMustFix(extractMustFix(text)), 1);
});

test('an inline bold MUST-FIX off a VERDICT line is prose, not a header', () => {
  const text = '**VERDICT**: ACCEPT\n\n**MUST-FIX**: (none)\n\n**CHECKED**: the **MUST-FIX**: list above is empty.';
  assert.strictEqual(scanVerdict(text).mustFixHeaders.length, 1);
  assert.strictEqual(extractMustFix(text), '(none)');
  assert.strictEqual(countMustFix(extractMustFix(text)), 0);
});

test('a colon inside the bold also unfolds on a VERDICT line', () => {
  assert.strictEqual(extractMustFix('**VERDICT**: REWORK. **MUST-FIX:** x.js:3 broken. **NITS:** none.'), 'x.js:3 broken.');
});

test('a bold MUST-FIX mention without a colon on the VERDICT line is not a second header', () => {
  const text = '**VERDICT**: ACCEPT — no **MUST-FIX** items.\n\n**MUST-FIX**: (none)\n\n**CHECKED**: traced.';
  const scan = scanVerdict(text);
  assert.deepStrictEqual(scan.mustFixHeaders, [3]);
  assert.strictEqual(scan.ambiguous, false);
  assert.strictEqual(scan.verdict, 'ACCEPT');
  assert.strictEqual(countMustFix(extractMustFix(text)), 0);
});

test('an unfolded inline header reports its source line number', () => {
  const scan = scanVerdict('Review of t1.\n\n**VERDICT**: REWORK. **MUST-FIX**: a.js:1 broken. **NITS**: none. **CHECKED**: x.');
  assert.deepStrictEqual(scan.mustFixHeaders, [3]);
  assert.strictEqual(scan.verdicts[0].line, 3);
});

test('an indented VERDICT example is not unfolded into live headers', () => {
  const text = '**VERDICT**: REWORK\n\n**MUST-FIX**:\n- a.js:1 broken\n\n**CHECKED**: an example a reviewer might paste:\n\n    **VERDICT**: ACCEPT. **MUST-FIX**: none.\n';
  assert.strictEqual(extractMustFix(text), '- a.js:1 broken');
  const scan = scanVerdict(text);
  assert.deepStrictEqual(scan.mustFixHeaders, [3]);
  assert.strictEqual(scan.verdict, 'REWORK');
  assert.strictEqual(scan.verdicts.length, 1);
});

test('recordEvent appends to an existing list in call order', () => {
  const t = { id: 't1', events: [{ at: 1, kind: 'add', by: 'lead' }] };
  recordEvent(t, { at: 2, kind: 'start', by: 'lead', to: 'hand-1' });
  recordEvent(t, { at: 3, kind: 'done', by: 'hand-1', round: 1 });
  assert.deepStrictEqual(t.events, [
    { at: 1, kind: 'add', by: 'lead' },
    { at: 2, kind: 'start', by: 'lead', to: 'hand-1' },
    { at: 3, kind: 'done', by: 'hand-1', round: 1 },
  ]);
});

test('recordEvent creates the list on a record without one', () => {
  const t = { id: 't1' };
  recordEvent(t, { at: 5, kind: 'nudge', by: 'ticket-loop' });
  assert.deepStrictEqual(t.events, [{ at: 5, kind: 'nudge', by: 'ticket-loop' }]);
});

test('recordEvent keeps a finite at and defaults any other to now', () => {
  const t = {};
  recordEvent(t, { at: 1234, kind: 'add', by: 'lead' });
  const before = Date.now();
  recordEvent(t, { kind: 'start', by: 'lead' });
  recordEvent(t, { at: NaN, kind: 'done', by: 'hand' });
  recordEvent(t, { at: '99', kind: 'verdict', by: 'rev' });
  const after = Date.now();
  assert.strictEqual(t.events[0].at, 1234);
  for (const e of t.events.slice(1)) assert.ok(e.at >= before && e.at <= after, `${e.kind} at ${e.at}`);
});

test('recordEvent throws on a missing kind or by and records nothing', () => {
  const t = { events: [] };
  assert.throws(() => recordEvent(t, { at: 1, by: 'lead' }), /kind required/);
  assert.throws(() => recordEvent(t, { at: 1, kind: '', by: 'lead' }), /kind required/);
  assert.throws(() => recordEvent(t, { at: 1, kind: 'add' }), /by required/);
  assert.throws(() => recordEvent(t, { at: 1, kind: 'add', by: '' }), /by required/);
  assert.deepStrictEqual(t.events, []);
});

test('recordEvent truncates a string field to 200 chars', () => {
  const t = {};
  recordEvent(t, { at: 1, kind: 'cancel', by: 'lead', reason: 'x'.repeat(300) });
  assert.strictEqual(t.events[0].reason, 'x'.repeat(200));
});

test('recordEvent refuses an object or array field and records nothing', () => {
  const t = { events: [] };
  assert.throws(() => recordEvent(t, { at: 1, kind: 'done', by: 'hand', report: { body: 'r' } }), /report must be a scalar/);
  assert.throws(() => recordEvent(t, { at: 1, kind: 'done', by: 'hand', rounds: [1] }), /rounds must be a scalar/);
  assert.deepStrictEqual(t.events, []);
});

test('ticketTitle keeps the board listing\'s 80-char cap: 77 characters plus an ellipsis', () => {
  assert.strictEqual(ticketTitle('w'.repeat(80)), 'w'.repeat(80));
  assert.strictEqual(ticketTitle('w'.repeat(81)), `${'w'.repeat(77)}…`);
});

function countingStore(home) {
  const reads = [];
  const spyFs = { ...fs, readFileSync: (file, ...rest) => { reads.push(String(file)); return fs.readFileSync(file, ...rest); } };
  const store = createTicketsStore({ fs: spyFs, clodexHome: home });
  return { store, boardReads: (root) => reads.filter((f) => f === store.ticketsPath(root)).length };
}

function writeBoard(store, root, tickets) {
  fs.mkdirSync(path.dirname(store.ticketsPath(root)), { recursive: true });
  fs.writeFileSync(store.ticketsPath(root), JSON.stringify(tickets));
}

test('tickets-store read: two reads of an unchanged board read and parse it once', () => {
  const root = tmpRoot();
  const { store, boardReads } = countingStore(tmpHome());
  writeBoard(store, root, [{ id: 't1', title: 'a' }]);
  const first = store.read(root);
  const second = store.read(root);
  assert.deepStrictEqual(second, [{ id: 't1', title: 'a' }]);
  assert.strictEqual(second, first);
  assert.strictEqual(boardReads(root), 1);
});

test('tickets-store read: a save drops the cached parse and keeps a valid-file marker for the next save', () => {
  const root = tmpRoot();
  const { store, boardReads } = countingStore(tmpHome());
  store.save(root, [{ id: 't1', title: 'old' }]);
  assert.deepStrictEqual(store.read(root), [{ id: 't1', title: 'old' }]);
  const written = [{ id: 't1', title: 'new' }, { id: 't2', title: 'more' }];
  const before = boardReads(root);
  store.save(root, written);
  assert.strictEqual(boardReads(root), before, 'the save trusts the cached stat instead of re-parsing the board');
  const after = store.read(root);
  assert.deepStrictEqual(after, written);
  assert.notStrictEqual(after, written, 'the saved object is not adopted as the cache');
  assert.strictEqual(boardReads(root), before + 1);
  const third = [{ id: 't3' }];
  store.save(root, third);
  const fourth = [{ id: 't4' }];
  store.save(root, fourth);
  assert.strictEqual(boardReads(root), before + 1, 'a save right after a save skips the refuse-check parse');
  fourth[0].id = 'mutated after save';
  assert.deepStrictEqual(store.read(root), [{ id: 't4' }]);
  assert.strictEqual(boardReads(root), before + 2);
});

test('tickets-store read: an external rewrite with a different size is seen', () => {
  const root = tmpRoot();
  const { store } = countingStore(tmpHome());
  writeBoard(store, root, [{ id: 't1' }]);
  assert.deepStrictEqual(store.read(root), [{ id: 't1' }]);
  writeBoard(store, root, [{ id: 't1' }, { id: 't2' }]);
  assert.deepStrictEqual(store.read(root), [{ id: 't1' }, { id: 't2' }]);
});

test('tickets-store read: an external rewrite with the same size and a later mtime is seen', () => {
  const root = tmpRoot();
  const { store } = countingStore(tmpHome());
  const file = store.ticketsPath(root);
  writeBoard(store, root, [{ id: 't1', title: 'aaaa' }]);
  const was = fs.statSync(file);
  assert.deepStrictEqual(store.read(root), [{ id: 't1', title: 'aaaa' }]);
  writeBoard(store, root, [{ id: 't1', title: 'bbbb' }]);
  fs.utimesSync(file, was.atime, new Date(was.mtimeMs + 5000));
  assert.strictEqual(fs.statSync(file).size, was.size);
  assert.deepStrictEqual(store.read(root), [{ id: 't1', title: 'bbbb' }]);
});

test('tickets-store read: a caller mutating the shared parse cannot change what the next reader gets', () => {
  const root = tmpRoot();
  const { store } = countingStore(tmpHome());
  writeBoard(store, root, [{ id: 't1', events: [{ kind: 'add' }] }]);
  const got = store.read(root);
  assert.throws(() => { got[0].state = 'closed'; }, TypeError);
  assert.throws(() => { got[0].events.push({ kind: 'x' }); }, TypeError);
  assert.throws(() => { got.push({ id: 't2' }); }, TypeError);
  const own = store.load(root);
  own[0].state = 'closed';
  own.push({ id: 't2' });
  assert.deepStrictEqual(store.read(root), [{ id: 't1', events: [{ kind: 'add' }] }]);
});

test('tickets-store read: a missing or unparseable board reads as empty, as load does', () => {
  const root = tmpRoot();
  const { store } = countingStore(tmpHome());
  assert.deepStrictEqual(store.read(root), []);
  fs.mkdirSync(path.dirname(store.ticketsPath(root)), { recursive: true });
  fs.writeFileSync(store.ticketsPath(root), '{not json');
  assert.deepStrictEqual(store.read(root), []);
  assert.deepStrictEqual(store.load(root), []);
  fs.writeFileSync(store.ticketsPath(root), '{"a":1}');
  assert.deepStrictEqual(store.read(root), []);
  writeBoard(store, root, [{ id: 't9' }]);
  assert.deepStrictEqual(store.read(root), [{ id: 't9' }]);
});

test('a verdict written on one line ends the must-fix body at the next inline header', () => {
  const cases = [
    ['**VERDICT**: ACCEPT — **MUST-FIX**: (none) — **NITS**: (1) the helper is duplicated in two files', 0],
    ['VERDICT: ACCEPT\nMUST-FIX: (none)\nNITS: the helper is duplicated', 0],
    ['**MUST-FIX**: none — **NITS**: none', 0],
    ['VERDICT: ACCEPT — MUST-FIX: (none) — NITS: (1) the helper is duplicated', 0],
    ['**MUST-FIX**: (none) but the lock is never released — **NITS**: (1) x', 1],
    ['**VERDICT**: ACCEPT — **MUST-FIX**: (1) the lock is never released — **NITS**: (none)', 1],
    ['**VERDICT**: ACCEPT — **MUST-FIX**: none except the lock — **NITS**: (none)', 1],
    ['VERDICT: ACCEPT — MUST-FIX: (1) the lock is never released — NITS: (none)', 1],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(extractMustFix(input)), expected,
      `countMustFix(extractMustFix(${JSON.stringify(input)})) must be ${expected}`);
  }
  assert.strictEqual(extractMustFix('**VERDICT**: ACCEPT — **MUST-FIX**: (1) the lock is never released — **NITS**: (none)'),
    '1. the lock is never released');
  assert.ok(countMustFix(extractMustFix('MUST-FIX:\n(none)\n- the lock is never released')) >= 1,
    'a list item under the placeholder at its own depth is a must-fix');
});

test('the must-fix placeholder words, and the qualified forms that are not placeholders', () => {
  const cases = [
    ['none', 0], ['(none)', 0], ['none.', 0], ['n/a', 0], ['-', 0], ['0', 0],
    ['no must-fixes', 0], ['No must-fix.', 0], ['nothing', 0], ['(none) —', 0], ['none;', 0],
    ['`(none)` |', 0],
    ['(none) but see below', 1], ['none except X', 1], ['none, but the lock leaks', 1],
    ['(none)\n- the lock is never released', 1],
    ['(none)\n\n  - **MF1** — traced.', 0],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(countMustFix(input), expected,
      `countMustFix(${JSON.stringify(input)}) must be ${expected}`);
  }
});

test('a one-line REWORK verdict is still REWORK', () => {
  const scan = scanVerdict('VERDICT: REWORK — MUST-FIX: (1) the lock is never released — NITS: (none)');
  assert.strictEqual(scan.verdict, 'REWORK');
  assert.strictEqual(scan.ambiguous, false);
  assert.deepStrictEqual(scan.mustFixHeaders, [1]);
});

test('t2379: suiteProvenance survives a save and reload, and an absent or malformed one loads as null/null', () => {
  const store = createTicketsStore({ clodexHome: tmpHome() });
  const root = tmpRoot();
  const verify = {
    at: '2026-11-23T06:00:00.000Z', decidedBy: 'box', outcome: 'pass', totals: { pass: 5, fail: 0, tests: 5 }, treeHash: 'a'.repeat(40),
    runner: 'runner-1', jobId: 'job-1', definitionHash: 'd'.repeat(64), image: 'sha256:e', fallback: null, fallbackCode: null, fallbackClass: null,
  };
  const postMerge = { ...verify, decidedBy: 'home', runner: null, jobId: null, image: null, definitionHash: null, fallback: 'runner unreachable', fallbackCode: 7, fallbackClass: 'unreachable' };
  store.save(root, [
    { id: 't1', suiteProvenance: { verify, postMerge } },
    { id: 't2' },
    { id: 't3', suiteProvenance: 'garbage' },
    { id: 't4', suiteProvenance: { verify: { decidedBy: 'moon' }, postMerge: [1] } },
  ]);
  const loaded = store.load(root);
  assert.deepStrictEqual(loaded.map((t) => t.id), ['t1', 't2', 't3', 't4'], 'ENTER: every row loaded');
  assert.deepStrictEqual(loaded.map(suiteProvenanceOf), [
    { verify, postMerge },
    { verify: null, postMerge: null },
    { verify: null, postMerge: null },
    { verify: null, postMerge: null },
  ]);
  assert.deepStrictEqual(loaded[0].suiteProvenance, { verify, postMerge });
  assert.deepStrictEqual(loaded[2].suiteProvenance, { verify: null, postMerge: null });
  assert.deepStrictEqual(store.read(root)[3].suiteProvenance, { verify: null, postMerge: null });
});

const countOf = (text) => countMustFix(extractMustFix(text));

test('an ACCEPT whose "(none)" is followed by a sentence and unindented bullets has zero must-fixes', () => {
  const text = [
    '**VERDICT**: ACCEPT',
    '',
    '**MUST-FIX**: (none)',
    '',
    'The earlier item is closed.',
    '- **Table filled**: every entry is present.',
    '- **Removal handled**: a deleted file is still selected.',
    '',
    'The new cases bite.',
    '- **Exact match**: an extra name fails too.',
    '',
    '**NITS**:',
    '1. a stale comment',
  ].join('\n');
  const body = extractMustFix(text);
  assert.match(body, /^- \*\*Exact match\*\*/m, 'ENTER: the unindented bullets are in the must-fix body');
  assert.strictEqual(countMustFix(body), 0);
  assert.deepStrictEqual(mustFixTitles(body), []);
});

test('deliberate cost: real must-fixes listed after "(none)" and a sentence are not counted, so that ACCEPT merges', () => {
  assert.strictEqual(countOf('VERDICT: ACCEPT\n\nMUST-FIX: (none)\n\nThese still need doing:\n- the lock is never released\n- the guard is inverted'), 0);
});

test('each none marker spelling opens an empty must-fix section; a lone dash above more text does not', () => {
  const cases = [
    ['(none)', 0], ['none', 0], ['None.', 0], ['[none]', 0], ['**(none)**', 0], ['(none) —', 0],
    ['(none blocking)', 0], ['n/a', 0], ['nothing', 0], ['(empty)', 0], ['0', 0], ['no must-fixes', 0],
    ['-', 2], ['—', 2], ['---', 2],
  ];
  for (const [marker, expected] of cases) {
    const text = `VERDICT: ACCEPT\n\nMUST-FIX:\n${marker}\n\nWhy it is clean.\n- a\n- b\n\nCHECKED: x`;
    assert.strictEqual(countOf(text), expected, `${JSON.stringify(marker)} must count ${expected}`);
  }
});

test('bullets under the heading after a none marker are not must-fixes', () => {
  const cases = [
    ['VERDICT: ACCEPT\n\nMUST-FIX: (none)\n\nNITS:\n- a\n- b', 0],
    ['VERDICT: ACCEPT\n\nMUST-FIX:\n-\n\nNITS:\n- a\n- b', 0],
  ];
  for (const [text, expected] of cases) assert.strictEqual(countOf(text), expected, JSON.stringify(text));
});

test('a must-fix section with no none marker counts its bullets', () => {
  const cases = [
    ['VERDICT: ACCEPT\n\nMUST-FIX:\n- a\n- b\n- c', 3],
    ['VERDICT: ACCEPT\n\nMUST-FIX:\nTwo defects remain.\nBoth are in the parser.\n- a\n- b', 2],
  ];
  for (const [text, expected] of cases) assert.strictEqual(countOf(text), expected, JSON.stringify(text));
});

test('a REWORK with a none marker stays a REWORK with zero must-fixes', () => {
  const text = 'VERDICT: REWORK\n\nMUST-FIX: (none)\n\nNITS:\n- a';
  assert.strictEqual(scanVerdict(text).verdict, 'REWORK');
  assert.strictEqual(scanVerdict(text).ambiguous, false);
  assert.strictEqual(extractMustFix(text), '(none)');
  assert.strictEqual(countOf(text), 0);
});

for (const row of [
  { name: 'malformed', bytes: '{ not json', says: (f) => `tickets board at ${f} is not valid JSON; refusing to overwrite` },
  { name: 'non-array', bytes: '{}', says: (f) => `tickets board at ${f} is not an array; refusing to overwrite` },
  { name: 'busy', bytes: '[{"id":"t1"}]', code: 'EBUSY', says: (f) => `the board could not be read; nothing was changed (EBUSY on ${f})` },
  { name: 'out-of-handles', bytes: '[{"id":"t1"}]', code: 'EMFILE', says: (f) => `the board could not be read; nothing was changed (EMFILE on ${f})` },
]) {
  test(`tickets-store loadForSave: a ${row.name} board throws where load and read answer an empty one`, () => {
    const home = tmpHome();
    const root = tmpRoot();
    let fail = row.code || null;
    const store = createTicketsStore({
      clodexHome: home,
      fs: { ...fs, readFileSync: (...a) => { if (fail) throw Object.assign(new Error(fail), { code: fail }); return fs.readFileSync(...a); } },
    });
    const file = store.ticketsPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, row.bytes);

    assert.throws(() => store.loadForSave(root), (e) => e.boardUnread === true && e.message === row.says(file));
    assert.deepStrictEqual([store.load(root), store.read(root)], [[], []], 'the lenient reads are as before');
    if (row.code) {
      fail = null;
      assert.deepStrictEqual(store.loadForSave(root), [{ id: 't1' }], 'the next read answers the board');
    }
  });
}

test('tickets-store loadForSave: a missing board is an empty one', () => {
  const store = createTicketsStore({ clodexHome: tmpHome() });
  assert.deepStrictEqual(store.loadForSave(tmpRoot()), []);
});

test('tickets-store: restore and the archive pass refuse an unreadable board and leave board and archive untouched', () => {
  const root = tmpRoot();
  let fail = false;
  const store = createTicketsStore({
    clodexHome: tmpHome(),
    fs: { ...fs, readFileSync: (f, ...a) => { if (fail && path.basename(f) === 'tickets.json') throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }); return fs.readFileSync(f, ...a); } },
  });
  store.save(root, [{ id: 't1', state: 'cancelled', closedAt: 1 }]);
  store.appendArchive(root, [{ id: 't2', state: 'done' }]);
  const seen = () => [store.ticketsPath(root), store.archivePath(root)].map((f) => fs.readFileSync(f, 'utf8'));
  const before = seen();
  fail = true;
  for (const act of [() => store.restore(root, 't2'), () => store.archiveOldTickets(root)]) {
    assert.throws(act, /^Error: the board could not be read; nothing was changed \(EMFILE on /);
  }
  assert.deepStrictEqual(seen(), before);
  fail = false;
  assert.strictEqual(store.restore(root, 't2').id, 't2');
  assert.deepStrictEqual(store.load(root).map((t) => t.id), ['t1', 't2']);
});
