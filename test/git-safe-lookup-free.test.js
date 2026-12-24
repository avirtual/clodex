'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { safeGitArgsFor, lazyFetchPrefix } = require('../git-safe');
const { git } = require('../git-worktree');
const { materialize, keepRefs } = require('../suite-snapshot');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { hookBlock, hookGitPath } = require('./lib/git-config-hooks');

const ALT_REFS = `core.alternateRefsCommand=git --git-dir="$1" for-each-ref --format='%(objectname)' #`;
const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.co', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.co' };

const CONFIG_PREFIX = () => [
  ...lazyFetchPrefix(), '-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=',
  '-c', 'core.sshCommand=ssh', '-c', 'core.pager=cat',
  '-c', 'log.showSignature=false', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'gpg.program=', '-c', 'gpg.ssh.program=',
  '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'fetch.all=false',
  '-c', 'protocol.ext.allow=never', '-c', 'protocol.git.allow=never', '-c', 'gpg.x509.program=', '-c', 'gpg.openpgp.program=',
  '-c', 'merge.verifySignatures=false', '-c', 'pull.verifySignatures=false',
  '-c', 'diff.ignoreSubmodules=all', '-c', 'status.submoduleSummary=false', '-c', 'submodule.recurse=false', '-c', 'fetch.recurseSubmodules=no', '-c', 'push.recurseSubmodules=no',
  '-c', ALT_REFS,
];

const RUNNER = ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.splitIndex=false'];

const LISTED = [
  [...RUNNER, 'ls-tree', '-r', '-l', '-z', 'side'],
  [...RUNNER, 'for-each-ref', '--format=%(refname)', 'refs/keep/job/'],
  ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
  ['rev-parse', '--verify', '-q', '--end-of-options', 'side^{tree}'],
  ['rev-parse', '--short', 'HEAD'],
  ['rev-parse', '--abbrev-ref', 'HEAD'],
  ['rev-parse', '--symbolic-full-name', 'side'],
  ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-path', 'index'],
  ['rev-parse', '--is-inside-work-tree'],
  ['rev-parse', '--verify', '--quiet', ':0:f'],
  ['merge-base', 'main', 'side'],
  ['merge-base', '--all', 'main', 'side'],
  ['merge-base', '--is-ancestor', 'base', 'side'],
  ['for-each-ref', '--format=%(refname)', 'refs/heads/'],
  ['for-each-ref', '--format=%(refname:short)', 'refs/heads'],
  ['symbolic-ref', '--quiet', '--short', 'HEAD'],
  ['symbolic-ref', '-q', 'HEAD'],
  ['rev-list', '--count', 'main..side'],
  ['rev-list', '--count', '--merges', 'side', '^main'],
  ['rev-list', '--merges', '--parents', 'main..side'],
  ['rev-list', '--max-parents=0', 'side'],
  ['rev-list', '--first-parent', '-n', '16', 'side'],
  ['commit-tree', 'side^{tree}', '-p', 'side', '-m', 'snap'],
  ['ls-tree', '-r', '-l', '-z', 'side'],
];

const LOOKED_UP = [
  ['rev-parse', '--show-superproject-working-tree'],
  ['rev-parse', '--parseopt', '--', 'x'],
  ['rev-parse', '--git-path=index'],
  ['merge-base', '--fork-point', 'main', 'side'],
  ['for-each-ref', '--format=%(describe)'],
  ['for-each-ref', '--format=%(refname) %(*describe:tags)'],
  ['for-each-ref', '--format=%(signature:grade)'],
  ['for-each-ref', '--format=%(refname)', '--sort=signature:grade'],
  ['for-each-ref', '--format', '%(signature)'],
  ['symbolic-ref', 'HEAD', 'refs/heads/x'],
  ['symbolic-ref', '-q', 'HEAD', 'refs/heads/x'],
  ['symbolic-ref', '-d', 'refs/heads/x'],
  ['symbolic-ref', '-m', 'why', 'HEAD', 'refs/heads/x'],
  ['symbolic-ref'],
  ['rev-list', '--pretty=%G?', 'main'],
  ['rev-list', '--format=%(describe)', 'main'],
  ['rev-list', '--show-signature', 'main'],
  ['rev-list', '--alternate-refs'],
  ['rev-list', '--textconv', 'main'],
  ['rev-list', '--remerge-diff', 'main'],
  ['rev-list', '-p', 'main'],
  ['rev-list', '-Gx', 'main'],
  ['rev-list', '--filter=blob:none', '--objects', 'main'],
  ['rev-list', '--stdin'],
  ['rev-list', '--count', 'main', '--', 'f'],
  ['commit-tree', '-S', 'side^{tree}', '-m', 'x'],
  ['commit-tree', '--gpg-s', 'side^{tree}', '-m', 'x'],
  ['commit-tree', '-pS', 'side^{tree}'],
  ['commit-tree', 'side^{tree}', '-m', '-x'],
  ['ls-tree', '--format=%(path)', 'side'],
  ['update-ref', 'refs/heads/x', 'side'],
  ['update-ref', '-d', 'refs/heads/x'],
  ['cat-file', '-p', 'side'],
  ['cat-file', '--textconv', 'side:f'],
  ['cat-file', '--filters', 'side:f'],
  ['REV-PARSE', 'HEAD'],
  ['rev-parse ', 'HEAD'],
  ['-c', 'core.splitIndex=false', 'rev-parse', 'HEAD'],
  [...RUNNER, 'update-ref', 'refs/heads/x', 'side'],
  [...RUNNER, 'symbolic-ref', 'HEAD', 'refs/heads/x'],
  [...RUNNER, 'rev-list', '--all'],
  [...RUNNER, 'read-tree', 'side'],
  [...RUNNER, ...RUNNER, 'rev-parse', 'HEAD'],
  [...RUNNER, '-c', 'core.bare=false', 'rev-parse', 'HEAD'],
  [...RUNNER.slice(0, 4), 'rev-parse', 'HEAD'],
  [...RUNNER.slice(2), ...RUNNER.slice(0, 2), 'rev-parse', 'HEAD'],
  ['-c', 'core.autocrlf=true', ...RUNNER.slice(2), 'rev-parse', 'HEAD'],
  ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/tmp', '-c', 'core.splitIndex=false', 'rev-parse', 'HEAD'],
  RUNNER,
  ['-C', '/r', 'rev-parse', 'HEAD'],
  ['--git-dir', '/r', 'rev-parse', 'HEAD'],
  ['rev-parse', 7],
  ['diff', 'HEAD'],
  ['checkout', 'side'],
  ['status'],
  [],
];

function hasGit() {
  try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}

function baseRepo() {
  const repo = mkTmpRoot('clx-gitfree-');
  const run = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', env: { ...process.env, ...IDENT } });
  const write = (name, body) => fs.writeFileSync(path.join(repo, name), body);
  run('init', '-q', '-b', 'main');
  write('f', 'a\n');
  write('.gitattributes', 'f filter=evil diff=evil merge=evil\n');
  run('add', 'f', '.gitattributes');
  run('commit', '-qm', 'one');
  run('tag', 'base');
  run('checkout', '-q', '-b', 'side');
  write('f', 'side\n');
  run('commit', '-qam', 'side');
  run('checkout', '-q', 'main');
  write('f', 'main\n');
  run('commit', '-qam', 'main');
  return { repo, run, write };
}

function plantedRepo() {
  const made = baseRepo();
  const { repo, run, write } = made;
  const markers = mkTmpRoot('clx-gitfree-ran-');
  const touch = (name) => `touch '${path.join(markers, name)}'`;
  run('config', 'filter.evil.clean', `${touch('clean')}; cat`);
  run('config', 'filter.evil.smudge', `${touch('smudge')}; cat`);
  run('config', 'diff.evil.textconv', `f() { ${touch('textconv')}; cat "$1"; }; f`);
  run('config', 'merge.evil.driver', `${touch('merge')}; true`);
  write('f', 'dirty\n');
  const ran = () => fs.readdirSync(markers).sort();
  const reset = () => { for (const f of fs.readdirSync(markers)) fs.rmSync(path.join(markers, f)); };
  return { ...made, ran, reset };
}

function lookupRecorder() {
  const asked = [];
  const run = (file, argv, opts, cb) => {
    asked.push(argv.slice(argv.indexOf('-C')));
    process.nextTick(() => cb(null, 'local\0filter.evil.clean\0', ''));
  };
  return { asked, run };
}

const LOOKUP_ARGV = ['-C', '/r', 'config', '--null', '--show-scope', '--name-only', '--get-regexp', '^(filter|merge|hook|include|includeif|branch)\\.'];

test('every listed form skips the filter lookup and every other form of the same commands keeps it', async () => {
  for (const args of LISTED) {
    const { asked, run } = lookupRecorder();
    const argv = await safeGitArgsFor('/r', args, { run });
    assert.deepStrictEqual(asked, [], args.join(' '));
    assert.deepStrictEqual(argv.slice(-args.length - 2), ['-C', '/r', ...args]);
    assert.ok(!argv.some((a) => String(a).startsWith('filter.')), args.join(' '));
  }
  for (const args of LOOKED_UP) {
    const { asked, run } = lookupRecorder();
    const argv = await safeGitArgsFor('/r', args, { run });
    assert.deepStrictEqual(asked, [LOOKUP_ARGV], args.join(' '));
    assert.deepStrictEqual(argv.slice(0, 6), ['-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', '-c', 'filter.evil.process='], args.join(' '));
  }
  assert.deepStrictEqual([...new Set(LISTED.map(([c]) => c))].sort(),
    ['-c', 'commit-tree', 'for-each-ref', 'ls-tree', 'merge-base', 'rev-list', 'rev-parse', 'symbolic-ref'], 'ENTER: each listed command has a row');
});

function withEnv(vars, fn) {
  const prior = Object.keys(vars).map((k) => [k, process.env[k]]);
  Object.assign(process.env, vars);
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of prior) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
}

test('a listed command keeps the whole config prefix, in a repo with no filters', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo } = baseRepo();
  await withEnv({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, async () => {
    for (const args of LISTED) {
      assert.deepStrictEqual(await safeGitArgsFor(repo, args), [...CONFIG_PREFIX(), '-C', repo, ...args]);
    }
  });
});

test('no listed command runs a planted filter, textconv or merge driver, and raw diff and merge do', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo, run, ran, reset } = plantedRepo();
  await withEnv(IDENT, async () => {
    for (const args of LISTED) {
      const r = await git(repo, args);
      assert.strictEqual(r.ok, true, `${args.join(' ')}: ${r.stderr}`);
      assert.deepStrictEqual(ran(), [], args.join(' '));
    }
  });
  run('diff', 'HEAD');
  assert.deepStrictEqual(ran().filter((m) => m !== 'smudge'), ['clean', 'textconv'], 'control: a raw diff runs the planted filter and textconv');
  reset();
  run('checkout', '-q', '--force', 'side');
  assert.deepStrictEqual(ran().filter((m) => m !== 'clean'), ['smudge'], 'control: a raw checkout runs the planted smudge');
  reset();
  run('merge', '-q', '-m', 'm', 'main');
  assert.ok(ran().includes('merge'), 'control: a raw merge runs the planted merge driver');
});

test('no listed command, and no log or version read made without a lookup, fires any hook event even in raw git', async (t) => {
  const { PATH, skip } = hookGitPath();
  if (skip) { t.skip(skip); return; }
  const { repo } = baseRepo();
  const marks = mkTmpRoot('clx-gitfree-hooks-');
  fs.appendFileSync(path.join(repo, '.git', 'config'), hookBlock(marks));
  await withEnv({ ...IDENT, PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, async () => {
    const raw = (...a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
    for (const args of [...LISTED, ['log', '-1', '--format=%h %s'], ['--version']]) {
      raw(...args);
      assert.deepStrictEqual(fs.readdirSync(marks), [], args.join(' '));
    }
    assert.strictEqual((await git(repo, ['rev-parse', 'HEAD'])).ok, true);
    assert.deepStrictEqual(fs.readdirSync(marks), []);
    raw('update-ref', 'refs/heads/x', 'side');
    assert.deepStrictEqual(fs.readdirSync(marks), ['reference-transaction'], 'control: a ref write fires the planted hook');
  });
});

test('diff and checkout still look up and blank the planted drivers', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo, ran } = plantedRepo();
  for (const args of [['diff', 'HEAD'], ['checkout', '-q', '--force', 'side']]) {
    const argv = await safeGitArgsFor(repo, args);
    assert.deepStrictEqual(argv.slice(0, 8),
      ['-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', '-c', 'filter.evil.process=', '-c', 'merge.evil.driver='], args.join(' '));
    const r = await git(repo, args);
    assert.strictEqual(r.ok, true, r.stderr);
    assert.deepStrictEqual(ran(), [], args.join(' '));
  }
  assert.strictEqual(fs.readFileSync(path.join(repo, 'f'), 'utf8'), 'side\n', 'ENTER: the checkout moved the tree');
});

test('ref writes keep the lookup: the operator\'s reference-transaction hook runs git, and the planted filter stays blanked in it', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo, run, ran, reset } = plantedRepo();
  const outside = mkTmpRoot('clx-gitfree-op-');
  const hooked = path.join(outside, 'hooked');
  fs.writeFileSync(path.join(outside, 'reference-transaction'), `#!/bin/sh\ntouch '${hooked}'\ngit -C '${repo}' diff --no-textconv HEAD >/dev/null 2>&1\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(outside, 'config'), `[core]\n\thooksPath = ${outside}\n`);
  await withEnv({ GIT_CONFIG_GLOBAL: path.join(outside, 'config'), GIT_CONFIG_NOSYSTEM: '1' }, async () => {
    for (const args of [['update-ref', 'refs/heads/x', 'side'], ['symbolic-ref', 'refs/heads/y', 'refs/heads/side']]) {
      fs.rmSync(hooked, { force: true });
      const r = await git(repo, args);
      assert.strictEqual(r.ok, true, r.stderr);
      if (args[0] === 'update-ref') assert.strictEqual(fs.existsSync(hooked), true, 'ENTER: the operator hook ran');
      assert.deepStrictEqual(ran(), [], args.join(' '));
    }
    reset();
    run('update-ref', 'refs/heads/z', 'side');
    assert.ok(ran().includes('clean'), 'control: without the overrides the same hook runs the planted filter');
  });
});

test('the suite snapshot\'s own ls-tree and for-each-ref skip the lookup, its ref writes keep it, and no planted filter runs', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo, run, ran } = plantedRepo();
  const [snap, tree] = run('rev-parse', 'side', 'side^{tree}').trim().split('\n');
  await git(repo, ['rev-parse', 'HEAD']);
  const bin = mkTmpRoot('clx-gitfree-bin-');
  const log = path.join(bin, 'log');
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const started = () => {
    const kinds = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => [/ (config|ls-tree|update-ref|for-each-ref --format=%\(refname\)) /.exec(l)[1].split(' ')[0], /filter\.evil/.test(l)]);
    fs.rmSync(log);
    return kinds;
  };
  await withEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }, async () => {
    const got = await materialize({ mirror: repo, dir: path.join(bin, 'out'), snap, treeHash: tree, indexTree: tree, head: snap, treeCap: 0 });
    assert.deepStrictEqual(got, { ok: false, reason: 'too-large' });
    assert.deepStrictEqual(started(), [['ls-tree', false]]);
    await keepRefs(repo, { stamp: 1, id: 'j', snap, indexTree: tree });
    assert.deepStrictEqual(started(), [['config', false], ['update-ref', true], ['config', false], ['update-ref', true], ['for-each-ref', false], ['for-each-ref', false]]);
  });
  assert.deepStrictEqual(ran(), []);
});

test('N listed calls start N git processes, and a diff starts two', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  const { repo } = baseRepo();
  await git(repo, ['rev-parse', 'HEAD']);
  const bin = mkTmpRoot('clx-gitfree-bin-');
  const log = path.join(bin, 'log');
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho started >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const started = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  await withEnv({ ...IDENT, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, async () => {
    for (const args of LISTED) assert.strictEqual((await git(repo, args)).ok, true, args.join(' '));
    assert.strictEqual(started(), LISTED.length);
    fs.rmSync(log);
    assert.strictEqual((await git(repo, ['diff', 'HEAD'])).ok, true);
    assert.strictEqual(started(), 2);
  });
});
