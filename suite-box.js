'use strict';

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const { resolveFs } = require('./resolve-fs');
const { baseArgOf } = require('./team-box');
const { boxArgsRefusal, boxCustom } = require('./box-args');

const fs = resolveFs();

const IMAGE_RE = /^sha256:[0-9a-f]{64}$/;
const MOUNT_REL_RE = /^[A-Za-z0-9._@+/-]+$/;
const SHARE_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const BOX_TREE = '/job/tree';
const DEADMAN = 'mkdir -p "$HOME"; exec 3<&0; "$@" </dev/null & pid=$!; { cat <&3 >/dev/null; kill -KILL $$; } & wait $pid; exit $?';
const BOX_ENV = {
  HOME: '/tmp/home',
  TMPDIR: '/tmp',
  GIT_CEILING_DIRECTORIES: '/job',
  LANG: 'C.UTF-8',
  TZ: 'UTC',
  USER: 'box',
  LOGNAME: 'box',
  SHELL: '/bin/sh',
};
const PROBE_MS = 5000;
const PROBE_TTL_MS = 30000;
const CLEAR_MS = 10000;
const CLEAR_ROUNDS = 3;
const CLEAR_WAIT_MS = 30000;
const CLEAR_PAUSE_MS = 250;
const CLEAR_PAUSE_MAX_MS = 2000;
const BOX_LABEL = 'clodex.box';
const BUILD_LABEL = 'clodex.box.build';
const BUILD_TOKEN_RE = /^[0-9a-f]{16,64}$/;
const BOX_HASH_RE = /^[0-9a-f]{64}$/;
const JOB_LABEL = 'clodex.suite.job';
const DOCKER_ARCH = { aarch64: 'arm64', x86_64: 'amd64' };
const ARCH_SPELLINGS = { arm64: 'arm64', aarch64: 'arm64', amd64: 'amd64', x64: 'amd64', x86_64: 'amd64' };
const ARCH_REQUIREMENTS = ['any', 'arm64', 'amd64'];

function dockerArchOf(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ARCH_SPELLINGS, value) ? ARCH_SPELLINGS[value] : null;
}

const DEFAULT_TIMERS = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };

function createDocker({ spawn = childProcess.spawn, timeoutMs = CLEAR_MS, timers = DEFAULT_TIMERS } = {}) {
  function call(args, { timeoutMs: ms = timeoutMs } = {}) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        resolve({ ok: false, code: null, stdout: '', stderr: '', notFound: e.code === 'ENOENT', timedOut: false, error: e.message });
        return;
      }
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      if (child.stdout) child.stdout.on('data', (d) => { stdout += d; });
      if (child.stderr) child.stderr.on('data', (d) => { stderr += d; });
      const settle = (r) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        resolve({ stdout, stderr, timedOut, ...r });
      };
      const timer = timers.setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGKILL'); } catch {}
        settle({ ok: false, code: null, notFound: false, error: `docker ${args[0]} timed out after ${ms} ms` });
      }, ms);
      child.on('error', (e) => settle({ ok: false, code: null, notFound: e.code === 'ENOENT', error: e.message }));
      child.on('close', (code) => settle({ ok: code === 0, code, notFound: false, error: code === 0 ? null : `docker ${args[0]} exited ${code}` }));
    });
  }
  return { call };
}

function firstLine(s) {
  return String(s || '').trim().split('\n')[0];
}

function callError(r) {
  return firstLine(r.stderr) || r.error || 'no answer';
}

function removeTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) {
    try { fs.chmodSync(p, 0o700); } catch {}
    for (const name of fs.readdirSync(p)) removeTree(path.join(p, name));
  }
  fs.rmSync(p, { recursive: true, force: true });
}

async function openDirs(p) {
  try { await fs.promises.chmod(p, 0o700); } catch {}
  for (const d of await fs.promises.readdir(p, { withFileTypes: true })) {
    if (d.isDirectory()) await openDirs(path.join(p, d.name));
  }
}

async function removeTreeAsync(p) {
  let st;
  try { st = await fs.promises.lstat(p); } catch { return; }
  if (st.isDirectory()) await openDirs(p);
  await fs.promises.rm(p, { recursive: true, force: true });
}

function setupPathIn(root, rel, io = fs) {
  const refuse = (why) => { throw new Error(`setup path ${JSON.stringify(rel)} refused: ${why}`); };
  if (typeof rel !== 'string' || path.isAbsolute(rel)) refuse('not a relative path');
  const parts = String(rel).split('/').filter((s) => s !== '' && s !== '.');
  if (parts.includes('..')) refuse('has a .. part');
  if (parts.length === 0) refuse('names the tree itself');
  let p = root;
  for (const part of parts) {
    p = path.join(p, part);
    let st;
    try { st = io.lstatSync(p); } catch { break; }
    if (st.isSymbolicLink()) refuse(`${JSON.stringify(path.relative(root, p))} is a symbolic link`);
  }
  const full = path.join(root, ...parts);
  const inside = path.relative(root, full);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) refuse('leaves the job tree');
  return full;
}

function makeReadOnly(p) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) for (const name of fs.readdirSync(p)) makeReadOnly(path.join(p, name));
  fs.chmodSync(p, (st.mode & 0o555) | 0o444 | (st.isDirectory() ? 0o111 : 0));
}

function runnerKeyOf(stateDir) {
  return crypto.createHash('sha256').update(String(stateDir)).digest('hex').slice(0, 12);
}

function boxPlatform(identity) {
  return `linux/${identity.arch === 'x64' ? 'amd64' : identity.arch}`;
}

function runArgv({ image, runnerKey, n, uid, gid, jobDir, job, argv, env, shares = [], boxArgs = [] }) {
  const ownWhy = boxArgsRefusal(boxArgs);
  if (ownWhy) throw new Error(ownWhy);
  const shareMounts = [];
  for (const s of shares) {
    if (!SHARE_NAME_RE.test(s.name) || String(s.src).includes(',')) throw new Error(`share not mountable: ${JSON.stringify(s.name)}`);
    shareMounts.push('--mount', `type=bind,src=${s.src},dst=${BOX_TREE}/.shares/${s.name},readonly`);
  }
  const rels = (job.setup && job.depsEntry) ? job.setup.paths : [];
  const mounts = [];
  for (const rel of rels) {
    if (!MOUNT_REL_RE.test(rel)) throw new Error(`setup path not mountable: ${JSON.stringify(rel)}`);
    const src = setupPathIn(job.depsEntry, rel);
    setupPathIn(path.join(jobDir, 'tree'), rel);
    if (fs.existsSync(src)) mounts.push('--mount', `type=bind,src=${src},dst=${BOX_TREE}/${rel},readonly`);
  }
  const envArgs = [];
  for (const k of Object.keys(BOX_ENV)) envArgs.push('-e', `${k}=${BOX_ENV[k]}`);
  for (const [k, v] of Object.entries(env || {})) if (!(k in BOX_ENV)) envArgs.push('-e', `${k}=${v}`);
  return [
    'docker', 'run', '-i', '--rm',
    '--name', `clodex-suite-${runnerKey}-${path.basename(jobDir)}-${n}`,
    '--label', 'clodex.suite=1', '--label', `clodex.suite.runner=${runnerKey}`, '--label', `clodex.suite.job=${job.id}`,
    '--platform', boxPlatform(job.identity), '--pull', 'never', '--init', '--log-driver', 'none',
    '--entrypoint', '/bin/sh', '--workdir', BOX_TREE, '--user', `${uid}:${gid}`,
    '--network', 'bridge', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '4096', '--shm-size', '1g',
    '--mount', `type=bind,src=${path.join(jobDir, 'tree')},dst=${BOX_TREE}`,
    ...(job.shots === true ? ['--mount', `type=bind,src=${path.join(jobDir, 'shots')},dst=/job/shots`] : []),
    ...shareMounts,
    ...mounts,
    ...envArgs,
    ...boxArgs,
    image,
    '-c', DEADMAN,
    'sh', ...argv,
  ];
}

function buildArgv({ definition, definitionHash, token, iidFile, version }) {
  if (!BOX_HASH_RE.test(String(definitionHash))) throw new Error('bad definition hash');
  if (!BUILD_TOKEN_RE.test(String(token))) throw new Error('bad build token');
  if (!path.isAbsolute(String(iidFile))) throw new Error('the iidfile path must be absolute');
  const base = baseArgOf(definition, version);
  return [
    'docker', 'build',
    '-t', `clodex-box:${definitionHash.slice(0, 12)}`,
    '--label', `${BOX_LABEL}=${definitionHash}`,
    '--label', `${BUILD_LABEL}=${token}`,
    ...(base ? ['--build-arg', base] : []),
    '--iidfile', iidFile,
    '-',
  ];
}

function listProcs() {
  return new Promise((resolve, reject) => {
    childProcess.execFile('ps', ['-A', '-ww', '-o', 'pid=,args='], { maxBuffer: 16 * 1024 * 1024 }, (e, out) => {
      if (e) { reject(e); return; }
      resolve(String(out).split('\n').map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: Number(m[1]), command: m[2] })));
    });
  });
}

function boxIdentity({ imageId, arch, cpus, definitionHash = null, rev = null, env = process.env, platform = process.platform, hostArch = process.arch, custom = null }) {
  const boxArch = arch === 'amd64' ? 'x64' : arch;
  let clodex = null;
  try { clodex = require('./package.json').version; } catch {}
  return {
    runner: env.CLODEX_NODE_NAME || os.hostname(),
    clodex,
    imageVersion: null,
    imageRev: null,
    imageDigest: null,
    platform: 'linux',
    arch: boxArch,
    osRelease: null,
    node: null,
    git: null,
    cpus,
    tz: 'UTC',
    lang: 'C.UTF-8',
    isolation: 'container',
    box: { imageId, definitionHash, rev, ...(custom ? { custom } : {}) },
    host: { platform, arch: hostArch },
    envKey: boxEnvKey(imageId, boxArch, cpus, custom),
  };
}

function boxEnvKey(imageId, boxArch, cpus, custom) {
  return crypto.createHash('sha256').update(JSON.stringify(['container', imageId, 'linux', boxArch, cpus, 'UTC', 'C.UTF-8', ...(custom ? [custom.fingerprint] : [])])).digest('hex').slice(0, 12);
}

function restamp(env, custom) {
  if (!env || !env.box) return env;
  const box = { ...env.box };
  delete box.custom;
  return { ...env, box: { ...box, ...(custom ? { custom: { ...custom } } : {}) }, envKey: boxEnvKey(env.box.imageId, env.arch, env.cpus, custom) };
}

function boxIsolation({
  image, work, stateDir, docker = createDocker(), kill = process.kill.bind(process),
  uid = process.getuid(), gid = process.getgid(), now = Date.now, env = process.env,
  platform = process.platform, arch = process.arch, timers = DEFAULT_TIMERS,
  procs = listProcs, statfs = (dir) => fs.statfsSync(dir), version = require('./package.json').version,
  boxArgs = [], boxArgsLabel = null,
}) {
  const runnerKey = runnerKeyOf(stateDir);
  const ownWhy = boxArgsRefusal(boxArgs);
  if (ownWhy) throw new Error(`the test runner box options are invalid: ${ownWhy}`);
  const ownArgs = [...boxArgs];
  const custom = boxCustom(ownArgs, boxArgsLabel);
  let counter = 0;
  let cached = null;

  function listArgs(label, keep) {
    if (!keep.length) return ['ps', '-aq', '--filter', `label=${label}`];
    return ['ps', '-a', '--filter', `label=${label}`, '--format', `{{.ID}} {{.Label "${JOB_LABEL}"}}`];
  }

  function listed(stdout, keep) {
    const rows = String(stdout).split('\n').map((s) => s.trim()).filter(Boolean);
    if (!keep.length) return rows;
    return rows.map((row) => row.split(/\s+/)).filter(([, job]) => !keep.includes(job)).map(([id]) => id);
  }

  async function clear(label, keep = []) {
    const deadline = now() + CLEAR_WAIT_MS;
    let last = '';
    let strikes = 0;
    let pause = CLEAR_PAUSE_MS;
    for (;;) {
      const r = await docker.call(listArgs(label, keep), { timeoutMs: CLEAR_MS });
      if (!r.ok) {
        last = `docker ps failed: ${callError(r)}`;
        if (++strikes >= CLEAR_ROUNDS) break;
        continue;
      }
      const ids = listed(r.stdout, keep);
      if (!ids.length) return;
      last = ids.join(' ');
      await docker.call(['rm', '-f', ...ids], { timeoutMs: CLEAR_MS });
      const left = deadline - now();
      if (left <= 0) break;
      await new Promise((resolve) => timers.setTimeout(resolve, Math.min(pause, left)));
      pause = Math.min(pause * 2, CLEAR_PAUSE_MAX_MS);
    }
    throw new Error(`box cleanup not confirmed: ${last}`);
  }

  function hostWhy() {
    if (uid === 0) return 'the suite runner must not run as uid 0';
    if (String(work).includes(',')) return `the work root contains a comma: ${work}`;
    return null;
  }

  async function daemon() {
    const d = await docker.call(['info', '--format', '{{.ServerVersion}} {{.OSType}} {{.Architecture}} {{.NCPU}}'], { timeoutMs: PROBE_MS });
    if (d.notFound) return { why: 'docker not found on PATH' };
    if (!d.ok) return { why: `docker daemon not reachable: ${callError(d)}` };
    const [, daemonOs, daemonArch, ncpu] = String(d.stdout).trim().split(/\s+/);
    return { os: daemonOs, arch: DOCKER_ARCH[daemonArch] || daemonArch, cpus: Number(ncpu) };
  }

  async function look() {
    if (!IMAGE_RE.test(String(image))) return { state: 'unavailable', why: 'CLODEX_SUITE_BOX_IMAGE must be an image id (sha256:…), not a tag' };
    const host = hostWhy();
    if (host) return { state: 'unavailable', why: host };
    const id12 = image.slice('sha256:'.length, 'sha256:'.length + 12);
    const d = await daemon();
    if (d.why) return { state: 'unavailable', why: d.why };
    const i = await docker.call(['image', 'inspect', '--format', '{{.Id}} {{.Os}} {{.Architecture}}', image], { timeoutMs: PROBE_MS });
    const [imageId, imageOs, imageArch] = i.ok ? String(i.stdout).trim().split(/\s+/) : [];
    if (!i.ok || imageId !== image) return { state: 'unavailable', why: `image ${id12} is not present on this runner` };
    if (d.os !== 'linux') return { state: 'unavailable', why: `docker daemon OS is ${d.os}, not linux` };
    if (imageOs !== 'linux' || imageArch !== d.arch) return { state: 'unavailable', why: `image ${id12} is ${imageOs}/${imageArch}, the daemon is linux/${d.arch}` };
    return { state: 'ready', env: boxIdentity({ imageId: image, arch: imageArch, cpus: d.cpus, env, platform, hostArch: arch, custom }) };
  }

  async function lookNamed({ definitionHash, rev = null }) {
    const hash12 = String(definitionHash).slice(0, 12);
    const host = hostWhy();
    if (host) return { state: 'unavailable', why: host };
    const d = await daemon();
    if (d.why) return { state: 'unavailable', why: d.why };
    if (d.os !== 'linux') return { state: 'unavailable', why: `docker daemon OS is ${d.os}, not linux` };
    const ls = await docker.call(['image', 'ls', '-a', '-q', '--no-trunc', '--filter', `label=${BOX_LABEL}=${definitionHash}`], { timeoutMs: PROBE_MS });
    if (!ls.ok) return { state: 'unavailable', why: `docker image ls failed: ${callError(ls)}` };
    const ids = [...new Set(String(ls.stdout).split('\n').map((s) => s.trim()).filter((s) => IMAGE_RE.test(s)))];
    if (!ids.length) return { state: 'no-image', why: `no image for box ${hash12} on this runner`, arch: d.arch };
    const i = await docker.call(['image', 'inspect', ...ids], { timeoutMs: PROBE_MS });
    if (!i.ok) return { state: 'unavailable', why: `docker image inspect failed: ${callError(i)}` };
    let rows;
    try { rows = JSON.parse(String(i.stdout)); } catch { rows = null; }
    if (!Array.isArray(rows)) return { state: 'unavailable', why: 'docker image inspect answered no JSON list' };
    const fit = new Set();
    const parents = new Set();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      if (ids.includes(row.Id) && row.Os === 'linux' && row.Architecture === d.arch) fit.add(row.Id);
      if (typeof row.Parent === 'string' && row.Parent) parents.add(row.Parent);
    }
    for (const id of parents) fit.delete(id);
    if (!fit.size) return { state: 'no-image', why: `no image for box ${hash12} on this runner for linux/${d.arch}`, arch: d.arch };
    if (fit.size > 1) return { state: 'ambiguous', why: `more than one image carries box ${hash12} on this runner: ${[...fit].join(', ')}` };
    return { state: 'ready', env: boxIdentity({ imageId: [...fit][0], arch: d.arch, cpus: d.cpus, definitionHash, rev, env, platform, hostArch: arch, custom }) };
  }

  async function confirmNoClient(token, pid) {
    if (pid > 0) { try { kill(-pid, 'SIGKILL'); } catch {} }
    const mark = `${BUILD_LABEL}=${token}`;
    const deadline = now() + CLEAR_WAIT_MS;
    let pause = CLEAR_PAUSE_MS;
    for (;;) {
      let rows;
      try { rows = await procs(); } catch (e) { throw new Error(`build cleanup not confirmed: the process list failed: ${e.message}`); }
      const live = rows.filter((r) => String(r.command).includes(mark)).map((r) => r.pid);
      if (!live.length) return;
      for (const p of live) { try { kill(p, 'SIGKILL'); } catch {} }
      const left = deadline - now();
      if (left <= 0) throw new Error(`build cleanup not confirmed: the build client is still running (pid ${live.join(' ')})`);
      await new Promise((resolve) => timers.setTimeout(resolve, Math.min(pause, left)));
      pause = Math.min(pause * 2, CLEAR_PAUSE_MAX_MS);
    }
  }

  async function removeBuiltImages(token) {
    let last = '';
    for (let round = 0; round < CLEAR_ROUNDS; round += 1) {
      const ls = await docker.call(['image', 'ls', '-a', '-q', '--no-trunc', '--filter', `label=${BUILD_LABEL}=${token}`], { timeoutMs: PROBE_MS });
      if (!ls.ok) { last = `docker image ls failed: ${callError(ls)}`; continue; }
      const ids = [...new Set(String(ls.stdout).split('\n').map((s) => s.trim()).filter(Boolean))];
      if (!ids.length) return;
      last = ids.join(' ');
      await docker.call(['image', 'rm', '-f', ...ids], { timeoutMs: CLEAR_MS });
    }
    throw new Error(`build cleanup not confirmed: images remain: ${last}`);
  }

  async function endBuild({ token, pid = null }) {
    if (!BUILD_TOKEN_RE.test(String(token))) throw new Error('build cleanup not confirmed: bad build token');
    await confirmNoClient(token, pid);
    await clear(`${BUILD_LABEL}=${token}`);
    await removeBuiltImages(token);
  }

  async function listBoxImages() {
    const ls = await docker.call(['image', 'ls', '-a', '-q', '--no-trunc', '--filter', `label=${BOX_LABEL}`], { timeoutMs: PROBE_MS });
    if (!ls.ok) return { ok: false, why: `docker image ls failed: ${callError(ls)}` };
    const ids = [...new Set(String(ls.stdout).split('\n').map((s) => s.trim()).filter((s) => IMAGE_RE.test(s)))];
    if (!ids.length) return { ok: true, images: [] };
    const i = await docker.call(['image', 'inspect', ...ids], { timeoutMs: PROBE_MS });
    if (!i.ok) return { ok: false, why: `docker image inspect failed: ${callError(i)}` };
    let rows;
    try { rows = JSON.parse(String(i.stdout)); } catch { rows = null; }
    if (!Array.isArray(rows)) return { ok: false, why: 'docker image inspect answered no JSON list' };
    const images = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || !ids.includes(row.Id)) continue;
      const hash = row.Config && row.Config.Labels ? row.Config.Labels[BOX_LABEL] : null;
      if (!BOX_HASH_RE.test(String(hash))) continue;
      images.push({ id: row.Id, hash, tags: Array.isArray(row.RepoTags) ? row.RepoTags : [], bytes: Number(row.Size) || 0 });
    }
    return { ok: true, images };
  }

  async function removeImage(id) {
    if (!IMAGE_RE.test(String(id))) return { ok: false, why: 'bad image id' };
    const r = await docker.call(['image', 'rm', id], { timeoutMs: CLEAR_MS });
    return r.ok ? { ok: true } : { ok: false, why: callError(r) };
  }

  async function freeBytes() {
    const d = await docker.call(['info', '--format', '{{.DockerRootDir}}'], { timeoutMs: PROBE_MS });
    const dataRoot = d.ok ? firstLine(d.stdout) : '';
    for (const [where, dir] of [['Docker data root', dataRoot], ['work root', work]]) {
      if (!dir || !path.isAbsolute(dir)) continue;
      try {
        const s = statfs(dir);
        return { bytes: Number(s.bavail) * Number(s.bsize), where: `${where} ${dir}` };
      } catch {}
    }
    return { bytes: null, where: null };
  }

  return {
    mode: 'container',
    user: 'box',
    node: 'node',
    detach: true,
    runnerKey,
    labelsOnly: !image,
    boxArgs: () => [...ownArgs],
    custom: () => (custom ? { ...custom } : null),
    clear,
    async probe(want = null) {
      if (want) return lookNamed(want);
      if (cached && now() - cached.at < PROBE_TTL_MS) return cached.answer;
      const answer = await look();
      cached = { at: now(), answer };
      return answer;
    },
    sweep: (keep = []) => clear(`clodex.suite.runner=${runnerKey}`, keep),
    buildArgv: (o) => buildArgv({ version, ...o }),
    killBuild(child) {
      if (child && child.pid > 0) { try { kill(-child.pid, 'SIGKILL'); } catch {} }
    },
    endBuild,
    listBoxImages,
    removeImage,
    freeBytes,
    env() { return { ...BOX_ENV }; },
    async prepare() {},
    spawn({ jobDir, argv, env: jobEnv, spawn, job, shares = [] }) {
      counter += 1;
      const stamped = job.identity && job.identity.box ? job.identity.box.imageId : null;
      const full = runArgv({ image: stamped || image, runnerKey, n: counter, uid, gid, jobDir, job, argv, env: jobEnv, shares, boxArgs: Array.isArray(job.boxArgs) ? job.boxArgs : [] });
      return spawn(full[0], full.slice(1), { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    },
    async kill(child, jobDir, job) {
      if (child && child.pid > 0) { try { kill(-child.pid, 'SIGKILL'); } catch {} }
      await clear(`clodex.suite.job=${job.id}`);
    },
    attach(deps, tree, rels) {
      const pairs = rels.map((rel) => [setupPathIn(deps.entry, rel), setupPathIn(tree, rel)]);
      for (const [from, at] of pairs) {
        if (!fs.existsSync(from)) continue;
        removeTree(at);
        fs.mkdirSync(at, { recursive: true });
      }
    },
    async seal(jobDir, entry, rels) {
      const tree = path.join(jobDir, 'tree');
      const pairs = rels.map((rel) => [setupPathIn(tree, rel), setupPathIn(entry, rel)]);
      for (const [from, to] of pairs) {
        if (!fs.existsSync(from)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
        makeReadOnly(to);
        fs.mkdirSync(from);
      }
    },
    async reap(jobDir, entry, job) {
      await clear(`clodex.suite.job=${job.id}`);
      try { await removeTreeAsync(jobDir); } catch (e) {
        throw Object.assign(new Error(`removing ${jobDir} failed: ${e.message}`), { removal: true });
      }
    },
  };
}

module.exports = { createDocker, boxIsolation, runArgv, buildArgv, boxIdentity, restamp, runnerKeyOf, listProcs, dockerArchOf, setupPathIn, BOX_ENV, BOX_TREE, DEADMAN, BUILD_LABEL, ARCH_SPELLINGS, ARCH_REQUIREMENTS };
