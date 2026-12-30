'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { git, mkRepo, mkMerge, roundsAt, LANDED, ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { projectDirFor, workDirFor } = require('../clodex-paths');
const { createTicketFiles, seatWorkRoot, SEAT_FILE_MAX_BYTES } = require('../ticket-files');
const realGit = require('../git-worktree');

const VERDICT = 'VERDICT: REWORK\n\nMUST-FIX\n- MARK-VERDICT\n';
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const mkfifo = (at) => cp.execFileSync('mkfifo', [at], { timeout: 30000, killSignal: 'SIGKILL' });

function treeOf(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let names;
    try { names = fs.readdirSync(abs).sort(); } catch { return; }
    for (const name of names) {
      const at = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(at);
      if (st.isSymbolicLink()) out.push(`${r} -> link`);
      else if (st.isDirectory()) walk(at, r);
      else out.push(r);
    }
  };
  walk(dir, '');
  return out;
}

const until = async (what, ready) => {
  for (let i = 0; i < 200000 && !ready(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(ready(), `ENTER: ${what}`);
};

function world({ on = false, split = true, ticketOver = {} } = {}) {
  const repo = mkRepo({ work: [[1, 'work.txt', 'the work\n']] });
  const wt = path.join(repo.dir, 'wt');
  git(repo.dir, ['worktree', 'add', '-q', wt, 'tl-1']);
  const workRoot = path.join(mkTmpRoot('clodex-work-'), 'data-work');
  const f = mkMerge({ repo, ticketOver, extraDeps: { getWorkRoot: () => ({ root: workRoot, split, usable: true }), recheckWorkRoot: () => ({ root: workRoot, split, usable: true }), seatFolderSplit: () => on } });
  const host = projectDirFor(f.home, f.team.root);
  const seat = workDirFor(workRoot, f.team.root);
  const reviews = [];
  f.m._handleTeamReview = (session, scope, opts) => { reviews.push({ scope, addDirs: opts.addDirs, attach: opts.attach }); };
  const w = { f, m: f.m, team: f.team, repo, wt, workRoot, host, seat, reviews, tasks: path.join(host, 'tasks'), dir: path.join(host, 'tasks', 'merge-fixture') };
  w.patch = (id, over) => f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === id ? { ...t, ...over } : t)));
  w.report = (over = {}) => {
    const row = { id: 't2', state: 'done', loopStep: 'verify', done: 'report', spec: 'look at it — tasks/report-fixture', taskDir: 'tasks/report-fixture', assignee: 'team-hand', role: 'hand',
      openedAt: 1, closedAt: 2, lastActivityAt: 2, report: 'MARK-REPORT', reportedBy: 'team-hand', rounds: roundsAt(null), ...over };
    f.tstore.save(f.team.root, [...f.tstore.load(f.team.root), row]);
    return f.one('t2');
  };
  w.refusals = () => f.logs.filter((l) => /^ticket files? refused/.test(l.msg)).map((l) => l.msg);
  return w;
}

const rec = { reviewRound: 1, createdAt: 1 };
const costed = (w) => until('the cost write ended', () => w.f.logs.some((l) => /COST\.json not written/.test(l.msg))
  || (fs.existsSync(path.join(w.dir, 'COST.json')) && !fs.lstatSync(path.join(w.dir, 'COST.json')).isSymbolicLink() && fs.statSync(path.join(w.dir, 'COST.json')).size > 20));

const WRITERS = [
  ['_writeTicketDiff', 'review-t1-r1.diff', (w) => w.m._writeTicketDiff(w.team, w.f.one(), 'the diff\n', null).ok],
  ['_writeTicketDelta', 'review-t1-r2.delta.diff', async (w) => (await w.m._writeTicketDelta(w.team, w.f.one(), 2, w.repo.baseSha, 'tl-1')).ok],
  ['_writeVerdictBody', 'review-t1-r1.verdict.md', (w) => w.m._writeVerdictBody(w.f.reviewer(), 't1', { reviewRound: 1 }, VERDICT).ok],
  ['_writeTicketCost', 'COST.json', async (w) => { w.m._writeTicketCost(w.team, w.f.one()); await costed(w); return !w.f.logs.some((l) => /COST\.json not written/.test(l.msg)); }],
  ['_snapshotArtifacts report', 'REPORT-t1-r1.md', (w) => w.m._snapshotArtifacts(w.team, { ...w.f.one(), done: 'report' }, { write: true }).ok],
  ['_autoMergeTicket', 'merge-t1.msg', async (w) => { await w.m._autoMergeTicket(w.team, 't1', LANDED, ACCEPT); return w.f.esc().length === 0; }],
];
const MANIFEST = ['_snapshotArtifacts manifest', '.artifact-r1.json', (w) => w.m._snapshotArtifacts(w.team, { ...w.f.one(), done: 'report' }, { write: true }).ok];
const REVIEW_COST = ['_writeReviewCost', 'REVIEW-COST.jsonl', (w) => w.m._writeReviewCost('team-reviewer-1', w.team, w.f.one(), rec, 1, 'ACCEPT', 0).ok];
const SUITE_FAILURE = ['_writeTicketSuiteFailure', 'suite-failure-t1-r1-', async (w) => (await w.m._writeTicketSuiteFailure(w.team, w.f.one(), { output: 'red', summary: '0/1', head: { ok: false } })).ok];

for (const [writer, base, run] of [...WRITERS, REVIEW_COST, SUITE_FAILURE]) {
  for (const [where, link] of [['tasks', (w) => w.tasks], ['the ticket folder', (w) => w.dir]]) {
    test(`${writer}: a link in place of ${where} is refused and nothing appears at its target`, async () => {
      const w = world();
      const out = mkTmpRoot('clodex-outside-');
      fs.mkdirSync(path.dirname(link(w)), { recursive: true });
      fs.symlinkSync(out, link(w));
      assert.strictEqual(await run(w), false);
      assert.deepStrictEqual(fs.readdirSync(out), []);
      const said = w.refusals();
      assert.strictEqual(said.length, 1, said.join('\n'));
      assert.ok(said[0].startsWith(`ticket file refused (folder-link): ${base}`), said[0]);
    });
  }
}

for (const [writer, base, run] of [...WRITERS, MANIFEST]) {
  for (const [kind, make] of [['symbolic link', fs.symlinkSync], ['second hard link', fs.linkSync]]) {
    test(`${writer}: a ${kind} at the final name is replaced and its other end is untouched`, async () => {
      const w = world();
      const other = path.join(mkTmpRoot('clodex-outside-'), 'other');
      fs.writeFileSync(other, 'mine\n');
      fs.mkdirSync(w.dir, { recursive: true });
      make(other, path.join(w.dir, base));
      assert.strictEqual(await run(w), true);
      const st = fs.lstatSync(path.join(w.dir, base));
      assert.deepStrictEqual([st.isFile(), st.nlink, (st.mode & 0o777).toString(8)], [true, 1, '600']);
      assert.notStrictEqual(fs.readFileSync(path.join(w.dir, base), 'utf8'), 'mine\n');
      assert.deepStrictEqual([fs.readFileSync(other, 'utf8'), fs.lstatSync(other).nlink], ['mine\n', 1]);
      assert.deepStrictEqual(fs.readdirSync(w.dir).filter((n) => n.endsWith('.tmp')), []);
    });
  }
}

for (const [reason, plant] of [
  ['link', (other, at) => fs.symlinkSync(other, at)],
  ['hard-link', (other, at) => fs.linkSync(other, at)],
  ['not-regular', (other, at) => mkfifo(at)],
]) {
  test(`_writeReviewCost: ${reason} at REVIEW-COST.jsonl is refused and nothing is appended`, async () => {
    const w = world();
    const other = path.join(mkTmpRoot('clodex-outside-'), 'other');
    fs.writeFileSync(other, 'mine\n');
    fs.mkdirSync(w.dir, { recursive: true });
    plant(other, path.join(w.dir, 'REVIEW-COST.jsonl'));
    const r = w.m._writeReviewCost('team-reviewer-1', w.team, w.f.one(), rec, 1, 'ACCEPT', 0);
    assert.deepStrictEqual(r, { ok: false, path: null, error: `refused (${reason}): REVIEW-COST.jsonl` });
    assert.strictEqual(fs.readFileSync(other, 'utf8'), 'mine\n');
    assert.deepStrictEqual(w.refusals(), [`ticket file refused (${reason}): REVIEW-COST.jsonl`]);
  });
}

test('_writeReviewCost: a file of its own gets one line per round', () => {
  const w = world();
  assert.strictEqual(REVIEW_COST[2](w), true);
  assert.strictEqual(REVIEW_COST[2](w), true);
  assert.strictEqual(fs.readFileSync(path.join(w.dir, 'REVIEW-COST.jsonl'), 'utf8').split('\n').length, 3);
});

test('_writeTicketDelta: an empty range drops the stale file, and not through a link in the folder chain', async () => {
  const name = 'review-t1-r2.delta.diff';
  const w = world();
  fs.mkdirSync(w.dir, { recursive: true });
  fs.writeFileSync(path.join(w.dir, name), 'stale');
  await w.m._writeTicketDelta(w.team, w.f.one(), 2, w.repo.baseSha, w.repo.baseSha);
  assert.deepStrictEqual(fs.readdirSync(w.dir), []);
  const out = mkTmpRoot('clodex-outside-');
  fs.writeFileSync(path.join(out, name), 'theirs');
  fs.rmdirSync(w.dir);
  fs.symlinkSync(out, w.dir);
  await w.m._writeTicketDelta(w.team, w.f.one(), 2, w.repo.baseSha, w.repo.baseSha);
  assert.deepStrictEqual(fs.readdirSync(out), [name]);
});

test('_runTicketLoop: a diff that was refused gets no reviewer and a hold the lead can retry', async () => {
  const w = world();
  w.team.mergeLane = 'review-first';
  const out = mkTmpRoot('clodex-outside-');
  fs.mkdirSync(w.host, { recursive: true });
  fs.symlinkSync(out, w.tasks);
  w.patch('t1', { loopStep: 'verify' });
  await w.m._runTicketLoop(w.team, 't1');
  assert.deepStrictEqual([w.reviews.length, w.f.one().verifyHold.step, w.f.one().verifyHold.recovery], [0, 'verify: diff', 'infra']);
  assert.ok(w.f.one().verifyHold.evidence.endsWith('refused (folder-link): review-t1-r1.diff'), w.f.one().verifyHold.evidence);
});

const PLANTED = [
  ['link', 'a-link', (dir, other) => fs.symlinkSync(other, path.join(dir, 'a-link'))],
  ['link', 'folder-link', (dir, other) => fs.symlinkSync(path.dirname(other), path.join(dir, 'folder-link'))],
  ['hard-link', 'a-hard-link', (dir, other) => fs.linkSync(other, path.join(dir, 'a-hard-link'))],
  ['not-regular', 'a-fifo', (dir) => mkfifo(path.join(dir, 'a-fifo'))],
  ['too-big', 'a-big-file', (dir) => { fs.writeFileSync(path.join(dir, 'a-big-file'), ''); fs.truncateSync(path.join(dir, 'a-big-file'), 5 * 1024 * 1024 + 1); }],
];

for (const on of [false, true]) {
  for (const [reason, name, plant] of PLANTED) {
    test(`_artifactFiles, switch ${on ? 'on' : 'off'}: ${name} is not hashed and is named as refused (${reason})`, () => {
      const w = world({ on });
      const t = w.report();
      const other = path.join(mkTmpRoot('clodex-outside-'), 'other');
      fs.writeFileSync(other, 'MARK-CONTENT');
      const dir = path.join(on ? w.seat : w.host, 'tasks', 'report-fixture');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'NOTES.md'), 'notes\n');
      plant(dir, other);
      const snap = w.m._snapshotArtifacts(w.team, t, { write: true });
      assert.deepStrictEqual([snap.ok, snap.files.map((x) => x.path), snap.refused], [true, on ? ['NOTES.md'] : ['NOTES.md', 'REPORT-t2-r1.md'], [{ path: name, reason }]]);
      const manifest = JSON.parse(fs.readFileSync(path.join(w.host, 'tasks', 'report-fixture', '.artifact-r1.json'), 'utf8'));
      assert.deepStrictEqual(manifest.refused, [{ path: name, reason }]);
      w.m._spawnTicketReview(w.team, 't2', null, null, { round: 0 });
      assert.ok(w.reviews[0].scope.includes(`\n  ${name}  refused (${reason})\n`), w.reviews[0].scope);
      assert.deepStrictEqual(w.refusals(), [`ticket files refused: ${name} (${reason})`]);
      fs.rmSync(path.join(dir, name));
      assert.notStrictEqual(w.m._snapshotArtifacts(w.team, w.f.one('t2')).digest, snap.digest, 'a refused name is part of the digest');
    });
  }
}

test('_artifactFiles: a file of exactly the cap is hashed', () => {
  assert.strictEqual(SEAT_FILE_MAX_BYTES, 5242880);
  const w = world();
  const t = w.report();
  const dir = path.join(w.host, 'tasks', 'report-fixture');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'full'), Buffer.alloc(5242880, 7));
  const { files } = w.m._snapshotArtifacts(w.team, t);
  assert.deepStrictEqual(files, [{ path: 'full', bytes: 5242880, sha256: sha256(Buffer.alloc(5242880, 7)) }]);
});

for (const [what, link] of [['the project folder in the work root', (w) => w.seat], ['the ticket folder', (w) => path.join(w.seat, 'tasks', 'report-fixture')]]) {
  test(`_artifactFiles, switch on: a link in place of ${what} is not read through`, () => {
    const w = world({ on: true });
    const t = w.report();
    const out = mkTmpRoot('clodex-outside-');
    fs.mkdirSync(path.join(out, 'tasks', 'report-fixture'), { recursive: true });
    fs.writeFileSync(path.join(out, 'secret'), 'x');
    fs.mkdirSync(path.dirname(link(w)), { recursive: true });
    fs.symlinkSync(out, link(w));
    const r = w.m._snapshotArtifacts(w.team, t);
    assert.deepStrictEqual([r.ok, r.recovery, r.error.split(': ').slice(-2).join(': ')], [false, 'infra', 'refused (folder-link): report-fixture']);
  });
}

test('_artifactFiles: a regular file swapped for a pipe or a link after the listing is opened without waiting and without following', () => {
  const dir = mkTmpRoot('clodex-swap-');
  const flags = [];
  const lying = { ...fs,
    lstatSync: (p) => { const st = fs.lstatSync(p); return /swap/.test(path.basename(p)) && !st.isDirectory() ? { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false } : st; },
    openSync: (p, fl, ...rest) => { flags.push(fl); assert.ok(fl & fs.constants.O_NONBLOCK, 'O_NONBLOCK'); assert.ok(fl & fs.constants.O_NOFOLLOW, 'O_NOFOLLOW'); return fs.openSync(p, fl, ...rest); } };
  mkfifo(path.join(dir, 'swap-pipe'));
  fs.symlinkSync('/etc/hosts', path.join(dir, 'swap-link'));
  const files = createTicketFiles({ fs: lying, path, ensureDir: () => {}, log: { warn: () => {} } });
  assert.deepStrictEqual(files.list({ base: dir, dir }, { max: 9 }), { files: [], refused: [{ path: 'swap-link', reason: 'link' }, { path: 'swap-pipe', reason: 'not-regular' }] });
  assert.strictEqual(flags.length, 2);
});

test('createTicketFiles: with no O_NOFOLLOW the writers do what they did before', () => {
  const dir = mkTmpRoot('clodex-plain-');
  const other = path.join(mkTmpRoot('clodex-outside-'), 'other');
  fs.writeFileSync(other, 'mine\n');
  for (const n of ['put', 'aside', 'append']) fs.symlinkSync(other, path.join(dir, n));
  const renames = [];
  const plain = { ...fs, constants: { ...fs.constants, O_NOFOLLOW: undefined }, renameSync: (a, b) => { renames.push(path.basename(a)); return fs.renameSync(a, b); } };
  const files = createTicketFiles({ fs: plain, path, ensureDir: () => {}, log: { warn: () => assert.fail('no refusal') } });
  const dest = { base: dir, dir };
  files.append(dest, 'append', 'more\n');
  assert.strictEqual(fs.readFileSync(other, 'utf8'), 'mine\nmore\n');
  files.put(dest, 'aside', 'new', { aside: true });
  assert.deepStrictEqual([renames, fs.lstatSync(path.join(dir, 'aside')).isFile()], [['aside.tmp'], true]);
  files.put(dest, 'put', 'over');
  assert.strictEqual(fs.readFileSync(other, 'utf8'), 'over');
});

for (const [what, args, root] of [
  ['on and split', { seatFolderSplit: () => true, getWorkRoot: () => ({ root: '/w', split: true, usable: true }) }, '/w'],
  ['on and not split', { seatFolderSplit: () => true, getWorkRoot: () => ({ root: '/w', split: false, usable: true }) }, null],
  ['on and split, of a root that is not usable', { seatFolderSplit: () => true, getWorkRoot: () => ({ root: '/w', split: true, usable: false }) }, '/w'],
  ['off', { seatFolderSplit: () => false, getWorkRoot: () => ({ root: '/w', split: true, usable: true }) }, null],
  ['not wired', {}, null],
]) {
  test(`seatWorkRoot: ${what}`, () => assert.strictEqual(seatWorkRoot(args), root));
}

test('_seatTicketDir: the same tasks part below the work folder with the switch on, the host folder otherwise', () => {
  for (const [on, split, apart] of [[true, true, true], [true, false, false], [false, true, false]]) {
    const w = world({ on, split });
    const at = (taskDir, opts) => { const r = w.m._seatTicketDir(w.team, { id: 't9', taskDir }, opts); return r.ok ? r.dir : r.error; };
    const base = apart ? w.seat : w.host;
    assert.strictEqual(at('tasks/x'), `${base}/tasks/x`);
    assert.strictEqual(at('tasks/x/SPEC.md'), `${base}/tasks/x`);
    assert.strictEqual(at(null, { byId: true }), `${base}/tasks/t9`);
    assert.strictEqual(at(path.join(w.f.home, 'projects', 'other-12345678', 'tasks', 'y')), `${apart ? w.workRoot : path.join(w.f.home, 'projects')}/other-12345678/tasks/y`);
    assert.strictEqual(w.m._hostTicketDir(w.team, { id: 't9', taskDir: 'tasks/x' }).dir, `${w.host}/tasks/x`);
    assert.strictEqual(w.m._seatTicketDir(w.team, { id: 't9', taskDir: 'tasks/../../../../x' }).ok, false);
  }
});

async function wholeTicket(w) {
  const { f, m, team } = w;
  const reviewer = f.reviewer();
  const round = async (over) => {
    team.mergeLane = 'review-first';
    w.patch('t1', { loopStep: 'verify', ...over });
    await m._runTicketLoop(team, 't1');
  };
  await round({});
  m._writeVerdictBody(reviewer, 't1', { reviewRound: 1 }, VERDICT);
  m._writeReviewCost('team-reviewer-1', team, f.one(), rec, 1, 'REWORK', 1);
  await m._writeTicketSuiteFailure(team, f.one(), { output: 'MARK-OUTPUT', summary: '0/1', head: { ok: false } });
  fs.writeFileSync(path.join(w.wt, 'two.txt'), 'two\n');
  git(w.wt, ['add', 'two.txt']);
  git(w.wt, ['commit', '-q', '-m', 'two']);
  const tip = git(w.wt, ['rev-parse', 'HEAD']);
  await round({ reviewRound: 1 });
  delete team.mergeLane;
  w.patch('t1', { reviewRound: 2, loopStep: 'review' });
  await m._autoMergeTicket(team, 't1', { ...LANDED, reviewRound: 2 }, ACCEPT);
  assert.deepStrictEqual([f.esc().map((e) => e.body), f.landed().length], [[], 1], 'ENTER: it merged');
  m._writeTicketCost(team, f.one());
  await costed(w);
  const t2 = w.report();
  const snap = m._snapshotArtifacts(team, t2, { write: true });
  assert.strictEqual(snap.ok, true, snap.error);
  m._spawnTicketReview(team, 't2', null, null, { round: 0 });
  m._writeVerdictBody(reviewer, 't2', { reviewRound: 1 }, ACCEPT);
  await m._landArtifactAccept(team, 't2');
  assert.strictEqual(f.one('t2').closedOut, true, 'ENTER: the report ticket closed');
  assert.strictEqual(w.reviews.length, 3, 'ENTER: three reviewers');
  return { tip };
}

const HOST_FILES = [
  'merge-fixture/COST.json', 'merge-fixture/REVIEW-COST.jsonl', 'merge-fixture/merge-t1.msg', 'merge-fixture/review-t1-r1.diff', 'merge-fixture/review-t1-r1.verdict.md',
  'merge-fixture/review-t1-r2.delta.diff', 'merge-fixture/review-t1-r2.diff', 'merge-fixture/suite-failure-t1-r1.txt',
];
const steady = (names) => names.map((n) => n.replace(/(suite-failure-t1-r1)-.*(\.txt)$/, '$1$2'));

test('switch off: a whole ticket writes the same files with the same content in the same folder, and the reviewer reads the same text', async () => {
  const w = world();
  const reportDir = path.join(w.tasks, 'report-fixture');
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'NOTES.md'), 'notes\n');
  fs.writeFileSync(path.join(reportDir, 'merge-old.msg'), 'x');
  const { tip } = await wholeTicket(w);
  assert.deepStrictEqual(steady(treeOf(w.tasks)).filter((n) => n !== 'report-fixture/COST.json'), [...HOST_FILES,
    'report-fixture/.artifact-r1.json', 'report-fixture/NOTES.md', 'report-fixture/REPORT-t2-r1.md', 'report-fixture/merge-old.msg', 'report-fixture/review-t2-r1.verdict.md'].sort());
  assert.deepStrictEqual(treeOf(w.workRoot), []);
  const read = (n) => fs.readFileSync(path.join(w.tasks, n), 'utf8');
  const diff = async (a, b) => (await realGit.diffText(w.repo.dir, a, b)).text;
  assert.strictEqual(read('merge-fixture/review-t1-r1.diff'), await diff(w.repo.baseSha, w.repo.tips[1]));
  assert.strictEqual(read('merge-fixture/review-t1-r2.diff'), await diff(w.repo.baseSha, tip));
  assert.strictEqual(read('merge-fixture/review-t1-r2.delta.diff'), await diff(w.repo.tips[1], tip));
  assert.strictEqual(read('merge-fixture/review-t1-r1.verdict.md'), VERDICT);
  assert.strictEqual(read('merge-fixture/merge-t1.msg'), w.m._mergeMessage(w.f.one(), 'tl-1', 2));
  assert.strictEqual(read('report-fixture/REPORT-t2-r1.md'), 'MARK-REPORT\n');
  const files = [
    { path: 'NOTES.md', bytes: 6, sha256: sha256('notes\n') },
    { path: 'REPORT-t2-r1.md', bytes: 12, sha256: sha256('MARK-REPORT\n') },
  ];
  const digest = sha256(`NOTES.md\0${files[0].sha256}\nREPORT-t2-r1.md\0${files[1].sha256}\n`);
  assert.strictEqual(read('report-fixture/.artifact-r1.json'), JSON.stringify({ ticket: 't2', round: 1, dir: reportDir, digest, files }, null, 2));
  assert.deepStrictEqual(w.f.one('t2').artifact, { dir: reportDir, round: 1, files: 2, digest });
  assert.deepStrictEqual(w.reviews.map((r) => r.addDirs), [[w.dir], [w.dir], [reportDir]]);
  assert.deepStrictEqual(w.reviews[1].attach, [path.join(w.dir, 'review-t1-r2.diff'), path.join(w.dir, 'review-t1-r2.delta.diff')]);
  assert.ok(w.reviews[0].scope.includes(`\nTASK DIR: ${w.dir} — the spec's`), w.reviews[0].scope);
  const text = w.reviews[2].scope;
  assert.ok(text.startsWith([
    'You are reviewing ticket t2.', '',
    `TASK DIR: ${reportDir}`, '',
    'ARTIFACT: this ticket closes on its artifacts, not a branch — there is no diff, no suite run and no merge. '
      + `Review the 2 file(s) below under ${reportDir}; read only, edit nothing. `
      + `Your verdict binds to snapshot ${digest} (round 1): an ACCEPT closes the ticket only if the set still hashes to it, `
      + 'so a file changed after this snapshot sends the ticket back to the implementer instead.', '',
    `  NOTES.md  6 bytes  sha256 ${files[0].sha256}`,
    `  REPORT-t2-r1.md  12 bytes  sha256 ${files[1].sha256}`, '',
    'SPEC — what this ticket was asked to do (this is the whole spec; it is not in a file):', '',
  ].join('\n')), text);
  assert.ok(!text.includes('LOOP FILES') && !text.includes('REFUSED'), text);
});

test('switch on: over a whole ticket the host writes nothing below the seat folder, and the reviewer gets both folders', async () => {
  const w = world({ on: true });
  const put = (rel, body) => { const at = path.join(w.seat, 'tasks', rel); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, body); };
  put('merge-fixture/JOURNAL.md', 'MARK-CONTENT');
  put('report-fixture/NOTES.md', 'notes\n');
  put('report-fixture/COST.json', 'mine');
  const before = treeOf(w.workRoot);
  await wholeTicket(w);
  assert.strictEqual(before.length, 3, 'ENTER: the test put three files there');
  assert.deepStrictEqual(treeOf(w.workRoot), before);
  assert.deepStrictEqual(fs.readFileSync(path.join(w.seat, 'tasks/report-fixture/COST.json'), 'utf8'), 'mine');
  assert.deepStrictEqual(steady(treeOf(w.tasks)).filter((n) => n !== 'report-fixture/COST.json'), [...HOST_FILES,
    'report-fixture/.artifact-r1.json', 'report-fixture/REPORT-t2-r1.md', 'report-fixture/review-t2-r1.verdict.md']);
  assert.deepStrictEqual([...treeOf(path.join(w.f.home, 'projects')), ...treeOf(w.workRoot)].filter((n) => n.endsWith('-> link')), []);

  const [seatT1, seatT2, hostT2] = [path.join(w.seat, 'tasks/merge-fixture'), path.join(w.seat, 'tasks/report-fixture'), path.join(w.tasks, 'report-fixture')];
  assert.deepStrictEqual(w.reviews.map((r) => r.addDirs), [[w.dir, seatT1], [w.dir, seatT1], [seatT2, hostT2]]);
  const text = w.reviews[2].scope;
  assert.ok(text.includes(`\n  COST.json  4 bytes  sha256 ${sha256('mine')}\n  NOTES.md  6 bytes  sha256 ${sha256('notes\n')}\n  ${hostT2}/REPORT-t2-r1.md  12 bytes  sha256 ${sha256('MARK-REPORT\n')}  (`), text);
  assert.ok(text.includes(`is in ${hostT2}.`), text);
  assert.strictEqual(w.f.one('t2').artifact.dir, seatT2);

  const lines = w.f.logs.map((l) => l.msg);
  assert.ok(lines.length > 3, 'ENTER: the loop logged');
  for (const mark of ['MARK-CONTENT', 'MARK-REPORT', 'MARK-OUTPUT', 'MARK-VERDICT', 'make the widget', 'look at it']) {
    assert.deepStrictEqual(lines.filter((l) => l.includes(mark)), [], mark);
  }
});

test('switch on: an artifact that is only in the host folder is not looked for, and a changed report copy or seat file voids the ACCEPT', async () => {
  const w = world({ on: true });
  const t = w.report({ report: '' });
  fs.mkdirSync(path.join(w.tasks, 'report-fixture'), { recursive: true });
  fs.writeFileSync(path.join(w.tasks, 'report-fixture', 'NOTES.md'), 'host side');
  const none = w.m._snapshotArtifacts(w.team, t, { write: true });
  assert.deepStrictEqual([none.ok, none.recovery], [false, 'hand']);

  w.patch('t2', { report: 'said' });
  const first = w.m._snapshotArtifacts(w.team, w.f.one('t2'), { write: true });
  assert.deepStrictEqual([first.ok, first.files], [true, []], 'the report alone is enough');
  assert.strictEqual(w.m._snapshotArtifacts(w.team, w.f.one('t2')).digest, first.digest);
  fs.writeFileSync(path.join(w.tasks, 'report-fixture', 'REPORT-t2-r1.md'), 'other');
  const copied = w.m._snapshotArtifacts(w.team, w.f.one('t2')).digest;
  assert.notStrictEqual(copied, first.digest);
  fs.mkdirSync(path.join(w.seat, 'tasks', 'report-fixture'), { recursive: true });
  fs.writeFileSync(path.join(w.seat, 'tasks', 'report-fixture', 'late.md'), 'late');
  await w.m._landArtifactAccept(w.team, 't2');
  assert.deepStrictEqual([w.f.one('t2').closedOut, w.f.one('t2').verifyHold.step], [undefined, 'verify: artifact']);
});

test('switch on: a seat folder that is a link or is not there is not opened to the reviewer of a branch', () => {
  const w = world({ on: true });
  const at = path.join(w.seat, 'tasks', 'merge-fixture');
  const dirs = () => { w.reviews.length = 0; w.m._spawnTicketReview(w.team, 't1', path.join(w.dir, 'review-t1-r1.diff'), null, { round: 0 }); return w.reviews[0].addDirs; };
  assert.deepStrictEqual(dirs(), [w.dir]);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(mkTmpRoot('clodex-outside-'), at);
  assert.deepStrictEqual(dirs(), [w.dir]);
  fs.unlinkSync(at);
  fs.mkdirSync(at);
  assert.deepStrictEqual(dirs(), [w.dir, at]);
});

test('engine.js: the switch is one dependency that answers true, given to its three readers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.deepStrictEqual(src.match(/.*seatFolderSplit.*/g).map((l) => l.trim()), [
    'const seatFolderSplit = () => true;', 'seatFolderSplit, addNote: (note) => notifications.add(note),', 'getWorkRoot, seatFolderSplit,', 'seatFolderSplit,', 'getWorkRoot, recheckWorkRoot, seatFolderSplit,',
  ]);
  assert.deepStrictEqual(src.match(/.*recheckWorkRoot.*/g).map((l) => l.trim()), [
    'const { getWorkRoot, recheckWorkRoot, restoreWorkRootEnv } = resolveWorkRoot({',
    'recheckWorkRoot,', 'getWorkRoot, recheckWorkRoot, seatFolderSplit,', 'recheckWorkRoot();', 'recheckWorkRoot,',
  ]);
});
