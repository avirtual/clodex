'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, roundsAt, holdOf, LANDED, ACCEPT, commitOnBranch, addMergeTicket, bootLoop, boxMergeClient, plantLock, clearLock } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests } = require('./lib/run-ahead');
const { writeBox } = require('../team-box');
const { createTeamManifest, mergeBatchOf } = require('../team-manifest');
const { parseWithRegistry } = require('../intent-registry');
const { ticketStep } = require('../ticket-step');
const realGit = require('../git-worktree');

const QUEUED = { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined };
const RETRY = { attempts: 3, of: 6, since: 1, nextAt: 2, code: 'runner-restarting' };
const ahead = aheadTests(3);
const realSetTimeout = setTimeout;

const until = async (ready) => {
  const deadline = Date.now() + 20000;
  for (let i = 0; !ready() && Date.now() < deadline; i += 1) await new Promise(i < 200 ? setImmediate : (r) => { realSetTimeout(r, 5); });
  assert.ok(ready(), 'ENTER: the chain got there');
};

function pair(suites, { batch = 2, more = [], files = {}, row2 = {}, ticketOver = {}, ...over } = {}) {
  const work = [2, ...more].map((n) => (files[n] ? [n, files[n], `by ${n}\n`] : [n, `file-${n}.txt`, `${n}\n`]));
  const c = fixture.candidateFixture(suites, { ...over, more: work, ticketOver: { ...QUEUED, ...ticketOver } });
  if (batch) c.f.team.mergeBatch = batch;
  for (const n of [2, ...more]) {
    addMergeTicket(c.f, c.repo, `t${n}`, `tl-${n}`, { rounds: roundsAt(c.repo.tips[n]), ...QUEUED, ...(n === 2 ? row2 : {}) });
  }
  c.ids = ['t1', 't2', ...more.map((n) => `t${n}`)];
  c.row = (id) => c.f.tstore.load(c.f.team.root).find((t) => t.id === id);
  c.queue = (ids = c.ids) => { for (const id of ids) c.f.m._queueAutoMerge(c.f.team, id, { ...LANDED, reworkRound: 0 }, ACCEPT); };
  c.settle = async () => { for (let last = null; last !== c.f.m._mergeChain;) { last = c.f.m._mergeChain; await last; } };
  c.go = async (ids) => { c.queue(ids); await c.settle(); };
  c.tip = (n) => git(c.repo.dir, ['rev-parse', `tl-${n}`]);
  c.tips = c.ids.map((id) => c.repo.tips[id.slice(1)]);
  c.parents = (sha) => git(c.repo.dir, ['log', '-1', '--format=%P', sha]).split(' ');
  c.trunkMerges = () => git(c.repo.dir, ['log', '--first-parent', '--format=%s', `${c.repo.baseSha}..master`]).split('\n').filter(Boolean).map((s) => s.split(':')[0]);
  c.asks = () => c.asked.map((o) => (o.tips ? o.tips.map((x) => x.tip) : [o.tip]).map((tip) => c.ids[c.tips.indexOf(tip)]).join('+'));
  c.waits = () => c.ids.map((id) => c.row(id)).filter((t) => t.mergeWaiting || t.mergeWaitingHold || t.mergeRetry);
  return c;
}

const verb = async (c, sub, id, body = 'not this way') => {
  const { m, team } = c.f;
  const said = [];
  const fn = { reject: '_taskReject', respec: '_taskRespec', cancel: '_taskCancel', accept: '_taskAccept' }[sub];
  await m[fn](m.sessions.get('lead'), team, { type: 'task', sub, id, body }, (t) => said.push(t), (t) => said.push(t));
  return said.join('\n');
};
const stepOf = (c, id) => ticketStep(c.row(id), null, null, Date.now()).text.replace(/ \([^()]*\)$/, '');
const noteOf = (c, id) => c.f.landed().filter((g) => g.body.startsWith(`[ticket ${id} MERGED]`)).map((g) => g.body);
const nobodyBlamed = (c) => {
  assert.deepStrictEqual([c.f.esc().length, holdOf(c.repo), c.trunkRuns().length], [0, null, 0]);
  for (const id of c.ids) assert.deepStrictEqual([id, c.row(id).mergeError, c.row(id).sentBackBy], [id, undefined, undefined]);
};
const eachAlone = (c, runs) => {
  assert.deepStrictEqual([c.asks(), c.candidateRuns().length, c.trunkMerges()], [['t1+t2', 't1', 't2'], runs, ['Merge t2', 'Merge t1']]);
  assert.deepStrictEqual(c.candidateRuns().slice(-2).map((r) => r.sha), c.trunkMerges().map((s, i) => git(c.repo.dir, ['rev-parse', i ? 'master' : 'master^1'])));
  nobodyBlamed(c);
  assert.deepStrictEqual([noteOf(c, 't1').length, noteOf(c, 't2').length, c.scratch(), c.waits()], [1, 1, [1, 0], []]);
  for (const id of ['t1', 't2']) assert.doesNotMatch(noteOf(c, id)[0], /together/);
};

test('t3038: mergeBatchOf, setTeamMergeBatch — only 2 is taken, only in a lane that tests before the merge, and off removes the key', () => {
  const home = mkTmpRoot('clodex-merge-batch-');
  const root = path.join(home, 'shop');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(root);
  const write = (extra) => fs.writeFileSync(file, JSON.stringify({ name: 'shop', root, lead: 'boss', roles: { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } }, ...extra }));
  const tm = createTeamManifest({ fs, clodexHome: home });
  const raw = () => JSON.parse(fs.readFileSync(file, 'utf8')).mergeBatch;
  write({});
  assert.throws(() => tm.setTeamMergeBatch('shop', 2), /mergeBatch needs mergeLane candidate or review-first, not post/);
  for (const lane of ['candidate', 'review-first']) {
    write({ mergeLane: lane });
    assert.strictEqual(mergeBatchOf(tm.loadManifest('shop')), 1);
    assert.deepStrictEqual([mergeBatchOf(tm.setTeamMergeBatch('shop', 2)), raw()], [2, 2]);
    assert.deepStrictEqual([mergeBatchOf(tm.setTeamMergeBatch('shop', null)), raw()], [1, undefined]);
  }
  for (const bad of [3, '2', true, 1]) assert.throws(() => tm.setTeamMergeBatch('shop', bad), /mergeBatch must be 2 or null/);
  write({ mergeLane: 'post', mergeBatch: 2 });
  assert.deepStrictEqual([tm.loadManifest('shop').mergeBatch, mergeBatchOf(tm.loadManifest('shop'))], [2, 1], 'the key without the lane does nothing');
  const warn = console.warn;
  console.warn = () => {};
  try {
    write({ mergeLane: 'candidate', mergeBatch: 5 });
    const team = tm.loadManifest('shop');
    assert.deepStrictEqual([team.mergeBatch, mergeBatchOf(team), team.droppedFields.map((d) => [d.field, d.status])], [undefined, 1, [['mergeBatch', 'invalid']]]);
  } finally { console.warn = warn; }
});

test('t3038: _handleTeamMergeBatch — bare shows it, 2 and off set it, anything else and a post lane are refused', () => {
  const c = pair(['green'], { batch: null });
  const set = [];
  c.f.deps.setTeamMergeBatch = (name, value) => { set.push([name, value]); return { ...c.f.team, mergeBatch: value }; };
  const say = (line, team = c.f.team) => { let said = null; c.f.m._handleTeamMergeBatch(team, parseWithRegistry(line), (t) => { said = t; }); return said; };
  assert.match(say('[agent:team merge-batch]'), /^merge batch of \S+: off \(.*\) — the default; not set; \[agent:team merge-batch 2\|off\] sets it$/);
  assert.match(say('[agent:team merge-batch 3]'), /^error: merge batch must be 2 or off, not "3"$/);
  assert.match(say('[agent:team merge-batch 2]', { ...c.f.team, mergeLane: 'post' }), /^error: merge batch needs the merge lane candidate or review-first, and \S+ is on post/);
  assert.deepStrictEqual(set, []);
  assert.match(say('[agent:team merge-batch 2]'), /set to 2 \(two accepted tickets/);
  assert.match(say('[agent:team merge-batch off]'), /set to off/);
  assert.deepStrictEqual(set, [[c.f.team.name, 2], [c.f.team.name, null]]);
  assert.match(say('[agent:team merge-batch]', { ...c.f.team, mergeBatch: 2, mergeLane: 'post' }), /set in team\.json, and without effect while the merge lane is post/);
});

test('t3038: _mergeThroughCandidate — with the setting off two waiting tickets make the calls and records of single merges', ahead(async () => {
  const opts = [];
  const c = pair(['green'], { batch: null });
  const real = c.f.m._runTicketSuite;
  c.f.m._runTicketSuite = function run(...a) { opts.push(Object.keys(a[3])); return real.apply(this, a); };
  await c.go();
  const [first] = c.built;
  assert.deepStrictEqual(c.asked.map(({ message, dir, ...o }) => ({ ...o, message: message.split(':')[0], dir: dir.replace(c.repo.dir, '') })), [
    { repoTop: c.repo.dir, base: c.before, tip: c.tips[0], unionPaths: [], message: 'Merge t1', dir: '-merge-candidate-t1' },
    { repoTop: c.repo.dir, base: first.sha, tip: c.tips[1], unionPaths: [], message: 'Merge t2', dir: '-merge-candidate-t2' },
  ]);
  assert.deepStrictEqual(opts, Array(2).fill(['merge', 'kind', 'site', 'runnerRetry']));
  assert.deepStrictEqual([c.candidateRuns().length, c.published.length], [2, 2]);
  for (const id of ['t1', 't2']) {
    assert.deepStrictEqual([c.row(id).mergeBatched, c.row(id).mergeCandidate.batch], [undefined, undefined]);
    assert.match(noteOf(c, id)[0], new RegExp(`tested before the merge at ${c.row(id).mergeCandidate.sha.slice(0, 12)}`));
  }
}));

test('t3038: _mergeBatch — a green pair is one suite run and one move of the trunk, with two merges, two close-outs and two notices', ahead(async () => {
  const seen = [];
  const c = pair(['green'], { during: (x, n) => { if (n === 1) seen.push(stepOf(x, 't1'), stepOf(x, 't2'), x.f.m._taskListText(x.f.team, 'done', Date.now()).match(/^t2 .*$/m)[0], x.f.m.inFlightMerges()); } });
  c.queue();
  const turn = c.f.m._mergeHeld.find((h) => h.ticketId === 't2');
  await c.settle();
  assert.deepStrictEqual([c.asks(), c.candidateRuns().length, c.published.length], [['t1+t2'], 1, 1]);
  const last = c.f.masterHead();
  const one = git(c.repo.dir, ['rev-parse', 'master^1']);
  assert.deepStrictEqual([c.parents(last), c.parents(one)], [[one, c.tips[1]], [c.before, c.tips[0]]]);
  const [run] = c.candidateRuns();
  assert.deepStrictEqual([run.sha, run.base, run.head, path.basename(run.cwd)], [last, c.before, last, `${path.basename(c.repo.dir)}-merge-candidate-t1-t2`]);
  assert.deepStrictEqual([c.published[0].base, c.published[0].sha, c.published[0].trunk], [c.before, last, c.before]);
  for (const [id, sha, other] of [['t1', one, 't2'], ['t2', last, 't1']]) {
    const [body, ...rest] = noteOf(c, id);
    assert.deepStrictEqual(rest, []);
    assert.ok(body.startsWith(`[ticket ${id} MERGED] tl-${id.slice(1)} → master as ${sha}`), body);
    assert.ok(body.includes(`tested before the merge, together with ${other}, at ${last.slice(0, 12)}`), body);
    assert.deepStrictEqual([c.row(id).closedOut, c.row(id).mergeBatched], [true, true]);
  }
  assert.deepStrictEqual(c.f.landed().map((g) => /^\[ticket (\S+) /.exec(g.body)[1]), ['t1', 't2']);
  assert.deepStrictEqual([seen[0], seen[1]], ['accepted: testing its merge', 'accepted: tested together with t1']);
  assert.match(seen[2], /\(accepted: tested together with t1\)/);
  assert.deepStrictEqual(seen[3].map((s) => s.replace(/ \(team .*/, '')), ['ticket t1 auto-merge, testing its merge', 'ticket t2 auto-merge, tested in the same run as the one ahead']);
  assert.deepStrictEqual([turn.riding.skipped, c.scratch(), c.waits()], [true, [1, 0], []]);
  nobodyBlamed(c);
}));

test('t3038: _mergeBatch — both rows carry the batch, each its own merge, before the trunk moves', ahead(async () => {
  let rows = null;
  let trunk = null;
  const c = pair(['green'], { gitOver: { publishMergeCandidate: async (o) => {
    rows = ['t1', 't2'].map((id) => c.row(id).mergeCandidate);
    trunk = c.f.masterHead();
    return realGit.publishMergeCandidate(o);
  } } });
  await c.go();
  const last = c.f.masterHead();
  const one = git(c.repo.dir, ['rev-parse', 'master^1']);
  const batch = {
    tickets: ['t1', 't2'], base: c.before, sha: last, tree: git(c.repo.dir, ['rev-parse', 'master^{tree}']),
    merges: [{ ticket: 't1', tip: c.tips[0], sha: one }, { ticket: 't2', tip: c.tips[1], sha: last }],
  };
  assert.strictEqual(trunk, c.before);
  assert.deepStrictEqual(rows.map((r) => [r.base, r.sha, r.tip, r.branch, r.target, r.batch]), [[c.before, one, c.tips[0], 'tl-1', 'master', batch], [one, last, c.tips[1], 'tl-2', 'master', batch]]);
  for (const r of rows) assert.deepStrictEqual([r.suite.outcome, /5 pass/.test(r.suite.summary)], ['pass', true]);
}));

test('t3038: _mergeBatch — a red pair spends one run, blames nobody and measures no trunk; each ticket then merges on its own run', ahead(async () => {
  const c = pair(['red', 'green', 'green']);
  await c.go();
  eachAlone(c, 3);
  const kept = c.f.logs.map((l) => /in one run was discarded .*; output at (\S+\.txt)\)/.exec(l.msg)).find(Boolean);
  assert.match(fs.readFileSync(kept[1], 'utf8'), /the merge broke this/);
  assert.deepStrictEqual([c.row('t1').reworkRound, c.row('t2').reworkRound], [undefined, undefined]);
}));

for (const suite of ['crash', 'silent', 'zero', 'slowgate']) {
  test(`t3038: _testMergeBatch — a run that ends ${suite} is not measured again and sends both on alone`, ahead(async () => {
    const c = pair([suite, 'green', 'green']);
    await c.go();
    eachAlone(c, 3);
  }));
}

test('t3039: _testMergeBatch — a pair run that exceeds its time is not measured again and sends both on alone', ahead.alone(async (t) => {
  const LIMIT = 987654;
  const c = pair(['hang', 'green', 'green'], { extraDeps: { ticketSuiteTimeoutMs: LIMIT } });
  const real = setTimeout;
  let armed = 0;
  const timer = mock.method(global, 'setTimeout', (fn, ms, ...a) => {
    if (ms === LIMIT) armed += 1;
    return real(fn, ms === LIMIT && armed === 1 ? 0 : ms, ...a);
  });
  t.after(() => timer.mock.restore());
  await c.go();
  eachAlone(c, 3);
  assert.strictEqual(armed, 3, 'each run has its own limit, and only that of the first is up');
  assert.ok(c.f.logs.some((l) => /in one run was discarded \(its suite was not green: .*did not finish within 987654ms/.test(l.msg)));
}));

test('t3039: _mergeThroughCandidate — when git cannot say whether the pair landed, both notices name the publish code and the last commit of the pair', ahead(async () => {
  let last = null;
  const c = pair(['green'], { gitOver: {
    publishMergeCandidate: async (o) => { last = o.sha; await realGit.publishMergeCandidate(o); return { ok: false, code: 'head-mismatch', error: 'the head could not be read' }; },
    isMerged: async (root, sha, ...a) => (sha === last ? { ok: false, error: 'git failed' } : realGit.isMerged(root, sha, ...a)),
  } });
  await c.go();
  assert.deepStrictEqual([c.asks(), c.candidateRuns().length, c.f.masterHead()], [['t1+t2', 't1', 't2'], 1, last], 'ENTER: the pair landed and no publish says so');
  for (const id of c.ids) {
    const [body, ...rest] = c.f.esc().map((g) => g.body).filter((b) => b.includes(`[ticket ${id} `));
    assert.deepStrictEqual([rest, c.row(id).mergeError], [[], 'merge']);
    assert.match(body, /could not be built \(already-merged\)/);
    assert.ok(body.includes(`The merge of t1 and t2 in one run passed its suite as ${last.slice(0, 12)}, its last commit. Publishing it was refused (head-mismatch: the head could not be read), and git could not say whether it landed.`), body);
    assert.ok(body.includes(`if ${last} is there, the tested merge of both landed, and [agent:task accept ${id}] closes this ticket out`), body);
    assert.doesNotMatch(body, /nothing was merged/);
  }
  assert.ok(c.f.logs.some((l) => l.msg.includes(`git could not say whether its last commit ${last.slice(0, 12)} landed, and each accepted ticket`)));
}));

test('t3039: _discardMergeBatch — a second ticket whose turn had passed still names that publish when it is queued again', ahead(async () => {
  let last = null;
  const c = pair(['green'], { gitOver: {
    publishMergeCandidate: async (o) => { last = o.sha; await realGit.publishMergeCandidate(o); return { ok: false, code: 'head-mismatch', error: 'the head could not be read' }; },
    isMerged: async (root, sha, ...a) => (sha === last ? { ok: false, error: 'git failed' } : realGit.isMerged(root, sha, ...a)),
  } });
  onRunner(c, ['refuse', 'green']);
  c.queue();
  const turn = c.f.m._mergeHeld.find((h) => h.ticketId === 't2');
  await c.done();
  assert.deepStrictEqual([c.asks(), c.f.esc().length, turn.begun], [['t1+t2', 't1', 't2'], 2, true], 'ENTER: the turn of the second ticket passed');
  assert.ok(c.f.esc()[1].body.includes('[ticket t2 ') && c.f.esc()[1].body.includes(`as ${last.slice(0, 12)}, its last commit. Publishing it was refused (head-mismatch:`), c.f.esc()[1].body);
}));

test('t3038: _discardMergeBatch — a red of the first ticket alone sends that one back, and the second still merges', ahead(async () => {
  const c = pair(['red', 'red', 'red', 'green', 'green']);
  await c.go();
  assert.deepStrictEqual([c.asks().slice(0, 2), c.asks().slice(-1), c.trunkMerges()], [['t1+t2', 't1'], ['t2'], ['Merge t2']]);
  assert.strictEqual(c.row('t1').sentBackBy, 'suite');
  assert.deepStrictEqual([c.row('t2').sentBackBy, c.row('t2').closedOut], [undefined, true]);
}));

for (const [sub, state] of [['reject', 'open'], ['respec', 'open'], ['cancel', 'cancelled']]) {
  test(`t3038: _runTicketSuite, _stopVerifySuite — a ${sub} of the second ticket stops the run at once; the first merges alone and the second gets nothing`, ahead(async () => {
    let said = null;
    const c = pair(['hang', 'green'], { extraDeps: { ticketSuiteTimeoutMs: 5000 }, during: (x, n) => { if (n === 1) setImmediate(() => { said = verb(x, sub, 't2'); }); } });
    const causes = [];
    const real = c.f.m._runCandidateSuite;
    c.f.m._runCandidateSuite = async function run(...a) { const r = await real.apply(this, a); causes.push(r.suite.cancelled); return r; };
    await c.go();
    assert.match(await said, /the test of its merge was stopped and nothing was merged/);
    assert.deepStrictEqual(causes, [sub === 'cancel' ? 'cancelled' : 'rejected', undefined]);
    assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.row('t1').closedOut], [['t1+t2', 't1'], ['Merge t1'], true]);
    assert.deepStrictEqual([c.row('t2').state, c.row('t2').mergeCandidate, noteOf(c, 't2'), c.f.esc().length, c.scratch(), c.waits()], [state, undefined, [], 0, [1, 0], []]);
  }));
}

test('t3038: _mergeBatch — a reject of the first ticket during the run leaves the second to merge alone', ahead(async () => {
  const c = pair(['hang', 'green'], { extraDeps: { ticketSuiteTimeoutMs: 5000 }, during: (x, n) => { if (n === 1) setImmediate(() => verb(x, 'reject', 't1')); } });
  await c.go();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.row('t1').state, c.row('t2').closedOut, c.f.esc().length], [['t1+t2', 't2'], ['Merge t2'], 'open', true, 0]);
}));

test('t3038: _mergeBatch — a reject of the second ticket that lands as the green run ends still throws that green away', ahead(async () => {
  const c = pair(['green']);
  const real = c.f.m._runCandidateSuite;
  let n = 0;
  c.f.m._runCandidateSuite = async function run(...a) { const r = await real.apply(this, a); n += 1; if (n === 1) await verb(c, 'reject', 't2'); return r; };
  await c.go();
  assert.deepStrictEqual([c.asks(), c.published.length, c.trunkMerges(), c.row('t2').state], [['t1+t2', 't1'], 1, ['Merge t1'], 'open']);
}));

test('t3038: _mergeBatch — a trunk that moved during the run throws the green away and both go alone on the new tip', ahead(async () => {
  let op = null;
  const c = pair(['green'], { during: (x, n) => { if (n === 1) op = x.operatorCommit('op.txt'); } });
  await c.go();
  assert.deepStrictEqual([c.asks(), c.candidateRuns().length], [['t1+t2', 't1', 't2'], 3]);
  assert.deepStrictEqual(c.asked.map((o) => o.base).slice(0, 2), [c.before, op]);
  assert.deepStrictEqual([c.trunkMerges(), c.row('t1').mergeCandidate.rebuilds, c.f.esc().length], [['Merge t2', 'Merge t1', 'operator'], undefined, 0]);
}));

test('t3038: _publishMergeCandidate — a branch of the second ticket that moved during the run publishes neither; the first merges alone and the second goes to its lead', ahead(async () => {
  const c = pair(['green'], { during: (x, n) => { if (n === 1) commitOnBranch(x.repo.dir, 'tl-2', 'late.txt', 'late\n'); } });
  await c.go();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.row('t1').closedOut, c.row('t2').mergeError, c.published.length], [['t1+t2', 't1'], ['Merge t1'], true, 'tip-not-reviewed', 1]);
}));

test('t3038: _mergeBatch — a conflict on the second merge starts no pair run: the first merges alone at once, and the second keeps its turn and may still ride later', ahead(async () => {
  const c = pair(['green'], { files: { 2: 'work.txt' }, more: [3] });
  let batched = null;
  const real = c.f.m._testMergeCandidate;
  c.f.m._testMergeCandidate = function run(...a) { if (batched === null) batched = [c.row('t1').mergeBatched, c.row('t2').mergeBatched, c.row('t2').mergeWaiting, c.row('t2').mergeWaitingHold.ticket]; return real.apply(this, a); };
  await c.go();
  assert.deepStrictEqual(batched, [undefined, undefined, 'queued', 't1']);
  assert.deepStrictEqual(c.asks().slice(0, 3), ['t1+t2', 't1', 't2+t3']);
  assert.deepStrictEqual([c.row('t1').closedOut, c.row('t2').mergeError, c.row('t3').closedOut, c.candidateRuns().length], [true, 'merge', true, 2]);
}));

test('t3038: _mergeBatch — a conflict on the first merge is handled as today, and the second is untouched', ahead(async () => {
  const c = pair(['green']);
  fs.writeFileSync(path.join(c.repo.dir, 'work.txt'), 'by the operator\n');
  git(c.repo.dir, ['add', 'work.txt']);
  git(c.repo.dir, ['commit', '-q', '-m', 'operator: work.txt']);
  await c.go();
  assert.deepStrictEqual([c.asks(), c.row('t1').mergeError, c.row('t2').closedOut, c.trunkMerges()], [['t1+t2', 't1', 't2'], 'merge', true, ['Merge t2', 'operator']]);
}));

test('t3038: _batchMate — a ticket that rode once is never taken again, nor does it take a mate', ahead(async () => {
  const c = pair(['green'], { more: [3, 4], row2: { mergeBatched: true } });
  await c.go();
  assert.deepStrictEqual([c.asks(), c.candidateRuns().length], [['t1+t3', 't2', 't4'], 3]);
  assert.deepStrictEqual(c.trunkMerges(), ['Merge t4', 'Merge t2', 'Merge t3', 'Merge t1']);
}));

for (const [what, over] of [
  ['a staging ticket', { staging: 'master' }],
  ['a promotion', { promotion: { staging: 'staging' } }],
  ['a ticket the lead reopened', { state: 'open' }],
  ['a ticket whose reviewed commit is not known', { rounds: [] }],
  ['a ticket with a runner job that is not known to be over', { mergeRetry: { ...RETRY, unconfirmed: { jobId: 'j9', peer: 'p1' } } }],
]) {
  test(`t3038: _batchMate, _mergeReady — ${what} is passed over for the next in the queue`, ahead(async () => {
    const c = pair(['green'], { more: [3], row2: over });
    c.queue();
    const mate = await c.f.m._batchMate({ team: c.f.team, ticket: c.row('t1'), ticketId: 't1', target: 'master' });
    assert.strictEqual(mate.ticketId, 't3');
    await c.settle();
    assert.strictEqual(c.asks()[0], 't1+t3');
  }));
}

test('t3038: _mergesWaiting — an unknown target names no turns', ahead(async () => {
  const c = pair(['green']);
  c.f.team.trunk = '@head';
  c.queue();
  assert.deepStrictEqual(await c.f.m._mergesWaiting(c.f.team, null), []);
  await c.settle();
}));

test('t3038: _settleLandedMerge — the notes of a merge are told for the ticket whose merge made them, and not for the other', ahead(async () => {
  const c = pair(['green']);
  for (const n of [1, 2]) commitOnBranch(c.repo.dir, `tl-${n}`, 'base.txt', `base\nby ${n}\n`);
  c.tips = [1, 2].map(c.tip);
  c.f.tstore.save(c.f.team.root, c.f.tstore.load(c.f.team.root).map((t, i) => ({ ...t, rounds: [{ round: 1, headSha: c.tips[i] }] })));
  c.f.team.unionPaths = ['base.txt'];
  await c.go();
  assert.deepStrictEqual([c.asks(), c.row('t1').mergeCandidate.merged, c.row('t2').mergeCandidate.merged], [['t1+t2'], {}, { unionedPaths: ['base.txt'] }]);
  assert.doesNotMatch(noteOf(c, 't1')[0], /union-paths/);
  assert.match(noteOf(c, 't2')[0], /base\.txt conflicted with a change another ticket merged first/);
}));

function onRunner(c, said) {
  const { f } = c;
  const green = boxMergeClient('green', []);
  const s = { asked: 0, clock: Date.now(), onWait: () => {}, onAsk: async () => {}, hold: false };
  f.deps.getSuiteClient = () => ({ ...green.client, run: async (o) => {
    const now = said[Math.min(s.asked, said.length - 1)];
    s.asked += 1;
    await s.onAsk(s.asked);
    return now === 'refuse' ? { unknown: 'runner refused the job: runner is restarting', res: null, record: null } : (now === 'red' ? boxMergeClient('red', []) : green).client.run(o);
  } });
  f.deps.boxDecideTimers = { setTimeout: () => null, clearTimeout: () => {} };
  f.m._runnerPeerStatus = () => ({ id: 'p1', online: true, caps: ['suite'] });
  f.m._pickPool = async () => null;
  f.team.testRunner = { peer: 'runner-1', hands: 'off', gate: 'on', fallback: 'hold' };
  f.team.dir = mkTmpRoot('clodex-merge-batch-box-');
  writeBox(f.team.dir, green.def);
  Object.assign(f.m, { _boxRetryNow: () => s.clock, _mergeRetryNow: () => s.clock, _boxRetryRandom: () => 0.5 });
  f.m._scheduleMergeRetry = (fn, ms) => { s.clock += ms; s.onWait(); if (!s.hold) setImmediate(fn); return null; };
  c.done = async () => {
    for (let i = 0; i < 20000 && c.f.m._mergesInHand().length; i += 1) { await c.settle(); await new Promise(setImmediate); }
    assert.deepStrictEqual(c.f.m._mergesInHand().map((h) => h.ticketId), [], 'every merge came to its end');
  };
  return s;
}

test('t3038: _skipRiddenTurn — while the pair waits to ask the runner again the turn of the second ticket passes without a merge, and a green then lands both', ahead(async () => {
  const c = pair(['green']);
  const s = onRunner(c, ['refuse', 'green']);
  const seen = [];
  s.onWait = () => seen.push([c.row('t2').mergeWaiting, stepOf(c, 't2')]);
  c.queue();
  await c.done();
  assert.ok(seen.length && seen.every(([w, t]) => w === 'testing-candidate' && t === 'accepted: tested together with t1'), JSON.stringify(seen));
  assert.deepStrictEqual([c.asks(), s.asked, c.trunkMerges(), c.f.esc().length, c.waits()], [['t1+t2'], 2, ['Merge t2', 'Merge t1'], 0, []]);
}));

test('t3038: _discardMergeBatch — a second ticket whose turn passed during that wait is queued again behind the first when the pair is red', ahead(async () => {
  const c = pair(['green']);
  const s = onRunner(c, ['refuse', 'red', 'green']);
  c.queue();
  await c.done();
  assert.deepStrictEqual([c.asks(), s.asked, c.trunkMerges(), c.f.esc().length, c.waits()], [['t1+t2', 't1', 't2'], 4, ['Merge t2', 'Merge t1'], 0, []]);
}));

for (const form of ['away from the merge chain', 'queued again behind the third ticket']) {
  test(`t3038: _retakeMergeTurn — a reject of the second ticket while the first is ${form} for its runner lets the first go on alone only in its own turn`, ahead(async () => {
    const c = pair(['green'], { more: [3] });
    const s = onRunner(c, ['refuse', 'green']);
    const chain = () => c.f.m._mergeHeld.map((h) => h.ticketId);
    const turns = [];
    const real = c.f.m._testMergeCandidate;
    c.f.m._testMergeCandidate = function run(ctx, ...a) { turns.push([ctx.ticketId, chain()[0]]); return real.call(this, ctx, ...a); };
    const queued = form.startsWith('queued');
    let open = null;
    let listed = null;
    s.hold = !queued;
    const third = new Promise((there) => {
      s.onAsk = (n) => {
        if (n === 3) listed = c.f.m.inFlightMerges()[0];
        return n === 2 ? new Promise((r) => { open = r; there(); }) : null;
      };
    });
    c.queue();
    await third;
    if (queued) await until(() => chain().includes('t1'));
    assert.deepStrictEqual([chain(), c.asks()], [queued ? ['t3', 't1'] : ['t3'], ['t1+t2', 't3']], 'ENTER: the third ticket has the chain and its suite runs');
    await verb(c, 'reject', 't2');
    await until(() => chain().includes('t1') && c.row('t1').mergeWaiting === 'queued');
    for (let i = 0; i < 20; i += 1) await realGit.git(c.repo.dir, ['--version']);
    assert.deepStrictEqual([chain(), c.asks(), s.asked, stepOf(c, 't1')], [['t3', 't1'], ['t1+t2', 't3'], 2, "accepted: waiting on t3's merge"]);
    open();
    await c.done();
    assert.deepStrictEqual([turns, c.asks(), c.trunkMerges()], [[['t3', 't3'], ['t1', 't1']], ['t1+t2', 't3', 't1'], ['Merge t1', 'Merge t3']]);
    assert.match(listed, /^ticket t1 auto-merge, testing its merge/);
    assert.deepStrictEqual([c.f.m._mergePending, c.row('t2').state, c.f.esc().length, c.waits(), c.scratch()], [0, 'open', 0, [], [1, 0]]);
  }));
}

test('t3039: _retakeMergeTurn — a first ticket that waits again for its own merge stops naming a ticket ahead of it that is rejected', ahead(async () => {
  const c = pair(['green'], { more: [3, 4] });
  c.f.tstore.save(c.f.team.root, c.f.tstore.load(c.f.team.root).map((t) => (t.id === 't4' ? { ...t, mergeBatched: true } : t)));
  const s = onRunner(c, ['refuse', 'green']);
  s.hold = true;
  let open = null;
  const third = new Promise((there) => { s.onAsk = (n) => (n === 2 ? new Promise((r) => { open = r; there(); }) : null); });
  const chain = () => c.f.m._mergeHeld.map((h) => h.ticketId);
  c.queue();
  await third;
  await verb(c, 'reject', 't2');
  await until(() => chain().includes('t1') && c.row('t1').mergeWaiting === 'queued');
  assert.deepStrictEqual([chain(), stepOf(c, 't1')], [['t3', 't4', 't1'], "accepted: waiting on t4's merge"], 'ENTER: the first ticket is back behind both');
  await verb(c, 'reject', 't4');
  assert.strictEqual(stepOf(c, 't1'), "accepted: waiting on t3's merge");
  open();
  await c.done();
  assert.deepStrictEqual([c.trunkMerges(), c.waits()], [['Merge t1', 'Merge t3'], []]);
}));

test('t3038: _waitRunnerRetry — a reject of the first ticket during that wait does not put it back on the chain', ahead(async () => {
  const c = pair(['green'], { more: [3] });
  const s = onRunner(c, ['refuse', 'green']);
  s.hold = true;
  const taken = [];
  const take = c.f.m._takeMergeTurn;
  c.f.m._takeMergeTurn = function turn(seat, ...a) { taken.push(seat.ticketId); return take.call(this, seat, ...a); };
  s.onWait = () => { s.onWait = () => {}; setImmediate(() => verb(c, 'reject', 't1')); };
  c.queue();
  await c.done();
  assert.strictEqual(taken.filter((id) => id === 't1').length, 1, taken.join());
  assert.deepStrictEqual([c.asks()[0], c.asks().slice(1).sort(), c.row('t1').state, c.f.m._mergePending, c.trunkMerges().sort()], ['t1+t2', ['t2', 't3'], 'open', 0, ['Merge t2', 'Merge t3']]);
}));

test('t3038: _mergeBatch — a runner retry left on the second ticket goes when it joins, so its row says whom it is tested with', ahead(async () => {
  let seen = null;
  const c = pair(['green'], { row2: { mergeRetry: RETRY }, during: (x, n) => { if (n === 1) seen = [stepOf(x, 't2'), x.row('t2').mergeRetry]; } });
  await c.go();
  assert.deepStrictEqual([seen, c.waits()], [['accepted: tested together with t1', undefined], []]);
}));

test('t3038: _cancelBoxRuns — a reject of the second ticket cancels the job on the runner', ahead(async () => {
  const c = pair(['green']);
  onRunner(c, ['green']);
  const cancelled = [];
  const client = c.f.deps.getSuiteClient();
  let first = true;
  c.f.deps.getSuiteClient = () => ({
    ...client,
    run: (o) => {
      if (!first) return client.run(o);
      first = false;
      return new Promise(() => { o.onSubmitted({ jobId: 'j1' }); setImmediate(() => verb(c, 'reject', 't2')); });
    },
    cancel: async (peer, id) => { cancelled.push(id); return { ok: true }; },
  });
  c.queue();
  await c.done();
  assert.deepStrictEqual([cancelled, c.asks(), c.trunkMerges()], [['j1'], ['t1+t2', 't1'], ['Merge t1']]);
}));

async function stoppedAt(at, over = {}) {
  let live = true;
  let there;
  const reached = new Promise((r) => { there = r; });
  const stop = () => { there(); return new Promise(() => {}); };
  const c = pair(['green'], { bootTeams: true, ...over, gitOver: { publishMergeCandidate: async (o) => {
    if (live && at === 'recorded') return stop();
    const r = await realGit.publishMergeCandidate(o);
    c.published.push(o);
    return live && at === 'published' ? stop() : r;
  } } });
  const { m } = c.f;
  const { _runCandidateSuite, _settleLandedMerge } = m;
  if (at === 'suite') m._runCandidateSuite = stop;
  if (at === 'first-closed') {
    let n = 0;
    m._settleLandedMerge = function settle(...a) { n += 1; return n === 2 ? stop() : _settleLandedMerge.apply(this, a); };
  }
  c.queue();
  await reached;
  live = false;
  Object.assign(m, { _runCandidateSuite, _settleLandedMerge, _mergeChain: undefined, _mergePending: 0, _mergeHeld: [], _mergeTurns: undefined, _mergeAway: undefined });
  c.asked.length = 0;
  c.stopped = { runs: c.runs.length, published: c.published.length };
  c.boot = async () => { await bootLoop(c.f); await c.settle(); };
  c.pairDir = `${c.repo.dir}-merge-candidate-t1-t2`;
  c.own = async (owner) => {
    const file = await realGit.candidateOwnerFile({ repoTop: c.repo.dir, dir: c.pairDir });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ owner: { host: 'another-mac', hostId: 'x', pid: 1, instance: 'y', ...owner } }));
    return file;
  };
  return c;
}

test('t3038: _settleCandidateAtBoot — a green pair that was recorded and not published is never published at start: both merge on their own runs', ahead(async () => {
  const c = await stoppedAt('recorded');
  assert.deepStrictEqual([c.f.masterHead(), c.row('t1').mergeCandidate.batch.tickets, c.row('t2').mergeCandidate.batch.tickets], [c.before, ['t1', 't2'], ['t1', 't2']], 'ENTER: recorded on both, not published');
  await c.boot();
  assert.deepStrictEqual([c.asks(), c.runs.length - c.stopped.runs, c.trunkMerges(), c.f.esc().length], [['t1', 't2'], 2, ['Merge t2', 'Merge t1'], 0]);
  assert.deepStrictEqual(c.published.slice(c.stopped.published).map((o) => c.parents(o.sha)[0] === o.base), [true, true]);
  assert.deepStrictEqual(['t1', 't2'].map((id) => [c.row(id).mergeBatched, c.row(id).mergeCandidate.batch, c.row(id).closedOut]), [[true, undefined, true], [true, undefined, true]]);
}));

test('t3038: _clearMergeBatch — a recorded pair whose last commit git no longer has is cleared, not left with the lead', ahead(async () => {
  const c = await stoppedAt('recorded');
  const gone = 'a'.repeat(40);
  c.f.tstore.save(c.f.team.root, c.f.tstore.load(c.f.team.root).map((t) => ({ ...t, mergeCandidate: { ...t.mergeCandidate, batch: { ...t.mergeCandidate.batch, sha: gone } } })));
  await c.boot();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.f.esc().length], [['t1', 't2'], ['Merge t2', 'Merge t1'], 0]);
}));

for (const [at, told] of [['published', ['t1', 't2']], ['first-closed', ['t2']]]) {
  test(`t3038: _settleCandidateAtBoot — a pair that is on the trunk (stopped at ${at}) is closed out from the records alone`, ahead(async () => {
    const c = await stoppedAt(at);
    const last = c.f.masterHead();
    const before = c.f.landed().length;
    assert.strictEqual(last, c.row('t2').mergeCandidate.batch.sha, 'ENTER: the pair is on the trunk');
    await c.boot();
    assert.deepStrictEqual([c.asks(), c.runs.length - c.stopped.runs, c.published.length - c.stopped.published, c.f.masterHead(), c.f.esc().length], [[], 0, 0, last, 0]);
    assert.deepStrictEqual(c.f.landed().slice(before).map((g) => /^\[ticket (\S+) /.exec(g.body)[1]), told);
    for (const id of told) {
      const [body] = noteOf(c, id);
      assert.ok(body.includes(`→ master as ${c.row(id).mergeCandidate.sha}`) && body.includes(`at ${last.slice(0, 12)}`) && /after a restart/.test(body), body);
    }
    assert.deepStrictEqual([c.row('t1').closedOut, c.row('t2').closedOut, c.waits()], [true, true, []]);
  }));
}

test('t3038: _clearMergeBatch — a pair cut during its suite is dropped with its scratch checkout, and each ticket is tested alone', ahead(async () => {
  const c = await stoppedAt('suite');
  assert.deepStrictEqual([c.row('t1').mergeCandidate, c.row('t2').mergeCandidate, fs.existsSync(c.pairDir)], [{ batch: { tickets: ['t1', 't2'] } }, { batch: { tickets: ['t1', 't2'] } }, true], 'ENTER: cut while both ride');
  const file = await c.own({ deadline: Date.now() - 1 });
  await c.boot();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), fs.existsSync(c.pairDir), fs.existsSync(file), c.scratch()], [['t1', 't2'], ['Merge t2', 'Merge t1'], false, false, [1, 0]]);
}));

test('t3038: _candidateRunElsewhere — a live run of another Clodex under the name of the pair is seen from both rows, and once it is gone both go alone', ahead(async () => {
  const c = await stoppedAt('suite');
  await c.own({ deadline: Date.now() + 3_600_000 });
  await c.boot();
  assert.deepStrictEqual([c.asks(), fs.existsSync(c.pairDir), c.f.masterHead()], [[], true, c.before]);
  assert.deepStrictEqual(c.f.gated.filter((g) => /MERGE WAITING\]/.test(g.body) && g.body.includes(`${c.pairDir}.`)).map((g) => /^\[ticket (\S+) /.exec(g.body)[1]), ['t1', 't2']);
  await c.own({ deadline: Date.now() - 1 });
  for (const { fn } of c.retries.scheduled.splice(0)) await fn();
  await c.settle();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), fs.existsSync(c.pairDir)], [['t1', 't2'], ['Merge t2', 'Merge t1'], false]);
}));

for (const [what, unconfirmed, left] of [
  ['is gone', undefined, undefined],
  ['keeps only the job that may still run', { jobId: 'j9', peer: 'p1' }, [0, 'j9']],
]) {
  test(`t3038: _clearMergeBatch — the runner retry of a dropped pair ${what}`, ahead(async () => {
    const c = await stoppedAt('suite');
    const { m, tstore, team } = c.f;
    tstore.save(team.root, tstore.load(team.root).map((t) => (t.id === 't1' ? { ...t, mergeRetry: { ...RETRY, ...(unconfirmed ? { unconfirmed } : {}) } } : t)));
    assert.strictEqual(c.row('t1').mergeRetry.attempts, 3, 'ENTER: the count is on the row');
    m._boxRetryNow = () => 5000;
    await m._clearMergeBatch(team, 't1');
    const r = c.row('t1').mergeRetry;
    assert.deepStrictEqual(r && [r.attempts, r.unconfirmed.jobId], left);
    if (r) assert.deepStrictEqual([r.since, r.nextAt], [5000, 5000]);
  }));
}

const lockWaits = (c) => {
  let clock = 1_000_000;
  c.f.m._mergeRetryNow = () => clock;
  c.tick = (ms = 1000) => { clock += ms; };
  c.defer = async (ids) => {
    plantLock(c.repo);
    for (const id of ids) { await c.go([id]); c.tick(); }
    assert.deepStrictEqual(ids.map((id) => c.row(id).mergeWaiting), ids.map(() => 'suite-in-flight'), 'ENTER: every one of them waits for the lock');
    assert.deepStrictEqual(c.retries.scheduled.length, ids.length, 'ENTER: one timer each');
  };
  c.fire = async (timers = c.retries.scheduled.splice(0)) => { for (const { fn } of timers) { fn(); await c.settle(); } };
  c.requeued = () => c.f.logs.filter((l) => /lock free: .* requeued, oldest first/.test(l.msg)).map((l) => /oldest first \((.*)\)$/.exec(l.msg)[1]);
  return c;
};
const FIVE = ['Merge t5', 'Merge t4', 'Merge t3', 'Merge t2', 'Merge t1'];

test('t3144: _requeueLockWaits — four tickets on lock timers come back with the newly accepted one that finds the lock free, so the runs are t1+t2, t3+t4, t5', ahead(async () => {
  const c = lockWaits(pair(['green'], { more: [3, 4, 5] }));
  await c.defer(['t2', 't3', 't4', 't5']);
  clearLock(c.repo);
  await c.go(['t1']);
  assert.deepStrictEqual([c.asks(), c.requeued()], [['t1+t2', 't3+t4', 't5'], ['t2, t3, t4, t5']]);
  await c.fire();
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.f.esc().length, c.waits(), c.f.landed().length], [['t1+t2', 't3+t4', 't5'], FIVE, 0, [], 5], 'the timers that fire later requeue nothing');
  nobodyBlamed(c);
}));

test('t3144: _requeueLockWait — the ticket deferred first goes in the first run after the lock frees, also when another ticket\'s timer fires first', ahead(async () => {
  const c = lockWaits(pair(['green'], { more: [3, 4, 5] }));
  await c.defer(['t1', 't2', 't3', 't4', 't5']);
  clearLock(c.repo);
  const [first, second, ...rest] = c.retries.scheduled.splice(0);
  await c.fire([second]);
  assert.deepStrictEqual([c.asks(), c.requeued()], [['t2+t1', 't3+t4', 't5'], ['t1, t3, t4, t5']]);
  await c.fire([first, ...rest]);
  assert.deepStrictEqual([c.asks(), c.trunkMerges(), c.f.esc().length, c.waits()], [['t2+t1', 't3+t4', 't5'], ['Merge t5', 'Merge t4', 'Merge t3', 'Merge t1', 'Merge t2'], 0, []]);
  nobodyBlamed(c);
}));

test('t3144: _requeueLockWaits — with merge-batch off the order is still the first deferral, one ticket per run', ahead(async () => {
  const c = lockWaits(pair(['green'], { batch: null, more: [3] }));
  await c.defer(['t2', 't3']);
  await c.fire([c.retries.scheduled.shift()]);
  assert.deepStrictEqual([c.row('t2').mergeWaiting, c.retries.scheduled.length], ['suite-in-flight', 2], 'ENTER: t2 met the lock again and is now listed after t3');
  clearLock(c.repo);
  await c.go(['t1']);
  await c.fire();
  assert.deepStrictEqual([c.asks(), c.requeued(), c.trunkMerges(), c.f.esc().length, c.waits()], [['t1', 't2', 't3'], ['t2, t3'], ['Merge t3', 'Merge t2', 'Merge t1'], 0, []]);
  nobodyBlamed(c);
}));
