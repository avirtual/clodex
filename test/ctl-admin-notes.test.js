'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const contextsFileLib = require('../cli/src/contexts');
const { initStores } = require('../stores');
const { createCtlAdminNotes } = require('../ctl-admin-notes');
const { mkTmpRoot } = require('./lib/tmp-roots');

const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const T0 = 1800000000000;
const MIN = 60000;
const DEST = 'user@box';
const TOKEN = 'tok-made-up-1';
const ID1 = '11111111-1111-4111-8111-111111111111';
const AT = '2027-01-15T08:01:00.000Z';
const BODY_7 = 'At the end of admin run 7, requested by seat hand-1, the saved context "box" held no wire token, so access with a token was not confirmed. '
  + 'The run may have failed; its result says how it ended. '
  + 'Check that "box" still names the SSH destination you intend. '
  + 'If it does, enroll it from your terminal: clodexctl patch node --read-wire-token -- box';
const KEY_7911 = '7ff24064d5b17da16636848fb763857860f1165e87b74d556aa48fa39a6c6a2f';

const allLines = [];
const allRoots = [];

function rig({ contexts = { box: { ssh: DEST, remotePort: 7911 } }, over = {} } = {}) {
  const root = mkTmpRoot('clodex-ctl-notes-');
  allRoots.push(root);
  const { notifications } = initStores(mkTmpRoot('clodex-ctl-notes-store-'), { log: quiet, registryDir: mkTmpRoot('clodex-ctl-notes-seed-') });
  const rowsFile = path.join(root, 'rows.json');
  const runsDir = path.join(root, 'ctl-runs');
  const contextsFile = path.join(root, 'contexts.json');
  const lines = [];
  const say = (level) => (...args) => { lines.push([level, ...args].join(' ')); allLines.push(args.join(' ')); };
  const r = {
    root, rowsFile, runsDir, contextsFile, notifications, lines, clock: T0, osNotes: [], timers: [], armed: 0, cleared: 0, ids: 0,
  };
  r.saveContexts = (c) => contextsFileLib.save({ current: null, contexts: c }, contextsFile);
  r.saveContexts(contexts);
  fs.mkdirSync(runsDir);
  r.record = (n, rec) => fs.writeFileSync(path.join(runsDir, `${n}.json`), JSON.stringify({ hostRun: ID1, ctx: 'box', outcome: 'running', ...rec }));
  r.rows = () => (fs.existsSync(rowsFile) ? JSON.parse(fs.readFileSync(rowsFile, 'utf8')) : []);
  r.words = () => lines.map((l) => l.split(' ').pop());
  const deps = {
    rowsFile, runsDir,
    loadContexts: () => contextsFileLib.loadOrEmpty(contextsFile, { readOnly: true }),
    notifications: { add: (n) => notifications.add(n) },
    notifyOS: (spec) => r.osNotes.push(spec),
    log: { info: say('info'), warn: say('warn') },
    now: () => r.clock,
    randomUUID: () => { r.ids += 1; return `${String(r.ids).repeat(8).slice(0, 8)}-1111-4111-8111-111111111111`; },
    randomBytes: (n) => Buffer.alloc(n, 0xab),
    setTimeout: (fn, ms) => {
      const t = { fn, ms, unrefd: 0, unref() { t.unrefd += 1; } };
      r.timers.push(t);
      r.armed += 1;
      return t;
    },
    clearTimeout: (t) => { r.cleared += 1; r.timers = r.timers.filter((x) => x !== t); },
    ...over,
  };
  r.restart = () => { r.notes = createCtlAdminNotes(deps); };
  r.restart();
  r.fire = () => { const t = r.timers.shift(); t.fn(); };
  r.open = (ctx = 'box') => r.notes.open({ seat: 'hand-1', ctx, verb: 'deploy' });
  return r;
}

const ticks = (r, n) => { for (let i = 0; i < n; i++) r.notes.pass({ timer: true }); };
const ENDED = { outcome: 'ok', enrollmentAt: AT };

test('ctl-admin-notes N1: an ended run with the enrollment fact writes one note, then drops the row, then notifies', () => {
  const order = [];
  const r = rig({
    over: {
      notifyOS: (spec) => order.push(['notify', r.rows().length, r.notifications.list().length, spec]),
      notifications: { add: (n) => { order.push(['add', r.rows().length, r.notifications.list().length]); return r.notifications.add(n); } },
    },
  });
  assert.strictEqual(r.open(), ID1);
  r.record(7, ENDED);
  r.notes.pass();
  assert.deepStrictEqual(r.notifications.list().map((n) => [n.from, n.author, n.kind, n.workspaceId, n.sourceId, n.body]), [
    ['Clodex (app)', 'host', 'enrollment', null, `ctl-run:${ID1}`, BODY_7],
  ]);
  assert.deepStrictEqual(r.rows(), []);
  assert.deepStrictEqual(order, [
    ['add', 1, 0],
    ['notify', 0, 1, { title: 'Clodex', body: 'Admin run on "box" could not confirm authenticated access. Details are in Requests.', silent: false }],
  ]);
  assert.deepStrictEqual(r.lines, ['info ctl-admin run 7 on "box" by seat hand-1: noted']);
});

const TABLE = [
  { name: 'no record, 9 minutes', age: 9, left: 1, words: [], notes: 0 },
  { name: 'no record, 10 minutes', age: 10, left: 0, words: ['no-record'], notes: 0 },
  { name: 'no record, launcher ended', age: 0, launcherEnded: true, left: 0, words: ['no-record'], notes: 0 },
  { name: 'ended ok with the fact', age: 1, rec: { outcome: 'ok', enrollmentAt: AT }, left: 0, words: ['noted'], notes: 1 },
  { name: 'ended unknown with the fact', age: 1, rec: { outcome: 'unknown', enrollmentAt: AT }, left: 0, words: ['noted'], notes: 1 },
  { name: 'ended without the fact', age: 1, rec: { outcome: 'failed' }, left: 0, words: ['no-event'], notes: 0 },
  { name: 'running with the fact, 49 minutes', age: 49, rec: { enrollmentAt: AT }, left: 1, words: [], notes: 0 },
  { name: 'running without the fact, 49 minutes, 100 timer passes', age: 49, ticks: 100, rec: {}, left: 1, words: [], notes: 0 },
  { name: 'running with the fact, 50 minutes', age: 50, rec: { enrollmentAt: AT }, left: 0, words: ['noted'], notes: 1 },
  { name: 'running without the fact, 50 minutes, 1 timer pass', age: 50, ticks: 1, rec: {}, left: 1, words: [], notes: 0 },
  { name: 'running without the fact, 50 minutes, 100 timer passes', age: 50, ticks: 100, rec: {}, left: 0, words: ['expired'], notes: 0 },
];
for (const row of TABLE) {
  test(`ctl-admin-notes N2: ${row.name}`, () => {
    const r = rig();
    r.open();
    if (row.launcherEnded) r.notes.launcherEnded(ID1);
    if (row.rec) r.record(7, row.rec);
    r.clock = T0 + row.age * MIN;
    if (row.ticks) ticks(r, row.ticks);
    else r.notes.pass();
    assert.deepStrictEqual([r.rows().length, r.words(), r.notifications.list().length], [row.left, row.words, row.notes]);
  });
}

test('ctl-admin-notes N3: unreadable contexts keep the row, and a later readable file writes the note', () => {
  const r = rig();
  r.open();
  r.record(7, ENDED);
  fs.writeFileSync(r.contextsFile, '{ not json');
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.notifications.list().length, r.lines], [1, 0, []]);
  r.saveContexts({ box: { ssh: DEST, remotePort: 7911 } });
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.notifications.list().map((n) => n.body)], [0, [BODY_7]]);
});

const CHECKS = [
  { name: 'context removed', contexts: { other: { ssh: DEST, remotePort: 7911 } }, word: 'removed' },
  { name: 'ssh changed', contexts: { box: { ssh: 'user@box2', remotePort: 7911 } }, word: 'moved' },
  { name: 'port changed', contexts: { box: { ssh: DEST, remotePort: 7912 } }, word: 'moved' },
  { name: 'port dropped', contexts: { box: { ssh: DEST } }, word: 'moved' },
  { name: 'no ssh any more', contexts: { box: { ssm: { target: 'i-madeup' } } }, word: 'moved' },
  { name: 'token present', contexts: { box: { ssh: DEST, remotePort: 7911, token: TOKEN } }, word: 'enrolled' },
];
for (const row of CHECKS) {
  test(`ctl-admin-notes N3: ${row.name} closes the row with its word and no note`, () => {
    const r = rig();
    r.open();
    r.record(7, ENDED);
    r.saveContexts(row.contexts);
    r.notes.pass();
    assert.deepStrictEqual([r.rows(), r.notifications.list(), r.osNotes], [[], [], []]);
    assert.deepStrictEqual(r.lines, [`info ctl-admin run 7 on "box" by seat hand-1: ${row.word}`]);
  });
}

test('ctl-admin-notes N3: the default port written out is the same destination as no port', () => {
  const r = rig({ contexts: { box: { ssh: DEST } } });
  r.open();
  r.record(7, ENDED);
  r.saveContexts({ box: { ssh: DEST, remotePort: '7900' } });
  r.notes.pass();
  assert.deepStrictEqual(r.words(), ['noted']);
});

test('ctl-admin-notes N4: a second pass after the note writes nothing', () => {
  const r = rig();
  r.open();
  r.record(7, ENDED);
  r.notes.pass();
  r.notes.pass();
  assert.deepStrictEqual([r.notifications.list().length, r.osNotes.length, r.words()], [1, 1, ['noted']]);
});

test('ctl-admin-notes N4: a row left open beside its stored note is dropped without a second note or notification', () => {
  const r = rig();
  r.open();
  r.record(7, ENDED);
  r.notifications.add({ from: 'Clodex (app)', author: 'host', body: 'before the stop', sourceId: `ctl-run:${ID1}` });
  r.notes.pass();
  assert.deepStrictEqual([r.rows(), r.notifications.list().map((n) => n.body), r.osNotes, r.words()], [[], ['before the stop'], [], ['dup']]);
});

test('ctl-admin-notes N4: a row that could not be dropped after its note is not noted again once the operator deletes the note', (t) => {
  const r = rig();
  r.open();
  r.record(7, ENDED);
  const real = fs.renameSync;
  const stuck = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === r.rowsFile) throw new Error('made-up');
    return real(from, to);
  });
  r.notes.pass();
  r.notifications.remove(r.notifications.list()[0].id);
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.notifications.list().length, r.osNotes.length], [1, 0, 1]);
  stuck.mock.restore();
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.notifications.list().length, r.osNotes.length], [0, 0, 1]);
  assert.deepStrictEqual(r.words(), ['rows-unwritable', 'noted']);
  assert.deepStrictEqual(fs.readdirSync(r.root).sort(), ['contexts.json', 'ctl-runs', 'rows.json']);
});

test('ctl-admin-notes N4: a pass asked for while a note is being written does not run inside it', () => {
  const r = rig();
  r.open();
  r.record(7, ENDED);
  let asked = 0;
  r.notifications.onChange(() => { asked += 1; r.notes.pass(); });
  r.notes.pass();
  assert.deepStrictEqual([asked, r.words(), r.notifications.list().length], [1, ['noted'], 1]);
});

test('ctl-admin-notes N5: a store that throws keeps the row, and the next pass writes one note', () => {
  let broken = true;
  const r = rig({ over: { notifications: { add: (n) => { if (broken) throw new Error('made-up'); return r.notifications.add(n); } } } });
  r.open();
  r.record(7, ENDED);
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.osNotes, r.lines], [1, [], []]);
  broken = false;
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.osNotes.length, r.notifications.list().map((n) => n.body)], [0, 1, [BODY_7]]);
});

test('ctl-admin-notes: the note for a failed run names the run, the seat, the context and the command, and claims no install', () => {
  const r = rig();
  assert.strictEqual(r.open(), ID1);
  r.record(7, { outcome: 'failed', exitCode: 3, enrollmentAt: AT });
  r.notes.pass();
  const bodies = r.notifications.list().map((n) => n.body);
  assert.strictEqual(bodies.length, 1, 'ENTER: one note');
  for (const part of ['admin run 7', 'seat hand-1', '"box"', 'clodexctl patch node --read-wire-token -- box']) {
    assert.ok(bodies[0].includes(part), part);
  }
  assert.doesNotMatch(bodies[0], /installed/);
});

test('ctl-admin-notes N6: a missing runs folder is no record', () => {
  const r = rig();
  r.open();
  fs.rmdirSync(r.runsDir);
  r.notes.launcherEnded(ID1);
  r.notes.pass();
  assert.deepStrictEqual(r.lines, ['info ctl-admin run on "box" by seat hand-1: no-record']);
});

test('ctl-admin-notes N6: a runs folder that cannot be listed keeps the row', () => {
  const r = rig();
  r.open();
  fs.rmdirSync(r.runsDir);
  fs.writeFileSync(r.runsDir, 'a file');
  r.notes.launcherEnded(ID1);
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.lines], [1, []]);
});

test('ctl-admin-notes N6: a record that does not parse keeps an unmatched row, and does not hide a match', () => {
  const r = rig();
  r.open();
  fs.writeFileSync(path.join(r.runsDir, '9.json'), '{ "hostRun"');
  r.notes.launcherEnded(ID1);
  r.clock = T0 + 11 * MIN;
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.lines], [1, []]);
  r.record(7, ENDED);
  r.notes.pass();
  assert.deepStrictEqual(r.notifications.list().map((n) => n.body), [BODY_7]);
});

test('ctl-admin-notes N6: a record with the id but another context is not the record', () => {
  const r = rig({ contexts: { box: { ssh: DEST, remotePort: 7911 }, other: { ssh: DEST } } });
  r.open();
  r.record(7, { ...ENDED, ctx: 'other' });
  r.notes.launcherEnded(ID1);
  r.notes.pass();
  assert.deepStrictEqual([r.words(), r.notifications.list()], [['no-record'], []]);
});

test('ctl-admin-notes N6: a record of another run is not the record', () => {
  const r = rig();
  r.open();
  r.record(7, { ...ENDED, hostRun: null });
  r.notes.launcherEnded(ID1);
  r.notes.pass();
  assert.deepStrictEqual([r.words(), r.notifications.list()], [['no-record'], []]);
});

test('ctl-admin-notes N6: files not named by a run number are ignored, broken or matching', () => {
  const r = rig();
  r.open();
  for (const name of ['0', '07', 'box', '7.123.tmp', '-7']) r.record(name, ENDED);
  fs.writeFileSync(path.join(r.runsDir, '7.json.123.tmp'), '{');
  fs.writeFileSync(path.join(r.runsDir, 'box.lock'), '{');
  fs.writeFileSync(path.join(r.runsDir, 'x.json'), '{');
  r.notes.launcherEnded(ID1);
  r.notes.pass();
  assert.deepStrictEqual([r.words(), r.notifications.list()], [['no-record'], []]);
});

test('ctl-admin-notes N6: the number is the file name\'s, the seat is the row\'s', () => {
  const r = rig();
  r.open();
  r.record(31, { ...ENDED, seq: 99, n: 99, seat: 'someone-else' });
  r.notes.pass();
  assert.strictEqual(r.notifications.list()[0].body, BODY_7.replace('admin run 7,', 'admin run 31,'));
});

test('ctl-admin-notes N7: passes without the timer never expire a running row, the 100th timer pass does', () => {
  const r = rig();
  r.open();
  r.record(7, {});
  r.clock = T0 + 51 * MIN;
  for (let i = 0; i < 200; i++) r.notes.pass();
  assert.strictEqual(r.rows().length, 1);
  ticks(r, 99);
  assert.strictEqual(r.rows().length, 1);
  ticks(r, 1);
  assert.deepStrictEqual([r.rows(), r.words(), r.notifications.list()], [[], ['expired'], []]);
});

test('ctl-admin-notes N7: the same running row with the fact is checked at once', () => {
  const r = rig();
  r.open();
  r.record(7, { enrollmentAt: AT });
  r.clock = T0 + 51 * MIN;
  r.notes.pass();
  assert.deepStrictEqual([r.words(), r.notifications.list().length], [['noted'], 1]);
});

const UNDETERMINED = [
  { name: 'a record that does not parse', spoil: (r) => fs.writeFileSync(path.join(r.runsDir, '9.json'), '') },
  { name: 'a folder that cannot be listed', spoil: (r) => { fs.rmdirSync(r.runsDir); fs.writeFileSync(r.runsDir, 'a file'); } },
];
const undeterminedRig = (spoil, minutes) => {
  const r = rig();
  r.open();
  r.notes.launcherEnded(ID1);
  spoil(r);
  r.clock = T0 + minutes * MIN;
  return r;
};
for (const { name, spoil } of UNDETERMINED) {
  test(`ctl-admin-notes N7: with ${name}, a row without a record stays at 49 minutes after 100 timer passes`, () => {
    const r = undeterminedRig(spoil, 49);
    ticks(r, 100);
    assert.deepStrictEqual([r.rows().length, r.lines], [1, []]);
  });

  test(`ctl-admin-notes N7: with ${name}, a row without a record stays at 51 minutes after 99 timer passes and closes on the 100th`, () => {
    const r = undeterminedRig(spoil, 51);
    for (let i = 0; i < 200; i++) r.notes.pass();
    ticks(r, 99);
    assert.deepStrictEqual([r.rows().length, r.lines], [1, []]);
    ticks(r, 1);
    assert.deepStrictEqual([r.rows(), r.lines, r.notifications.list(), r.osNotes], [[], ['info ctl-admin run on "box" by seat hand-1: undetermined'], [], []]);
  });
}

test('ctl-admin-notes N7: a row with a record is not ended as undetermined by another record that does not parse', () => {
  for (const [rec, word] of [[{}, 'expired'], [ENDED, 'noted'], [{ outcome: 'failed' }, 'no-event']]) {
    const r = undeterminedRig(UNDETERMINED[0].spoil, 51);
    ticks(r, 99);
    r.record(7, rec);
    ticks(r, 1);
    assert.deepStrictEqual([r.rows(), r.words()], [[], [word]]);
  }
});

const LONG = 'a'.repeat(65);
const SSH_ENTRY = { ssh: DEST, remotePort: 7911 };
const REFUSALS = [
  { name: 'verb restart', run: { verb: 'restart' } },
  { name: 'ctx -h', run: { ctx: '-h' } },
  { name: 'ctx __proto__', run: { ctx: '__proto__' } },
  { name: 'ctx constructor', run: { ctx: 'constructor' } },
  { name: 'ctx prototype', run: { ctx: 'prototype' } },
  { name: 'ctx of two dots', run: { ctx: '..' } },
  { name: 'ctx of 65 characters', run: { ctx: LONG } },
  { name: 'seat of 65 characters', run: { seat: LONG } },
  { name: 'seat of two dots', run: { seat: '..' } },
  { name: 'ctx not in the contexts file', run: { ctx: 'absent' } },
  { name: 'an inherited name not in the contexts file', run: { ctx: 'toString' } },
  { name: 'an ssm entry', run: { ctx: 'ssm-node' } },
  { name: 'an ssh entry with another deploy host', run: { ctx: 'split' } },
  { name: 'a docker deploy over ssh', run: { ctx: 'dock' } },
  { name: 'unreadable contexts', contextsText: 'not json', words: ['contexts-unreadable'] },
  { name: '50 rows open', rows: 50, words: ['rows-full'] },
  { name: 'no argument', whole: undefined, words: ['open-failed'] },
];
const OFFERED = ['-h', '__proto__', 'constructor', 'prototype', '..', LONG, 'box'];
const allContexts = () => {
  const contexts = {
    'ssm-node': { ssm: { target: 'i-madeup' } },
    split: { ssh: DEST, deploy: { flavor: 'ssh', host: 'user@box2' } },
    dock: { ssh: DEST, deploy: { flavor: 'docker' } },
  };
  for (const name of OFFERED) Object.defineProperty(contexts, name, { value: SSH_ENTRY, enumerable: true });
  return contexts;
};
const seedRow = (i) => ({ id: `seed-${i}`, seat: 'hand-1', ctx: 'box', verb: 'deploy', startedAt: T0, salt: 'aa', destKey: 'bb', launcherEnded: false });
const seed = (r, n) => fs.writeFileSync(r.rowsFile, JSON.stringify(Array.from({ length: n }, (_, i) => seedRow(i))));

test('ctl-admin-notes N8: the refusal table offers every refused name as a real ssh entry', () => {
  const r = rig({ contexts: allContexts() });
  const { contexts } = contextsFileLib.loadOrEmpty(r.contextsFile, { readOnly: true });
  for (const name of OFFERED) {
    assert.ok(Object.hasOwn(contexts, name) && contexts[name].ssh === DEST, `ENTER: ${name.slice(0, 12)}`);
  }
});

for (const row of REFUSALS) {
  test(`ctl-admin-notes N8: open refuses ${row.name} and leaves the file as it was`, () => {
    const r = rig({ contexts: allContexts() });
    seed(r, row.rows || 1);
    if (row.contextsText) fs.writeFileSync(r.contextsFile, row.contextsText);
    const before = fs.readFileSync(r.rowsFile, 'utf8');
    const arg = 'whole' in row ? row.whole : { seat: 'hand-1', ctx: 'box', verb: 'deploy', ...row.run };
    assert.strictEqual(r.notes.open(arg), null);
    assert.strictEqual(fs.readFileSync(r.rowsFile, 'utf8'), before);
    assert.deepStrictEqual([r.words(), r.armed], [row.words || [], 0]);
  });
}

test('ctl-admin-notes N8: open writes exactly the eight keys, and neither the destination nor the port', () => {
  const r = rig();
  assert.strictEqual(r.notes.open({ seat: 'hand-1', ctx: 'box', verb: 'upgrade' }), ID1);
  assert.deepStrictEqual(r.rows(), [{
    id: ID1, seat: 'hand-1', ctx: 'box', verb: 'upgrade', startedAt: 1800000000000,
    salt: 'abababababababababababababababab', destKey: KEY_7911, launcherEnded: false,
  }]);
  const text = fs.readFileSync(r.rowsFile, 'utf8');
  assert.ok(!text.includes('user@box') && !text.includes('7911'));
  assert.strictEqual(fs.statSync(r.rowsFile).mode & 0o777, 0o600);
});

test('ctl-admin-notes N8: a 50th row is accepted', () => {
  const r = rig();
  seed(r, 49);
  assert.strictEqual(r.open(), ID1);
  assert.strictEqual(r.rows().length, 50);
});

test('ctl-admin-notes N8: a folder that does not exist is not created, and open answers null', () => {
  const r = rig();
  const dir = path.join(r.root, 'absent');
  const notes = createCtlAdminNotes({
    rowsFile: path.join(dir, 'rows.json'), runsDir: r.runsDir, loadContexts: () => ({ contexts: { box: SSH_ENTRY } }),
    notifications: r.notifications, notifyOS: () => {}, log: quiet,
  });
  assert.strictEqual(notes.open({ seat: 'hand-1', ctx: 'box', verb: 'deploy' }), null);
  assert.strictEqual(fs.existsSync(dir), false);
});

test('ctl-admin-notes N9: start arms nothing without a row, open arms, and 100 firings are timer passes', () => {
  const r = rig();
  r.notes.start();
  assert.strictEqual(r.armed, 0);
  r.open();
  assert.deepStrictEqual(r.timers.map((t) => [t.ms, t.unrefd]), [[30000, 1]]);
  r.record(7, {});
  r.clock = T0 + 51 * MIN;
  for (let i = 0; i < 99; i++) r.fire();
  assert.deepStrictEqual([r.rows().length, r.timers.length, r.armed], [1, 1, 100]);
  r.fire();
  assert.deepStrictEqual([r.rows().length, r.timers.length, r.armed, r.words()], [0, 0, 100, ['expired']]);
});

test('ctl-admin-notes N9: start makes a pass and arms one timer for a row that is left', () => {
  const r = rig();
  seed(r, 1);
  r.notes.start();
  r.notes.start();
  assert.deepStrictEqual([r.timers.length, r.armed], [1, 1]);
  r.clock = T0 + 10 * MIN;
  r.notes.start();
  assert.deepStrictEqual([r.words(), r.timers.length, r.cleared], [['no-record'], 0, 1]);
});

test('ctl-admin-notes N9: stop clears the timer and nothing arms it again before the next start', () => {
  const r = rig();
  r.open();
  r.notes.stop();
  assert.deepStrictEqual([r.timers.length, r.cleared], [0, 1]);
  r.open();
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.timers.length], [2, 0]);
  r.notes.start();
  assert.strictEqual(r.timers.length, 1);
});

test('ctl-admin-notes N10: a spawn that failed takes its own row away', () => {
  const r = rig();
  const first = r.open();
  const second = r.open();
  r.notes.spawnFailed(first);
  assert.deepStrictEqual([r.rows().map((x) => x.id), r.timers.length], [[second], 1]);
  r.notes.spawnFailed(second);
  assert.deepStrictEqual([r.rows(), r.timers.length, r.lines], [[], 0, []]);
});

test('ctl-admin-notes N10: launcherEnded sets one row\'s flag, and an unknown id leaves the file as it was', () => {
  const r = rig();
  const first = r.open();
  r.open();
  r.notes.launcherEnded(first);
  assert.deepStrictEqual(r.rows().map((x) => x.launcherEnded), [true, false]);
  fs.writeFileSync(r.rowsFile, JSON.stringify(r.rows()));
  const before = fs.readFileSync(r.rowsFile, 'utf8');
  r.notes.launcherEnded('unknown');
  r.notes.spawnFailed('unknown');
  assert.strictEqual(fs.readFileSync(r.rowsFile, 'utf8'), before);
});

for (const [name, text] of [['not JSON', '{ nope'], ['not an array', '{"id":1}']]) {
  test(`ctl-admin-notes N11: a rows file that is ${name} is no rows, is logged once, and the next open replaces it`, () => {
    const r = rig();
    fs.writeFileSync(r.rowsFile, text);
    r.notes.start();
    r.notes.pass();
    assert.deepStrictEqual([r.lines, r.armed, fs.readFileSync(r.rowsFile, 'utf8')], [['warn ctl-admin rows-unreadable'], 0, text]);
    r.open();
    assert.strictEqual(r.rows().length, 1);
  });
}

test('ctl-admin-notes N11: an entry without one of the eight keys is dropped on read', () => {
  const r = rig();
  const { salt, ...lacking } = seedRow(1);
  assert.strictEqual(salt, 'aa');
  fs.writeFileSync(r.rowsFile, JSON.stringify([null, 'x', lacking, seedRow(2)]));
  r.open();
  assert.deepStrictEqual(r.rows().map((x) => x.id), ['seed-2', ID1]);
});

test('ctl-admin-notes N11: a row whose start time is not a finite number is dropped on read', () => {
  const r = rig();
  const literal = '{"id":"seed-1","seat":"hand-1","ctx":"box","verb":"deploy","startedAt":"1800000000000","salt":"aa","destKey":"bb","launcherEnded":false}';
  const overflow = literal.replace('seed-1', 'seed-3').replace('"1800000000000"', '1e999');
  const none = literal.replace('seed-1', 'seed-4').replace('"1800000000000"', 'null');
  fs.writeFileSync(r.rowsFile, `[${literal},${overflow},${none},${JSON.stringify(seedRow(2))}]`);
  r.open();
  assert.deepStrictEqual(r.rows().map((x) => x.id), ['seed-2', ID1]);
});

test('ctl-admin-notes N11: a rows file that cannot be read stops no pass and is not replaced', () => {
  const r = rig();
  fs.mkdirSync(r.rowsFile);
  r.notes.pass();
  assert.strictEqual(r.open(), null);
  assert.ok(fs.statSync(r.rowsFile).isDirectory());
  assert.deepStrictEqual(r.words(), ['rows-unreadable', 'open-failed']);
});

test('ctl-admin-notes N11: a contexts reader that throws keeps the row and does not stop a pass', () => {
  let broken = false;
  const r = rig({
    over: {
      loadContexts: () => {
        if (broken) throw new Error(`${DEST} ${TOKEN}`);
        return contextsFileLib.loadOrEmpty(r.contextsFile, { readOnly: true });
      },
    },
  });
  r.open();
  r.record(7, ENDED);
  broken = true;
  r.notes.pass();
  assert.deepStrictEqual([r.rows().length, r.notifications.list(), r.open()], [1, [], null]);
  assert.deepStrictEqual(r.words(), ['contexts-unreadable']);
});

test('ctl-admin-notes N11: a notification that throws leaves the note written and the row gone', () => {
  const r = rig({ over: { notifyOS: () => { throw new Error(`${DEST} ${TOKEN}`); } } });
  r.open();
  r.record(7, ENDED);
  r.notes.pass();
  assert.deepStrictEqual([r.rows(), r.notifications.list().length, r.words()], [[], 1, ['noted', 'notify-failed']]);
});

for (const name of ['rowsFile', 'runsDir', 'loadContexts', 'notifications', 'notifyOS', 'log']) {
  test(`ctl-admin-notes: construction without ${name} throws a message that names it`, () => {
    const deps = { rowsFile: 'r', runsDir: 'd', loadContexts: () => {}, notifications: {}, notifyOS: () => {}, log: quiet };
    delete deps[name];
    assert.throws(() => createCtlAdminNotes(deps), { message: `ctl-admin-notes: missing dep ${name}` });
  });
}

const HELM_BLOCK = { flavor: 'helm', release: 'rel-made-up', namespace: 'ns-made-up', kubeContext: 'kc-made-up' };
const HELM = { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' }, webPort: 8080, deploy: HELM_BLOCK };
const FARGATE_BLOCK = { flavor: 'fargate', stack: 'stack-made-up', region: 'reg-made-up', profile: 'prof-made-up' };
const FARGATE = { ssm: { ecs: 'clu-made-up/stack-made-up-node', region: 'reg-made-up', profile: 'prof-made-up' }, webPort: 8080, deploy: FARGATE_BLOCK };
const CLOUD_SECRETS = ['tok-made-up', 'rel-made-up', 'ns-made-up', 'kc-made-up', 'stack-made-up', 'reg-made-up', 'prof-made-up', 'clu-made-up'];
const BODY_HELM = 'At the end of admin run 7, requested by seat hand-1, the node did not accept what the saved context "box" held, which is either no wire token or one the node refused. '
  + 'The run may have failed or changed nothing; its result says how it ended. '
  + 'Check that "box" still names the helm release you intend. '
  + 'If it does, read the node\'s wire token into it from your terminal: clodexctl patch node --read-wire-token -- box';
const BODY_FARGATE = 'At the end of admin run 7, requested by seat hand-1, the node did not accept what the saved context "box" held, which is either no wire token or one the node refused. '
  + 'The run may have failed or changed nothing; its result says how it ended. '
  + 'Check that "box" still names the stack you intend. '
  + 'If it does, read the node\'s wire token into it from your terminal: clodexctl patch node --read-wire-token -- box';
const CLOUD_KEYS = ['id', 'seat', 'ctx', 'verb', 'startedAt', 'salt', 'destKey', 'launcherEnded', 'flavor', 'hadToken'];

const CLOUD_OPENS = [
  {
    name: 'a helm entry with a block and a token', entry: { ...HELM, token: 'tok-made-up-1' }, flavor: 'helm', hadToken: true,
    destKey: '2f1e00592b77992389de3071ee809d3143c0278d0055485d7f3cab9c24784379',
  },
  {
    name: 'a helm entry without a block, svc target', entry: { kubectl: HELM.kubectl }, flavor: 'helm', hadToken: false,
    destKey: '2f1e00592b77992389de3071ee809d3143c0278d0055485d7f3cab9c24784379',
  },
  {
    name: 'a helm entry without a block, pod target, no namespace, no kube context', entry: { kubectl: { target: 'pod/x' } }, flavor: 'helm', hadToken: false,
    destKey: 'ae74e291177e4cb6c259c45103fb1ea793b9dae920c66efcc0d61b6520c66263',
  },
  {
    name: 'a fargate entry with a stack', entry: FARGATE, flavor: 'fargate', hadToken: false,
    destKey: '3d72adc89115e1c983977c395b8bd9bf5d09b7100b3bf676f6dea349fb9a5239',
  },
  {
    name: 'a fargate entry without a stack, with a token',
    entry: { ssm: FARGATE.ssm, token: 'tok-made-up-1', deploy: { flavor: 'fargate', region: 'reg-made-up' } }, flavor: 'fargate', hadToken: true,
    destKey: '5768a8fab5f9ede27fd408f807861784625df06089b895fb853714be89a3e47d',
  },
];
for (const row of CLOUD_OPENS) {
  test(`ctl-admin-notes N13: open writes a row for ${row.name}, and none of its values`, () => {
    const r = rig({ contexts: { box: row.entry } });
    assert.strictEqual(r.notes.open({ seat: 'hand-1', ctx: 'box', verb: 'upgrade' }), ID1);
    assert.deepStrictEqual(Object.keys(r.rows()[0]), CLOUD_KEYS);
    assert.deepStrictEqual(r.rows(), [{
      id: ID1, seat: 'hand-1', ctx: 'box', verb: 'upgrade', startedAt: 1800000000000,
      salt: 'abababababababababababababababab', destKey: row.destKey, launcherEnded: false, flavor: row.flavor, hadToken: row.hadToken,
    }]);
    const text = fs.readFileSync(r.rowsFile, 'utf8');
    assert.deepStrictEqual(CLOUD_SECRETS.filter((s) => text.includes(s)), []);
    assert.deepStrictEqual([r.armed, r.lines], [1, []]);
  });
}

const checkCloud = (before, after) => {
  const r = rig({ contexts: { box: before } });
  assert.strictEqual(r.open(), ID1, 'ENTER: the row was opened');
  r.record(7, { outcome: 'failed', exitCode: 4, enrollmentAt: AT });
  r.saveContexts(after ? { box: after } : { other: before });
  r.notes.pass();
  assert.deepStrictEqual(r.rows(), []);
  return { words: r.words(), bodies: r.notifications.list().map((n) => n.body), os: r.osNotes };
};

const SAME_DEPLOYMENT = [
  {
    name: 'helm deploy on a record without a block', body: BODY_HELM,
    before: { kubectl: { target: 'pod/x', namespace: 'ns-made-up', context: 'kc-made-up' }, remotePort: 7911 },
    after: {
      kubectl: { target: 'svc/box', namespace: 'ns-made-up', context: 'kc-made-up' }, remotePort: 7911, webPort: 8080,
      deploy: { flavor: 'helm', release: 'box', namespace: 'ns-made-up', kubeContext: 'kc-made-up' },
    },
  },
  {
    name: 'helm deploy on a record that names no namespace and no kube context', body: BODY_HELM,
    before: { kubectl: { target: 'svc/box' } },
    after: {
      kubectl: { target: 'svc/box', namespace: 'clodex', context: 'kc-made-up' }, webPort: 8080,
      deploy: { flavor: 'helm', release: 'box', namespace: 'clodex', kubeContext: 'kc-made-up' },
    },
  },
  {
    name: 'helm upgrade on a record with a block', body: BODY_HELM,
    before: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' }, deploy: { flavor: 'helm', release: 'rel-made-up', namespace: 'ns-made-up', kubeContext: 'kc-made-up' } },
    after: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' }, webPort: 8080, deploy: { flavor: 'helm', release: 'rel-made-up', namespace: 'ns-made-up', kubeContext: 'kc-made-up' } },
  },
  {
    name: 'helm upgrade on a record without a block', body: BODY_HELM,
    before: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up' } },
    after: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' }, webPort: 8080, deploy: { flavor: 'helm', release: 'rel-made-up', namespace: 'ns-made-up', kubeContext: 'kc-made-up' } },
  },
  {
    name: 'fargate upgrade on a whole record', body: BODY_FARGATE,
    before: { ssm: { ecs: 'old/stack-made-up-node' }, deploy: { flavor: 'fargate', stack: 'stack-made-up', region: 'reg-made-up', profile: 'prof-made-up' } },
    after: { ssm: { ecs: 'clu-made-up/stack-made-up-node', region: 'reg-made-up', profile: 'prof-made-up' }, webPort: 8080, deploy: { flavor: 'fargate', stack: 'stack-made-up', region: 'reg-made-up', profile: 'prof-made-up' } },
  },
  {
    name: 'fargate upgrade on a record that names no stack and no region', body: BODY_FARGATE,
    before: { ssm: { ecs: 'box/box-node' }, deploy: { flavor: 'fargate' } },
    after: { ssm: { ecs: 'box/box-node', region: 'reg-made-up' }, webPort: 8080, deploy: { flavor: 'fargate', stack: 'box', region: 'reg-made-up' } },
  },
];
for (const row of SAME_DEPLOYMENT) {
  test(`ctl-admin-notes N14: what a ${row.name} writes back is the same deployment`, () => {
    assert.deepStrictEqual(checkCloud(row.before, row.after), {
      words: ['noted'], bodies: [row.body],
      os: [{ title: 'Clodex', body: 'Admin run on "box" could not confirm authenticated access. Details are in Requests.', silent: false }],
    });
  });
}

const withBlock = (entry, over) => ({ ...entry, deploy: { ...entry.deploy, ...over } });
const AS_SSH = { ssh: DEST, remotePort: 7911 };
const CLOUD_CHECKS = [
  { name: 'helm, context removed', before: HELM, after: null, word: 'removed' },
  { name: 'helm, another release', before: HELM, after: withBlock(HELM, { release: 'rel-other' }), word: 'moved' },
  { name: 'helm, another namespace', before: HELM, after: withBlock(HELM, { namespace: 'ns-other' }), word: 'moved' },
  { name: 'helm, another kube context', before: HELM, after: withBlock(HELM, { kubeContext: 'kc-other' }), word: 'moved' },
  { name: 'helm, no kube context any more', before: HELM, after: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up' } }, word: 'moved' },
  { name: 'helm, turned into ssh', before: HELM, after: AS_SSH, word: 'moved' },
  {
    name: 'helm without a block, an ssh destination beside the same kubectl transport',
    before: { kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' } },
    after: { ssh: DEST, kubectl: { target: 'svc/rel-made-up', namespace: 'ns-made-up', context: 'kc-made-up' } }, word: 'moved',
  },
  { name: 'helm, turned into fargate', before: HELM, after: FARGATE, word: 'moved' },
  { name: 'helm, no token then and one now', before: HELM, after: { ...HELM, token: 'tok-made-up-1' }, word: 'enrolled' },
  { name: 'helm, no token then and none now', before: HELM, after: HELM, word: 'noted', bodies: [BODY_HELM] },
  { name: 'helm, a token then and a token now', before: { ...HELM, token: 'tok-made-up-1' }, after: { ...HELM, token: 'tok-made-up-2' }, word: 'noted', bodies: [BODY_HELM] },
  { name: 'helm, a token then and none now', before: { ...HELM, token: 'tok-made-up-1' }, after: HELM, word: 'noted', bodies: [BODY_HELM] },
  { name: 'fargate, context removed', before: FARGATE, after: null, word: 'removed' },
  { name: 'fargate, another stack', before: FARGATE, after: withBlock(FARGATE, { stack: 'stack-other' }), word: 'moved' },
  { name: 'fargate, another region', before: FARGATE, after: withBlock(FARGATE, { region: 'reg-other' }), word: 'moved' },
  { name: 'fargate, another profile', before: FARGATE, after: withBlock(FARGATE, { profile: 'prof-other' }), word: 'moved' },
  { name: 'fargate, turned into ssh', before: FARGATE, after: AS_SSH, word: 'moved' },
  { name: 'fargate, no token then and one now', before: FARGATE, after: { ...FARGATE, token: 'tok-made-up-1' }, word: 'enrolled' },
  { name: 'fargate, no token then and none now', before: FARGATE, after: FARGATE, word: 'noted', bodies: [BODY_FARGATE] },
  { name: 'fargate, a token then and a token now', before: { ...FARGATE, token: 'tok-made-up-1' }, after: { ...FARGATE, token: 'tok-made-up-1' }, word: 'noted', bodies: [BODY_FARGATE] },
  { name: 'fargate, a token then and none now', before: { ...FARGATE, token: 'tok-made-up-1' }, after: FARGATE, word: 'noted', bodies: [BODY_FARGATE] },
  { name: 'ssh, turned into helm', before: AS_SSH, after: HELM, word: 'moved' },
];
for (const row of CLOUD_CHECKS) {
  test(`ctl-admin-notes N15: ${row.name} ends as ${row.word}`, () => {
    const { words, bodies, os } = checkCloud(row.before, row.after);
    assert.deepStrictEqual([words, bodies, os.length], [[row.word], row.bodies || [], (row.bodies || []).length]);
  });
}

test('ctl-admin-notes N15: a cloud run that ended without the fact writes no note, whatever its exit code', () => {
  const r = rig({ contexts: { box: HELM } });
  r.open();
  r.record(7, { outcome: 'failed', exitCode: 4 });
  r.notes.pass();
  assert.deepStrictEqual([r.words(), r.notifications.list(), r.osNotes], [['no-event'], [], []]);
});

test('ctl-admin-notes N16: a cloud row opened before a restart gives one note after it, and a second pass adds none', () => {
  const r = rig({ contexts: { box: { ...FARGATE, token: 'tok-made-up-1' } } });
  assert.strictEqual(r.open(), ID1);
  r.notes.stop();
  r.record(7, ENDED);
  r.restart();
  r.notes.pass();
  assert.deepStrictEqual([r.notifications.list().map((n) => n.body), r.rows()], [[BODY_FARGATE], []]);
  r.notes.pass();
  assert.deepStrictEqual([r.notifications.list().length, r.osNotes.length, r.words()], [1, 1, ['noted']]);
});

const ROW_V5327 = '{"id":"11111111-1111-4111-8111-111111111111","seat":"hand-1","ctx":"box","verb":"deploy","startedAt":1800000000000,'
  + '"salt":"abababababababababababababababab","destKey":"7ff24064d5b17da16636848fb763857860f1165e87b74d556aa48fa39a6c6a2f","launcherEnded":false}';
for (const row of [
  { name: 'no token', entry: { ssh: DEST, remotePort: 7911 }, word: 'noted', bodies: [BODY_7] },
  { name: 'a token', entry: { ssh: DEST, remotePort: 7911, token: 'tok-made-up-1' }, word: 'enrolled', bodies: [] },
]) {
  test(`ctl-admin-notes N17: a row of v5.327.0 on a context with ${row.name} ends as ${row.word}`, () => {
    const r = rig({ contexts: { box: row.entry } });
    fs.writeFileSync(r.rowsFile, `[${ROW_V5327}]`);
    r.record(7, ENDED);
    r.notes.pass();
    assert.deepStrictEqual([r.words(), r.notifications.list().map((n) => n.body), r.rows()], [[row.word], row.bodies, []]);
  });
}

const ID2 = '22222222-1111-4111-8111-111111111111';
for (const damage of [
  { name: 'whose seat is two dots', fields: { seat: '..' } },
  { name: 'whose ctx is -h', fields: { ctx: '-h' } },
  { name: 'whose ctx is __proto__', fields: { ctx: '__proto__' } },
  { name: 'of an unknown flavor', fields: { flavor: 'docker', hadToken: false } },
  { name: 'of a flavor without the token fact', fields: { flavor: 'helm' } },
  { name: 'of no flavor with the token fact', fields: { hadToken: true } },
]) {
  test(`ctl-admin-notes N18: a row ${damage.name} is skipped, and the other row is still decided`, () => {
    const r = rig({ contexts: allContexts() });
    const good = JSON.parse(ROW_V5327);
    const bad = { ...good, id: ID2, ...damage.fields };
    fs.writeFileSync(r.rowsFile, JSON.stringify([bad, good]));
    fs.writeFileSync(path.join(r.runsDir, '8.json'), JSON.stringify({ ...ENDED, hostRun: ID2, ctx: bad.ctx }));
    r.notes.launcherEnded(ID1);
    assert.deepStrictEqual(r.rows().map((x) => x.id), [ID1]);
    fs.writeFileSync(r.rowsFile, JSON.stringify([bad, good]));
    r.record(7, ENDED);
    r.notes.pass();
    assert.deepStrictEqual([r.words(), r.notifications.list().map((n) => n.body), r.rows()], [['noted'], [BODY_7], []]);
  });
}

test('ctl-admin-notes N12: no log line of this file holds the destination, the token or a folder', () => {
  assert.ok(allLines.length > 20 && allLines.some((l) => l.endsWith(': noted')), 'ENTER: lines were captured');
  const secrets = [DEST, TOKEN, '7911', ...CLOUD_SECRETS, ...allRoots];
  assert.deepStrictEqual(allLines.filter((l) => secrets.some((s) => l.includes(s))), []);
});
