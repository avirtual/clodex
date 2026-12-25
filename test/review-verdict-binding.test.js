'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { mkRepo, mkMerge, commitOnBranch, ACCEPT } = require('./lib/ticket-auto-merge-fixture');

const REWORK = 'VERDICT: REWORK\n\nMUST-FIX\n- the guard is inverted\n';

function spawnReviewer(f) {
  const before = new Set(f.persistence.list().map((e) => e.name));
  f.m._handleTeamReview(f.m.sessions.get('lead'), 'review t1', { ticketId: 't1', onReply: () => {} });
  const rec = f.persistence.list().find((e) => !before.has(e.name));
  assert.ok(rec, 'ENTER: the reviewer seat was reserved');
  return rec;
}

const leadReject = (f, reason = 'the guard is inverted') =>
  f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'reject', id: 't1', who: null, body: reason });

const discards = (f) => f.gated.filter((g) => g.target === 'lead' && /DISCARDED\]/.test(g.body));

function world() {
  const repo = mkRepo();
  const reviewed = commitOnBranch(repo.dir, 'tl-1', 'work.txt', 'the work\n');
  const f = mkMerge({ repo });
  f.m._runTicketLoop = () => {};
  assert.strictEqual(f.one().rounds[0].headSha, reviewed, 'ENTER: round 1 read the reviewed sha');
  return { repo, reviewed, f };
}

test('the spawn records the round, the rework round and the commit the reviewer reads', () => {
  const { reviewed, f } = world();
  const rec = spawnReviewer(f);
  assert.strictEqual(rec.reviewRound, 1, '_reviewBindingOf stamps the round the reviewer reads');
  assert.strictEqual(rec.reviewReworkRound, 0);
  assert.strictEqual(rec.reviewHead, reviewed);
  assert.strictEqual(rec.reviewTicket, 't1', 'the routing seed is still there beside the binding');
});

test('the finding: done, reviewer starting, reject, hand pushes, old ACCEPT arrives — nothing merges, the ticket stays in rework', async () => {
  const { repo, reviewed, f } = world();
  const rec = spawnReviewer(f);
  const before = f.masterHead();

  leadReject(f);
  const t1 = f.one();
  assert.strictEqual(t1.state, 'open', 'ENTER: the reject reopened the ticket');
  assert.strictEqual(t1.reworkRound, 1, 'ENTER: rework round 1 is open');
  assert.ok(f.persistence.get(rec.name), 'ENTER: the starting reviewer survived the reject');
  const late = commitOnBranch(repo.dir, 'tl-1', 'late.txt', 'the fix\n');
  f.seat(rec.name);
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), ACCEPT);
  await f.m._mergeChain;

  const t = f.one();
  assert.strictEqual(t.verdict, undefined, 'the stale ACCEPT was not saved');
  assert.strictEqual(t.mergeWaiting, undefined, 'no merge was queued');
  assert.strictEqual(t.state, 'open');
  assert.strictEqual(t.reworkRound, 1, 'the ticket is still in its rework round');
  assert.strictEqual(t.reviewRound, undefined, 'no review round was counted');
  assert.strictEqual(f.masterHead(), before, 'master did not move');
  assert.deepStrictEqual(f.landed(), [], 'no MERGED notice');
  const d = discards(f);
  assert.strictEqual(d.length, 1, `_discardStaleVerdict sends exactly one notice to the lead. Got:\n${f.gated.map((g) => `${g.target}: ${g.body}`).join('\n---\n')}`);
  assert.ok(d[0].body.includes(reviewed.slice(0, 8)) && d[0].body.includes(late.slice(0, 8)),
    `the notice names the commit read and the commit there now. Got:\n${d[0].body}`);
  assert.match(d[0].body, /with team-hand in rework round 1/, 'a ticket back with its hand stays with its hand');
  assert.ok(!f.persistence.get(rec.name), 'the stale reviewer was retired');
});

test('a reject alone, with no new commit, also ends the reviewer\'s round', async () => {
  const { f } = world();
  const rec = spawnReviewer(f);
  const before = f.masterHead();
  leadReject(f);
  f.seat(rec.name);
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), ACCEPT);
  await f.m._mergeChain;

  const t = f.one();
  assert.strictEqual(t.verdict, undefined);
  assert.strictEqual(t.mergeWaiting, undefined);
  assert.strictEqual(f.masterHead(), before, 'a rejected ticket is not merged on the pre-reject ACCEPT');
  assert.strictEqual(discards(f).length, 1);
  assert.match(discards(f)[0].body, /rework round 0\), but tl-1 is at \S+ \(review round 1, rework round 1\)/);
});

test('an ACCEPT for the commit under review lands as today', async () => {
  const { f } = world();
  const rec = spawnReviewer(f);
  f.seat(rec.name);
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), ACCEPT);

  const t = f.one();
  assert.strictEqual(t.verdict, 'ACCEPT');
  assert.strictEqual(t.reviewRound, 1);
  assert.deepStrictEqual(discards(f), [], 'nothing was discarded');
});

test('a REWORK for an old commit is discarded the same way, and the ticket in review gets a reviewer for the tip', async () => {
  const { repo, reviewed, f } = world();
  const rec = spawnReviewer(f);
  f.seat(rec.name);
  const late = commitOnBranch(repo.dir, 'tl-1', 'late.txt', 'more work\n');
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), REWORK);

  const t = f.one();
  assert.strictEqual(t.verdict, undefined, 'the stale REWORK was not saved');
  assert.strictEqual(t.reworkRound, undefined, 'no rework round was opened');
  assert.strictEqual(t.mustFix, undefined);
  assert.deepStrictEqual(f.gated.filter((g) => g.target === 'team-hand'), [], 'the hand was not sent a rework');
  assert.strictEqual(t.state, 'done');
  assert.strictEqual(t.loopStep, 'verify', 'the ticket in review re-runs from verify so the tip gets its reviewer');
  const d = discards(f);
  assert.strictEqual(d.length, 1);
  assert.ok(d[0].body.includes(reviewed.slice(0, 8)) && d[0].body.includes(late.slice(0, 8)), `both commits named. Got:\n${d[0].body}`);
  assert.match(d[0].body, /REWORK DISCARDED\]/);
  assert.match(d[0].body, new RegExp(`A reviewer for ${late.slice(0, 8)} is being spawned`));
});

test('a stale verdict on a ticket whose tip already has another reviewer names that reviewer and spawns nothing', async () => {
  const { repo, f } = world();
  const rec = spawnReviewer(f);
  f.seat(rec.name);
  commitOnBranch(repo.dir, 'tl-1', 'late.txt', 'more work\n');
  f.persistence.upsert({ name: 'team-reviewer-9', ephemeral: true, reviewFor: 'lead', reviewTicket: 't1' });
  f.seat('team-reviewer-9');
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(rec.name), ACCEPT);

  assert.strictEqual(f.one().loopStep, 'review', 'nothing re-ran');
  assert.match(discards(f)[0].body, /team-reviewer-9 is reviewing/);
});

test('a verdict from a reviewer of an earlier round is discarded even when the tip is unchanged', async () => {
  const { reviewed, f } = world();
  const r1 = spawnReviewer(f);
  f.seat(r1.name);
  {
    const ts = f.tstore.load(f.team.root);
    const t = ts.find((x) => x.id === 't1');
    t.reviewRound = 1;
    f.tstore.save(f.team.root, ts);
  }
  assert.strictEqual(f.m._staleVerdictOf(f.team, f.one(), r1).nowRound, 2, 'ENTER: the ticket is in review round 2');
  f.gated.length = 0;

  await f.m._handleReviewDone(f.m.sessions.get(r1.name), ACCEPT);

  const t = f.one();
  assert.strictEqual(t.verdict, undefined, 'round 1\'s late ACCEPT did not land on round 2');
  assert.strictEqual(t.reviewRound, 1, 'the round counter did not move');
  assert.strictEqual(t.mergeWaiting, undefined);
  const d = discards(f);
  assert.strictEqual(d.length, 1);
  assert.match(d[0].body, /\(review round 1, rework round 0\), but tl-1 is at \S+ \(review round 2, rework round 0\)/);
  assert.match(d[0].body.split('\n')[0], new RegExp(`read ${reviewed.slice(0, 8)} .* is at ${reviewed.slice(0, 8)} `), 'the same commit is named on both sides');
});

test('a reviewer record with no binding (spawned before this change) lands its verdict as before', async () => {
  const { f } = world();
  const rec = f.reviewer('team-reviewer-old', 't1');
  f.gated.length = 0;

  await f.m._handleReviewDone(rec, ACCEPT);

  assert.strictEqual(f.one().verdict, 'ACCEPT');
  assert.deepStrictEqual(discards(f), []);
});

test('the binding survives a cold respawn, which names only the ticket-seat fields', () => {
  const { createSessionManager } = require('../session-manager');
  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || null,
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
  };
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    notifyOS: () => {},
    fs: require('node:fs'),
  });
  const m = new SessionManager();
  const entry = { name: 'rv', reviewFor: 'lead', reviewTicket: 't1', reviewRound: 2, reviewReworkRound: 1, reviewHead: 'a'.repeat(40) };
  m._preserveAcrossRestart('rv', entry, ['ephemeral', 'reviewFor', 'reviewTicket', 'createdAt']);
  persistence.upsert({ name: 'rv', type: 'claude', cwd: '/proj', sessionId: 'c' });
  const after = persistence.get('rv');
  assert.deepStrictEqual(
    { reviewRound: after.reviewRound, reviewReworkRound: after.reviewReworkRound, reviewHead: after.reviewHead },
    { reviewRound: 2, reviewReworkRound: 1, reviewHead: 'a'.repeat(40) },
    'a respawned reviewer with no binding lands its verdict unbound, which is the hole this ticket closes');
});
