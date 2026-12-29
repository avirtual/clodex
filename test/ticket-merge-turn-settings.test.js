'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const {
  ACCEPT, LANDED, MIN, addMergeTicket, armRestart, boxMergeClient, holdOf, roundsAt, trunkWork, undecidedMerge,
} = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture, isCandidate } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createTeamManifest } = require('../team-manifest');
const { writeBox } = require('../team-box');

const NAME = 'ZQ_TURN';
const OLD = { [NAME]: 'zq-old-7f3' };
const NEW = { [NAME]: 'zq-new-9c1' };
const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };
const REFUSED = { unknown: 'runner refused the job: runner is restarting', res: null, record: null };

const settle = async (m) => { for (let last = null; last !== m._mergeChain;) { last = m._mergeChain; await last; } };

function onHomeSpawn(f, fn) {
  const { childProcess } = f.deps;
  const { spawn } = childProcess;
  let n = 0;
  childProcess.spawn = (...a) => {
    if (String((a[1] || [])[0]).endsWith('run-tests.js')) { n += 1; fn(n, a[2]); }
    return spawn(...a);
  };
}

function stage(said, onAsk, runner = {}) {
  const home = mkTmpRoot('clodex-turn-settings-');
  const mf = createTeamManifest({ fs, clodexHome: home });
  const c = candidateFixture(['green'], {
    more: [trunkWork(2)], ticketOver: QUEUED,
    extraDeps: { loadManifest: mf.loadManifest, setTeamTestRunner: mf.setTeamTestRunner, parkTeamTestRunner: mf.parkTeamTestRunner, teamsDir: path.join(home, 'teams') },
  });
  const dir = path.join(home, 'teams', 'team');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({
    name: 'team', root: c.repo.dir, lead: 'lead', roles: { lead: {}, hand: {} }, mergeLane: 'review-first',
    testRunner: { peer: 'runner-1', hands: 'off', gate: 'on', wire: 'pull', fallback: 'hold', mergeEnv: OLD, ...runner },
  }));
  const green = boxMergeClient('green', []);
  const red = boxMergeClient('red', []);
  writeBox(dir, green.def);
  addMergeTicket(c.f, c.repo, 't2', 'tl-2', { rounds: roundsAt(c.repo.tips[2]) });
  const jobs = [];
  const shadows = [];
  const homes = [];
  c.f.m._runnerDesk = () => ({ attached: () => true });
  onHomeSpawn(c.f, (n, { env }) => homes.push(env));
  const api = {
    c, jobs, homes, shadows,
    verb: (intent) => c.f.m._handleTeamRunner(mf.loadManifest('team'), { value: null, ...intent }, () => {}),
    patchEnv: async () => {
      await api.verb({ mergeEnv: [`${NAME}=${NEW[NAME]}`] });
      assert.ok(mf.loadManifest('team').testRunner.mergeEnv[NAME] === NEW[NAME], 'ENTER: the verb took');
    },
    waiting: () => c.f.m._mergeHeld.filter((h) => !h.begun).map((h) => h.ticketId),
    run: async (ids) => {
      for (const id of ids) c.f.m._queueAutoMerge(mf.loadManifest('team'), id, LANDED, ACCEPT);
      await settle(c.f.m);
    },
  };
  c.f.deps.getSuiteClient = () => ({
    ...green.client,
    shadow: async (o) => { shadows.push(o.ticket); return null; },
    run: async (o) => {
      jobs.push({ ticket: o.ticket, kind: o.kind, wire: o.wire, env: { [NAME]: o.env[NAME] } });
      await onAsk(jobs.length, api);
      const now = said[Math.min(jobs.length, said.length) - 1];
      if (now === 'refuse') return REFUSED;
      return (now === 'red' ? red : green).client.run({ ...o, wire: undefined, peer: 'p1' });
    },
  });
  return api;
}
const row = (ticket, env) => ({ ticket, kind: 'post-merge', wire: 'pull', env });

test('a merge variable set while t2 waits on the line behind t1 reaches the job of t2', async () => {
  let waited = null;
  const s = stage(['green'], async (n, api) => { if (n === 1) { waited = api.waiting(); await api.patchEnv(); } });
  await s.run(['t1', 't2']);
  assert.deepStrictEqual(waited, ['t2'], 'ENTER: t2 was waiting when the setting changed');
  assert.ok(isDeepStrictEqual(s.jobs, [row('t1', OLD), row('t2', NEW)]));
});

test('a merge variable set during the red first run of a turn reaches the second run of that turn', async () => {
  const s = stage(['red', 'green'], async (n, api) => { if (n === 1) await api.patchEnv(); });
  await s.run(['t1']);
  assert.ok(isDeepStrictEqual(s.jobs, [row('t1', OLD), row('t1', NEW)]));
});

for (const [name, change, shadowed] of [
  ['the gate goes off', { gate: 'off' }, []],
  ['the gate goes to shadow', { gate: 'shadow' }, ['t1']],
  ['the runner is removed', { value: 'off' }, []],
]) {
  test(`_runTicketSuiteOnce — ${name} during the red first run of a turn: run 2 makes no submit and runs on this host with no notice`, async () => {
    const s = stage(['red', 'green'], async (n, api) => { if (n === 1) await api.verb(change); });
    await s.run(['t1']);
    assert.deepStrictEqual([s.jobs.length, s.homes.length, s.c.candidateRuns().length, s.shadows], [1, 1, 1, shadowed]);
    assert.deepStrictEqual([notes(s.c), s.c.f.landed().length], [[], 1]);
  });
}

test('_runTicketSuiteOnce — a merge variable changed in the same window as the gate: the run on this host has the new value and not the old one', async () => {
  const s = stage(['red', 'green'], async (n, api) => { if (n === 1) { await api.patchEnv(); await api.verb({ gate: 'off' }); } });
  await s.run(['t1']);
  assert.deepStrictEqual([s.jobs.length, s.homes.length], [1, 1], 'ENTER: run 2 is here');
  assert.ok(s.homes[0][NAME] === NEW[NAME], 'the new value');
  assert.ok(!Object.values(s.homes[0]).includes(OLD[NAME]), 'the old value is absent');
});

test('_runTicketSuiteOnce — a merge variable changed while the runner has the job reaches the run on this host that replaces it', async () => {
  const s = stage([], async (n, api) => { await api.patchEnv(); }, { fallback: 'home' });
  s.c.f.deps.getSuiteClient = ((of) => () => { const client = of(); return { ...client, run: async (o) => { await client.run(o); return { unknown: 'cancelled on runner', res: null, record: null }; } }; })(s.c.f.deps.getSuiteClient);
  await s.run(['t1']);
  assert.deepStrictEqual([s.jobs.length, s.homes.length], [1, 1], 'ENTER: the runner did not decide');
  assert.ok(s.homes[0][NAME] === NEW[NAME], 'the new value');
});

test('_runTicketSuiteOnce — a team file that cannot be read during a turn leaves the turn on the settings it has', async () => {
  const c = scripted(candidateFixture(['green'], { bootTeams: true, ticketOver: QUEUED }), ['red', 'green']);
  c.onAsk = () => { delete c.f.manifests.team; };
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length], [2, 0, 1]);
});

function scripted(c, said) {
  const { f } = c;
  let asked = 0;
  let clock = Date.now();
  const green = boxMergeClient('green', []);
  const red = boxMergeClient('red', []);
  f.deps.getSuiteClient = () => ({
    ...green.client,
    run: async (o) => {
      asked += 1;
      if (c.onAsk) c.onAsk(asked);
      const now = said[Math.min(asked, said.length) - 1];
      return now === 'refuse' ? REFUSED : (now === 'red' ? red : green).client.run({ ...o, timeoutMs: undefined });
    },
  });
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  f.team.dir = mkTmpRoot('clodex-turn-settings-');
  writeBox(f.team.dir, green.def);
  f.m._boxRetryNow = () => clock;
  f.m._boxRetryRandom = () => 0.5;
  f.m._scheduleMergeRetry = (fn, ms) => { clock += ms; if (c.onWait) c.onWait(); setImmediate(fn); return null; };
  return Object.assign(c, {
    asked: () => asked,
    set: (over) => { f.manifests.team = { ...f.team, ...over }; },
    gate: (gate) => c.set({ testRunner: { ...f.team.testRunner, gate } }),
    beforeAsk: (at, fn) => {
      const real = f.m._shadowSubmit;
      let n = 0;
      f.m._shadowSubmit = async function (...a) { n += 1; if (n === at) fn(); return real.apply(this, a); };
    },
    go: () => f.m._queueAutoMerge(f.team, 't1', LANDED, ACCEPT),
  });
}

function notes(c) {
  return c.f.gated.filter((g) => /the runner did not decide the/.test(g.body)).map((g) => {
    assert.strictEqual(g.target, 'lead');
    return g.body.split('\n')[0].replace(/ at \S+Z, \d+ min after/, ' at <at>, <n> min after');
  });
}
const NOTE = (reason, why) => `[ticket t1] the runner did not decide the merge candidate suite (${reason}) at <at>, <n> min after the attempt began: ${why}.`;
const WAITED = NOTE('runner restart', 'runner refused the job: runner is restarting; the runner gate was then turned off, so it was not asked again');

test('_boxDecideMerge — a gate turned off in the wait for the runner: the notice of run 1 names it, and run 2 of that merge sends none', async () => {
  const c = scripted(candidateFixture(['red', 'green'], { bootTeams: true, ticketOver: QUEUED }), ['refuse']);
  c.onWait = () => c.gate('off');
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length], [1, 2, 1]);
  assert.deepStrictEqual(notes(c), [WAITED]);
});

test('_boxDecideMerge — the gate found off by run 1, on again, and off once more after run 2 read it: run 2 does not claim a wait', async () => {
  const c = scripted(candidateFixture(['red', 'green'], { bootTeams: true, ticketOver: QUEUED, during: (x, n) => { if (n === 1) x.gate('on'); } }), ['refuse']);
  c.onWait = () => c.gate('off');
  c.beforeAsk(2, () => c.gate('off'));
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length], [1, 2, 1]);
  assert.deepStrictEqual(notes(c), [WAITED, NOTE('runner restart', 'the runner gate is off; an earlier run of this merge found it so')]);
});

const UNASKED = NOTE('runner gate off', 'the runner gate was turned off before this run asked the runner');

test('_boxDecideMerge — a gate that goes off between the read of the settings and the first ask: nothing is submitted', async () => {
  const c = scripted(candidateFixture(['green'], { bootTeams: true, ticketOver: QUEUED }), ['green']);
  c.beforeAsk(1, () => c.gate('off'));
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length, notes(c)], [0, 1, 1, [UNASKED]]);
});

test('_boxDecideMerge — the same window in run 2 of a turn whose retries are spent: the runner is not asked again', async () => {
  const c = scripted(candidateFixture(['red', 'green'], { bootTeams: true, ticketOver: QUEUED }), ['refuse']);
  c.beforeAsk(2, () => c.gate('off'));
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length], [7, 2, 1]);
  assert.strictEqual(notes(c)[1], UNASKED);
});

test('_homeStop — a runner removed in the wait takes its architecture requirement with it: the suite runs here', async () => {
  const c = scripted(candidateFixture(['green'], { bootTeams: true, ticketOver: QUEUED }), ['refuse']);
  c.f.deps.hostArch = 'arm64';
  c.f.team.testRunner.arch = 'amd64';
  assert.ok(c.f.m._homeStop(c.f.team, c.f.team.testRunner, c.repo.dir, {}), 'ENTER: this host may not decide for that runner');
  c.onWait = () => c.set({ testRunner: undefined });
  await c.go();
  assert.deepStrictEqual([c.asked(), c.candidateRuns().length, c.f.landed().length, c.f.esc().length], [1, 1, 1, 0]);
});

test('_remeasureLanded — the gate off and a restart waiting by the time a red landed merge is measured again: no suite starts on this host', async () => {
  const c = undecidedMerge({}, { homes: ['red', 'green'], bootTeams: true });
  onHomeSpawn(c.f, (n) => {
    if (n !== 1) return;
    c.f.manifests.team = { ...c.f.team, testRunner: { ...c.f.team.testRunner, gate: 'off' } };
    armRestart(c.f);
  });
  c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT);
  await settle(c.f.m);
  assert.deepStrictEqual([c.asked(), c.homeRuns.length, c.preRuns.length, c.f.landed().length], [1, 1, 0, 0]);
  assert.deepStrictEqual([holdOf(c.repo).state, holdOf(c.repo).runs.map((r) => r.outcome)], ['unverified', ['red', 'undecided']]);
});

const LONG = { runMs: 90 * MIN, queueMs: 30 * MIN };
const minutesLeft = (owner) => (owner.deadline - Date.now()) / MIN;

test('_verifyLandedMerge — a gate turned on during the red first run of a landed merge: the runner is asked, and the hold lasts for its job and a run here after it', async () => {
  const left = [];
  const c = undecidedMerge({ gate: 'off', ...LONG }, { homes: ['red'], bootTeams: true, during: () => left.push(minutesLeft(holdOf(c.repo).owner)) });
  onHomeSpawn(c.f, (n) => { if (n === 1) c.f.manifests.team = { ...c.f.team, testRunner: { ...c.f.team.testRunner, gate: 'on' } }; });
  c.f.m._queueAutoMerge(c.f.team, 't1', LANDED, ACCEPT);
  await settle(c.f.m);
  assert.strictEqual(c.homeRuns.length, 1, 'ENTER: the first run was here');
  assert.strictEqual(left.length, 1, 'the job was submitted');
  assert.ok(left[0] > 267 + 111 && left[0] <= 267 + 111 + 2, `267 min on the runner, 111 here, 2 of grace: ${left[0]}`);
});

test('_claimCandidateDir — a gate turned on during the red first run of a merge test: the checkout is claimed for two runs on the runner', async () => {
  const c = scripted(candidateFixture(['red'], { bootTeams: true, ticketOver: QUEUED, during: (x, n) => { if (n === 1) x.gate('on'); } }), ['green']);
  Object.assign(c.f.team.testRunner, { gate: 'off', ...LONG });
  const { ownerFile } = await c.f.m._candidateScratch(c.f.team, 't1');
  const left = [];
  c.onAsk = () => left.push(minutesLeft(JSON.parse(fs.readFileSync(ownerFile, 'utf8')).owner));
  await c.go();
  assert.deepStrictEqual([c.candidateRuns().length, left.length, c.f.landed().length], [1, 1, 1]);
  assert.ok(left[0] > 2 * 378 + 10 && left[0] <= 2 * 378 + 12, `two runs of 378 min, 10 for the merge, 2 of grace: ${left[0]}`);
});

const LINK = 'web/node_modules';
function withFolder(c) {
  fs.mkdirSync(path.join(c.repo.dir, LINK), { recursive: true });
  fs.mkdirSync(path.join(c.repo.dir, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(c.repo.dir, '.git', 'info', 'exclude'), '\n/web/\n');
  c.links = [];
  onHomeSpawn(c.f, (n, { cwd }) => {
    if (cwd === c.repo.dir) return;
    let linked = false;
    try { linked = fs.lstatSync(path.join(cwd, LINK)).isSymbolicLink(); } catch {}
    c.links.push([isCandidate(cwd) ? 'candidate' : 'pre-merge', linked]);
  });
  c.addLink = () => { c.f.manifests.team = { ...c.f.team, linkPaths: [LINK] }; };
  c.go = async (...ids) => { for (const id of ids) c.f.m._queueAutoMerge(c.f.team, id, LANDED, ACCEPT); await settle(c.f.m); };
  return c;
}

for (const [name, ids] of [['_testMergeCandidate', ['t1']], ['_testMergeBatch', ['t1', 't2']]]) {
  test(`${name} — a link folder added while the would-be merge is built is linked in that checkout`, async () => {
    const c = withFolder(candidateFixture(['green'], { bootTeams: true, more: [trunkWork(2)], ticketOver: QUEUED }));
    addMergeTicket(c.f, c.repo, 't2', 'tl-2', { rounds: roundsAt(c.repo.tips[2]), ...QUEUED });
    c.f.team.mergeBatch = ids.length;
    const { gitWorktree } = c.f.deps;
    const { buildMergeCandidate } = gitWorktree;
    gitWorktree.buildMergeCandidate = async (o) => { const r = await buildMergeCandidate(o); c.addLink(); return r; };
    await c.go(...ids);
    assert.deepStrictEqual([c.links, c.f.landed().length, c.asked.length], [[['candidate', true]], ids.length, 1]);
  });
}

test('_trunkUnderRed — a link folder added during the second red run is linked in the trunk checkout that follows', async () => {
  const c = withFolder(candidateFixture(['red'], { bootTeams: true, pre: 'red', ticketOver: QUEUED, during: (x, n) => { if (n === 2) x.addLink(); } }));
  await c.go('t1');
  assert.strictEqual(c.trunkRuns().length, 1, 'ENTER: the trunk was measured');
  assert.deepStrictEqual(c.links, [['candidate', false], ['candidate', false], ['candidate', true]]);
});

test('_measurePreMerge — a link folder added during the run of a red landed merge is linked in the checkout of the commit before it', async () => {
  const c = withFolder(undecidedMerge({ gate: 'off' }, { homes: ['red'], bootTeams: true }));
  onHomeSpawn(c.f, (n) => { if (n === 1) c.addLink(); });
  await c.go('t1');
  assert.deepStrictEqual([c.preRuns.length, c.links], [1, [['pre-merge', true]]]);
});

test('_resumeHostHeldVerifies — a verify held for a restart starts with the settings stored when the hold ends', () => {
  const c = candidateFixture(['green'], { bootTeams: true, ticketOver: { ...QUEUED, loopStep: 'verify' } });
  const { f } = c;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on' };
  const ran = [];
  f.m._runTicketLoop = (team, id) => ran.push([id, team]);
  f.m._deferVerifyForHold(f.team, 't1');
  const now = { ...f.team, testRunner: { ...f.team.testRunner, gate: 'off' } };
  f.manifests.team = now;
  f.m._resumeHostHeldVerifies();
  assert.deepStrictEqual(ran.map(([id, team]) => [id, team === now]), [['t1', true]]);
  delete f.manifests.team;
  f.m._deferVerifyForHold(f.team, 't1');
  f.m._resumeHostHeldVerifies();
  assert.deepStrictEqual(ran.slice(1).map(([id, team]) => [id, team === f.team]), [['t1', true]]);
});
