'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkRepo, mkMerge, landingFixture, leadAccept, git, ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { boardMethods, boardSavers } = require('./lib/ticket-board-savers');

const ROOT = path.join(__dirname, '..');
const UNREAD = 'the board could not be read; nothing was changed (EMFILE on ';

function flakyFs() {
  const hits = [];
  let armed = null;
  let out = null;
  const down = () => {
    const depth = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const frames = new Error().stack.split('\n').filter((l) => l.includes('team-tickets.js'))
      .map((l) => (/at (?:async )?(?:[\w$]+\.)?([\w$<>]+) /.exec(l) || [])[1] || '');
    Error.stackTraceLimit = depth;
    if (!out.when(frames)) return false;
    if (out.skip > 0) { out.skip -= 1; return false; }
    hits.push(frames[0]);
    return true;
  };
  const readFileSync = (file, ...rest) => {
    if (out && path.basename(String(file)) === 'tickets.json' && down()) throw Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' });
    if (armed && path.basename(String(file)) === 'tickets.json') {
      const by = (new Error().stack.split('\n').find((l) => l.includes('team-tickets.js')) || '');
      if (new RegExp(`[ .]${armed} \\(`).test(by)) {
        hits.push(armed);
        armed = null;
        throw Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' });
      }
    }
    return fs.readFileSync(file, ...rest);
  };
  return { fs: { ...fs, readFileSync }, hits, failOnceIn: (method) => { armed = method; hits.length = 0; }, outage: (when, skip = 0) => { out = { when, skip }; hits.length = 0; }, heal: () => { out = null; } };
}

const T2 = {
  id: 't2', title: 'the other one', state: 'open', spec: 'the other one', assignee: null,
  openedAt: 2, closedAt: null, lastActivityAt: 2, nudgedAt: null, startedAt: null, team: 'team',
};

function world({ t1 = {}, repo = mkRepo(), extraDeps = {}, ...over } = {}) {
  const flaky = flakyFs();
  const f = mkMerge({ repo, ...over, extraDeps: { fs: flaky.fs, ...extraDeps } });
  f.m._runTicketLoop = () => {};
  const file = f.tstore.ticketsPath(f.team.root);
  f.tstore.save(f.team.root, [{ ...f.one(), title: 'the widget', team: 'team', ...t1 }, T2]);
  return {
    f, flaky,
    bytes: () => fs.readFileSync(file, 'utf8'),
    rows: () => f.tstore.load(f.team.root).map((t) => `${t.id} ${t.state}`),
    errors: () => f.logs.filter((l) => l.level === 'error').map((l) => l.msg),
    verb: (over2, by = 'lead') => {
      f.injected.length = 0;
      f.m._handleTask(f.m.sessions.get(by), { type: 'task', who: null, id: null, body: '', ...over2 });
      return f.injected.join('\n');
    },
  };
}

test('a: task add on a board that is unreadable once is refused with the bytes unchanged, and the next add joins the full board', () => {
  const w = world();
  const before = w.bytes();
  w.flaky.failOnceIn('_taskAdd');

  const said = w.verb({ sub: 'add', body: 'a third one' });

  assert.deepStrictEqual(w.flaky.hits, ['_taskAdd'], 'ENTER: the read of the add failed');
  assert.strictEqual(w.bytes(), before, 'the board was not written');
  assert.ok(said.startsWith(`[agent:task] error: task add failed: ${UNREAD}`), said);
  w.verb({ sub: 'add', body: 'a third one' });
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open', 't3 open']);
});

test('b: task done on a board that is unreadable once is refused with the bytes unchanged, and the next done closes the ticket', () => {
  const w = world({ t1: { state: 'open', loopStep: undefined, closedAt: null } });
  const before = w.bytes();
  w.flaky.failOnceIn('_taskDone');

  const said = w.verb({ sub: 'done', id: 't1', body: 'did it' }, 'team-hand');

  assert.deepStrictEqual(w.flaky.hits, ['_taskDone'], 'ENTER: the read of the done failed');
  assert.strictEqual(w.bytes(), before);
  assert.ok(said.startsWith(`[agent:task] error: task done failed: ${UNREAD}`), said);
  w.verb({ sub: 'done', id: 't1', body: 'did it' }, 'team-hand');
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
});

test('b: a verdict whose landing cannot read the board goes to the lead as text, the row stays at review, and the next verdict lands', () => {
  const w = world();
  w.f.m._queueAutoMerge = () => {};
  const before = w.bytes();
  w.f.gated.length = 0;
  w.flaky.failOnceIn('_saveRoundVerdict');

  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);

  assert.deepStrictEqual(w.flaky.hits, ['_saveRoundVerdict'], 'ENTER: the read of the landing failed');
  assert.strictEqual(w.bytes(), before);
  assert.deepStrictEqual(w.f.gated.map((g) => [g.target, g.body]), [['lead', ACCEPT.trim()]]);
  assert.ok(w.errors().some((m) => m.startsWith(`verdict for t1 not landed: ${UNREAD}`)), w.errors().join('\n'));
  w.f.m._handleReviewDone(w.f.reviewer('team-reviewer-2'), ACCEPT);
  assert.strictEqual(w.f.one().verdict, 'ACCEPT');
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
});

test('b: a stale verdict whose board cannot be read tells the lead that no reviewer was spawned', () => {
  const w = world({ t1: { reviewRound: 1 } });
  const seat = w.f.reviewer();
  w.f.persistence.upsert({ name: seat.name, reviewRound: 1, reviewReworkRound: 0 });
  const before = w.bytes();
  w.f.gated.length = 0;
  w.flaky.failOnceIn('_discardStaleVerdict');

  w.f.m._handleReviewDone(seat, ACCEPT);

  assert.deepStrictEqual(w.flaky.hits, ['_discardStaleVerdict'], 'ENTER: the read of the discard failed');
  assert.strictEqual(w.bytes(), before);
  assert.strictEqual(w.f.gated.length, 1);
  assert.ok(w.f.gated[0].body.includes(`was not saved. No new reviewer was spawned: ${UNREAD}`), w.f.gated[0].body);
  assert.ok(!w.f.persistence.get(seat.name), 'the reviewer still retires');
});

test('b: a merge batch stamp that cannot read the board reports false and keeps every row', () => {
  const w = world();
  const both = [{ ticketId: 't1' }, { ticketId: 't2' }];
  const stamp = () => w.f.m._stampMergeBatch(w.f.team, both, (row) => { row.mergeBatched = true; });
  const before = w.bytes();
  w.flaky.failOnceIn('_stampMergeBatch');

  assert.strictEqual(stamp(), false);

  assert.deepStrictEqual(w.flaky.hits, ['_stampMergeBatch'], 'ENTER: the read of the stamp failed');
  assert.strictEqual(w.bytes(), before, 'a stamp over an empty board would have written []');
  assert.ok(w.errors().some((m) => m.startsWith(`merge batch stamp for t1 and t2 failed: ${UNREAD}`)), w.errors().join('\n'));
  assert.strictEqual(stamp(), true);
  assert.deepStrictEqual(w.f.tstore.load(w.f.team.root).map((t) => t.mergeBatched), [true, true]);
});

for (const [method, prefix] of [
  ['_stampMergeError', 'merge error stamp for t1 failed: '],
  ['_stampMergeHold', 'merge hold stamp for t1 failed: '],
  ['_stampMergeWaiting', 'merge waiting stamp for t1 failed: '],
  ['_stampMergeCandidate', 'merge candidate stamp for t1 failed: '],
  ['_stampMerged', 'merged stamp for t1 failed: '],
]) {
  test(`b: ${method} logs the unread board, writes nothing, and stamps on the next call`, () => {
    const w = world();
    const before = w.bytes();
    w.flaky.failOnceIn(method);

    w.f.m[method](w.f.team, 't1', 'queued');

    assert.deepStrictEqual(w.flaky.hits, [method], 'ENTER: the read of the stamp failed');
    assert.strictEqual(w.bytes(), before);
    assert.ok(w.errors().some((m) => m.startsWith(`${prefix}${UNREAD}`)), w.errors().join('\n'));
    w.f.m[method](w.f.team, 't1', 'queued');
    assert.notStrictEqual(w.bytes(), before);
    assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
  });
}

test('b: a landed merge whose close-out cannot read the board says so in the MERGED notice, and the lead accept finishes it', async () => {
  const flaky = flakyFs();
  const { f, run } = landingFixture('green', { extraDeps: { fs: flaky.fs } });
  f.tstore.save(f.team.root, [f.one(), T2]);
  flaky.failOnceIn('_settleLandedMerge');

  await run();

  assert.deepStrictEqual(flaky.hits, ['_settleLandedMerge'], 'ENTER: the read of the close-out failed');
  assert.strictEqual(f.landed().length, 1);
  assert.ok(f.landed()[0].body.includes(`the loop's close-out threw (${UNREAD}`), f.landed()[0].body);
  assert.deepStrictEqual([f.one().acceptedAt, typeof f.one().mergedAt], [undefined, 'number']);
  await leadAccept(f);
  assert.strictEqual(typeof f.one().acceptedAt, 'number');
  assert.deepStrictEqual(f.tstore.load(f.team.root).map((t) => t.id), ['t1', 't2']);
});

test('an accept whose last write cannot read the board is refused and leaves the row unaccepted', async () => {
  const w = world({ t1: { worktree: undefined, assignee: null, role: undefined, loopStep: undefined } });
  const before = w.bytes();
  w.flaky.failOnceIn('_finishAccept');

  await assert.rejects(leadAccept(w.f), (e) => e.message.startsWith(UNREAD));

  assert.deepStrictEqual(w.flaky.hits, ['_finishAccept'], 'ENTER: the re-read of the accept failed');
  assert.strictEqual(w.bytes(), before);
  await leadAccept(w.f);
  assert.strictEqual(typeof w.f.one().acceptedAt, 'number');
});

test('task add start: the ticket is filed, and an unread start leg is reported as not started', () => {
  const w = world();
  w.flaky.failOnceIn('_taskStart');

  const said = w.verb({ sub: 'add', who: 'hand', start: true, body: 'a third one — tasks/three' });

  assert.deepStrictEqual(w.flaky.hits, ['_taskStart'], 'ENTER: the read of the start leg failed');
  assert.ok(said.includes('ticket t3 created but NOT started'), said);
  assert.ok(said.includes(`Start leg: error: task start failed: ${UNREAD}`), said);
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open', 't3 open']);
});

test('a cap-parked ticket whose start cannot read the board stays parked with no notice, and the next pass starts it', () => {
  const w = world();
  w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, assignee: 'team-hand', parked: true, parkedBy: 'cap', taskDir: 'tasks/two' }]);
  const pass = () => w.f.m._startCapParked(w.f.team, w.f.m.sessions.get('lead'));
  const before = w.bytes();
  w.f.injected.length = 0;
  w.flaky.failOnceIn('_taskStart');

  pass();

  assert.deepStrictEqual(w.flaky.hits, ['_taskStart'], 'ENTER: the read of the start failed');
  assert.strictEqual(w.bytes(), before);
  assert.deepStrictEqual(w.f.injected, []);
  assert.ok(w.errors().some((m) => m.startsWith(`cap freed: t2 left parked for the next sweep: ${UNREAD}`)), w.errors().join('\n'));
  pass();
  assert.deepStrictEqual([w.f.one('t2').parked, typeof w.f.one('t2').startedAt], [undefined, 'number']);
});

test('a verify held for a restart whose release cannot read the board is resumed by the next sweep', () => {
  const w = world({ t1: { loopStep: 'verify' } });
  const ran = [];
  w.f.m._runTicketLoop = (team, id) => ran.push(id);
  const key = `${w.f.team.root}\0t1`;
  w.f.m._verifyLooped = new Set([key]);
  w.f.m._verifyHostHeld = new Map([[key, { team: w.f.team, ticketId: 't1' }]]);
  w.flaky.failOnceIn('_resumeHostHeldVerifies');

  w.f.m._resumeHostHeldVerifies();

  assert.deepStrictEqual([w.flaky.hits, ran], [['_resumeHostHeldVerifies'], []], 'ENTER: the read of the release failed');
  w.flaky.failOnceIn('_resumeOrphanedVerify');
  w.f.m._resumeOrphanedVerify(w.f.team);
  assert.deepStrictEqual([w.flaky.hits, ran], [['_resumeOrphanedVerify'], []], 'ENTER: the first sweep failed to read too');
  w.f.m._resumeOrphanedVerify(w.f.team);
  assert.deepStrictEqual(ran, ['t1']);
});

for (const [method, call, line] of [
  ['_reconcileTickets', (w) => w.f.m._reconcileTickets(w.f.team), 'reconcile of team\'s board left to the next sweep: '],
  ['_touchTicketActivity', (w) => w.f.m._touchTicketActivity('team-hand'), 'activity of team-hand not stamped: '],
  ['_stampCloseOutError', (w) => w.f.m._stampCloseOutError(w.f.team, w.f.one(), new Error('x')), 'close-out error stamp for t1 failed: '],
  ['_stampTicketRevival', (w) => w.f.m._stampTicketRevival(w.f.team, 'team-hand', null, 't1'), 'revival stamp for team-hand failed: '],
  ['_boxRetryNotAdmitted', (w) => w.f.m._boxRetryNotAdmitted(w.f.team, ['t1'], () => ({}), 1), 'box retry admission stamp for team failed: '],
]) {
  test(`${method} logs an unread board and does not throw into its caller`, () => {
    const w = world();
    w.f.m._reconcileTickets(w.f.team);
    w.f.m._ticketWatch.set('team-hand', { root: w.f.team.root, team: 'team', role: 'hand' });
    const before = w.bytes();
    w.flaky.failOnceIn(method);

    call(w);

    assert.deepStrictEqual(w.flaky.hits, [method], 'ENTER: its read failed');
    assert.strictEqual(w.bytes(), before);
    assert.ok(w.errors().some((m) => m.startsWith(`${line}${UNREAD}`)), w.errors().join('\n'));
  });
}

test('an unread board refuses the re-verify of box-held tickets by name instead of answering zero', () => {
  const w = world();
  w.flaky.failOnceIn('_reverifyBoxHeld');
  assert.throws(() => w.f.m._reverifyBoxHeld(w.f.team, 'runner-off'),
    (e) => e.message.startsWith(`the runner setting is saved, but tickets held at "verify: box" were not re-verified: ${UNREAD}`));
  assert.deepStrictEqual(w.flaky.hits, ['_reverifyBoxHeld']);
});

test('a respec under test whose reopen cannot read the board says the spec was replaced and the reopen failed', () => {
  const w = world();
  const tickets = w.f.tstore.load(w.f.team.root);
  const said = [];
  w.flaky.failOnceIn('_loadBoardForId');

  w.f.m._respecUnderTest(w.f.m.sessions.get('lead'), w.f.team, tickets, tickets[0], 'the new spec', (m) => said.push(m), (m) => said.push(m));

  assert.deepStrictEqual(w.flaky.hits, ['_loadBoardForId'], 'ENTER: the read of the reopen failed');
  assert.strictEqual(said.length, 1);
  assert.ok(said[0].startsWith(`ticket t1 respec'd. error: task reject failed: ${UNREAD}`), said[0]);
  assert.strictEqual(w.f.one().spec, 'the new spec');
});

for (const [n, label] of [[1, 'the staging read before its tree is cut'], [2, 'the read after its tree was cut']]) {
  test(`a remote start answers an unread board and leaves no tree: ${label}`, async () => {
    const repo = mkRepo();
    const removed = [];
    let w;
    const gitOver = {
      relativePointersRefusal: () => null,
      relativizeWorktreePointers: () => ({ ok: true }),
      createWorktree: async (root, branch) => {
        if (n === 2) w.flaky.failOnceIn('_mintRemoteTicketTree');
        return { ok: true, path: path.join(root, 'remote-tree'), branch, base: 'HEAD', baseSha: null };
      },
      removeWorktree: async (p) => { removed.push(path.basename(p)); return { ok: true }; },
    };
    w = world({ repo, gitOver });
    w.f.m._isRemoteSeat = (s) => s === 'far@box';
    w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, assignee: 'far@box', taskDir: 'tasks/two' }]);
    if (n === 1) w.flaky.failOnceIn('_mintRemoteTicketTree');
    const said = await new Promise((res) => w.f.m._taskStart(w.f.m.sessions.get('lead'), w.f.team, { id: 't2', reviewer: null }, res, res));
    assert.deepStrictEqual(w.flaky.hits, ['_mintRemoteTicketTree'], 'ENTER: the read of the remote start failed');
    assert.ok(said.includes(UNREAD) && said.includes('nothing '), said);
    assert.deepStrictEqual(removed, n === 2 ? ['remote-tree'] : []);
    assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
  });
}

const OLD_TREE = { path: '/old/tree', branch: 't2-old' };

function mintWorld({ dispatch, row = {}, gitOver = null, create = null } = {}) {
  const w = world({ gitOver });
  const { m, tstore, team } = w.f;
  team.roles.hand.dispatch = dispatch;
  tstore.save(team.root, [w.f.one(), { ...T2, assignee: 'team-hand-2', role: 'hand', startedAt: 5, taskDir: 'tasks/two', ...row }]);
  m.create = create || (async (name, type, cwd) => {
    m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd, pty: { pid: 1 }, activityState: 'idle' });
    return { name, backend: null };
  });
  return {
    ...w,
    mint: (mode) => new Promise((res) => {
      m._injectText = (_s, msg) => { res(msg); return { queued: true }; };
      m._taskAck = (_s, msg) => res(msg);
      w.f.gated.length = 0;
      m._spawnTicketSeat(m.sessions.get('lead'), team, w.f.one('t2'), 'hand', { name: 'team-hand-2', branch: 't2-other' }, mode);
    }),
    spec: () => w.f.gated.filter((g) => g.target === 'team-hand-2').map((g) => g.body),
  };
}

test('a minted seat whose tree stamp cannot read the board is still told its tree, and the lead is told the row lacks it', async () => {
  const w = mintWorld({ dispatch: 'worktree', row: { done: 'report' }, gitOver: { createWorktree: async (root, branch) => ({ ok: true, path: path.join(root, 'cut-tree'), branch, baseSha: 'abc' }) } });
  const tree = path.join(w.f.team.root, 'cut-tree');
  w.flaky.failOnceIn('<anonymous>');

  const said = await w.mint('worktree');

  assert.deepStrictEqual(w.flaky.hits, ['<anonymous>'], 'ENTER: the read of the tree stamp failed');
  assert.strictEqual(w.spec().length, 1, said);
  assert.ok(w.spec()[0].includes(`WORK IN: ${tree} (git worktree, branch t2-other) — this is your cwd.`), w.spec()[0]);
  assert.ok(!w.spec()[0].includes('SHARED checkout'), w.spec()[0]);
  assert.ok(said.includes('t2 → team-hand-2 on branch t2-other'), said);
  assert.ok(said.includes(`NOTE: tree ${tree} was not stamped on the ticket's board row: ${UNREAD}`), said);
  assert.ok(w.errors().some((m) => m.startsWith(`ticket t2: tree ${tree} not stamped on the board: ${UNREAD}`)), w.errors().join('\n'));
  assert.strictEqual(w.f.one('t2').worktree.path, tree, 'the delivery wrote it');
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
});

test('a spawn-mode seat whose old tree cannot be cleared from the board is not sent into that tree', async () => {
  const w = mintWorld({ dispatch: 'spawn', row: { worktree: OLD_TREE } });
  w.flaky.failOnceIn('clearTicketTree');

  const said = await w.mint('spawn');

  assert.deepStrictEqual(w.flaky.hits, ['clearTicketTree'], 'ENTER: the read of the clear failed');
  assert.strictEqual(w.spec().length, 1, said);
  assert.ok(w.spec()[0].includes('You are working in the SHARED checkout'), w.spec()[0]);
  assert.ok(!w.spec()[0].includes('WORK IN:') && !w.spec()[0].includes('/old/tree'), w.spec()[0]);
  assert.ok(w.errors().some((m) => m.startsWith(`ticket t2 still names its old tree on the board: ${UNREAD}`)), w.errors().join('\n'));
  assert.deepStrictEqual(w.rows(), ['t1 done', 't2 open']);
});

test('a spawn-mode seat that fails to start after an unread clear leaves a role-assigned row with no tree', async () => {
  const w = mintWorld({ dispatch: 'spawn', row: { worktree: OLD_TREE }, create: async () => { throw new Error('no pty'); } });
  w.flaky.failOnceIn('clearTicketTree');

  const said = await w.mint('spawn');

  assert.deepStrictEqual(w.flaky.hits, ['clearTicketTree'], 'ENTER: the read of the clear failed');
  assert.ok(said.includes('failed to spawn (no pty) — ticket left assigned to "hand"'), said);
  const { assignee, startedAt, worktree } = w.f.one('t2');
  assert.deepStrictEqual([assignee, startedAt, worktree], ['hand', null, undefined]);
});

const TAKERS = [
  '_boxRetryExpire', '_cancelPromotion', '_closeOutBranchless', '_closeOutMergedTicket', '_finishAccept', '_holdDispatch', '_recordUndeliveredDispatch',
  '_respecUnderTest', '_retryFromVerify', '_retryMerge', '_sweepMergedUnaccepted', '_sweepUndeliveredMergeErrors', '_taskRejectFollowUp', '_taskVerifyHome',
];

const SAVERS = [
  '_advanceSeat', '_alarmCapParked', '_archivePassFor', '_boxRetryAfterHold', '_boxRetryExpire', '_boxRetryNotAdmitted', '_boxRetrySweep', '_cancelPromotion',
  '_closeOutBranchless', '_closeOutMergedTicket', '_closeOutReportTree', '_discardStaleVerdict', '_dropRestartPark', '_escalateTicket', '_finishAccept', '_holdDispatch',
  '_landArtifactAccept', '_loadBoardForId', '_maybeEarlyWake', '_mintRemoteTicketTree', '_promoteStaging', '_reconcileTickets', '_recordTicketEvent',
  '_recordUndeliveredDispatch', '_rejectTicketFromLoop', '_respecUnderTest', '_resumeHostHeldVerifies', '_resumeOrphanedVerify', '_retireFinishedHand',
  '_retryFromVerify', '_retryMerge', '_reverifyBoxHeld', '_saveRoundVerdict', '_setLoopStep', '_settleLandedMerge', '_snapshotArtifacts', '_spawnTicketSeat',
  '_stampBoxRetry', '_stampBoxRetryRun', '_stampCloseOutError', '_stampConflictHeld', '_stampEscalationUndelivered', '_stampFlakyFirstRun', '_stampHomeSuite',
  '_stampMergeAhead', '_stampMergeBatch', '_stampMergeCandidate', '_stampMergeError', '_stampMergeHold', '_stampMergeMsgFile', '_stampMergeRetry', '_stampMergeWaiting',
  '_stampMerged', '_stampOwnVerify', '_stampRoundEvidence', '_stampRoundFile', '_stampRunnerPid', '_stampSpecDelivered', '_stampSuiteAfterAccept', '_stampSuiteProvenance',
  '_stampSuiteRemeasured', '_stampSuiteSlow', '_stampTicketRevival', '_stampVerifyHold', '_stampVerifyPhase', '_stopPromotion', '_sweepMergedUnaccepted',
  '_sweepTeamTickets', '_sweepUndeliveredMergeErrors', '_takeHomeBypass', '_taskAccept', '_taskAdd', '_taskAssign', '_taskCancel', '_taskDone', '_taskPark',
  '_taskReject', '_taskRejectFollowUp', '_taskRespec', '_taskRetry', '_taskStart', '_taskVerify', '_taskVerifyHome', '_touchTicketActivity', '_wakeStalledSeat',
];

test('c: every method of team-tickets.js that saves the board, or hands the array to one that does, reads it with loadForSave', () => {
  const methods = boardMethods(fs.readFileSync(path.join(ROOT, 'team-tickets.js'), 'utf8'));
  const { takers, savers } = boardSavers(methods);
  assert.deepStrictEqual(takers, TAKERS, 'the methods that are handed the array and save it');
  assert.deepStrictEqual(savers, SAVERS, 'the methods that save, or call one of those');
  assert.deepStrictEqual(savers.filter((name) => methods.get(name).store.has('load')), [], 'savers on the lenient read');
  assert.deepStrictEqual(savers.filter((name) => methods.get(name).store.has('read')), ['_alarmCapParked', '_taskAdd'],
    'the frozen read in a saver only decides whether to go on, or words the reply after the save');
});

test('c: the scan calls a saver on the lenient read what it is', () => {
  const methods = boardMethods('const x = { _a(team) { const t = ticketsStore.load(team.root); this._b(team, t); }, _b(team, tickets) { ticketsStore.save(team.root, tickets); }, _c() { ticketsStore.load(1); } };');
  assert.deepStrictEqual(boardSavers(methods), { takers: ['_b'], savers: ['_a', '_b'] });
  assert.strictEqual(methods.get('_a').store.has('load'), true);
});

test('c: of the modules that hold the store, only tickets-migrate.js also saves through it, and it never uses the lenient read', () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const holders = ['engine.js', 'operator-assistant-ports.js', 'remote-wiring.js', 'session-manager.js', 'team-manifest.js', 'ticket-activity.js', 'ticket-events.js', 'tickets-migrate.js'];
  const saving = holders.filter((f) => /\.(save|restore|archiveOldTickets)\(/.test(src(f)));
  assert.deepStrictEqual(saving, ['tickets-migrate.js']);
  assert.ok(!/\bstore\.(load|read)\(/.test(src('tickets-migrate.js')));
  const store = src('tickets-store.js');
  for (const fn of ['restore', 'archiveOldTickets']) {
    const body = store.slice(store.indexOf(`  function ${fn}(`)).split('\n  }\n')[0];
    assert.ok(body.includes(' save(projectRoot,') && body.includes('= loadForSave(projectRoot)') && !body.includes(' load(projectRoot)'), fn);
  }
});

const ROW_READS = ['_ticketRow', '_loadTicket'];
const readsRowUnder = (...names) => (frames) => ROW_READS.includes(frames[0]) && names.some((n) => frames.includes(n));
const readsIn = (name) => (frames) => frames[0] === name;
const SAID = 'tickets.json could not be read (EMFILE)';
const WORK = [1, 'work.txt', 'the work\n'];
const ON_ACCEPT = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, reworkRound: 0 };

function sweeping(over = {}) {
  const w = world(over);
  delete w.f.m._runTicketLoop;
  const { m } = w.f;
  const loops = [];
  const loop = m._runTicketLoop;
  m._runTicketLoop = (...a) => { const p = loop.apply(m, a); loops.push(p); return p; };
  const reviews = [];
  m._handleTeamReview = (session, scope, opts) => { reviews.push(opts.ticketId); };
  const idle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(setImmediate); await Promise.all(loops); await m._mergeChain; };
  return {
    ...w, reviews, idle,
    tick: async () => { await m._sweepTickets(); await idle(); },
    waits: () => w.f.logs.filter((l) => l.msg.includes(SAID)).map((l) => l.msg),
  };
}

const REPORT_ROW = { done: 'report', worktree: undefined, rounds: [], loopStep: 'verify', role: undefined };

async function reviewedReport() {
  const w = sweeping({ t1: REPORT_ROW });
  await w.f.m._runTicketLoop(w.f.team, 't1');
  assert.deepStrictEqual([w.f.one().loopStep, w.reviews], ['review', ['t1']], 'ENTER: the report ticket is at review');
  w.f.gated.length = 0;
  return w;
}

function flight(w, over = {}) {
  const stops = [];
  const one = { root: w.f.team.root, team: 'team', id: 't1', candidate: false, round: 0, runnerOf: () => 'runner-1', stop: (cause) => { stops.push(cause); w.f.m._boxFlights.delete(one); }, ...over };
  if (!w.f.m._boxFlights) w.f.m._boxFlights = new Map();
  w.f.m._boxFlights.set(one, one);
  return stops;
}

test('a1: _cancelBoxRuns stops no run on a failed read, and the next sweep stops the run whose ticket moved on and keeps the current one', async () => {
  const w = sweeping({ t1: { loopStep: 'verify', verifyHold: { step: 'verify: box' } } });
  const current = flight(w);
  const moved = flight(w, { id: 't2' });
  w.flaky.outage(readsIn('_cancelBoxRuns'));

  w.f.m._reconcileTickets(w.f.team);

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the cancel failed');
  assert.deepStrictEqual([current, moved, w.f.m._boxFlights.size], [[], [], 2], 'both runs are still live');
  assert.deepStrictEqual(w.waits(), [`team team: box-run cancel left to the next sweep, ${SAID}`]);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual([current, moved], [[], ['not-current']]);
});

test('a1: _cancelBoxRuns for a cause is owed on a failed read, stops only the runs it was asked for, and re-enters verify once', async () => {
  const w = sweeping({ t1: { loopStep: 'verify', verifyHold: { step: 'verify: box' } } });
  const asked = flight(w);
  const reentered = [];
  w.f.m._runTicketLoop = (team, id) => { reentered.push(id); };
  w.flaky.outage(readsIn('_cancelBoxRuns'));

  assert.strictEqual(w.f.m._cancelBoxRuns(w.f.team, 'gate-off', w.f.team), 0);

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the cancel failed');
  assert.deepStrictEqual([asked, reentered], [[], []]);
  await w.tick();
  assert.deepStrictEqual([asked, reentered], [[], []], 'a second failed read keeps it owed');
  const later = flight(w);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual([asked, later, reentered], [['gate-off'], [], ['t1']]);
});

test('a2: _drainOwedSpec keeps the spec owed on a failed read and delivers it once the board reads', () => {
  const w = world();
  w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, assignee: 'team-hand', startedAt: 5 }]);
  const seat = w.f.m.sessions.get('team-hand');
  seat._specOwed = [{ ticketId: 't2', kind: 'spec', since: Date.now() }];
  const drain = () => { w.f.m._drainOwedSpec(seat); clearTimeout(seat._specOwedTimer); const armed = !!seat._specOwedTimer; seat._specOwedTimer = null; return armed; };
  const told = () => w.f.gated.filter((g) => g.target === 'team-hand').length;
  w.flaky.outage(readsIn('_drainOwedSpec'));

  assert.strictEqual(drain(), true, 'the drain is armed again');

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the drain failed');
  assert.deepStrictEqual([seat._specOwed.map((u) => u.ticketId), told()], [['t2'], 0]);
  assert.ok(w.f.logs.some((l) => l.msg === `spec for t2 stays owed to team-hand, ${SAID}`));
  w.flaky.heal();
  drain();
  assert.deepStrictEqual([seat._specOwed, told()], [[], 1]);
});

for (const [step, skip] of [['the entry read', 0], ['a read after the verify began', 1]]) {
  test(`a3: _runTicketLoop on a failed read holds nothing and spawns no reviewer, and the next sweep verifies: ${step}`, async () => {
    const w = sweeping({ t1: REPORT_ROW });
    w.flaky.outage(readsRowUnder('_runTicketLoop'), skip);

    await w.f.m._runTicketLoop(w.f.team, 't1');

    assert.ok(w.flaky.hits.length, 'ENTER: the read of the loop failed');
    assert.deepStrictEqual([w.f.one().loopStep, w.f.one().verifyHold, w.reviews, w.f.esc()], ['verify', undefined, [], []]);
    w.flaky.heal();
    await w.tick();
    assert.deepStrictEqual([w.f.one().loopStep, w.reviews], ['review', ['t1']]);
  });
}

test('a3: _spawnTicketReview on a failed read leaves the ticket at review, and the next sweep spawns its one reviewer', async () => {
  const w = sweeping({ t1: REPORT_ROW });
  w.flaky.outage(readsRowUnder('_spawnTicketReview'));

  await w.f.m._runTicketLoop(w.f.team, 't1');

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the spawn failed');
  assert.deepStrictEqual([w.f.one().loopStep, w.reviews], ['review', []]);
  w.flaky.heal();
  await w.tick();
  await w.tick();
  assert.deepStrictEqual(w.reviews, ['t1']);
});

const plantedCandidate = (repo) => ({ buildMergeCandidate: async (o) => {
  const r = await require('../git-worktree').buildMergeCandidate(o);
  if (r.ok) fs.cpSync(path.join(repo.dir, 'scripts'), path.join(r.dir, 'scripts'), { recursive: true });
  return r;
} });

for (const [step, names] of [
  ['_autoMergeTicket: its entry', ['_autoMergeTicket']],
  ['_mergeAbandonedWhy', ['_mergeAbandonedWhy']],
]) {
  for (const lane of ['post', 'candidate']) {
    test(`a3: ${step} on a failed read merges nothing and keeps the merge waiting, and the next sweep lands it (${lane} lane)`, async () => {
      const repo = mkRepo({ work: [WORK] });
      const w = sweeping({ repo, gitOver: plantedCandidate(repo), t1: { ...ON_ACCEPT, loopStep: undefined, mergeWaiting: 'queued' } });
      w.f.team.mergeLane = lane;
      w.flaky.outage(readsRowUnder(...names));

      w.f.m._queueAutoMerge(w.f.team, 't1', ON_ACCEPT, ACCEPT);
      await w.idle();

      assert.ok(w.flaky.hits.length, 'ENTER: the read of the merge failed');
      const { state, mergeWaiting, mergeError } = w.f.one();
      assert.deepStrictEqual([w.f.masterHead(), state, mergeWaiting, mergeError], [repo.baseSha, 'done', 'queued', undefined]);
      assert.deepStrictEqual([w.f.esc(), w.f.landed()], [[], []]);
      assert.deepStrictEqual(w.waits(), [`ticket t1: auto-merge left to the next sweep, ${SAID}`], 'one line, the file name only');
      w.flaky.heal();
      await w.tick();
      assert.notStrictEqual(w.f.masterHead(), repo.baseSha);
      assert.strictEqual(w.f.landed().length, 1);
    });
  }
}

test('a3: a merge owed since a failed read is dropped when the lead rejected the ticket before the next sweep', async () => {
  const repo = mkRepo({ work: [WORK] });
  const w = sweeping({ repo, t1: { ...ON_ACCEPT, loopStep: undefined, mergeWaiting: 'queued' } });
  w.flaky.outage(readsRowUnder('_autoMergeTicket'));
  w.f.m._queueAutoMerge(w.f.team, 't1', ON_ACCEPT, ACCEPT);
  await w.idle();
  assert.ok(w.flaky.hits.length, 'ENTER: the merge is owed');
  w.flaky.heal();
  w.verb({ sub: 'reject', id: 't1', body: 'not yet' });
  await w.tick();
  assert.deepStrictEqual([w.f.masterHead(), w.f.one().state, w.f.landed()], [repo.baseSha, 'open', []]);
});

for (const [step, row, after] of [
  ['a verdict on an earlier round', { reviewRound: 1 }, (w) => {
    assert.strictEqual(w.f.one().verdict, undefined);
    assert.strictEqual(w.f.gated.filter((g) => g.body.startsWith('[ticket t1 ACCEPT DISCARDED]')).length, 1);
  }],
  ['a verdict on the current round', {}, (w) => assert.deepStrictEqual([w.f.one().verdict, w.f.one().reviewRound], ['ACCEPT', 1])],
]) {
  test(`a3: the stale-verdict check on a failed read keeps the verdict and its seat, and the next sweep lands or discards it: ${step}`, async () => {
    const w = sweeping({ t1: row });
    const queued = [];
    w.f.m._queueAutoMerge = (team, id) => { queued.push(id); };
    const seat = w.f.reviewer();
    w.f.persistence.upsert({ name: seat.name, reviewRound: 1, reviewReworkRound: 0 });
    w.f.gated.length = 0;
    w.flaky.outage(readsRowUnder('_handleReviewDone'));

    w.f.m._handleReviewDone(seat, ACCEPT);
    w.f.m._handleReviewDone(seat, ACCEPT);

    assert.ok(w.flaky.hits.length, 'ENTER: the read of the check failed');
    assert.deepStrictEqual([w.f.one().verdict, w.f.one().loopStep, w.f.gated, queued, !!w.f.persistence.get(seat.name)], [undefined, 'review', [], [], true]);
    w.flaky.heal();
    await w.tick();
    after(w);
    assert.deepStrictEqual([queued.length, w.f.persistence.get(seat.name)], [step.includes('current') ? 1 : 0, null]);
  });
}

test('a3: what follows an ACCEPT on a failed read never merges a report ticket, and the next sweep accepts it', async () => {
  const w = await reviewedReport();
  const queued = [];
  w.f.m._queueAutoMerge = (team, id) => { queued.push(id); };
  w.f.m.kill = async (n) => { w.f.persistence.remove(n); w.flaky.outage(readsRowUnder('_carryOutAccept', '_handleReviewDone')); };

  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);
  await w.idle();

  assert.ok(w.flaky.hits.length, 'ENTER: the read after the ACCEPT failed');
  assert.deepStrictEqual([w.f.one().verdict, w.f.one().acceptedAt, queued], ['ACCEPT', undefined, []]);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual([typeof w.f.one().acceptedAt, w.f.one().closedOut, queued], ['number', true, []]);
});

test('a4: _landReportAccept without a branch keeps the accept on a failed read, and the next sweep lands it', async () => {
  const w = await reviewedReport();
  w.flaky.outage(readsIn('_landArtifactAccept'));

  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);
  await w.idle();

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the landing failed');
  assert.deepStrictEqual([w.f.one().verdict, w.f.one().acceptedAt], ['ACCEPT', undefined]);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual([typeof w.f.one().acceptedAt, w.f.one().closedOut], ['number', true]);
});

test('a4: a report accept owed since a failed read is not landed on a ticket the lead rejected meanwhile', async () => {
  const w = await reviewedReport();
  w.flaky.outage(readsIn('_landArtifactAccept'));
  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);
  await w.idle();
  assert.ok(w.flaky.hits.length, 'ENTER: the accept is owed');
  w.flaky.heal();
  w.verb({ sub: 'reject', id: 't1', body: 'one more table' });
  await w.tick();
  assert.deepStrictEqual([w.f.one().state, w.f.one().acceptedAt], ['open', undefined]);
});

test('a4: a branchless accept whose last write cannot read the board is told to the lead with the verb that finishes it', async () => {
  const w = await reviewedReport();
  w.flaky.outage(readsIn('_finishAccept'));

  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);
  await w.idle();

  assert.ok(w.flaky.hits.length, 'ENTER: the re-read of the accept failed');
  assert.strictEqual(w.f.one().acceptedAt, undefined);
  assert.strictEqual(w.f.esc().length, 1);
  assert.ok(w.f.esc()[0].body.includes('[agent:task accept t1] runs the close-out again.'), w.f.esc()[0].body);
  w.flaky.heal();
  await leadAccept(w.f);
  assert.strictEqual(typeof w.f.one().acceptedAt, 'number');
});

for (const [step, over] of [
  ['the seat did not start', { dispatch: 'spawn', create: async () => { throw new Error('no pty'); } }],
  ['the tree was not cut', { dispatch: 'worktree', gitOver: { createWorktree: async () => ({ ok: false, error: 'disk full' }) } }],
]) {
  test(`a5: an unpin on a failed read says the ticket stays pinned, and one that reads releases it: ${step}`, async () => {
    const w = mintWorld(over);
    w.flaky.outage(readsIn('unpin'));

    const said = await w.mint(over.dispatch);

    assert.ok(w.flaky.hits.length, 'ENTER: the read of the unpin failed');
    assert.ok(said.includes('the ticket stays pinned to "team-hand-2", because its board row could not be written'), said);
    assert.ok(!said.includes('left assigned to'), said);
    assert.deepStrictEqual([w.f.one('t2').assignee, w.f.one('t2').startedAt], ['team-hand-2', 5]);
    w.flaky.heal();
    assert.ok((await w.mint(over.dispatch)).includes('ticket left assigned to "hand"'));
    assert.deepStrictEqual([w.f.one('t2').assignee, w.f.one('t2').startedAt], ['hand', null]);
  });
}

test('c nit 1: the rollback of a failed worktree spawn does not promise the tree it removed, and leaves no row naming it', async () => {
  const w = mintWorld({ dispatch: 'worktree', create: async () => { throw new Error('no pty'); }, gitOver: {
    createWorktree: async (root, branch) => ({ ok: true, path: path.join(root, 'cut-tree'), branch, baseSha: 'abc' }), removeWorktree: async () => ({ ok: true }),
  } });
  w.flaky.outage(readsIn('clearTicketTree'));

  const said = await w.mint('worktree');

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the clear failed');
  assert.ok(!said.includes('tree is kept'), said);
  assert.ok(said.includes('failed to spawn (no pty) — ticket left assigned to "hand"'), said);
  assert.deepStrictEqual([w.f.one('t2').assignee, w.f.one('t2').worktree], ['hand', undefined]);
});

test('c nit 2: the delivery of the spec writes the tree the first stamp could not', async () => {
  const w = mintWorld({ dispatch: 'worktree', gitOver: { createWorktree: async (root, branch) => ({ ok: true, path: path.join(root, 'cut-tree'), branch, baseSha: 'abc' }) } });
  w.flaky.failOnceIn('<anonymous>');

  await w.mint('worktree');

  assert.deepStrictEqual(w.flaky.hits, ['<anonymous>'], 'ENTER: the read of the tree stamp failed');
  const { worktree, deliveredTo } = w.f.one('t2');
  assert.deepStrictEqual([worktree.path, worktree.branch, deliveredTo.seat], [path.join(w.f.team.root, 'cut-tree'), 't2-other', 'team-hand-2']);
});

test('c nit 3: a spawn-mode seat whose old tree could not be cleared from the board starts with a warning in the reply', async () => {
  const w = mintWorld({ dispatch: 'spawn', row: { worktree: OLD_TREE } });
  w.flaky.failOnceIn('clearTicketTree');

  const said = await w.mint('spawn');

  assert.deepStrictEqual(w.flaky.hits, ['clearTicketTree'], 'ENTER: the read of the clear failed');
  assert.ok(said.includes(`(no branch, no worktree) — NOTE: the ticket's board row still names its old tree: ${UNREAD}`), said);
});

test('item 7: _checkSpecConfirm keeps watching an unconfirmed spec on a failed read', () => {
  const w = world();
  w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, assignee: 'team-hand', startedAt: 5 }]);
  const seat = w.f.m.sessions.get('team-hand');
  const latch = { ticketId: 't2', kind: 'spec', since: Date.now(), at: Date.now() };
  seat._specUnconfirmed = latch;
  w.flaky.outage(readsIn('_checkSpecConfirm'));

  w.f.m._checkSpecConfirm(seat);

  clearTimeout(seat._specConfirmTimer);
  assert.ok(w.flaky.hits.length, 'ENTER: the read of the check failed');
  assert.deepStrictEqual([seat._specUnconfirmed === latch, !!seat._specConfirmTimer], [true, true]);
});

test('item 7: _oweDisplacedSpec on a solo board escalates to the opener once the board reads', async () => {
  const w = sweeping();
  w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, opener: 'opener-1' }]);
  const seat = w.f.m.sessions.get('team-hand');
  w.f.m._teamOf = () => ({ ...w.f.team, lead: 'team-hand', solo: true });
  const told = [];
  w.f.m._escalateTicket = (team, id, step) => { told.push([team.lead, id, step]); };
  w.flaky.outage(readsIn('_oweDisplacedSpec'));

  w.f.m._oweDisplacedSpec(seat, { ticketId: 't2', kind: 'spec', retried: true });

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the notice failed');
  assert.deepStrictEqual(told, []);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual(told, [['opener-1', 't2', 'spec-undelivered']]);
});

test('item 7: _openTicketsFor on a failed read archives no one-shot seat and keeps a replay owed', async () => {
  const w = await reviewedReport();
  const archived = [];
  w.f.m.archive = async (n) => { archived.push(n); };
  w.f.persistence.upsert({ name: 'team-hand', ephemeral: true, ticketId: 't1' });
  w.flaky.outage(readsIn('_openTicketsFor'));

  w.f.m._handleReviewDone(w.f.reviewer(), ACCEPT);
  await w.idle();

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the seat\'s tickets failed');
  assert.deepStrictEqual([typeof w.f.one().acceptedAt, archived], ['number', []], 'accepted, and the seat still runs');
  assert.ok(w.f.one().closeOutError.includes(SAID), w.f.one().closeOutError);
  const seat = w.f.m.sessions.get('team-hand');
  seat._replayTicketsPending = true;
  w.f.m._replayTicketsOnce(seat);
  assert.strictEqual(seat._replayTicketsPending, true);
  w.flaky.heal();
  await w.tick();
  assert.strictEqual(seat._replayTicketsPending, false);
});

test('item 7: _teamInUse names an unread board, and the team delete behind it deletes nothing', async () => {
  const w = world();
  w.f.m.sessions.clear();
  const deleted = [];
  const { deleteGated } = require('../team-delete').createTeamDelete({
    fs, path, teamsDir: path.join(w.f.home, 'teams'), loadManifest: () => w.f.team, deleteTeam: (n) => deleted.push(n),
    getManager: () => w.f.m, getSandboxManager: null,
  });
  w.f.tstore.save(w.f.team.root, []);
  w.flaky.outage(readsIn('_teamInUse'));

  const r = await deleteGated('team');

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the gate failed');
  assert.deepStrictEqual([r, deleted], [{ ok: false, error: `the ticket board of team "team" is not known: ${SAID}; nothing was deleted` }, []]);
  w.flaky.heal();
  assert.deepStrictEqual([await deleteGated('team'), deleted], [{ ok: true }, ['team']]);
});

test('item 7: _handleTeamStaging refuses to clear or change staging on a failed read, and keeps the checkout it cannot judge', async () => {
  const removed = [];
  const w = world({ extraDeps: { setTeamStaging: (name, staging) => ({ ...w.f.team, staging }) }, gitOver: { removeWorktree: async (p) => { removed.push(p); return { ok: true }; } } });
  w.f.team.staging = 'stage-1';
  const ask = (branch) => new Promise((res, rej) => { w.f.m._handleTeamStaging(w.f.team, { branch }, res).catch(rej); });
  w.flaky.outage(readsIn('_handleTeamStaging'));
  await assert.rejects(ask('off'), (e) => e.message.startsWith(UNREAD));
  await assert.rejects(ask('stage-2'), (e) => e.message.startsWith(UNREAD));
  w.flaky.heal();
  w.flaky.outage(readsIn('retire'));

  const said = await ask('off');

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the retire failed');
  assert.ok(said.startsWith(`staging of team cleared; kept the loop's checkout of stage-1 (${SAID}`), said);
  assert.deepStrictEqual(removed, []);
});

const TESTED = { mergeCandidate: { sha: 'a'.repeat(40), base: 'b'.repeat(40), tree: 'c'.repeat(40), tip: 'd'.repeat(40), target: 'master', branch: 'tl-1', suite: { summary: 'green' } }, mergeWaiting: 'testing-candidate' };

const requeueOne = (w) => w.f.m._requeueOneWaiting(w.f.team, 't1', (t) => !!t && t.mergeWaiting === 'queued', []);

for (const [step, stub, row, call, skip = 0] of [
  ['_requeueWaitingRow', '_requeueMergeAtBoot', { mergeWaiting: 'queued' }, requeueOne],
  ['_requeueWaitingRow after its git checks', '_requeueMergeAtBoot', { mergeWaiting: 'queued' }, requeueOne, 1],
  ['_recoverMergeCandidate', '_settleCandidateAtBoot', TESTED, (w) => w.f.m._recoverMergeCandidate(w.f.team, 't1')],
  ['_landMergeCandidate after its publish', '_settleLandedMerge', TESTED, (w) => w.f.m._landMergeCandidate(w.f.team, 't1', { landed: true })],
]) {
  test(`a3: ${step} on a failed read leaves the merge record as it is, and the next sweep goes on with it`, async () => {
    const w = sweeping({ repo: mkRepo({ work: [WORK] }), t1: { ...ON_ACCEPT, loopStep: undefined, ...row } });
    let went = 0;
    w.f.m[stub] = async () => { went += 1; };
    const before = w.bytes();
    w.flaky.outage((frames) => ROW_READS.includes(frames[0]), skip);

    await call(w);
    await w.idle();

    assert.ok(w.flaky.hits.length, 'ENTER: the read of the step failed');
    assert.deepStrictEqual([went, w.bytes() === before], [0, true]);
    w.flaky.heal();
    await w.tick();
    for (let i = 0; i < 1e5 && !went; i += 1) await new Promise(setImmediate);
    assert.strictEqual(went, 1);
  });
}

test('a3: a failed read does not end the wait of a candidate suite as not current', async () => {
  const w = sweeping({ t1: { ...ON_ACCEPT, loopStep: undefined, mergeWaiting: 'testing-candidate' } });
  let current = null;
  w.f.m._runTicketSuite = async (team, ticket, dir, opts) => { current = opts.runnerRetry.current; return { ran: false, error: 'x' }; };
  await w.f.m._runCandidateSuite({ team: w.f.team, ticket: w.f.one(), target: 'master', branch: 'tl-1' }, { dir: w.f.team.root, sha: 'a', base: 'b' });
  assert.strictEqual(current(), true, 'ENTER: the row is under test');
  w.flaky.outage((frames) => ROW_READS.includes(frames[0]));
  assert.strictEqual(current(), true);
  assert.ok(w.flaky.hits.length, 'ENTER: the read of the check failed');
  w.flaky.heal();
  w.f.tstore.save(w.f.team.root, [{ ...w.f.one(), reworkRound: 1 }]);
  assert.strictEqual(current(), false);
});

for (const [step, when] of [
  ['the step mark and the spawn', (frames) => frames[0] === '_setLoopStep' || frames.includes('_spawnTicketReview')],
  ['the step mark alone', (frames) => frames[0] === '_setLoopStep' && !frames.includes('_spawnTicketReview')],
]) {
  test(`a3: a verified ticket whose handover to review meets a failed read gets exactly one reviewer: ${step}`, async () => {
    const w = sweeping({ t1: REPORT_ROW });
    w.flaky.outage(when);

    await w.f.m._runTicketLoop(w.f.team, 't1');

    assert.ok(w.flaky.hits.includes('_setLoopStep'), 'ENTER: the mark of the review step failed');
    const both = step === 'the step mark and the spawn';
    assert.deepStrictEqual([w.f.one().loopStep, w.reviews], both ? ['verify', []] : ['review', ['t1']]);
    w.flaky.heal();
    await w.tick();
    await w.tick();
    assert.deepStrictEqual([w.f.one().loopStep, w.reviews], ['review', ['t1']]);
  });
}

test('a3: a reviewer spawn owed since a failed read is dropped when the ticket is at review in a later round', async () => {
  const w = sweeping({ t1: REPORT_ROW });
  w.flaky.outage(readsRowUnder('_spawnTicketReview'));
  await w.f.m._runTicketLoop(w.f.team, 't1');
  assert.ok(w.flaky.hits.length, 'ENTER: the spawn is owed');
  w.flaky.heal();
  w.f.tstore.save(w.f.team.root, [{ ...w.f.one(), reworkRound: 1 }, T2]);
  await w.tick();
  assert.deepStrictEqual(w.reviews, []);
});

const chainEntry = { team: 'team', ticketId: 't1' };
const rowKey = (w) => `${w.f.team.root}\nt1`;
const queuedBehindBoard = (w) => { w.f.m._oweToBoard(w.f.team, 't1', 'auto-merge', { boardUnread: true }, () => { w.f.m._mergeHeld = [chainEntry]; }); };

for (const [step, times, arrange] of [
  ['nobody works on it', 1, () => {}],
  ['it is on the merge chain', 0, (w) => { w.f.m._mergeHeld = [chainEntry]; }],
  ['it left the chain to wait for a runner', 0, (w) => { w.f.m._mergeAway = new Set([chainEntry]); }],
  ['it waits behind a merge hold', 0, (w) => { w.f.m._mergeTrunkHeld = new Map([['hold', { waiting: new Map([[rowKey(w), {}]]) }]]); }],
  ['it waits for a restart', 0, (w) => { w.f.m._mergeHostHeld = new Map([[rowKey(w), {}]]); }],
  ['it waits for the suite lock', 0, (w) => { w.f.m._mergeLockWaits = new Map([[w.f.team.root, [{ ticketId: 't1' }]]]); }],
  ['only the check of its hold is on the merge chain', 1, (w) => { w.f.m._mergeHeld = [{ ...chainEntry, recheck: true }]; }],
  ['its own turn is owed to the same sweep', 0, queuedBehindBoard],
  ['its own turn is owed to the sweep after', 0, (w) => { const owe = () => w.f.m._oweToBoard(w.f.team, 't1', 'auto-merge', { boardUnread: true }, owe); owe(); }],
]) {
  test(`a3: a waiting merge whose board could not be read at boot is requeued by the next sweep only when _mergeInWork does not find it: ${step}`, async () => {
    const w = sweeping({ repo: mkRepo({ work: [WORK] }), bootTeams: true, t1: { ...ON_ACCEPT, loopStep: undefined, mergeWaiting: 'queued' } });
    const { m } = w.f;
    const queued = [];
    m._requeueMergeAtBoot = (team, t) => { queued.push(t.id); };
    let listed = null;
    const list = m._requeueUnlistedMerges;
    m._requeueUnlistedMerges = (...a) => { listed = list.apply(m, a); return listed; };
    w.flaky.outage(readsIn('_requeueWaitingMerges'));

    await m._requeueWaitingMerges();

    assert.ok(w.flaky.hits.length, 'ENTER: the read of the boot requeue failed');
    assert.deepStrictEqual(queued, []);
    arrange(w);
    w.flaky.heal();
    await w.tick();
    assert.ok(listed, 'ENTER: the sweep listed the waiting rows');
    await listed;
    assert.strictEqual(queued.length, times);
  });
}

test('a3: a merge hold whose ticket could not be read at boot is told to the lead once, by the next sweep, with the state of the ticket', async () => {
  const repo = mkRepo({ work: [WORK] });
  const w = sweeping({ repo, bootTeams: true, t1: { state: 'open', loopStep: undefined } });
  w.f.m._reverifyAtBoot = async () => {};
  const past = require('./lib/merge-hold-fixture').testMergeHold();
  const key = await past.keyFor(repo.dir, 'master');
  assert.strictEqual(past.claim(key, { ticket: 't1', team: 'team', teamRoot: repo.dir, branch: 'tl-1', site: repo.dir, reviewRound: 1 }, 60000).ok, true);
  const told = () => w.f.gated.filter((g) => g.body.startsWith('[ticket t1 MERGE HOLD]')).map((g) => g.body);
  w.flaky.outage(readsRowUnder('_tellStaleHold'));

  await w.f.m._requeueWaitingMerges();

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the notice failed');
  assert.deepStrictEqual(told(), []);
  w.flaky.heal();
  await w.tick();
  await w.tick();
  assert.strictEqual(told().length, 1);
  assert.ok(told()[0].includes('The ticket itself is open and was left as it is.'), told()[0]);
});

test('a3: a failed read in a superseded verify leaves the mark of the newer one', async () => {
  const w = sweeping({ t1: REPORT_ROW });
  const { m, team } = { m: w.f.m, team: w.f.team };
  const gates = [];
  m._reportTreeOf = () => ({});
  m._reportTreeState = () => new Promise((resolve) => { gates.push(resolve); });
  const older = m._runTicketLoop(team, 't1');
  const newer = m._runTicketLoop(team, 't1');
  assert.strictEqual(gates.length, 2, 'ENTER: both loops wait on the work tree');
  w.flaky.outage(readsRowUnder('_runTicketLoop'));

  gates[0]({ ok: true, found: [] });
  await older;

  assert.ok(w.flaky.hits.length, 'ENTER: the older loop met the failed read');
  assert.strictEqual(m._verifyLooped.has(`${team.root}\0t1`), true);
  gates[1]({ ok: true, found: [] });
  await newer;
  assert.strictEqual(m._verifyLooped.has(`${team.root}\0t1`), false);
});

test('a3: the cost of a review whose verdict was owed is not booked again when its seat was retired meanwhile', async () => {
  const w = sweeping();
  w.f.m._queueAutoMerge = () => {};
  const booked = [];
  w.f.m._writeReviewCost = (name) => { booked.push(name); return { ok: true }; };
  const seat = w.f.reviewer();
  w.flaky.outage(readsRowUnder('_handleReviewDone'));
  w.f.m._handleReviewDone(seat, ACCEPT);
  assert.ok(w.flaky.hits.length, 'ENTER: the verdict is owed');
  w.f.persistence.remove(seat.name);
  w.flaky.heal();
  await w.tick();
  assert.deepStrictEqual([w.f.one().verdict, booked], ['ACCEPT', []]);
});

test('item 7: _advanceSeat on a failed read is owed, and the next sweep sends the seat its next ticket once', async () => {
  const w = sweeping();
  w.f.tstore.save(w.f.team.root, [w.f.one(), { ...T2, assignee: 'team-hand', startedAt: 5 }]);
  const sent = [];
  w.f.m._deliverTicketSpec = (team, t) => { sent.push(t.id); return {}; };
  w.flaky.outage(readsIn('_openTicketsFor'));

  assert.strictEqual(w.f.m._advanceSeat(w.f.team, 'team-hand', { id: 't1', startedAt: 1 }), null);

  assert.ok(w.flaky.hits.length, 'ENTER: the read of the seat\'s tickets failed');
  assert.deepStrictEqual(sent, []);
  w.flaky.heal();
  await w.tick();
  await w.tick();
  assert.deepStrictEqual(sent, ['t2']);
});

for (const [step, skip] of [['the reopen check', 0], ['the merge-error check', 1]]) {
  test(`an accept whose close-out cannot read the board tears nothing down and leaves the row unaccepted: ${step}`, async () => {
    const repo = mkRepo({ work: [WORK] });
    git(repo.dir, ['merge', '-q', '--no-ff', '-m', 'Merge t1: the work', 'tl-1']);
    const w = world({ repo, t1: { loopStep: undefined } });
    const before = w.bytes();
    let reads = 0;
    w.flaky.outage((frames) => readsRowUnder('_closeOutMergedTicket')(frames) && reads++ === skip);

    await assert.rejects(leadAccept(w.f), (e) => e.message.startsWith(UNREAD));

    assert.ok(w.flaky.hits.length, 'ENTER: the re-read of the close-out failed');
    assert.strictEqual(w.bytes(), before);
  });
}

const ADVANCE_ROWS = (w) => [w.f.one(), { ...T2, id: 't3', assignee: 'team-hand', startedAt: 5 }];

for (const [step, failing] of [['both reads fail', 2], ['only the first read fails', 1]]) {
  test(`a seat that closes two tickets is sent its next ticket once: ${step}`, async () => {
    const w = sweeping();
    w.f.tstore.save(w.f.team.root, ADVANCE_ROWS(w));
    const sent = [];
    w.f.m._deliverTicketSpec = (team, t) => { sent.push(t.id); return {}; };
    w.flaky.outage(readsIn('_openTicketsFor'));
    ['t1', 't2'].forEach((id, i) => {
      if (i === failing) w.flaky.heal();
      w.f.m._advanceSeat(w.f.team, 'team-hand', { id, startedAt: 1 });
    });

    assert.strictEqual(w.flaky.hits.length, failing, 'ENTER: the reads that were to fail failed');
    assert.deepStrictEqual(sent, failing === 2 ? [] : ['t3']);
    w.flaky.heal();
    await w.tick();
    await w.tick();
    assert.deepStrictEqual(sent, ['t3']);
  });
}

test('a notice owed for a merge hold that ended does not mark the hold that took its place as told', async () => {
  const repo = mkRepo({ work: [WORK] });
  const w = sweeping({ repo, bootTeams: true, t1: { state: 'open', loopStep: undefined } });
  w.f.m._reverifyAtBoot = async () => {};
  const { testMergeHold } = require('./lib/merge-hold-fixture');
  const START = 1700000000000;
  const holds = [START, START + 5000].map((at) => testMergeHold({ now: () => at }));
  const key = await holds[0].keyFor(repo.dir, 'master');
  const claim = (i) => holds[i].claim(key, { ticket: 't1', team: 'team', teamRoot: repo.dir, branch: 'tl-1', site: repo.dir, reviewRound: 1 }, 60000).ok;
  assert.strictEqual(claim(0), true);
  w.flaky.outage(readsRowUnder('_tellStaleHold'));
  await w.f.m._requeueWaitingMerges();
  const first = holds[0].read(key);
  assert.ok(w.flaky.hits.length && first.cause.untold, 'ENTER: the notice of the first hold is owed');

  assert.strictEqual(holds[0].release(key, 'override').ok, true);
  assert.strictEqual(claim(1), true);
  assert.strictEqual(holds[1].update(key, (r) => ({ ...r, state: 'unverified', cause: first.cause })).ok, true);
  w.flaky.heal();
  w.f.m._runBoardOwed();
  await w.idle();

  const now = holds[1].read(key);
  assert.deepStrictEqual([now.since, now.cause.untold], [START + 5000, true]);
  assert.deepStrictEqual(w.f.gated.filter((g) => g.body.startsWith('[ticket t1 MERGE HOLD]')), []);
});

test('a verify leaves no run entry behind, and an older run leaves the entry of the newer one', async () => {
  const w = sweeping({ t1: REPORT_ROW });
  const { m, team } = w.f;
  const gates = [];
  m._reportTreeOf = () => ({});
  m._reportTreeState = () => new Promise((resolve) => { gates.push(resolve); });
  const older = m._runTicketLoop(team, 't1');
  const newer = m._runTicketLoop(team, 't1');
  assert.strictEqual(gates.length, 2, 'ENTER: both loops wait on the work tree');
  const key = `${team.root}\0t1`;
  const entry = m._verifyRuns.get(key);
  assert.ok(entry, 'ENTER: the newer run has an entry');

  gates[0]({ ok: true, found: [] });
  await older;
  assert.strictEqual(m._verifyRuns.get(key), entry);

  gates[1]({ ok: true, found: [] });
  await newer;
  assert.strictEqual(m._verifyRuns.size, 0);
});

test('an older verify that fails its read after the newer one ended leaves the mark of the ticket', async () => {
  const w = sweeping({ t1: REPORT_ROW });
  const { m, team } = w.f;
  const gates = [];
  m._reportTreeOf = () => ({});
  m._reportTreeState = () => new Promise((resolve) => { gates.push(resolve); });
  const older = m._runTicketLoop(team, 't1');
  const newer = m._runTicketLoop(team, 't1');
  assert.strictEqual(gates.length, 2, 'ENTER: both loops wait on the work tree');
  gates[1]({ ok: true, found: [] });
  await newer;
  const key = `${team.root}\0t1`;
  assert.deepStrictEqual([m._verifyRuns.size, m._verifyLooped.has(key)], [0, true], 'ENTER: the newer run ended');
  w.flaky.outage(readsRowUnder('_runTicketLoop'));

  gates[0]({ ok: true, found: [] });
  await older;

  assert.ok(w.flaky.hits.length, 'ENTER: the older run met the failed read');
  assert.strictEqual(m._verifyLooped.has(key), true);
});
