'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { safeGitArgsFor, driverOverrides, lazyFetchPrefix } = require('../git-safe');
const { git } = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { hookBlock, hookGitPath } = require('./lib/git-config-hooks');

const ALT_REFS = `core.alternateRefsCommand=git --git-dir="$1" for-each-ref --format='%(objectname)' #`;
const ENV = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.co', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.co',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

async function withEnv(vars, fn) {
  const prior = Object.keys(vars).map((k) => [k, process.env[k]]);
  Object.assign(process.env, vars);
  try { return await fn(); } finally {
    for (const [k, v] of prior) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function hasGit() {
  try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}

function objectState(repo) {
  const objects = path.join(repo, '.git', 'objects');
  let in17;
  try { in17 = fs.readdirSync(path.join(objects, '17')).length; } catch (e) { in17 = e.code; }
  return `repo exists: ${fs.existsSync(repo)}; .git/objects exists: ${fs.existsSync(objects)}; entries in .git/objects/17: ${in17}`;
}

function repoWith() {
  const base = mkTmpRoot('clx-cfghook-');
  const repo = path.join(base, 'r');
  const marks = path.join(base, 'marks');
  fs.mkdirSync(repo);
  fs.mkdirSync(marks);
  const git = (a) => execFileSync('git', ['-C', repo, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  const raw = (...a) => {
    try { return git(a); } catch (e) {
      if (a[0] === 'add') e.message += `\n${objectState(repo)}`;
      throw e;
    }
  };
  const write = (name, body) => fs.writeFileSync(path.join(repo, name), body);
  raw('init', '-q', '-b', 'main');
  raw('config', 'maintenance.autoDetach', 'false');
  write('f', 'a\n');
  raw('add', 'f');
  raw('commit', '-qm', 'one');
  raw('branch', 'old');
  raw('checkout', '-q', '-b', 'side');
  write('g', 'g\n');
  raw('add', 'g');
  raw('commit', '-qm', 'side');
  raw('checkout', '-q', 'main');
  write('h', 'h\n');
  raw('add', 'h');
  raw('commit', '-qm', 'main two');
  raw('clone', '-q', '--bare', repo, path.join(base, 'up.git'));
  raw('config', 'remote.origin.url', path.join(base, 'up.git'));
  raw('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  const config = (body) => fs.appendFileSync(path.join(repo, '.git', 'config'), body);
  const ran = () => fs.readdirSync(marks).sort();
  return { base, repo, marks, raw, write, config, ran };
}

const dirty = (r) => r.write('f', 'dirty\n');
const stale = (r) => fs.utimesSync(path.join(r.repo, 'f'), new Date(), new Date(1e12));
const addTree = (r) => ['worktree', 'add', '-b', 'wt', path.join(r.base, 'wt')];
const everyEvent = (r) => r.config(hookBlock(r.marks));
const included = (name, body) => (r) => {
  fs.writeFileSync(path.join(r.base, 'one'), body ? body(r) : hookBlock(r.marks));
  r.config(`[${name}]\n\tpath = ../../one\n`);
};

const CASES = [
  ['update-ref', 'reference-transaction', ['update-ref', 'refs/heads/x', 'side']],
  ['symbolic-ref write', 'reference-transaction', ['symbolic-ref', 'refs/heads/y', 'refs/heads/side']],
  ['commit', 'pre-commit', ['commit', '-am', 'c'], { before: dirty }],
  ['checkout', 'post-checkout', ['checkout', '-q', 'side']],
  ['merge', 'post-merge', ['merge', '-q', '--no-edit', 'side']],
  ['fetch', 'reference-transaction', ['fetch', 'origin']],
  ['push', 'pre-push', ['push', 'origin', 'main:new']],
  ['revert', 'reference-transaction', ['revert', '--no-edit', 'HEAD']],
  ['add', 'post-index-change', ['add', 'f'], { before: dirty }],
  ['status', 'post-index-change', ['status', '--porcelain'], { before: stale }],
  ['diff', 'post-index-change', ['diff', 'HEAD'], { before: stale }],
  ['worktree add', 'post-checkout', addTree],
  ['commit, hooks behind include.path', 'pre-commit', ['commit', '-am', 'c'], { before: dirty, plant: included('include') }],
  ['commit, hooks behind a matching includeIf', 'pre-commit', ['commit', '-am', 'c'], { before: dirty, plant: included('includeIf "onbranch:main"') }],
  ['commit, hooks in config.worktree', 'pre-commit', ['commit', '-am', 'c'], {
    before: dirty,
    plant: (r) => { r.config('[extensions]\n\tworktreeConfig = true\n'); fs.writeFileSync(path.join(r.repo, '.git', 'config.worktree'), hookBlock(r.marks)); },
  }],
  ['worktree add, hooks behind an includeIf only the new tree matches', 'reference-transaction', addTree, { plant: included('includeIf "gitdir:**/worktrees/**"') }],
  ['worktree add, the same through a nested relative includeIf', 'reference-transaction', addTree, {
    plant: (r) => {
      fs.writeFileSync(path.join(r.base, 'two'), hookBlock(r.marks));
      included('includeIf "onbranch:wt"', () => '[includeIf "onbranch:wt"]\n\tpath = two\n')(r);
    },
  }],
  ['update-ref, a hook with an empty name', 'reference-transaction', ['update-ref', 'refs/heads/x', 'side'], {
    plant: (r) => r.config(`[hook ""]\n\tcommand = touch '${r.marks}/reference-transaction'\n\tevent = reference-transaction\n`),
  }],
  ['update-ref, a hook section with no name', 'reference-transaction', ['update-ref', 'refs/heads/x', 'side'], {
    plant: (r) => r.config(`[hook]\n\tcommand = touch '${r.marks}/reference-transaction'\n\tevent = reference-transaction\n`),
  }],
  ['update-ref, names with a line separator, a carriage return and dots', 'reference-transaction', ['update-ref', 'refs/heads/x', 'side'], {
    plant: (r) => r.config(hookBlock(r.marks, (e) => ` a.\u2028\r.'${e} `)),
  }],
];

for (const [label, event, args, { before = () => {}, plant = everyEvent } = {}] of CASES) {
  test(`a hook in the repo's own config does not run on ${label}, and does without the module`, async (t) => {
    const { PATH, skip } = hookGitPath();
    if (skip) { t.skip(skip); return; }
    await withEnv({ ...ENV, PATH }, async () => {
      const made = (r) => { before(r); plant(r); return typeof args === 'function' ? args(r) : args; };
      const control = repoWith();
      control.raw(...made(control));
      assert.ok(control.ran().includes(event), `ENTER: raw git runs the ${event} hook, ran ${control.ran()}`);
      const r = repoWith();
      const got = await git(r.repo, made(r));
      assert.strictEqual(got.ok, true, got.stderr);
      assert.deepStrictEqual(r.ran(), []);
    });
  });
}

function looseBlobs(count) {
  const found = [];
  for (let i = 0; found.length < count; i++) {
    const body = `loose ${i}`;
    if (crypto.createHash('sha1').update(`blob ${body.length}\0${body}`).digest('hex').startsWith('17')) found.push(body);
  }
  return found;
}

test('an included file that a merge brings in cannot arm a hook for the automatic gc that follows', async (t) => {
  const { PATH, skip } = hookGitPath();
  if (skip) { t.skip(skip); return; }
  await withEnv({ ...ENV, PATH }, async () => {
    const armed = () => {
      const r = repoWith();
      r.raw('checkout', '-q', 'side');
      r.write('cfg', hookBlock(r.marks));
      r.raw('add', 'cfg');
      r.raw('commit', '-qm', 'cfg');
      r.raw('checkout', '-q', 'main');
      for (const body of looseBlobs(4)) execFileSync('git', ['-C', r.repo, 'hash-object', '-w', '--stdin'], { timeout: 30000, killSignal: 'SIGKILL', input: body, stdio: ['pipe', 'ignore', 'ignore'] });
      r.config('[include]\n\tpath = ../cfg\n[gc]\n\tauto = 1\n\tautoDetach = false\n[maintenance]\n\tstrategy = gc\n\tautoDetach = false\n');
      return r;
    };
    const control = armed();
    control.raw('merge', '-q', '--no-edit', 'side');
    assert.ok(control.ran().includes('pre-auto-gc'), `ENTER: raw git runs the hook from the merged file, ran ${control.ran()}`);
    const r = armed();
    const got = await git(r.repo, ['merge', '-q', '--no-edit', 'side']);
    assert.strictEqual(got.ok, true, got.stderr);
    assert.strictEqual(fs.existsSync(path.join(r.repo, 'cfg')), true, 'ENTER: the merge brought the file in');
    assert.deepStrictEqual(r.ran(), []);
  });
});

const PULL = ['pull', '--ff-only'];
const NO_FF = ['merge', '-q', '--no-ff', '--no-edit', 'next'];
const MERGE_CHILDREN = [
  ['merge, pull.twohead = resolve', '[pull]\n\ttwohead = resolve\n', NO_FF, { split: true }],
  ['merge, branch.<name>.mergeOptions = -s resolve', '[branch "main"]\n\tmergeOptions = -s resolve\n', NO_FF, { split: true }],
  ['merge, merge.autoStash with a dirty file', '[merge]\n\tautoStash = true\n', NO_FF, { split: true, before: dirty }],
  ['merge --ff-only, merge.autoStash with a dirty file', '[merge]\n\tautoStash = true\n', ['merge', '-q', '--ff-only', 'next'], { before: dirty }],
  ['pull, merge.autoStash with a dirty file', '[merge]\n\tautoStash = true\n', PULL, { before: dirty }],
  ['pull, pull.autoStash with a dirty file', '[pull]\n\tautoStash = true\n', PULL, { before: dirty }],
  ['merge, branch.<name>.mergeOptions = --autostash with a dirty file', '[branch "main"]\n\tmergeOptions = --autostash\n', NO_FF, { split: true, before: dirty }],
  ['pull, rebase.autoStash with a dirty file', '[pull]\n\trebase = true\n[rebase]\n\tautoStash = true\n', PULL, { before: dirty, refused: /cannot pull with rebase: You have unstaged changes/ }],
];

for (const [label, config, args, { split = false, before = () => {}, refused = null }] of MERGE_CHILDREN) {
  test(`an included file that a merge brings in cannot arm a hook or a filter for the git that merge starts next: ${label}`, async (t) => {
    const { PATH, skip } = hookGitPath();
    if (skip) { t.skip(skip); return; }
    await withEnv({ ...ENV, PATH }, async () => {
      const armed = () => {
        const r = repoWith();
        r.write('both', '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
        r.write('.gitattributes', 'f filter=late\nboth filter=late\nh filter=late\n');
        r.raw('add', '.');
        r.raw('commit', '-qm', 'both');
        r.raw('checkout', '-q', '-b', 'next');
        r.write('both', 'next\n2\n3\n4\n5\n6\n7\n8\n9\n');
        r.write('h', 'next\n');
        r.write('cfg', `${hookBlock(r.marks)}[filter "late"]\n\tclean = "touch '${r.marks}/filter'; cat"\n\tsmudge = "touch '${r.marks}/filter'; cat"\n`);
        r.raw('add', '.');
        r.raw('commit', '-qm', 'cfg');
        r.raw('push', '-q', 'origin', 'next');
        r.raw('checkout', '-q', 'main');
        if (split) {
          r.write('both', '1\n2\n3\n4\n5\n6\n7\n8\nmain\n');
          r.raw('commit', '-qam', 'main three');
        }
        r.config('[include]\n\tpath = ../cfg\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/next\n');
        r.config(config);
        before(r);
        return r;
      };
      const control = armed();
      control.raw(...args);
      for (const mark of ['filter', 'post-index-change']) assert.ok(control.ran().includes(mark), `ENTER: raw git runs the ${mark} from the merged file, ran ${control.ran()}`);
      const r = armed();
      const got = await git(r.repo, args);
      assert.strictEqual(got.ok, !refused, got.stderr);
      if (refused) assert.match(got.stderr, refused);
      assert.strictEqual(fs.existsSync(path.join(r.repo, 'cfg')), !refused, 'ENTER: the merge brought the file in');
      assert.deepStrictEqual(r.ran(), []);
    });
  });
}

test('a hook in the operator\'s global config still runs, and one whose name the repo reuses does not', async (t) => {
  const { PATH, skip } = hookGitPath();
  if (skip) { t.skip(skip); return; }
  const r = repoWith();
  const global = path.join(r.base, 'global');
  fs.writeFileSync(global, `[hook "op"]\n\tcommand = touch '${r.marks}/operator'\n\tevent = reference-transaction\n`);
  await withEnv({ ...ENV, PATH, GIT_CONFIG_GLOBAL: global }, async () => {
    r.config('[hook "mine"]\n\tcommand = false\n\tevent = reference-transaction\n');
    assert.deepStrictEqual((await safeGitArgsFor(r.repo, ['update-ref', 'refs/heads/x', 'side'])).filter((a) => a.startsWith('hook.')), ['hook.mine.enabled=false']);
    assert.strictEqual((await git(r.repo, ['update-ref', 'refs/heads/x', 'side'])).ok, true);
    assert.deepStrictEqual(r.ran(), ['operator']);
    fs.rmSync(path.join(r.marks, 'operator'));
    r.config(`[hook "op"]\n\tcommand = touch '${r.marks}/repo'\n`);
    assert.strictEqual((await git(r.repo, ['update-ref', 'refs/heads/z', 'side'])).ok, true);
    assert.deepStrictEqual(r.ran(), []);
  });
});

test('safeGitArgsFor in a repo with one planted hook: the whole argv', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  await withEnv(ENV, async () => {
    const r = repoWith();
    r.config('[hook "h"]\n\tcommand = true\n\tevent = reference-transaction\n\tevent = pre-commit\n');
    assert.deepStrictEqual(await safeGitArgsFor(r.repo, ['update-ref', 'refs/heads/x', 'side']), [
      '-c', 'hook.h.enabled=false',
      ...lazyFetchPrefix(), '-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=',
      '-c', 'core.sshCommand=ssh', '-c', 'core.pager=cat',
      '-c', 'log.showSignature=false', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'gpg.program=', '-c', 'gpg.ssh.program=',
      '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'fetch.all=false',
      '-c', 'protocol.ext.allow=never', '-c', 'protocol.git.allow=never', '-c', 'gpg.x509.program=', '-c', 'gpg.openpgp.program=',
      '-c', 'merge.verifySignatures=false', '-c', 'pull.verifySignatures=false',
      '-c', 'diff.ignoreSubmodules=all', '-c', 'status.submoduleSummary=false', '-c', 'submodule.recurse=false', '-c', 'fetch.recurseSubmodules=no', '-c', 'push.recurseSubmodules=no',
      '-c', ALT_REFS, '-C', r.repo, 'update-ref', 'refs/heads/x', 'side',
    ]);
  });
});

test('driverOverrides disables each hook once, whatever its name, and leaves a hook the repo only switches on or off alone', () => {
  assert.deepStrictEqual(driverOverrides('hook.a.command\0hook.a.event\0hook.a.b.event\0hook..command\0hook.event\0hook.c\u2028\r.command\0hook.d.enabled\0hook.jobs\0'),
    ['-c', 'hook.a.enabled=false', '-c', 'hook.a.b.enabled=false', '-c', 'hook..enabled=false', '-c', 'hook.c\u2028\r.enabled=false']);
  const pins = ['-c', 'maintenance.auto=false', '-c', 'pull.twohead=ort', '-c', 'merge.autoStash=false', '-c', 'pull.autoStash=false', '-c', 'rebase.autoStash=false'];
  assert.deepStrictEqual(driverOverrides('include.path\0includeif.onbranch:a=b.path\0'), pins);
  assert.deepStrictEqual(driverOverrides('branch.a.b.mergeoptions\0branch.a.b.remote\0include.path\0'), [...pins, '-c', 'branch.a.b.mergeoptions=']);
  assert.deepStrictEqual(driverOverrides('branch.a.mergeoptions\0branch.a=b.mergeoptions\0'), []);
  assert.throws(() => driverOverrides('branch.a=b.mergeoptions\0include.path\0'), /contains "="/);
  assert.throws(() => driverOverrides('branch.a\ufffd.mergeoptions\0include.path\0'), /not valid UTF-8/);
  assert.deepStrictEqual(driverOverrides('filter..clean\0filter.a\u2028.clean\0merge..driver\0'), [
    '-c', 'filter..clean=', '-c', 'filter..smudge=', '-c', 'filter..process=',
    '-c', 'filter.a\u2028.clean=', '-c', 'filter.a\u2028.smudge=', '-c', 'filter.a\u2028.process=', '-c', 'merge..driver=',
  ]);
});

test('a hook or filter name the override cannot express refuses the call', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  await withEnv(ENV, async () => {
    for (const [section, key, why] of [['hook "a=b"', 'command', /contains "="/], ['hook "a\xff"', 'event', /not valid UTF-8/], ['filter "a\xff"', 'clean', /not valid UTF-8/]]) {
      const r = repoWith();
      r.config(Buffer.from(`[${section}]\n\t${key} = x\n`, 'latin1'));
      await assert.rejects(safeGitArgsFor(r.repo, ['update-ref', 'refs/heads/x', 'side']), why, section);
      const got = await git(r.repo, ['update-ref', 'refs/heads/x', 'side']);
      assert.strictEqual(got.ok, false, section);
      assert.match(got.stderr, why);
    }
  });
});

test('conditional includes: a filter only the new worktree would see is blanked, a missing file is skipped, a path form git expands on its own refuses', async (t) => {
  if (!hasGit()) { t.skip('git not installed'); return; }
  await withEnv(ENV, async () => {
    const names = async (r, cwd = r.repo) => (await safeGitArgsFor(cwd, ['status'])).filter((a) => /^(?:filter|hook|maintenance)\./.test(a));
    const r = repoWith();
    fs.mkdirSync(path.join(r.repo, 'sub'));
    fs.writeFileSync(path.join(r.base, 'one'), '[filter "one"]\n\tclean = x\n[includeIf "onbranch:nope"]\n\tpath = two\n\tpath = one\n[include]\n\tpath = three\n');
    fs.writeFileSync(path.join(r.base, 'three'), '[hook "three"]\n\tcommand = x\n');
    fs.writeFileSync(path.join(r.base, 'two'), '[hook "two"]\n\tcommand = x\n');
    fs.writeFileSync(path.join(r.base, 'home'), '[hook "home"]\n\tcommand = x\n');
    r.config('[includeIf "onbranch:nope"]\n\tpath = ../../one\n\tpath = ../../missing\n\tpath = ~/home\n');
    const want = ['maintenance.auto=false', 'filter.one.clean=', 'filter.one.smudge=', 'filter.one.process=', 'hook.three.enabled=false', 'hook.home.enabled=false', 'hook.two.enabled=false'];
    await withEnv({ HOME: r.base }, async () => {
      assert.deepStrictEqual(await names(r), want);
      assert.deepStrictEqual(await names(r, path.join(r.repo, 'sub')), want);
    });
    for (const value of ['~nobody/x', '%(prefix)/x']) {
      const bad = repoWith();
      bad.config(`[includeIf "onbranch:nope"]\n\tpath = ${value}\n`);
      await assert.rejects(safeGitArgsFor(bad.repo, ['status']), /cannot resolve a conditional include/, value);
    }
    const many = repoWith();
    many.config(`[includeIf "onbranch:nope"]\n${Array.from({ length: 64 }, (_, i) => `\tpath = m${i}\n`).join('')}`);
    await assert.rejects(safeGitArgsFor(many.repo, ['status']), /too many conditional includes/);
  });
});
