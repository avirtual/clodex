'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createPluginHostEngine } = require('../plugin-host-engine');
const { HOST_API_VERSION } = require('../plugin-api');
const gitWorktree = require('../git-worktree');
const gitScm = require('../plugins/workbench/git-scm');
const workbenchEngine = require('../plugins/workbench/engine');
const { mkTmpRoot } = require('./lib/tmp-roots');

const STALE = { ok: false, stale: true, error: 'The Workbench folder of this session was changed elsewhere' };
const NOT_A_TREE = { ok: false, error: 'Not a worktree of the active root\'s repository' };

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], {
  encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

function mkRepo(base, name) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'seat@example.invalid');
  git(dir, 'config', 'user.name', 'seat');
  git(dir, 'config', 'commit.gpgsign', 'false');
  for (const f of ['a.txt', 'staged.txt', 'dirty.txt']) fs.writeFileSync(path.join(dir, f), `${name} ${f}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', `${name} first`);
  git(dir, 'branch', 'other');
  git(dir, 'worktree', 'add', '-q', '-b', 'linked', path.join(base, `${name}-linked`));
  fs.writeFileSync(path.join(dir, 'staged.txt'), `${name} staged edit\n`);
  git(dir, 'add', 'staged.txt');
  fs.writeFileSync(path.join(dir, 'dirty.txt'), `${name} dirty edit\n`);
  return dir;
}

const stateOf = (dir) => ({
  head: git(dir, 'rev-parse', 'HEAD'),
  branch: git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
  status: git(dir, 'status', '--porcelain=v1', '-uall'),
  refs: git(dir, 'for-each-ref', '--format=%(refname) %(objectname)'),
  trees: git(dir, 'worktree', 'list', '--porcelain'),
  files: ['a.txt', 'staged.txt', 'dirty.txt'].map((f) => fs.readFileSync(path.join(dir, f)).toString('hex')),
});

function boot(t, { leaf = {} } = {}) {
  const base = fs.realpathSync(mkTmpRoot('clodex-stale-root-'));
  const r1 = mkRepo(base, 'r1');
  const r2 = mkRepo(base, 'r2');
  const sessions = new Map([['seat', { name: 'seat', type: 'claude', cwd: r1, workspaceId: 'ws-1' }],
    ['far', { name: 'far', type: 'claude', peer: 'box', cwd: r1, workspaceId: 'ws-1' }]]);
  const remoteCalls = [];
  t.mock.method(gitScm, 'remoteOp', async (...args) => { remoteCalls.push(args); return { ok: true, output: 'counted' }; });
  const userData = path.join(base, 'user-data');
  fs.mkdirSync(userData);
  const engine = createPluginHostEngine({
    manager: {
      sessions, list: () => [...sessions.values()], listForWorkspace: () => [...sessions.values()],
      _broadcast() {}, _sendToSession() {}, windowForWorkspace: () => null,
    },
    getUiSettings: () => ({ get: () => ({}), set: () => {} }),
    log: { info() {} },
    userDataPath: userData, fs, path,
    gitWorktree: { ...gitWorktree, ...leaf },
  });
  engine.register('workbench', workbenchEngine, { hostApi: HOST_API_VERSION });
  const call = (method, ...args) => engine.dispatch('workbench', method, args, 'desktop');
  const shown = async () => (await call('wt.selected', 'seat')).root;
  return { base, r1, r2, call, shown, remoteCalls };
}

const CHANGES = (b, name) => [
  ['fs.write', ['a.txt', 'from the view\n']],
  ['scm.stage', ['dirty.txt']],
  ['scm.unstage', ['staged.txt']],
  ['scm.discard', ['dirty.txt', { untracked: false }]],
  ['scm.commit', ['from the view', {}]],
  ['scm.checkout', ['made-by-view', { create: true }]],
  ['scm.remote', ['push']],
  ['wt.create', ['made-tree', { base: 'main' }]],
  ['wt.remove', [path.join(b.base, `${name}-linked`)]],
  ['wt.apply', [path.join(b.base, `${name}-linked`)]],
  ['wt.apply', [null]],
  ['fs.setRoot', [b.base]],
  ['fs.setRoot', [null]],
];

test('a view that shows R1 changes nothing once the session\'s folder is R2', async (t) => {
  const b = boot(t);
  const viewed = await b.shown();
  assert.strictEqual(viewed, b.r1);
  assert.strictEqual((await b.call('fs.setRoot', { name: 'seat', root: b.r1 }, b.r2)).ok, true);
  assert.strictEqual(await b.shown(), b.r2, 'ENTER: another window moved the folder');

  const before = [stateOf(b.r1), stateOf(b.r2)];
  const dirsBefore = fs.readdirSync(b.base).sort();
  for (const name of ['r1', 'r2']) {
    for (const [method, args] of CHANGES(b, name)) {
      assert.deepStrictEqual(await b.call(method, { name: 'seat', root: viewed }, ...args), STALE, `${method} ${name}`);
      assert.strictEqual(await b.shown(), b.r2, `${method} moved the folder`);
    }
  }
  assert.deepStrictEqual([stateOf(b.r1), stateOf(b.r2)], before);
  assert.deepStrictEqual(fs.readdirSync(b.base).sort(), dirsBefore, 'no worktree folder appeared or went');
  assert.deepStrictEqual(b.remoteCalls, [], 'no fetch, pull or push was started');
});

test('a change that names no folder, or not as a string, is refused', async (t) => {
  const b = boot(t);
  const before = stateOf(b.r1);
  const dirsBefore = fs.readdirSync(b.base).sort();
  for (const view of ['seat', b.r1, null, undefined, 7, { name: 'seat' }, { name: 'seat', root: null },
    { name: 'seat', root: '' }, { name: 'seat', root: [b.r1] }, { name: 'seat', root: `${b.r1}/` }]) {
    for (const [method, args] of CHANGES(b, 'r1')) {
      assert.deepStrictEqual(await b.call(method, view, ...args), STALE, `${method} ${JSON.stringify(view)}`);
    }
  }
  assert.strictEqual(await b.shown(), b.r1);
  assert.deepStrictEqual(stateOf(b.r1), before);
  assert.deepStrictEqual(fs.readdirSync(b.base).sort(), dirsBefore);
  assert.deepStrictEqual(b.remoteCalls, []);
});

test('a peer session is still refused as remote by every change', async (t) => {
  const b = boot(t);
  for (const [method, args] of CHANGES(b, 'r1')) {
    assert.deepStrictEqual(await b.call(method, { name: 'far', root: b.r1 }, ...args), { ok: false, error: 'remote' }, method);
  }
});

test('with the folder the session has, each of the eleven works on that folder alone', async (t) => {
  const b = boot(t);
  const other = stateOf(b.r2);
  const view = { name: 'seat', root: b.r1 };
  const ok = async (method, ...args) => {
    const r = await b.call(method, view, ...args);
    assert.strictEqual(r.ok, true, `${method}: ${JSON.stringify(r)}`);
    return r;
  };
  const cached = () => git(b.r1, 'diff', '--cached', '--name-only');

  await ok('fs.write', 'a.txt', 'from the view\n');
  assert.strictEqual(fs.readFileSync(path.join(b.r1, 'a.txt'), 'utf8'), 'from the view\n');
  await ok('scm.unstage', 'staged.txt');
  assert.strictEqual(cached(), '');
  await ok('scm.stage', ['a.txt']);
  assert.strictEqual(cached(), 'a.txt');
  await ok('scm.commit', 'from the view', {});
  assert.strictEqual(git(b.r1, 'log', '-1', '--format=%s'), 'from the view');
  await ok('scm.discard', 'dirty.txt', { untracked: false });
  assert.strictEqual(fs.readFileSync(path.join(b.r1, 'dirty.txt'), 'utf8'), 'r1 dirty.txt\n');
  await ok('scm.checkout', 'made-by-view', { create: true });
  assert.strictEqual(git(b.r1, 'rev-parse', '--abbrev-ref', 'HEAD'), 'made-by-view');
  await ok('scm.remote', 'push');
  assert.deepStrictEqual(b.remoteCalls, [[b.r1, 'push', {}]]);

  const elsewhere = path.join(b.base, 'elsewhere');
  const made = await ok('wt.create', 'made-tree', { base: 'main', targetPath: elsewhere });
  assert.notStrictEqual(made.path, elsewhere);
  assert.ok(!fs.existsSync(elsewhere), 'a targetPath from the caller is not used');
  assert.ok(fs.existsSync(path.join(made.path, 'a.txt')));
  await ok('wt.remove', made.path);
  assert.ok(!fs.existsSync(made.path));

  const linked = path.join(b.base, 'r1-linked');
  await ok('wt.apply', linked);
  assert.strictEqual(await b.shown(), linked);
  assert.strictEqual((await b.call('fs.setRoot', { name: 'seat', root: linked }, b.r2)).ok, true);
  assert.strictEqual(await b.shown(), b.r2);
  assert.deepStrictEqual(stateOf(b.r2), other);
});

test('wt.remove takes only a worktree that the folder\'s repo lists', async (t) => {
  const b = boot(t);
  const view = { name: 'seat', root: b.r1 };
  const plain = path.join(b.base, 'plain');
  fs.mkdirSync(plain);
  const linked2 = path.join(b.base, 'r2-linked');
  for (const p of [linked2, plain, `${path.join(b.base, 'r1-linked')}/`, '', null, undefined, 'r1-linked']) {
    assert.deepStrictEqual(await b.call('wt.remove', view, p), NOT_A_TREE, JSON.stringify(p));
  }
  assert.strictEqual((await b.call('wt.remove', view, b.r1)).ok, false, 'the main tree is refused');
  for (const d of [linked2, plain, path.join(b.base, 'r1-linked'), b.r1]) assert.ok(fs.existsSync(d), d);
});

for (const method of ['wt.apply', 'wt.remove']) {
  test(`${method} is refused when the folder moves while git lists the worktrees`, async (t) => {
    let during = null;
    const b = boot(t, { leaf: { listWorktrees: async (cwd) => {
      const list = await gitWorktree.listWorktrees(cwd);
      if (during) await during();
      return list;
    } } });
    const linked = path.join(b.base, 'r1-linked');
    let moved = 0;
    during = async () => { moved += 1; await b.call('fs.setRoot', { name: 'seat', root: b.r1 }, b.r2); };
    assert.deepStrictEqual(await b.call(method, { name: 'seat', root: b.r1 }, linked), STALE);
    assert.strictEqual(moved, 1, 'ENTER: the folder moved inside the listing');
    assert.strictEqual(await b.shown(), b.r2);
    assert.ok(fs.existsSync(linked));
  });
}

test('a change from a view whose folder was deleted is refused, not made in the session directory', async (t) => {
  const b = boot(t);
  const gone = path.join(b.base, 'gone');
  fs.mkdirSync(gone);
  await b.call('fs.setRoot', { name: 'seat', root: b.r1 }, gone);
  assert.strictEqual(await b.shown(), gone);
  fs.rmdirSync(gone);
  assert.deepStrictEqual(await b.call('fs.write', { name: 'seat', root: gone }, 'a.txt', 'x'), STALE);
  assert.strictEqual(fs.readFileSync(path.join(b.r1, 'a.txt'), 'utf8'), 'r1 a.txt\n');
});
