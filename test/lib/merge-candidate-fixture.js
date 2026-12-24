'use strict';

const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { git, landingFixture, worktreeCount, SUITE_STUBS, captureRetries } = require('./ticket-auto-merge-fixture');
const realGit = require('../../git-worktree');

const isCandidate = (dir) => /[-/]merge-candidate-t\d+(?:-t\d+)?$/.test(String(dir));

function plant(dir, suite) {
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'run-tests.js'), SUITE_STUBS[suite]);
}

function candidateFixture(suites, { lane = 'candidate', root = 'green', during = () => {}, onTrunk = () => {}, gitOver = {}, ...over } = {}) {
  const built = [];
  const asked = [];
  const published = [];
  const runs = [];
  const candidateRuns = () => runs.filter((r) => isCandidate(r.cwd) && !r.trunk);
  const trunkRuns = () => runs.filter((r) => r.trunk);
  const spawn = (...a) => {
    if (String((a[1] || [])[0]).endsWith('run-tests.js')) {
      const { cwd, env } = a[2];
      const run = { cwd, head: git(cwd, ['rev-parse', 'HEAD']), sha: env.CLODEX_MERGE_SHA, base: env.CLODEX_MERGE_BASE, kind: env.CLODEX_SUITE_KIND, waiting: c.f.one().mergeWaiting };
      if (isCandidate(cwd) && !built.some((b) => b.sha === run.head)) run.trunk = true;
      runs.push(run);
      if (run.trunk) onTrunk(c);
      else if (isCandidate(cwd)) {
        const n = candidateRuns().length;
        plant(cwd, suites[Math.min(n, suites.length) - 1]);
        during(c, n);
      }
    }
    return cp.spawn(...a);
  };
  const c = { asked, built, published, runs, candidateRuns, trunkRuns };
  Object.assign(c, landingFixture(root, {
    ...over,
    extraDeps: { ...over.extraDeps, childProcess: { ...cp, spawn } },
    gitOver: {
      buildMergeCandidate: async (o) => {
        asked.push(o);
        const r = await realGit.buildMergeCandidate(o);
        built.push(r);
        if (r.ok) plant(r.dir, 'green');
        return r;
      },
      publishMergeCandidate: async (o) => {
        published.push({ ...o, row: c.f.one(), trunk: c.f.masterHead() });
        return realGit.publishMergeCandidate(o);
      },
      ...gitOver,
    },
  }));
  c.f.team.mergeLane = lane;
  c.retries = captureRetries(c.f);
  c.scratch = () => [worktreeCount(c.repo), fs.readdirSync(path.dirname(c.repo.dir)).filter((n) => n.startsWith(`${path.basename(c.repo.dir)}-merge-candidate-`)).length];
  c.operatorCommit = (file) => {
    fs.writeFileSync(path.join(c.repo.dir, file), 'by the operator\n');
    git(c.repo.dir, ['add', file]);
    git(c.repo.dir, ['commit', '-q', '-m', `operator: ${file}`]);
    return c.f.masterHead();
  };
  return c;
}

module.exports = { candidateFixture, isCandidate };
