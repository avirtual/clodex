'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, holdOf, undecidedMerge } = require('./lib/ticket-auto-merge-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');

const asRoot = process.getuid && process.getuid() === 0 ? 'runs as root, which a read-only folder does not stop' : false;

function preMergeRun(pre) {
  const c = undecidedMerge({ gate: 'off' }, { homes: ['oldRed'], pre });
  const seen = [];
  const real = c.f.m._runTicketSuite;
  c.f.m._runTicketSuite = async function (team, ticket, runIn, opts) {
    if (opts && opts.preMerge) seen.push({ runIn, recorded: holdOf(c.repo).preMerge.tree });
    return real.call(this, team, ticket, runIn, opts);
  };
  c.seen = seen;
  c.leaf = () => `pre-merge-${git(c.repo.dir, ['log', '--merges', '-1', '--format=%H', '--grep=^Merge t1:', 'master']).slice(0, 12)}`;
  return c;
}

async function lockedRealParent(c, fn) {
  const parent = fs.realpathSync(mkTmpRoot('clodex-locked-'));
  const real = path.join(parent, 'repo');
  fs.renameSync(c.repo.dir, real);
  fs.symlinkSync(real, c.repo.dir);
  fs.chmodSync(parent, 0o500);
  try { await fn(real); } finally { fs.chmodSync(parent, 0o700); }
}

test('t3065: a team root that is a link inside a read-only folder has its pre-merge checkout beside the real checkout', { skip: asRoot }, async () => {
  const c = preMergeRun('oldRed');
  const { f, repo } = c;
  const real = fs.realpathSync(repo.dir);
  const locked = mkTmpRoot('clodex-locked-');
  const link = path.join(locked, 'work');
  fs.symlinkSync(real, link);
  f.tstore.save(link, f.tstore.load(f.team.root));
  f.team.root = link;
  fs.chmodSync(locked, 0o500);
  try { await c.run(); } finally { fs.chmodSync(locked, 0o700); }
  const tree = `${real}-${c.leaf()}`;
  assert.deepStrictEqual(c.seen, [{ runIn: tree, recorded: tree }]);
  assert.deepStrictEqual([holdOf(repo).cause.code, fs.existsSync(tree)], ['trunk-red', false]);
  assert.doesNotMatch(f.esc()[0].body, /scratch checkout/);
});

test('t3065: the default layout places the pre-merge checkout beside the checkout and names no scratch in the notice', async () => {
  const c = preMergeRun('green');
  await c.run();
  const tree = `${c.repo.dir}-${c.leaf()}`;
  assert.deepStrictEqual(c.seen, [{ runIn: tree, recorded: tree }]);
  assert.strictEqual(c.f.esc().length, 1);
  assert.match(c.f.esc()[0].body, /so the suite ran there before the revert: /);
  assert.doesNotMatch(c.f.esc()[0].body, /scratch checkout/);
});

for (const [pre, says] of [
  ['green', (spare) => `so the suite ran there before the revert, in scratch checkout ${spare}: `],
  ['oldRed', (spare) => `That result is from a run, in scratch checkout ${spare}`],
  ['crash', (spare, usual) => `The scratch checkout was ${spare}, not ${usual}, whose folder is not writable`],
]) {
  test(`t3065: when the folder beside the checkout cannot be written the pre-merge run (${pre}) is in the app folder and the notice names it`, { skip: asRoot }, async () => {
    const c = preMergeRun(pre);
    await lockedRealParent(c, async (real) => {
      await c.run();
      const spare = path.join(c.f.m._candidateFallbackDir(real), c.leaf());
      assert.ok(spare.startsWith(path.join(fs.realpathSync(c.f.home), 'scratch')), spare);
      assert.deepStrictEqual(c.seen, [{ runIn: spare, recorded: spare }]);
      assert.strictEqual(fs.existsSync(spare), false);
      const { body } = c.f.esc()[0];
      assert.ok(body.includes(says(spare, `${real}-${c.leaf()}`)), body);
    });
  });
}

test('t3065: a pre-merge checkout that can be made in neither folder keeps the merge and names both', { skip: asRoot }, async () => {
  const c = preMergeRun('green');
  await lockedRealParent(c, async (real) => {
    fs.writeFileSync(path.join(c.f.home, 'scratch'), 'in the way\n');
    await c.run();
    const spare = path.join(c.f.m._candidateFallbackDir(real), c.leaf());
    assert.deepStrictEqual([c.seen, holdOf(c.repo).cause.code], [[], 'pre-merge-unmeasured']);
    const { body } = c.f.esc()[0];
    assert.ok(body.includes('no scratch checkout of it could be made') && body.includes(spare) && body.includes(`${real}-${c.leaf()}`), body);
  });
});
