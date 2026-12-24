// Run: node --test
// Covers git-scm: the porcelain-v1 -z status parser (pure), and the live status/
// stage/unstage/commit loop against a real throwaway repo. Skipped without git.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const scm = require('../plugins/workbench/git-scm');
const { mkTmpRoot } = require('./lib/tmp-roots');

function gitOk() { try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; } }

function makeRepo() {
  const dir = mkTmpRoot('clodex-scm-');
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@t.co'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  return dir;
}

test('parseStatus: branch header + staged/unstaged/untracked classification', () => {
  // Two NUL-terminated records + branch line: M staged, ?? untracked.
  const z = '## main...origin/main [ahead 1, behind 2]\0M  staged.js\0?? new.txt\0';
  const r = scm.parseStatus(z);
  assert.strictEqual(r.branch, 'main');
  assert.strictEqual(r.upstream, 'origin/main');
  assert.strictEqual(r.ahead, 1);
  assert.strictEqual(r.behind, 2);
  const staged = r.files.find((f) => f.path === 'staged.js');
  assert.ok(staged.staged && !staged.untracked);
  const untr = r.files.find((f) => f.path === 'new.txt');
  assert.ok(untr.untracked && !untr.staged);
});

test('parseStatus: rename entry consumes the old-path NUL field', () => {
  const z = '## main\0R  new.js\0old.js\0';
  const r = scm.parseStatus(z);
  assert.strictEqual(r.files.length, 1);
  assert.strictEqual(r.files[0].path, 'new.js');
  assert.strictEqual(r.files[0].oldPath, 'old.js');
});

test('status → stage → commit round-trip on a real repo', { skip: !gitOk() }, async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n'); // modify tracked
  fs.writeFileSync(path.join(repo, 'b.txt'), 'new\n');       // untracked

  let st = await scm.status(repo);
  assert.strictEqual(st.ok, true);
  assert.strictEqual(st.files.length, 2);
  assert.ok(st.files.every((f) => !f.staged), 'nothing staged yet');

  assert.strictEqual((await scm.stage(repo, ['a.txt', 'b.txt'])).ok, true);
  st = await scm.status(repo);
  assert.ok(st.files.every((f) => f.staged), 'both staged after add');

  assert.strictEqual((await scm.unstage(repo, ['b.txt'])).ok, true);
  st = await scm.status(repo);
  assert.strictEqual(st.files.find((f) => f.path === 'b.txt').staged, false);

  const c = await scm.commit(repo, 'add two + b', {});
  assert.strictEqual(c.ok, true, c.error);
  st = await scm.status(repo);
  // Only b.txt remains (untracked, unstaged) after committing a.txt.
  assert.deepStrictEqual(st.files.map((f) => f.path), ['b.txt']);
});

test('commit refuses an empty message', { skip: !gitOk() }, async () => {
  const repo = makeRepo();
  const c = await scm.commit(repo, '   ', {});
  assert.strictEqual(c.ok, false);
  assert.match(c.error, /message is required/i);
});

test('discard restores a tracked file (destructive)', { skip: !gitOk() }, async () => {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'clobbered\n');
  assert.strictEqual((await scm.discard(repo, 'a.txt', {})).ok, true);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\n');
});

test('status: non-repo → ok:false, isRepo:false', async () => {
  const notRepo = mkTmpRoot('clodex-nr-');
  const r = await scm.status(notRepo);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.isRepo, false);
});

function plantedPackRemotes(dir) {
  const src = mkTmpRoot('clodex-scm-src-');
  execFileSync('git', ['-C', src, 'init', '-q'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', src, '-c', 'user.email=t@t.co', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 's'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const markers = [];
  for (const name of ['one', 'two']) {
    const marker = path.join(dir, `PACK_${name}`);
    markers.push(marker);
    execFileSync('git', ['-C', dir, 'remote', 'add', name, src], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
    execFileSync('git', ['-C', dir, 'config', `remote.${name}.uploadpack`, `touch '${marker}'; git-upload-pack`], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  }
  return markers;
}

test('remoteOp fetch with two remotes does not run a repo-planted remote.<n>.uploadpack', { skip: !gitOk() }, async () => {
  const dir = makeRepo();
  const markers = plantedPackRemotes(dir);
  const r = await scm.remoteOp(dir, 'fetch');
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), []);
  execFileSync('git', ['-C', dir, 'fetch', '--all', '--quiet'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), markers, 'ENTER: plain fetch --all runs both planted programs');
});

function addPlantedRemote(dir, name) {
  const src = execFileSync('git', ['-C', dir, 'config', 'remote.one.url'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim();
  const marker = path.join(dir, `PACK_${name}`);
  execFileSync('git', ['-C', dir, 'remote', 'add', name, src], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', `remote.${name}.uploadpack`, `touch '${marker}'; git-upload-pack`], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  return marker;
}

test('remoteOp fetch skips a remote whose name is also a remotes.<group> and runs no planted uploadpack', { skip: !gitOk() }, async () => {
  const dir = makeRepo();
  const markers = [...plantedPackRemotes(dir), addPlantedRemote(dir, 'three')];
  execFileSync('git', ['-C', dir, 'config', 'remotes.one', 'two three'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const r = await scm.remoteOp(dir, 'fetch');
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), []);
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(/skipped remote one/.test(r.output), r.output);
  execFileSync('git', ['-C', dir, 'fetch', '--quiet', 'one'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), markers.slice(1), 'ENTER: plain fetch of the group name runs the members\' planted programs');
});

test('remoteOp fetch leaves out a remote with skipFetchAll', { skip: !gitOk() }, async () => {
  const dir = makeRepo();
  plantedPackRemotes(dir);
  execFileSync('git', ['-C', dir, 'config', 'remote.two.skipFetchAll', 'true'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const r = await scm.remoteOp(dir, 'fetch');
  assert.strictEqual(r.ok, true, r.error);
  const refs = execFileSync('git', ['-C', dir, 'for-each-ref', '--format=%(refname)', 'refs/remotes'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.ok(refs.includes('refs/remotes/one/'), `ENTER: ${refs}`);
  assert.strictEqual(refs.includes('refs/remotes/two/'), false, refs);
});

test('remoteOp fetch fails closed when the remote-group lookup overflows its buffer', { skip: !gitOk() }, async () => {
  const dir = makeRepo();
  const markers = [...plantedPackRemotes(dir), addPlantedRemote(dir, 'three')];
  const pad = Array.from({ length: 42000 }, (_, i) => `\tp${i}${'k'.repeat(200)} = x\n`).join('');
  fs.appendFileSync(path.join(dir, '.git', 'config'), `[remotes]\n${pad}\tone = two three\n`);
  const r = await scm.remoteOp(dir, 'fetch');
  assert.deepStrictEqual(markers.filter((m) => fs.existsSync(m)), []);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /remote-group lookup failed/);
});
