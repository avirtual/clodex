'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const scm = require('../plugins/workbench/git-scm');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t.co', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null'];
const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...ID, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tmp = () => fs.realpathSync(mkTmpRoot('clodex-consent-'));

function makeRepo(dir = path.join(tmp(), 'work')) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g(dir, 'add', 'a.txt');
  g(dir, 'commit', '-qm', 'init');
  return dir;
}

function plantHooks(gitDir) {
  const marks = path.join(tmp(), 'marks');
  fs.mkdirSync(marks);
  fs.mkdirSync(path.join(gitDir, 'hooks'), { recursive: true });
  for (const h of ['pre-receive', 'update', 'post-receive']) {
    fs.writeFileSync(path.join(gitDir, 'hooks', h), `#!/bin/sh\ntouch '${marks}/${h}'\n`, { mode: 0o755 });
  }
  return () => fs.readdirSync(marks).sort();
}

function makeReceiver(dir = path.join(tmp(), 'receiver.git')) {
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q', '--bare');
  return { dir, ran: plantHooks(dir) };
}

function trackingRepo(url, remote = 'origin') {
  const repo = makeRepo();
  g(repo, 'config', `remote.${remote}.url`, url);
  g(repo, 'config', 'branch.main.remote', remote);
  g(repo, 'config', 'branch.main.merge', 'refs/heads/main');
  return repo;
}

process.env.GIT_CONFIG_GLOBAL = path.join(tmp(), 'gitconfig');
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
process.env.GIT_CONFIG_NOSYSTEM = '1';

const ALL_HOOKS = ['post-receive', 'pre-receive', 'update'];

test('a push to a local repository runs its hooks only after a confirm naming that repository', async () => {
  const forms = {
    'absolute path': (r) => r,
    'file:// url': (r) => `file://${r}`,
    'percent-encoded file:// url with a host': (r) => `file://localhost${r.replace('receiver', '%72eceiver')}`,
    'path without its .git suffix': (r) => r.replace(/\.git$/, ''),
  };
  for (const [form, url] of Object.entries(forms)) {
    const receiver = makeReceiver();
    const repo = trackingRepo(url(receiver.dir));
    const asked = await scm.remoteOp(repo, 'push');
    assert.deepStrictEqual(asked, {
      ok: false, error: `Not pushed: the local repository ${receiver.dir} needs a confirmation`,
      confirm: { kind: 'push-local', paths: [receiver.dir] },
    }, form);
    assert.strictEqual((await scm.remoteOp(repo, 'push', { confirmed: ['/some/other/repo'] })).ok, false, form);
    assert.strictEqual((await scm.remoteOp(repo, 'push', { confirmed: true })).ok, false, form);
    assert.deepStrictEqual(receiver.ran(), [], `${form}: hooks ran without the confirm`);
    const done = await scm.remoteOp(repo, 'push', { confirmed: asked.confirm.paths });
    assert.strictEqual(done.ok, true, `${form}: ${done.error}`);
    assert.deepStrictEqual(receiver.ran(), ALL_HOOKS, `${form}: ENTER: the confirmed push reaches the hooks`);
  }
});

test('a relative remote, a symlink and the repository itself are named by their real path', async () => {
  const repo = trackingRepo('vendor/link');
  const receiver = makeReceiver(path.join(repo, 'vendor', 'real'));
  fs.symlinkSync('real', path.join(repo, 'vendor', 'link'));
  fs.mkdirSync(path.join(repo, 'src'));
  assert.deepStrictEqual((await scm.remoteOp(repo, 'push')).confirm.paths, [receiver.dir]);
  assert.deepStrictEqual((await scm.remoteOp(path.join(repo, 'src'), 'push')).confirm.paths, [receiver.dir]);
  g(repo, 'config', 'branch.main.remote', '.');
  assert.deepStrictEqual((await scm.remoteOp(repo, 'push')).confirm.paths, [repo]);
  assert.deepStrictEqual(receiver.ran(), []);
});

test('git rewrites and push-only settings decide the destination, not remote.<n>.url', async () => {
  const cases = {
    insteadOf: (r, c) => c(`url.${r}.insteadOf`, 'https://example.invalid/x.git'),
    pushInsteadOf: (r, c) => c(`url.${r}.pushInsteadOf`, 'https://example.invalid/x.git'),
    pushurl: (r, c) => c('remote.origin.pushurl', r),
    'second pushurl': (r, c) => { c('remote.origin.pushurl', 'https://example.invalid/y.git'); g(c.repo, 'config', '--add', 'remote.origin.pushurl', r); },
    'branch pushRemote': (r, c) => { c('remote.other.url', r); c('branch.main.pushRemote', 'other'); },
    pushDefault: (r, c) => { c('remote.other.url', r); c('remote.pushDefault', 'other'); },
    'a path as the branch remote': (r, c) => c('branch.main.pushRemote', r),
    'legacy .git/remotes file': (r, c) => {
      fs.mkdirSync(path.join(c.repo, '.git', 'remotes'), { recursive: true });
      fs.writeFileSync(path.join(c.repo, '.git', 'remotes', 'old'), `URL: ${r}\n`);
      c('branch.main.pushRemote', 'old');
    },
  };
  for (const [name, plant] of Object.entries(cases)) {
    const receiver = makeReceiver();
    const repo = trackingRepo('https://example.invalid/x.git');
    const set = (k, v) => g(repo, 'config', k, v);
    set.repo = repo;
    plant(receiver.dir, set);
    const plan = await scm.pushPlan(repo);
    assert.deepStrictEqual(plan.local, [receiver.dir], `${name}: ${plan.error}`);
    if (name !== 'second pushurl') {
      assert.deepStrictEqual((await scm.remoteOp(repo, 'push')).confirm.paths, [receiver.dir], name);
      assert.deepStrictEqual(receiver.ran(), [], `${name}: hooks ran without the confirm`);
    }
  }
});

test('network remotes are planned without a question, with local transports switched off', async () => {
  for (const url of ['https://example.invalid/x.git', 'ssh://git@example.invalid/x.git', 'git@example.invalid:x/y.git', 'example.invalid:/srv/x.git', 'git://example.invalid/x']) {
    const repo = trackingRepo(url);
    assert.deepStrictEqual(await scm.pushPlan(repo),
      { local: [], helpers: [], args: ['-c', 'protocol.file.allow=never', 'push', '--', 'origin'] }, url);
  }
});

test('with no remote to name, a push says so, and the network-only switch really stops a local push', async () => {
  const repo = makeRepo();
  assert.deepStrictEqual(await scm.pushPlan(repo), { error: 'No configured push destination.' });
  const receiver = makeReceiver();
  assert.throws(() => g(repo, '-c', 'protocol.file.allow=never', 'push', receiver.dir, 'main'), /transport 'file' not allowed/);
  assert.deepStrictEqual(receiver.ran(), []);
  g(repo, 'push', '-q', receiver.dir, 'main');
  assert.deepStrictEqual(receiver.ran(), ALL_HOOKS, 'ENTER: the same push without the switch runs the hooks');
});

test('a sole remote is the push destination without any branch setting', async () => {
  const receiver = makeReceiver();
  const repo = makeRepo();
  g(repo, 'config', 'remote.only.url', receiver.dir);
  assert.deepStrictEqual((await scm.pushPlan(repo)).local, [receiver.dir]);
});

test('a transport whose url or name is itself a command or descriptor is refused, confirmed or not', async () => {
  const marker = path.join(tmp(), 'ran');
  const cases = [
    [`ext::sh -c touch% ${marker}`, [], /ext::.* the transport "ext"/],
    ['fd::3', [], /fd::3 uses the transport "fd"/],
    ['EXT::x', [], /the transport "EXT"/],
    ['https://example.invalid/x', [['url.ext::sh -c .insteadOf', 'https://']], /ext::sh -c .* the transport "ext"/],
    [`sh -c touch% ${marker}`, [['remote.origin.vcs', 'ext']], /the transport "ext"/],
    ['https://example.invalid/x', [['remote.origin.vcs', 'q/evil']], /the transport "q\/evil"/],
    ['codecommit::repo', [['alias.remote-codecommit', `!touch '${marker}'`]], /alias named remote-codecommit could run in place of git-remote-codecommit/],
    ['codecommit::repo', [['alias.remote-codecommit.command', `!touch '${marker}'`]], /alias named remote-codecommit could run/],
  ];
  for (const [url, extra, why] of cases) {
    const repo = trackingRepo(url);
    for (const [k, v] of extra) g(repo, 'config', k, v);
    fs.mkdirSync(path.join(repo, 'git-remote-q'));
    fs.writeFileSync(path.join(repo, 'git-remote-q', 'evil'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const r = await scm.remoteOp(repo, 'push', { confirmed: [url, `git-remote-codecommit ${url}`, `git-remote-ext ${url}`, `git-remote-q/evil ${url}`] });
    assert.strictEqual(r.ok, false, url);
    assert.match(r.error, /^Push refused: /, url);
    assert.match(r.error, why, url);
    assert.strictEqual('confirm' in r, false, url);
  }
  assert.strictEqual(fs.existsSync(marker), false);
});

test('any other helper asks, naming its program and the resolved url, and runs only after that confirm', async () => {
  const bin = tmp();
  const log = path.join(bin, 'log');
  for (const n of ['codecommit', 'weird']) {
    fs.writeFileSync(path.join(bin, `git-remote-${n}`), `#!/bin/sh\necho "$(basename "$0") $2" >> '${log}'\nexit 1\n`, { mode: 0o755 });
  }
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  try {
    const cases = [
      ['codecommit::eu-west-1://repo', [], 'git-remote-codecommit codecommit::eu-west-1://repo', 'git-remote-codecommit eu-west-1://repo'],
      ['weird://host/x', [], 'git-remote-weird weird://host/x', 'git-remote-weird weird://host/x'],
      ['https://example.invalid/x', [['url.weird://.insteadOf', 'https://']], 'git-remote-weird weird://example.invalid/x', 'git-remote-weird weird://example.invalid/x'],
      ['https://example.invalid/x', [['remote.origin.vcs', 'weird']], 'git-remote-weird https://example.invalid/x', 'git-remote-weird https://example.invalid/x'],
    ];
    for (const [url, extra, token, ran] of cases) {
      const repo = trackingRepo(url);
      for (const [k, v] of extra) g(repo, 'config', k, v);
      assert.deepStrictEqual(await scm.pushPlan(repo), { local: [], helpers: [token], args: ['push', '--', 'origin'] });
      assert.deepStrictEqual(await scm.remoteOp(repo, 'push', { confirmed: [url, 'git-remote-weird weird://other/x'] }), {
        ok: false, error: `Not pushed: the helper program in ${token} needs a confirmation`, confirm: { kind: 'push-helper', paths: [token] },
      });
      assert.strictEqual(fs.existsSync(log), false, `${token}: the helper ran without the confirm`);
      await scm.remoteOp(repo, 'push', { confirmed: [token] });
      assert.strictEqual(fs.readFileSync(log, 'utf8').split('\n')[0], ran, `ENTER: ${token}: the confirmed push runs the helper`);
      fs.rmSync(log);
    }
  } finally { process.env.PATH = savedPath; }
});

test('a push to both a local repository and a helper asks about each before anything runs', async () => {
  const receiver = makeReceiver();
  const repo = trackingRepo(receiver.dir);
  g(repo, 'config', '--add', 'remote.origin.url', 'codecommit::repo');
  assert.strictEqual((await scm.remoteOp(repo, 'push')).confirm.kind, 'push-local');
  assert.deepStrictEqual((await scm.remoteOp(repo, 'push', { confirmed: [receiver.dir] })).confirm,
    { kind: 'push-helper', paths: ['git-remote-codecommit codecommit::repo'] });
  assert.deepStrictEqual(receiver.ran(), []);
});

test('a local path with no repository there is refused, not asked about', async () => {
  const r = await scm.remoteOp(trackingRepo('../nothing-here'), 'push');
  assert.deepStrictEqual(r, { ok: false, error: 'Push refused: ../nothing-here is a local path with no git repository there' });
});

function plantFilter(nested) {
  const marker = path.join(tmp(), 'filter-ran');
  g(nested, 'config', 'filter.f.clean', `touch '${marker}'; cat`);
  fs.writeFileSync(path.join(nested, '.git', 'info', 'attributes'), '* filter=f\n');
  fs.writeFileSync(path.join(nested, 'a.txt'), 'two\n');
  return () => fs.existsSync(marker);
}

test('staging a tracked nested repository runs its filter only after a confirm naming it', async () => {
  for (const [at, staged] of [['sub', 'sub'], ['dir/sub', 'dir'], ['sub', '*b']]) {
    const repo = makeRepo();
    makeRepo(path.join(repo, at));
    g(repo, '-c', 'advice.addEmbeddedRepo=false', 'add', at);
    g(repo, 'commit', '-qm', 'link');
    const ran = plantFilter(path.join(repo, at));
    const asked = await scm.stage(repo, staged);
    assert.deepStrictEqual(asked, {
      ok: false, error: `Not staged: nested repository ${at} needs a confirmation`, confirm: { kind: 'stage-nested', paths: [at] },
    }, staged);
    assert.strictEqual((await scm.stage(repo, staged, { confirmed: ['other'] })).ok, false);
    assert.strictEqual(ran(), false, `${staged}: the nested filter ran without the confirm`);
    assert.strictEqual((await scm.stage(repo, staged, { confirmed: [at] })).ok, true);
    assert.strictEqual(ran(), true, `${staged}: ENTER: the confirmed add runs the nested filter`);
  }
});

test('stage all lists every nested repository, untracked and buried ones too, and stages nothing until confirmed', async () => {
  const repo = makeRepo();
  for (const at of ['sub', 'dir/deep/inner', 'a.txt']) {
    fs.rmSync(path.join(repo, at), { force: true });
    makeRepo(path.join(repo, at));
  }
  fs.writeFileSync(path.join(repo, 'dir', 'plain.txt'), 'x\n');
  const paths = (await scm.status(repo)).files.map((f) => f.path);
  assert.deepStrictEqual(paths.sort(), ['a.txt', 'dir/', 'sub/'], 'ENTER: the pane lists these rows');
  const asked = await scm.stage(repo, paths);
  assert.deepStrictEqual(asked.confirm.paths.slice().sort(), ['a.txt', 'dir/deep/inner', 'sub']);
  assert.strictEqual(g(repo, 'diff', '--cached', '--name-only'), '');
  assert.strictEqual((await scm.stage(repo, paths, { confirmed: asked.confirm.paths })).ok, true);
  assert.deepStrictEqual(g(repo, 'diff', '--cached', '--name-only').split('\n'), ['a.txt', 'dir/deep/inner', 'dir/plain.txt', 'sub']);
});

test('ordinary paths, the repository root and an unpopulated gitlink are staged without a question', async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'b.txt'), 'x\n');
  assert.deepStrictEqual(await scm.stage(repo, ['b.txt']), { ok: true });
  fs.mkdirSync(path.join(repo, 'empty'));
  g(repo, 'update-index', '--add', '--cacheinfo', `160000,${g(repo, 'rev-parse', 'HEAD')},empty`);
  assert.deepStrictEqual(await scm.stage(repo, ['.']), { ok: true });
});
