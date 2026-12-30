'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { seatWorld, HAND, REWORK } = require('./lib/seat-lines-fixture');

const until = async (what, ready) => {
  for (let i = 0; i < 200000 && !ready(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(ready(), `ENTER: ${what}`);
};
const REPORT = { done: 'report', worktree: undefined };
const heldFor = (w, n) => `${n} file(s) of this ticket are in ${w.old}, where seats kept task files before. Only files under ${w.now} are reviewed. `
  + 'Copy what belongs to your submission there, then close this ticket again; files left in the old folder are not part of it.';
const movedFor = (w, n) => `the set under review was recorded for another folder than the one this ticket has now, so no review of it counts. ${heldFor(w, n)}`;
const notPart = (w, n) => `OLD FOLDER: ${w.old}, where seats kept task files before, holds ${n} file(s) of this ticket that are not part of this submission.`;
const oldFiles = (w) => `\nFiles written for this ticket before seats got their own work folder are in ${w.old}: read them there and write new files only under the folder above.\n`;
const unusable = (w) => `The seat work folder ${w.workRoot} can be written by its group or by others; remove write access for group and others.`;

function world({ on = true, reason = null } = {}, over = REPORT) {
  const sw = { on };
  const w = seatWorld({ on, reason, extraDeps: { seatFolderSplit: () => sw.on }, ticketOver: {
    spec: 'look into it — tasks/first', taskDir: 'tasks/first', assignee: HAND, role: 'hand', startedAt: 1, ...over,
  } });
  w.sw = sw;
  w.old = path.join(w.host, 'tasks', 'first');
  w.now = path.join(w.seat, 'tasks', 'first');
  w.put = (dir, ...names) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(dir, name), `${name}\n`);
  };
  w.count = (kind) => (w.f.one().events || []).filter((e) => e.kind === kind).length;
  w.holds = () => w.toHand().filter((t) => t.startsWith('[ticket t1 HELD]'));
  w.scopes = () => w.toReviewer().filter((t) => t.startsWith('You are reviewing'));
  w.close = async (what, body = 'did it') => {
    const before = [w.count('verify-hold'), w.scopes().length];
    const said = await w.verb('_taskDone', HAND, { body });
    await until(`${what}: ${said}`, () => w.count('verify-hold') > before[0] || w.scopes().length > before[1]);
    await new Promise((r) => setImmediate(r));
  };
  w.accept = async () => {
    const holds = w.count('verify-hold');
    w.m._handleReviewDone(w.sess('team-reviewer-1'), ACCEPT);
    await until('the ACCEPT was carried out', () => w.count('verify-hold') > holds || !!w.f.one().acceptedAt);
  };
  w.listed = (round) => JSON.parse(fs.readFileSync(path.join(w.old, `.artifact-r${round}.json`), 'utf8')).files.map((f) => f.path);
  w.dirs = () => {
    const seen = [];
    const spawn = w.m._handleTeamReview;
    w.m._handleTeamReview = (session, scope, opts) => { seen.push(opts.addDirs); return spawn(session, scope, opts); };
    return seen;
  };
  return w;
}
const at = (w) => [w.holds().length, w.scopes().length, w.count('folder-moved'), !!w.f.one().acceptedAt];

test('_oldSeatFiles, _folderMark: files only in the old folder: held once with both paths, and the same close again is reviewed on the seat folder alone, with one sentence on what is left out', async () => {
  const w = world();
  w.put(w.old, 'a.md', 'b.md', 'COST.json', 'REPORT-t1-r1.md');
  await w.close('the first close');
  assert.deepStrictEqual(at(w), [1, 0, 1, false]);
  assert.ok(w.holds()[0].includes(`the loop stopped at: verify: artifact\n\nEVIDENCE: ${heldFor(w, 2)}\n`), w.holds()[0]);
  assert.ok(w.holds()[0].includes(`TASK DIR: ${w.now} — use this path`), w.holds()[0]);
  assert.deepStrictEqual([w.f.one().verifyHold.step, w.f.one().verifyHold.recovery, w.f.one().artifact], ['verify: artifact', 'hand', undefined]);
  assert.strictEqual(fs.existsSync(path.join(w.old, '.artifact-r1.json')), false, 'no snapshot');
  const { at: when, ...mark } = w.f.one().events.find((e) => e.kind === 'folder-moved');
  assert.deepStrictEqual([typeof when, mark], ['number', { kind: 'folder-moved', by: 'ticket-loop', files: 2 }]);

  await w.close('the second close');
  assert.deepStrictEqual(at(w), [1, 1, 1, false]);
  assert.deepStrictEqual([w.scopes()[0].split(notPart(w, 2)).length - 1, w.listed(1), w.f.one().verifyHold], [1, [], undefined]);
  await w.accept();
  assert.deepStrictEqual(at(w), [1, 1, 1, true]);
  assert.strictEqual(fs.existsSync(w.workRoot), false, 'the host makes nothing in the work root');
  assert.deepStrictEqual(fs.readdirSync(w.old).filter((n) => /^[ab]\.md$/.test(n)), ['a.md', 'b.md']);
});

test('files in both folders: held once, and the snapshot of the next close lists the seat folder only', async () => {
  const w = world();
  w.put(w.old, 'only-old.md', 'both.md');
  w.put(w.now, 'only-new.md', 'both.md');
  await w.close('the first close');
  assert.deepStrictEqual(at(w), [1, 0, 1, false]);
  await w.close('the second close');
  assert.deepStrictEqual([at(w), w.listed(1), w.f.one().artifact.dir], [[1, 1, 1, false], ['both.md', 'only-new.md'], w.now]);
  assert.ok(!w.scopes()[0].includes('only-old.md'));
  w.m._handleReviewDone(w.sess('team-reviewer-1'), REWORK);
  await until('the rework', () => w.f.one().state === 'open');
  w.put(w.now, 'fixed.md');
  await w.close('the close of the next round');
  assert.deepStrictEqual([at(w), w.listed(2)], [[1, 2, 1, false], ['both.md', 'fixed.md', 'only-new.md']]);
});

test('an old folder that is empty or holds only what the loop wrote holds nothing; one that cannot be listed does, once', async () => {
  for (const [names, held] of [[[], 0], [['review-t1-r1.verdict.md', '.artifact-r9.json', 'REPORT-t1-r3.md'], 0], [['a.md'], 1]]) {
    const w = world();
    w.put(w.old, ...names);
    await w.close('the close');
    assert.deepStrictEqual(at(w), [held, 1 - held, held, false], names.join());
    assert.strictEqual(w.scopes().join('').includes('OLD FOLDER'), false);
  }
  const w = world();
  w.put(path.join(w.old, 'a/b/c/d/e/f/g/h/i'), 'deep.md');
  await w.close('the close');
  await w.close('the second close');
  assert.deepStrictEqual([at(w), w.f.one().events.find((e) => e.kind === 'folder-moved').files], [[1, 1, 1, false], null]);
  assert.ok(w.holds()[0].includes(heldFor(w, 'an unknown number of')) && w.scopes()[0].includes(notPart(w, 'an unknown number of')));
});

test('_landArtifactAccept, _holdMovedRecord: a review that runs across the change: its ACCEPT does not land, the hand gets both paths, and the next close is not held for the folder again', async () => {
  const w = world({ on: false });
  w.put(w.old, 'a.md');
  await w.close('the close before the change');
  assert.deepStrictEqual([at(w), w.f.one().artifact.dir], [[0, 1, 0, false], w.old]);
  w.sw.on = true;
  await w.accept();
  assert.deepStrictEqual(at(w), [1, 1, 1, false]);
  assert.ok(w.holds()[0].includes(`EVIDENCE: ${movedFor(w, 1)}\n`), w.holds()[0]);
  await w.close('the next close');
  assert.deepStrictEqual([at(w), w.scopes()[1].includes(notPart(w, 1))], [[1, 2, 1, false], true]);
  await w.accept();
  assert.deepStrictEqual(at(w), [1, 2, 1, true]);
});

test('_recordMoved: a record that names some third folder: no ACCEPT lands on it and no reviewer is given it', async () => {
  const third = mkTmpRoot('clodex-third-');
  const point = (w, dir) => { const rows = w.f.tstore.load(w.team.root); rows[0].artifact.dir = dir; w.f.tstore.save(w.team.root, rows); };
  for (const on of [true, false]) {
    const w = world({ on });
    w.put(w.now, 'a.md');
    w.put(w.old);
    if (!on) w.put(w.old, 'a.md');
    const dirs = w.dirs();
    await w.close('the close');
    point(w, third);
    w.m._spawnTicketReview(w.team, 't1', null, null, { round: 0 });
    assert.strictEqual(dirs.flat().includes(third), false);
    assert.deepStrictEqual([dirs.length, at(w)], on ? [1, [1, 1, 1, false]] : [2, [0, 2, 0, false]]);
    if (on) assert.ok(w.holds()[0].includes(movedFor(w, 0)) && !w.holds()[0].includes(third), w.holds()[0]);
    if (on) { await w.close('the next close'); assert.deepStrictEqual(dirs.length, 2); }
    point(w, third);
    await w.accept();
    assert.deepStrictEqual(at(w), on ? [2, 2, 1, false] : [0, 2, 0, true]);
  }
});

test('_recordedFolderIsNow: the same folder through a link is the same, whether or not all of it exists, and a neighbour, a parent or a child is not', async () => {
  for (const on of [true, false]) {
    const w = world({ on });
    const [root, want] = on ? [w.workRoot, w.now] : [w.f.home, w.old];
    fs.mkdirSync(root, { recursive: true });
    const link = path.join(mkTmpRoot('clodex-link-'), 'link');
    fs.symlinkSync(root, link);
    const linked = path.join(link, path.relative(root, want));
    assert.notStrictEqual(linked, want);
    const yes = (dir) => w.m._recordedFolderIsNow(w.team, { ...w.f.one(), artifact: { dir } });
    for (const made of [false, true]) {
      if (made) fs.mkdirSync(want, { recursive: true });
      assert.deepStrictEqual([want, linked, `${want}/`].map(yes), [true, true, true], `on: ${on}, made: ${made}`);
      assert.deepStrictEqual([`${want}x`, path.dirname(want), path.join(want, 'sub'), 'tasks/first', '', null, undefined].map(yes), Array(7).fill(false));
    }
  }
  const w = world();
  fs.mkdirSync(w.now, { recursive: true });
  w.put(w.now, 'a.md');
  const link = path.join(mkTmpRoot('clodex-link-'), 'link');
  fs.symlinkSync(w.workRoot, link);
  w.work.state = { ...w.work.state, root: link };
  await w.close('the close');
  assert.ok(w.f.one().artifact.dir.startsWith(link), 'ENTER: recorded through the link');
  w.work.state = { ...w.work.state, root: w.workRoot };
  await w.accept();
  assert.deepStrictEqual(at(w), [0, 1, 0, true]);
});

test('_workRootUnusable: an unusable work folder holds a report close and an ACCEPT for the operator, and the same close reaches a reviewer after the repair', async () => {
  const w = world({ reason: 'mode' });
  w.put(w.old, 'a.md');
  const holds = () => [w.f.one().verifyHold.step, w.f.one().verifyHold.recovery, w.f.one().verifyHold.evidence];
  await w.close('the first close');
  assert.deepStrictEqual([at(w), holds(), w.work.checks, w.f.one().artifact], [[0, 0, 0, false], ['verify: artifact', 'infra', unusable(w)], 1, undefined]);
  assert.strictEqual(fs.existsSync(path.join(w.old, 'REPORT-t1-r1.md')), false, 'nothing written');
  fs.rmSync(path.join(w.old, 'a.md'));
  w.work.state = { ...w.work.state, usable: true, reason: null };
  await w.close('the same close');
  assert.deepStrictEqual([at(w), w.work.checks], [[0, 1, 0, false], 2]);
  w.work.state = { ...w.work.state, usable: false, reason: 'mode' };
  await w.accept();
  assert.deepStrictEqual([at(w), holds(), w.work.checks], [[0, 1, 0, false], ['verify: artifact', 'infra', unusable(w)], 3]);
  w.work.state = { ...w.work.state, usable: true, reason: null };
  await w.close('the close after the second repair');
  await w.accept();
  assert.deepStrictEqual(at(w), [0, 2, 0, true]);
});

test('switch off, or on where the two roots are one: an unusable root and files in the folder change nothing for a report ticket', async () => {
  for (const [on, split] of [[false, true], [true, false]]) {
    const w = world({ on, reason: 'mode' });
    w.work.state = { ...w.work.state, split };
    w.put(w.old, 'a.md');
    await w.close('the close');
    assert.deepStrictEqual([at(w), w.listed(1), w.scopes()[0].includes('OLD FOLDER')], [[0, 1, 0, false], ['REPORT-t1-r1.md', 'a.md'], false]);
    await w.accept();
    assert.deepStrictEqual(at(w), [0, 1, 0, true]);
  }
});

test('a code ticket with files in the old folder, on an unusable root: closed and reviewed as ever', async () => {
  for (const reason of ['mode', null]) {
    const w = world({ reason }, {});
    w.team.mergeLane = 'review-first';
    w.put(w.old, 'JOURNAL.md');
    w.commit('work.txt');
    await w.close('the close');
    assert.deepStrictEqual([at(w), w.work.checks, w.scopes()[0].includes('OLD FOLDER')], [[0, 1, 0, false], 0, false]);
  }
});

test('_oldFolderLine: the TASK DIR line of a ticket with files in the old folder says where they are, for a local seat and with the switch on only', () => {
  for (const [on, names, said] of [[true, ['JOURNAL.md'], true], [true, ['review-t1-r1.diff'], false], [false, ['JOURNAL.md'], false]]) {
    const w = world({ on }, {});
    w.put(w.old, ...names);
    const row = w.f.one();
    const texts = [w.m._ticketTaskDirRender(w.team, row).line, w.m._redirectDeliveryText('t1', 'rejected', 'why', false, null, { team: w.team, ticket: row, seat: HAND })];
    w.m._deliverTicketSpec(w.team, row, row.spec, 'lead');
    w.m._notifyHandOfHold(w.team, 't1', 'a step', 'why');
    texts.push(...w.toHand());
    assert.strictEqual(texts.length, 4, 'ENTER: the line, a redirect, the spec and a hold');
    assert.deepStrictEqual(texts.map((t) => t.split(oldFiles(w)).length - 1), Array(4).fill(said ? 1 : 0));
    const far = { ...row, assignee: 'far@box' };
    w.f.tstore.save(w.team.root, [far]);
    w.m._deliverTicketSpec(w.team, far, far.spec, 'lead');
    w.m._notifyHandOfHold(w.team, 't1', 'a step', 'why');
    const remote = [...w.said.filter((s) => s.to === 'far@box').map((s) => s.text), w.m._redirectDeliveryText('t1', 'rejected', 'why', false, null, { team: w.team, ticket: far, seat: 'far@box' })];
    assert.strictEqual(remote.length, 3, 'ENTER: three texts to the remote seat');
    assert.ok(remote.every((t) => !t.includes(w.old) && !t.includes('own work folder')));
  }
});

test('_reworkSeatFor, _oldJournalClause: the first message of a replacement seat names an old journal beside the new one', async () => {
  for (const [on, name, clause] of [[true, 'JOURNAL.md', true], [true, 'notes.md', false], [false, 'JOURNAL.md', false]]) {
    const w = world({ on }, { state: 'done', closedAt: 6, report: 'did it' });
    w.put(w.old, name);
    w.f.persistence.upsert({ name: HAND, ephemeral: true });
    w.sess(HAND).ctxInfo = { tok: 900000, model: null };
    w.m.archive = async () => {};
    const preludes = [];
    w.m._spawnTicketSeat = (opener, team, ticket, role, seat, mode, backlog, prelude) => { preludes.push(prelude); };
    await w.verb('_taskReject', 'lead', { body: 'fix it' });
    assert.strictEqual(preludes.length, 1, 'ENTER: one replacement');
    const where = on ? w.now : 'your tree';
    assert.ok(preludes[0].includes(`and JOURNAL.md in ${where}${clause ? ` (an older one is in ${w.old})` : ''} before touching anything.`), preludes[0]);
  }
});

test('_spawnTicketReview: a report ticket with no snapshot, or no folder on this host, is held and gets no reviewer', () => {
  for (const [over, recovery] of [[{}, 'hand'], [{ taskDir: 'tasks/../../../../x', artifact: { dir: '/nowhere/x', round: 1, files: 1, digest: 'd' } }, 'spec']]) {
    const w = world({}, { ...REPORT, state: 'done', closedAt: 6, loopStep: 'verify', report: 'did it', ...over });
    assert.strictEqual(w.m._spawnTicketReview(w.team, 't1', null, null, { round: 0 }), 'verify: artifact');
    assert.deepStrictEqual([w.scopes().length, w.f.one().loopStep, w.f.one().verifyHold.recovery, w.count('folder-moved')], [0, 'verify', recovery, 0]);
  }
});
