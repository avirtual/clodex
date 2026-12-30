'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { ACCEPT, SUITE_STUBS, commitOnBranch } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { parseWithRegistry } = require('../intent-registry');
const { unchangedSinceRework } = require('../team-tickets');

const STEP = 'review: rework-unchanged';
const HELD = `[ticket t1 ESCALATED] the loop stopped at: ${STEP}`;
const MUST = 'work.txt:1 says the wrong word';
const REWORK = `VERDICT: REWORK\n\nMUST-FIX\n- ${MUST}\n\nNITS\n(none)\n`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function until(what, ready) {
  for (let i = 0; i < 1e6; i += 1) {
    if (ready()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`never happened: ${what}`);
}

function world({ report = false, lane = 'review-first' } = {}) {
  const c = candidateFixture(['green'], {
    lane,
    ticketOver: {
      state: 'open', loopStep: undefined, report: undefined, rounds: [], spec: 'fix the word', taskDir: 'tasks/words',
      ...(report ? { done: 'report', worktree: undefined } : {}),
    },
  });
  const { f, repo } = c;
  const wt = path.join(repo.dir, 'wt', 'scripts');
  fs.mkdirSync(wt, { recursive: true });
  const w = { f, repo, runs: c.runs, wt, one: () => f.one(), said: [] };
  w.suite = (stub) => fs.writeFileSync(path.join(wt, 'run-tests.js'), SUITE_STUBS[stub]);
  w.suite('green');
  const loops = [];
  const loop = f.m._runTicketLoop;
  f.m._runTicketLoop = (...a) => { const p = loop.apply(f.m, a); loops.push(p); return p; };
  w.loops = loops;
  w.reviewers = () => f.created.map((r) => r.name).filter((n) => n.startsWith('team-reviewer'));
  w.settle = async () => {
    const before = w.count;
    while (loops.length) await loops.shift();
    if (w.one().loopStep === 'review') await until('the reviewer spawn to settle', () => w.reviewers().length > before && !w.one().verifyPhase);
    w.count = w.reviewers().length;
  };
  w.count = 0;
  w.say = async (line, who = 'lead') => {
    f.m._handleTask(f.m.sessions.get(who), parseWithRegistry(line));
    await w.settle();
  };
  w.close = (text) => w.say(`[agent:task done t1] ${text}`, 'team-hand');
  w.verdict = async (text) => {
    const name = w.reviewers().pop();
    f.persistence.upsert({ name, ephemeral: true, reviewFor: 'lead', reviewTicket: 't1' });
    f.m._handleReviewDone(f.m.sessions.get(name) || f.seat(name), text);
    await f.m._mergeChain;
  };
  w.patch = (change) => f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't1' ? { ...t, ...change(t) } : t)));
  w.held = () => f.esc().map((e) => e.body.split('\n')[0]);
  w.events = (kind) => (w.one().events || []).filter((e) => e.kind === kind);
  w.dir = () => {
    const { dir } = f.m._seatTicketDir(f.team, w.one(), { byId: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  w.commit = (n) => commitOnBranch(repo.dir, 'tl-1', `more-${n}.txt`, `${n}\n`);
  return w;
}

async function reworked(opts = {}, before = () => {}) {
  const w = world(opts);
  before(w);
  await w.close('first close');
  assert.strictEqual(w.reviewers().length, 1, 'ENTER: the first close spawns a reviewer');
  await w.verdict(REWORK);
  const t = w.one();
  assert.deepStrictEqual([t.state, t.verdict, t.reviewRound, t.reworkRound, w.held()], ['open', 'REWORK', 1, 1, []], 'ENTER: round 1 came back');
  return w;
}

function assertHeld(w, { reviewers = 1, round = 1, notices = 1 } = {}) {
  const t = w.one();
  assert.deepStrictEqual(w.held(), Array(notices).fill(HELD));
  assert.strictEqual(w.reviewers().length, reviewers, 'no reviewer was spawned');
  assert.deepStrictEqual([t.state, t.loopStep, t.verifyHold.step, t.verifyPhase], ['done', 'verify', STEP, undefined]);
  assert.deepStrictEqual([t.verdict, t.reviewRound, t.mustFix], ['REWORK', round, `- ${MUST}`]);
  assert.deepStrictEqual([...new Set(w.events('verdict').map((e) => e.verdict))], ['REWORK'], 'no ACCEPT landed');
}

function assertReviewed(w, reviewers = 2) {
  assert.deepStrictEqual([w.held(), w.reviewers().length, w.one().loopStep, w.one().verifyHold], [[], reviewers, 'review', undefined]);
}

test('_runTicketLoop, _holdUnchangedRework: an unchanged tip with a rewritten close report is held for the lead, and one commit more gets a reviewer', async () => {
  const w = await reworked();
  const [was] = w.one().rounds;
  assert.deepStrictEqual([was.headSha, was.reviewBase, was.specSha], [w.repo.tips[1], w.repo.baseSha, sha256('fix the word')]);
  await w.close('budget ran out, nothing applied');
  assertHeld(w);
  const { body, target } = w.f.esc()[0];
  assert.strictEqual(target, 'lead');
  for (const part of [
    'the REWORK verdict of review round 1 still stands (review-t1-r1.verdict.md)', w.repo.tips[1], MUST, 'budget ran out, nothing applied',
    '[agent:task reject t1] <what to do>', '[agent:task cancel t1]', '[agent:task retry t1]',
  ]) assert.ok(body.includes(part), `${part}\n${body}`);
  const logged = w.f.logs.map((l) => l.msg).join('\n');
  assert.ok(logged.includes(`escalated at ${STEP}`), 'ENTER: the escalation is logged');
  assert.ok(!logged.includes(MUST) && !logged.includes('budget ran out'), 'neither the must-fix nor the report is');

  w.commit(1);
  await w.close('applied');
  assert.deepStrictEqual([w.held().length, w.reviewers().length, w.one().loopStep, w.one().verifyHold], [1, 2, 'review', undefined]);
});

test('_runTicketLoop: the check runs after the suite, so a red suite still goes back to the hand', async () => {
  const w = await reworked({ lane: 'post' });
  w.suite('red');
  await w.close('closed red');
  assert.deepStrictEqual([w.one().state, w.one().reworkRound, w.held(), w.reviewers().length], ['open', 2, [], 1]);
  w.suite('green');
  const ran = w.runs.length;
  await w.close('closed green');
  assert.strictEqual(w.runs.length, ran + 1, 'the suite ran before the hold');
  assertHeld(w);
});

test('_runTicketLoop: a spec changed by task respec on the same tip is reviewed', async () => {
  const w = await reworked();
  await w.say('[agent:task respec t1] fix the other word\ntasks/words/SPEC.md');
  await w.close('closed');
  assertReviewed(w);
});

test('_runTicketLoop: a review base that moved under the same tip is reviewed', async () => {
  const w = await reworked();
  w.f.m._reviewBase = async () => `${w.repo.baseSha}^0`;
  await w.close('closed');
  assertReviewed(w);
});

test('_runTicketLoop, _stampRoundEvidence: a round with no evidence, as on a ticket older than it, is reviewed', async () => {
  const w = await reworked();
  w.patch((t) => ({ rounds: t.rounds.map(({ specSha, reviewBase, ...r }) => r) }));
  await w.close('closed');
  assertReviewed(w);
});

test('_taskRejectFollowUp: words from the lead on the ticket the verdict reopened make an unchanged close reviewed', async () => {
  const w = await reworked();
  await w.say('[agent:task reject t1] the word is right, say why');
  assert.deepStrictEqual([w.one().state, w.one().reworkRound, w.one().reworkReasons.map((r) => r.by)], ['open', 1, ['ticket-loop', 'lead']], 'ENTER: the round went on');
  await w.close('said why');
  assertReviewed(w);
});

test('_runTicketLoop: a reject by the lead since the verdict is reviewed', async () => {
  const w = await reworked();
  await w.close('closed');
  assertHeld(w);
  await w.say('[agent:task reject t1] the word is right, say why');
  assert.deepStrictEqual([w.one().state, w.one().reworkRound], ['open', 2]);
  await w.close('said why');
  assert.deepStrictEqual([w.held().length, w.reviewers().length, w.one().loopStep], [1, 2, 'review']);
});

test('_runTicketLoop: a report with no file is decided by its text', async () => {
  const same = await reworked({ report: true });
  const [was] = same.one().rounds;
  assert.deepStrictEqual([was.artifactFiles, was.artifactSha, was.reportSha, was.specSha], [0, sha256(''), sha256('first close'), sha256('fix the word')]);
  await same.close('first close');
  assertHeld(same);
  assert.ok(same.f.esc()[0].body.includes(sha256('first close')));

  const corrected = await reworked({ report: true });
  await corrected.close('second close, corrected');
  assertReviewed(corrected);
});

const put = (w, name, text) => fs.writeFileSync(path.join(w.dir(), name), text);

test('_runTicketLoop: a report with files is decided by their paths and content, not by its text', async () => {
  const filed = () => reworked({ report: true }, (w) => put(w, 'answer.md', 'the answer\n'));
  const same = await filed();
  const { artifactFiles, artifactSha } = same.one().rounds[0];
  assert.deepStrictEqual([artifactFiles, artifactSha], [1, sha256(`answer.md\0${sha256('the answer\n')}\n`)], 'the REPORT copy of the loop is left out');
  await same.close('a new cover note');
  assert.ok(fs.existsSync(path.join(same.dir(), 'REPORT-t1-r2.md')), 'ENTER: the close added another copy');
  assertHeld(same);
  assert.ok(same.f.esc()[0].body.includes(artifactSha));

  const renamed = await filed();
  fs.renameSync(path.join(renamed.dir(), 'answer.md'), path.join(renamed.dir(), 'final.md'));
  await renamed.close('first close');
  assertReviewed(renamed);

  const edited = await filed();
  put(edited, 'answer.md', 'the other answer\n');
  await edited.close('first close');
  assertReviewed(edited);
});

test('_snapshotArtifacts: a file refused for being a link counts in artifactSha, and one named like a report copy counts where the host folder is apart', async () => {
  const w = world({ report: true });
  put(w, 'answer.md', 'the answer\n');
  put(w, 'REPORT-t1-r1.md', 'mine\n');
  const snap = () => w.f.m._snapshotArtifacts(w.f.team, w.one()).evidence;
  const alone = snap();
  assert.strictEqual(alone.artifactFiles, 1);
  fs.symlinkSync(path.join(w.dir(), 'answer.md'), path.join(w.dir(), 'link.md'));
  const linked = snap();
  assert.strictEqual(linked.artifactFiles, 1);
  assert.notStrictEqual(linked.artifactSha, alone.artifactSha);
  const dir = mkTmpRoot('clodex-host-side-');
  const seat = w.f.m._seatTicketDir(w.f.team, w.one(), { byId: true });
  Object.assign(w.f.m, { _seatTicketDir: () => seat, _hostTicketDir: () => ({ ok: true, dir, base: dir }) });
  assert.strictEqual(snap().artifactFiles, 2);
});

test('_runTicketLoop, _resumeOrphanedVerify, _resumeHostHeldVerifies: a held row is left alone by a second run, a restart and a second unchanged close', async () => {
  const w = await reworked();
  await w.close('closed');
  assertHeld(w);
  const { m, team } = w.f;
  await m._runTicketLoop(team, 't1');
  assert.strictEqual(w.events('verify-hold').length, 1, 'the second run stops at the held row');
  assertHeld(w);

  const restart = async () => {
    m._verifyLooped = new Set();
    m._verifyHostHeld = new Map([['k', { team, ticketId: 't1' }]]);
    w.loops.length = 0;
    m._resumeOrphanedVerify(team);
    m._resumeHostHeldVerifies();
    const ran = w.loops.length;
    await w.settle();
    return ran;
  };
  assert.strictEqual(await restart(), 0);
  assertHeld(w);

  await w.close('closed once more');
  assertHeld(w);
  assert.strictEqual(w.one().report, 'closed once more');

  w.patch(() => ({ verifyHold: undefined }));
  assert.ok(await restart() > 0, 'ENTER: without the hold the same restart runs the loop');
});

test('_taskRetry: forces one review, and an unchanged close after its REWORK is held again', async () => {
  const w = await reworked();
  await w.close('closed');
  assertHeld(w);
  await w.say('[agent:task retry t1]');
  assert.deepStrictEqual([w.reviewers().length, w.one().loopStep, w.one().verifyHold, w.held().length], [2, 'review', undefined, 1]);
  assert.deepStrictEqual(w.events('review-forced').map(({ by, reworkRound }) => [by, reworkRound]), [['lead', 1]]);
  assert.deepStrictEqual([w.one().reviewRound, w.one().reworkRound], [1, 1], 'no round moved');

  await w.verdict(REWORK);
  assert.deepStrictEqual([w.one().reviewRound, w.one().reworkRound], [2, 2]);
  await w.close('closed');
  assertHeld(w, { reviewers: 2, round: 2, notices: 2 });
  assert.strictEqual(w.events('review-forced').length, 1);
  await w.say('[agent:task retry t1]');
  assert.deepStrictEqual([w.reviewers().length, w.events('review-forced').map((e) => e.reworkRound)], [3, [1, 2]]);
});

test('_taskRetry: a report ticket held as unchanged gets its one review too', async () => {
  const w = await reworked({ report: true });
  await w.close('first close');
  assertHeld(w);
  await w.say('[agent:task retry t1]');
  assert.deepStrictEqual([w.reviewers().length, w.one().loopStep, w.events('review-forced').length], [2, 'review', 1]);
});

test('_taskCancel, heldUnchanged: takes a ticket held as unchanged, and refuses one closed at any other step', async () => {
  const w = await reworked();
  await w.close('closed');
  assertHeld(w);
  const held = w.one().verifyHold;
  w.patch(() => ({ verifyHold: { ...held, step: 'verify: diff' } }));
  await w.say('[agent:task cancel t1] not worth it');
  assert.strictEqual(w.one().state, 'done');
  w.patch(() => ({ verifyHold: held }));
  await w.say('[agent:task cancel t1] not worth it');
  assert.deepStrictEqual([w.one().state, w.one().loopStep, w.one().verifyHold, w.reviewers().length], ['cancelled', undefined, undefined, 1]);
});

test('_taskCancel: a seat that went on to its next ticket when it closed the held one gets no replay of it', async () => {
  const w = await reworked();
  const seat = w.one().assignee;
  w.f.tstore.save(w.f.team.root, [...w.f.tstore.load(w.f.team.root), { id: 't2', state: 'open', spec: 'the next one', assignee: seat, role: 'hand', openedAt: 2, startedAt: 2, lastActivityAt: 2 }]);
  const to = (re) => w.f.gated.filter((g) => g.target === seat && re.test(g.body)).length;
  await w.close('closed');
  assertHeld(w);
  assert.strictEqual(to(/^\[ticket t2 REPLAY\]/), 1, 'ENTER: the close advanced the seat');
  const said = [];
  w.f.m._taskAck = (s, text) => said.push(text);
  w.f.injected.length = 0;
  await w.say('[agent:task cancel t1] not worth it');
  await until('the reply', () => said.length + w.f.injected.length > 0);
  assert.strictEqual(w.one().state, 'cancelled');
  assert.deepStrictEqual([to(/^\[ticket t2 REPLAY\]/), to(/^\[ticket t1 cancelled\]/)], [1, 1]);
  assert.ok(![...said, ...w.f.injected].join('\n').includes('next: t2'), said.join('\n'));
});

const CODE = { specSha: 's', headSha: 'h', reviewBase: 'b' };
const FILES = { specSha: 's', artifactSha: 'a', artifactFiles: 2, reportSha: 'r' };
const row = (evidence, over = {}, entry = {}) => ({
  reviewRound: 2, reworkRound: 2, rounds: [{ round: 1, verdict: 'REWORK', reviewedAt: 5, ...evidence }, { round: 2, verdict: 'REWORK', reviewedAt: 50, ...evidence, ...entry }, { round: 3, verdict: null }],
  reworkReasons: [{ at: 20, by: 'lead' }, { at: 51, by: 'ticket-loop' }], events: [], ...(evidence === FILES ? { done: 'report' } : {}), ...over,
});

test('unchangedSinceRework: names the round that stands when every condition holds', () => {
  assert.strictEqual(unchangedSinceRework(row(CODE), CODE).round, 2);
  assert.strictEqual(unchangedSinceRework(row(FILES), { ...FILES, reportSha: 'other' }).round, 2);
  const bare = { ...FILES, artifactFiles: 0 };
  assert.strictEqual(unchangedSinceRework({ ...row(bare), done: 'report' }, bare).round, 2);
});

for (const [what, ticket, now] of [
  ['a first close', row(CODE, { reviewRound: 0 }), CODE],
  ['a close after an ACCEPT', row(CODE, {}, { verdict: 'ACCEPT' }), CODE],
  ['two entries for the round', row(CODE, { rounds: [2, 2].map((round) => ({ round, verdict: 'REWORK', reviewedAt: 50, ...CODE })) }), CODE],
  ['no time on the verdict', row(CODE, {}, { reviewedAt: null }), CODE],
  ['a reason by the lead at the time of the verdict', row(CODE, { reworkReasons: [{ at: 50, by: 'lead' }] }), CODE],
  ['a reason by the lead with no time', row(CODE, { reworkReasons: [{ by: 'lead' }] }), CODE],
  ['a review forced in this rework round', row(CODE, { events: [{ kind: 'review-forced', reworkRound: 2 }] }), CODE],
  ['another spec', row(CODE), { ...CODE, specSha: 'x' }],
  ['another tip', row(CODE), { ...CODE, headSha: 'x' }],
  ['another review base', row(CODE), { ...CODE, reviewBase: 'x' }],
  ['no tip now', row(CODE, {}, { headSha: null }), { ...CODE, headSha: null }],
  ['no spec hash on the round', row(CODE, {}, { specSha: undefined }), CODE],
  ['a review base of the wrong type', row(CODE, {}, { reviewBase: 7 }), { ...CODE, reviewBase: 7 }],
  ['no review base on the round', row(CODE, {}, { reviewBase: null }), CODE],
  ['another artifact set', row(FILES), { ...FILES, artifactSha: 'x' }],
  ['another count of files', row(FILES), { ...FILES, artifactFiles: 3 }],
  ['a count of the wrong type', row(FILES, {}, { artifactFiles: '2' }), { ...FILES, artifactFiles: '2' }],
  ['no report hash on the round', row(FILES, {}, { reportSha: undefined }), FILES],
  ['another report text with no file', row(FILES, {}, { artifactFiles: 0 }), { ...FILES, artifactFiles: 0, reportSha: 'x' }],
]) {
  test(`unchangedSinceRework: ${what} is reviewed`, () => assert.strictEqual(unchangedSinceRework(ticket, now), null));
}

test('unchangedSinceRework: a review forced in an earlier rework round does not count', () => {
  assert.strictEqual(unchangedSinceRework(row(CODE, { events: [{ kind: 'review-forced', reworkRound: 1 }] }), CODE).round, 2);
});

test('_runTicketLoop: an ACCEPT after a changed close merges as before', async () => {
  const w = await reworked();
  w.commit(1);
  await w.close('applied');
  assertReviewed(w);
  await w.verdict(ACCEPT);
  assert.deepStrictEqual([w.f.landed().length, w.one().closedOut, w.held()], [1, true, []]);
});
