'use strict';

// run-tests.js — `npm test`. Runs the suite through `node --test` and refuses
// to report green when a failure escaped the counters.
//
// Why a wrapper exists at all: an error thrown on an async continuation that
// outlives its test is counted PASS (see scripts/test-escapes.js). Node's exit
// code is honest about it, but the COUNT is not, and the diagnostic naming the
// test is dropped by the `dot` reporter our digest path used. So the run is
// done with TWO reporters — the caller's on stdout, plus tap into a temp file
// that nothing formats away — and the tap stream is scanned for escapes.
//
//   node scripts/run-tests.js                     # spec reporter (a human)
//   node scripts/run-tests.js --reporter=dot      # one-line digest (the agent)
//   node scripts/run-tests.js [--reporter=X] FILE…
//
// Anything after the flag is passed through to `node --test` verbatim.
//
// This wrapper never converts a bad run into a good one: a named test path that
// does not exist, a spawn failure, a missing or empty tap file, a run that
// produced no summary, or a throw inside the escape analysis all exit non-zero
// with the reason on stderr.

const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseEscapes, formatEscapes } = require('./test-escapes.js');

const ROOT = path.join(__dirname, '..');
const LEDGER_FILES_MAX = 20;
const LEDGER_PATH_MAX = 300;
const IDENTITY_PS_TIMEOUT_MS = 2000;
const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';
const UTC_PREFIX = 'utc:';
const SUPERVISE = '--supervise-run';
const KILL_GRACE_MS = 5000;
const SANDBOX_SKIP_REASON = 'seat sandbox: ps cannot start';
const SUPERVISE_BACKSTOP_MS = 10000;
const SUPERVISE_POLL_MS = 100;
const SUPERVISE_PARENT_POLL_MS = 500;
const TEST_EXTS = ['js', 'mjs', 'cjs'];
const TEST_FILE_RE = new RegExp(`\\.test\\.(?:${TEST_EXTS.join('|')})$`);

function parseStatStartTime(line) {
  const s = String(line || '');
  const close = s.lastIndexOf(')');
  if (close < 0) return null;
  const fields = s.slice(close + 1).trim().split(/\s+/);
  const start = fields[19];
  return start && /^\d+$/.test(start) ? start : null;
}

function psEnv() {
  return { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
}

function runPs(args, env = psEnv()) {
  return execFileSync('ps', args, {
    encoding: 'utf8',
    timeout: IDENTITY_PS_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
}

function nonEmpty(s) {
  const t = String(s == null ? '' : s).trim();
  return t || null;
}

function processIdentity(pid, { platform = process.platform, readFile = (p) => fs.readFileSync(p, 'utf8'), run = runPs } = {}) {
  try {
    if (platform === 'linux') {
      const boot = nonEmpty(readFile(BOOT_ID_FILE));
      const start = parseStatStartTime(readFile(`/proc/${pid}/stat`));
      return boot && start ? `${boot}:${start}` : null;
    }
    const start = nonEmpty(run(['-o', 'lstart=', '-p', String(pid)], psEnv()));
    return start ? `${UTC_PREFIX}${start}` : null;
  } catch {
    return null;
  }
}

function usableIdentity(recorded, platform = process.platform) {
  const id = nonEmpty(recorded);
  return id && (platform === 'linux') !== id.startsWith(UTC_PREFIX) ? id : null;
}

if (require.main !== module) {
  if (!require.main) require('events').defaultMaxListeners = 20;
  module.exports = Object.assign(fileTimesReporter, { parseJunit, durationRows, renderDurations, renderTimes, slowListedFiles, suiteFiles, assignShards, ledgerFiles, ledgerEnvDropped, LEDGER_FILES_MAX, LEDGER_PATH_MAX, processIdentity, usableIdentity, createSuiteLock, SANDBOX_SKIP_REASON });
  return;
}

function descendantPids(rootPid) {
  const children = new Map();
  try {
    for (const line of runPs(['-A', '-o', 'pid=,ppid=']).split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
  } catch {}
  const found = [...(children.get(rootPid) || [])];
  for (let i = 0; i < found.length; i++) found.push(...(children.get(found[i]) || []));
  return found;
}

function superviseRun([marker, limitMs, graceMs, ...args]) {
  const wrapper = Number(process.env.CLODEX_TEST_WRAPPER_PID) > 0 ? Number(process.env.CLODEX_TEST_WRAPPER_PID) : null;
  delete process.env.CLODEX_TEST_WRAPPER_PID;
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  const tree = new Set([child.pid]);
  const sweep = () => { for (const pid of descendantPids(process.pid)) tree.add(pid); };
  const signalTree = (sig) => {
    let alive = 0;
    for (const pid of tree) {
      if (!(pid > 0)) continue;
      try { process.kill(pid, sig); alive++; } catch {}
    }
    return alive;
  };
  let ending = false;
  const endTree = (sig, done) => {
    ending = true;
    clearTimeout(limit);
    sweep();
    child.kill(sig);
    signalTree(sig);
    const killAt = Date.now() + Number(graceMs);
    setInterval(() => {
      const ended = child.exitCode !== null || child.signalCode !== null;
      if (Date.now() < killAt && !(ended && [...tree].every((pid) => pid === child.pid || !isAlive(pid)))) return;
      sweep();
      child.kill('SIGKILL');
      if (ended) tree.delete(child.pid);
      signalTree('SIGKILL');
      done();
    }, SUPERVISE_POLL_MS);
  };
  const limit = setTimeout(() => {
    fs.writeFileSync(marker, '');
    endTree('SIGTERM', () => process.exit(1));
  }, Number(limitMs));
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(sig, () => {
      if (ending) return;
      endTree(sig, () => { process.removeAllListeners(sig); process.kill(process.pid, sig); });
    });
  }
  const parent = process.ppid;
  setInterval(() => {
    if (ending) return;
    if (wrapper !== null && !isAlive(wrapper)) process.kill(0, 'SIGKILL');
    if (process.ppid !== parent) endTree('SIGTERM', () => process.exit(1));
  }, SUPERVISE_PARENT_POLL_MS).unref();
  child.on('error', (e) => { console.error(`run-tests: could not start node --test: ${e.message}`); process.exit(1); });
  child.on('exit', (code, signal) => {
    if (ending) return;
    clearTimeout(limit);
    if (signal) process.kill(process.pid, signal);
    else process.exit(code);
  });
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

if (process.argv[2] === SUPERVISE) {
  superviseRun(process.argv.slice(3));
  return;
}

let reporter = process.env.CLODEX_TEST_REPORTER || 'spec';
const passthrough = [];
let showDurations = false;
let showTimes = 0;
let shardArg = null;
let shardTimesArg = null;
const argv = process.argv.slice(2);
while (argv.length) {
  const arg = argv.shift();
  const m = /^--(reporter|shard|shard-times|times)=(.*)$/.exec(arg);
  if (m && m[1] === 'reporter') {
    if (!m[2]) die('--reporter takes a reporter name, got ""');
    reporter = m[2];
  }
  else if (m && m[1] === 'shard') shardArg = m[2];
  else if (m && m[1] === 'shard-times') shardTimesArg = m[2];
  else if (m && m[1] === 'times') {
    if (!/^[1-9]\d*$/.test(m[2])) die(`--times takes a count of files, got "${m[2]}"`);
    showTimes = Number(m[2]);
  }
  else if (arg === '--shard') shardArg = argv.shift() || '';
  else if (arg === '--shard-times') shardTimesArg = argv.shift() || '';
  else if (arg === '--durations') showDurations = true;
  else if (arg === '--times') showTimes = /^[1-9]\d*$/.test(argv[0] || '') ? Number(argv.shift()) : 10;
  else passthrough.push(arg);
}

function die(msg, code) {
  console.error(`run-tests: ${msg}`);
  process.exit(code || 1);
}

// A named path that does not exist must not yield a run at all. Node splits on
// the shape: a literal missing path exits non-zero, but a GLOB matching nothing
// runs ZERO tests and exits 0 — a green report over a run that executed nothing,
// the one thing this wrapper must never emit. Unexpanded globs do reach here:
// sh without nullglob passes a pattern that matched nothing through literally.
// Flag vs path is the leading `-`, the same rule `sweeping` uses below, so the
// file keeps ONE definition of "names a target".
const missing = passthrough.filter((a) => {
  if (a.startsWith('-')) return false;
  // spawnSync runs with cwd: ROOT — resolve against ROOT, not process.cwd().
  if (/[*?[\]{}]/.test(a)) {
    // Without globSync (node < 22) node cannot glob its own test args either,
    // so an unmatched pattern takes the literal path and exits non-zero anyway.
    if (typeof fs.globSync !== 'function') return false;
    // Fails OPEN: a pattern globSync rejects is node's to refuse, with node's
    // own message, not ours to turn into a wrapper stack trace. (It does not
    // throw on the installed node — `foo[bar` returns [] on 25.8.1 — so this is
    // belt-and-braces against a future glob implementation, not a live bug.)
    try {
      return fs.globSync(a, { cwd: ROOT }).length === 0;
    } catch { return false; }
  }
  return !fs.existsSync(path.resolve(ROOT, a));
});
// Name what the path was resolved AGAINST: arguments resolve against the repo
// root, not the caller's cwd, so someone in cli/ otherwise gets "does not exist"
// for a file they can ls.
if (missing.length) {
  die(`named test path does not exist: ${missing.join(', ')} (resolved against ${ROOT})`);
}

// ── the suite mutex, shared with scripts/test-digest.sh ────────────────────
// SAME lock dir and SAME protocol as the digest path, because parts of this
// suite bind real ports (cli/test/attach.test.js) and two concurrent runs
// deadlock at 0% CPU — neither finishes, and the wedge is indistinguishable
// from a slow suite. The digest took this lock from the start; `npm test` did
// not, so the obvious command walked straight past the guard. Measured: four
// concurrent runs, two permanently wedged on attach.test.js, the older one for
// 13h47m. Any new entry point to the suite must take this lock too.
//
// Contention is not the only way to wedge, and reading it as the only way cost
// three misdiagnoses: until 46cd13d a SINGLE run hung on attach.test.js by
// itself, on an unguarded tail close() plus node's infinite default per-test
// timeout, which turned a failing assertion into a silent hang. The lock cannot
// fix that shape and never could.
//
// REFUSES rather than waits. The digest's 120s wait is for a run that is about
// to finish; a human or agent at a prompt wants the reason NOW, and waiting
// only converts a wedge into a timeout somewhere further up (the exec's own cap
// killed the digest before it could report exactly this).
// The lock DIR is overridable because the ticket loop runs a WORKTREE's copy of
// this script while needing the ROOT checkout's lock. Defaulting it to this
// script's own ROOT is what makes a per-checkout lock, and a worktree runner
// taking its own lock is not serialization — it is a second lock, and both runs
// then reach the port-binding tests together. The override is the only way one
// mutex can cover every checkout of the same repo.
//
// RESIDUAL HOLE, known and deliberately not closed here: a bare `npm test` run
// INSIDE a worktree takes THAT worktree's lock and can still collide with the
// loop's root-locked run — the two mutexes are different dirs, so both runs
// reach the port-binding tests together. Only the loop sets the override; a
// human or agent typing `npm test` in a worktree does not.
//
// `git rev-parse --git-common-dir` would resolve the root unconditionally and
// close it, and was rejected: it answers with the OUTER repo whenever this
// checkout is nested inside one (vendored, or npm-installed under another
// repo), which moves the lock outside the checkout entirely and changes the
// DEFAULT path — the one every human run takes — to close a hole on a path
// that already has an explicit fix. Set CLODEX_TEST_LOCK_DIR to the root
// checkout's `.test-digest.lock` when running a worktree's suite by hand.
const LOCK = process.env.CLODEX_TEST_LOCK_DIR
  ? path.resolve(process.env.CLODEX_TEST_LOCK_DIR)
  : path.join(ROOT, '.test-digest.lock');

const LAST = path.join(path.dirname(LOCK), '.test-digest.last');

function lastRunMs() {
  try {
    const raw = fs.readFileSync(LAST, 'utf8').trim();
    if (!/^\d+$/.test(raw)) return null;
    const ms = Number(raw);
    return ms > 0 ? ms : null;
  } catch { return null; }
}

function recordRunMs(ms) {
  const tmp = `${LAST}.tmp`;
  try {
    fs.writeFileSync(tmp, `${Math.max(1, Math.round(ms))}\n`);
    fs.renameSync(tmp, LAST);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

const DURATIONS = path.join(path.dirname(LOCK), '.test-durations.last.json');

function durationRows(entries, root) {
  const byFile = new Map();
  for (const e of entries) {
    if (e.tag !== 'testcase' || !e.file) continue;
    const rel = path.relative(root, e.file);
    const row = byFile.get(rel) || { file: rel, ms: 0, tests: 0 };
    row.ms += e.ms;
    row.tests += 1;
    byFile.set(rel, row);
  }
  return [...byFile.values()]
    .map((r) => ({ file: r.file, ms: Math.round(r.ms), tests: r.tests }))
    .sort((a, b) => b.ms - a.ms);
}

function renderDurations(doc) {
  const files = Array.isArray(doc && doc.files) ? doc.files : [];
  const lines = files.slice(0, 25).map((f) => `${f.ms} ms  ${f.tests} tests  ${f.file}`);
  const sum = files.reduce((n, f) => n + f.ms, 0);
  lines.push(`sum of files ${sum} ms  recorded runMs ${doc.runMs} ms`);
  return lines;
}

function recordDurations(entries, runMs) {
  const tmp = `${DURATIONS}.tmp`;
  try {
    const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    const doc = {
      at: new Date().toISOString(),
      head: head.status === 0 && head.stdout.trim() ? head.stdout.trim() : null,
      runMs: Math.round(runMs),
      files: durationRows(entries, ROOT),
    };
    fs.writeFileSync(tmp, `${JSON.stringify(doc)}\n`);
    fs.renameSync(tmp, DURATIONS);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
  for (const legacy of ['last-run-durations.json', 'last-run-durations.json.tmp']) {
    try { fs.rmSync(path.join(path.dirname(DURATIONS), legacy), { force: true }); } catch {}
  }
}

if (showDurations) {
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(DURATIONS, 'utf8')); } catch {}
  console.log(doc ? renderDurations(doc).join('\n') : 'no recorded full run');
  process.exit(0);
}

const TIMES_FULL = path.join(path.dirname(LOCK), '.test-times.full.json');
const TIMES_PART = path.join(ROOT, '.test-times.part.json');

function emptyCounts() {
  return { pass: 0, fail: 0, tests: 0 };
}

function countPoint(counts, type, data) {
  if (data.details && data.details.type === 'suite') return;
  counts.tests += 1;
  if (data.skip !== undefined || data.todo !== undefined) return;
  counts[type === 'test:pass' ? 'pass' : 'fail'] += 1;
}

function countEvent(rows, type, data, cwd) {
  if (!data || !data.file) return;
  const isProcess = data.nesting === 0 && typeof data.name === 'string' && path.resolve(cwd, data.name) === data.file;
  if (type === 'test:dequeue' && isProcess && !rows.has(data.file)) {
    rows.set(data.file, { ms: null, summary: null, bodies: emptyCounts(), process: emptyCounts(), skipped: [] });
  }
  const row = rows.get(data.file);
  if (!row) return;
  if (type === 'test:complete' && isProcess) row.ms = data.details.duration_ms;
  if (type === 'test:pass' || type === 'test:fail') {
    countPoint(isProcess ? row.process : row.bodies, type, data);
    if (data.skip !== undefined && !isProcess) row.skipped.push({ name: data.name, reason: typeof data.skip === 'string' ? data.skip : '' });
  }
  if (type === 'test:summary') {
    const c = data.counts;
    row.summary = { pass: c.passed, fail: c.failed + c.cancelled, tests: c.tests };
  }
}

async function* fileTimesReporter(source) {
  const rows = new Map();
  const cwd = process.cwd();
  for await (const { type, data } of source) {
    try { countEvent(rows, type, data, cwd); } catch {}
  }
  yield JSON.stringify([...rows].map(([file, r]) => {
    const inside = r.summary || r.bodies;
    const cutShort = TEST_FILE_RE.test(file) && r.summary === null && r.process.fail === 0;
    return {
      file: path.relative(cwd, file).split(path.sep).join('/'),
      ms: r.ms === null ? null : Math.round(r.ms),
      pass: inside.pass + r.process.pass,
      fail: inside.fail + r.process.fail + (cutShort ? 1 : 0),
      tests: inside.tests + r.process.tests + (cutShort ? 1 : 0),
      cutShort: cutShort ? r.bodies.tests : null,
      skipped: r.skipped,
    };
  }));
}

function slowListedFiles(entries, allow, root) {
  const listed = new Set(Object.keys(allow).map((name) => quotAsJunit(tapUnescape(name))));
  return new Set(entries.filter((e) => e.file && listed.has(e.name))
    .map((e) => path.relative(root, e.file).split(path.sep).join('/')));
}

function runConcurrency() {
  const given = passthrough.map((a) => /^--test-concurrency=([1-9]\d*)$/.exec(a)).filter(Boolean).pop();
  return given ? Number(given[1]) : Math.max(1, os.availableParallelism() - 1);
}

function recordTimes(entries, allow, scope, wallMs) {
  const target = scope === 'full' ? TIMES_FULL : TIMES_PART;
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    const slow = slowListedFiles(entries, allow, ROOT);
    const files = fileRows
      .map(({ cutShort, skipped, ...r }) => {
        const extra = unlisted.filter((s) => s.file === r.file).length;
        return { ...r, fail: r.fail + extra, tests: r.tests + extra, slowListed: slow.has(r.file) };
      })
      .sort((a, b) => (b.ms || 0) - (a.ms || 0) || (a.file < b.file ? -1 : 1));
    const head = gitAt(['rev-parse', 'HEAD']);
    const doc = {
      at: new Date().toISOString(),
      commit: head === null ? null : head.trim(),
      scope,
      ...(shard ? { shard: shard.label } : {}),
      wallMs: Math.round(wallMs),
      concurrency: runConcurrency(),
      files,
    };
    fs.writeFileSync(tmp, `${JSON.stringify(doc)}\n`);
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    console.error(`run-tests: the per-file times were not recorded: ${String(e.message).split('\n')[0]}`);
  }
}

function renderTimes(doc, n) {
  const sum = doc.files.reduce((t, f) => t + (f.ms || 0), 0);
  const lines = doc.files.slice(0, n).map((f) => `${f.ms === null ? '?' : f.ms} ms  `
    + `${(sum ? (100 * (f.ms || 0)) / sum : 0).toFixed(1)}%  ${f.tests} tests  ${f.file}${f.slowListed ? '  (slow list)' : ''}`);
  lines.push(`${doc.files.length} files, sum ${sum} ms, wall ${doc.wallMs} ms, concurrency ${doc.concurrency}, `
    + `${doc.shard ? `shard ${doc.shard}` : `${doc.scope} run`} at ${doc.commit ? doc.commit.slice(0, 9) : 'an unknown commit'}, ${doc.at}`);
  return lines;
}

if (showTimes) {
  const docs = [TIMES_FULL, TIMES_PART].map((f) => {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  }).filter((d) => d && Array.isArray(d.files)).sort((a, b) => (a.at < b.at ? 1 : -1));
  console.log(docs.length ? renderTimes(docs[0], showTimes).join('\n') : 'no recorded run');
  process.exit(0);
}

function suiteFiles(root) {
  const exts = (process.features.typescript ? [...TEST_EXTS, 'ts', 'mts', 'cts'] : TEST_EXTS).join(',');
  return fs.globSync(`**/{test,test/**/*,test-*,*[._-]test}.{${exts}}`, { cwd: root, exclude: (name) => name === 'node_modules' })
    .map((f) => f.split(path.sep).join('/'))
    .sort();
}

function assignShards(files, n, { times = null, first = [] } = {}) {
  const known = new Map((times || []).filter((r) => r && r.ms > 0).map((r) => [r.file, r.ms]));
  const mean = known.size ? [...known.values()].reduce((a, b) => a + b, 0) / known.size : 1;
  const cost = (f) => (known.has(f) ? known.get(f) : mean);
  const shards = Array.from({ length: n }, () => ({ load: 0, files: [] }));
  const put = (s, f) => { s.files.push(f); s.load += cost(f); };
  const sorted = [...new Set(files)].sort();
  for (const f of sorted.filter((x) => first.includes(x))) put(shards[0], f);
  const rest = sorted.filter((x) => !first.includes(x)).sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  for (const f of rest) put(shards.reduce((best, s) => (s.load < best.load ? s : best)), f);
  return shards.map((s) => s.files.sort());
}

function pickShard() {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shardArg);
  if (!m || Number(m[1]) > Number(m[2])) die(`--shard takes <i>/<n> with i from 1 to n, got "${shardArg}"`);
  if (passthrough.some((a) => !a.startsWith('-'))) die('--shard splits the whole suite and takes no test paths');
  if (passthrough.some((a) => /^--test-shard\b/.test(a))) die('--shard and --test-shard cannot be used together');
  let times = null;
  if (shardTimesArg !== null) {
    try { times = JSON.parse(fs.readFileSync(path.resolve(shardTimesArg), 'utf8')).files; } catch (e) {
      die(`--shard-times ${shardTimesArg} is not readable: ${e.message}`);
    }
    if (!Array.isArray(times)) die(`--shard-times ${shardTimesArg} holds no "files" list`);
  }
  const wrapper = path.join(__dirname, 'clodex-run-tests.js');
  const first = fs.existsSync(wrapper) ? require(wrapper).OWN_SCANNERS : [];
  const all = suiteFiles(ROOT);
  const files = assignShards(all, Number(m[2]), { times, first })[Number(m[1]) - 1];
  if (!files.length) die(`shard ${shardArg} holds no files: the suite has ${all.length}`);
  return { label: shardArg, files };
}

if (shardTimesArg !== null && shardArg === null) die('--shard-times needs --shard <i>/<n>');
const shard = shardArg === null ? null : pickShard();

function clock(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function waitedLabel(ms) {
  return ms < 60000 ? `${Math.floor(ms / 1000)}s` : `${Math.round(ms / 60000)} min`;
}

function suiteOf() {
  const total = lastRunMs();
  return total === null ? '' : ` of a ~${Math.ceil(total / 60000)} min suite`;
}

function lockNote(line) {
  const fd = Number(process.env.CLODEX_TEST_LOCK_NOTE_FD) || 2;
  try { fs.writeSync(fd, `run-tests: ${line}\n`); } catch {}
}

// Refuse-vs-wait, defaulting to REFUSE so an unset environment behaves exactly
// as before (a human at a prompt wants the reason now). The loop sets a wait: it
// is not at a prompt, nothing is billed while it blocks, and a ticket that
// closes while another suite runs must QUEUE rather than skip its own
// verification — skipping is the false green this whole check exists to prevent.
const LOCK_WAIT_MS = Math.max(0, Number(process.env.CLODEX_TEST_LOCK_WAIT_MS) || 0);
const LOCK_HOLDER_WAIT_MS = 22 * 60 * 1000;

function readLockHolder(dir, memo = {}, { kill = (holder) => process.kill(holder, 0), identity = processIdentity } = {}) {
  let holder = null;
  try { holder = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim()) || null; } catch {}
  if (!(holder > 0)) return { holder: null, held: false };
  try { kill(holder); } catch { memo.key = null; return { holder, held: false }; }
  let recorded = null;
  try { recorded = usableIdentity(fs.readFileSync(path.join(dir, 'identity'), 'utf8')); } catch {}
  if (!recorded) return { holder, held: true };
  const key = `${holder}\n${recorded}`;
  if (memo.key !== key || !memo.current) { memo.key = key; memo.current = identity(holder); }
  return { holder, held: !memo.current || memo.current === recorded };
}

function createSuiteLock({
  lock, root, waitMs, holderMs, merge = false, pid = process.pid, now = () => Date.now(),
  kill, identity = processIdentity, note, fail, expectedMs = () => null, suiteOf = () => '', orphaned = () => false,
}) {
  const MERGE_MARKER = path.join(path.dirname(lock), '.test-digest.merge-waiting');
  const MERGE_MARKER_FRESH_MS = 3 * 60 * 1000;
  const MERGE_YIELD_MAX_MS = 10 * 60 * 1000;
  const queue = `${lock}.queue`;
  const rank = merge ? 0 : 1;
  const startedAt = now();
  const deadline = startedAt + waitMs;
  const holderLimit = Math.min(holderMs, waitMs);
  const ownIdentity = identity(pid);
  const probe = { kill, identity };
  const holderMemo = {};
  const placeMemos = new Map();
  const yieldState = { until: null, noted: null, capped: false };
  let reclaims = 0;
  let mine = null;
  let notedPlace = null;
  let blocker = null;
  let blockerSince = startedAt;
  let blockerChanged = false;
  let lastHolder = null;
  let served = 0;

  function freshMergeMarker() {
    let raw;
    try { raw = fs.readFileSync(MERGE_MARKER, 'utf8'); } catch { return null; }
    let marker = null;
    try { marker = JSON.parse(raw); } catch {}
    const at = marker && Number(marker.at);
    const valid = marker && typeof marker.ticket === 'string' && at > 0;
    if (valid && now() - at < MERGE_MARKER_FRESH_MS) return marker;
    if (!valid || now() - at >= 2 * MERGE_MARKER_FRESH_MS) {
      try { if (fs.readFileSync(MERGE_MARKER, 'utf8') === raw) fs.rmSync(MERGE_MARKER, { force: true }); } catch {}
    }
    return null;
  }

  function mergeYield() {
    if (merge) return false;
    const marker = freshMergeMarker();
    if (!marker) return false;
    if (yieldState.until === null) yieldState.until = Math.min(deadline, now() + MERGE_YIELD_MAX_MS);
    if (now() >= yieldState.until) {
      if (yieldState.noted && !yieldState.capped) {
        yieldState.capped = true;
        note(`stopped waiting for the merge of ${yieldState.noted}: the wait is capped`);
      }
      return false;
    }
    if (yieldState.noted !== marker.ticket) {
      yieldState.noted = marker.ticket;
      note(`waiting for the queued merge of ${marker.ticket} to take the suite lock first`);
    }
    return true;
  }

  function refuse(msg) {
    leave();
    fail(msg);
  }

  function claimInto(target) {
    const tmp = `${lock}.tmp-${pid}`;
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp);
      fs.writeFileSync(path.join(tmp, 'pid'), String(pid));
      fs.writeFileSync(path.join(tmp, 'tree'), root);
      if (ownIdentity) fs.writeFileSync(path.join(tmp, 'identity'), ownIdentity);
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      refuse(`could not take the suite lock: ${e.message}`);
    }
    try {
      fs.renameSync(tmp, target);
      return null;
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
      return e;
    }
  }

  function places() {
    let names = [];
    try { names = fs.readdirSync(queue); } catch {}
    return names.map((name) => {
      const m = /^([01])-(\d{9,})-(\d+)$/.exec(name);
      return m ? { name, rank: Number(m[1]), seq: Number(m[2]), pid: Number(m[3]) } : null;
    }).filter(Boolean).sort((a, b) => a.rank - b.rank || a.seq - b.seq || a.pid - b.pid);
  }

  function waitersAhead() {
    const ahead = [];
    for (const place of places()) {
      if (place.name === mine || place.rank > rank) break;
      if (!placeMemos.has(place.name)) placeMemos.set(place.name, {});
      const dir = path.join(queue, place.name);
      if (readLockHolder(dir, placeMemos.get(place.name), probe).held) ahead.push(place);
      else try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    return ahead;
  }

  function join() {
    if (mine && fs.existsSync(path.join(queue, mine))) return;
    for (let tries = 0; ; tries += 1) {
      try { fs.mkdirSync(queue, { recursive: true }); } catch (e) { refuse(`could not join the suite queue: ${e.message}`); }
      const seq = places().reduce((n, p) => Math.max(n, p.seq), 0) + 1;
      const name = `${rank}-${String(seq).padStart(9, '0')}-${pid}`;
      const e = claimInto(path.join(queue, name));
      if (!e) { mine = name; return; }
      if (e.code !== 'ENOENT' || tries >= 20) refuse(`could not join the suite queue: ${e.message}`);
    }
  }

  function leave() {
    if (mine) try { fs.rmSync(path.join(queue, mine), { recursive: true, force: true }); } catch {}
    mine = null;
    try { fs.rmdirSync(queue); } catch {}
  }

  function runningMs() {
    try { return Math.max(0, now() - fs.statSync(path.join(lock, 'pid')).mtimeMs); } catch { return 0; }
  }

  function blockerState(holder) {
    return holder ? `running ${clock(runningMs())}${suiteOf()}` : 'next in line for the suite lock';
  }

  function refusalCase(at) {
    if (!waitMs) return ['', 'it queues behind the holder'];
    if (blockerChanged && at - blockerSince < holderLimit) {
      return [`; limit reached in a moving queue (${served} run${served === 1 ? '' : 's'} served ahead)`, 'it queues again'];
    }
    const expected = expectedMs();
    return [expected !== null && runningMs() > expected
      ? '; looks wedged (same pid, over its expected time)' : '; same pid all that time', 'it queues again'];
  }

  function waitBehind(holder, ahead) {
    const at = now();
    const front = holder || ahead[0].pid;
    if (lastHolder && holder !== lastHolder) served += 1;
    lastHolder = holder;
    if (front !== blocker) {
      blockerChanged = blocker !== null;
      blocker = front;
      blockerSince = at;
    }
    if (at >= deadline || at - blockerSince >= holderLimit) {
      const [why, next] = refusalCase(at);
      refuse(`another suite run is already going (pid ${front}, ${blockerState(holder)})`
        + ` - waited ${waitedLabel(at - startedAt)}${why}; re-emit the command, ${next}.`
        + ` Parts of this suite bind real ports, so a second run deadlocks both;`
        + ` if it is wedged: kill ${front}${holder ? ` && rm -rf ${lock}` : ''}`);
    }
    reclaims = 0;
    join();
    const place = ahead.length + 1;
    if (place === notedPlace) return;
    if (notedPlace === null) {
      let tree = '';
      try { tree = fs.readFileSync(path.join(holder ? lock : path.join(queue, ahead[0].name), 'tree'), 'utf8').trim(); } catch {}
      note(`queued behind pid ${front}${tree ? ` in ${tree}` : ''} (${blockerState(holder)})${place > 1 ? `, place ${place} in the queue` : ''}`);
    } else {
      note(`now place ${place} in the queue, behind pid ${front} (${blockerState(holder)})`);
    }
    notedPlace = place;
  }

  function reclaim(holder) {
    const stale = `${lock}.stale-${pid}`;
    try { fs.rmSync(stale, { recursive: true, force: true }); } catch {}
    try { fs.renameSync(lock, stale); } catch (e) {
      if (e.code === 'ENOENT') return;
      refuse(`could not reclaim the stale suite lock: ${e.message}`);
    }
    const { holder: staleHolder, held: staleHeld } = readLockHolder(stale, {}, probe);
    if (staleHolder !== holder) {
      try { fs.renameSync(stale, lock); return; } catch {}
      if (staleHeld) refuse(`could not return a live suite lock (pid ${staleHolder}) moved aside to ${stale}`);
    }
    try { fs.rmSync(stale, { recursive: true, force: true }); } catch {}
    if (++reclaims >= 2) refuse('could not take the suite lock after reclaiming a stale one');
  }

  function step() {
    if (orphaned()) refuse('the process that started this run is gone (its parent pid changed); left the suite queue without taking the lock');
    for (;;) {
      const ahead = waitersAhead();
      if (!ahead.length) {
        if (!fs.existsSync(lock) && mergeYield()) {
          holderMemo.key = null;
          join();
          return false;
        }
        const e = claimInto(lock);
        if (!e) {
          leave();
          if (notedPlace !== null) note(`lock acquired after ${clock(now() - startedAt)}`);
          return true;
        }
        if (e.code !== 'EEXIST' && e.code !== 'ENOTEMPTY') refuse(`could not take the suite lock: ${e.message}`);
      }
      const { holder, held } = readLockHolder(lock, holderMemo, probe);
      if (held || ahead.length) {
        waitBehind(held ? holder : null, ahead);
        return false;
      }
      reclaim(holder);
    }
  }

  return { step };
}

function acquireLock() {
  // The PARENT is created recursively (an override may name a dir that does not
  // exist yet).
  // Named on failure: an override pointing at an unwritable or nonexistent
  // parent otherwise surfaces one step later as a generic
  // `could not take the suite lock: ENOENT`, which says nothing about WHICH
  // directory — and on the loop's escalate path that is the whole report.
  try { fs.mkdirSync(path.dirname(LOCK), { recursive: true }); } catch (e) {
    die(`could not create the lock directory ${path.dirname(LOCK)}: ${e.message}`);
  }
  const parent = process.ppid;
  const suiteLock = createSuiteLock({
    lock: LOCK, root: ROOT, waitMs: LOCK_WAIT_MS, holderMs: LOCK_HOLDER_WAIT_MS,
    merge: process.env.CLODEX_TEST_LOCK_MERGE === '1', note: lockNote, fail: die, expectedMs: lastRunMs, suiteOf,
    orphaned: () => process.ppid !== parent,
  });
  while (!suiteLock.step()) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
}

let lockHeld = false;
function releaseLock() {
  if (!lockHeld) return;
  lockHeld = false;
  let owner = null;
  try { owner = fs.readFileSync(path.join(LOCK, 'pid'), 'utf8').trim(); } catch {}
  if (owner !== String(process.pid)) return;
  const gone = `${LOCK}.release-${process.pid}`;
  try { fs.renameSync(LOCK, gone); } catch { return; }
  try { fs.rmSync(gone, { recursive: true, force: true }); } catch {}
}

// The suite spawns this runner ITSELF (test/test-escapes.test.js drives it
// against scratch files to prove the escape detector works, and the lock tests
// drive it against a stub). Those children run inside a run that already holds
// the lock, and they name explicit FILES rather than sweeping the repo — so they
// are not the collision the lock exists to prevent, and taking it would make the
// suite deadlock against itself.
const sweeping = !passthrough.some((a) => !a.startsWith('-'));
const whole = sweeping && !shard;
const FILTER_FLAGS = ['--test-name-pattern', '--test-skip-pattern', '--test-only'];
// Both spellings: node accepts `--flag=value` and `--flag value`, and produces
// the same invisible-miss from either, so matching only the `=` form would close
// half the door.
const filters = passthrough.filter(
  (a) => FILTER_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)),
);
let ledgerKilled = null;
const ledgerQueuedAt = Date.now();
if (sweeping || process.env.CLODEX_TEST_LOCK === '1') { acquireLock(); lockHeld = true; }
// Covers the normal exit and the signals a Ctrl-C or a kill delivers; without
// this an interrupted run leaves a lock whose pid is briefly still alive, and
// the next run refuses against a ghost.
process.on('exit', releaseLock);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { ledgerKilled = sig; releaseLock(); process.exit(130); });
}

const LEDGER = process.env.CLODEX_SUITE_LEDGER || '';
const LEDGER_ROTATE_BYTES = 5 * 1024 * 1024;
const LEDGER_MARK = process.env.CLODEX_SEAT_SANDBOXED === '1' ? { sandboxed: true } : {};
let ledgerTotals = null;

function ledgerPathBytes(s) {
  return Buffer.byteLength(JSON.stringify(s)) - 2;
}

function ledgerFiles(list) {
  let cut = list.length > LEDGER_FILES_MAX;
  const files = list.slice(0, LEDGER_FILES_MAX).map((f) => {
    if (ledgerPathBytes(f) <= LEDGER_PATH_MAX) return f;
    cut = true;
    let out = '';
    for (const ch of f) {
      if (ledgerPathBytes(out + ch) > LEDGER_PATH_MAX) break;
      out += ch;
    }
    return out;
  });
  return cut ? { files, filesCut: true } : { files };
}

function ledgerEnvDropped(raw) {
  let d = null;
  try { d = JSON.parse(String(raw || '')); } catch { return {}; }
  if (!d || !Array.isArray(d.envDropped) || !d.envDropped.length || d.envDropped.length > LEDGER_FILES_MAX) return {};
  const ok = d.envDropped.every((x) => x && typeof x.name === 'string' && typeof x.why === 'string' && Buffer.byteLength(x.name) <= 64 && x.why.length <= 32);
  if (!ok) return {};
  return { envDropped: d.envDropped.map((x) => ({ name: x.name, why: x.why })), ...(d.envDroppedCut === true ? { envDroppedCut: true } : {}) };
}

function ledgerAppend(rec) {
  try {
    fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
    const flag = LEDGER_MARK.sandboxed ? fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_NONBLOCK : 'a';
    fs.appendFileSync(LEDGER, `${JSON.stringify({ ...rec, ...LEDGER_MARK })}\n`, { flag });
  } catch {}
}

function gitAt(args) {
  try {
    const r = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return r.status === 0 ? r.stdout : null;
  } catch { return null; }
}

if (LEDGER) {
  const ledgerId = process.env.CLODEX_SUITE_RUN_ID || require('crypto').randomUUID();
  try {
    if (fs.statSync(LEDGER).size > LEDGER_ROTATE_BYTES) fs.renameSync(LEDGER, `${LEDGER}.1`);
  } catch {}
  const head = gitAt(['rev-parse', 'HEAD']);
  const status = gitAt(['status', '--porcelain', '--untracked-files=no']);
  const ledgerStart = Date.now();
  const namedRun = !sweeping && /^[1-9][0-9]*$/.test(process.env.CLODEX_SUITE_NAMED || '');
  ledgerAppend({
    id: ledgerId,
    phase: 'start',
    kind: process.env.CLODEX_SUITE_KIND || 'manual',
    scope: whole ? 'full' : namedRun ? 'files' : 'own',
    ...(shard ? { shard: shard.label } : {}),
    ...(namedRun
      ? { named: Number(process.env.CLODEX_SUITE_NAMED), ...ledgerFiles(passthrough.filter((a) => !a.startsWith('-'))) } : {}),
    team: process.env.CLODEX_SUITE_TEAM || null,
    ticket: process.env.CLODEX_SUITE_TICKET || null,
    seat: process.env.CLODEX_SUITE_SEAT || null,
    tree: path.resolve(ROOT),
    sha: head === null ? null : head.trim(),
    dirty: status === null ? null : status.trim() !== '',
    pid: process.pid,
    where: 'local',
    route: process.env.CLODEX_SUITE_ROUTE || null,
    override: process.env.CLODEX_SUITE_OVERRIDE || null,
    ...ledgerEnvDropped(process.env.CLODEX_SUITE_ENV_DROPPED),
    queuedAt: new Date(ledgerQueuedAt).toISOString(),
    startedAt: new Date(ledgerStart).toISOString(),
  });
  process.on('exit', (code) => {
    const ended = Date.now();
    if (ledgerKilled) {
      ledgerAppend({
        id: ledgerId, phase: 'end', outcome: 'killed', reason: `stopped by ${ledgerKilled}`, pass: null, fail: null, tests: null,
        endedAt: new Date(ended).toISOString(), durationMs: ended - ledgerStart,
      });
      return;
    }
    ledgerAppend({
      id: ledgerId,
      phase: 'end',
      outcome: !ledgerTotals ? 'no-summary' : code === 0 ? 'pass' : 'fail',
      pass: ledgerTotals ? ledgerTotals.pass : null,
      fail: ledgerTotals ? ledgerTotals.fail : null,
      tests: ledgerTotals ? ledgerTotals.tests : null,
      endedAt: new Date(ended).toISOString(),
      durationMs: ended - ledgerStart,
    });
  });
}

const suiteTmp = path.join(os.tmpdir(), 'clodex-suite');
fs.mkdirSync(suiteTmp, { recursive: true });
const STALE_SCRATCH_MS = 2 * 60 * 60 * 1000;
let sweptScratch = 0;
try {
  const cutoff = Date.now() - STALE_SCRATCH_MS;
  for (const name of fs.readdirSync(suiteTmp)) {
    const child = path.join(suiteTmp, name);
    try {
      if (fs.lstatSync(child).mtimeMs >= cutoff) continue;
      fs.rmSync(child, { recursive: true, force: true });
      sweptScratch += 1;
    } catch {}
  }
} catch {}
if (sweptScratch > 0) process.stderr.write(`run-tests: swept ${sweptScratch} stale scratch roots\n`);
const tmpDir = fs.mkdtempSync(path.join(suiteTmp, 'clodex-test-'));
const tapFile = path.join(tmpDir, 'run.tap');
const junitFile = path.join(tmpDir, 'run.junit.xml');
const timesFile = path.join(tmpDir, 'run.times.json');
// Unconditional, because the refusal paths between here and the analysis below
// exit through die() -> process.exit and would otherwise each leak this dir: a
// missing tap file and a spawn failure both do, and the suite DRIVES those
// deliberately (test/test-escapes.test.js), so the leak scaled with the number
// of test runs — hundreds accumulated on the box this was found on. Registered
// as a handler rather than fixed up at each exit site so a future refusal
// added in that window cannot reopen it. Only synchronous work is possible
// here, which rmSync already is; throwing would suppress every listener
// registered after this one, hence the catch. Independent of releaseLock:
// different paths, and that one is registered earlier so it still runs first.
process.on('exit', () => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch { /* a leftover temp dir is not a reason to fail a run */ }
});

// The lock variables, and the advisory declaration gated on them, are scrubbed
// from the child environment: a decision about THIS process's lock, and every
// nested runner is by contract a DIFFERENT run: two test files
// (test/test-digest-lock.test.js, test/run-tests-args.test.js) spawn sweeping
// runners of their own against throwaway roots, and inheriting the override
// points them at the outer run's lock — held by a live pid — where they block
// for the whole inherited wait instead of exercising their own fixture.
// Measured against the unfixed runner: 6 tests red and ~12 minutes of spawnSync
// timeouts, i.e. the ticket loop rejecting every ticket for a defect in its own
// harness. Same discipline the tests already apply to NODE_TEST_CONTEXT.
const childEnv = { ...process.env };
delete childEnv.CLODEX_TEST_LOCK_DIR;
delete childEnv.CLODEX_TEST_LOCK_WAIT_MS;
delete childEnv.CLODEX_TEST_LOCK;
delete childEnv.CLODEX_TEST_LOCK_NOTE_FD;
delete childEnv.CLODEX_TEST_LOCK_MERGE;
delete childEnv.CLODEX_TEST_SLOW_ADVISORY;
delete childEnv.CLODEX_TEST_SLOW_RETIME;
delete childEnv.CLODEX_TEST_RETIME_CAP;
delete childEnv.CLAUDE_CONFIG_DIR;
delete childEnv.CLODEX_SEAT_WORK;
for (const k of ['CLODEX_SUITE_LEDGER', 'CLODEX_SUITE_KIND', 'CLODEX_SUITE_TICKET', 'CLODEX_SUITE_TEAM', 'CLODEX_SUITE_SEAT', 'CLODEX_SUITE_RUN_ID', 'CLODEX_SUITE_ROUTE', 'CLODEX_SUITE_OVERRIDE', 'CLODEX_SUITE_NAMED']) {
  delete childEnv[k];
}
if (sweeping && !filters.length) delete childEnv.CLODEX_SEAT_SANDBOXED;

const RUN_TIMEOUT_MS = 20 * 60 * 1000;
const runTimeoutMs = Number(process.env.CLODEX_TEST_RUN_TIMEOUT_MS) > 0
  ? Number(process.env.CLODEX_TEST_RUN_TIMEOUT_MS)
  : RUN_TIMEOUT_MS;

const PER_TEST_MS = 120000;
const perTestMs = Number(process.env.CLODEX_TEST_PER_TEST_MS) > 0
  ? Number(process.env.CLODEX_TEST_PER_TEST_MS)
  : PER_TEST_MS;

const killGraceMs = Number(process.env.CLODEX_TEST_KILL_GRACE_MS) > 0
  ? Number(process.env.CLODEX_TEST_KILL_GRACE_MS)
  : KILL_GRACE_MS;
const timedOutMarker = path.join(tmpDir, 'timed-out');

const runStart = Date.now();
const runParent = process.ppid;
const run = spawnSync(process.execPath, [
  __filename, SUPERVISE, timedOutMarker, String(runTimeoutMs), String(killGraceMs),
  '--test',
  `--test-timeout=${perTestMs}`,
  `--test-reporter=${reporter}`, '--test-reporter-destination=stdout',
  '--test-reporter=tap', `--test-reporter-destination=${tapFile}`,
  '--test-reporter=junit', `--test-reporter-destination=${junitFile}`,
  `--test-reporter=${require('url').pathToFileURL(__filename).href}`, `--test-reporter-destination=${timesFile}`,
  ...passthrough, ...(shard ? shard.files : []),
], { cwd: ROOT, stdio: 'inherit', env: childEnv, timeout: runTimeoutMs + killGraceMs + SUPERVISE_BACKSTOP_MS, killSignal: 'SIGKILL' });
const runMs = Date.now() - runStart;

if (fs.existsSync(timedOutMarker) || (run.error && run.error.code === 'ETIMEDOUT')) {
  let partial = '';
  try { partial = fs.readFileSync(tapFile, 'utf8'); } catch {}
  const inFlight = [...partial.matchAll(/^# Interrupted while running: (.+?) at \S+:\d+:\d+$/gm)].map((m) => m[1]);
  const minutes = Math.round((runTimeoutMs / 60000) * 100) / 100;
  const named = passthrough.filter((a) => !a.startsWith('-'));
  const isOneRealFile = (a) => {
    if (/[*?[\]{}]/.test(a)) return false;
    try { return fs.statSync(path.resolve(ROOT, a)).isFile(); } catch { return false; }
  };
  const where = inFlight.length ? inFlight.join(', ')
    : named.length === 1 && isOneRealFile(named[0]) ? named[0] : 'an unnamed file';
  die(`TIMEOUT after ${minutes}m in ${where}`);
}
if (run.error) die(`could not start node --test: ${run.error.message}`);
if (run.signal) ledgerKilled = run.signal;

let tap = '';
try {
  tap = fs.readFileSync(tapFile, 'utf8');
} catch (e) {
  die(`the tap stream is missing (${e.message}) — cannot tell whether anything escaped`);
}

if (!tap.trim()) die('the tap stream is empty — cannot tell whether anything escaped');

const counter = (name) => {
  const m = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(tap);
  return m ? Number(m[1]) : null;
};
const received = counter('tests');
const pass = counter('pass');
const failed = counter('fail');
if (received === null || pass === null || failed === null) {
  die('the run produced no summary — the suite did not complete');
}

let fileRows = [];
try {
  fileRows = JSON.parse(fs.readFileSync(timesFile, 'utf8'));
} catch (e) {
  die(`the per-file results are unreadable (${e.message}) — cannot tell whether a file was cut short`);
}
const cutShort = fileRows.filter((r) => r.cutShort !== null);

const SKIP_FILE = path.join(ROOT, 'test', 'skipped-tests.json');
let allowedSkips = [];
try {
  const raw = JSON.parse(fs.readFileSync(SKIP_FILE, 'utf8'));
  const titled = (e) => [e.name, e.prefix].filter((v) => v !== undefined);
  if (!Array.isArray(raw) || raw.some((e) => !e || typeof e.file !== 'string'
    || titled(e).length !== 1 || typeof titled(e)[0] !== 'string' || !titled(e)[0])) {
    die('test/skipped-tests.json must be an array of { file, name or prefix, reason, when } entries');
  }
  if (raw.some((e) => e.reason === SANDBOX_SKIP_REASON)) {
    die(`test/skipped-tests.json may not list "${SANDBOX_SKIP_REASON}": that skip belongs to a sandboxed seat's own run, never to the gate`);
  }
  allowedSkips = raw;
} catch (e) {
  if (e.code !== 'ENOENT') die(`test/skipped-tests.json is not valid JSON: ${e.message}`);
}
const covers = (e, s) => e.file === s.file && (e.prefix === undefined ? s.name === e.name : s.name.startsWith(e.prefix));
const skipped = fileRows.flatMap((r) => (r.skipped || []).map((s) => ({ file: r.file, ...s })));
const omitted = skipped.filter((s) => s.reason === SANDBOX_SKIP_REASON);
const unlisted = sweeping && !filters.length ? skipped.filter((s) => s.reason === SANDBOX_SKIP_REASON || !allowedSkips.some((e) => covers(e, s))) : [];
const noRunnable = omitted.length > 0 && pass === 0 && failed === 0;
const junitEntries = junitFiles();
const named = junitEntries.filter((e) => e.file && e.name !== null)
  .map((e) => ({ file: path.relative(ROOT, e.file).split(path.sep).join('/'), name: e.name }));
const stalePrefixes = whole && !filters.length
  ? allowedSkips.filter((e) => e.prefix !== undefined && ![...skipped, ...named].some((s) => covers(e, s)))
  : [];

const tests = received + cutShort.length + unlisted.length;
const fail = failed + (counter('cancelled') || 0) + cutShort.length + unlisted.length;

if (whole) recordRunMs(runMs);

// A filter flag that matched NOTHING is the same false green as a missing path,
// reached through a door no counter watches. Measured on node 25.8.1 over a
// 3-file root: `--test-name-pattern=zzzznope` and `--test-name-pattern=alpha`
// both report `# tests 3 / # suites 0 / # pass 3 / # fail 0 / # skipped 0` and
// exit 0 — byte identical. Node promotes a file whose tests were all filtered
// out to a passing test point and counts it as a PASS, not a skip, so
// `tests === 0` never fires and NO counter separates "ran and passed" from
// "filtered out and never executed". Do not replace this with a counter check.
//
// What DOES separate them is which test points node emits. During a run it
// flattens a test FILE away and reports its tests by their own names — a file
// appears as a test point of its own ONLY when it contributed no executed test,
// and then it is named by its path. So a point named after an existing file is
// a container that ran nothing, and every other point is a test body that ran.
// Two shapes produce such a container, and both must be discounted:
//   `1..0` + `ok N - some.test.js`   a file whose tests were all filtered out
//   `ok N - scripts/test-escapes.js` a file that defines no tests at all
//                                    (no plan line — measured; do not rely on
//                                    `1..0` alone, node omits it here, and the
//                                    repo really does sweep such files in:
//                                    node's own `test-*.js` pattern matches
//                                    scripts/test-escapes.js)
// The yaml block is byte-identical for a container and a real test, so the name
// and the plan are the whole signal.
//
// Ruling: exiting non-zero on a filtered run that executed nothing is correct
// even when someone was deliberately narrowing a run. A green over a run that
// never happened is what this whole wrapper exists to prevent.
// `fail === 0` is not a softening: a run with failures already exits non-zero,
// so it cannot be a false green, and blaming the filter there would misattribute
// a real failure to a mistyped pattern.
if (filters.length && fail === 0) {
  let executed = 0;
  let emptyPlan = false;
  for (const line of tap.split('\n')) {
    if (/^ *1\.\.0 *$/.test(line)) { emptyPlan = true; continue; }
    const point = /^ *(?:not )?ok \d+ - (.*)$/.exec(line);
    if (!point) continue;
    const name = point[1].replace(/ +# +(SKIP|TODO)\b.*$/i, '').trim();
    // A test whose NAME happens to collide with a real file counts as a
    // container and is not evidence. That direction costs a loud refusal on a
    // run that did execute something; the other direction is a silent green
    // over a run that did not.
    const ranNothing = emptyPlan || fs.existsSync(path.resolve(ROOT, name));
    emptyPlan = false;
    if (!ranNothing) executed++;
  }
  if (executed === 0) {
    die(`the run executed zero tests: ${filters.join(' ')} matched nothing.\n`
      + `  node reported ${pass} pass over ${tests} test(s), but those are FILES it opened and\n`
      + '  filtered away, counted as passes. Nothing was verified.');
  }
}

let escapes;
try {
  escapes = parseEscapes(tap);
} catch (e) {
  die(`escape analysis threw (${e.message}) — refusing to report on this run`);
}

const SLOW_MS = 6000;
const slowLimit = Number(process.env.CLODEX_TEST_SLOW_MS) > 0
  ? Number(process.env.CLODEX_TEST_SLOW_MS)
  : SLOW_MS;

const ALLOW_FILE = path.join(ROOT, 'test', 'slow-tests.json');
let allow = {};
try {
  const raw = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const got = raw === null ? 'null' : (Array.isArray(raw) ? 'an array' : `a ${typeof raw}`);
    die(`test/slow-tests.json is not a JSON object: got ${got}`);
  }
  allow = raw;
} catch (e) {
  if (e.code !== 'ENOENT') die(`test/slow-tests.json is not valid JSON: ${e.message}`);
  allow = {};
}

const points = [];
let pending = null;
for (const line of tap.split('\n')) {
  const point = /^ *(?:not )?ok \d+ - (.*)$/.exec(line);
  if (point) {
    pending = point[1].replace(/ +# +(SKIP|TODO)\b.*$/i, '').trim();
    continue;
  }
  const dur = /^ *duration_ms: *([\d.]+) *$/.exec(line);
  if (dur && pending !== null) {
    points.push({ name: pending, ms: Number(dur[1]) });
    pending = null;
    continue;
  }
  if (/^ *failureType: *'testTimeoutFailure' *$/.test(line) && points.length) points[points.length - 1].timedOut = true;
}

const bodies = points.filter((p) => !fs.existsSync(path.resolve(ROOT, p.name)));
const seen = new Set(bodies.map((p) => p.name));
const offenders = bodies.filter((p) => p.ms > slowLimit && !p.timedOut && !Object.hasOwn(allow, p.name));
const stale = whole && !filters.length
  ? Object.keys(allow).filter((n) => !seen.has(n))
  : [];

if (whole && !filters.length) recordDurations(junitEntries, runMs);
recordTimes(junitEntries, allow, whole && !filters.length ? 'full' : 'part', runMs);

const advisory = process.env.CLODEX_TEST_SLOW_ADVISORY === '1' && !lockHeld;
const RETIME_CAP = ((n) => (Number.isInteger(n) && n > 0 ? n : 12))(Number(process.env.CLODEX_TEST_RETIME_CAP));
const retime = process.env.CLODEX_TEST_SLOW_RETIME !== '0';
const timed = advisory ? [] : offenders;
const load = [];
const untimed = [];
let unsampled = [];
const expired = [];
if (retime && timed.length) {
  const sample = timed.length <= RETIME_CAP
    ? timed
    : [...timed].sort((a, b) => b.ms - a.ms).slice(0, RETIME_CAP);
  const files = junitEntries;
  const deadline = runStart + runTimeoutMs;
  sample.forEach((o, i) => {
    if (Date.now() >= deadline || process.ppid !== runParent) { expired.push(o); return; }
    const { alone, why } = retimeAlone(o, i, files, deadline);
    if (why) untimed.push({ o, why });
    else if (alone <= slowLimit) load.push({ o, alone });
  });
  if (sample !== timed) unsampled = timed.filter((o) => !sample.includes(o));
}
const enforced = timed.filter((o) => !load.some((l) => l.o === o) && !unsampled.includes(o) && !expired.includes(o));

function tapUnescape(s) {
  const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' };
  return s.replace(/\\(.)/g, (_, c) => (Object.hasOwn(map, c) ? map[c] : c));
}

function xmlUnescape(s) {
  const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(?:amp;(?=quot;))?(amp|lt|gt|quot|apos);/g, (_, k) => map[k]);
}

function quotAsJunit(s) {
  return s.replace(/&quot;/g, '"');
}

function junitFiles() {
  let xml = '';
  try { xml = fs.readFileSync(junitFile, 'utf8'); } catch { return []; }
  return parseJunit(xml);
}

function parseJunit(xml) {
  const out = [];
  const open = [];
  for (const m of xml.matchAll(/<(\/?)(testsuite|testcase)\b((?:[^">]|"[^"]*")*?)(\/?)>/g)) {
    const [, close, tag, attrs, self] = m;
    if (close) {
      if (tag === 'testsuite') open.pop();
      continue;
    }
    const attr = (k) => {
      const a = new RegExp(`\\s${k}="([^"]*)"`).exec(attrs);
      return a ? xmlUnescape(a[1]) : null;
    };
    const entry = { name: attr('name'), ms: Number(attr('time')) * 1000, file: attr('file'), tag };
    out.push(entry);
    if (tag === 'testsuite') {
      if (!self) open.push(entry);
    } else if (entry.file) {
      for (const s of open) if (!s.file) s.file = entry.file;
    }
  }
  return out;
}

function retimeAlone(o, i, files, deadline) {
  const name = tapUnescape(o.name);
  const hits = files.filter((f) => f.file && f.name === quotAsJunit(name) && Math.abs(f.ms - o.ms) < 1);
  const owners = new Set(hits.map((f) => f.file));
  if (owners.size === 0) return { why: 'no test file matched its name and time' };
  if (owners.size > 1) return { why: `${owners.size} test files matched its name and time` };
  const [file] = owners;
  const retap = path.join(tmpDir, `retime-${i}.tap`);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const res = spawnSync(process.execPath, [
    '--test',
    `--test-timeout=${perTestMs}`,
    '--test-concurrency=1',
    `--test-name-pattern=^${escaped}$`,
    '--test-reporter=tap', `--test-reporter-destination=${retap}`,
    file,
  ], { cwd: ROOT, stdio: 'ignore', env: childEnv, timeout: Math.max(1, Math.min(slowLimit + 30000, deadline - Date.now())), killSignal: 'SIGTERM' });
  if (res.error && res.error.code === 'ETIMEDOUT') return { why: 'the re-run timed out' };
  if (res.error) return { why: `the re-run could not start (${res.error.code || res.error.message})` };
  if (res.signal) return { why: `the re-run was killed by ${res.signal}` };
  if (res.status !== 0) return { why: `the re-run exited ${res.status}` };
  let text = '';
  try { text = fs.readFileSync(retap, 'utf8'); } catch { return { why: 'the re-run left no report' }; }
  let hit = false;
  const durations = [];
  for (const line of text.split('\n')) {
    const point = /^ *(?:not )?ok \d+ - (.*)$/.exec(line);
    if (point) {
      hit = point[1].replace(/ +# +(SKIP|TODO)\b.*$/i, '').trim() === o.name;
      continue;
    }
    const dur = /^ *duration_ms: *([\d.]+) *$/.exec(line);
    if (dur && hit) {
      durations.push(Number(dur[1]));
      hit = false;
    }
  }
  if (durations.length !== 1) return { why: `the re-run matched ${durations.length} tests of that name` };
  return { alone: durations[0] };
}

for (const l of load) {
  console.log(`SLOW (load, re-timed alone): ${Math.round(l.o.ms)}ms → ${Math.round(l.alone)}ms ${l.o.name}`);
}
for (const u of untimed) {
  console.log(`SLOW (re-run gave no time): ${Math.round(u.o.ms)}ms ${u.o.name} — ${u.why}`);
}
for (const o of [...expired, ...unsampled]) {
  console.log(`SLOW (load, not re-timed): ${Math.round(o.ms)}ms ${o.name}`);
}
function retimedSummary(cap, expiredCount, cleared) {
  const tried = cap - expiredCount;
  if (tried === 0) return `re-timed none of the ${cap} slowest alone (the run deadline had passed)`;
  const tally = cleared === cap;
  return expiredCount
    ? `re-timed ${tried} of the ${cap} slowest alone (the rest hit the run deadline) and ${cleared} of ${tried} cleared`
    : `re-timed the ${cap} slowest alone and ${tally ? 'all ' : ''}${cleared}${tally ? '' : ` of ${cap}`} cleared`;
}
if (unsampled.length) {
  console.log(`SLOW (load): ${timed.length} offenders over the cap of ${RETIME_CAP}; `
    + `${retimedSummary(RETIME_CAP, expired.length, load.length)}; the rest are not re-timed (over cap), so not enforced`);
}

for (const r of cutShort) {
  console.log(`CUT SHORT: ${r.file} ended without its end-of-file summary, so results may be missing `
    + `(${r.cutShort} arrived); let the file end on its own instead of calling process.exit`);
  console.log(`✖ ${r.file} (${r.ms || 0}ms)`);
}

console.log(`SKIPPED: ${skipped.length}`);
for (const s of skipped) console.log(`SKIP: ${s.file} ${s.name} — ${s.reason || '(no reason given)'}`);
for (const s of unlisted) {
  console.log(`UNLISTED SKIP: ${s.file} ${s.name}`);
  console.log(`✖ ${s.file} ${s.name} (0ms)`);
}
for (const e of stalePrefixes) console.log(`STALE SKIP PREFIX: ${e.file} ${e.prefix}`);
if (unlisted.length) {
  console.log('UNLISTED SKIP — a full run allows only the skips listed in test/skipped-tests.json '
    + '(file, name, reason, when); make the test run here or list it with the condition it waits on');
}
if (omitted.length) {
  console.log(`OMITTED: ${omitted.length} (${SANDBOX_SKIP_REASON})`);
  for (const s of omitted) console.log(`OMIT: ${s.file} ${s.name}`);
  if (sweeping && !filters.length) console.log(`SANDBOX SKIP — a full run never accepts "${SANDBOX_SKIP_REASON}": the gate runs outside any seat sandbox`);
  if (noRunnable) console.log(`NO RUNNABLE TESTS: every selected test was omitted (${SANDBOX_SKIP_REASON}); this run proves nothing`);
}

if (shard) console.log(`\nSHARD: ${shard.label}, ${shard.files.length} files`);
console.log(`\nTOTALS: ${pass} pass, ${fail} fail, ${tests} tests`);
ledgerTotals = { pass, fail, tests };
console.log(formatEscapes(escapes));

if (advisory && offenders.length) {
  const lines = [];
  for (const o of offenders) {
    lines.push(`SLOW (advisory, unlocked run): ${Math.round(o.ms)}ms ${o.name}`);
  }
  lines.push('SLOW (advisory, unlocked run): this run took no suite lock, so a slow test and a busy '
    + 'box look the same here; the locked full run still enforces the six-second bar');
  console.log(lines.join('\n'));
}

if (enforced.length || stale.length) {
  const lines = [];
  for (const o of enforced) lines.push(`SLOW: ${Math.round(o.ms)}ms ${o.name}`);
  for (const n of stale) lines.push(`SLOW: stale allowlist entry ${n}`);
  lines.push('SLOW: inject the clock or constant through a seam, or list the test in '
    + 'test/slow-tests.json with the mechanism it waits on');
  console.log(lines.join('\n'));
  for (const o of enforced) console.error(` ✖ ${o.name} (${Math.round(o.ms)}ms)`);
  for (const n of stale) console.error(` ✖ stale allowlist entry ${n} (0ms)`);
  process.exit(run.status || 1);
}

// Node already exits non-zero on an escape it could attribute to a file; it
// does NOT when the file had a real failure to report instead. Either way the
// escape is a failure, so it decides the exit code here too.
if (escapes.length || cutShort.length || unlisted.length || noRunnable) process.exit(run.status || 1);
process.exit(run.status === null ? 1 : run.status);
