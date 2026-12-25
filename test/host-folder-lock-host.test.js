'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const { LOCK_FILES, OWNER_FILES, HOST_LOCK_FILE_NAMES, OVERRIDE_VAR, OVERRIDE_WARNING, UNKNOWN_ADVICE } = require('../host-folder-lock');

const REPO = path.join(__dirname, '..');
const HEADLESS = path.join(REPO, 'headless-main.js');
const WAIT_MS = 400;
const HELD_RE = /\[startup\]\s+ownership held: data folder (.+), Clodex home (.+) \(one cooperating host per supported file system\)/;
const UP_RE = /engine up \(pid \d+\)/;
const SETTLED_RE = /restored workspace default: /;

function shellStub(root) {
  const file = path.join(root, 'login-shell');
  fs.writeFileSync(file, '#!/bin/sh\nif [ -n "$CLODEX_TEST_ENV_OUT" ]; then env > "$CLODEX_TEST_ENV_OUT"; fi\nprintf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\n', { mode: 0o755 });
  return file;
}

function hostEnv(root, { data, home, extra = {} }) {
  return {
    PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || '/tmp', ELECTRON_RUN_AS_NODE: '1',
    CLODEX_HOME: home, CLODEX_DATA_DIR: data, SHELL: shellStub(root), CLODEX_HOST_LOCK_WAIT_MS: String(WAIT_MS),
    ...extra,
  };
}

function run(t, cmd, args, env) {
  const proc = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '', code: null, signal: null };
  proc.stdout.on('data', (d) => { out.stdout += d; });
  proc.stderr.on('data', (d) => { out.stderr += d; });
  const exited = new Promise((resolve) => proc.on('close', (code, signal) => { out.code = code; out.signal = signal; resolve(out); }));
  t.after(() => { try { proc.kill('SIGKILL'); } catch {} });
  return {
    proc, out, exited,
    async waitFor(re, ms = 8000) {
      assert.ok(await until(() => re.test(out.stdout) || re.test(out.stderr) || out.code !== null, ms), `saw ${re} (code ${out.code})\n${out.stdout}\n${out.stderr}`);
      assert.ok(re.test(out.stdout) || re.test(out.stderr), `expected ${re} before exit ${out.code}\n${out.stdout}\n${out.stderr}`);
    },
  };
}

function host(t, root, folders) {
  return run(t, process.execPath, [HEADLESS], hostEnv(root, folders));
}

function snapshot(dir) {
  const out = {};
  const walk = (d, rel) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = path.join(d, e.name);
      const r = path.join(rel, e.name);
      if (e.isDirectory()) { out[`${r}/`] = 'dir'; walk(p, r); } else { const st = fs.statSync(p); out[r] = `${st.size}:${st.mtimeMs}`; }
    }
  };
  walk(dir, '');
  return out;
}

async function settled(snap) {
  let last = snap();
  for (;;) {
    await new Promise((r) => setTimeout(r, 150));
    const next = snap();
    if (JSON.stringify(next) === JSON.stringify(last)) return next;
    last = next;
  }
}

function changed(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => before[k] !== after[k]).sort();
}

function storeFiles(data) {
  return fs.readdirSync(data).filter((n) => !HOST_LOCK_FILE_NAMES.includes(n)).sort();
}

async function refused(t, root, folders, expectFolder) {
  const b = host(t, root, folders);
  const r = await b.exited;
  assert.strictEqual(r.code, 1, `refused with exit 1\n${r.stdout}\n${r.stderr}`);
  const lines = r.stderr.split('\n').filter((l) => /refusing to start/.test(l));
  assert.strictEqual(lines.length, 1, `one refusal line on stderr\n${r.stderr}`);
  assert.match(lines[0], new RegExp(`\\[startup\\]\\s+refusing to start: ${expectFolder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is in use by another Clodex \\(last recorded owner: headless \\d+\\.\\d+\\.\\d+, pid \\d+, since \\d{4}-\\d{2}-\\d{2}T[^)]+\\)$`));
  assert.ok(!r.stdout.includes('ownership held'), 'the refused host never says held');
  assert.ok(!UP_RE.test(r.stdout), 'the refused host never builds the engine');
  const log = fs.readFileSync(path.join(folders.home, 'clodex.log'), 'utf8');
  assert.ok(log.includes(lines[0].slice(lines[0].indexOf('refusing'))), 'the line is in the log too');
  return r;
}

const LAYOUTS = [
  ['only the data folder', (r) => [{ data: path.join(r, 'data'), home: path.join(r, 'home-a') }, { data: path.join(r, 'data'), home: path.join(r, 'home-b') }], 'data'],
  ['only the home', (r) => [{ data: path.join(r, 'data-a'), home: path.join(r, 'home') }, { data: path.join(r, 'data-b'), home: path.join(r, 'home') }], 'home'],
  ['both', (r) => [{ data: path.join(r, 'data'), home: path.join(r, 'home') }, { data: path.join(r, 'data'), home: path.join(r, 'home') }], 'data'],
];

for (const [label, layout, sharedKey] of LAYOUTS) {
  test(`acceptance, sharing ${label}: one real headless node reaches its stores, the second exits 1 with the line and leaves only its log; a read of the lock files changes nothing`, async (t) => {
    const root = mkTmpRoot('host-lock-host-');
    const [A, B] = layout(root);
    const a = host(t, root, A);
    await a.waitFor(HELD_RE);
    await a.waitFor(UP_RE);
    await a.waitFor(SETTLED_RE);
    assert.ok(storeFiles(A.data).includes('headless.pid'), `the winner reached store mutation: ${storeFiles(A.data)}`);
    const before = await settled(() => ({ data: snapshot(B.data), home: snapshot(B.home) }));
    const logBefore = (() => { try { return fs.readFileSync(path.join(B.home, 'clodex.log'), 'utf8'); } catch { return ''; } })();
    await refused(t, root, B, A[sharedKey]);
    const after = { data: snapshot(B.data), home: snapshot(B.home) };
    const touched = [...changed(before.data, after.data).map((k) => `data:${k}`), ...changed(before.home, after.home).map((k) => `home:${k}`)];
    const allowed = new Set(['home:clodex.log', `home:${LOCK_FILES.home}`, `data:${LOCK_FILES.data}`]);
    assert.deepStrictEqual(touched.filter((k) => !allowed.has(k)), [], `the refused node changed only its log: ${touched}`);
    for (const k of touched) {
      if (k === 'home:clodex.log') continue;
      const file = k.startsWith('data:') ? path.join(B.data, LOCK_FILES.data) : path.join(B.home, LOCK_FILES.home);
      assert.strictEqual(fs.statSync(file).size, 0, `${k} is the loser's own empty lock file in a folder it does not share`);
      assert.strictEqual(before[k.split(':')[0]][k.split(':')[1]], undefined, `${k} did not exist before`);
    }
    const logAfter = fs.readFileSync(path.join(B.home, 'clodex.log'), 'utf8');
    assert.ok(logAfter.startsWith(logBefore), 'the log only grew');
    if (sharedKey !== 'data') assert.strictEqual(fs.existsSync(path.join(B.data, 'headless.pid')), false, 'the refused node wrote no pidfile of its own');

    for (const [folder, name] of [[A.data, LOCK_FILES.data], [A.home, LOCK_FILES.home]]) {
      const bytes = fs.readFileSync(path.join(folder, name));
      assert.strictEqual(bytes.length, 0, `${name} is empty`);
      const fd = fs.openSync(path.join(folder, name), 'r+'); fs.closeSync(fd);
    }
    await refused(t, root, B, A[sharedKey]);
    assert.strictEqual(a.out.code, null, 'the winner is still running');
  });
}

test('acceptance, sharing neither: two real headless nodes both run', async (t) => {
  const root = mkTmpRoot('host-lock-host-');
  const a = host(t, root, { data: path.join(root, 'data-a'), home: path.join(root, 'home-a') });
  const b = host(t, root, { data: path.join(root, 'data-b'), home: path.join(root, 'home-b') });
  await a.waitFor(UP_RE);
  await b.waitFor(UP_RE);
  assert.match(a.out.stdout, HELD_RE);
  assert.match(b.out.stdout, HELD_RE);
  assert.strictEqual(a.out.code, null);
  assert.strictEqual(b.out.code, null);
});

test('acceptance: after SIGKILL of the winner the waiting node starts within its wait', async (t) => {
  const root = mkTmpRoot('host-lock-host-');
  const F = { data: path.join(root, 'data'), home: path.join(root, 'home') };
  const a = host(t, root, F);
  await a.waitFor(UP_RE);
  const b = run(t, process.execPath, [HEADLESS], hostEnv(root, { ...F, extra: { CLODEX_HOST_LOCK_WAIT_MS: '4000' } }));
  await until(() => fs.existsSync(path.join(F.home, 'clodex.log')) && b.proc.pid > 0, 1000);
  killPid(a.proc.pid, 'SIGKILL');
  await b.waitFor(HELD_RE, 6000);
  await b.waitFor(UP_RE);
  assert.strictEqual(b.out.code, null, 'the second node runs');
  const owner = JSON.parse(fs.readFileSync(path.join(F.data, OWNER_FILES.data), 'utf8'));
  assert.strictEqual(owner.pid, b.proc.pid, 'the owner file names the new host');
});

test('headless-main: the folder take sits after takeNodeSecrets and before the login-shell probe, the pidfile and the engine; onLost exits 1 without a store save', () => {
  const src = fs.readFileSync(HEADLESS, 'utf8');
  const secrets = src.indexOf('try { takeNodeSecrets(process.env, { log }); } catch (e) {');
  const take = src.indexOf('const hostFolders = takeHostFolders({');
  assert.ok(secrets > 0 && take > secrets, 'ENTER: the take follows the secrets block');
  for (const later of ['const pathMergeFailed = fixPathFromLoginShell();', 'acquirePidLock();\n', 'initLog();', 'const engine = ']) {
    assert.ok(src.indexOf(later) > take, `after the take: ${later}`);
  }
  const block = src.slice(take, src.indexOf('if (!hostFolders.degraded)'));
  assert.match(block, /onLost: \(answer\) => \{\s*log\.error\('startup', `folder ownership lost: \$\{refusalLine\(answer\)\}`\);\s*process\.exit\(1\);\s*\}/);
  assert.ok(!/onLost[\s\S]*?engine\.shutdown|onLost[\s\S]*?terminate\(/.test(block), 'onLost runs no shutdown path');
  assert.match(block, /if \(!hostFolders\.ok\) \{\s*log\.error\('startup', refusalLine\(hostFolders\)\);\s*if \(hostFolders\.why === 'unknown'\) log\.error\('startup', UNKNOWN_ADVICE\);\s*process\.exit\(1\);/);
  assert.match(src, /if \(!hostFolders\.degraded\) log\.info\('startup', heldLine\(\{ userDataPath, home: REGISTRY_DIR \}\)\);/);
  assert.match(UNKNOWN_ADVICE, /permissions/);
  assert.match(UNKNOWN_ADVICE, /local disk/);
  assert.match(UNKNOWN_ADVICE, new RegExp(`${OVERRIDE_VAR}=off`));
});

test('the override is not inherited: a real node started with CLODEX_HOST_LOCK=off logs the disabled line, its login-shell probe sees no variable, and a locked node on the same folders still refuses the next', async (t) => {
  const root = mkTmpRoot('host-lock-host-');
  const F = { data: path.join(root, 'data'), home: path.join(root, 'home') };
  const envOut = path.join(root, 'probe-env.txt');
  const a = run(t, process.execPath, [HEADLESS], hostEnv(root, { ...F, extra: { [OVERRIDE_VAR]: 'off', CLODEX_TEST_ENV_OUT: envOut } }));
  await a.waitFor(UP_RE);
  assert.ok(a.out.stdout.includes(`[host-lock]  ${OVERRIDE_WARNING}`), `the disabled line\n${a.out.stdout}`);
  assert.ok(!HELD_RE.test(a.out.stdout), 'not the held line');
  assert.strictEqual(fs.existsSync(path.join(F.data, LOCK_FILES.data)), false, 'no holder was started');
  const probeEnv = fs.readFileSync(envOut, 'utf8');
  assert.match(probeEnv, /^CLODEX_DATA_DIR=/m, 'ENTER: the login-shell probe (the first child the host starts) wrote its environment');
  assert.doesNotMatch(probeEnv, new RegExp(`^${OVERRIDE_VAR}=`, 'm'), 'the probe did not inherit the override');

  const G = { data: path.join(root, 'data-locked'), home: F.home };
  const b = host(t, root, G);
  await b.waitFor(HELD_RE);
  await b.waitFor(UP_RE);
  assert.strictEqual(b.out.code, null, 'a node without the variable takes the home the override left unguarded');
  assert.strictEqual(a.out.code, null, 'the override node keeps running beside it');
  await refused(t, root, { data: path.join(root, 'data-third'), home: F.home }, F.home);
});

const WORKLOAD = `
const path = require('path');
const [data, home, tag, count, wait] = process.argv.slice(2);
const { takeHostFolders, refusalLine } = require(path.join(process.env.CLODEX_TEST_REPO, 'host-folder-lock.js'));
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const taken = takeHostFolders({ userDataPath: data, home, kind: 'workload', version: '0', timeoutMs: Number(wait), onLost: () => process.exit(1) });
if (!taken.ok) { say({ tag, refused: refusalLine(taken) }); process.exit(1); }
const { initStores } = require(path.join(process.env.CLODEX_TEST_REPO, 'stores.js'));
const stores = initStores(data, { log: { info() {}, warn() {}, error() {}, debug() {} }, registryDir: home, resourcesDir: path.join(home, 'no-seed'), skillsResourcesDir: path.join(home, 'no-skills'), envDefaultsFile: path.join(home, 'no-env.json') });
const n = Number(count);
for (let i = 0; i < n; i++) stores.reminders.add({ agent: tag, kind: 'in', spec: 'in 1h', body: tag + ' ' + i, nextFireAt: Date.now() + 3600000 });
say({ tag, saved: n, seen: stores.reminders.list().length });
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

test('the workload: two processes gated as headless-main is, 120 saves each: the winner keeps all 120 and the loser none; a restart after SIGKILL reads all 120', async (t) => {
  const root = mkTmpRoot('host-lock-workload-');
  const script = path.join(root, 'workload.js');
  fs.writeFileSync(script, WORKLOAD);
  const F = { data: path.join(root, 'data'), home: path.join(root, 'home') };
  const env = { PATH: process.env.PATH, HOME: root, ELECTRON_RUN_AS_NODE: '1', CLODEX_TEST_REPO: REPO };
  const p = run(t, process.execPath, [script, F.data, F.home, 'P', '120', String(WAIT_MS)], env);
  const q = run(t, process.execPath, [script, F.data, F.home, 'Q', '120', String(WAIT_MS)], env);
  assert.ok(await until(() => p.out.stdout.includes('\n') && q.out.stdout.includes('\n'), 8000), `both answered\n${p.out.stdout}${q.out.stdout}${p.out.stderr}${q.out.stderr}`);
  const answers = [JSON.parse(p.out.stdout), JSON.parse(q.out.stdout)];
  const winner = answers.find((a) => a.saved);
  const loser = answers.find((a) => a.refused);
  assert.ok(winner && loser, `one winner, one loser: ${JSON.stringify(answers)}`);
  assert.strictEqual(winner.saved, 120);
  assert.match(loser.refused, /^refusing to start: .* is in use by another Clodex \(last recorded owner: workload 0, pid \d+/);
  const rows = JSON.parse(fs.readFileSync(path.join(F.data, 'reminders.json'), 'utf8'));
  assert.strictEqual(rows.length, 120, 'all 120 records on disk');
  assert.deepStrictEqual([...new Set(rows.map((r) => r.agent))], [winner.tag], 'none of the loser\'s');
  const loserProc = winner.tag === 'P' ? q : p;
  const winnerProc = winner.tag === 'P' ? p : q;
  assert.strictEqual((await loserProc.exited).code, 1);
  killPid(winnerProc.proc.pid, 'SIGKILL');
  const r = run(t, process.execPath, [script, F.data, F.home, 'R', '0', '3000'], env);
  assert.ok(await until(() => r.out.stdout.includes('\n'), 8000), `restart answered\n${r.out.stdout}${r.out.stderr}`);
  assert.deepStrictEqual(JSON.parse(r.out.stdout), { tag: 'R', saved: 0, seen: 120 });
});
