'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { SUITE_STUBS, holdOf, history, hostHoldFor } = require('./lib/ticket-auto-merge-fixture');
const fixture = require('./lib/merge-candidate-fixture');
const { testMergeHold } = require('./lib/merge-hold-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');

const REDS = ['the merge broke this', 'and this one too'];
const candidateFixture = (suites, over = {}) => fixture.candidateFixture(suites, { ...over, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined } });
const reject = (c) => c.f.m._taskReject(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'reject', id: 't1', body: 'not yet' }, () => {});
const toLead = (c) => {
  const row = c.f.one();
  assert.deepStrictEqual([row.state, row.mergeError, row.sentBackBy, c.f.esc().length], ['done', 'trunk-red', undefined, 1]);
  return c.f.esc()[0].body;
};
const toHand = (c) => {
  const row = c.f.one();
  assert.deepStrictEqual([row.state, row.mergeError, row.sentBackBy, c.f.esc().length], ['open', undefined, 'suite', 0]);
  return c.f.gated.filter((g) => g.target === 'team-hand').pop().body;
};
const untouched = (c) => {
  const owners = `${c.repo.dir}/.git/clodex/merge-candidates`;
  assert.deepStrictEqual([c.f.masterHead(), c.published.length, holdOf(c.repo), c.f.one().mergeWaiting, c.f.one().mergeCandidate], [c.before, 0, null, undefined, undefined]);
  assert.deepStrictEqual([c.scratch(), fs.readdirSync(owners)], [[1, 0], []]);
};

for (const suites of [['redTruncated'], ['red', 'redTruncated'], ['redTruncated', 'red']]) {
  test(`t3027: _sendBackBySuite — ${suites.join(' then ')}: a run that may not name every failing test is not blamed on the trunk`, async () => {
    const c = candidateFixture(suites);
    const holds = testMergeHold();
    const key = await holds.keyFor(c.repo.dir, 'master');
    fs.mkdirSync(`${c.repo.dir}/.git/clodex/merge-holds`, { recursive: true });
    assert.strictEqual(holds.recordResult(key, { merge: { team: 'team', ticket: 't8' }, by: 'x', result: { sha: c.before, at: 1, failing: REDS } }).ok, true);
    await c.run();
    assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [2, 0]);
    toHand(c);
    untouched(c);
  });
}

test('t3027: _trunkUnderRed — a double red with incomplete names does not spend a trunk run', async () => {
  const c = candidateFixture(['redTruncated'], { pre: 'red' });
  await c.run();
  assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [2, 0]);
  toHand(c);
});

test('t3027: _trunkUnderRed, _inCandidateScratch — with no result on record the trunk tip is measured once in the scratch checkout; the shared failures go to the lead, and a retry does not measure it again', async () => {
  const c = candidateFixture(['red'], { pre: 'red' });
  await c.run();
  const [run] = c.trunkRuns();
  assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [2, 1]);
  assert.deepStrictEqual([run.head, run.cwd === fs.realpathSync(c.repo.dir), fixture.isCandidate(run.cwd), run.sha, run.base, run.waiting], [c.before, false, true, undefined, undefined, 'testing-candidate']);
  const body = toLead(c);
  for (const part of [...REDS, `The suite also ran once on master at ${c.before.slice(0, 12)}, without the branch`, '[agent:task retry t1]']) assert.ok(body.includes(part), `${part}\n${body}`);
  assert.deepStrictEqual(history(c.repo).map((l) => [l.ticket, l.result.sha, l.result.failing]), [['t1', c.before, REDS]]);
  untouched(c);

  const said = [];
  await c.f.m._taskRetry(c.f.m.sessions.get('lead'), c.f.team, { type: 'task', sub: 'retry', id: 't1', body: '' }, (t) => said.push(t), (t) => said.push(t));
  await c.f.m._mergeChain;
  assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length, c.f.one().mergeError, c.f.esc().length], [4, 1, 'trunk-red', 2], said.join('\n'));
});

for (const [pre, failing, note] of [
  ['green', [], /The suite also ran once on master at [0-9a-f]{12}, without the branch: 5\/5 passing, 0 failing \(exit 0\)\./],
  ['redcount', ['the merge broke this'], /The suite also ran once on master at [0-9a-f]{12}, without the branch: .*FAILING: the merge broke this\./],
]) {
  test(`t3027: _trunkUnderRed — a trunk measured ${pre} leaves a failure new to the merge, which goes back to the hand`, async () => {
    const c = candidateFixture(['red'], { pre });
    await c.run();
    assert.match(toHand(c), note);
    assert.deepStrictEqual([c.trunkRuns().length, history(c.repo).map((l) => l.result.failing)], [1, [failing]]);
    untouched(c);
  });
}

for (const [pre, why] of [['crash', /no usable result: .*TOTALS/], ['redTruncated', /no usable result: .*list of failing tests may be incomplete/]]) {
  test(`t3027: _trunkUnderRed — a trunk run ending ${pre} decides nothing, and that commit is not measured a second time`, async () => {
    const c = candidateFixture(['red'], { pre });
    await c.run();
    assert.match(toHand(c), why);
    assert.deepStrictEqual([c.trunkRuns().length, history(c.repo).map((l) => l.result.failing)], [1, [null]]);
    c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), state: 'done', verdict: 'ACCEPT', sentBackBy: undefined }]);
    await c.run();
    assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [4, 1]);
    assert.match(toHand(c), why);
  });
}

test('t3027: _trunkUnderRed — a reject while the trunk is measured stops that run and nothing more is said', async () => {
  const c = candidateFixture(['red'], { pre: 'hang', extraDeps: { ticketSuiteTimeoutMs: 5000 }, onTrunk: (x) => setImmediate(() => reject(x)) });
  const real = c.f.m._runCandidateSuite;
  let suite = null;
  c.f.m._runCandidateSuite = async function run(...a) { const r = await real.apply(this, a); suite = r.suite; return r; };
  await c.run();
  assert.deepStrictEqual([c.trunkRuns().length, suite.cancelled], [1, 'rejected'], 'the run was stopped, it did not end by itself');
  assert.deepStrictEqual([c.f.one().state, c.f.one().reworkRound, c.f.one().sentBackBy, c.f.esc().length], ['open', 1, undefined, 0]);
  untouched(c);
});

test('t3027: _trunkUnderRed — a restart waiting after the second red keeps the merge queued and starts no trunk run', async () => {
  const c = candidateFixture(['red'], { pre: 'red', during: ({ f }, n) => { if (n === 2) hostHoldFor(f).onWaitEvent({ phase: 'armed', requesters: ['lead'] }); } });
  await c.run();
  assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length, c.f.one().state, c.f.one().mergeWaiting, c.f.m._mergeHostHeld.size, c.scratch()], [2, 0, 'done', 'queued', 1, [1, 0]]);
});

test('t3027: homeRunNext — the notice of a trunk run on this host does not promise to publish anything', () => {
  const c = candidateFixture(['green']);
  c.f.m._announceHomeRun(c.f.team, c.f.one(), { fallback: 'runner unreachable', why: 'gone' }, { cwd: '/scratch', startedAt: new Date().toISOString(), opts: { merge: true, kind: 'candidate', preMerge: true, site: c.repo.dir } });
  const { body } = c.f.gated.pop();
  assert.match(body, /This run is on the trunk commit a failed would-be merge was built on[\s\S]*Nothing is merged either way/);
  assert.doesNotMatch(body, /publishes/);
});

for (const [what, over] of [
  ['the runner gives up its wait for the suite lock', { onTrunk: (c) => { if (c.trunkRuns().length === 1) fs.writeFileSync(`${c.trunkRuns()[0].cwd}/scripts/run-tests.js`, SUITE_STUBS.lockRefused); } }],
  ['the runner could not be spawned', { onTrunk: (c) => { if (c.trunkRuns().length === 1) throw new Error('spawn EAGAIN'); } }],
]) {
  test(`t3034: _trunkUnderRed — ${what}: no test ran, so the trunk is measured again by the next double red`, async () => {
    const c = candidateFixture(['red'], { ...over, pre: 'red' });
    await c.run();
    assert.match(toHand(c), /gave no usable result: /);
    assert.deepStrictEqual([c.trunkRuns().length, fs.existsSync(`${c.repo.dir}/.git/clodex/merge-holds/history.jsonl`)], [1, false]);
    c.f.tstore.save(c.f.team.root, [{ ...c.f.one(), state: 'done', verdict: 'ACCEPT', sentBackBy: undefined }]);
    await c.run();
    assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [4, 2]);
    toLead(c);
  });
}

test('t3034: NEVER_RAN_RE — it matches each refusal the runner writes before its first test', () => {
  const [, re] = /const NEVER_RAN_RE = \/(.+)\/;\n/.exec(fs.readFileSync(require.resolve('../team-tickets'), 'utf8'));
  const runner = fs.readFileSync(require.resolve('../scripts/run-tests.js'), 'utf8');
  const said = [...runner.matchAll(/(?:refuse|die)\(['`]((?:could not|another suite)[^'`$]*)/g)].map((m) => m[1]);
  assert.ok(said.length >= 8 && said.some((s) => s.startsWith('another suite')), said.join('\n'));
  assert.deepStrictEqual(said.filter((s) => !new RegExp(re).test(`run-tests: ${s}`)), []);
  assert.ok(!new RegExp(re).test('run-tests: lock acquired after 4s'));
});

const asRoot = process.getuid && process.getuid() === 0 ? 'runs as root, which a read-only folder does not stop' : false;

async function onLinkedRoot(c, where, fn) {
  const real = fs.realpathSync(c.repo.dir);
  const parent = fs.realpathSync(mkTmpRoot('clodex-locked-'));
  let link;
  if (where === 'beside the real checkout') {
    link = path.join(parent, 'work');
    fs.symlinkSync(real, link);
    c.f.tstore.save(link, c.f.tstore.load(c.f.team.root));
    c.f.team.root = link;
    fs.chmodSync(parent, 0o500);
    try { await fn({ real, link }); } finally { fs.chmodSync(parent, 0o700); }
    return;
  }
  const moved = path.join(parent, 'repo');
  fs.renameSync(c.repo.dir, moved);
  fs.symlinkSync(moved, c.repo.dir);
  fs.chmodSync(parent, 0o500);
  try { await fn({ real: moved, link: c.repo.dir }); } finally { fs.chmodSync(parent, 0o700); }
}

async function knownRed(c, names) {
  const holds = testMergeHold();
  const key = await holds.keyFor(c.repo.dir, 'master');
  fs.mkdirSync(`${fs.realpathSync(c.repo.dir)}/.git/clodex/merge-holds`, { recursive: true });
  assert.strictEqual(holds.recordResult(key, { merge: { team: 'team', ticket: 't8' }, by: 'x', result: { sha: c.before, at: 1, failing: names } }).ok, true);
}

for (const where of ['beside the real checkout', 'in the app folder']) {
  for (const spelling of ['real', 'link']) {
    test(`t3067: a test recorded red on the trunk under the ${spelling} spelling stays known on a linked root, candidate ${where}`, { skip: asRoot }, async () => {
      const c = candidateFixture(['namesItsPath']);
      await onLinkedRoot(c, where, async (spelled) => {
        await knownRed(c, [`${spelled[spelling]}/a.test.js`]);
        await c.run();
      });
      assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [2, 0]);
      toLead(c);
    });
  }

  test(`t3067: a failure that is not on record for the trunk is still new on a linked root, candidate ${where}`, { skip: asRoot }, async () => {
    const c = candidateFixture(['namesItsPath']);
    await onLinkedRoot(c, where, async ({ real }) => {
      await knownRed(c, [`${real}/b.test.js`]);
      await c.run();
    });
    toHand(c);
  });

  test(`t3067: a trunk run records its failing names under the resolved spelling of a linked root, candidate ${where}`, { skip: asRoot }, async () => {
    const c = candidateFixture(['namesItsPath'], { pre: 'namesItsPath' });
    let want;
    await onLinkedRoot(c, where, async ({ real }) => {
      want = [[`${real}/a.test.js`]];
      await c.run();
    });
    assert.deepStrictEqual(history(c.repo).map((l) => l.result.failing), want);
    toLead(c);
  });
}

test('t3067: on the default layout a test recorded red on the trunk under the checkout path stays known', async () => {
  const c = candidateFixture(['namesItsPath']);
  await knownRed(c, [`${c.repo.dir}/a.test.js`]);
  await c.run();
  toLead(c);
});

for (const [what, suites, known] of [
  ['both candidate runs name the runner box, the trunk record this host', ['boxPath', 'boxPath'], (c) => `${c.repo.dir}/a.test.js`],
  ['both candidate runs name this host, the trunk record the runner box', ['namesItsPath', 'namesItsPath'], () => '/job/tree/a.test.js'],
  ['the first candidate run names the runner box and the second this host', ['boxPath', 'namesItsPath'], (c) => `${c.repo.dir}/a.test.js`],
  ['the first candidate run names this host and the second the runner box', ['namesItsPath', 'boxPath'], () => '/job/tree/a.test.js'],
]) {
  test(`t3111: _checkoutNames — a test already red on the trunk is known when ${what}`, async () => {
    const c = candidateFixture(suites);
    await knownRed(c, [known(c)]);
    await c.run();
    assert.deepStrictEqual([c.candidateRuns().length, c.trunkRuns().length], [2, 0]);
    assert.match(toLead(c), /FAILING in both runs: \S*\/a\.test\.js/);
    untouched(c);
  });
}
