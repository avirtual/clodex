'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkPark } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { createTeamManifest } = require('../team-manifest');
const { createLocalPorts } = require('../operator-assistant-ports');
const { parseWithRegistry } = require('../intent-registry');
const ticketsMod = require('../tickets-store');
const ps = require('../pending-store');
const loop = require('./helpers/ticket-loop-verify-fixture');
const { commitOnBranch } = require('./lib/ticket-auto-merge-fixture');

const MIN = 60 * 1000;
const FIVE_FIXES = ['one', 'two', 'three', 'four', 'five'].map((w) => `- **${w} is wrong** — in file-${w}.js`).join('\n');

function mkLoop({ ticket = {}, team: teamOver = {}, roles = {}, leadType = 'claude', on = null, realGate = false } = {}) {
  const home = on ? on.home : mkTmpRoot('clodex-done-ride-');
  const root = path.join(home, 'proj');
  fs.mkdirSync(root, { recursive: true });
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const team = {
    name: 'team', root, lead: 'lead', watchdogMs: null, mergeLane: 'review-first',
    file: path.join(home, 'teams', 'team', 'team.json'),
    roles: {
      lead: { instantiate: 'session', brief: 'the lead' }, hand: { instantiate: 'session', brief: 'the hand' },
      reviewer: { instantiate: 'subagent', brief: 'the reviewer' }, ...roles,
    },
    ...teamOver,
  };
  const gated = [];
  const infos = [];
  const spills = [];
  const PENDING_DIR = on ? on.PENDING_DIR : mkTmpRoot('clodex-done-ride-pend-');
  const { m } = mkPark({
    REGISTRY_DIR: home, PENDING_DIR, fs, path,
    pathFor: require('../clodex-paths').pathFor,
    gitWorktree: require('../git-worktree'),
    resolveTeam: (cwd) => (cwd && cwd.startsWith(root) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(root) ? root : null),
    listTeams: () => ['team'],
    loadManifest: () => team,
    oldestActiveParkTs: ps.oldestActiveParkTs,
    oldestDueRide: ps.oldestDueRide,
    hasParkedRide: ps.hasParkedRide,
    getPeerManager: () => null,
    shouldHoldDm: require('../proxy-util').shouldHoldDm,
    MSG_SPILL_THRESHOLD: 3072,
    spillToFile: (from, body, to) => { spills.push({ from, body, to }); return `/spill/${to}-${spills.length}.md`; },
    log: { info: (_c, msg) => infos.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
  });
  if (!realGate) {
    m._gatedDeliver = (target, sender, body, urgent, tag) => { gated.push({ target, sender, body, urgent, tag }); return { queued: true }; };
  }
  const injected = [];
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out) injected.push({ to: s.name, text: out });
  };
  m._sendToSession = () => {};
  m._teamLiveSeatNames = () => ['lead', 'team-hand'];
  const seat = (name, type) => m.sessions.set(name, { name, type, agentType: type, cwd: root, pty: { pid: 1 }, activityState: 'idle' });
  seat('lead', leadType);
  seat('team-hand', 'claude');
  const loops = [];
  m._runTicketLoop = (_t, id) => { loops.push(id); };
  if (!on) {
    tstore.save(root, [{
      id: 't1', state: 'open', spec: 'build the widget', assignee: 'team-hand', role: 'hand',
      openedAt: Date.now(), startedAt: Date.now(), lastActivityAt: Date.now(),
      worktree: { path: path.join(root, 'wt'), branch: 't1-build-the-widget', baseSha: 'deadbeef' },
      ...ticket,
    }]);
  }
  const lead = m.sessions.get('lead');
  const files = () => { try { return fs.readdirSync(path.join(PENDING_DIR, 'lead')).filter((f) => f.endsWith('.json')).sort(); } catch { return []; } };
  return {
    m, home, root, team, lead, gated, infos, injected, spills, loops, PENDING_DIR, files,
    one: () => tstore.load(root).find((t) => t.id === 't1'),
    say: (line, who = 'team-hand') => m._handleTask(m.sessions.get(who), parseWithRegistry(line)),
    drain: () => ps.drainPending(PENDING_DIR, 'lead', ps.claimTag('hook')),
    done: () => tstore.load(root).find((t) => t.id === 't1').events.filter((e) => e.kind === 'done').map((e) => e.delivery),
    verdict: () => m._notifyLeadOfVerdict(lead, 'lead', 't1',
      { verdict: 'REWORK', mustFix: FIVE_FIXES, mustFixHeader: true, reviewRound: 1 },
      'VERDICT: REWORK', { ok: true, path: '/tmp/verdict.md' }, { ok: true, seat: 'team-hand', round: 1 }),
    quietSweep: () => { for (const k of ['_sweepTeamTickets', '_reconcileTickets', '_resumeOrphanedVerify', '_startCapParked', '_archivePassFor']) m[k] = () => Promise.resolve(); },
  };
}

const REPORT_TEXT = '[ticket t1 done] shipped it';

test('review-first: the done report rides under the hand\'s name, wakes nobody, and the ticket closes and goes to the loop', () => {
  const f = mkLoop();
  f.say('[agent:task done t1] shipped it');
  assert.deepStrictEqual([f.gated, f.injected], [[], []]);
  assert.strictEqual(f.files().length, 1);
  assert.ok(f.files()[0].endsWith('.passive.json'), f.files()[0]);
  assert.ok(f.infos.includes('notice-ride lead t1 done'), f.infos.join('\n'));
  const row = f.one();
  assert.deepStrictEqual([row.state, row.loopStep, row.report, f.loops, f.done()], ['done', 'verify', 'shipped it', ['t1'], ['ride']]);
  f.m._drainPendingAtIdle(f.lead);
  assert.deepStrictEqual(f.injected, [], 'a ride never earns a turn at the idle edge');
  const texts = f.drain();
  assert.strictEqual(texts.length, 1);
  assert.ok(texts[0].startsWith(`[agent:from team-hand] ${REPORT_TEXT}`), texts[0]);
});

for (const [name, opts] of [
  ['lane post', { team: { mergeLane: 'post' } }],
  ['no lane set', { team: { mergeLane: undefined } }],
  ['lane candidate', { team: { mergeLane: 'candidate' } }],
  ['a staging ticket', { ticket: { staging: 'staging' } }],
  ['a ticket with no branch on record', { ticket: { worktree: null } }],
  ['a ticket with no base sha on record', { ticket: { worktree: { path: '/x', branch: 't1-x' } } }],
  ['a team with no reviewer role', { roles: { reviewer: undefined } }],
  ['a report ticket on a team with no reviewer role', { ticket: { done: 'report' }, roles: { reviewer: undefined } }],
  ['a lead that cannot ride', { leadType: 'codex' }],
  ['doneReport wake', { team: { doneReport: 'wake' } }],
  ['a report ticket under doneReport wake', { ticket: { done: 'report' }, team: { doneReport: 'wake' } }],
]) {
  test(`today's delivery, a wake: ${name}`, () => {
    const f = mkLoop(opts);
    f.say('[agent:task done t1] shipped it');
    assert.deepStrictEqual(f.gated, [{ target: 'lead', sender: 'team-hand', body: '[ticket t1 done] shipped it', urgent: false, tag: '[ticket t1 done]' }]);
    assert.deepStrictEqual([f.files(), f.done(), f.one().state], [[], ['wake'], 'done']);
  });
}

test('today\'s delivery, a wake: a re-verify', () => {
  const f = mkLoop({ ticket: { state: 'done', loopStep: 'verify', closedAt: 2, closedBy: 'team-hand', verifyHold: { step: 'verify: diff', recovery: 'hand' } } });
  f.say('[agent:task done t1] fixed the tree');
  assert.deepStrictEqual(f.gated, [{ target: 'lead', sender: 'team-hand', body: '[ticket t1 re-verifying] fixed the tree', urgent: false, tag: '[ticket t1 re-verifying]' }]);
  assert.deepStrictEqual([f.files(), f.loops], [[], ['t1']]);
});

test('today\'s delivery, a wake: a remote seat\'s done', () => {
  const f = mkLoop({ ticket: { assignee: 'far@laptop' } });
  const r = f.m._remoteTaskDone({ senderTag: 'far@laptop', origin: 'laptop', ticketId: 't1', report: 'shipped it' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(f.gated, [{ target: 'lead', sender: 'far@laptop', body: '[ticket t1 done] shipped it', urgent: false, tag: '[ticket t1 done]' }]);
  assert.deepStrictEqual([f.files(), f.done()], [[], ['wake']]);
});

for (const [lane, mergeLane] of [['post', 'post'], ['candidate', 'candidate'], ['review-first', 'review-first']]) {
  test(`a done:report ticket rides in lane ${lane}, with no branch on record`, () => {
    const f = mkLoop({ ticket: { done: 'report', worktree: null }, team: { mergeLane } });
    f.say('[agent:task done t1] shipped it');
    assert.deepStrictEqual([f.gated, f.files().length, f.done(), f.loops], [[], 1, ['ride'], ['t1']]);
  });
}

test('a lead that closes a ticket itself is sent nothing, and its event names no delivery', () => {
  const f = mkLoop();
  f.say('[agent:task done t1] closed for it', 'lead');
  assert.deepStrictEqual([f.gated, f.files(), f.done(), f.one().state], [[], [], [undefined], 'done']);
});

test('`now` wakes with today\'s text and writes no park', () => {
  const f = mkLoop();
  f.say('[agent:task done t1 now] shipped it');
  assert.deepStrictEqual(f.gated, [{ target: 'lead', sender: 'team-hand', body: REPORT_TEXT, urgent: false, tag: '[ticket t1 done]' }]);
  assert.deepStrictEqual([f.files(), f.done(), f.one().state], [[], ['wake'], 'done']);
});

test('a 6000-byte report arrives as the same string as a wake: spilled alone and whole, under the hand\'s name', () => {
  const report = `${'x'.repeat(5990)}THE-END-OF`;
  assert.strictEqual(Buffer.byteLength(report), 6000);
  const ride = mkLoop({ realGate: true });
  ride.say(`[agent:task done t1] ${report}`);
  const rode = ride.drain();
  const wake = mkLoop({ realGate: true });
  wake.say(`[agent:task done t1 now] ${report}`);
  const woke = wake.injected.filter((x) => x.to === 'lead').map((x) => x.text);
  assert.strictEqual(woke.length, 1, 'ENTER: the wake reached the lead');
  assert.deepStrictEqual(rode, woke);
  assert.match(rode[0], /^\[agent:from team-hand\] \[ticket t1 done\] Message \(6017 bytes\) attached: @\/spill\/lead-1\.md/);
  assert.deepStrictEqual(ride.spills, [{ from: 'team-hand', body: `[ticket t1 done] ${report}`, to: 'lead' }]);
  assert.deepStrictEqual(wake.spills, ride.spills);
});

test('done then a verdict: two passive parks, report first, one drain carries both, each with its own head; the verdict is byte-identical to one alone', () => {
  const alone = mkLoop();
  alone.verdict();
  const [only] = alone.drain();
  const f = mkLoop();
  f.say('[agent:task done t1] shipped it');
  f.verdict();
  assert.strictEqual(f.files().length, 2);
  assert.ok(f.files().every((n) => n.endsWith('.passive.json')), f.files().join(' '));
  assert.deepStrictEqual(f.gated, []);
  const texts = f.drain();
  assert.strictEqual(texts.length, 2);
  assert.ok(texts[0].startsWith(`[agent:from team-hand] ${REPORT_TEXT}`), texts[0]);
  assert.ok(texts[1].startsWith('[agent:from ticket-loop] [ticket t1 REWORK]'), texts[1]);
  assert.strictEqual(texts[1], only);
  for (const w of ['one', 'two', 'three', 'four', 'five']) assert.ok(only.includes(`${w} is wrong`), `ENTER: ${w} in ${only}`);
  assert.deepStrictEqual(f.files(), []);
});

test('a report parked at done outlives a restart, and the sweep of the next manager flushes it at its due time', () => {
  const before = mkLoop();
  before.say('[agent:task done t1] shipped it');
  const f = mkLoop({ on: before });
  assert.strictEqual(f.files().length, 1);
  f.quietSweep();
  const { due } = JSON.parse(fs.readFileSync(path.join(f.PENDING_DIR, 'lead', f.files()[0]), 'utf8'));
  assert.ok(Math.abs(due - (Date.now() + 30 * MIN)) < MIN, `due in ${due - Date.now()} ms`);
  f.m._sweepTickets(due - 1);
  assert.deepStrictEqual([f.injected, f.files().length], [[], 1]);
  f.m._sweepTickets(due);
  assert.strictEqual(f.injected.length, 1);
  assert.strictEqual(f.injected[0].to, 'lead');
  assert.ok(f.injected[0].text.startsWith(`[agent:from team-hand] ${REPORT_TEXT}`), f.injected[0].text);
  assert.deepStrictEqual(f.files(), []);
});

test('an unreachable lead refuses a report that would ride: today\'s text, the ticket stays open, no park', () => {
  const f = mkLoop({ realGate: true });
  f.m.sessions.delete('lead');
  f.say('[agent:task done t1] shipped it');
  assert.deepStrictEqual(f.injected.map((x) => x.to), ['team-hand']);
  assert.match(f.injected[0].text, /^\[agent:task\] error: no such agent "lead" — report NOT delivered, ticket kept open; re-fire \[agent:task done t1\] once lead is reachable — your task done body \(10 bytes\) is saved/);
  assert.deepStrictEqual([f.one().state, f.one().report, f.files(), f.loops], ['open', undefined, [], []]);
});

for (const [line, word] of [
  ['[agent:task done t1 soon] shipped it', 'soon'],
  ['[agent:task done t1 now please] shipped it', 'please'],
  ['[agent:task done t1@laptop soon] shipped it', 'soon'],
  ['[agent:task done t1 NOW] shipped it', 'NOW'],
]) {
  test(`${line.split(']')[0]}] is refused, naming the word: nothing is delivered, the ticket stays open, the report is spilled`, () => {
    const f = mkLoop();
    const wired = [];
    f.m._sendToFederatedTarget = (...a) => { wired.push(a); return { queued: true }; };
    f.say(line);
    assert.deepStrictEqual(f.injected.map((x) => x.to), ['team-hand']);
    assert.ok(f.injected[0].text.startsWith(`[agent:task] error: done does not take the word "${word}" — after the ticket id only \`now\` is accepted (deliver the report to the lead at once); ticket kept open, report NOT delivered`), f.injected[0].text);
    assert.deepStrictEqual(f.spills, [{ from: 'task done (rejected)', body: 'shipped it', to: 'team-hand' }]);
    assert.deepStrictEqual([f.gated, f.files(), wired, f.loops, f.one().state], [[], [], [], [], 'open']);
  });
}

test('`task done t1@laptop now` is relayed to the remote board, with no error reply', () => {
  const f = mkLoop();
  const wired = [];
  f.m._sendToFederatedTarget = (...a) => { wired.push(a); return { queued: true }; };
  f.say('[agent:task done t1@laptop now] shipped it');
  assert.strictEqual(wired.length, 1);
  assert.deepStrictEqual(wired[0].map((x) => x && x.task).filter(Boolean), [{ kind: 'done', id: 't1' }]);
  assert.deepStrictEqual(f.injected.filter((x) => /error/.test(x.text)), []);
});

const accept = (f) => f.m._notifyLeadOfVerdict(f.lead, 'lead', 't1', { verdict: 'ACCEPT', mustFix: null, reviewRound: 1 },
  'VERDICT: ACCEPT', { ok: true, path: '/tmp/verdict.md' }, null);

test('a report ticket whose done rode: the ACCEPT is one gated delivery, and the report\'s park is still there for that turn', () => {
  const f = mkLoop({ ticket: { done: 'report' } });
  f.say('[agent:task done t1] shipped it');
  assert.deepStrictEqual([f.gated, f.done()], [[], ['ride']]);
  accept(f);
  assert.deepStrictEqual(f.gated.map((g) => [g.target, g.sender, g.tag]), [['lead', 'ticket-loop', '[ticket t1 ACCEPT]']]);
  assert.strictEqual(f.files().length, 1);
  const texts = f.drain();
  assert.strictEqual(texts.length, 1);
  assert.ok(texts[0].includes(REPORT_TEXT), texts[0]);
});

for (const [name, opts, line] of [
  ['doneReport wake', { ticket: { done: 'report' }, team: { doneReport: 'wake' } }, '[agent:task done t1] shipped it'],
  ['closed with `now`', { ticket: { done: 'report' } }, '[agent:task done t1 now] shipped it'],
]) {
  test(`a report ticket whose done woke (${name}): the ACCEPT rides`, () => {
    const f = mkLoop(opts);
    f.say(line);
    assert.deepStrictEqual([f.gated.length, f.done()], [1, ['wake']]);
    accept(f);
    assert.deepStrictEqual([f.gated.length, f.files().length], [1, 1]);
    assert.ok(f.drain()[0].includes('[ticket t1 ACCEPT]'));
  });
}

test('a report ticket whose done rode: a dispatched REWORK still rides', () => {
  const f = mkLoop({ ticket: { done: 'report' } });
  f.say('[agent:task done t1] shipped it');
  f.verdict();
  assert.deepStrictEqual([f.gated, f.files().length], [[], 2]);
});

const EARLY_ROW = 'delivering 1 waiting notice early — a ticket was held again';

for (const [name, parked, flushed, left] of [
  ['this ticket\'s done ride', [['t', 'done']], 1, 0],
  ['only another ticket\'s done ride', [['tl-other', 'done']], 0, 1],
  ['another ticket\'s ACCEPT ride parked first, then this ticket\'s done ride', [['tl-other', 'ACCEPT'], ['t', 'done']], 2, 0],
  ['this ticket\'s ACCEPT and REWORK rides, no done ride', [['t', 'ACCEPT'], ['t', 'REWORK']], 0, 2],
]) {
  test(`held again on the same conflict, parked: ${name}: ${flushed} early flush, ${left} left parked`, async () => {
    const repo = loop.mkRepo();
    const tip = commitOnBranch(repo.dir, 'tl-1', 'base.txt', 'the branch version\n');
    const target = commitOnBranch(repo.dir, 'master', 'base.txt', 'the master version\n');
    const used = { at: 1766600000000, where: 'merge', target: 'f'.repeat(40), tip: 'e'.repeat(40), base: repo.baseSha, paths: ['base.txt'] };
    const f = loop.mkLoop({ repo, suite: 'flaky', extraDeps: { parkDelivery: ps.parkDelivery, oldestDueRide: ps.oldestDueRide, hasParkedRide: ps.hasParkedRide, oldestActiveParkTs: ps.oldestActiveParkTs } });
    const id = f.one().id;
    f.tstore.save(f.team.root, [{
      ...f.one(), state: 'done', loopStep: 'verify', report: 'shipped it', reportedBy: 'team-hand', conflictReturn: used,
      conflictHeld: { target, tip, at: 1766600000000 }, events: [{ at: 1766600000000, kind: 'done', by: 'team-hand', delivery: 'ride' }],
    }]);
    f.seat('lead');
    const pending = path.join(f.home, 'pending');
    const passive = () => { try { return fs.readdirSync(path.join(pending, 'lead')).filter((n) => n.endsWith('.passive.json')).length; } catch { return 0; } };
    for (const [ticket, kind] of parked) {
      const ride = f.m._deliverRide('lead', 'team-hand', kind === 'done' ? REPORT_TEXT : 'the other notice', { tag: `[ticket ${ticket} ${kind}]`, ticket: ticket === 't' ? id : ticket, kind });
      assert.strictEqual(ride.ride, true, 'ENTER: the notice is parked as a ride');
    }
    assert.strictEqual(f.m._hasParkedRide('lead', id, 'done'), flushed > 0);
    await f.m._runTicketLoop(f.team, id);
    await new Promise((r) => setImmediate(r));
    assert.ok(f.broadcasts.some((b) => /held again, not escalated twice/.test(b.msg && b.msg.body)), 'ENTER: the repeat-hold branch ran');
    const rows = f.broadcasts.map((b) => b.msg).filter((msg) => msg && /^ride-/.test(msg.kind));
    assert.deepStrictEqual(rows.map((msg) => [msg.kind, msg.to, msg.body]), flushed ? [['ride-early', 'lead', EARLY_ROW.replace('1 waiting notice', flushed === 1 ? '1 waiting notice' : `${flushed} waiting notices`)]] : []);
    const lines = f.logs.map((l) => String(l.msg || l)).filter((l) => l.includes('notice-ride-'));
    assert.strictEqual(lines.length, flushed ? 1 : 0, lines.join('\n'));
    if (flushed) assert.match(lines[0], new RegExp(`notice-ride-early lead ${id} age=\\d+$`));
    assert.deepStrictEqual([f.injected.filter((t) => t.includes(REPORT_TEXT)).length, f.injected.length, passive(), f.esc().length], [flushed ? 1 : 0, flushed ? 1 : 0, left, 0]);
  });
}

test('parseTask done: `now` is a key only when the word is there, and another word is carried for the refusal', () => {
  const base = { type: 'task', sub: 'done', id: 't1', who: null, board: null, body: 'r' };
  assert.deepStrictEqual(parseWithRegistry('[agent:task done t1] r'), base);
  assert.deepStrictEqual(parseWithRegistry('[agent:task done t1 now] r'), { ...base, now: true });
  assert.deepStrictEqual(parseWithRegistry('[agent:task done t1@board now] r'), { ...base, board: 'board', now: true });
  assert.deepStrictEqual(parseWithRegistry('[agent:task done t1 soon] r'), { ...base, extra: 'soon' });
  assert.deepStrictEqual(parseWithRegistry('[agent:task done t1@board soon] r'), { ...base, board: 'board', extra: 'soon' });
});

test('team.json doneReport: ride and wake are carried, null is absent, a bad value is dropped and reported', () => {
  const home = mkTmpRoot('clodex-done-ride-manifest-');
  const dir = path.join(home, 'teams', 'shop');
  fs.mkdirSync(dir, { recursive: true });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const load = (extra) => {
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({ root: '/r', lead: 'boss', roles: { lead: { prompt: 'clodex-team-lead' } }, ...extra }));
    const team = tm.loadManifest('shop');
    return [team.doneReport, 'doneReport' in team, team.droppedFields];
  };
  assert.deepStrictEqual(load({}), [undefined, false, []]);
  assert.deepStrictEqual(load({ doneReport: null }), [undefined, false, []]);
  assert.deepStrictEqual(load({ doneReport: 'ride' }), ['ride', true, []]);
  assert.deepStrictEqual(load({ doneReport: 'wake' }), ['wake', true, []]);
  const real = console.warn;
  const warns = [];
  console.warn = (m) => warns.push(m);
  try {
    assert.deepStrictEqual(load({ doneReport: 'Wake' }), [undefined, false, [{ role: null, field: 'doneReport', status: 'invalid', remedy: null }]]);
    load({ doneReport: 'Wake' });
  } finally { console.warn = real; }
  assert.strictEqual(warns.length, 1);
  assert.match(warns[0], /doneReport is invalid and ignored; a done report rides — it must be ride or wake/);
});

test('the Assistant\'s view of a seat labels a report closed with `now` as a report', async () => {
  const ports = createLocalPorts({
    ticketsStore: { read: () => [], withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex',
    sessions: () => [{ name: 'hand', team: 'clodex', activityTs: 1 }],
    transcriptPath: (s) => `/t/${s}`,
    tailMessages: () => ({ ok: true, messages: [{ role: 'assistant', text: '[agent:task done t1 now] a blocker', seq: 1, ts: '2026-12-18T22:45:00.000Z', interim: false }] }),
    fs: {}, path, now: () => 1,
  });
  const { rows } = await ports.seatOutput({ seat: 'hand', limit: 20, times: true, speakers: true });
  assert.deepStrictEqual(rows, ['#1 [this seat sent its report closing ticket t1] a blocker']);
});

test('review-first through the real loop: done reaches a reviewer and the report rode before it', async () => {
  const c = candidateFixture(['green'], { lane: 'review-first', ticketOver: { state: 'open', loopStep: undefined, report: undefined, rounds: [], events: [] } });
  const { f, repo } = c;
  fs.mkdirSync(path.join(repo.dir, 'wt'), { recursive: true });
  const rides = [];
  f.m._deliverRide = (target, sender, body, opts) => { rides.push({ target, sender, body, opts, reviewers: f.created.length }); return { ride: true, due: 1 }; };
  f.m._taskDone(f.m.sessions.get('team-hand'), f.team, parseWithRegistry('[agent:task done t1] shipped it'), () => {});
  for (let i = 0; i < 1e6 && !(f.created.length && !f.one().verifyPhase); i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(f.created.map((s) => s.name), ['team-reviewer-1-r1']);
  assert.deepStrictEqual(rides, [{ target: 'lead', sender: 'team-hand', body: REPORT_TEXT, opts: { tag: '[ticket t1 done]', ticket: 't1', kind: 'done' }, reviewers: 0 }]);
  assert.deepStrictEqual(f.gated.filter((g) => g.target === 'lead'), []);
  assert.deepStrictEqual(f.one().events.filter((e) => e.kind === 'done').map((e) => e.delivery), ['ride']);
});
