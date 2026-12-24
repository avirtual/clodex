'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests } = require('./lib/run-ahead');
const {
  git, mkRepo, commitOnBranch, mkMerge, ACCEPT, LANDED, holdFile, holdOf, leadAccept, WAITING, bootLoop,
  stepRetry, addMergeTicket, boxMergeClient, hostHoldFor, waitings, plantRunner, mergeSubjects, trunkBranch,
  heldFixture, deadHoldBoot, leadVerb, history, holdNotes, twoTeams,
} = require('./lib/ticket-auto-merge-fixture');

const ahead = aheadTests(3);
const branchList = (repo) => git(repo.dir, ['branch', '--format=%(refname:short)']).split('\n').sort();

test('t2944: _taskVerifyLanded, _reverifyHold, _runHoldVerify — task verify on a held landed merge runs the suite on master as it stands, merges nothing, and a green ends the hold, closes the ticket and starts the waiting merge', ahead(async () => {
  const { repo, f, r, sha, park } = await heldFixture();
  await park();
  plantRunner(repo, 'green');
  const mergedAt = holdOf(repo).merges[0].mergedAt;
  const heads = [];
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = (team, ticket, site, opts) => { const { runnerRetry, ...rest } = opts; heads.push([ticket.id, f.masterHead(), site, rest, runnerRetry.resume]); return real(team, ticket, site, opts); };
  const said = await leadVerb(f, 'verify');
  await f.m._mergeChain;
  assert.deepStrictEqual(said, [`ticket t1: re-running the post-merge suite on master at ${sha.slice(0, 12)} (on this host); nothing is merged again. The hold stays until it passes.`]);
  assert.deepStrictEqual(heads[0], ['t1', sha, repo.dir, { merge: true, recovery: true }, false], 'ENTER: the run was over the merge as it stood');
  assert.deepStrictEqual(mergeSubjects(repo), ['Merge t2', 'Merge t1'], 'one merge of t1, and t2 after the hold');
  assert.deepStrictEqual(f.landed().map((l) => /^\[ticket (\S+)/.exec(l.body)[1]), ['t1', 't2']);
  assert.ok(f.landed()[0].body.includes(`Verified by a re-run on master at ${sha.slice(0, 12)}, ${Math.round((Date.now() - mergedAt) / 60000)} min after the merge.`), f.landed()[0].body);
  assert.deepStrictEqual([f.one().closedOut, 'mergeError' in f.one(), 'mergeHold' in f.one(), f.one().suiteProvenance.postMerge.outcome], [true, false, false, 'pass']);
  const [line] = history(repo);
  assert.deepStrictEqual([line.how, line.by, line.ticket, line.tip, line.reason, line.merges], ['green', 'lead', 't1', sha, null, [sha]]);
  assert.deepStrictEqual([f.esc().length, holdOf(repo), r.scheduled.length], [1, null, 1]);
}));

test('t2944: task verify home runs the suite on this host though the team has a runner, and records the reason', ahead(async () => {
  const { repo, f, sha } = await heldFixture({}, []);
  plantRunner(repo, 'green');
  const posts = [];
  const b = boxMergeClient('red', posts);
  f.deps.getSuiteClient = () => b.client;
  f.m._runnerPeerStatus = () => ({ id: 'p1' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  f.team.dir = mkTmpRoot('clodex-box-merge-');
  require('../team-box').writeBox(f.team.dir, b.def);
  assert.match((await leadVerb(f, 'verify', { home: true }))[0], /^error: a home verify needs a reason/);
  assert.strictEqual(holdOf(repo).state, 'unverified', 'ENTER: refused, still held');
  const said = await leadVerb(f, 'verify', { home: true, body: 'the runner is\ndown' });
  assert.match(said[0], /\(on this host\); nothing is merged again/);
  assert.deepStrictEqual([posts.length, holdOf(repo), f.landed().length], [0, null, 1]);
  assert.match(f.landed()[0].body, /Suite on master after the merge: 5\/5 passing, 0 failing \(exit 0\) \(home, by lead: the runner is down\)\./);
  assert.deepStrictEqual(history(repo).map((l) => [l.how, l.by, l.tip, l.reason]), [['green', 'lead', sha, 'the runner is\ndown']]);
  const { at, ...bypass } = f.one().suiteProvenance.postMerge.bypass;
  assert.deepStrictEqual(bypass, { by: 'lead', reason: 'the runner is\ndown', sha });

  const routed = await heldFixture({}, []);
  const c = boxMergeClient('green', posts);
  routed.f.deps.getSuiteClient = () => c.client;
  routed.f.m._runnerPeerStatus = () => ({ id: 'p1' });
  routed.f.team.testRunner = f.team.testRunner;
  routed.f.team.dir = f.team.dir;
  assert.match((await leadVerb(routed.f, 'verify'))[0], /\(routed\); nothing is merged again/);
  assert.deepStrictEqual([posts.length, holdOf(routed.repo)], [1, null], 'and without home the runner decides');
}));

test('t2944: a home verify that does not decide keeps its reason in the record\'s runs', ahead(async () => {
  const { repo, f, sha } = await heldFixture({}, []);
  await leadVerb(f, 'verify', { home: true, body: 'the runner is down' });
  assert.deepStrictEqual(holdOf(repo).runs.map((r) => [r.trigger, r.by, r.tested, r.code, r.reason]), [
    ['merge', 'ticket-loop', sha, 'no-totals', undefined], ['verify-home', 'lead', sha, 'no-totals', 'the runner is down'],
  ]);
  assert.deepStrictEqual([f.masterHead(), holdOf(repo).state, f.one().mergeError, f.esc().length], [sha, 'unverified', 'unverified', 2]);
  assert.match(f.esc()[1].body, /ran the suite \(merge, home\): undecided, no-totals; ran the suite \(verify-home, home\): undecided, no-totals\. Nothing was reverted/);
}));

for (const [verb, body] of [['verify', ''], ['unhold', 'I reverted it']]) {
  test(`t2944: _settleHeldMerge, _mergeFate — after a manual revert the hold stays; task ${verb} ends it, says the merge is gone, and closes nothing out`, ahead(async () => {
    const { repo, f, sha } = await heldFixture({}, []);
    git(repo.dir, ['revert', '--no-edit', '-m', '1', sha]);
    const revert = f.masterHead();
    assert.deepStrictEqual([holdOf(repo).state, f.one().mergeError], ['unverified', 'unverified'], 'ENTER: the revert alone ended nothing');
    plantRunner(repo, 'green');
    const runs = [];
    const real = f.m._runTicketSuite.bind(f.m);
    f.m._runTicketSuite = async (...a) => { const out = await real(...a); runs.push(out.head.head); return out; };
    const said = await leadVerb(f, verb, { body });
    assert.deepStrictEqual(runs, verb === 'verify' ? [revert] : [], 'the run is over the revert commit');
    assert.deepStrictEqual([f.masterHead(), holdOf(repo)], [revert, null]);
    assert.deepStrictEqual(history(repo).map((l) => [l.how, l.by, l.tip, l.reason]), [[verb === 'verify' ? 'green' : 'override', 'lead', revert, body || null]]);
    assert.deepStrictEqual([f.one().mergeError, 'mergeHold' in f.one(), f.one().closedOut, f.landed().length, branchList(repo)], ['reverted', false, undefined, 0, ['master', 'tl-1']]);
    const told = f.gated[f.gated.length - 1];
    assert.strictEqual(told.body, `[ticket t1] the hold on master ended, and its merge ${sha.slice(0, 12)} no longer stands there (reverted by ${revert.slice(0, 12)}). The ticket was not closed out and the branch is untouched: `
      + `[agent:task reject t1] <must-fixes> sends it back; to land it after all, revert ${revert.slice(0, 12)} on master, then [agent:task accept t1].`);
    if (verb === 'unhold') assert.match(said[0], /Settled: t1 not standing, not closed out\. Requeued: none\.$/);
    const reply = await leadAccept(f);
    assert.match(reply, /MERGE FAILED at "reverted", and an ancestor test cannot tell a merge that still stands from one that was reverted/);
    assert.deepStrictEqual(branchList(repo), ['master', 'tl-1']);
  }));
}

test('t2944: a green over an older tip does not end the hold: a commit that lands during the verify leaves it unverified, closes nothing and starts nothing', ahead(async () => {
  const { repo, f, sha, park } = await heldFixture();
  await park();
  plantRunner(repo, 'greenMoves');
  await leadVerb(f, 'verify');
  const top = f.masterHead();
  assert.strictEqual(git(repo.dir, ['rev-parse', `${top}^`]), sha, 'ENTER: one commit landed on the merge during the run');
  const { state, cause, runs } = holdOf(repo);
  assert.deepStrictEqual([state, cause.code, cause.headWas, cause.headIs, runs[1].outcome], ['unverified', 'head-moved', sha, top, 'green']);
  assert.deepStrictEqual([f.landed().length, f.one().closedOut, f.one('t2').mergeWaiting, mergeSubjects(repo)], [0, undefined, 'trunk-held', ['Merge t1']]);
  assert.match(f.esc()[1].body, /so the green result describes a tree that is not this merge and was discarded/);
}));

test('t2944: a red verify reverts only when master is that one merge; a commit on top keeps it', ahead(async () => {
  const one = await heldFixture({}, []);
  plantRunner(one.repo, 'red');
  await leadVerb(one.f, 'verify');
  assert.deepStrictEqual([git(one.repo.dir, ['log', '-1', '--format=%s', 'master']).slice(0, 8), holdOf(one.repo), one.f.one().mergeError], ['Revert "', null, 'suite']);
  assert.match(one.f.esc()[1].body, /merge: suite[\s\S]*REVERTED the merge/);
  const two = await heldFixture({}, []);
  git(two.repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']);
  const top = two.f.masterHead();
  plantRunner(two.repo, 'red');
  await leadVerb(two.f, 'verify');
  assert.deepStrictEqual([two.f.masterHead(), holdOf(two.repo).state, holdOf(two.repo).cause.code], [top, 'unverified', 'red-reverify']);
}));

test('t2944: _suiteVeto, _acceptHold — accept is refused while the record names the ticket, and takes the ordinary merged path once the hold is gone', ahead(async () => {
  const { repo, f, sha, file } = await heldFixture({}, []);
  const bytes = fsReal.readFileSync(file, 'utf8');
  assert.strictEqual(await leadAccept(f), `ticket t1 NOT accepted — its merge ${sha.slice(0, 12)} is on master and unverified, and master is held. `
    + '[agent:task verify t1] re-runs the suite; [agent:task unhold t1] <reason> overrides. The seat, worktree and branch were left alone.');
  assert.deepStrictEqual([fsReal.readFileSync(file, 'utf8') === bytes, f.one().acceptedAt, f.one().mergeError, branchList(repo)], [true, undefined, 'unverified', ['master', 'tl-1']]);
  fsReal.writeFileSync(file, '{');
  assert.match(await leadAccept(f), /NOT accepted — its merge [0-9a-f]{12} is on master and unverified, and master is held\./, 'a record that cannot be read still vetoes');
  fsReal.unlinkSync(file);
  const reply = await leadAccept(f);
  assert.doesNotMatch(reply, /MERGE FAILED|NOT accepted/);
  assert.deepStrictEqual([f.one().closedOut, 'mergeError' in f.one(), 'mergeHold' in f.one(), branchList(repo)], [true, false, false, ['master']]);

  const gone = await heldFixture({}, []);
  git(gone.repo.dir, ['revert', '--no-edit', '-m', '1', gone.sha]);
  fsReal.unlinkSync(gone.file);
  assert.match(await leadAccept(gone.f), /MERGE FAILED at "reverted"/);
  assert.deepStrictEqual(branchList(gone.repo), ['master', 'tl-1'], 'a merge that was reverted by hand is not torn down as landed');
}));

test('t2944: _taskUnhold, _heldWaiters — ends the hold without a run: who, when, the tip and the reason are recorded, the ticket closes as not verified, and the waiting merge starts', ahead(async () => {
  const { repo, f, sha, park } = await heldFixture();
  await park();
  plantRunner(repo, 'green');
  let suites = 0;
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = (team, ticket, ...a) => { suites += ticket.id === 't1' ? 1 : 0; return real(team, ticket, ...a); };
  const from = Date.now();
  const said = await leadVerb(f, 'unhold', { body: 'ran it by hand:\n[agent:task cancel t9]' });
  await f.m._mergeChain;
  assert.match(said[0], new RegExp(`^master is no longer held \\(was: no-totals, \\S+\\)\\. Recorded: lead at ${sha.slice(0, 12)} — "ran it by hand: .*"\\. Settled: t1 closed out\\. Requeued: t2\\.$`));
  const [line] = history(repo);
  assert.deepStrictEqual([line.how, line.by, line.tip, line.reason, line.ticket, line.merges, line.at >= from], ['override', 'lead', sha, 'ran it by hand:\n[agent:task cancel t9]', 't1', [sha], true]);
  const ev = f.one().events.find((e) => e.kind === 'merge-hold-release');
  assert.deepStrictEqual([ev.by, ev.how, ev.sha], ['lead', 'override', sha]);
  assert.deepStrictEqual([suites, f.one().closedOut, 'mergeError' in f.one(), mergeSubjects(repo)], [0, true, false, ['Merge t2', 'Merge t1']]);
  const [first] = f.landed();
  assert.ok(first.body.includes(`NOT verified: lead ended the hold at ${sha.slice(0, 12)} — "ran it by hand: `), first.body);
  assert.match(first.body, /\nReview rounds: 1\.\n/);
  assert.doesNotMatch(first.body, /Suite on master after the merge|\n\[agent:task cancel/);
}));

test('t2944: _heldTrunkOf — verify and unhold refuse what they may not do, and leave the record as it is', ahead(async () => {
  const { repo, f, file } = await heldFixture();
  const bytes = fsReal.readFileSync(file, 'utf8');
  trunkBranch(repo, 9);
  addMergeTicket(f, repo, 't9', 'tl-9', { mergeError: undefined, mergeHold: undefined, reviewRound: 1, events: [] });
  for (const [sub, opts, says] of [
    ['unhold', {}, /^error: unhold needs a reason — \[agent:task unhold t1\] <reason>$/],
    ['unhold', { body: ' \n ' }, /^error: unhold needs a reason/],
    ['unhold', { body: 'x'.repeat(501) }, /capped at 500 characters; this one has 501/],
    ['unhold', { body: 'why', by: 'team-hand' }, /^error: only the team lead \(lead\) can end a merge hold$/],
    ['verify', { by: 'team-hand' }, /^error: only the team lead \(lead\)/],
    ['unhold', { body: 'why', id: 't77' }, /^error: no ticket t77/],
    ['unhold', { body: 'why', id: 't9' }, /^error: master is held: it carries an unverified merge .* and t9 is neither named by that hold nor waiting behind it; nothing was changed$/],
    ['verify', { id: 't9' }, /t9 is neither named by that hold nor waiting behind it; nothing was started$/],
  ]) {
    const said = await leadVerb(f, sub, opts);
    assert.strictEqual(said.length, 1, `${sub} ${JSON.stringify(opts)}`);
    assert.match(said[0], says);
    assert.strictEqual(fsReal.readFileSync(file, 'utf8'), bytes, `${sub} changed the record`);
  }
  fsReal.unlinkSync(file);
  assert.deepStrictEqual(await leadVerb(f, 'unhold', { body: 'why' }), ['error: master is not held — nothing to end']);
  assert.match((await leadVerb(f, 'verify'))[0], /^error: ticket t1 is done — only a ticket held at "verify: box" can be re-verified; master is not held, so there is no landed merge to verify either$/);
}));

test('t2944: _holdRunning — while a verify runs, a second verify, an unhold and an accept are refused and the run goes on', ahead(async () => {
  const { repo, f } = await heldFixture({}, []);
  plantRunner(repo, 'green');
  const real = f.m._runTicketSuite.bind(f.m);
  const during = [];
  f.m._runTicketSuite = async (...a) => {
    const record = holdOf(repo);
    const stale = fsReal.readFileSync(holdFile(repo), 'utf8');
    const say = (m) => during.push(m);
    const intent = { type: 'task', id: 't1', who: null, body: 'why' };
    await f.m._taskVerify(f.m.sessions.get('lead'), f.team, { ...intent, sub: 'verify' }, say, say);
    await f.m._taskUnhold(f.m.sessions.get('lead'), f.team, { ...intent, sub: 'unhold' }, say, say);
    fsReal.writeFileSync(holdFile(repo), JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
    await f.m._taskUnhold(f.m.sessions.get('lead'), f.team, { ...intent, sub: 'unhold' }, say, say);
    fsReal.writeFileSync(holdFile(repo), stale);
    during.push(await leadAccept(f));
    assert.deepStrictEqual([record.state, record.owner.trigger, record.owner.by], ['verifying', 'verify', 'lead']);
    return real(...a);
  };
  await leadVerb(f, 'verify');
  assert.strictEqual(during.length, 4, 'ENTER');
  assert.match(during[0], /^error: master is already being verified \(started \S+ ago by verify, limit \d{4}-\S+Z\); nothing was started$/);
  assert.match(during[1], /^error: master is being verified right now \(started \S+ ago by verify, limit \S+Z\), and a hold is not ended under a running verify; nothing was changed$/);
  assert.match(during[2], /being verified right now/, 'also when the wall clock has passed the deadline, as after a sleep');
  assert.match(during[3], /^ticket t1 NOT accepted/);
  assert.deepStrictEqual([holdOf(repo), f.landed().length], [null, 1]);
}));

test('t2944: a second verify while the first waits its turn, one under a waiting restart, and one on a checkout that is not a clean master start nothing', ahead(async () => {
  const { repo, f, sha } = await heldFixture({}, []);
  let open = null;
  f.m._onMergeChain({ team: 'team', ticketId: 't8' }, 'another merge', () => new Promise((res) => { open = res; }));
  const said = [];
  const say = (m) => said.push(m);
  const ask = () => f.m._taskVerify(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'verify', id: 't1', who: null, body: '' }, say, say);
  const first = ask();
  while (!said.length) await new Promise((res) => setImmediate(res));
  const second = ask();
  while (said.length < 2) await new Promise((res) => setImmediate(res));
  assert.deepStrictEqual(said, ['ticket t1: the verify of master starts after the 1 merge or verify run(s) before it', 'error: a verify of master is already waiting its turn; nothing was started']);
  fsReal.writeFileSync(pathReal.join(repo.dir, 'left.txt'), 'x');
  open();
  await Promise.all([first, second]);
  assert.match(said[2], /^error: .* has uncommitted changes, so no result there could be tied to [0-9a-f]{12}; nothing was started$/);
  fsReal.unlinkSync(pathReal.join(repo.dir, 'left.txt'));
  git(repo.dir, ['checkout', '-q', '-b', 'elsewhere']);
  assert.match((await leadVerb(f, 'verify'))[0], new RegExp(`is on elsewhere at ${sha.slice(0, 12)}, not on master at ${sha.slice(0, 12)}; nothing was started$`));
  git(repo.dir, ['checkout', '-q', 'master']);
  const hold = hostHoldFor(f);
  hold.onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  assert.deepStrictEqual(await leadVerb(f, 'verify'), ['error: a restart is waiting on this host, so ask again after it; nothing was started']);
  hold.onWaitEvent({ phase: 'dropped' });
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).runs.length], ['unverified', 1]);
}));

test('t2944: a record that cannot be read is not verified away; unhold by the lead of a ticket bound for that branch ends it, recorded', ahead(async () => {
  const { repo, f, r } = deadHoldBoot();
  fsReal.mkdirSync(pathReal.dirname(holdFile(repo)), { recursive: true });
  fsReal.writeFileSync(holdFile(repo), '{"v":1,"sta');
  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  assert.strictEqual(f.one().mergeWaiting, 'trunk-held', 'ENTER: it reads as a hold');
  assert.match((await leadVerb(f, 'verify'))[0], /^error: the merge hold on master cannot be read \(.+\), so there is no merge to verify; it counts as held until \[agent:task unhold t1\] <reason> ends it\. Nothing was started$/);
  assert.strictEqual(fsReal.readFileSync(holdFile(repo), 'utf8'), '{"v":1,"sta');
  const said = await leadVerb(f, 'unhold', { body: 'torn by a full disk' });
  await f.m._mergeChain;
  assert.match(said[0], /^master is no longer held \(was: an unreadable record\)\. Recorded: lead at [0-9a-f]{12} — "torn by a full disk"\. Settled: none\. Requeued: t1\.$/);
  const [line] = history(repo);
  assert.deepStrictEqual([line.how, line.by, line.tip, line.reason, line.team, line.ticket, line.merges], ['override', 'lead', repo.baseSha, 'torn by a full disk', 'team', 't1', []]);
  assert.deepStrictEqual([mergeSubjects(repo), r.scheduled.length], [['Merge t1'], 1]);

  const torn = await heldFixture({}, []);
  fsReal.writeFileSync(torn.file, '{');
  assert.match((await leadVerb(torn.f, 'unhold', { body: 'torn' }))[0], /^master is no longer held .*Settled: none\. Requeued: none\.$/, 'the ticket need not wait behind it');
  assert.deepStrictEqual([holdOf(torn.repo), torn.f.one().mergeError], [null, 'unverified']);
  await leadAccept(torn.f);
  assert.deepStrictEqual([torn.f.one().closedOut, branchList(torn.repo)], [true, ['master']]);
}));

test('t2944: a hold another host owns is never ended by verify, and by unhold only after its deadline', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' }, over: { hostId: 'box-id' } });
  const key = await plant();
  const { deadline } = holdOf(repo).owner;
  const bytes = fsReal.readFileSync(key.file, 'utf8');
  const when = new Date(deadline).toISOString();
  assert.deepStrictEqual(await leadVerb(f, 'verify'), [`error: the merge hold on master belongs to Clodex process ${process.pid} on test-host, and a verify here cannot end it; [agent:task unhold t1] <reason> can, after ${when}. Nothing was started`]);
  assert.deepStrictEqual(await leadVerb(f, 'unhold', { body: 'why' }), [`error: the merge hold on master belongs to Clodex process ${process.pid} on test-host, and unhold can end it only after its deadline, ${when}; nothing was changed`]);
  assert.strictEqual(fsReal.readFileSync(key.file, 'utf8'), bytes);
  const record = holdOf(repo);
  fsReal.writeFileSync(key.file, JSON.stringify({ ...record, owner: { ...record.owner, deadline: 1 } }));
  assert.match((await leadVerb(f, 'verify'))[0], /a verify here cannot end it/);
  assert.strictEqual(holdOf(repo).state, 'verifying');
  assert.match((await leadVerb(f, 'unhold', { body: 'the box is gone' }))[0], /^master is no longer held \(was: crash, .*Settled: t1 closed out\./);
  assert.deepStrictEqual([holdOf(repo), f.one().closedOut, 'mergeWaiting' in f.one()], [null, true, false]);
}));

test('t2944: a hold left by a stopped process of this host is verified without a relaunch, and a claim that never landed settles nothing: its own merge starts', ahead(async () => {
  const cut = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' } });
  await cut.plant();
  assert.match((await leadVerb(cut.f, 'verify'))[0], /re-running the post-merge suite on master/);
  assert.deepStrictEqual([holdOf(cut.repo), cut.f.landed().length, cut.f.one().closedOut, mergeSubjects(cut.repo)], [null, 1, true, ['Merge t1']]);

  const { repo, f, plant } = deadHoldBoot();
  await plant();
  await f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT);
  assert.deepStrictEqual([f.one().mergeWaiting, f.masterHead()], ['trunk-held', repo.baseSha], 'ENTER: t1 waits behind its own dead claim');
  await leadVerb(f, 'verify');
  await f.m._mergeChain;
  assert.deepStrictEqual([history(repo).map((l) => [l.how, l.tip]), mergeSubjects(repo), f.landed().length, f.esc().length],
    [[['green', repo.baseSha], ['green', f.masterHead()]], ['Merge t1'], 1, 0]);
}));

test('t2944: _settleHold, _tellHoldRun — the lead of a waiting team verifies the hold of another team: an undecided run tells both leads, a green settles the other ticket and starts the waiting merge', ahead(async () => {
  const teams = {};
  const { repo, f, sha } = await heldFixture({ extraDeps: { loadManifest: (n) => teams[n] } });
  const beta = { ...f.team, name: 'beta', lead: 'b-lead' };
  f.seat('b-lead');
  Object.assign(teams, { team: f.team, beta });
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't2' ? { ...t, team: 'beta' } : t)));
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  await leadVerb(f, 'verify', { id: 't2', team: beta });
  assert.deepStrictEqual([f.esc().map((e) => e.target), holdNotes(f).map((g) => g.target)], [['lead', 'lead'], ['b-lead']]);
  assert.match(holdNotes(f)[0].body, /^\[ticket t2 MERGE HOLD\] the suite run on master did not end its hold: .*\[agent:task verify t2\] runs the suite on master as it stands/);
  assert.deepStrictEqual([f.one('t2').mergeError, f.one('t2').mergeWaiting, f.one('t1').mergeError], [undefined, 'trunk-held', 'unverified']);
  plantRunner(repo, 'green');
  await leadVerb(f, 'verify', { id: 't2', team: beta });
  await f.m._mergeChain;
  assert.deepStrictEqual(f.landed().map((l) => [l.target, /^\[ticket (\S+)/.exec(l.body)[1]]), [['lead', 't1'], ['b-lead', 't2']]);
  assert.strictEqual(holdNotes(f)[1].body, `[merge hold] master is no longer held: green at ${sha.slice(0, 12)}. Waiting merges start now.`);
  assert.deepStrictEqual([holdNotes(f)[1].target, history(repo)[0].by], ['b-lead', 'b-lead']);
}));

test('t2944: a hold whose team this Clodex does not run is verified for the lead who waits, and never touches a row with the same id', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { state: 'open', mergeWaiting: undefined }, entry: { teamRoot: '/elsewhere' } });
  await plant();
  trunkBranch(repo, 2);
  addMergeTicket(f, repo, 't2', 'tl-2', { state: 'done', mergeWaiting: 'queued' });
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  plantRunner(repo, 'crash');
  const before = f.one();
  await leadVerb(f, 'verify', { id: 't2' });
  assert.deepStrictEqual([f.esc().length, holdOf(repo).state, holdOf(repo).cause.code, f.one('t2').mergeError, f.one('t2').suiteProvenance], [0, 'unverified', 'no-totals', undefined, undefined]);
  plantRunner(repo, 'green');
  await leadVerb(f, 'verify', { id: 't2' });
  await f.m._mergeChain;
  assert.deepStrictEqual(f.one(), before, 'the row t1 of the team here is not the t1 of the hold');
  assert.deepStrictEqual([mergeSubjects(repo), f.landed().length], [['Merge t2', 'Merge t1'], 1]);
  assert.ok(f.logs.some((l) => /named t1 of team team, which this Clodex does not run/.test(l.msg)));
}));

test('t2944: _leftUnverified — a ticket sent back after its merge can still end the hold, and its row is left to the rework', ahead(async () => {
  const { repo, f, sha } = await heldFixture({}, []);
  const reopen = (over) => f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => {
    const { mergeError, mergeHold, ...rest } = t;
    return { ...rest, ...over };
  }));
  reopen({ state: 'open', reviewRound: 1, reworkRound: 1 });
  const row = f.one();
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([f.one(), f.esc().length, holdNotes(f).length, holdOf(repo).state], [row, 1, 1, 'unverified'], 'an undecided run stamps and escalates nothing on it');
  plantRunner(repo, 'green');
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([f.one(), f.landed().length, holdOf(repo), f.masterHead(), branchList(repo)], [row, 0, null, sha, ['master', 'tl-1']]);

}));

test('t2944: a later round of the ticket the record names, parked behind its own first merge, is not closed out when the hold ends: it merges', ahead(async () => {
  const again = await heldFixture({}, []);
  const tip = commitOnBranch(again.repo.dir, 'tl-1', 'rework.txt', 'round 2\n');
  again.f.tstore.save(again.f.team.root, again.f.tstore.load(again.f.team.root).map(({ mergeError, mergeHold, ...t }) => ({
    ...t, verdict: 'ACCEPT', reviewRound: 2, reworkRound: 1, rounds: [...t.rounds, { round: 2, headSha: tip }].filter((x, i, a) => a.findLastIndex((y) => y.round === x.round) === i),
  })));
  await again.f.m._queueAutoMerge(again.f.team, 't1', { ...LANDED, reviewRound: 2, reworkRound: 1 }, ACCEPT);
  assert.strictEqual(again.f.one().mergeWaiting, 'trunk-held', 'ENTER: round 2 waits behind round 1');
  plantRunner(again.repo, 'green');
  await leadVerb(again.f, 'unhold', { body: 'round 2 replaces it' });
  await again.f.m._mergeChain;
  assert.deepStrictEqual([mergeSubjects(again.repo), again.f.landed().length], [['Merge t1', 'Merge t1'], 1], 'round 2 merged; the end of the hold did not close it out');
  assert.strictEqual(git(again.repo.dir, ['show', 'master:rework.txt']), 'round 2');
}));

test('t2944: retry and done on a ticket whose merge is held name the verbs that apply', ahead(async () => {
  const { f, park } = await heldFixture();
  await park();
  const said = [];
  const say = (m) => said.push(m);
  f.m._taskRetry(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'retry', id: 't1', who: null, body: '' }, say, say);
  f.m._taskRetry(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'retry', id: 't2', who: null, body: '' }, say, say);
  f.m._taskDone(f.m.sessions.get('team-hand'), f.team, { type: 'task', sub: 'done', id: 't1', who: null, body: 'again' }, say);
  assert.match(said[0], /This step is re-run by \[agent:task verify t1\], not by retry; \[agent:task unhold t1\] <reason> ends the hold without a run\.$/);
  assert.match(said[1], /ticket t2 is not escalated .*Its merge waits behind an unverified one: the lead's \[agent:task verify t2\] runs the suite on the trunk again, and \[agent:task unhold t2\] <reason> ends the hold without a run\./);
  assert.match(said[2], /^error: ticket t1 is done, not open\. Its merge landed and is unverified: the lead's \[agent:task verify t1\]/);
}));

test('t2944: task verify on a ticket held at verify: box keeps re-entering verify, whatever holds the trunk', ahead(async () => {
  const { repo, f, file } = await heldFixture();
  const bytes = fsReal.readFileSync(file, 'utf8');
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't2' ? { ...t, state: 'done', loopStep: 'verify', reviewRound: 1, verifyHold: { step: 'verify: box', at: 1, recovery: 'box' } } : t)));
  const loops = [];
  f.m._runTicketLoop = (team, id) => { loops.push(id); };
  const said = [];
  f.m._taskVerify(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'verify', id: 't2', who: null, body: '' }, (m) => said.push(m));
  assert.deepStrictEqual([said, loops, 'verifyHold' in f.one('t2')], [['ticket t2 re-verifying (was held at "verify: box")'], ['t2'], false]);
  assert.deepStrictEqual([fsReal.readFileSync(file, 'utf8') === bytes, mergeSubjects(repo)], [true, ['Merge t1']]);
}));

test('t2944: boot escalates a landed merge of a row still marked waiting when an earlier boot already marked its record, and does not take it for one landed by hand', ahead(async () => {
  for (const mergeWaiting of ['trunk-held', 'suite-in-flight']) {
    const { repo, f, plant, past } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting } });
    const key = await plant();
    past.update(key, (x) => ({ ...x, state: 'unverified', cause: { code: 'crash', detail: 'it stopped' } }));
    await bootLoop(f);
    assert.deepStrictEqual([f.esc().length, f.one().mergeError, 'mergeWaiting' in f.one(), holdOf(repo).state], [1, 'unverified', false, 'unverified'], mergeWaiting);
  }
}));

test('t2944: _tellStaleHold — a notice that did not reach the lead is owed over the next boot, then not again', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { state: 'open', mergeWaiting: undefined } });
  await plant();
  const real = f.m._gatedDeliver;
  f.m._gatedDeliver = () => ({ error: 'no such agent "lead"' });
  await bootLoop(f);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).cause.untold, f.gated.length], ['unverified', true, 0]);
  f.m._gatedDeliver = real;
  await bootLoop(f);
  await bootLoop(f);
  assert.deepStrictEqual([holdNotes(f).length, 'untold' in holdOf(repo).cause], [1, false]);
}));

async function cutVerify(f, repo, ask) {
  f.m._reverifyAtBoot = async () => {};
  const real = f.m._verifyLandedMerge;
  f.m._verifyLandedMerge = async () => {};
  await leadVerb(f, 'verify', ask);
  f.m._verifyLandedMerge = real;
  const record = holdOf(repo);
  assert.strictEqual(record.state, 'verifying', 'ENTER: the run had started');
  fsReal.writeFileSync(holdFile(repo), JSON.stringify({ ...record, owner: { ...record.owner, instance: 'stopped' } }));
}

test('t2944: _tellStaleHold — a re-verify cut short by an app stop is told once at boot though its row was already unverified, and the next boot says nothing', ahead(async () => {
  const { repo, f, sha } = await heldFixture({ bootTeams: true }, []);
  await cutVerify(f, repo);
  assert.deepStrictEqual([f.one().mergeError, f.one().state, f.gated.length], ['unverified', 'done', 1], 'ENTER: the row still carries the first escalation');
  await bootLoop(f);
  assert.deepStrictEqual([f.gated.length, f.esc().length, f.one().mergeError, f.one().mergeHold.cause], [2, 2, 'unverified', 'crash']);
  assert.ok(f.esc()[1].body.includes('stopped or ran past its deadline before it recorded a result for the post-merge suite (verify, by lead), so there is none'), f.esc()[1].body);
  const record = holdOf(repo);
  assert.deepStrictEqual([record.state, record.cause.code, 'untold' in record.cause, 'asker' in record.cause], ['unverified', 'crash', false, false]);
  await bootLoop(f);
  assert.deepStrictEqual([f.gated.length, holdOf(repo), f.masterHead()], [2, record, sha]);
}));

test('t2944: _tellStaleAsker — a re-verify asked by the lead of another team and cut short is told to that lead too, once it can be delivered', ahead(async () => {
  const two = twoTeams();
  const { repo, f } = await heldFixture({ extraDeps: two.extraDeps });
  const beta = two.fill(f);
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  assert.strictEqual(f.one('t2').mergeWaiting, 'trunk-held', 'ENTER: t2 waits');
  await cutVerify(f, repo, { id: 't2', team: beta });
  f.m._mergeTrunkHeld = new Map();
  const before = f.gated.length;
  const real = f.m._gatedDeliver;
  f.m._gatedDeliver = (target, ...a) => (target === 'b-lead' ? { error: 'not there' } : real(target, ...a));
  await bootLoop(f);
  await f.m._mergeChain;
  assert.deepStrictEqual([f.gated.slice(before).map((g) => g.target), f.esc().length, holdOf(repo).cause.asker, 'untold' in holdOf(repo).cause],
    [['lead'], 2, { by: 'b-lead', trigger: 'verify', ticket: 't2' }, false]);
  f.m._gatedDeliver = real;
  f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => (t.id === 't2' ? { ...t, state: 'open' } : t)));
  await bootLoop(f);
  await bootLoop(f);
  await f.m._mergeChain;
  assert.deepStrictEqual([f.gated.slice(before).map((g) => g.target), f.esc().length, 'asker' in holdOf(repo).cause], [['lead', 'b-lead'], 2, false]);
  assert.match(holdNotes(f)[0].body, /^\[ticket t2 MERGE HOLD\] the suite run you asked for on master did not end its hold: Clodex process .* \(verify, by b-lead\), so there is none\. The loop now runs the suite on master again by itself, once, and reports the result to the lead of t1; .*\. \[agent:task verify t2\] runs the suite on master as it stands/);
}));

test('t2944: _currentHold — a merge that meets a re-verify cut short tells the lead of the ticket and the lead who asked, without a relaunch', ahead(async () => {
  const two = twoTeams();
  const { repo, f } = await heldFixture({ extraDeps: two.extraDeps });
  const beta = two.fill(f);
  await cutVerify(f, repo, { id: 't1' });
  const cut = JSON.parse(fsReal.readFileSync(holdFile(repo), 'utf8'));
  assert.deepStrictEqual([cut.owner.by, cut.owner.trigger, cut.owner.forTicket], ['lead', 'verify', 't1'], 'ENTER: the owner names who asked');
  fsReal.writeFileSync(holdFile(repo), JSON.stringify({ ...cut, owner: { ...cut.owner, by: 'b-lead', forTicket: 't2' } }));
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  assert.deepStrictEqual([holdNotes(f).map((g) => g.target), f.esc().length, f.one('t2').mergeWaiting], [['b-lead'], 2, 'trunk-held']);
}));

test('t2944: _keepUnverifiedMerge — a ticket sent back while its verify runs still gets the undecided result to its lead, and its row is left alone', ahead(async () => {
  const { repo, f } = await heldFixture({}, []);
  const real = f.m._runTicketSuite.bind(f.m);
  f.m._runTicketSuite = async (...a) => {
    const out = await real(...a);
    f.tstore.save(f.team.root, f.tstore.load(f.team.root).map((t) => ({ ...t, state: 'open' })));
    return out;
  };
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([f.one().state, holdOf(repo).state, f.esc().length, holdNotes(f).map((g) => g.target)], ['open', 'unverified', 1, ['lead']]);
  assert.match(holdNotes(f)[0].body, /^\[ticket t1 MERGE HOLD\] the suite run on master did not end its hold: /);
}));

test('t2944: a red verify of a merge left by a stopped process reverts it and clears the row\'s merging stamp', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, state: 'verifying', row: { mergeWaiting: 'merging' } });
  await plant();
  plantRunner(repo, 'red');
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([holdOf(repo), f.one().mergeError, 'mergeWaiting' in f.one()], [null, 'suite', false]);
}));

test('t2944: _runHoldVerify — a verify that waited its turn does not start under a restart armed meanwhile', ahead(async () => {
  const { repo, f } = await heldFixture({}, []);
  let open = null;
  f.m._onMergeChain({ team: 'team', ticketId: 't8' }, 'another merge', () => new Promise((res) => { open = res; }));
  const said = [];
  const say = (m) => said.push(m);
  const done = f.m._taskVerify(f.m.sessions.get('lead'), f.team, { type: 'task', sub: 'verify', id: 't1', who: null, body: '' }, say, say);
  while (!said.length) await new Promise((res) => setImmediate(res));
  hostHoldFor(f).onWaitEvent({ phase: 'armed', requesters: ['lead'] });
  open();
  await done;
  await f.m._mergeChain;
  assert.deepStrictEqual(said.slice(1), ['error: a restart is waiting on this host, so ask again after it; nothing was started']);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).runs.length], ['unverified', 1]);
}));

test('t2944: _takeHeldMerges — the timed check that fires while an unhold settles starts no waiting merge before the settlement is done', ahead.alone(async () => {
  const { repo, f, r, park } = await heldFixture();
  await park();
  plantRunner(repo, 'green');
  const order = [];
  const settle = f.m._settleHold.bind(f.m);
  const queue = f.m._queueAutoMerge.bind(f.m);
  f.m._queueAutoMerge = (team, id, ...a) => { order.push(id); return queue(team, id, ...a); };
  f.m._settleHold = async (...a) => {
    assert.strictEqual(r.scheduled.length, 1, 'ENTER: the check is pending');
    r.scheduled.shift().fn();
    const out = await settle(...a);
    order.push('settled');
    return out;
  };
  await leadVerb(f, 'unhold', { body: 'ran it by hand' });
  await f.m._mergeChain;
  assert.deepStrictEqual([order, mergeSubjects(repo)], [['settled', 't2'], ['Merge t2', 'Merge t1']]);
}));

test('t2944: homeRunNext, _announceHomeRun — a routed verify that falls back to this host says what each result does, to the lead of the ticket and to the lead who asked', ahead(async () => {
  const two = twoTeams();
  const { repo, f } = await heldFixture({ extraDeps: two.extraDeps });
  const beta = two.fill(f);
  await f.m._queueAutoMerge(beta, 't2', LANDED, ACCEPT);
  const b = boxMergeClient('green', []);
  f.deps.getSuiteClient = () => ({ ...b.client, run: async () => ({ unknown: 'cancelled on runner', res: null, record: null }) });
  f.m._runnerPeerStatus = () => ({ id: 'p1' });
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  f.team.dir = mkTmpRoot('clodex-box-merge-');
  require('../team-box').writeBox(f.team.dir, b.def);
  await leadVerb(f, 'verify', { id: 't2', team: beta });
  const notes = f.gated.filter((g) => /the runner did not decide the post-merge suite/.test(g.body));
  assert.deepStrictEqual(notes.map((g) => [g.target, g.body.split(' the runner')[0]]), [['lead', '[ticket t1]'], ['b-lead', '[ticket t2 MERGE HOLD]']]);
  for (const { body } of notes) {
    assert.ok(body.endsWith(`The full suite now runs on this host in ${repo.dir}, limit 111 min. A pass ends the hold on that branch; a failure on the merge commit itself is measured once more before a revert; `
      + `anything else, a kill at the 111 min limit included, leaves it held and comes back to you.\nDo not commit or merge anything in ${repo.dir} until the result arrives.`), body);
  }
}));

test('t2944: a result discarded because HEAD moved off a commit that was not the merge does not call that commit the merge', ahead(async () => {
  const { repo, f } = await heldFixture({}, []);
  git(repo.dir, ['commit', '-q', '--allow-empty', '-m', 'on top']);
  plantRunner(repo, 'greenMoves');
  await leadVerb(f, 'verify');
  assert.strictEqual(holdOf(repo).cause.code, 'head-moved');
  assert.match(f.esc()[1].body, /so the green result describes a tree that is not the commit the run was for and was discarded/);
}));

test('t2944: a merge parked behind a live run is told once more when that run leaves the hold unverified, and one waiter that throws does not stop the check', ahead(async () => {
  const { repo, f, r } = await heldFixture({}, [2]);
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const other = testMergeHold({ pid: process.ppid });
  const key = await other.keyFor(repo.dir, 'master');
  const idle = holdOf(repo);
  other.update(key, (x) => ({ ...x, state: 'verifying', owner: other.owner(60000) }));
  await f.m._queueAutoMerge(f.team, 't2', LANDED, ACCEPT);
  assert.match(waitings(f)[0].body, /still being made or verified by Clodex process/);
  f.m._watchHeldTrunk(key, 'bad', { ticketId: 't5', since: idle.since, live: false, told: false, tell: () => { throw new Error('boom'); }, stay: () => true, run: () => {} });
  await stepRetry(r, f);
  assert.strictEqual(waitings(f).length, 1, 'nothing changed, nothing said');
  other.update(key, (x) => ({ ...x, state: 'unverified' }));
  await stepRetry(r, f);
  await stepRetry(r, f);
  assert.deepStrictEqual([waitings(f).length, r.scheduled.length], [2, 1]);
  assert.match(waitings(f)[1].body, /\[agent:task verify t2\] runs the suite on master as it stands, and a green run ends the hold/);
  assert.ok(f.logs.some((l) => /\(t5\) threw: boom/.test(l.msg)), 'ENTER: the other waiter threw');
}));

test('t2944: _claimLanding — a dead claim is matched to the commit that was reviewed, not to a later branch tip', ahead(async () => {
  const { repo, f, plant } = deadHoldBoot({ landed: true, row: { mergeWaiting: 'queued' } });
  const sha = f.masterHead();
  const tip = git(repo.dir, ['rev-parse', 'tl-1']);
  const key = await plant();
  const record = holdOf(repo);
  fsReal.writeFileSync(key.file, JSON.stringify({ ...record, merges: [{ ...record.merges[0], tip }] }));
  commitOnBranch(repo.dir, 'tl-1', 'later.txt', 'later\n');
  await bootLoop(f);
  assert.deepStrictEqual([holdOf(repo).state, holdOf(repo).merges[0].sha], ['unverified', sha]);
}));

test('t2944: a hold another process takes while the verify gets ready is not taken over', ahead(async () => {
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const real = require('../git-worktree');
  const other = testMergeHold({ pid: process.ppid });
  let armed = false;
  let taken = null;
  const { repo, f } = await heldFixture({ gitOver: { isDirty: async (...a) => {
    const out = await real.isDirty(...a);
    if (armed && !taken) {
      const key = await other.keyFor(repo.dir, 'master');
      taken = other.update(key, (r) => ({ ...r, state: 'verifying', owner: other.owner(60000) }));
    }
    return out;
  } } }, []);
  armed = true;
  const said = await leadVerb(f, 'verify');
  assert.strictEqual(taken.ok, true, 'ENTER');
  assert.deepStrictEqual(said, ['error: the merge hold on master could not be taken for a run (the update was declined); nothing was started']);
  assert.deepStrictEqual(holdOf(repo), taken.record);
}));

test('t2944: verify on a held staging merge runs the suite there, and an undecided run keeps the hold', ahead(async () => {
  const repo = mkRepo({ work: [[1, 'work.txt', 'the work\n']] });
  git(repo.dir, ['checkout', '-q', '-b', 'stage-1']);
  git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1: the work', 'tl-1']);
  const sha = git(repo.dir, ['rev-parse', 'HEAD']);
  const f = mkMerge({ repo, suite: 'crash', ticketOver: { ...WAITING, staging: 'stage-1', mergeWaiting: 'merging' }, bootTeams: true });
  f.team.trunk = 'master';
  const past = require('./lib/merge-hold-fixture').testMergeHold();
  const key = await past.keyFor(repo.dir, 'stage-1');
  past.claim(key, { ticket: 't1', team: 'team', teamRoot: repo.dir, branch: 'tl-1', site: repo.dir, sha, headBefore: repo.baseSha, reviewRound: 1 }, 60000);
  past.update(key, (r) => ({ ...r, state: 'verifying', owner: past.owner(60000) }));
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([holdOf(repo, 'stage-1').state, holdOf(repo, 'stage-1').cause.code, f.one().closedOut], ['unverified', 'no-totals', undefined]);
  plantRunner(repo, 'green');
  await leadVerb(f, 'verify');
  assert.deepStrictEqual([holdOf(repo, 'stage-1'), f.landed().length], [null, 1]);
  assert.match(f.landed()[0].body, /Suite on stage-1 after the merge: 5\/5 passing/);
}));
