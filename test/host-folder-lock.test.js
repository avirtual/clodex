'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const {
  takeHostFolders, refusalLine, LOCK_FILES, OWNER_FILES, HOST_LOCK_FILE_NAMES, OVERRIDE_VAR,
  OVERRIDE_WARNING, UNSUPPORTED_WARNING,
} = require('../host-folder-lock');
const { findOrphans } = require('../legacy-sweep');

const MODULE = path.join(__dirname, '..', 'host-folder-lock.js');
const HOLDER = path.join(__dirname, '..', 'host-folder-lock-holder.js');
const WAIT = 300;
const CHILD_ENV = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };

const TAKER = `
const { takeHostFolders } = require(process.argv[2]);
const mode = process.argv[3];
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let held = null;
if (mode === 'hold') {
  const [data, home, wait] = process.argv.slice(4);
  held = takeHostFolders({ userDataPath: data, home, kind: 'taker', version: '0', timeoutMs: Number(wait), onLost: (a) => say({ lost: a }) });
  say({ ok: held.ok, why: held.why, holderPid: held.ok ? held.holderPid() : 0 });
}
if (mode === 'rounds') {
  const [base, wait] = process.argv.slice(4);
  let buf = '';
  process.stdin.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\\n')) >= 0) {
      const n = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!n) continue;
      if (held && held.ok) held.release();
      held = takeHostFolders({ userDataPath: base + '/r' + n + '/data', home: base + '/r' + n + '/home', timeoutMs: Number(wait) });
      say({ round: n, ok: held.ok, why: held.why });
    }
  });
}
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

const STUBS = {
  unsupported: 'process.stdout.write(JSON.stringify({ state: "unsupported" }) + "\\n");',
  silent: 'setInterval(() => {}, 1000);',
  garbage: 'process.stdout.write("not an answer\\n"); setInterval(() => {}, 1000);',
  busyAfterFirst: `
const fs = require('fs');
const marker = process.argv[2] + '.stub-ran';
if (fs.existsSync(marker)) { process.stdout.write(JSON.stringify({ state: 'busy', which: 'data' }) + '\\n'); process.exit(0); }
fs.writeFileSync(marker, '1');
process.stdout.write(JSON.stringify({ state: 'held', pid: process.pid }) + '\\n');
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`,
};

function mkRoot() { return mkTmpRoot('host-folder-lock-'); }
function folders(root, tag = '') { return { data: path.join(root, `data${tag}`), home: path.join(root, `home${tag}`) }; }
function logger() {
  const warns = [];
  return { warns, log: { warn: (tag, m) => warns.push(`${tag}: ${m}`), info() {}, error() {} } };
}
function stub(root, name) {
  const file = path.join(root, `stub-${name}.js`);
  fs.writeFileSync(file, STUBS[name]);
  return file;
}
function take(f, extra = {}) {
  return takeHostFolders({ userDataPath: f.data, home: f.home, kind: 'test', version: '1.2.3', timeoutMs: WAIT, env: { PATH: process.env.PATH }, ...extra });
}
function bytesOf(file) { return fs.readFileSync(file); }

function child(t, script, args) {
  const file = path.join(mkRoot(), 'taker.js');
  fs.writeFileSync(file, script);
  const c = spawn(process.execPath, [file, ...args], { env: CHILD_ENV, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  let buf = '';
  c.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, nl))); buf = buf.slice(nl + 1); }
  });
  t.after(() => { try { c.kill('SIGKILL'); } catch {} });
  return { proc: c, lines, next: async (n) => { assert.ok(await until(() => lines.length >= n, 5000), `child answered ${n} time(s)`); return lines[n - 1]; } };
}

function isAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

test('fail closed: a 0444 lock file, a garbage lock file and an unwritable folder each answer unknown, never held or busy, bytes unchanged', (t) => {
  const root = mkRoot();
  const cases = [];
  const ro = folders(root, '-ro'); fs.mkdirSync(ro.data, { recursive: true }); fs.mkdirSync(ro.home, { recursive: true });
  fs.writeFileSync(path.join(ro.data, LOCK_FILES.data), '', { mode: 0o444 });
  cases.push(['0444 lock file', ro, path.join(ro.data, LOCK_FILES.data), 'data']);
  const gb = folders(root, '-garbage'); fs.mkdirSync(gb.data, { recursive: true }); fs.mkdirSync(gb.home, { recursive: true });
  fs.writeFileSync(path.join(gb.home, LOCK_FILES.home), 'this is not a database\n');
  cases.push(['garbage lock file', gb, path.join(gb.home, LOCK_FILES.home), 'home']);
  const sb = folders(root, '-short'); fs.mkdirSync(sb.data, { recursive: true }); fs.mkdirSync(sb.home, { recursive: true });
  fs.writeFileSync(path.join(sb.data, LOCK_FILES.data), 'x');
  cases.push(['one-byte lock file (SQLite reads one byte as an empty database)', sb, path.join(sb.data, LOCK_FILES.data), 'data']);
  const uw = folders(root, '-unwritable'); fs.mkdirSync(uw.data, { recursive: true }); fs.mkdirSync(uw.home, { recursive: true });
  fs.chmodSync(uw.data, 0o555);
  t.after(() => fs.chmodSync(uw.data, 0o755));
  cases.push(['unwritable folder', uw, null, 'data']);
  for (const [label, f, lockFile, which] of cases) {
    const before = lockFile ? bytesOf(lockFile) : null;
    const a = take(f);
    t.after(() => { if (a.ok) a.release(); });
    assert.strictEqual(a.ok, false, `${label}: refused`);
    assert.strictEqual(a.why, 'unknown', `${label}: unknown, not ${a.why}`);
    assert.strictEqual(a.folder, f[which], `${label}: names the folder`);
    assert.ok(a.code && a.message, `${label}: carries code and message: ${JSON.stringify(a)}`);
    assert.match(refusalLine(a), /^refusing to start: could not establish ownership of .* \(\S+: .+\)$/);
    if (lockFile) assert.deepStrictEqual(bytesOf(lockFile), before, `${label}: lock bytes unchanged`);
    assert.strictEqual(fs.existsSync(path.join(f.data, OWNER_FILES.data)), false, `${label}: no owner file written`);
  }
});

test('fail closed: a holder that says nothing, prints garbage or exits first is unknown and is killed', async (t) => {
  const root = mkRoot();
  for (const [name, code] of [['silent', 'HOLDER_TIMEOUT'], ['garbage', 'HOLDER_OUTPUT']]) {
    const f = folders(root, `-${name}`);
    const a = take(f, { holderScript: stub(root, name), timeoutMs: 100 });
    assert.deepStrictEqual({ ok: a.ok, why: a.why, code: a.code, folder: a.folder }, { ok: false, why: 'unknown', code, folder: f.data }, name);
  }
  const f = folders(root, '-exit');
  const exits = path.join(root, 'stub-exit.js');
  fs.writeFileSync(exits, 'process.exit(3);');
  const a = take(f, { holderScript: exits });
  assert.deepStrictEqual({ ok: a.ok, why: a.why, code: a.code }, { ok: false, why: 'unknown', code: 'HOLDER_EXIT' });
  assert.match(a.message, /exited \(3\)/);
});

test('fail closed: unsupported and the override each give ok with degraded and one warning; the override is consumed', (t) => {
  const root = mkRoot();
  const f = folders(root);
  const u = logger();
  const a = take(f, { holderScript: stub(root, 'unsupported'), log: u.log });
  assert.deepStrictEqual(a, { ok: true, degraded: 'unsupported' });
  assert.deepStrictEqual(u.warns, [`host-lock: ${UNSUPPORTED_WARNING}`]);
  assert.match(UNSUPPORTED_WARNING, /erase each other's records/);
  assert.match(UNSUPPORTED_WARNING, /Node 22\.13 or newer/);
  assert.strictEqual(fs.existsSync(path.join(f.data, LOCK_FILES.data)), false, 'the stub opened nothing');

  const o = logger();
  const env = { [OVERRIDE_VAR]: 'off', PATH: process.env.PATH };
  const b = take(f, { env, log: o.log, holderScript: path.join(root, 'never-started.js') });
  assert.deepStrictEqual(b, { ok: true, degraded: 'override' });
  assert.deepStrictEqual(o.warns, [`host-lock: ${OVERRIDE_WARNING}`]);
  assert.match(OVERRIDE_WARNING, /erase each other's records/);
  assert.strictEqual(env[OVERRIDE_VAR], undefined, 'the override is consumed');
  assert.notStrictEqual(OVERRIDE_WARNING, UNSUPPORTED_WARNING);

  const other = { [OVERRIDE_VAR]: 'OFF', PATH: process.env.PATH };
  const c = take(f, { env: other });
  t.after(() => { if (c.ok) c.release(); });
  assert.deepStrictEqual({ ok: c.ok, degraded: c.degraded }, { ok: true, degraded: undefined }, 'any other value is not an override and the lock is taken');
  assert.strictEqual(other[OVERRIDE_VAR], undefined, 'consumed whatever its value');
});

test('isolated holder (a): the owning process opening and closing the lock file by name, symlink and hard link does not drop the lock', async (t) => {
  const root = mkRoot();
  const f = folders(root);
  const a = take(f);
  t.after(() => { if (a.ok) a.release(); });
  assert.strictEqual(a.ok, true);
  for (const which of ['data', 'home']) {
    const lock = path.join(f[which], LOCK_FILES[which]);
    const link = path.join(root, `${which}-symlink`);
    const hard = path.join(root, `${which}-hardlink`);
    fs.symlinkSync(lock, link);
    fs.linkSync(lock, hard);
    for (const p of [lock, link, hard]) {
      const fd = fs.openSync(p, 'r+');
      fs.readSync(fd, Buffer.alloc(16), 0, 16, 0);
      fs.closeSync(fd);
      fs.readFileSync(p);
    }
  }
  const b = await child(t, TAKER, [MODULE, 'hold', f.data, path.join(root, 'home-b'), String(WAIT)]).next(1);
  assert.deepStrictEqual({ ok: b.ok, why: b.why }, { ok: false, why: 'busy' }, 'another process is still refused the data folder');
  const c = await child(t, TAKER, [MODULE, 'hold', path.join(root, 'data-c'), f.home, String(WAIT)]).next(1);
  assert.deepStrictEqual({ ok: c.ok, why: c.why }, { ok: false, why: 'busy' }, 'another process is still refused the home');
});

test('isolated holder (b): SIGKILL of the owning process frees the folders for a waiting taker', async (t) => {
  const root = mkRoot();
  const f = folders(root);
  const owner = child(t, TAKER, [MODULE, 'hold', f.data, f.home, String(WAIT)]);
  const first = await owner.next(1);
  assert.strictEqual(first.ok, true);
  const refused = take(f);
  assert.strictEqual(refused.ok, false);
  assert.strictEqual(refused.why, 'busy');
  killPid(owner.proc.pid, 'SIGKILL');
  const t0 = Date.now();
  const b = take(f, { timeoutMs: 2000 });
  t.after(() => { if (b.ok) b.release(); });
  assert.strictEqual(b.ok, true, `taken after SIGKILL of the owner: ${JSON.stringify(b)}`);
  assert.ok(Date.now() - t0 < 2000 + 1500, 'within its wait');
  assert.ok(await until(() => !isAlive(first.holderPid), 2000), 'the orphaned holder died with its owner');
});

test('isolated holder (c): a killed holder is replaced with one warning and no onLost; a busy retake calls onLost exactly once', async (t) => {
  const root = mkRoot();
  const f = folders(root);
  const { warns, log } = logger();
  let lost = 0;
  const a = take(f, { log, onLost: () => { lost++; } });
  t.after(() => { if (a.ok) a.release(); });
  assert.strictEqual(a.ok, true);
  const pid1 = a.holderPid();
  killPid(pid1, 'SIGKILL');
  assert.ok(await until(() => a.holderPid() !== pid1 && a.holderPid() > 0, 5000), 'a new holder replaced the killed one');
  assert.deepStrictEqual(warns, ['host-lock: folder lock holder exited (SIGKILL); ownership taken again']);
  assert.strictEqual(lost, 0);
  const b = take({ data: f.data, home: path.join(root, 'home-b') });
  t.after(() => { if (b.ok) b.release(); });
  assert.strictEqual(b.why, 'busy', 'still owned after the retake');

  const g = folders(root, '-stub');
  const lostWith = [];
  const c = take(g, { holderScript: stub(root, 'busyAfterFirst'), onLost: (ans) => lostWith.push(ans) });
  t.after(() => { if (c.ok) c.release(); });
  assert.strictEqual(c.ok, true);
  killPid(c.holderPid(), 'SIGKILL');
  assert.ok(await until(() => lostWith.length > 0, 5000), 'onLost called');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(lostWith.length, 1);
  assert.deepStrictEqual({ ok: lostWith[0].ok, why: lostWith[0].why, folder: lostWith[0].folder }, { ok: false, why: 'busy', folder: g.data });
  assert.strictEqual(c.holderPid(), 0, 'no holder after the loss');
});

test('partial take: a busy home does not keep the data folder, and a retry after the home is free is held', (t) => {
  const root = mkRoot();
  const a = take({ data: path.join(root, 'd1'), home: path.join(root, 'h') });
  t.after(() => { if (a.ok) a.release(); });
  assert.strictEqual(a.ok, true);
  const b = take({ data: path.join(root, 'd2'), home: path.join(root, 'h') });
  t.after(() => { if (b.ok) b.release(); });
  assert.deepStrictEqual({ ok: b.ok, why: b.why, folder: b.folder }, { ok: false, why: 'busy', folder: path.join(root, 'h') });
  assert.strictEqual(fs.existsSync(path.join(root, 'd2', OWNER_FILES.data)), false, 'no owner file after a partial take');
  const c = take({ data: path.join(root, 'd2'), home: path.join(root, 'h3') });
  t.after(() => { if (c.ok) c.release(); });
  assert.strictEqual(c.ok, true, `a third taker gets the data folder the partial take touched: ${JSON.stringify(c)}`);
  c.release();
  a.release();
  const d = take({ data: path.join(root, 'd2'), home: path.join(root, 'h'), timeoutMs: 1500 });
  t.after(() => { if (d.ok) d.release(); });
  assert.strictEqual(d.ok, true, `retry once the home is free: ${JSON.stringify(d)}`);
});

test('the wait: a holder that exits after about half a second is outwaited; a holder that stays answers busy no sooner than the wait', async (t) => {
  const root = mkRoot();
  const f = folders(root);
  fs.mkdirSync(f.data); fs.mkdirSync(f.home);
  const holderCmd = [process.execPath, HOLDER, path.join(f.data, LOCK_FILES.data), path.join(f.home, LOCK_FILES.home), '100'].map((s) => `'${s}'`).join(' ');
  const holder = spawn('/bin/sh', ['-c', `sleep 0.5 | ${holderCmd}`], { env: CHILD_ENV, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { try { holder.kill('SIGKILL'); } catch {} });
  let out = '';
  holder.stdout.on('data', (d) => { out += d; });
  assert.ok(await until(() => out.includes('\n'), 5000));
  assert.deepStrictEqual(JSON.parse(out).state, 'held');
  const t0 = Date.now();
  const a = take(f, { timeoutMs: 2000 });
  t.after(() => { if (a.ok) a.release(); });
  const took = Date.now() - t0;
  assert.strictEqual(a.ok, true, `the waiter gets it: ${JSON.stringify(a)}`);
  assert.ok(took >= 100 && took < 2000, `waited for the holder to exit, ${took} ms`);

  const t1 = Date.now();
  const b = take({ data: f.data, home: path.join(root, 'home-b') }, { timeoutMs: 300 });
  t.after(() => { if (b.ok) b.release(); });
  assert.strictEqual(b.why, 'busy');
  assert.ok(Date.now() - t1 >= 300, `busy no sooner than the wait: ${Date.now() - t1} ms`);
});

for (const [label, rounds] of [['rounds 1-5', [1, 2, 3, 4, 5]], ['rounds 6-10', [6, 7, 8, 9, 10]]]) {
  test(`race: three real processes released at one instant, ${label}: exactly one wins each round`, async (t) => {
    const root = mkRoot();
    const takers = [0, 1, 2].map(() => child(t, TAKER, [MODULE, 'rounds', root, '200']));
    for (const [i, n] of rounds.entries()) {
      for (const tk of takers) tk.proc.stdin.write(`${n}\n`);
      const answers = await Promise.all(takers.map((tk) => tk.next(i + 1)));
      const winners = answers.filter((a) => a.ok).length;
      assert.strictEqual(winners, 1, `round ${n}: ${JSON.stringify(answers)}`);
      assert.deepStrictEqual(answers.filter((a) => !a.ok).map((a) => a.why), ['busy', 'busy'], `round ${n}: the losers are busy, not unknown`);
    }
  });
}

test('owner file: malformed and stale owner files change no answer; the text claims no more than "last recorded owner" or "another Clodex"', (t) => {
  const root = mkRoot();
  const f = folders(root);
  fs.mkdirSync(f.data, { recursive: true });
  fs.writeFileSync(path.join(f.data, OWNER_FILES.data), JSON.stringify({ v: 1, pid: 2147483000, kind: 'desktop', version: '9.9.9', hostname: 'elsewhere', startedAt: '2020-01-01T00:00:00.000Z' }));
  const a = take(f);
  t.after(() => { if (a.ok) a.release(); });
  assert.strictEqual(a.ok, true, 'a stale owner file with nobody holding the lock does not refuse');
  const own = JSON.parse(fs.readFileSync(path.join(f.data, OWNER_FILES.data), 'utf8'));
  assert.deepStrictEqual({ v: own.v, pid: own.pid, kind: own.kind, version: own.version }, { v: 1, pid: process.pid, kind: 'test', version: '1.2.3' });
  assert.strictEqual(fs.statSync(path.join(f.data, OWNER_FILES.data)).mode & 0o777, 0o600);

  const b = take({ data: f.data, home: path.join(root, 'home-b') });
  assert.strictEqual(b.why, 'busy');
  assert.strictEqual(refusalLine(b), `refusing to start: ${f.data} is in use by another Clodex (last recorded owner: test 1.2.3, pid ${process.pid}, since ${own.startedAt})`);

  fs.writeFileSync(path.join(f.data, OWNER_FILES.data), '{not json');
  const c = take({ data: f.data, home: path.join(root, 'home-c') });
  assert.deepStrictEqual({ ok: c.ok, why: c.why, owner: c.owner }, { ok: false, why: 'busy', owner: null });
  assert.strictEqual(refusalLine(c), `refusing to start: ${f.data} is in use by another Clodex`);

  fs.writeFileSync(path.join(f.data, OWNER_FILES.data), JSON.stringify({ v: 7, pid: 'x', kind: 42 }));
  const d = take({ data: f.data, home: path.join(root, 'home-d') });
  assert.deepStrictEqual({ ok: d.ok, why: d.why, owner: d.owner }, { ok: false, why: 'busy', owner: null });
  assert.strictEqual(refusalLine(d), `refusing to start: ${f.data} is in use by another Clodex`);

  fs.rmSync(path.join(f.data, OWNER_FILES.data));
  const e = take({ data: f.data, home: path.join(root, 'home-e') });
  assert.strictEqual(e.why, 'busy');
  assert.strictEqual(refusalLine(e), `refusing to start: ${f.data} is in use by another Clodex`);
  assert.strictEqual(fs.existsSync(path.join(f.data, OWNER_FILES.data)), false, 'a refused taker writes no owner file');
});

test('data folder and home the same path: held, with both lock files in that folder', (t) => {
  const root = mkRoot();
  const one = path.join(root, 'one');
  const a = take({ data: one, home: one });
  t.after(() => { if (a.ok) a.release(); });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.deepStrictEqual(fs.readdirSync(one).sort(), [...HOST_LOCK_FILE_NAMES].sort());
  for (const n of [LOCK_FILES.data, LOCK_FILES.home]) assert.strictEqual(fs.statSync(path.join(one, n)).size, 0, `${n} stays empty`);
  const b = take({ data: path.join(root, 'two'), home: one });
  t.after(() => { if (b.ok) b.release(); });
  assert.deepStrictEqual({ ok: b.ok, why: b.why, folder: b.folder }, { ok: false, why: 'busy', folder: one });
});

test('the holder requires only node:sqlite and fs, and the orphan pass never reports a lock or owner file', () => {
  const src = fs.readFileSync(HOLDER, 'utf8');
  assert.deepStrictEqual([...src.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort(), ['fs', 'node:sqlite']);
  for (const verb of ['unlinkSync', 'rmSync', 'truncateSync', 'writeFileSync', "'w'", "'w+'"]) assert.ok(!src.includes(verb), `holder never ${verb}`);
  assert.match(src, /openSync\(file, 'wx', 0o600\)/);
  assert.match(src, /PRAGMA journal_mode=MEMORY/);
  assert.match(src, /BEGIN EXCLUSIVE/);
  const { orphanRootFiles } = findOrphans({ rootEntries: [...HOST_LOCK_FILE_NAMES, 'stray.json'], candidates: new Set() });
  assert.deepStrictEqual(orphanRootFiles, ['stray.json']);
});
