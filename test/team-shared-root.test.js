'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createTeamManifest, ROSTER_FILE } = require('../team-manifest');
const { createTicketsStore } = require('../tickets-store');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { mkPark } = require('./lib/session-fixtures');
const { testMergeHold } = require('./lib/merge-hold-fixture');

const ROLES = { lead: { brief: 'lead' }, hand: { brief: 'hand', dispatch: 'spawn' }, scout: { brief: 'scout' } };

function mkHome(t) {
  const home = mkTmpRoot('clodex-shared-');
  const root = mkTmpRoot('clodex-shared-root-');
  t.after(() => { for (const d of [home, root]) fs.rmSync(d, { recursive: true, force: true }); });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const records = new Map();
  const live = new Set();
  tm.setSeatLookup({ record: (n) => records.get(n) || null, live: (n) => live.has(n) });
  const store = createTicketsStore({ fs, clodexHome: home });
  const writeTeam = (name, lead) => {
    fs.mkdirSync(path.join(home, 'teams', name), { recursive: true });
    fs.writeFileSync(path.join(home, 'teams', name, 'team.json'), JSON.stringify({ version: 3, lead, root, roles: ROLES }));
  };
  const writeRoster = (name, seats) => {
    fs.writeFileSync(path.join(home, 'teams', name, ROSTER_FILE),
      JSON.stringify({ version: 1, seats: seats.map(([seat, role]) => ({ seat, role, gen: 1, since: 1, by: 'test' })) }));
  };
  return { tm, home, root, records, live, store, writeTeam, writeRoster };
}

function mkShared(t, { teams = ['a', 'b'], deps = {} } = {}) {
  const h = mkHome(t);
  for (const n of teams) h.writeTeam(n, `${n}-lead`);
  const persistence = {
    list: () => [...h.records.values()],
    get: (n) => h.records.get(n) || null,
    upsert: (e) => h.records.set(e.name, { ...(h.records.get(e.name) || {}), ...e }),
  };
  const { m, injected } = mkPark({
    fs, path, os: tmpHomeOs(), REGISTRY_DIR: h.home, teamsDir: path.join(h.home, 'teams'),
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/, DEFAULT_WORKSPACE_ID: 'default', ensureDir: () => {},
    getPersistence: () => persistence,
    resolveTeam: h.tm.resolveTeam, teamOf: h.tm.teamOf, teamsOfCwd: h.tm.teamsOfCwd,
    bindSeat: h.tm.bindSeat, unbindSeat: h.tm.unbindSeat, rosterOf: h.tm.rosterOf,
    loadManifest: h.tm.loadManifest, listTeams: h.tm.listTeams, teamOfSeat: h.tm.teamOfSeat, ...deps,
  });
  m._sendToSession = () => {};
  const acks = [];
  m._taskAck = (_s, line) => acks.push(line);
  const seat = (name, rec = {}) => {
    h.records.set(name, { name, cwd: h.root, createdAt: 1, ...rec });
    const s = { name, type: 'claude', agentType: 'claude', cwd: h.root, activityState: 'idle', workspaceId: 'default' };
    m.sessions.set(name, s);
    h.live.add(name);
    return s;
  };
  return { h, m, injected, acks, seat };
}

const row = (id, team, extra = {}) => ({
  id, title: `${id} title`, spec: `${id} spec`, assignee: 'hand', opener: 'x', state: 'open',
  openedAt: 1, closedAt: null, lastActivityAt: 1, nudgedAt: null, startedAt: null,
  ...(team ? { team } : {}), ...extra,
});

test('a second createTeam on an owned root is refused without shareRoot, and the refusal names share-root:yes', (t) => {
  const h = mkHome(t);
  h.tm.createTeam({ name: 'a', root: h.root, lead: 'a-lead' });
  assert.throws(() => h.tm.createTeam({ name: 'b', root: h.root, lead: 'b-lead' }),
    { message: `team "a" already owns root ${h.root} — add share-root:yes to share it` });
  assert.ok(!fs.existsSync(path.join(h.home, 'teams', 'b', 'team.json')));
});

test('createTeam with shareRoot: true shares the root and records sharedRoot on the manifest', (t) => {
  const h = mkHome(t);
  h.tm.createTeam({ name: 'a', root: h.root, lead: 'a-lead' });
  const b = h.tm.createTeam({ name: 'b', root: h.root, lead: 'b-lead', shareRoot: true });
  assert.strictEqual(b.sharedRoot, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h.home, 'teams', 'b', 'team.json'), 'utf-8')).sharedRoot, true);
  assert.strictEqual(h.tm.loadManifest('a').sharedRoot, false);
  assert.deepStrictEqual(h.tm.teamsOfCwd(h.root), ['a', 'b']);
});

test('sharing is refused while the board holds rows without a team, naming the count and the owner', (t) => {
  const h = mkHome(t);
  h.tm.createTeam({ name: 'a', root: h.root, lead: 'a-lead' });
  h.store.save(h.root, [row('t1', null), row('t2', 'a'), row('t3', null)]);
  assert.throws(() => h.tm.createTeam({ name: 'b', root: h.root, lead: 'b-lead', shareRoot: true }),
    { message: `team "a" owns root ${h.root} and its board holds 2 ticket row(s) without a team — the root cannot be shared until team a's board reconciles and stamps them` });
});

test('sharing is refused while an unstamped row sits only in the archive', (t) => {
  const h = mkHome(t);
  h.tm.createTeam({ name: 'a', root: h.root, lead: 'a-lead' });
  h.store.save(h.root, [row('t2', 'a')]);
  h.store.appendArchive(h.root, [row('t50', null)]);
  assert.throws(() => h.tm.createTeam({ name: 'b', root: h.root, lead: 'b-lead', shareRoot: true }),
    { message: `team "a" owns root ${h.root} and its board holds 1 ticket row(s) without a team — the root cannot be shared until team a's board reconciles and stamps them` });
});

test('_reconcileTickets stamps legacy rows only while the team is alone on its root', (t) => {
  const { h, m } = mkShared(t, { teams: ['a'] });
  h.store.save(h.root, [row('t1', null), row('t2', 'a')]);
  m._reconcileTickets(h.tm.loadManifest('a'));
  assert.deepStrictEqual(h.store.load(h.root).map((r) => [r.id, r.team]), [['t1', 'a'], ['t2', 'a']]);

  h.writeTeam('b', 'b-lead');
  h.store.save(h.root, [row('t1', null), row('t2', 'a')]);
  m._reconcileTickets(h.tm.loadManifest('a'));
  const after = h.store.load(h.root);
  assert.strictEqual(after.find((r) => r.id === 't2').team, 'a', 'ENTER: the stamped row survives');
  assert.ok(!('team' in after.find((r) => r.id === 't1')), 'a two-team root leaves the legacy row untouched');
});

test('task add writes the team on the new row', (t) => {
  const { h, m, seat } = mkShared(t);
  const lead = seat('a-lead');
  m._handleTask(lead, { type: 'task', sub: 'add', who: null, park: true, body: 'Do the thing' });
  const rows = h.store.load(h.root);
  assert.deepStrictEqual(rows.map((r) => [r.id, r.team]), [['t1', 'a']]);
});

test('a lead\'s mutating verbs on the other team\'s row are refused naming that team\'s lead; so is a hand\'s done', (t) => {
  const { h, m, injected, seat } = mkShared(t);
  h.writeRoster('b', [['b-hand-1', 'hand']]);
  h.store.save(h.root, [row('t1', 'a'), row('t2', 'b')]);
  const leadA = seat('a-lead');
  const handB = seat('b-hand-1');
  m._handleTask(leadA, { type: 'task', sub: 'start', id: 't2' });
  m._handleTask(leadA, { type: 'task', sub: 'assign', id: 't2', who: 'hand' });
  m._handleTask(leadA, { type: 'task', sub: 'cancel', id: 't2', body: '' });
  m._handleTask(handB, { type: 'task', sub: 'done', id: 't1', body: 'did it' });
  assert.deepStrictEqual(injected.slice(0, 3), [
    '[agent:task] error: t2 belongs to team b — its lead (b-lead) dispatches it',
    '[agent:task] error: t2 belongs to team b — its lead (b-lead) dispatches it',
    '[agent:task] error: t2 belongs to team b — its lead (b-lead) dispatches it',
  ]);
  assert.match(injected[3], /^\[agent:task\] error: t1 belongs to team a — its lead \(a-lead\) dispatches it/);
  assert.deepStrictEqual(h.store.load(h.root).map((r) => [r.id, r.state]), [['t1', 'open'], ['t2', 'open']]);
});

test('task list from team a lists only a\'s rows and ends with the other team\'s count', (t) => {
  const { h, m, injected, seat } = mkShared(t);
  h.store.save(h.root, [row('t1', 'a'), row('t2', 'b'), row('t3', 'a')]);
  m._handleTask(seat('a-lead'), { type: 'task', sub: 'list' });
  const lines = injected[0].split('\n');
  assert.strictEqual(lines[0], '[agent:task] tickets on a:');
  assert.deepStrictEqual(lines.slice(1, -1).map((l) => l.split(' ')[0]), ['t1', 't3']);
  assert.strictEqual(lines[lines.length - 1], '(+1 rows of team b)');
});

test('retire refuses the other team\'s seat on the same root', async (t) => {
  const { h, m, seat } = mkShared(t);
  h.writeRoster('b', [['b-scout', 'scout']]);
  seat('a-lead');
  seat('b-scout');
  const sent = [];
  m._deliverMessage = (to, from, body) => sent.push([to, from, body]);
  await m._handleTeamRetire('b-scout', 'a-lead');
  assert.deepStrictEqual(sent, [['a-lead', 'clodex-team', 'retire b-scout refused: b-scout is on team b, not yours']]);
  assert.ok(m.sessions.has('b-scout'));
});

test('the hand cap counts each team\'s hands alone on a shared root', (t) => {
  const { h, m, seat } = mkShared(t);
  h.writeRoster('a', [['a-hand-1', 'hand'], ['a-hand-2', 'hand']]);
  h.writeRoster('b', [['b-hand-1', 'hand']]);
  seat('a-hand-1');
  seat('a-hand-2');
  seat('b-hand-1');
  h.store.save(h.root, ['a-hand-1', 'a-hand-2', 'b-hand-1'].map((n, i) => ({ id: `t${i + 1}`, state: 'open', assignee: n, startedAt: 1, openedAt: 1 })));
  assert.strictEqual(m._liveHandCount(h.tm.loadManifest('a')), 2);
  assert.strictEqual(m._liveHandCount(h.tm.loadManifest('b')), 1);
});

test('a seat cost stamp lands one row in each team\'s own ledger on a shared root', (t) => {
  const { h, m, seat } = mkShared(t);
  h.writeRoster('a', [['a-scout', 'scout']]);
  h.writeRoster('b', [['b-scout', 'scout']]);
  m._seatLedger = () => ({ ledger: { usd: 1.5, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 2, turns: 1, bySession: { s1: { usd: 1.5, tokens: 15, requests: 2, turns: 1 } } } });
  assert.strictEqual(m._stampSeatCost(seat('a-scout'), 'exit').ok, true);
  assert.strictEqual(m._stampSeatCost(seat('b-scout'), 'exit').ok, true);
  const rows = (n) => fs.readFileSync(path.join(h.home, 'teams', n, 'cost.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(rows('a').map((r) => [r.seat, r.team]), [['a-scout', 'a']]);
  assert.deepStrictEqual(rows('b').map((r) => [r.seat, r.team]), [['b-scout', 'b']]);
});

test('two teams\' merges on one root serialise on the merge chain, in order', async (t) => {
  const { h, m } = mkShared(t);
  const events = [];
  const gates = {};
  m._autoMergeTicket = (team, id) => {
    events.push(`start ${team.name}/${id}`);
    return new Promise((resolve) => { gates[id] = () => { events.push(`end ${team.name}/${id}`); resolve(); }; });
  };
  const first = m._queueAutoMerge(h.tm.loadManifest('a'), 't1', null, '');
  const second = m._queueAutoMerge(h.tm.loadManifest('b'), 't2', null, '');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(events, ['start a/t1']);
  gates.t1();
  await first;
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(events, ['start a/t1', 'end a/t1', 'start b/t2']);
  gates.t2();
  await second;
  assert.deepStrictEqual(events, ['start a/t1', 'end a/t1', 'start b/t2', 'end b/t2']);
});

test('a hand closing its ticket is advanced only onto its own team\'s rows, never the other team\'s same-role row', (t) => {
  const { h, m, seat } = mkShared(t);
  h.writeRoster('a', [['a-hand-1', 'hand']]);
  seat('a-hand-1');
  h.store.save(h.root, [row('t1', 'a', { startedAt: 2 }), row('t2', 'b', { startedAt: 2 })]);
  assert.deepStrictEqual(m._openTicketsFor(h.tm.loadManifest('a'), 'a-hand-1').map((r) => r.id), ['t1']);
});

test('the cap-freed restart starts only the lead\'s own cap-parked rows and sends it nothing about the other team\'s', (t) => {
  const { h, m, injected, seat } = mkShared(t);
  const leadA = seat('a-lead');
  h.store.save(h.root, [
    row('t1', 'a', { parked: true, parkedBy: 'cap', parkedCap: '1/1' }),
    row('t2', 'b', { parked: true, parkedBy: 'cap', parkedCap: '1/1' }),
  ]);
  const started = [];
  m._handCap = () => ({ cap: null });
  m._taskStart = (_s, team, intent) => started.push([team.name, intent.id]);
  m._startCapParked(h.tm.loadManifest('a'), leadA);
  assert.deepStrictEqual(started, [['a', 't1']]);
  assert.deepStrictEqual(injected, []);
});

test('after a restart each team requeues and resumes only its own rows on a shared root', async (t) => {
  const { h, m } = mkShared(t);
  for (const [n, trunk] of [['a', 'main'], ['b', 'mods']]) {
    fs.writeFileSync(path.join(h.home, 'teams', n, 'team.json'), JSON.stringify({ version: 3, lead: `${n}-lead`, root: h.root, roles: ROLES, trunk }));
  }
  const waiting = { state: 'done', mergeWaiting: 'suite-in-flight', verdict: 'ACCEPT', worktree: { branch: 'x' } };
  h.store.save(h.root, [row('t1', 'a', waiting), row('t2', 'b', { ...waiting, worktree: { branch: 'y' } })]);
  const requeued = [];
  m._awaitBootLeads = async () => {};
  m._requeueOneWaiting = async (team, id) => { requeued.push([team.name, team.trunk, id]); };
  await m._requeueWaitingMerges();
  assert.deepStrictEqual(requeued.sort(), [['a', 'main', 't1'], ['b', 'mods', 't2']]);

  h.store.save(h.root, [row('t1', 'a', { state: 'done', loopStep: 'verify' }), row('t2', 'b', { state: 'done', loopStep: 'verify' })]);
  const resumed = [];
  m._liveReviewerSeat = () => null;
  m._runTicketLoop = (team, id) => resumed.push([team.name, id]);
  m._resumeOrphanedVerify(h.tm.loadManifest('a'));
  assert.deepStrictEqual(resumed, [['a', 't1']]);
});

test('after a restart a dead hold is told once, to the team whose ticket it names, and the other team\'s waiting merge waits on the same record', async (t) => {
  const { h, m, seat } = mkShared(t, { deps: { gitWorktree: require('../git-worktree'), mergeHold: testMergeHold() } });
  for (const n of ['a', 'b']) {
    fs.writeFileSync(path.join(h.home, 'teams', n, 'team.json'), JSON.stringify({ version: 3, lead: `${n}-lead`, root: h.root, roles: ROLES, trunk: 'main' }));
    seat(`${n}-lead`);
  }
  const git = (...a) => execFileSync('git', ['-C', h.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const b of ['tl-1', 'tl-2']) {
    git('checkout', '-q', '-b', b, base);
    git('commit', '-q', '--allow-empty', '-m', `work on ${b}`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge t2: cut short', 'tl-2');
  for (const b of ['tl-1', 'tl-2']) git('worktree', 'add', '-q', path.join(h.root, 'wt', b), b);
  const sha = git('rev-parse', 'HEAD');
  const done = (branch, mergeWaiting) => ({
    state: 'done', verdict: 'ACCEPT', mergeWaiting, reviewRound: 1, worktree: { path: path.join(h.root, 'wt', branch), branch, baseSha: base }, rounds: [{ round: 1, headSha: git('rev-parse', branch) }],
  });
  h.store.save(h.root, [row('t1', 'a', done('tl-1', 'trunk-held')), row('t2', 'b', done('tl-2', 'merging'))]);
  const past = testMergeHold();
  const key = await past.keyFor(h.root, 'main');
  assert.strictEqual(past.claim(key, { ticket: 't2', team: 'b', teamRoot: h.root, branch: 'tl-2', site: h.root }, 60000).ok, true);
  const told = [];
  m._gatedDeliver = (target, _from, body) => { told.push([target, /^\[ticket (\S+ [A-Z ]+)\]/.exec(body)[1], body]); return { queued: true }; };
  const checks = [];
  m._scheduleMergeRetry = (fn) => { checks.push(fn); return null; };
  const boots = [];
  const reverifyAtBoot = m._reverifyAtBoot;
  m._reverifyAtBoot = async (...a) => { boots.push(a); };

  await m._requeueWaitingMerges();
  await m._mergeChain;

  const record = past.read(key);
  assert.deepStrictEqual([record.state, record.merges[0].sha], ['unverified', sha]);
  assert.deepStrictEqual(told.map((x) => x.slice(0, 2)), [['b-lead', 't2 ESCALATED'], ['a-lead', 't1 MERGE WAITING']]);
  assert.match(told[1][2], /\(t2, team b, crash, held since .*\)\. The lead of team b is b-lead\. It merges by itself when the hold ends/);
  const rows = Object.fromEntries(h.store.load(h.root).map((r) => [r.id, [r.mergeWaiting, r.mergeError]]));
  assert.deepStrictEqual(rows, { t1: ['trunk-held', undefined], t2: [undefined, 'unverified'] });
  assert.deepStrictEqual([git('rev-parse', 'main'), checks.length], [sha, 1]);

  assert.deepStrictEqual(boots.map(([k]) => k.file), [key.file], 'ENTER: one boot run is due for the record both teams share');
  const suites = [];
  m._runTicketSuite = async (team, ticket, site) => { suites.push([team.name, ticket.id, site]); return { ran: false, green: false, error: 'no runner here' }; };
  for (const a of boots) await reverifyAtBoot.apply(m, a);
  assert.deepStrictEqual(suites, [['b', 't2', h.root]]);
  assert.deepStrictEqual(told.slice(2).map((x) => x.slice(0, 2)), [['b-lead', 't2 ESCALATED']]);
  assert.match(told[2][2], /did not decide: the run ended without a usable result \(no runner here\)/);
  assert.deepStrictEqual([past.read(key).state, git('rev-parse', 'main')], ['unverified', sha]);

  await m._requeueWaitingMerges();
  await m._mergeChain;
  assert.deepStrictEqual([told.length, boots.length, suites.length], [3, 1, 1], 'a second restart tells nobody again and runs nothing');
});

test('a row whose team no longer exists is the caller\'s: listed as its own and cancellable', (t) => {
  const { h, m, injected, acks, seat } = mkShared(t);
  h.store.save(h.root, [row('t1', 'gone'), row('t2', 'b')]);
  const leadA = seat('a-lead');
  m._handleTask(leadA, { type: 'task', sub: 'list' });
  const lines = injected[0].split('\n');
  assert.deepStrictEqual(lines.slice(1, -1).map((l) => l.split(' ')[0]), ['t1']);
  assert.strictEqual(lines[lines.length - 1], '(+1 rows of team b)');
  m._handleTask(leadA, { type: 'task', sub: 'cancel', id: 't1', body: '' });
  assert.strictEqual(h.store.load(h.root).find((r) => r.id === 't1').state, 'cancelled', JSON.stringify([injected, acks]));
});

test('the minute sweep runs per team on a shared root: each takes its own rows, and only the first takes unstamped ones', async (t) => {
  const { h, m, seat } = mkShared(t);
  seat('a-lead');
  seat('b-lead');
  h.store.save(h.root, [
    row('t1', null, { parked: true, parkedBy: 'cap' }),
    row('t2', 'b', { parked: true, parkedBy: 'cap' }),
    row('t3', 'a', { parked: true, parkedBy: 'cap' }),
  ]);
  const alarmed = [];
  m._alarmCapParked = (team, tk) => alarmed.push([team.name, tk.id]);
  m._startCapParked = () => {};
  m._reconcileTickets = () => {};
  m._resumeOrphanedVerify = () => {};
  await m._sweepTickets(Date.now());
  assert.deepStrictEqual(alarmed.sort(), [['a', 't1'], ['a', 't3'], ['b', 't2']]);
});

test('sharing is refused while the board of the root cannot be read, and no team is created', (t) => {
  const h = mkHome(t);
  h.tm.createTeam({ name: 'a', root: h.root, lead: 'a-lead' });
  h.store.save(h.root, [row('t1', null)]);
  fs.writeFileSync(h.store.ticketsPath(h.root), '{ not json');
  assert.throws(() => h.tm.createTeam({ name: 'b', root: h.root, lead: 'b-lead', shareRoot: true }), (e) => e.boardUnread === true);
  assert.ok(!fs.existsSync(path.join(h.home, 'teams', 'b', 'team.json')));
});
