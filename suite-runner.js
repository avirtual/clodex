'use strict';

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const snapshot = require('./suite-snapshot');
const { lastTotals, jobEnvRefusal, MERGE_ENV_KEYS } = require('./suite-client');
const { git } = require('./git-worktree');
const { resolveFs } = require('./resolve-fs');
const { boxFingerprint } = require('./team-box');
const { customName, BOX_ARGS_FAILED } = require('./box-args');
const { restamp, dockerArchOf, setupPathIn } = require('./suite-box');
const { collectShots, readShot, SHOT_CHUNK_MAX, SHOT_LIMITS } = require('./suite-shots-store');

const fs = resolveFs();

const LIVE = new Set(['awaiting-pack', 'queued', 'build', 'setup', 'running']);
const RESTARTING = 'runner is restarting';
const KIND_ORDER = { 'post-merge': 0, verify: 1, hand: 2 };
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const BOX_HASH_RE = /^[0-9a-f]{64}$/;
const BOX_DEFINITION_MAX = 65536;
const SHARE_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const SHARE_VERSION_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHARES_MAX = 8;
const BOX_REFUSALS = { 'no-image': 'no-image', ambiguous: 'ambiguous-image' };
const ARCH_REFUSAL = 'arch-mismatch';
const NAMED_BOX_TTL_MS = 30000;
const NAMED_BOX_WAIT_MS = 2500;
const NAMED_BOX_MAX = 32;
const NAMED_BOX_RETRY_MS = 5000;
const SETTLED_BOX = new Set(['ready', 'no-image', 'ambiguous']);
const REF_RE = /^(?![-/.])(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,200}$/;
const FLAG_KEYS = ['CLODEX_TEST_LOCK', 'CLODEX_TEST_SLOW_ADVISORY'];
const LANE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const LANE_ARG_RE = /^[A-Za-z0-9._=:\/@,+-]{1,128}$/;
const LANE_ARGV_MAX = 16;
const LANE_DEFAULT_MINUTES = 90;
const LANE_MAX_MINUTES = 240;
const SAFE_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const HOMEBREW_ARM_PATH = '/opt/homebrew/bin:/opt/homebrew/sbin';

function jobPath(platform, arch) {
  return platform === 'darwin' && arch === 'arm64' ? `${HOMEBREW_ARM_PATH}:${SAFE_PATH}` : SAFE_PATH;
}

function jobLang(platform) {
  return platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
}
const HELPER = '/usr/local/libexec/clodex-suite-exec';
const SUITE_USER = 'clodex-suite';
const TEST_ARGV = ['scripts/run-tests.js', '--reporter=dot'];
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const QUEUE_AGED_MS = 30 * MIN;

const DEFAULT_LIMITS = {
  packMaxBytes: snapshot.DEFAULT_PACK_MAX,
  chunkMax: 4 * 1024 ** 2,
  readChunk: 1024 ** 2,
  queueMax: 32,
  leaseMs: 2 * MIN,
  keepMs: DAY,
  keepCount: 50,
  treeCap: 2 * 1024 ** 3,
  timeoutMs: 21 * MIN,
  maxTimeoutMs: 90 * MIN,
  extendedMs: 36 * MIN,
  setupTimeoutMs: 15 * MIN,
  outputMax: 64 * 1024 ** 2,
  peekMax: 1024 ** 2,
  waitMax: 25 * 1000,
  cacheMaxBytes: 10 * 1024 ** 3,
  cacheIdleMs: 14 * DAY,
  tickMs: 15 * 1000,
  shotFileMax: SHOT_LIMITS.fileMax,
  shotCountMax: SHOT_LIMITS.countMax,
  shotJobMax: SHOT_LIMITS.jobMax,
  shotStoreMax: 1024 ** 3,
};

const DEFAULT_TIMERS = { setTimeout, clearTimeout, setInterval, clearInterval };

const BUILD_TIMEOUT_MS = 20 * MIN;
const BUILD_COOL_OFF_MS = 10 * MIN;
const BUILDS_PER_DAY = 12;
const BUILD_DISK_FLOOR = 10 * 1024 ** 3;
const BUILD_TAIL_LINES = 20;
const BUILD_TAIL_BYTES = 8 * 1024;
const BOX_ARGS_LOG_BYTES = 4096;
const BOX_START_CODES = [125, 126, 127];
const DAEMON_START_ERROR_RE = /^docker: Error response from daemon:/m;
const BOX_PRUNE_EVERY_MS = 60 * MIN;

const ACTIVITY_RECENT = 10;
const ACTIVITY_MS = 1000;
const TOTALS_TAIL = 64 * 1024;
const PHASES = { 'awaiting-pack': 'upload', queued: 'queued', build: 'build', setup: 'setup', running: 'run' };

function shortImage(id) {
  return id ? String(id).replace(/^sha256:/, '').slice(0, 12) : null;
}

function tailTotals(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TOTALS_TAIL);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return lastTotals(buf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

const BOX_KEY = 'box:';
const boxKey = (hash) => `${BOX_KEY}${hash}`;

function boxHashOf(job) {
  if (job.isolation !== 'container') return null;
  if (job.build) return job.build.definitionHash || null;
  return (job.identity && job.identity.box && job.identity.box.definitionHash) || null;
}

function boxPrunePlan({ images, cache, jobs, building = null, at, idleMs }) {
  const keep = new Set();
  for (const job of jobs) if (LIVE.has(job.state) && boxHashOf(job)) keep.add(boxHashOf(job));
  if (building && building.hash) keep.add(building.hash);
  const stamp = new Set();
  const remove = [];
  for (const im of images) {
    const key = boxKey(im.hash);
    if (!(key in cache)) { stamp.add(im.hash); continue; }
    if (!keep.has(im.hash) && at - cache[key] > idleMs) remove.push(im);
  }
  return { stamp: [...stamp], remove };
}

function activityJob(job, lastOutputAt = null, streams = null) {
  const container = job.isolation === 'container';
  const box = container && job.identity && job.identity.box ? job.identity.box : null;
  return {
    id: job.id, team: job.team || null, ticket: job.ticket || null, kind: job.kind, origin: job.origin || null,
    isolation: container ? 'container' : 'native',
    image: box ? shortImage(box.imageId) : null,
    definition: box && box.definitionHash ? String(box.definitionHash).slice(0, 12) : container && job.build ? String(job.build.definitionHash).slice(0, 12) : null,
    phase: PHASES[job.state] || null,
    queuedAt: job.queuedAt, startedAt: job.startedAt != null ? job.startedAt : null,
    runStartedAt: job.runStartedAt != null ? job.runStartedAt : null,
    lastOutputAt,
    ...(job.shadow === true ? { shadow: true } : {}),
    ...(job.lane ? { lane: job.lane.name } : {}),
    streams,
  };
}

function resultOf(totals, exit) {
  return {
    outcome: !totals ? 'no-summary' : exit && exit.code === 0 ? 'pass' : 'fail',
    pass: totals ? totals.pass : null, fail: totals ? totals.fail : null, tests: totals ? totals.tests : null,
  };
}

function finishedJob(job, stdoutFile, lastOutputAt = null, streams = null) {
  const rec = job.record;
  const result = job.reason != null ? { outcome: job.reason, pass: null, fail: null }
    : rec && rec.outcome != null ? rec : resultOf(tailTotals(stdoutFile), job.exit);
  const { phase, ...row } = activityJob(job, lastOutputAt, streams);
  return {
    ...row, outcome: result.outcome, pass: result.pass, fail: result.fail, endedAt: job.endedAt,
    waitMs: (job.startedAt != null ? job.startedAt : job.endedAt) - job.queuedAt,
    runMs: job.startedAt != null ? job.endedAt - job.startedAt : null,
  };
}

function fail(status, error, extra) {
  return { ok: false, status, error, ...extra };
}

function archRefusal(need, has, platform) {
  const want = dockerArchOf(need);
  if (!want || want === has) return null;
  const why = has ? `this runner runs ${platform}/${has}, the job requires ${want}` : `this runner's architecture is unknown, the job requires ${want}`;
  return fail(409, why, { code: ARCH_REFUSAL });
}

function relSafe(p) {
  return typeof p === 'string' && p.length > 0 && p.length <= 1024 && !p.startsWith('-') && !path.isAbsolute(p)
    && !p.split(/[\\/]/).some((seg) => seg === '..' || seg === '') && !p.includes('\0');
}

function writeJson(file, value, mode) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  if (mode != null) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function movePath(from, to) {
  try { fs.renameSync(from, to); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  forceRemove(from);
}

function statePaths(root) {
  const dir = path.join(root, 'suite-runner');
  return { dir, jobs: path.join(dir, 'jobs'), cache: path.join(dir, 'cache.json'), ledger: path.join(dir, 'ledger.jsonl') };
}

function moveState(from, to) {
  if (!from || path.resolve(from.dir) === path.resolve(to.dir) || !fs.existsSync(from.dir)) return;
  for (const id of (fs.existsSync(from.jobs) ? fs.readdirSync(from.jobs) : [])) {
    if (!fs.existsSync(path.join(to.jobs, id))) movePath(path.join(from.jobs, id), path.join(to.jobs, id));
  }
  if (fs.existsSync(from.cache) && !fs.existsSync(to.cache)) movePath(from.cache, to.cache);
  if (fs.existsSync(from.ledger)) {
    if (fs.existsSync(to.ledger)) fs.writeFileSync(to.ledger, Buffer.concat([fs.readFileSync(from.ledger), fs.readFileSync(to.ledger)]));
    else movePath(from.ledger, to.ledger);
  }
  forceRemove(from.dir);
}

function closeDeps(depsRoot) {
  fs.chmodSync(depsRoot, 0o711);
  for (const repo of fs.readdirSync(depsRoot)) {
    const dir = path.join(depsRoot, repo);
    if (!fs.lstatSync(dir).isDirectory()) continue;
    fs.chmodSync(dir, 0o711);
    for (const name of fs.readdirSync(dir)) {
      const st = fs.lstatSync(path.join(dir, name));
      if (st.isDirectory()) fs.chmodSync(path.join(dir, name), 0o700);
      else if (st.isFile()) fs.chmodSync(path.join(dir, name), 0o600);
    }
  }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function forceRemove(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) {
    try { fs.chmodSync(p, 0o700); } catch {}
    for (const name of fs.readdirSync(p)) forceRemove(path.join(p, name));
  }
  fs.rmSync(p, { recursive: true, force: true });
}

async function openDirs(p, io) {
  try { await io.promises.chmod(p, 0o700); } catch {}
  for (const d of await io.promises.readdir(p, { withFileTypes: true })) {
    if (d.isDirectory()) await openDirs(path.join(p, d.name), io);
  }
}

async function forceRemoveAsync(p, io = fs) {
  let st;
  try { st = await io.promises.lstat(p); } catch { return; }
  if (st.isDirectory()) await openDirs(p, io);
  await io.promises.rm(p, { recursive: true, force: true });
}

function makeReadOnly(p, io = fs) {
  const st = io.lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) for (const name of io.readdirSync(p)) makeReadOnly(path.join(p, name), io);
  io.chmodSync(p, (st.mode & 0o555) | 0o444 | (st.isDirectory() ? 0o111 : 0));
}

async function bytesOf(p) {
  let st;
  try { st = await fs.promises.lstat(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let names;
  try { names = await fs.promises.readdir(p); } catch { return 0; }
  let total = 0;
  for (const name of names) total += await bytesOf(path.join(p, name));
  return total;
}

const GONE = '.gone~';
const isGone = (name) => name.startsWith(GONE);
const goneSibling = (p) => path.join(path.dirname(p), `${GONE}${crypto.randomBytes(6).toString('hex')}`);

function utf8Slice(buf) {
  let start = 0;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  let end = buf.length;
  let back = end - 1;
  while (back >= start && (buf[back] & 0xc0) === 0x80) back--;
  if (back >= start) {
    const lead = buf[back];
    const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (end - back < need) end = back;
  }
  return { skip: start, end, text: buf.subarray(start, end).toString('utf8') };
}

function waitChild(child) {
  return new Promise((resolve) => {
    let err = '';
    if (child.stderr) child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ ok: false, error: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, error: err.trim() }));
  });
}

function jobPaths(work, id) {
  const dir = path.join(work, 'jobs', crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 8));
  return { dir, tree: path.join(dir, 'tree'), home: path.join(dir, 'home'), tmp: path.join(dir, 'tmp') };
}

function enclosingRepo(dir) {
  let p = path.resolve(dir);
  const rest = [];
  while (!fs.existsSync(p) && path.dirname(p) !== p) {
    rest.unshift(path.basename(p));
    p = path.dirname(p);
  }
  p = path.join(fs.realpathSync(p), ...rest);
  for (;;) {
    if (fs.existsSync(path.join(p, '.git'))) return p;
    const up = path.dirname(p);
    if (up === p) return null;
    p = up;
  }
}

function noneIsolation({ user = os.userInfo().username, kill = process.kill.bind(process), fs: io = fs } = {}) {
  return {
    mode: 'none',
    user,
    parallel: true,
    async probe() { return { mode: 'none' }; },
    async prepare() {},
    spawn({ cwd, argv, env, spawn }) {
      return spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    },
    kill(child) {
      try { kill(-child.pid, 'SIGKILL'); } catch {}
    },
    async seal(jobDir, entry, rels) {
      const tree = path.join(jobDir, 'tree');
      const pairs = rels.map((rel) => [setupPathIn(tree, rel, io), setupPathIn(entry, rel, io)]);
      for (const [from, to] of pairs) {
        if (!io.existsSync(from)) continue;
        io.mkdirSync(path.dirname(to), { recursive: true });
        io.renameSync(from, to);
        makeReadOnly(to, io);
        io.symlinkSync(to, from);
      }
    },
    reap: (jobDir) => forceRemoveAsync(jobDir, io),
  };
}

const entryArg = (entry) => (entry ? [entry] : []);

function userIsolation({ helper = HELPER, user = SUITE_USER, spawn = childProcess.spawn } = {}) {
  const call = (args) => waitChild(spawn('sudo', ['-n', ...args], { env: { PATH: SAFE_PATH }, stdio: ['ignore', 'ignore', 'pipe'] }));
  const must = async (verb, args) => {
    const r = await call([helper, verb, ...args]);
    if (!r.ok) throw new Error(`clodex-suite-exec ${verb} failed: ${r.error}`);
  };
  return {
    mode: 'user',
    user,
    async probe() {
      const r = await call(['-l', helper]);
      return r.ok ? { mode: 'user' } : { mode: 'unavailable', why: r.error || `sudo -n ${helper} is not allowed` };
    },
    prepare: (jobDir, mirror, entry) => must('prepare', [jobDir, mirror, ...entryArg(entry)]),
    spawn({ jobDir, argv, env, spawn: sp }) {
      const pairs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
      return sp('sudo', ['-n', helper, 'run', jobDir, ...pairs, '--', ...argv], {
        env: { PATH: SAFE_PATH }, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    },
    kill(child, jobDir) { return call([helper, 'reap', jobDir]); },
    seal: (jobDir, entry, rels) => must('seal', [jobDir, entry, ...rels]),
    reap: (jobDir, entry) => must('reap', [jobDir, ...entryArg(entry)]),
  };
}

async function envIdentity({ isolation, env = process.env, imageFile = '/etc/clodex/image.json', platform = process.platform } = {}) {
  const gitRun = await git(os.tmpdir(), ['--version']);
  const image = readJson(imageFile, {});
  let clodex = null;
  try { clodex = require('./package.json').version; } catch {}
  const id = {
    runner: env.CLODEX_NODE_NAME || os.hostname(),
    clodex,
    imageVersion: image.version || null,
    imageRev: image.rev || null,
    imageDigest: env.CLODEX_IMAGE_DIGEST || null,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    node: process.version,
    git: gitRun.ok ? String(gitRun.stdout).trim().replace(/^git version /, '') : null,
    cpus: os.cpus().length,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    lang: jobLang(platform),
    isolation: isolation || null,
  };
  const { runner, ...rest } = id;
  id.envKey = crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 12);
  return id;
}

function laneRefusal(lane, laneMaxMs) {
  if (!lane || typeof lane !== 'object' || Array.isArray(lane)) return 'bad lane';
  if (Object.keys(lane).some((k) => k !== 'name' && k !== 'argv')) return 'bad lane';
  if (typeof lane.name !== 'string' || !LANE_NAME_RE.test(lane.name)) return 'bad lane';
  if (!Array.isArray(lane.argv) || lane.argv.length > LANE_ARGV_MAX) return 'bad lane';
  if (!lane.argv.every((a) => typeof a === 'string' && LANE_ARG_RE.test(a))) return 'bad lane';
  return laneMaxMs > 0 ? null : 'lanes off';
}

function laneCeilingMs(minutes) {
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= LANE_MAX_MINUTES ? minutes * MIN : LANE_DEFAULT_MINUTES * MIN;
}

function validateSubmit(b, limits, laneMaxMs = 0) {
  if (!b || typeof b !== 'object') return 'body must be an object';
  if (!ID_RE.test(String(b.id))) return 'bad id';
  if (b.attempt != null && !(Number.isInteger(b.attempt) && b.attempt >= 1)) return 'bad attempt';
  for (const k of ['repoKey', 'snap', 'treeHash', 'indexTree', 'sha']) if (!SHA_RE.test(String(b[k]))) return `bad ${k}`;
  if (!(b.kind in KIND_ORDER)) return 'bad kind';
  if (b.branch != null && !REF_RE.test(String(b.branch))) return 'bad branch';
  if (b.trunk != null && !REF_RE.test(String(b.trunk))) return 'bad trunk';
  const refs = b.refs || {};
  if (typeof refs !== 'object' || Array.isArray(refs)) return 'bad refs';
  for (const [name, sha] of Object.entries(refs)) if (!REF_RE.test(name) || !SHA_RE.test(String(sha))) return `bad ref ${name}`;
  if (b.candidates != null && (!Array.isArray(b.candidates) || b.candidates.length > 64)) return 'bad candidates';
  if (b.files != null && (!Array.isArray(b.files) || !b.files.every(relSafe))) return 'bad files';
  const flags = b.flags || {};
  for (const [k, v] of Object.entries(flags)) if (!FLAG_KEYS.includes(k) || typeof v !== 'string') return `flag not allowed: ${k}`;
  const env = b.env || {};
  if (typeof env !== 'object' || Array.isArray(env) || Object.keys(env).filter((k) => !MERGE_ENV_KEYS.includes(k)).length > 32) return 'bad env';
  for (const [k, v] of Object.entries(env)) {
    const why = b.kind === 'post-merge' && MERGE_ENV_KEYS.includes(k)
      ? (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? null : `bad env value: ${k}`) : jobEnvRefusal(k, v);
    if (why) return why;
  }
  if (b.setup != null) {
    const s = b.setup;
    if (typeof s.run !== 'string' || !s.run || s.run.length > 2000) return 'bad setup.run';
    if (!Array.isArray(s.key) || s.key.length > 16 || !s.key.every(relSafe)) return 'bad setup.key';
    if (!Array.isArray(s.paths) || s.paths.length > 8 || !s.paths.every(relSafe)) return 'bad setup.paths';
    if (s.timeoutMs != null && !(s.timeoutMs >= 10000 && s.timeoutMs <= 30 * MIN)) return 'bad setup.timeoutMs';
  }
  if (b.lane != null) {
    const why = laneRefusal(b.lane, laneMaxMs);
    if (why) return why;
  }
  const maxMs = b.lane != null ? laneMaxMs : limits.maxTimeoutMs;
  if (b.timeoutMs != null && !(b.timeoutMs > 0 && b.timeoutMs <= maxMs)) return 'bad timeoutMs';
  if (b.isolation != null && b.isolation !== 'container') return 'bad isolation';
  if (b.exclusive !== undefined && typeof b.exclusive !== 'boolean') return 'bad exclusive';
  if (b.shadow !== undefined && typeof b.shadow !== 'boolean') return 'bad shadow';
  if (b.arch !== undefined && !dockerArchOf(b.arch)) return 'bad arch';
  if (b.shots !== undefined && (typeof b.shots !== 'boolean' || (b.shots && !(Array.isArray(b.files) && b.files.length)))) return 'bad shots';
  if (b.box != null) {
    const x = b.box;
    if (typeof x !== 'object' || Array.isArray(x) || b.isolation !== 'container') return 'bad box';
    if (!BOX_HASH_RE.test(String(x.definitionHash))) return 'bad box.definitionHash';
    if (!(Number.isInteger(x.rev) && x.rev >= 1)) return 'bad box.rev';
    if (x.definition != null && !(typeof x.definition === 'string' && Buffer.byteLength(x.definition) <= BOX_DEFINITION_MAX)) return 'bad box.definition';
  }
  if (b.shares != null) {
    if (!Array.isArray(b.shares) || b.shares.length > SHARES_MAX) return 'bad shares';
    const seen = new Set();
    for (const s of b.shares) {
      if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some((k) => k !== 'share' && k !== 'version')) return 'bad shares';
      if (typeof s.share !== 'string' || !SHARE_NAME_RE.test(s.share) || seen.has(s.share)) return 'bad shares';
      if (typeof s.version !== 'string' || !SHARE_VERSION_RE.test(s.version)) return 'bad shares';
      seen.add(s.share);
    }
  }
  return null;
}

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function overlaps(a, b) {
  return inside(a, b) || inside(b, a);
}

function realOrSelf(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function shareMounts(asked, held, { work, stateDir, tree }) {
  const mounts = [];
  for (const { share: name, version } of asked) {
    const own = held.find((h) => h.name === name);
    if (!own) return { why: `share ${name}: no share by that name on this runner` };
    if (own.version !== version) return { why: `share ${name}: version ${version} asked, this runner holds ${own.version}` };
    let src;
    try { src = fs.realpathSync(own.path); } catch { return { why: `share ${name}: the folder is missing` }; }
    if (!fs.statSync(src).isDirectory()) return { why: `share ${name}: the folder is not a directory` };
    if (src.includes(',')) return { why: `share ${name}: the folder path contains a comma` };
    if (overlaps(src, realOrSelf(work))) return { why: `share ${name}: the folder overlaps the runner's work root` };
    if (overlaps(src, realOrSelf(stateDir))) return { why: `share ${name}: the folder overlaps the runner's state dir` };
    mounts.push({ name, version: own.version, src });
  }
  let placed = false;
  try { fs.lstatSync(path.join(tree, '.shares')); placed = true; } catch {}
  if (placed) return { why: `share ${asked[0].share}: the tree already has a .shares entry` };
  return { mounts };
}

function fileSha256({ file, bytes }, readChunk) {
  if (!bytes) return Promise.resolve(crypto.createHash('sha256').digest('hex'));
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file, { highWaterMark: readChunk, start: 0, end: bytes - 1 });
    input.on('data', (d) => hash.update(d));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

const MAX_SLOTS = 4;

function slotCount(v) {
  return Number.isInteger(v) ? Math.min(MAX_SLOTS, Math.max(1, v)) : 1;
}

function createSuiteRunner({
  root, oldRoot = null, work, isolation = userIsolation(), limits = {}, spawn = childProcess.spawn,
  now = Date.now, log = () => {}, timers = DEFAULT_TIMERS, platform = process.platform, arch = process.arch,
  box = null, boxSweep = null, onActivity = null, activityMs = ACTIVITY_MS, slots = 1, shares = [], buildBoxes = false, exclusive = 'honour', laneMaxMinutes = LANE_DEFAULT_MINUTES,
  removeTree = forceRemoveAsync, sizeOf = bytesOf,
}) {
  const held = Array.isArray(shares) ? shares.map(({ name, path: at, version }) => ({ name, path: at, version })) : [];
  const slotTotal = slotCount(slots);
  const exclusiveMode = exclusive === 'ignore' ? 'ignore' : 'honour';
  const laneMaxMs = laneCeilingMs(laneMaxMinutes);
  const extended = (job) => Boolean(job.lane) && job.timeoutMs > lim.extendedMs;
  const alone = (job) => exclusiveMode === 'honour' && job.exclusive === true && !extended(job);
  const repo = enclosingRepo(work);
  if (repo) throw new Error(`the work root is inside the git repository ${repo}; choose a work folder outside any repository`);
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const state = statePaths(root);
  const storeDir = state.jobs;
  const ledgerFile = state.ledger;
  fs.mkdirSync(storeDir, { recursive: true });
  fs.chmodSync(state.dir, 0o700);
  moveState(oldRoot ? statePaths(oldRoot) : null, state);
  fs.mkdirSync(path.join(work, 'jobs'), { recursive: true });
  work = fs.realpathSync(work);
  fs.chmodSync(work, 0o711);
  for (const d of ['mirrors', 'deps']) {
    fs.mkdirSync(path.join(work, d), { recursive: true });
    fs.chmodSync(path.join(work, d), 0o711);
  }
  for (const name of fs.readdirSync(path.join(work, 'mirrors'))) {
    if (name.endsWith('.git')) fs.chmodSync(path.join(work, 'mirrors', name), 0o700);
  }
  closeDeps(path.join(work, 'deps'));
  const cacheFile = state.cache;
  const workCache = path.join(work, 'cache.json');
  if (fs.existsSync(workCache)) {
    if (!fs.existsSync(cacheFile)) writeJson(cacheFile, readJson(workCache, {}));
    fs.rmSync(workCache, { force: true });
  }
  const bootId = crypto.randomUUID();
  const jobs = new Map();
  const waiters = new Set();
  let seq = 0;
  const active = new Map();
  const running = new Map();
  const depsBuilds = new Map();
  let maintenance = null;
  let onDrained = null;
  let fenced = false;
  let interval = null;
  let closed = false;
  let activityTimer = null;
  let recovering = true;
  let pumpAfterRecovery = false;
  let isoState = null;
  let identity = null;
  const holdFile = path.join(state.dir, 'box-hold.json');
  let boxHold = readJson(holdFile, null);
  let sweeping = null;
  const sweepBox = box ? (keep) => box.sweep(keep) : boxSweep;
  const buildFile = path.join(state.dir, 'box-build.json');
  const buildsFile = path.join(state.dir, 'box-builds.json');
  const builtFile = path.join(state.dir, 'box-built.json');
  const bootBuild = readJson(buildFile, null);
  let buildHold = bootBuild && typeof bootBuild.token === 'string' ? { ...bootBuild, why: 'not swept since the runner started' } : null;
  let building = null;
  let buildSweeping = null;
  let boxPrunedAt = null;
  const coolOff = new Map();
  const builtIds = new Set();
  const namedBoxes = new Map();
  const rooms = new Map();

  const isBox = (job) => job.isolation === 'container';
  const namedBox = (job) => Boolean((job.identity && job.identity.box && job.identity.box.definitionHash) || job.build);
  const isoOf = (job) => (isBox(job) ? box : isolation);
  const jobArg = (job) => (isBox(job) ? [job] : []);
  const jobStore = (id) => path.join(storeDir, id);
  const jobWork = (id) => jobPaths(work, id).dir;
  const outFile = (id, stream) => path.join(jobStore(id), stream);
  const lastOutputOf = (id) => {
    let at = null;
    for (const s of ['stdout', 'stderr']) {
      try {
        const m = fs.statSync(outFile(id, s)).mtimeMs;
        if (at == null || m > at) at = m;
      } catch {}
    }
    return at == null ? null : Math.floor(at);
  };
  const streamOf = (id, s) => {
    try {
      const st = fs.statSync(outFile(id, s));
      return { bytes: st.size, lastOutputAt: Math.floor(st.mtimeMs) };
    } catch { return { bytes: 0, lastOutputAt: null }; }
  };
  const streamsOf = (id) => ({ stdout: streamOf(id, 'stdout'), stderr: streamOf(id, 'stderr') });
  const latestOf = (streams) => {
    const ats = [streams.stdout.lastOutputAt, streams.stderr.lastOutputAt].filter((at) => at != null);
    return ats.length ? Math.max(...ats) : null;
  };
  const exclusiveOf = (j) => {
    if (j.exclusive !== true) return {};
    if (alone(j)) return { exclusive: 'honoured' };
    return { exclusive: 'ignored', exclusiveReason: exclusiveMode === 'ignore' ? 'mode' : 'lane' };
  };
  const activityRow = (j) => { const streams = streamsOf(j.id); return { ...activityJob(j, latestOf(streams), streams), ...exclusiveOf(j) }; };
  const finishedRow = (j) => { const streams = streamsOf(j.id); return { ...finishedJob(j, outFile(j.id, 'stdout'), latestOf(streams), streams), ...exclusiveOf(j) }; };
  const packFile = (id) => path.join(jobStore(id), 'pack');
  const save = (job) => writeJson(path.join(jobStore(job.id), 'job.json'), job);
  const anyLive = () => [...jobs.values()].some((j) => LIVE.has(j.state));
  const unfinished = () => [...active.values()].filter((j) => j.state !== 'done');

  function queue() {
    const at = now();
    const aged = (job) => at - job.committedAt > QUEUE_AGED_MS;
    const byKind = (a, b) => (extended(a) - extended(b)) || (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    return [...jobs.values()].filter((j) => j.state === 'queued')
      .sort((a, b) => ((a.shadow === true) - (b.shadow === true)) || (aged(b) - aged(a)) || (aged(a) ? 0 : byKind(a, b)) || (a.seq - b.seq));
  }

  function positionOf(job) {
    return job.state === 'queued' ? queue().indexOf(job) + 1 : null;
  }

  function changed() {
    if (!onActivity || activityTimer || closed) return;
    activityTimer = timers.setTimeout(() => {
      activityTimer = null;
      try { onActivity(); } catch (e) { log(`suite-runner: activity listener failed: ${e.message}`); }
    }, activityMs);
  }

  function notify(id) {
    for (const w of [...waiters]) if (w.ids.has(id)) w.wake();
    changed();
  }

  function setState(job, state, patch = {}) {
    Object.assign(job, patch, { state });
    save(job);
    notify(job.id);
  }

  function view(job) {
    const queueMs = job.startedAt != null ? job.startedAt - job.queuedAt : null;
    return {
      id: job.id, attempt: job.attempt, state: job.state, position: positionOf(job), reason: job.reason,
      exit: job.exit, treeHash: job.treeHash, queueMs, setupMs: job.setupMs, runMs: job.runMs,
      packWaitMs: job.committedAt != null ? job.committedAt - job.queuedAt : null,
      env: job.identity || null, out: job.out, record: job.record || null, ...exclusiveOf(job),
      ...(job.state === 'done' && job.shotSet ? { shots: shotView(job.shotSet) } : {}),
    };
  }

  function shotView({ state: at, files, dropped }) {
    return { state: at, files: files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })), dropped: dropped.map(({ name, reason }) => ({ name, reason })) };
  }

  function expireShots(keep) {
    const held = [...jobs.values()].filter((j) => j.shotSet && j.shotSet.state === 'ready');
    let total = held.reduce((n, j) => n + j.shotSet.files.reduce((m, f) => m + f.bytes, 0), 0);
    const oldest = held.filter((j) => j !== keep && j.state === 'done').sort((a, b) => a.endedAt - b.endedAt);
    for (const job of oldest) {
      if (total <= lim.shotStoreMax) return;
      total -= job.shotSet.files.reduce((m, f) => m + f.bytes, 0);
      forceRemove(path.join(jobStore(job.id), 'shots'));
      job.shotSet.state = 'expired';
      save(job);
    }
  }

  function keepShots(job, jobDir) {
    job.shotSet = collectShots({
      src: path.join(jobDir, 'shots'), dest: path.join(jobStore(job.id), 'shots'),
      limits: { fileMax: lim.shotFileMax, countMax: lim.shotCountMax, jobMax: lim.shotJobMax },
    });
    expireShots(job);
  }

  function touchCache(rel) {
    const cache = readJson(cacheFile, {});
    cache[rel] = now();
    writeJson(cacheFile, cache);
  }

  async function ensureIdentity() {
    if (!isoState) isoState = await isolation.probe();
    if (!identity) identity = await envIdentity({ isolation: isoState.mode, platform });
    return identity;
  }

  function setHold(next) {
    boxHold = next;
    if (next) writeJson(holdFile, next, 0o600);
    else fs.rmSync(holdFile, { force: true });
    changed();
  }

  function enterHold(why, dirs) {
    setHold({ why, dirs: [...new Set([...(boxHold ? boxHold.dirs : []), ...dirs])] });
    log(`suite-runner: box cleanup held: ${why}`);
  }

  function sweepOnce(keep = []) {
    if (!sweeping) {
      sweeping = Promise.resolve().then(() => sweepBox(keep)).then(() => null, (e) => e.message)
        .finally(() => { sweeping = null; });
    }
    return sweeping;
  }

  function clearHold(held) {
    for (const dir of held.dirs) forceRemove(dir);
    setHold(null);
  }

  async function releaseHold() {
    const held = boxHold;
    if (!held || !sweepBox) return false;
    const error = await sweepOnce(unfinished().filter(isBox).map((j) => j.id));
    if (boxHold !== held) return false;
    if (error != null) { setHold({ ...held, why: error }); return false; }
    clearHold(held);
    return true;
  }

  async function recoverBox(interrupted) {
    const dirs = interrupted.map((job) => jobWork(job.id));
    if (!box) {
      if (dirs.length) enterHold('no box is configured to confirm cleanup', dirs);
      await releaseHold();
      return;
    }
    const error = await sweepOnce();
    if (error != null) { enterHold(error, dirs); return; }
    if (boxHold) clearHold(boxHold);
    for (const job of interrupted) {
      try { await box.reap(jobWork(job.id), null, job); } catch (e) { enterHold(e.message, [jobWork(job.id)]); }
    }
  }

  function setBuildHold(next) {
    buildHold = next;
    if (next) writeJson(buildFile, { token: next.token, definitionHash: next.definitionHash || null, startedAt: next.startedAt || null, why: next.why }, 0o600);
    else fs.rmSync(buildFile, { force: true });
    changed();
  }

  function sweepBuild() {
    if (!buildSweeping) {
      const held = buildHold;
      buildSweeping = Promise.resolve()
        .then(() => {
          if (!box || typeof box.endBuild !== 'function') throw new Error('no box is configured to confirm the build ended');
          return box.endBuild({ token: held.token });
        })
        .then(() => { if (buildHold === held) setBuildHold(null); }, (e) => {
          log(`suite-runner: build cleanup not confirmed: ${e.message}`);
          if (buildHold === held) setBuildHold({ ...held, why: e.message });
        })
        .finally(() => { buildSweeping = null; });
    }
    return buildSweeping;
  }

  const originKey = (origin) => (typeof origin === 'string' && origin ? origin.slice(0, 64) : 'local');
  const withBuilt = (env) => ({ ...env, box: { ...env.box, built: true } });

  function buildLog() {
    const rows = readJson(buildsFile, []);
    return Array.isArray(rows) ? rows.filter((r) => r && Number.isFinite(r.at) && now() - r.at < DAY) : [];
  }

  function refusalNow(hash, origin) {
    if (buildHold) return { why: `cleanup of build ${String(buildHold.token).slice(0, 8)} is not confirmed: ${buildHold.why}` };
    const cool = coolOff.get(hash);
    if (cool && now() < cool.until) return { why: cool.why, tail: cool.tail };
    const key = originKey(origin);
    const used = buildLog().filter((r) => r.origin === key).length;
    if (used >= BUILDS_PER_DAY) return { why: `${used} box builds in the last 24 h for ${key}; the cap is ${BUILDS_PER_DAY}` };
    return null;
  }

  async function readRoom() {
    try { return await box.freeBytes(); } catch { return { bytes: null }; }
  }

  async function buildRefusal(hash, origin, room$ = readRoom) {
    const now0 = refusalNow(hash, origin);
    if (now0) return now0;
    const room = await room$();
    if (room.bytes == null) return { why: 'the free disk space could not be read' };
    if (room.bytes < BUILD_DISK_FLOOR) {
      return { why: `${(room.bytes / 1024 ** 3).toFixed(1)} GiB free on the ${room.where}; a build needs ${BUILD_DISK_FLOOR / 1024 ** 3} GiB` };
    }
    return null;
  }

  async function buildAnswer(want, origin, found, room$ = readRoom, arch = null) {
    const hash12 = want.definitionHash.slice(0, 12);
    const said = typeof arch === 'string' && arch ? { arch } : {};
    if (building && building.hash === want.definitionHash) return { state: 'building', definitionHash: want.definitionHash, why: `building box ${hash12} on this runner`, ...said };
    if (!buildBoxes) return found;
    const refusal = await buildRefusal(want.definitionHash, origin, room$);
    if (refusal) return { ...found, why: `${found.why}; no build: ${refusal.why}` };
    return { state: 'can-build', definitionHash: want.definitionHash, why: `no image for box ${hash12} on this runner; it builds one on the first job`, ...said };
  }

  function waitersOf(hash) {
    return [...jobs.values()].filter((j) => j.build && j.build.definitionHash === hash && (j.state === 'queued' || j.state === 'build'));
  }

  function writeBuildFailure(job, why, tail = '') {
    const text = `${tail ? `${tail}\n` : ''}suite-runner: box build: ${why}\n`;
    try {
      fs.appendFileSync(outFile(job.id, 'stderr'), text);
      job.out.stderrBytes += Buffer.byteLength(text);
    } catch (e) { log(`suite-runner: ${job.id}: ${e.message}`); }
  }

  function buildTail(job) {
    for (const s of ['stderr', 'stdout']) {
      const slice = readSlice(job.id, s, 0, BUILD_TAIL_BYTES, true);
      const lines = slice ? slice.text.split('\n').map((l) => l.replace(/\s+$/, '')).filter(Boolean) : [];
      if (lines.length) return lines.slice(-BUILD_TAIL_LINES).join('\n');
    }
    return '';
  }

  function adopt(hash, env, trigger) {
    trigger.identity = restamp(env, trigger.custom || null);
    delete trigger.build;
    save(trigger);
    for (const w of waitersOf(hash)) {
      w.identity = restamp(env, w.custom || null);
      delete w.build;
      setState(w, 'queued');
    }
  }

  async function failBuild(hash, { why, tail = '', cool = true }, trigger) {
    forgetBox(hash);
    if (cool) coolOff.set(hash, { until: now() + BUILD_COOL_OFF_MS, why, tail });
    for (const w of waitersOf(hash)) {
      if (w === trigger) continue;
      writeBuildFailure(w, why, tail);
      await finish(w, { reason: 'box-failed', exit: null });
    }
    writeBuildFailure(trigger, why);
    await finish(trigger, { reason: trigger.stop || 'box-failed', exit: null });
  }

  function recordBuilt(imageId, definitionHash) {
    builtIds.add(imageId);
    forgetBox(definitionHash);
    touchCache(boxKey(definitionHash));
    const rows = readJson(builtFile, []);
    writeJson(builtFile, [...(Array.isArray(rows) ? rows : []), { imageId, definitionHash, at: now() }], 0o600);
  }

  async function buildBox(job, jobDir) {
    const hash = job.build.definitionHash;
    if (!buildBoxes) { await failBuild(hash, { why: 'builds are off on this runner', cool: false }, job); return false; }
    const want = { definitionHash: hash, rev: job.build.rev };
    const found = await boxState(want);
    if (found.state === 'ready') { adopt(hash, found.env, job); return true; }
    if (found.state !== 'no-image') { await failBuild(hash, { why: found.why, cool: false }, job); return false; }
    const refusal = await buildRefusal(hash, job.origin);
    if (refusal) { await failBuild(hash, { ...refusal, cool: false }, job); return false; }
    if (job.stop) { await finish(job, { reason: job.stop, exit: null }); return false; }
    const token = crypto.randomBytes(8).toString('hex');
    const startedAt = now();
    building.token = token;
    writeJson(buildFile, { token, definitionHash: hash, startedAt }, 0o600);
    writeJson(buildsFile, [...buildLog(), { at: startedAt, origin: originKey(job.origin), definitionHash: hash }]);
    for (const w of waitersOf(hash)) if (w !== job && w.state === 'queued') setState(w, 'build');
    const iidFile = path.join(jobDir, 'build', 'iid');
    fs.mkdirSync(path.dirname(iidFile), { recursive: true });
    const argv = box.buildArgv({ definition: job.build.definition, definitionHash: hash, token, iidFile });
    const r = await exec(job, jobDir, argv, BUILD_TIMEOUT_MS, null, {
      start: () => {
        const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
        if (child.stdin) {
          child.stdin.on('error', () => {});
          child.stdin.end(job.build.definition);
        }
        return child;
      },
      kill: (child) => box.killBuild(child),
    });
    if (r.killing) await r.killing;
    let why = null;
    if (job.stop) why = job.stop === 'cancelled' ? 'the build was cancelled' : `the build was stopped: ${job.stop}`;
    else if (r.timedOut) why = `the build did not finish within ${BUILD_TIMEOUT_MS} ms (killed)`;
    else if (r.spawnFailed || r.error) why = `docker build did not run: ${r.error}`;
    else if (r.code !== 0) why = `docker build exited ${r.code}`;
    if (!why) {
      let iid = '';
      try { iid = fs.readFileSync(iidFile, 'utf8').trim(); } catch {}
      const ready = await boxState(want);
      if (!iid) why = 'docker build wrote no image id';
      else if (ready.state !== 'ready') why = `the built image is not usable: ${ready.why}`;
      else if (ready.env.box.imageId !== iid) why = `the built image ${shortImage(iid)} is not the image found for box ${hash.slice(0, 12)} (${shortImage(ready.env.box.imageId)})`;
      else {
        recordBuilt(iid, hash);
        fs.rmSync(buildFile, { force: true });
        adopt(hash, withBuilt(ready.env), job);
        return true;
      }
    }
    const tail = buildTail(job);
    const last = tail ? tail.split('\n').pop() : '';
    try {
      await box.endBuild({ token });
      fs.rmSync(buildFile, { force: true });
    } catch (e) {
      log(`suite-runner: build cleanup not confirmed: ${e.message}`);
      setBuildHold({ token, definitionHash: hash, startedAt, why: e.message });
    }
    await failBuild(hash, { why: last && !job.stop ? `${why}: ${last}` : why, tail, cool: !job.stop }, job);
    return false;
  }

  function releaseBuild(job) {
    if (!building || building.jobId !== job.id) return;
    const { hash, token } = building;
    building = null;
    const rec = readJson(buildFile, null);
    if (token && rec && rec.token === token && !buildHold) {
      setBuildHold({ ...rec, why: 'the build ended without a confirmed cleanup' });
      sweepBuild();
    }
    for (const w of waitersOf(hash)) if (w.state === 'build') setState(w, 'queued');
    pump();
  }

  function recover() {
    const reaps = [];
    const boxed = [];
    for (const id of fs.readdirSync(storeDir)) {
      const job = readJson(path.join(jobStore(id), 'job.json'), null);
      if (!job || job.id !== id) { forceRemove(jobStore(id)); continue; }
      seq = Math.max(seq, job.seq || 0);
      if (job.state === 'awaiting-pack') { forceRemove(jobStore(id)); continue; }
      jobs.set(id, job);
      if (job.state === 'queued') job.lastSeen = now();
      if (job.state === 'queued' && isBox(job) && (!box || (box.labelsOnly && !namedBox(job)))) {
        finishRecord(job, { reason: 'box-unavailable', exit: null });
        save(job);
      }
      if (job.state === 'build' && job.startedAt == null) {
        finishRecord(job, { reason: 'runner-restart', exit: null });
        save(job);
      }
      if (job.state === 'setup' || job.state === 'running' || job.state === 'build') {
        finishRecord(job, { reason: 'runner-restart', exit: null });
        save(job);
        if (isBox(job)) boxed.push(job);
        else reaps.push(Promise.resolve().then(() => isolation.reap(jobWork(id))).catch((e) => log(`suite-runner: reap ${id} after restart failed: ${e.message}`)));
      }
    }
    const boxStep = (box && !box.labelsOnly) || boxed.length || boxHold ? recoverBox(boxed).catch((e) => log(`suite-runner: box recovery failed: ${e.message}`)) : null;
    if (boxStep) reaps.push(boxStep);
    const orphans = orphanDirs();
    if (orphans.length) reaps.push(Promise.resolve(boxStep).then(() => reapOrphans(orphans)));
    if (buildHold) reaps.push(sweepBuild());
    return Promise.all(reaps);
  }

  function orphanDirs() {
    const root = path.join(work, 'jobs');
    const owned = new Set([...jobs.keys()].map((id) => path.basename(jobWork(id))));
    return fs.readdirSync(root).filter((name) => !owned.has(name)).map((name) => path.join(root, name));
  }

  async function reapOrphans(dirs) {
    if (boxHold) { enterHold(boxHold.why, dirs); return; }
    for (const dir of dirs.filter((d) => fs.existsSync(d))) {
      try { await isolation.reap(dir); } catch (e) { log(`suite-runner: reap of orphan ${dir} failed: ${e.message}`); }
    }
  }

  function reconcile() {
    const cache = readJson(cacheFile, {});
    const kept = {};
    for (const [rel, at] of Object.entries(cache)) if (rel.startsWith(BOX_KEY) || fs.existsSync(path.join(work, rel))) kept[rel] = at;
    const mirrorsRoot = path.join(work, 'mirrors');
    for (const name of fs.readdirSync(mirrorsRoot).filter(isGone)) sweepGone(path.join(mirrorsRoot, name));
    const depsRoot = path.join(work, 'deps');
    for (const repo of fs.readdirSync(depsRoot)) {
      const dir = path.join(depsRoot, repo);
      if (!fs.lstatSync(dir).isDirectory()) continue;
      const listed = fs.readdirSync(dir);
      for (const name of listed.filter(isGone)) sweepGone(path.join(dir, name));
      const names = listed.filter((name) => !isGone(name));
      const isDir = (name) => fs.lstatSync(path.join(dir, name)).isDirectory();
      const dirs = new Set();
      for (const name of names.filter(isDir)) {
        const rel = path.join('deps', repo, name);
        let marker = null;
        try { marker = fs.lstatSync(path.join(dir, `${name}.json`)); } catch {}
        if (rel in kept && marker && marker.isFile()) { dirs.add(name); continue; }
        forceRemove(path.join(dir, name));
        delete kept[rel];
      }
      for (const name of names) {
        if (dirs.has(name) || (name.endsWith('.json') && dirs.has(name.slice(0, -5)))) continue;
        forceRemove(path.join(dir, name));
      }
    }
    if (JSON.stringify(kept) !== JSON.stringify(cache)) writeJson(cacheFile, kept);
  }

  function finishRecord(job, { reason, exit }) {
    const endedAt = now();
    job.state = 'done';
    job.reason = reason;
    job.exit = exit;
    job.endedAt = endedAt;
    if (job.shots === true && !job.shotSet) job.shotSet = { state: 'ready', files: [], dropped: [] };
    const result = reason == null ? resultOf(tailTotals(outFile(job.id, 'stdout')), exit) : { outcome: 'unknown', pass: null, fail: null, tests: null };
    job.record = {
      id: job.id, jobId: job.id, attempt: job.attempt, kind: job.kind, scope: job.scope || null,
      team: job.team || null, ticket: job.ticket || null, seat: job.seat || null,
      sha: job.sha, branch: job.branch || null, treeHash: job.treeHash, pid: job.pid || null,
      queuedAt: job.queuedAt, startedAt: job.startedAt != null ? job.startedAt : null, endedAt,
      durationMs: job.startedAt != null ? endedAt - job.startedAt : null,
      outcome: result.outcome, reason, exit,
      pass: result.pass, fail: result.fail, tests: result.tests,
      queueMs: job.startedAt != null ? job.startedAt - job.queuedAt : null,
      setupMs: job.setupMs != null ? job.setupMs : null, runMs: job.runMs != null ? job.runMs : null,
      env: job.identity || null, where: 'runner',
      ...(job.lane ? { lane: job.lane.name } : {}),
    };
    try { fs.appendFileSync(ledgerFile, `${JSON.stringify(job.record)}\n`); } catch (e) { log(`suite-runner: ledger write failed: ${e.message}`); }
  }

  async function finish(job, outcome, killing = null) {
    if (job.state === 'done') return;
    releaseDeps(job);
    finishRecord(job, outcome);
    save(job);
    notify(job.id);
    if (job.startedAt == null) return;
    if (killing) await killing;
    try {
      await isoOf(job).reap(jobWork(job.id), job.depsEntry || null, ...jobArg(job));
    } catch (e) {
      log(`suite-runner: reap ${job.id} (${jobWork(job.id)}) failed: ${e.message}`);
      if (isBox(job) && !e.removal) enterHold(e.message, [jobWork(job.id)]);
    }
  }

  function enqueue(job) {
    seq += 1;
    const joins = Boolean(job.build && building && building.token && building.hash === job.build.definitionHash);
    setState(job, joins ? 'build' : 'queued', { seq, committedAt: now() });
    const answer = { ok: true, id: job.id, state: job.state, position: positionOf(job) };
    pump();
    return answer;
  }

  function startable(job) {
    if (alone(job) && active.size) return false;
    if (isBox(job)) return !boxHold && !(job.build && building);
    return Boolean(isolation.parallel) || ![...active.values()].some((j) => !isBox(j));
  }

  const aloneActive = () => [...active.values()].some(alone);

  function pump() {
    if (recovering) { pumpAfterRecovery = true; return; }
    if (closed || maintenance || onDrained) return;
    while (active.size < slotTotal) {
      if (aloneActive()) return;
      const order = queue();
      const head = order[0];
      if (head && alone(head) && active.size && !(isBox(head) && boxHold)) return;
      const next = order.find(startable);
      if (!next) return;
      launch(next);
    }
  }

  function launch(next) {
    active.set(next.id, next);
    if (next.build) building = { hash: next.build.definitionHash, jobId: next.id, token: null };
    runJob(next)
      .catch(async (e) => {
        try { fs.appendFileSync(outFile(next.id, 'stderr'), `suite-runner: ${e.message}\n`); } catch {}
        await finish(next, { reason: 'setup-failed', exit: null });
      })
      .finally(() => {
        active.delete(next.id);
        running.delete(next.id);
        retain();
        if (onDrained && !active.size) {
          const done = onDrained;
          onDrained = null;
          done();
          pump();
        } else if (!anyLive()) maintain().catch((e) => log(`suite-runner: maintenance failed: ${e.message}`));
        else pump();
      });
  }

  async function claimDeps(job, tree) {
    for (;;) {
      const deps = depsEntry(job, tree);
      const held = depsBuilds.get(deps.entry);
      if (!held) {
        if (!deps.hit) {
          let release;
          const done = new Promise((resolve) => { release = resolve; });
          depsBuilds.set(deps.entry, { job: job.id, done, release });
        }
        return deps;
      }
      log(`suite-runner: ${job.id} waits for deps entry ${deps.key.slice(0, 12)} built by ${held.job}`);
      await held.done;
    }
  }

  function releaseDeps(job) {
    for (const [entry, b] of depsBuilds) {
      if (b.job !== job.id) continue;
      depsBuilds.delete(entry);
      b.release();
    }
  }

  function depsEntry(job, tree) {
    const h = crypto.createHash('sha256');
    h.update(`run\0${job.setup.run}\0`);
    for (const rel of job.setup.key) {
      h.update(`key\0${rel}\0`);
      const p = path.join(tree, rel);
      let st = null;
      try { st = fs.lstatSync(p); } catch {}
      if (!st) h.update('missing\0');
      else if (st.isSymbolicLink()) h.update(`link\0${fs.readlinkSync(p)}\0`);
      else if (st.isFile()) h.update(fs.readFileSync(p));
      else h.update('other\0');
    }
    h.update(`env\0${job.identity.envKey}`);
    const key = h.digest('hex');
    const rel = path.join('deps', job.repoKey, key);
    const entry = path.join(work, rel);
    return { key, rel, entry, marker: `${entry}.json`, hit: fs.existsSync(`${entry}.json`) };
  }

  function linkDeps(deps, tree, rels) {
    const pairs = rels.map((rel) => [setupPathIn(deps.entry, rel), setupPathIn(tree, rel)]);
    for (const [target, at] of pairs) {
      if (!fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(at), { recursive: true });
      forceRemove(at);
      fs.symlinkSync(target, at);
    }
  }

  function resetOutputs(job) {
    for (const s of ['stdout', 'stderr']) fs.writeFileSync(outFile(job.id, s), '');
    job.out = { stdoutBytes: 0, stderrBytes: 0, truncated: false };
  }

  const customised = (job) => Array.isArray(job.boxArgs) && job.boxArgs.length > 0;

  function boxNeverStarted(job, r) {
    if (!customised(job) || !BOX_START_CODES.includes(r.code)) return false;
    if (r.code === 125) return true;
    let head = '';
    try {
      const fd = fs.openSync(outFile(job.id, 'stderr'), 'r');
      try {
        const buf = Buffer.alloc(BOX_ARGS_LOG_BYTES);
        head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
      } finally { fs.closeSync(fd); }
    } catch {}
    return DAEMON_START_ERROR_RE.test(head);
  }

  function boxArgsFailed(job, r) {
    let said = '';
    try { said = fs.readFileSync(outFile(job.id, 'stderr'), 'utf8').slice(-BOX_ARGS_LOG_BYTES).trim(); } catch {}
    log(`suite-runner: ${job.id}: docker run exited ${r.code} under the owner box options: ${said || '(no stderr)'}`);
    resetOutputs(job);
    const custom = job.identity && job.identity.box ? job.identity.box.custom : null;
    const text = `suite-runner: ${BOX_ARGS_FAILED} (${customName(custom) || 'unstamped'})\n`;
    fs.writeFileSync(outFile(job.id, 'stderr'), text);
    job.out.stderrBytes = Buffer.byteLength(text);
    return finish(job, { reason: 'box-args-failed', exit: { code: r.code, signal: r.signal || null } }, r.killing);
  }

  function childEnv(job, jobDir) {
    const env = { ...(job.env || {}) };
    for (const k of FLAG_KEYS) if (job.flags && typeof job.flags[k] === 'string') env[k] = job.flags[k];
    const iso = isoOf(job);
    if (iso.env) Object.assign(env, iso.env(jobDir));
    else nativeEnv(env, jobDir);
    if (job.shots === true) env.CLODEX_SUITE_SHOTS = isBox(job) ? '/job/shots' : path.join(jobDir, 'shots');
    return env;
  }

  function nativeEnv(env, jobDir) {
    Object.assign(env, {
      PATH: jobPath(platform, arch),
      HOME: path.join(jobDir, 'home'),
      TMPDIR: path.join(jobDir, 'tmp'),
      GIT_CEILING_DIRECTORIES: jobDir,
      LANG: jobLang(platform),
      TZ: 'UTC',
      USER: isolation.user,
      LOGNAME: isolation.user,
      SHELL: '/bin/sh',
    });
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    return env;
  }

  function killRunning(state, child, jobDir, job, kill = null) {
    if (state.killing) return;
    try { state.killing = Promise.resolve(kill ? kill(child) : isoOf(job).kill(child, jobDir, ...jobArg(job))).catch((e) => log(`suite-runner: kill failed: ${e.message}`)); } catch (e) { log(`suite-runner: kill failed: ${e.message}`); }
  }

  function exec(job, jobDir, argv, ms, mounts = null, launcher = null) {
    return new Promise((resolve) => {
      const fds = { stdout: fs.openSync(outFile(job.id, 'stdout'), 'a'), stderr: fs.openSync(outFile(job.id, 'stderr'), 'a') };
      const closeFds = () => { for (const fd of Object.values(fds)) { try { fs.closeSync(fd); } catch {} } };
      const kill = launcher ? launcher.kill : null;
      let child;
      try {
        child = launcher ? launcher.start()
          : isoOf(job).spawn({ jobDir, cwd: path.join(jobDir, 'tree'), argv, env: childEnv(job, jobDir), spawn, ...(isBox(job) ? { job } : {}), ...(mounts ? { shares: mounts } : {}) });
      } catch (e) {
        fs.writeSync(fds.stderr, `suite-runner: spawn failed: ${e.message}\n`);
        closeFds();
        resolve({ code: null, signal: null, error: e.message, spawnFailed: true });
        return;
      }
      const state = { timedOut: false, stopped: null, killing: null };
      running.set(job.id, { job, child, jobDir, state, kill });
      job.pid = child.pid || null;
      const timer = timers.setTimeout(() => { state.timedOut = true; killRunning(state, child, jobDir, job, kill); }, ms);
      for (const s of ['stdout', 'stderr']) {
        if (!child[s]) continue;
        child[s].on('data', (chunk) => {
          const used = job.out.stdoutBytes + job.out.stderrBytes;
          const room = Math.max(0, lim.outputMax - used);
          const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
          if (part.length < chunk.length) job.out.truncated = true;
          if (part.length) fs.writeSync(fds[s], part);
          job.out[`${s}Bytes`] += part.length;
        });
      }
      let settled = false;
      const done = (code, signal, error) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        closeFds();
        running.delete(job.id);
        resolve({ code, signal, error, timedOut: state.timedOut, stopped: state.stopped, killing: state.killing, child });
      };
      child.on('error', (e) => done(null, null, e.message));
      child.on('close', (code, signal) => done(code, signal));
    });
  }

  async function runJob(job) {
    const isolation = isoOf(job);
    const startedAt = now();
    setState(job, job.build ? 'build' : 'setup', { startedAt });
    resetOutputs(job);
    const jobDir = jobWork(job.id);
    const tree = path.join(jobDir, 'tree');
    const mirror = snapshot.mirrorPath(work, job.repoKey);
    forceRemove(jobDir);
    for (const d of ['home', 'tmp', ...(job.shots === true ? ['shots'] : [])]) fs.mkdirSync(path.join(jobDir, d), { recursive: true });
    if (boxHashOf(job)) touchCache(boxKey(boxHashOf(job)));
    if (job.build) {
      let built;
      try { built = await buildBox(job, jobDir); } finally { releaseBuild(job); }
      if (!built) return;
      forceRemove(path.join(jobDir, 'build'));
      resetOutputs(job);
      setState(job, 'setup');
    }
    touchCache(path.join('mirrors', `${job.repoKey}.git`));
    const built = await snapshot.materialize({
      mirror, dir: tree, snap: job.snap, treeHash: job.treeHash,
      indexTree: job.indexTree, head: job.sha, branch: job.branch || null, refs: job.refs || {},
      treeCap: lim.treeCap, tmpRoot: jobDir,
    });
    if (job.stop) return finish(job, { reason: job.stop, exit: null });
    if (!built.ok) {
      fs.appendFileSync(outFile(job.id, 'stderr'), `suite-runner: ${built.reason}${built.treeHash ? ` (${built.treeHash} != ${job.treeHash})` : ''}\n`);
      return finish(job, { reason: built.reason, exit: null });
    }
    if (isolation.detach) {
      const detached = await snapshot.detachTree(tree);
      log(`suite-runner: detached ${job.id} in ${detached.ms} ms`);
      if (job.stop) return finish(job, { reason: job.stop, exit: null });
      if (!detached.ok) {
        fs.appendFileSync(outFile(job.id, 'stderr'), `suite-runner: detach failed: ${detached.error}\n`);
        return finish(job, { reason: 'setup-failed', exit: null });
      }
    }
    const deps = job.setup ? await claimDeps(job, tree) : null;
    if (job.stop) return finish(job, { reason: job.stop, exit: null });
    if (deps) {
      fs.mkdirSync(path.dirname(deps.entry), { recursive: true });
      fs.chmodSync(path.dirname(deps.entry), 0o711);
      if (!deps.hit) forceRemove(deps.entry);
      fs.mkdirSync(deps.entry, { recursive: true });
      fs.chmodSync(deps.entry, 0o700);
      job.depsEntry = deps.entry;
    }
    if (deps && deps.hit) {
      if (isolation.attach) isolation.attach(deps, tree, job.setup.paths);
      else linkDeps(deps, tree, job.setup.paths);
      writeJson(deps.marker, { ...readJson(deps.marker, {}), usedAt: now() }, 0o600);
      touchCache(deps.rel);
    }
    await isolation.prepare(jobDir, mirror, deps ? deps.entry : null);
    if (job.stop) return finish(job, { reason: job.stop, exit: null });
    if (deps && !deps.hit) {
      const r = await exec(job, jobDir, ['/bin/sh', '-c', job.setup.run], job.setup.timeoutMs || lim.setupTimeoutMs);
      if (job.stop) return finish(job, { reason: job.stop, exit: null }, r.killing);
      if (r.spawnFailed && isolation.mode === 'container') return finish(job, { reason: 'setup-failed', exit: null });
      if (isolation.mode === 'container' && boxNeverStarted(job, r)) return boxArgsFailed(job, r);
      if (isolation.mode === 'container' && r.code === 125) return finish(job, { reason: 'box-failed', exit: { code: 125, signal: r.signal || null } }, r.killing);
      if (r.code !== 0) return finish(job, { reason: 'setup-failed', exit: { code: r.code, signal: r.signal || null } }, r.killing);
      await isolation.seal(jobDir, deps.entry, job.setup.paths);
      writeJson(deps.marker, { createdAt: now(), usedAt: now() }, 0o600);
      touchCache(deps.rel);
      releaseDeps(job);
      resetOutputs(job);
    }
    let mounts = null;
    if (isBox(job) && job.shares && job.shares.length) {
      const m = shareMounts(job.shares, held, { work, stateDir: state.dir, tree });
      if (m.why) {
        fs.appendFileSync(outFile(job.id, 'stderr'), `suite-runner: ${m.why}\n`);
        return finish(job, { reason: 'box-failed', exit: null });
      }
      for (const { name } of m.mounts) fs.mkdirSync(path.join(tree, '.shares', name), { recursive: true });
      mounts = m.mounts.map(({ name, src }) => ({ name, src }));
      job.identity = { ...job.identity, box: { ...(job.identity.box || {}), shares: m.mounts.map(({ name, version }) => ({ name, version })) } };
      save(job);
    }
    const runStartedAt = now();
    setState(job, 'running', { setupMs: runStartedAt - startedAt, runStartedAt });
    const ms = job.lane ? job.timeoutMs || lim.timeoutMs : Math.min(job.timeoutMs || lim.timeoutMs, lim.maxTimeoutMs);
    const r = await exec(job, jobDir, [isolation.node || process.execPath, ...TEST_ARGV, ...(job.lane ? job.lane.argv : []), ...(job.files || [])], ms, mounts);
    job.runMs = now() - runStartedAt;
    const boxed = isolation.mode === 'container';
    if (boxed && r.spawnFailed && !job.stop) return finish(job, { reason: 'setup-failed', exit: null });
    if (boxed && !job.stop && !r.timedOut && boxNeverStarted(job, r)) return boxArgsFailed(job, r);
    const reason = job.stop || (r.timedOut ? 'timeout' : null) || (boxed && (r.code === 125 || r.error) ? 'box-failed' : null);
    if (reason == null && job.shots === true && !r.error && !r.killing) await shotsAfter(job, jobDir, isolation, r.child);
    return finish(job, { reason: job.stop || reason, exit: { code: r.code, signal: r.signal || null } }, r.killing);
  }

  async function shotsAfter(job, jobDir, iso, child) {
    if (!isBox(job)) {
      if (iso.mode !== 'none') return;
      await iso.kill(child, jobDir);
    }
    if (job.stop) return;
    try { keepShots(job, jobDir); } catch (e) {
      job.shotSet = null;
      fs.appendFileSync(outFile(job.id, 'stderr'), `suite-runner: collecting shots failed: ${e.message}\n`);
    }
  }

  function retain() {
    const done = [...jobs.values()].filter((j) => j.state === 'done').sort((a, b) => b.endedAt - a.endedAt);
    done.forEach((job, i) => {
      if (active.has(job.id)) return;
      if (i >= lim.keepCount || now() - job.endedAt > lim.keepMs) {
        jobs.delete(job.id);
        discardStore(job.id);
      }
    });
  }

  function discardStore(id) {
    const from = jobStore(id);
    const gone = path.join(storeDir, `.gone~${crypto.randomBytes(6).toString('hex')}`);
    try { fs.renameSync(from, gone); } catch (e) {
      if (e.code !== 'ENOENT') log(`suite-runner: could not set aside ${from}: ${e.message}`);
      return;
    }
    Promise.resolve().then(() => removeTree(gone)).catch((e) => log(`suite-runner: removing ${gone} failed: ${e.message}`));
  }

  function cacheEntries() {
    const out = [];
    const mirrors = path.join(work, 'mirrors');
    for (const name of (fs.existsSync(mirrors) ? fs.readdirSync(mirrors) : [])) {
      if (name.endsWith('.git')) out.push({ rel: path.join('mirrors', name), paths: [path.join(mirrors, name)] });
    }
    const deps = path.join(work, 'deps');
    for (const repo of (fs.existsSync(deps) ? fs.readdirSync(deps) : [])) {
      for (const name of fs.readdirSync(path.join(deps, repo))) {
        if (name.endsWith('.json') || isGone(name)) continue;
        const entry = path.join(deps, repo, name);
        out.push({ rel: path.join('deps', repo, name), paths: [entry, `${entry}.json`] });
      }
    }
    return out;
  }

  async function pruneBoxImages() {
    if (!box || typeof box.listBoxImages !== 'function') return [];
    if (boxPrunedAt != null && now() - boxPrunedAt < BOX_PRUNE_EVERY_MS) return [];
    boxPrunedAt = now();
    const listed = await box.listBoxImages();
    if (!listed.ok) { log(`suite-runner: box image retention skipped: ${listed.why}`); return []; }
    const at = now();
    const plan = (images) => boxPrunePlan({ images, cache: readJson(cacheFile, {}), jobs: jobs.values(), building, at: now(), idleMs: lim.cacheIdleMs });
    const { stamp, remove } = plan(listed.images);
    const gone = [];
    for (const im of remove) {
      if (anyLive() || active.size) break;
      if (!plan([im]).remove.length) continue;
      const name = im.tags[0] || shortImage(im.id);
      const r = await box.removeImage(im.id);
      if (!r.ok) { log(`suite-runner: box image ${name} not removed: ${r.why}`); continue; }
      log(`suite-runner: removed box image ${name} (${(im.bytes / 1024 ** 3).toFixed(2)} GiB)`);
      forgetBox(im.hash);
      gone.push(im);
    }
    const cache = readJson(cacheFile, {});
    for (const hash of stamp) if (!(boxKey(hash) in cache)) cache[boxKey(hash)] = at;
    const left = new Set(listed.images.filter((im) => !gone.includes(im)).map((im) => im.hash));
    const stale = Object.keys(cache).filter((key) => key.startsWith(BOX_KEY) && !left.has(key.slice(BOX_KEY.length)));
    for (const key of stale) delete cache[key];
    if (stamp.length || stale.length) writeJson(cacheFile, cache);
    return gone.map((im) => im.tags[0] || im.id);
  }

  function evict(p) {
    const gone = goneSibling(p);
    try { fs.renameSync(p, gone); } catch (e) {
      if (e.code === 'ENOENT') return true;
      log(`suite-runner: evicting ${p} failed: ${e.message}`);
      return false;
    }
    sweepGone(gone);
    return true;
  }

  function sweepGone(p) {
    Promise.resolve().then(() => removeTree(p)).catch((e) => log(`suite-runner: removing ${p} failed: ${e.message}`));
  }

  async function maintain() {
    if (recovering || maintenance || anyLive() || active.size) return { ran: false };
    maintenance = (async () => {
      const mirrors = path.join(work, 'mirrors');
      for (const name of (fs.existsSync(mirrors) ? fs.readdirSync(mirrors) : [])) {
        if (anyLive() || active.size) return { ran: false };
        if (name.endsWith('.git')) await snapshot.gcMirror(path.join(mirrors, name));
      }
      if (anyLive() || active.size) return { ran: false };
      const cache = readJson(cacheFile, {});
      const entries = [];
      for (const e of cacheEntries()) {
        let bytes = 0;
        for (const p of e.paths) bytes += await sizeOf(p);
        entries.push({ ...e, usedAt: cache[e.rel] || 0, bytes });
      }
      if (anyLive() || active.size) return { ran: false };
      let total = entries.reduce((n, e) => n + e.bytes, 0);
      const removed = [];
      for (const e of entries.sort((a, b) => a.usedAt - b.usedAt)) {
        if (now() - e.usedAt > lim.cacheIdleMs || total > lim.cacheMaxBytes) {
          let evicted = true;
          for (const p of e.paths) evicted = evict(p) && evicted;
          if (!evicted) continue;
          delete cache[e.rel];
          total -= e.bytes;
          removed.push(e.rel);
        }
      }
      writeJson(cacheFile, cache);
      const images = await pruneBoxImages();
      return { ran: true, removed, images };
    })();
    try { return await maintenance; } finally { maintenance = null; pump(); }
  }

  async function probeBox(want) {
    try { return await (want ? box.probe(want) : box.probe()); } catch (e) { return { state: 'unavailable', why: e.message }; }
  }

  function boxAnswerOf(want, found) {
    if (want && found && BOX_REFUSALS[found.state]) return { state: found.state, why: found.why };
    if (!found || found.state !== 'ready') return { state: 'unavailable', why: (found && found.why) || 'no answer' };
    const e = found.env;
    return { state: 'ready', env: e && e.box && builtIds.has(e.box.imageId) ? withBuilt(e) : e };
  }

  async function boxState(want = null, seen = null) {
    if (!box || (!want && box.labelsOnly)) return null;
    if (boxHold) return { state: 'unavailable', why: `cleanup not confirmed: ${boxHold.why}` };
    const found = await probeBox(want);
    if (seen) seen.arch = dockerArchOf(found && found.state === 'ready' ? found.env && found.env.arch : found && found.arch);
    return boxAnswerOf(want, found);
  }

  function forgetBox(hash) {
    for (const key of [...namedBoxes.keys()]) if (key.startsWith(`${hash}@`)) namedBoxes.delete(key);
    rooms.clear();
  }

  function cachedRead(map, key, read, ttlOf) {
    let entry = map.get(key);
    if (!entry) {
      entry = { at: null, value: null, pending: null };
      map.set(key, entry);
      while (map.size > NAMED_BOX_MAX) map.delete(map.keys().next().value);
    }
    if (!entry.pending && (entry.at == null || now() - entry.at >= ttlOf(entry.value))) {
      const mine = entry;
      mine.pending = read().then((value) => {
        if (map.get(key) === mine) { mine.value = value; mine.at = now(); }
        mine.pending = null;
        return value;
      });
    }
    return entry.at != null ? Promise.resolve(entry.value) : entry.pending;
  }

  const boxTtl = (found) => (found && SETTLED_BOX.has(found.state) ? NAMED_BOX_TTL_MS : NAMED_BOX_RETRY_MS);
  const roomTtl = (room) => (room && room.bytes != null ? NAMED_BOX_TTL_MS : NAMED_BOX_RETRY_MS);
  const cachedRoom = () => cachedRead(rooms, 'room', readRoom, roomTtl);

  async function namedBoxState(want, origin) {
    if (!box) return null;
    if (boxHold) return { state: 'unavailable', why: `cleanup not confirmed: ${boxHold.why}` };
    const known = cachedRead(namedBoxes, `${want.definitionHash}@${want.rev}`, () => probeBox(want), boxTtl).then(async (found) => {
      const b = boxAnswerOf(want, found);
      return b.state === 'no-image' ? buildAnswer(want, origin, b, cachedRoom, found && found.arch) : b;
    });
    let timer = null;
    const late = new Promise((resolve) => {
      timer = timers.setTimeout(() => resolve({
        state: 'probing', definitionHash: want.definitionHash,
        why: `box ${want.definitionHash.slice(0, 12)} not known yet: its docker probe is still running`,
      }), NAMED_BOX_WAIT_MS);
    });
    try { return await Promise.race([known, late]); } finally { timers.clearTimeout(timer); }
  }

  function lanesOffer() {
    return laneMaxMs > 0 ? { lanes: { maxMs: laneMaxMs } } : {};
  }

  async function info(want = null, { origin = null } = {}) {
    const env = await ensureIdentity();
    const named = want && BOX_HASH_RE.test(String(want.definitionHash)) && Number.isInteger(want.rev) && want.rev >= 1
      ? { definitionHash: want.definitionHash, rev: want.rev } : null;
    const boxAnswer = named ? await namedBoxState(named, origin) : await boxState(null);
    const slotsHeld = onDrained ? 'draining' : fenced ? 'fenced' : maintenance ? 'maintenance' : aloneActive() ? 'alone' : null;
    const visible = visibleTo(origin);
    const shown = (job) => (visible(job) ? job.id : null);
    const running = active.size ? [...active.keys()].map((id) => jobs.get(id)).find(visible) : null;
    return {
      ok: true, bootId, env, isolation: isoState, box: boxAnswer,
      shares: held.map(({ name, version }) => ({ name, version })),
      limits: { packMaxBytes: lim.packMaxBytes, chunkMax: lim.chunkMax, queueMax: lim.queueMax, maxTimeoutMs: lim.maxTimeoutMs },
      jobEnv: [...MERGE_ENV_KEYS],
      queue: { running: running ? running.id : null, queued: queue().map(shown) },
      slots: { total: slotTotal, inUse: slotsHeld ? slotTotal : active.size, ...(slotsHeld && active.size < slotTotal ? { held: slotsHeld } : {}) },
      pending: [...jobs.values()].filter((j) => j.state === 'awaiting-pack' || (j.state === 'build' && !active.has(j.id))).length,
      exclusive: exclusiveMode,
      ...lanesOffer(),
    };
  }

  async function boxLine() {
    if (!box) return { state: 'none' };
    if (boxHold) return { state: 'held', why: boxHold.why };
    if (box.labelsOnly) return { state: 'labels-only' };
    const b = await boxState();
    if (b && b.state === 'ready') return { state: 'ready', image: shortImage(b.env && b.env.box && b.env.box.imageId) };
    return { state: 'unavailable', why: (b && b.why) || 'no answer' };
  }

  async function activity() {
    const at = now();
    const all = [...jobs.values()];
    const live = all.filter((j) => j.state === 'setup' || j.state === 'running' || (j.state === 'build' && active.has(j.id))).sort((a, b) => a.startedAt - b.startedAt);
    const uploading = all.filter((j) => j.state === 'awaiting-pack').sort((a, b) => a.queuedAt - b.queuedAt);
    const onBuild = all.filter((j) => j.state === 'build' && !active.has(j.id)).sort((a, b) => a.seq - b.seq);
    const done = all.filter((j) => j.state === 'done').sort((a, b) => b.endedAt - a.endedAt).slice(0, ACTIVITY_RECENT);
    return {
      at,
      slots: { total: slotTotal, inUse: live.length },
      running: live.map(activityRow),
      waiting: [...onBuild, ...queue(), ...uploading].map(activityRow),
      recent: done.map(finishedRow),
      box: await boxLine(),
    };
  }

  async function submit(body, { origin = null } = {}) {
    const bad = validateSubmit(body, lim, laneMaxMs);
    if (bad) return fail(400, bad);
    const existing = jobs.get(body.id);
    if (existing) {
      if (existing.treeHash !== body.treeHash) return fail(409, 'job id already submitted with a different treeHash');
      existing.lastSeen = now();
      return { ok: true, id: existing.id, state: existing.state, position: positionOf(existing), have: existing.have || [] };
    }
    if (fenced) return fail(409, RESTARTING, { code: 'runner-restarting' });
    const boxed = body.isolation === 'container';
    let stamp;
    let build = null;
    if (boxed) {
      const want = body.box ? { definitionHash: body.box.definitionHash, rev: body.box.rev } : null;
      if (!box || (!want && box.labelsOnly)) return fail(409, 'this runner has no box image configured');
      const seen = { arch: null };
      const early = body.arch !== undefined ? await boxState(want, seen) : null;
      const wrongBox = early && archRefusal(body.arch, seen.arch, 'linux');
      if (wrongBox) return wrongBox;
      const text = want && buildBoxes && typeof body.box.definition === 'string' ? body.box.definition : null;
      if (text != null && boxFingerprint(text) !== want.definitionHash) return refuseBuild(body, origin, { why: 'definition text does not match its hash' });
      const cool = text != null ? coolOff.get(want.definitionHash) : null;
      if (cool && now() < cool.until) return refuseBuild(body, origin, cool);
      const b = early || await boxState(want);
      if (text != null && b.state === 'no-image') {
        const joins = building && building.hash === want.definitionHash;
        const refusal = joins ? null : await buildRefusal(want.definitionHash, origin);
        if (refusal) return refuseBuild(body, origin, refusal);
        build = { ...want, definition: text };
        stamp = null;
      } else {
        if (BOX_REFUSALS[b.state]) return fail(409, b.why, { code: BOX_REFUSALS[b.state] });
        if (b.state !== 'ready') return fail(503, `box unavailable: ${b.why}`, want ? { code: 'box-unavailable' } : undefined);
        stamp = b.env;
      }
    } else {
      const wrongHost = archRefusal(body.arch, dockerArchOf(arch), platform);
      if (wrongHost) return wrongHost;
      stamp = await ensureIdentity();
      if (isoState.mode === 'unavailable') return fail(503, `isolation unavailable: ${isoState.why}`);
      if (body.shots === true && isoState.mode !== 'none') return fail(409, `shots need container isolation on a ${isoState.mode}-isolation runner`, { code: 'shots-unsupported' });
    }
    const waiting = [...jobs.values()].filter((j) => j.state === 'awaiting-pack' || j.state === 'queued' || j.state === 'build').length;
    if (waiting >= lim.queueMax) return fail(429, 'queue full');
    if (extended(body) && [...jobs.values()].some((j) => LIVE.has(j.state) && extended(j) && originKey(j.origin) === originKey(origin))) return fail(429, 'lane busy');
    if (fenced) return fail(409, RESTARTING, { code: 'runner-restarting' });
    const job = jobFrom(body, origin, stamp, build);
    jobs.set(job.id, job);
    fs.mkdirSync(jobStore(job.id), { recursive: true });
    fs.writeFileSync(packFile(job.id), '');
    save(job);
    const mirror = snapshot.mirrorPath(work, job.repoKey);
    if (!body.full && await snapshot.mirrorHolds(mirror, [job.snap, job.indexTree, ...Object.values(job.refs)])) {
      if (job.state !== 'awaiting-pack') return { ok: true, id: job.id, state: job.state };
      await keep(job, mirror);
      if (job.state !== 'awaiting-pack') return fail(409, `job is ${job.state}`, { state: job.state });
      return enqueue(job);
    }
    job.have = body.full ? [] : await snapshot.mirrorHave(mirror, (body.candidates || []).map(String));
    save(job);
    return { ok: true, id: job.id, state: job.state, have: job.have };
  }

  function refuseBuild(body, origin, { why, tail = '' }) {
    const job = jobFrom(body, origin, null, null);
    jobs.set(job.id, job);
    fs.mkdirSync(jobStore(job.id), { recursive: true });
    resetOutputs(job);
    writeBuildFailure(job, why, tail);
    finishRecord(job, { reason: 'box-failed', exit: null });
    save(job);
    notify(job.id);
    return { ok: true, id: job.id, state: job.state, position: null };
  }

  function jobFrom(body, origin, stamp, build) {
    const boxed = body.isolation === 'container';
    const ownArgs = boxed && box && typeof box.boxArgs === 'function' ? box.boxArgs() : [];
    const ownCustom = ownArgs.length && typeof box.custom === 'function' ? box.custom() : null;
    return {
      id: body.id, attempt: body.attempt || 1, repoKey: body.repoKey, kind: body.kind, scope: body.scope || null,
      team: body.team || null, ticket: body.ticket || null, seat: body.seat || null,
      snap: body.snap, indexTree: body.indexTree, treeHash: body.treeHash, sha: body.sha,
      branch: body.branch || null, trunk: body.trunk || null, refs: body.refs || {},
      files: body.files || [], flags: body.flags || {}, setup: body.setup || null, env: body.env || {},
      timeoutMs: body.timeoutMs || null, state: 'awaiting-pack', reason: null, exit: null,
      queuedAt: now(), lastSeen: now(), identity: stamp, out: { stdoutBytes: 0, stderrBytes: 0, truncated: false },
      ...(boxed ? { isolation: 'container' } : {}),
      ...(boxed && Array.isArray(body.shares) && body.shares.length ? { shares: body.shares.map(({ share, version }) => ({ share, version })) } : {}),
      ...(typeof origin === 'string' && origin ? { origin: origin.slice(0, 64) } : {}),
      ...(build ? { build } : {}),
      ...(ownArgs.length ? { boxArgs: ownArgs } : {}),
      ...(ownCustom ? { custom: ownCustom } : {}),
      ...(body.exclusive === true ? { exclusive: true } : {}),
      ...(body.shadow === true ? { shadow: true } : {}),
      ...(body.shots === true ? { shots: true } : {}),
      ...(body.lane != null ? { lane: { name: body.lane.name, argv: [...body.lane.argv] } } : {}),
    };
  }

  async function keep(job, mirror) {
    await snapshot.keepRefs(mirror, {
      stamp: now(), id: job.id, snap: job.snap, indexTree: job.indexTree,
      trunkSha: job.trunk && job.refs[job.trunk] ? job.refs[job.trunk] : null,
    });
  }

  async function putPack(id, offset, chunk) {
    const job = jobs.get(id);
    if (!job) return fail(404, 'no such job');
    if (job.state !== 'awaiting-pack') return fail(409, `job is ${job.state}`, { state: job.state });
    job.lastSeen = now();
    const size = fs.statSync(packFile(id)).size;
    if (offset !== size) return fail(409, 'offset is not the current size', { have: size });
    if (chunk.length > lim.chunkMax) return fail(413, 'chunk too large');
    if (size + chunk.length > lim.packMaxBytes) return fail(413, 'pack too large');
    fs.appendFileSync(packFile(id), chunk);
    return { ok: true, size: size + chunk.length };
  }

  async function commit(id, { bytes, sha256 } = {}) {
    const job = jobs.get(id);
    if (!job) return fail(404, 'no such job');
    if (job.state !== 'awaiting-pack') return fail(409, `job is ${job.state}`, { state: job.state });
    job.lastSeen = now();
    const pack = { file: packFile(id), bytes: fs.statSync(packFile(id)).size };
    if (pack.bytes !== bytes) return fail(400, 'pack size mismatch', { have: pack.bytes });
    if (await fileSha256(pack, lim.readChunk) !== sha256) return fail(400, 'pack hash mismatch');
    while (maintenance) await maintenance.catch(() => {});
    const mirror = snapshot.mirrorPath(work, job.repoKey);
    const res = await snapshot.ingestPack(pack, {
      workDir: work, repoKey: job.repoKey, snap: job.snap, indexTree: job.indexTree, refs: job.refs, maxInputSize: lim.packMaxBytes, readChunk: lim.readChunk,
    });
    if (job.state !== 'awaiting-pack') return fail(409, `job is ${job.state}`, { state: job.state });
    if (!res.ok) {
      fs.writeFileSync(packFile(id), '');
      if (res.reason === 'incomplete') return fail(409, 'objects missing after indexing', { incomplete: true });
      return fail(400, `bad pack: ${res.error || res.reason}`);
    }
    await keep(job, mirror);
    if (job.state !== 'awaiting-pack') return fail(409, `job is ${job.state}`, { state: job.state });
    touchCache(path.join('mirrors', `${job.repoKey}.git`));
    forceRemove(packFile(id));
    return enqueue(job);
  }

  function touch(ids) {
    for (const id of ids) {
      const job = jobs.get(id);
      if (job && LIVE.has(job.state)) job.lastSeen = now();
    }
  }

  function visibleTo(origin) {
    const known = typeof origin === 'string' && origin ? origin.slice(0, 64) : null;
    return (job) => !!job && (known == null || job.origin === known);
  }

  function ownJob(id, origin) {
    const job = jobs.get(id);
    return visibleTo(origin)(job) ? job : undefined;
  }

  async function poll(ids, { wait = 0 } = {}, { origin = null } = {}) {
    const list = [...new Set((ids || []).map(String))].filter((id) => ID_RE.test(id));
    const mine = list.filter((id) => ownJob(id, origin));
    touch(mine);
    const before = mine.map((id) => jobs.get(id).state).join(',');
    const settled = list.some((id) => !ownJob(id, origin) || jobs.get(id).state === 'done');
    if (wait > 0 && list.length && !settled) {
      await new Promise((resolve) => {
        const w = { ids: new Set(list) };
        const timer = timers.setTimeout(() => w.wake(), Math.min(wait, lim.waitMax));
        w.wake = () => { timers.clearTimeout(timer); waiters.delete(w); resolve(); };
        waiters.add(w);
        if (mine.map((id) => (jobs.get(id) || {}).state).join(',') !== before) w.wake();
      });
      touch(mine);
    }
    return {
      ok: true, bootId,
      jobs: list.map((id) => (ownJob(id, origin) ? view(jobs.get(id)) : { id, state: 'gone' })),
    };
  }

  async function output(id, { stream = 'stdout', offset = 0, length = lim.peekMax } = {}, { origin = null } = {}) {
    const job = ownJob(id, origin);
    if (!job) return fail(404, 'no such job');
    if (stream !== 'stdout' && stream !== 'stderr') return fail(400, 'bad stream');
    const s = readSlice(id, stream, offset, length, false);
    if (!s) return { ok: true, total: 0, offset: 0, text: '' };
    return { ok: true, total: s.total, offset: s.offset, text: s.text };
  }

  async function shot(id, { i, offset = 0, length = SHOT_CHUNK_MAX } = {}, { origin = null } = {}) {
    const job = ownJob(id, origin);
    if (!job) return fail(404, 'no such job');
    if (job.shots !== true) return fail(400, 'job asked for no shots');
    if (job.state !== 'done' || !job.shotSet) return fail(409, `job is ${job.state}`, { state: job.state });
    if (job.shotSet.state === 'expired') return fail(410, 'expired');
    const file = job.shotSet.files[i];
    if (!Number.isInteger(i) || !file) return fail(400, 'bad index');
    if (!Number.isInteger(offset) || offset < 0 || offset > file.bytes) return fail(400, 'bad offset');
    const want = Number.isInteger(length) && length >= 0 ? length : SHOT_CHUNK_MAX;
    let data;
    try { data = readShot(path.join(jobStore(id), 'shots', String(i)), file.bytes, offset, want); } catch (e) {
      return fail(e.code === 'ENOENT' ? 410 : 500, e.code === 'ENOENT' ? 'expired' : e.message);
    }
    return { ok: true, i, total: file.bytes, offset, data: data.toString('base64') };
  }

  function readSlice(id, stream, offset, length, tail) {
    let total = 0;
    try { total = fs.statSync(outFile(id, stream)).size; } catch { return null; }
    const cap = Math.max(0, Math.min(Number(length) || 0, lim.peekMax));
    const start = tail ? Math.max(0, total - cap) : Math.max(0, Math.min(Number(offset) || 0, total));
    const len = Math.min(cap, total - start);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(outFile(id, stream), 'r');
    try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
    const { skip, end, text } = utf8Slice(buf);
    return { total, offset: start + skip, next: start + end, text };
  }

  async function readOutput(id, { stream = 'stdout', offset = null, length = lim.peekMax } = {}) {
    const job = jobs.get(id);
    if (!job) return fail(404, 'no such job');
    if (stream !== 'stdout' && stream !== 'stderr') return fail(400, 'bad stream');
    const s = readSlice(id, stream, offset, length, offset == null);
    const head = {
      ok: true, id, stream, phase: PHASES[job.state] || 'done', live: LIVE.has(job.state), at: now(),
      queuedAt: job.queuedAt, startedAt: job.startedAt != null ? job.startedAt : null,
      endedAt: job.endedAt != null ? job.endedAt : null, lastOutputAt: lastOutputOf(id),
    };
    if (!s) return { ...head, expired: job.state === 'done' && job.startedAt != null, total: 0, offset: 0, next: 0, text: '' };
    return { ...head, expired: false, ...s };
  }

  async function stop(id, reason) {
    const job = jobs.get(id);
    if (!job || job.state === 'done') return;
    if (job.state === 'awaiting-pack' || job.state === 'queued' || (job.state === 'build' && !active.has(id))) {
      await finish(job, { reason, exit: null });
      forceRemove(packFile(id));
      return;
    }
    job.stop = reason;
    const live = running.get(id);
    if (live && live.job === job) {
      live.state.stopped = reason;
      killRunning(live.state, live.child, live.jobDir, job, live.kill);
    }
  }

  async function cancel(id, { origin = null } = {}) {
    if (ownJob(String(id), origin)) await stop(String(id), 'cancelled');
    return { ok: true };
  }

  async function tick() {
    for (const job of [...jobs.values()]) {
      if (LIVE.has(job.state) && !job.stop && now() - job.lastSeen > lim.leaseMs) {
        log(`suite-runner: job ${job.id} lease expired`);
        await stop(job.id, 'lease-expired');
      }
    }
    retain();
    if (boxHold && !recovering) await releaseHold();
    if (buildHold && !building && !recovering) await sweepBuild();
    if (!anyLive()) return maintain();
    pump();
    return { ran: false };
  }

  function start() {
    if (!interval) {
      interval = timers.setInterval(() => { tick().catch((e) => log(`suite-runner: tick failed: ${e.message}`)); }, lim.tickMs);
      if (interval && interval.unref) interval.unref();
    }
    pump();
  }

  function drain(done) {
    if (typeof done !== 'function') {
      onDrained = null;
      pump();
      return active.size;
    }
    if (closed || !active.size) return 0;
    onDrained = done;
    return active.size;
  }

  function fence(on) {
    fenced = !!on;
    changed();
    return fenced;
  }

  function close() {
    closed = true;
    if (interval) timers.clearInterval(interval);
    interval = null;
    if (activityTimer) timers.clearTimeout(activityTimer);
    activityTimer = null;
    for (const w of [...waiters]) w.wake();
  }

  recover().then(reconcile).catch((e) => log(`suite-runner: reconcile failed: ${e.message}`)).then(() => { recovering = false; if (pumpAfterRecovery) pump(); });

  return { info, activity, submit, putPack, commit, poll, output, shot, readOutput, cancel, tick, start, close, drain, fence, busy: anyLive, activeCount: () => active.size, slotTotal: () => slotTotal, lanes: () => lanesOffer().lanes || null, boxCustom: () => (box && typeof box.custom === 'function' ? box.custom() : null) };
}

module.exports = {
  createSuiteRunner, noneIsolation, resolveFs, userIsolation, envIdentity, jobPaths, statePaths, jobPath, jobLang, DEFAULT_LIMITS, BOX_DEFINITION_MAX,
  BUILD_TIMEOUT_MS, BUILD_COOL_OFF_MS, BUILDS_PER_DAY, BUILD_DISK_FLOOR, boxPrunePlan, MAX_SLOTS, laneRefusal, LANE_ARGV_MAX,
};
