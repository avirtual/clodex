'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { createCliHooks } = require('../cli-hooks');
const { pathFor } = require('../clodex-paths');
const { seatTmpDir, removeSeatTmp } = require('../credential-sandbox');
const { removeSeat, sweepSeatTmp, migrateSeatLayout } = require('../seat-layout');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { HOOK_SPAWN } = require('./lib/hook-run');

const ME = process.getuid ? process.getuid() : null;
const skip = ME === null;

function setup(deps = {}, protect = []) {
  const root = mkTmpRoot('seat-tmp-root-');
  const base = fs.realpathSync(mkTmpRoot('seat-tmp-base-'));
  const h = createCliHooks({
    REGISTRY_DIR: root,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
    seatTmpBase: base,
    ...deps,
  });
  h.setupClaudeHook('ana', null, null, [], [], [], null, null, [], false, null, protect);
  const script = pathFor(root, 'ana', 'hook');
  const envFile = path.join(base, 'env-file');
  const run = (named = true) => {
    const env = { ...process.env, CLAUDE_ENV_FILE: envFile };
    if (!named) delete env.CLAUDE_ENV_FILE;
    return cp.spawnSync('bash', [script], { ...HOOK_SPAWN, env, input: JSON.stringify({ source: 'resume' }), encoding: 'utf-8' });
  };
  return { root, base, script, envFile, run };
}

test('seat temp folder: the sandboxed seat script exports it only when the env file is named', { skip }, () => {
  const s = setup();
  assert.match(fs.readFileSync(s.script, 'utf-8'), /if \[ -n "\$\{CLAUDE_ENV_FILE:-\}" \]; then[\s\S]*export TMPDIR=/);
  const out = s.run(false);
  assert.strictEqual(out.status, 0, out.stderr);
  assert.deepStrictEqual(fs.readdirSync(s.base), []);
});

test('seat temp folder: a seat without the sandbox gets no export', { skip }, () => {
  const s = setup({}, null);
  assert.doesNotMatch(fs.readFileSync(s.script, 'utf-8'), /TMPDIR=|CLAUDE_ENV_FILE/);
  assert.strictEqual(s.run().status, 0);
  assert.strictEqual(fs.existsSync(s.envFile), false);
});

test('seat temp folder: running the script twice makes a 0700 folder and one export line', { skip }, () => {
  const s = setup();
  fs.writeFileSync(s.envFile, 'export OTHER=1');
  for (let i = 0; i < 2; i++) {
    const out = s.run();
    assert.strictEqual(out.status, 0, out.stderr);
    assert.strictEqual(out.stderr, '');
    assert.match(out.stdout, /You are the clodex agent named/);
  }
  const dir = seatTmpDir({ root: s.root, name: 'ana', base: s.base });
  assert.strictEqual(path.dirname(path.dirname(dir)), s.base);
  for (const d of [dir, path.dirname(dir)]) assert.strictEqual(fs.statSync(d).mode & 0o777, 0o700, d);
  assert.strictEqual(fs.readFileSync(s.envFile, 'utf-8'), `export OTHER=1\nexport TMPDIR='${dir}'\n`);
  const shell = cp.execFileSync('bash', ['-c', `source "${s.envFile}"; printf %s "$TMPDIR"`], { ...HOOK_SPAWN, encoding: 'utf-8' });
  assert.strictEqual(shell, dir);
});

test('seat temp folder: a parent owned by someone else is refused with one line and no export', { skip }, () => {
  const s = setup({ getuid: () => ME + 1 });
  const out = s.run();
  assert.strictEqual(out.status, 0, out.stderr);
  assert.match(out.stderr, /^clodex: seat temp folder not set: .* is not a folder of this user\n$/);
  assert.strictEqual(fs.existsSync(s.envFile), false);
});

test('seat temp folder: a hostile seat name is never joined into a path', { skip }, () => {
  for (const name of ['..', '.', '../x', 'a/b', '/etc', 'a b', "a'b", '', 'x'.repeat(65)]) {
    assert.strictEqual(seatTmpDir({ root: '/r', name }), null, JSON.stringify(name));
    assert.strictEqual(removeSeatTmp({ root: '/r', name }), null, JSON.stringify(name));
  }
  assert.strictEqual(path.basename(seatTmpDir({ root: '/r', name: '.hidden' })), '.hidden');
});

test('seat temp folder: removal leaves a parent of another user and a symlinked parent alone', { skip }, () => {
  const base = fs.realpathSync(mkTmpRoot('seat-tmp-base-'));
  const at = (uid) => seatTmpDir({ root: '/r', name: 'ana', base, uid });
  fs.mkdirSync(at(ME + 1), { recursive: true });
  assert.strictEqual(removeSeatTmp({ root: '/r', name: 'ana', base, uid: ME + 1 }), null);
  assert.ok(fs.existsSync(at(ME + 1)));
  const elsewhere = mkTmpRoot('seat-tmp-elsewhere-');
  fs.mkdirSync(path.join(elsewhere, 'ana'));
  fs.symlinkSync(elsewhere, path.dirname(at(ME)));
  assert.strictEqual(removeSeatTmp({ root: '/r', name: 'ana', base }), null);
  assert.ok(fs.existsSync(path.join(elsewhere, 'ana')));
});

test('seat temp folder: removeSeat deletes it with the seat', { skip }, (t) => {
  const root = mkTmpRoot('seat-tmp-root-');
  const dir = seatTmpDir({ root, name: 'ana' });
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'scratch'), 'x');
  const out = removeSeat({ root, name: 'ana' });
  assert.ok(out.removed.includes(dir), JSON.stringify(out));
  assert.strictEqual(fs.existsSync(dir), false);
});

test('seat temp folder: forgetSeatFiles deletes it for a non-assistant record', { skip }, (t) => {
  const root = mkTmpRoot('seat-tmp-root-');
  const dir = seatTmpDir({ root, name: 'ana' });
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  const warnings = [];
  const log = { info() {}, debug() {}, error() {}, warn: (...a) => warnings.push(a) };
  mk({ REGISTRY_DIR: root, log }).forgetSeatFiles('ana', { name: 'ana', type: 'claude' });
  assert.strictEqual(fs.existsSync(dir), false);
  assert.deepStrictEqual(warnings, []);
});

function seedSeatTmp(t, ...names) {
  const root = mkTmpRoot('seat-tmp-root-');
  const dirs = names.map((name) => seatTmpDir({ root, name }));
  t.after(() => fs.rmSync(path.dirname(dirs[0]), { recursive: true, force: true }));
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });
  return { root, dirs };
}

function exitHarness(root, records) {
  const warnings = [];
  const log = { info() {}, debug() {}, error() {}, warn: (...a) => warnings.push(a) };
  const persistence = {
    list: () => [...records.values()],
    get: (n) => records.get(n) || null,
    remove: (n) => records.delete(n),
    rename: (n, to) => { records.set(to, { ...records.get(n), name: to }); records.delete(n); return true; },
    upsert: (e) => records.set(e.name, e),
    snapshotSeat() {},
  };
  const noop = () => {};
  const m = mk({
    REGISTRY_DIR: root, log, getPersistence: () => persistence, path,
    DEFAULT_WORKSPACE_ID: 'default', resolveTeam: () => null, findProjectRoot: () => null,
    loadManifest: () => null, enqueueNotice: noop, registry: { unregister: noop },
    cleanupClaudeHook: noop, cleanupAgentPlugin: noop, cleanupSkills: noop,
  });
  return { m, warnings };
}

test('seat temp folder: a rename removes the folder under the old name', { skip }, async (t) => {
  const { root, dirs: [dir] } = seedSeatTmp(t, 'ana');
  const { m } = exitHarness(root, new Map([['ana', { name: 'ana', type: 'claude', cwd: root }]]));
  m.create = async () => {};
  const out = await m.rename('ana', 'bea');
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(fs.existsSync(dir), false);
});

test('seat temp folder: a killed seat loses it at process exit, a respawn kill keeps it', { skip }, async (t) => {
  const { root, dirs: [gone, kept] } = seedSeatTmp(t, 'ana', 'bea');
  const records = new Map(['ana', 'bea'].map((name) => [name, { name, type: 'claude' }]));
  const { m } = exitHarness(root, records);
  for (const [name, respawn] of [['ana', false], ['bea', true]]) {
    m.sessions.set(name, { name, agentType: 'claude', stream: { kill() {} } });
    await m.kill(name, { respawn });
  }
  assert.strictEqual(fs.existsSync(gone), true);
  m._cleanup('ana');
  m._cleanup('bea');
  assert.deepStrictEqual([...m.sessions.keys()], []);
  assert.strictEqual(fs.existsSync(gone), false);
  assert.strictEqual(fs.existsSync(kept), true);
});

test('seat temp folder: the start sweep removes only unrecorded seat folders of this parent', { skip }, () => {
  for (const sweep of [
    (root, names, base) => sweepSeatTmp({ root, names, base }),
    (root, names, base) => migrateSeatLayout({ root, names, seatTmpBase: base }),
  ]) {
    const root = mkTmpRoot('seat-tmp-root-');
    const base = fs.realpathSync(mkTmpRoot('seat-tmp-base-'));
    const at = (name, r = root) => seatTmpDir({ root: r, name, base });
    const parent = path.dirname(at('ana'));
    const other = at('old', '/another-root');
    for (const d of [at('ana'), at('old'), other, path.join(parent, 'not a name')]) fs.mkdirSync(d, { recursive: true });
    const target = mkTmpRoot('seat-tmp-elsewhere-');
    fs.writeFileSync(path.join(target, 'precious'), 'x');
    fs.symlinkSync(target, at('link'));
    sweep(root, ['ana'], base);
    assert.deepStrictEqual(fs.readdirSync(parent).sort(), ['ana', 'link', 'not a name']);
    assert.ok(fs.existsSync(other));
    assert.ok(fs.existsSync(path.join(target, 'precious')));
  }
});
