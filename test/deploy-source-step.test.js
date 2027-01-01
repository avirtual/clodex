const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'peering', 'clodex-deploy.sh'), 'utf8');
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-source-')));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const ENV = {
  PATH: process.env.PATH,
  HOME: ROOT,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CEILING_DIRECTORIES: ROOT,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

function cutSourceBlock() {
  const lines = SCRIPT.split('\n');
  const from = lines.indexOf('step source');
  const to = lines.indexOf('ok source');
  const step = lines.slice(from + 1, to);
  const start = step.indexOf('if [ -d "$SRC_DIR/.git" ]; then');
  const end = step.indexOf('fi', start + 1);
  return step.slice(start, end + 1).join('\n');
}

function scriptText() {
  const block = cutSourceBlock();
  for (const needle of ['fetch --quiet origin', 'reset --hard', 'git clone']) {
    assert.ok(block.includes(needle), `ENTER: the cut block holds ${needle}`);
  }
  const fail = SCRIPT.split('\n').find((l) => l.startsWith('fail() {'));
  assert.ok(fail, 'ENTER: the fail line was found');
  return ['set -u', fail, block, 'echo "::ok"', ''].join('\n');
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.strictEqual(r.status, 0, `fixture git ${args[0]} failed`);
  return r.stdout.trim();
}

function fixture(id) {
  const dir = path.join(ROOT, id);
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  const src = path.join(dir, 'src');
  fs.mkdirSync(dir);
  git(dir, 'init', '--quiet', '--bare', '--initial-branch=master', remote);
  git(dir, 'init', '--quiet', '--initial-branch=master', seed);
  const commit = (message) => {
    git(seed, 'commit', '--quiet', '--allow-empty', '-m', message);
    return git(seed, 'rev-parse', 'HEAD');
  };
  const c1 = commit('c1');
  git(seed, 'tag', 'v1.0.0');
  git(seed, 'push', '--quiet', remote, 'master', 'v1.0.0');
  git(dir, 'clone', '--quiet', remote, src);
  const c2 = commit('c2');
  git(seed, 'push', '--quiet', remote, 'master');
  git(seed, 'checkout', '--quiet', '-b', 'feat', c1);
  const f = commit('f');
  git(seed, 'push', '--quiet', remote, 'feat');
  git(seed, 'checkout', '--quiet', '--detach', c1);
  const p = commit('p');
  git(seed, 'push', '--quiet', remote, `${p}:refs/pull/7/head`);
  return { dir, remote, src, c1, c2, f };
}

function refsOf(src) {
  return git(src, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').sort();
}

function headOf(src) {
  const r = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: src, env: ENV, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  return { sha: git(src, 'rev-parse', 'HEAD'), branch: r.status === 0 ? r.stdout.trim() : null };
}

function runStep(fx, branch) {
  const rel = path.relative(ROOT, fx.src);
  assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel), 'SRC_DIR is under the temp root');
  assert.ok(fs.existsSync(path.join(fx.src, '.git')), 'SRC_DIR holds a checkout');
  const r = spawnSync('/bin/bash', ['-c', scriptText()], {
    cwd: fx.dir,
    env: { ...ENV, SRC_DIR: fx.src, BRANCH: branch, REPO_URL: fx.remote },
    encoding: 'utf8',
    timeout: 30000,
    killSignal: 'SIGKILL',
  });
  return { status: r.status, lines: r.stdout.split('\n') };
}

const ACCEPTED = [
  { id: 'G1', branch: 'master', tip: 'c2' },
  { id: 'G2', branch: 'feat', tip: 'f' },
];

const MARKER = path.join(ROOT, 'upload-pack-ran');

function uploadPackValue() {
  const program = path.join(ROOT, 'upload-pack.sh');
  fs.writeFileSync(program, `#!/bin/sh\n: > '${MARKER}'\nexit 1\n`, { mode: 0o755 });
  return `--upload-pack=${program}`;
}

const REFUSED = [
  { id: 'R1', branch: () => 'refs/pull/7/head' },
  { id: 'R2', branch: () => '+refs/pull/7/head:refs/heads/x' },
  { id: 'R3', branch: () => 'master:other' },
  { id: 'R4', branch: () => '+refs/pull/7/head:refs/remotes/origin/master' },
  { id: 'R5', branch: uploadPackValue },
  { id: 'R6', branch: () => 'v1.0.0' },
  { id: 'R7', branch: (fx) => fx.c2 },
  { id: 'R8', branch: () => 'HEAD' },
];

for (const row of ACCEPTED) {
  test(`source step over a checkout updates to the branch (${row.id})`, () => {
    const fx = fixture(row.id);
    const run = runStep(fx, row.branch);
    assert.strictEqual(run.status, 0);
    assert.ok(run.lines.includes('::ok'));
    assert.deepStrictEqual(headOf(fx.src), { sha: fx[row.tip], branch: row.branch });
  });
}

for (const row of REFUSED) {
  test(`source step over a checkout refuses a non-branch value (${row.id})`, () => {
    const fx = fixture(row.id);
    const before = refsOf(fx.src);
    assert.ok(before.some((l) => l.startsWith('refs/remotes/origin/master ')), 'ENTER: the clone tracks master');
    fs.rmSync(MARKER, { force: true });
    const run = runStep(fx, row.branch(fx));
    assert.deepStrictEqual({
      status: run.status,
      failed: run.lines.includes('::fail source git-fetch-failed'),
      reasons: run.lines.filter((l) => l.startsWith('::fail ')),
      ok: run.lines.includes('::ok'),
      head: headOf(fx.src),
      refs: refsOf(fx.src),
      marker: fs.existsSync(MARKER),
    }, {
      status: 1,
      failed: true,
      reasons: ['::fail source git-fetch-failed'],
      ok: false,
      head: { sha: fx.c1, branch: 'master' },
      refs: before,
      marker: false,
    });
  });
}
