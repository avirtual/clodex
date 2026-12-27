'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkRepo, mkMerge, landingFixture, leadAccept, ACCEPT } = require('./lib/ticket-auto-merge-fixture');
const { boardMethods, boardSavers } = require('./lib/ticket-board-savers');

const ROOT = path.join(__dirname, '..');
const UNREAD = 'the board could not be read; nothing was changed (EMFILE on ';

function flakyFs() {
  const hits = [];
  let armed = null;
  const readFileSync = (file, ...rest) => {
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
  return { fs: { ...fs, readFileSync }, hits, failOnceIn: (method) => { armed = method; hits.length = 0; } };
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
  assert.strictEqual(w.f.one('t2').worktree, undefined);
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
  '_stampMerged', '_stampOwnVerify', '_stampRoundFile', '_stampRunnerPid', '_stampSpecDelivered', '_stampSuiteAfterAccept', '_stampSuiteProvenance',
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
