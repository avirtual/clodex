'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { git, bootLoop } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');
const realGit = require('../git-worktree');

const asRoot = process.getuid && process.getuid() === 0 ? 'runs as root, which a read-only folder does not stop' : false;

async function lockedRepo(fn) {
  const c = candidateFixture(['green'], { bootTeams: true });
  const parent = fs.realpathSync(mkTmpRoot('clodex-locked-'));
  const real = path.join(parent, 'repo');
  fs.renameSync(c.repo.dir, real);
  fs.symlinkSync(real, c.repo.dir);
  fs.chmodSync(parent, 0o500);
  try { await fn(c, real); } finally { fs.chmodSync(parent, 0o700); }
}

test('t3063: a team root that is a link inside a read-only folder has its scratch beside the real checkout', { skip: asRoot }, async () => {
  const c = candidateFixture(['green']);
  const { f, repo } = c;
  const real = fs.realpathSync(repo.dir);
  const locked = mkTmpRoot('clodex-locked-');
  const link = path.join(locked, 'work');
  fs.symlinkSync(real, link);
  f.tstore.save(link, f.tstore.load(f.team.root));
  f.team.root = link;
  fs.chmodSync(locked, 0o500);
  try { await c.run(); } finally { fs.chmodSync(locked, 0o700); }
  assert.deepStrictEqual(c.asked.map((o) => o.dir), [`${real}-merge-candidate-t1`]);
  assert.deepStrictEqual([f.masterHead(), f.landed().length, f.esc().length], [c.built[0].sha, 1, 0]);
});

test('t3063: the default layout places the scratch beside the checkout and names no scratch in the notice', async () => {
  const c = candidateFixture(['green']);
  await c.run();
  assert.deepStrictEqual(c.asked.map((o) => o.dir), [`${fs.realpathSync(c.repo.dir)}-merge-candidate-t1`]);
  assert.strictEqual(c.f.landed().length, 1);
  assert.doesNotMatch(c.f.landed()[0].body, /scratch checkout/);
});

test('t3063: when the folder beside the checkout cannot be written the scratch goes to the app folder and the notice names it', { skip: asRoot }, async () => {
  await lockedRepo(async (c, real) => {
    await c.run();
    const spare = path.join(c.f.m._candidateFallbackDir(real), 'merge-candidate-t1');
    assert.ok(spare.startsWith(path.join(fs.realpathSync(c.f.home), 'scratch')), spare);
    assert.deepStrictEqual(c.asked.map((o) => o.dir), [spare]);
    assert.deepStrictEqual([c.f.masterHead(), c.f.landed().length, fs.existsSync(spare)], [c.built[0].sha, 1, false]);
    assert.ok(c.f.landed()[0].body.includes(`in scratch checkout ${spare}`), c.f.landed()[0].body);
  });
});

test('t3063: a scratch that can be made in neither folder escalates, naming both, with master untouched', { skip: asRoot }, async () => {
  await lockedRepo(async (c, real) => {
    fs.writeFileSync(path.join(c.f.home, 'scratch'), 'in the way\n');
    await c.run();
    const spare = path.join(c.f.m._candidateFallbackDir(real), 'merge-candidate-t1');
    assert.deepStrictEqual([c.f.masterHead(), c.f.esc().length], [c.before, 1]);
    const { body } = c.f.esc()[0];
    assert.ok(body.includes(`${real}-merge-candidate-t1`) && body.includes(spare), body);
  });
});

async function plantScratch(c, dir, deadline) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(c.repo.dir, ['worktree', 'add', '-q', '--detach', dir, 'master']);
  return ownerAt(c, dir, deadline);
}

async function ownerAt(c, dir, deadline) {
  const file = await realGit.candidateOwnerFile({ repoTop: c.repo.dir, dir });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ owner: { host: 'another-mac', hostId: 'x', pid: 1, instance: 'y', deadline } }));
  return file;
}

test('t3063: the boot cleanup removes a dead owner\'s scratch from the app folder, single and pair', async () => {
  const c = candidateFixture(['green'], { bootTeams: true });
  const spare = c.f.m._candidateFallbackDir(fs.realpathSync(c.repo.dir));
  const gone = ['merge-candidate-t7', 'merge-candidate-t8-t9'].map((leaf) => path.join(spare, leaf));
  const mine = path.join(spare, 'merge-candidate-mine');
  const files = [];
  for (const dir of [...gone, mine]) files.push(await plantScratch(c, dir, Date.now() - 1));
  await bootLoop(c.f);
  assert.deepStrictEqual([...gone, ...files.slice(0, 2)].map((p) => fs.existsSync(p)), [false, false, false, false]);
  assert.deepStrictEqual([fs.existsSync(mine), fs.existsSync(files[2])], [true, true]);
});

test('t3063: a live owner\'s scratch in the app folder is found although the folder beside the checkout can be written', async () => {
  const c = candidateFixture(['green']);
  const { m, team } = c.f;
  const spare = path.join(m._candidateFallbackDir(fs.realpathSync(c.repo.dir)), 'merge-candidate-t1');
  fs.mkdirSync(path.dirname(spare), { recursive: true });
  const file = await ownerAt(c, spare, Date.now() + 3_600_000);
  const found = await m._candidateScratch(team, 't1');
  assert.deepStrictEqual([found.dir, found.ownerFile], [spare, file]);
  assert.strictEqual(await m._candidateRunElsewhere(team, 't1'), true);
});
