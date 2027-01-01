// transport.js — how bytes reach the wire. Three context kinds, one mechanism.
//
//   direct  — a `url`; speak fetch straight at it, nothing to open/close.
//   tunnel  — an argv array with a `{port}` placeholder; substitute a free
//             local port, spawn the child DIRECTLY (never a shell), wait for
//             the port to accept, hand back http://127.0.0.1:<port>, and on
//             close kill the child's PROCESS GROUP (detached spawn + kill(-pid)
//             — cloud CLIs fork helpers a plain child-kill would orphan).
//   ssh     — a built-in argv around the system `ssh` binary; its local end is
//             a private socket file unless the caller pins a local port.
//
// Standalone by construction: node:* only, never require()s an app file.
// peer-tunnel.js is the pattern reference, not a dependency.
'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const { CliError, EXIT, refuseHyphenValue } = require('./errors');
// The shared dial (t42/L1) — the spawn, the stderr accumulator, the ENOENT
// sentence and the process-group kill this file, peer-tunnel.js and web-tunnel.js
// each carried their own copy of. Everything ABOVE the dial (the bounded wait,
// the CONNECT errors, the SSM post-mortem) stays here: that is supervision, and
// it is the part that genuinely differs between the CLI and the GUI.
const { spawnDial } = require('./dial');
const { validSocketPath, MAX_SOCKET_PATH } = require('./socket-path');
const { pinFile } = require('./pin-file');
const { settingsArgv, parseEffective, revokedBlob, pinnedArgv, checkPinnedCall } = require('./ssh-pin');

const execFileP = promisify(execFile);

const DEFAULT_REMOTE_PORT = 7900;
const WAIT_PORT_MS = 10000;     // bounded wait for the tunnel's local port
const WAIT_POLL_MS = 150;
const REAP_WAIT_MS = 2000;
const REAP_POLL_MS = 10;
const PINNED_RUN_MS = 30000;
const PINNED_RUN_MAX_BYTES = 64 * 1024;
const OTHER_TRANSPORTS = ['url', 'tunnel', 'ssm', 'kubectl', 'gcloud', 'az'];
const LOCAL_SOCKET_DIR = 'cx-';
const LOCAL_SOCKET_NAME = 'w.sock';
const SOCKET_NEEDS_SSH = "this node's web page is on a socket file: reachable only through an ssh context";

// ssh argv template — the same key-auth, fail-loud, keepalive posture every
// other ssh invocation in this repo uses (dial.js's SSH_BASE_ARGS, ssh-run.js's
// SSH_ARGS, deploy.js's SSH_DEPLOY_ARGS). {port} is the placeholder the tunnel
// machinery substitutes; BatchMode keeps us from ever blocking on an interactive
// prompt (the CLI can't answer one).
//
// ServerAlive* is the part this template LACKED until t43, while its comment
// claimed to mirror peer-tunnel.js — it mirrored everything except the one
// option that detects a dead far end, which is the option a reader checking for
// exactly this would have come here to find. Without it, an ssh tunnel whose
// remote end dies without closing TCP has nothing probing it: the child stays
// alive, the forward reads as open, and it carries nothing. That is the same
// half-open shape as the SSE bug in t41, one layer down, and it survived for the
// same reason — each side got fixed separately.
//
// Interval 15s with CountMax 2 means a dead peer is noticed in ~30s and ssh
// exits, which is what turns a silent dead forward into an honest failure the
// caller can see. These probes are ssh's own protocol-level keepalive, not TCP
// SO_KEEPALIVE: they require a real response from the remote sshd, so they
// cannot be satisfied by a link that merely still routes packets.
function sshArgv(sshHost, remote, localSocket = null) {
  const toSocket = remote !== null && typeof remote === 'object';
  if (toSocket && !validSocketPath(remote.socket)) throw new CliError(EXIT.USAGE, 'invalid remote socket path');
  const end = toSocket ? remote.socket : `127.0.0.1:${remote}`;
  return [
    'ssh', '-N',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-o', 'ConnectTimeout=10',
    '-L', `${localSocket === null ? '127.0.0.1:{port}' : localSocket}:${end}`,
    sshHost,
  ];
}

// ── cloud transport templates ────────────────────────────────────────────────
//
// Each is a PURE {port}-tunnel argv over the SAME mechanism as sshArgv — we
// shell out to the operator's own vendor CLI (aws/kubectl/gcloud/az), never a
// vendor SDK, never a shell. `{port}` is the local end the tunnel machinery
// substitutes; the remote end is the wire port baked into each template. Data,
// not code (the whole point of typed kinds): safe to import/share.

// AWS SSM port-forward. The --parameters payload is real JSON built with
// JSON.stringify (never string-pasted) so a value can't break the quoting; the
// local end stays the literal `{port}` token for the tunnel machinery.
function ssmArgv({ target, region, profile } = {}, remotePort) {
  const params = JSON.stringify({ portNumber: [String(remotePort)], localPortNumber: ['{port}'] });
  return [
    'aws',
    ...(profile ? ['--profile', profile] : []),
    ...(region ? ['--region', region] : []),
    'ssm', 'start-session',
    '--target', target,
    '--document-name', 'AWS-StartPortForwardingSession',
    '--parameters', params,
  ];
}

// kubectl port-forward to a pod/svc. --context avoids relying on the operator's
// current-context; -n scopes the namespace. `{port}:<remote>` is the mapping.
function kubectlArgv({ target, namespace, context } = {}, remotePort) {
  return [
    'kubectl',
    ...(context ? ['--context', context] : []),
    ...(namespace ? ['-n', namespace] : []),
    'port-forward', target, `{port}:${remotePort}`,
  ];
}

// GCP IAP tunnel to a Compute instance. start-iap-tunnel takes the remote port
// as a positional; --local-host-port carries the {port} local end.
function gcloudArgv({ instance, zone, project } = {}, remotePort) {
  return [
    'gcloud', 'compute', 'start-iap-tunnel', instance, String(remotePort),
    '--local-host-port=localhost:{port}',
    ...(zone ? ['--zone', zone] : []),
    ...(project ? ['--project', project] : []),
  ];
}

// Azure Bastion tunnel to a VM by resource id. --port is the {port} local end.
function azArgv({ bastion, resourceGroup, target } = {}, remotePort) {
  return [
    'az', 'network', 'bastion', 'tunnel',
    '--name', bastion,
    '--resource-group', resourceGroup,
    '--target-resource-id', target,
    '--resource-port', String(remotePort),
    '--port', '{port}',
  ];
}

// Parse `CLUSTER/FAMILY` → { cluster, family }. Exactly one '/', both halves
// non-empty. Used at ctx-add time (validation) and at open time (resolve).
function parseEcsSpec(ecsSpec) {
  const s = String(ecsSpec == null ? '' : ecsSpec);
  const slash = s.indexOf('/');
  if (slash < 0 || slash !== s.lastIndexOf('/') || slash === 0 || slash === s.length - 1) {
    throw new CliError(EXIT.USAGE, `--ssm-ecs must be CLUSTER/FAMILY (one slash, both halves non-empty), got "${s}"`);
  }
  return { cluster: s.slice(0, slash), family: s.slice(slash + 1) };
}

// Resolve a Fargate `ecs:CLUSTER/FAMILY` spec to a concrete SSM target at OPEN
// time — task ids are ephemeral, so a stored id would go stale every redeploy.
// Two aws reads (list-tasks → the running task's arn; describe-tasks → the
// container's runtimeId), then compose `ecs:<cluster>_<taskId>_<runtimeId>`.
// execFn is injectable (default promisified execFile) — NEVER a shell. Any aws
// failure surfaces as EXIT.CONNECT with aws's own stderr; no running task is a
// clear CONNECT message.
async function resolveEcsTarget(ecsSpec, { region, profile, execFn = execFileP } = {}) {
  const { cluster, family } = parseEcsSpec(ecsSpec);
  const base = [
    ...(profile ? ['--profile', profile] : []),
    ...(region ? ['--region', region] : []),
  ];
  const runAws = async (args, what) => {
    try {
      const { stdout } = await execFn('aws', [...base, ...args]);
      return String(stdout).trim();
    } catch (e) {
      if (e && (e.code === 'ENOENT' || /ENOENT/.test(e.message || ''))) {
        throw new CliError(EXIT.CONNECT, 'aws CLI not found — is it installed and on PATH?');
      }
      const stderr = (e && (e.stderr || e.message) || '').toString().trim();
      throw new CliError(EXIT.CONNECT, `aws ${what} failed${stderr ? `: ${stderr}` : ''}`);
    }
  };

  const arn = await runAws(
    ['ecs', 'list-tasks', '--cluster', cluster, '--family', family, '--desired-status', 'RUNNING', '--query', 'taskArns[0]', '--output', 'text'],
    'ecs list-tasks');
  if (!arn || arn === 'None') {
    throw new CliError(EXIT.CONNECT, `no running task for family ${family} in cluster ${cluster}`);
  }
  const taskId = arn.split('/').pop();

  const runtimeId = await runAws(
    ['ecs', 'describe-tasks', '--cluster', cluster, '--tasks', taskId, '--query', 'tasks[0].containers[0].runtimeId', '--output', 'text'],
    'ecs describe-tasks');
  if (!runtimeId || runtimeId === 'None') {
    throw new CliError(EXIT.CONNECT, `task ${taskId} has no runtimeId yet (still starting?) in cluster ${cluster}`);
  }
  return `ecs:${cluster}_${taskId}_${runtimeId}`;
}

// Post-mortem for a failed SSM tunnel: ask SSM itself what it thinks of the
// instance and turn the answer into a one-line verdict. The control plane can
// accept start-session while the box is terminated, stopped, or OOM-wedged
// (proven live: a memory-starved agent acks the session but never spawns a
// worker, so the tunnel "opens" and times out with a generic message). This
// names which world you're in. Best-effort by construction: any aws/parse
// failure returns null and the original error stands alone. Only for plain
// i-… targets — ecs: targets already fail with their own resolve errors.
async function diagnoseSsmInstance({ target, region, profile, execFn = execFileP } = {}) {
  if (!/^i-[0-9a-f]+$/i.test(String(target || ''))) return null;
  try {
    const args = [
      ...(profile ? ['--profile', profile] : []),
      ...(region ? ['--region', region] : []),
      'ssm', 'describe-instance-information',
      '--filters', `Key=InstanceIds,Values=${target}`,
      '--output', 'json',
    ];
    const { stdout } = await execFn('aws', args);
    const list = JSON.parse(String(stdout)).InstanceInformationList || [];
    if (!list.length) {
      return `SSM has no registration for ${target} — the instance is terminated, stopped, or never had the agent. If you recreated the box, update the context: clodexctl deploy node <name> --ssm i-NEW…`;
    }
    const info = list[0];
    if (info.PingStatus === 'Online') {
      return `SSM says ${target} is Online, yet the tunnel failed — suspect the box itself: clodex service down, wrong port, or a wedged agent worker (an OOM'd agent acks sessions it never serves; a reboot clears it).`;
    }
    let age = '';
    // aws CLI v1 emits epoch-seconds floats; v2 (the common case) defaults to
    // iso8601 strings. Handle both — a NaN just drops the age, never the verdict.
    const raw = info.LastPingDateTime;
    let t = Number(raw);
    if (!Number.isFinite(t) && typeof raw === 'string') t = Date.parse(raw) / 1000;
    if (Number.isFinite(t) && t > 0) {
      const mins = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
      age = mins < 120 ? ` (last ping ${mins}m ago)` : ` (last ping ${Math.round(mins / 60)}h ago)`;
    }
    return `SSM agent on ${target} is ${info.PingStatus}${age} — the instance is stopped, frozen, or lost its agent. Reboot it, or redeploy if it was replaced.`;
  } catch { return null; }
}

// Pick a free loopback port (peer-tunnel.js:39-46 pattern). Promise form.
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', (e) => reject(e && e.code === 'EADDRINUSE'
      ? new CliError(EXIT.CONNECT, `local port ${port} is already in use`)
      : e));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(port)));
  });
}

// Does 127.0.0.1:<port> accept a TCP connection right now? One-shot probe.
function portAccepts(port) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    let done = false;
    const finish = (ok) => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve(ok); };
    sock.on('connect', () => finish(true));
    sock.on('error', () => finish(false));
    sock.setTimeout(WAIT_POLL_MS, () => finish(false));
  });
}

// Substitute {port} across an argv array. Pure — leaf-tested.
function substitutePort(argv, port) {
  return argv.map((a) => String(a).replace(/\{port\}/g, String(port)));
}

// If the child dies first, reject with its stderr so a misconfig is
// diagnosable (never silent-timeout).
function waitForLocal(what, ready, { deadlineMs = WAIT_PORT_MS, isDead, stderr } = {}) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      const dead = () => !!(isDead && isDead());
      if (!dead() && await ready() && !dead()) return resolve();
      if (dead()) {
        return reject(new CliError(EXIT.CONNECT,
          `tunnel command exited before the ${what} opened${stderr && stderr() ? `:\n${stderr()}` : ''}`));
      }
      if (Date.now() - start > deadlineMs) {
        return reject(new CliError(EXIT.CONNECT,
          `tunnel did not open a local ${what} within ${Math.round(deadlineMs / 1000)}s${stderr && stderr() ? `:\n${stderr()}` : ''}`));
      }
      setTimeout(tick, WAIT_POLL_MS);
    };
    tick();
  });
}

function waitForPort(port, opts) {
  return waitForLocal('port', () => portAccepts(port), opts);
}

function waitForSocket(socketPath, opts) {
  return waitForLocal('socket', () => isSocketFile(socketPath), opts);
}

function isSocketFile(p) {
  try { return fs.lstatSync(p).isSocket(); } catch { return false; }
}

function makePrivateSocket(tmpRoot) {
  const length = Buffer.byteLength(path.join(tmpRoot, `${LOCAL_SOCKET_DIR}XXXXXX`, LOCAL_SOCKET_NAME));
  if (length > MAX_SOCKET_PATH) {
    throw new CliError(EXIT.CONNECT, `the socket path for the ssh forward is ${length} bytes long, the limit is ${MAX_SOCKET_PATH}: set TMPDIR to a shorter folder`);
  }
  if (/[:%\\]|\$\{/.test(tmpRoot)) {
    throw new CliError(EXIT.CONNECT, 'the temp folder for the ssh forward has ":", "%", "\\" or "${" in its path, which ssh does not take as written: set TMPDIR to another folder');
  }
  let dir;
  try { dir = fs.mkdtempSync(path.join(tmpRoot, LOCAL_SOCKET_DIR)); }
  catch (e) { throw new CliError(EXIT.CONNECT, `cannot make a private folder for the ssh forward (${e.code})`); }
  const socketPath = path.join(dir, LOCAL_SOCKET_NAME);
  const remove = () => {
    try { if (isSocketFile(socketPath)) fs.unlinkSync(socketPath); } catch {}
    try { fs.rmdirSync(dir); } catch {}
  };
  if (!isPrivateDir(dir)) {
    remove();
    throw new CliError(EXIT.CONNECT, 'the folder made for the ssh forward is not private to this user');
  }
  return { socketPath, remove };
}

function isPrivateDir(dir) {
  try {
    const st = fs.lstatSync(dir);
    return st.isDirectory() && (st.mode & 0o777) === 0o700 && st.uid === process.getuid();
  } catch { return false; }
}

function pinRefusal(reason) {
  return Object.assign(new CliError(EXIT.CONNECT, `the ssh host key pin of this context could not be used (${reason}), nothing was sent`), { pinReason: reason });
}

function runSsh(args, { timeoutMs = WAIT_PORT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFile('ssh', args, { timeout: timeoutMs }, (e, stdout, stderr) => {
      if (e && typeof e.code !== 'number') reject(e);
      else resolve({ code: e ? e.code : 0, stdout, stderr });
    });
  });
}

async function revokedReason({ ssh, sshPin }, { sshOpts, sshRunFn }) {
  let settings;
  try { settings = await sshRunFn(settingsArgv(sshOpts, ssh)); } catch { return 'settings-unreadable'; }
  if (settings.code !== 0) return 'settings-unreadable';
  const effective = parseEffective(settings.stdout);
  if (effective.ok === false) return effective.reason;
  const files = [...effective.userknownhostsfile, ...effective.globalknownhostsfile];
  if (!files.every((file) => file.startsWith('/'))) return 'known-hosts-path';
  const texts = [];
  for (const file of files) {
    try { texts.push(fs.readFileSync(file, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') return 'known-hosts-unreadable';
    }
  }
  return revokedBlob({ texts, blob: sshPin.blob }) ? 'revoked' : null;
}

async function usablePinFile(ctx, { sshOpts, sshRunFn, pinDir }) {
  const file = pinFile(ctx.sshPin, { dir: pinDir });
  if (!file.ok) throw pinRefusal(file.reason);
  const reason = await revokedReason(ctx, { sshOpts, sshRunFn });
  if (reason) throw pinRefusal(reason);
  return file.path;
}

async function checkedPinnedArgv([cmd, ...rest], pinFilePath, { host, user, port }, sshRunFn) {
  const argv = pinnedArgv(pinFilePath, rest);
  const checked = await checkPinnedCall({ run: sshRunFn, pinFilePath, argv, destination: { host, user, sshPort: port } });
  if (!checked.ok) throw pinRefusal(checked.reason);
  argv.unshift(cmd);
  return argv;
}

function runSshBytes(args, { timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    let timer;
    const child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    const chunks = [];
    let size = 0;
    const stop = () => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      child.stdout.destroy();
      reject(new Error('ssh did not finish'));
    };
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) stop();
      else chunks.push(chunk);
    });
    timer = setTimeout(stop, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === null) reject(new Error('ssh did not finish'));
      else resolve({ code, stdout: Buffer.concat(chunks) });
    });
  });
}

async function pinnedSshArgv(ctx, head, tail, { sshOpts = [], sshRunFn = runSsh, pinDir } = {}) {
  if (typeof ctx.ssh !== 'string' || !ctx.ssh || ctx.sshPin === undefined || OTHER_TRANSPORTS.some((k) => ctx[k] != null)) throw pinRefusal('transport');
  const words = (list) => Array.isArray(list) && list.every((item) => typeof item === 'string' && item);
  if (!words(head) || !words(tail) || !tail.length || tail.some((item) => item.startsWith('-'))) throw pinRefusal('command');
  const pinFilePath = await usablePinFile(ctx, { sshOpts, sshRunFn, pinDir });
  const call = await checkedPinnedArgv(['ssh', ...head, ...sshOpts, ctx.ssh, ...tail], pinFilePath, ctx.sshPin, sshRunFn);
  return call.slice(1);
}

async function pinnedSshRun(ctx, command, { sshOpts = [], sshRunFn = runSsh, pinDir, runFn = runSshBytes } = {}) {
  const call = await pinnedSshArgv(ctx, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'], [command], { sshOpts, sshRunFn, pinDir });
  try {
    const { code, stdout } = await runFn(call, { timeoutMs: PINNED_RUN_MS, maxBytes: PINNED_RUN_MAX_BYTES });
    return { code, stdout };
  } catch {
    throw new CliError(EXIT.CONNECT, 'the pinned ssh call of this context did not finish (run-failed); the remote command may have run');
  }
}

// spawnFn is injectable for tests (defaults to child_process.spawn); a fake
// child that listens on the local end exercises the whole path without real ssh.
// `localPort` (optional) pins the local end instead of picking a free port —
// port-forward needs a caller-chosen LOCAL. A busy pinned port is refused with
// CONNECT before the child spawns: a foreign listener would pass waitForPort.
async function openTransport(ctx, { spawnFn = spawn, execFn = execFileP, deadlineMs = WAIT_PORT_MS, localPort = null, sshOpts = [], tmpRoot = os.tmpdir(), sshRunFn = runSsh, pinDir } = {}) {
  const toSocket = ctx.remoteSocket !== undefined;
  if (toSocket && (ctx.url || !ctx.ssh)) throw new CliError(EXIT.USAGE, SOCKET_NEEDS_SSH);
  const pinned = ctx.sshPin !== undefined;
  if (pinned && (ctx.url || !ctx.ssh)) throw pinRefusal('transport');
  if (ctx.url) {
    // No child → nothing ever exits; waitExit stays pending forever (callers that
    // race it, like port-forward, reject url ctx before opening).
    return { baseUrl: ctx.url.replace(/\/+$/, ''), close() {}, waitExit: () => new Promise(() => {}) };
  }
  const remotePort = ctx.remotePort || DEFAULT_REMOTE_PORT;
  const viaSocket = !!ctx.ssh && localPort == null;
  const sshForward = (localSocket) => {
    const a = sshArgv(ctx.ssh, toSocket ? { socket: ctx.remoteSocket } : remotePort, localSocket);
    a.splice(-1, 0, ...sshOpts);
    return a;
  };
  let argv;
  if (ctx.ssh) {
    refuseHyphenValue('ssh', 'destination', '--ssh', ctx.ssh);
    argv = viaSocket ? null : sshForward(null);
  } else if (ctx.ssm) {
    // ecs: derive the concrete target at open time (ids are ephemeral); a plain
    // target goes straight to the builder.
    let target = ctx.ssm.target;
    if (ctx.ssm.ecs) target = await resolveEcsTarget(ctx.ssm.ecs, { region: ctx.ssm.region, profile: ctx.ssm.profile, execFn });
    argv = ssmArgv({ target, region: ctx.ssm.region, profile: ctx.ssm.profile }, remotePort);
  } else if (ctx.kubectl) {
    refuseHyphenValue('kubectl', 'target', '--kubectl', ctx.kubectl.target);
    argv = kubectlArgv(ctx.kubectl, remotePort);
  } else if (ctx.gcloud) {
    refuseHyphenValue('gcloud', 'instance', '--gcloud-iap', ctx.gcloud.instance);
    argv = gcloudArgv(ctx.gcloud, remotePort);
  } else if (ctx.az) {
    argv = azArgv(ctx.az, remotePort);
  } else if (Array.isArray(ctx.tunnel) && ctx.tunnel.length) {
    argv = ctx.tunnel.slice();
  } else {
    throw new CliError(EXIT.USAGE, 'context has no url, ssh, tunnel, or cloud transport');
  }

  const pinFilePath = pinned ? await usablePinFile(ctx, { sshOpts, sshRunFn, pinDir }) : null;
  let port = null;
  if (localPort != null) port = await assertPortFree(localPort | 0);
  else if (!viaSocket) port = await pickFreePort();
  const local = viaSocket ? makePrivateSocket(tmpRoot) : null;

  let exited = false;
  let closed = false;
  // Resolves when the tunnel child exits — port-forward's foreground hold races
  // it against a signal so a mid-session tunnel drop ends the hold honestly.
  let resolveExit;
  const exitP = new Promise((res) => { resolveExit = res; });
  // detached: true unconditionally — the child leads its own process group so
  // kill(-pid) sweeps helpers it forked. The GUI supervisors detach only for
  // cloud kinds and keep ssh non-detached (drift D1, tested on both sides);
  // stderrLimit 0 keeps this side's UNBOUNDED buffer (drift D2). Both preserved
  // rather than reconciled — see tasks/l1-dial/journal.md.
  let dial;
  const unregisterFolder = register('folder', () => { if (local) local.remove(); });
  try {
    let call = local ? sshForward(local.socketPath) : substitutePort(argv, port);
    if (pinned) {
      call = await checkedPinnedArgv(call, pinFilePath, ctx.sshPin, sshRunFn);
      if (port !== null) await assertPortFree(port);
    }
    dial = spawnDial(call, { spawnFn, detached: true, stderrLimit: 0 });
  } catch (e) {
    if (local) local.remove();
    throw e;
  } finally {
    unregisterFolder();
  }
  const { child } = dial;
  const onGone = () => {
    exited = true;
    if (local) local.remove();
    if (closed) unregisterReap();
    resolveExit();
  };
  child.on('error', (e) => {
    // A missing vendor binary (aws/kubectl/gcloud/az/ssh) is the common misconfig
    // — surface a pointed hint alongside the raw error (matches deploy.js's docker
    // ENOENT copy). Appended to stderr rather than replacing it, because the
    // waitForPort reject relays stderrBuf verbatim; the GUI puts the same
    // sentence in `lastError` instead. Same information, two renderings.
    const f = dial.failure(e);
    dial.appendStderr(`\n${f.diagnosis || f.message}`);
    onGone();
  });
  child.on('exit', onGone);

  // Group-kill only: no plain-child fallback, so a child with no usable pid is
  // never signalled (drift D3 — the GUI supervisors DO fall back). Preserved as
  // it was; cli/test/transport.test.js:39 relies on exactly this to keep its
  // in-process fake safe.
  const killGroup = () => dial.kill({ group: true, fallbackKill: false });
  const unregisterReap = register('dial', () => {
    killGroup();
    return local && !exited ? { pid: child.pid, remove: local.remove } : undefined;
  });
  const close = () => {
    closed = true;
    if (!local || exited) unregisterReap();
    killGroup();
  };

  const waitOpts = { deadlineMs, isDead: () => exited, stderr: () => dial.stderr().trim() };
  try {
    await (local ? waitForSocket(local.socketPath, waitOpts) : waitForPort(port, waitOpts));
  } catch (e) {
    close();
    // SSM's control plane happily starts sessions to sick instances, so the
    // generic timeout/exit message says nothing about WHY. One describe call
    // names the world: gone / agent-dead / online-but-broken. Best-effort —
    // a null verdict leaves the original error untouched.
    if (ctx.ssm && ctx.ssm.target && !ctx.ssm.ecs) {
      const verdict = await diagnoseSsmInstance({ ...ctx.ssm, execFn });
      if (verdict) e.message += `\n${verdict}`;
    }
    throw e;
  }
  return {
    ...(local ? { socketPath: local.socketPath } : { baseUrl: `http://127.0.0.1:${port}`, localPort: port }),
    close, alive: () => !exited, stderr: () => dial.stderr().trim(), waitExit: () => exitP,
  };
}

const reapers = new Map();
let reapSeq = 0;

function register(kind, cleanupFn) {
  const id = ++reapSeq;
  reapers.set(id, { kind, fn: cleanupFn });
  return () => { reapers.delete(id); };
}

function hasExited(pid, { platform = process.platform, readFile = fs.readFileSync } = {}) {
  if (!(pid > 0)) return true;
  if (platform === 'linux') {
    try { return /^[ZX]/.test(readFile(`/proc/${pid}/stat`, 'latin1').split(') ').pop()); }
    catch (e) { return e.code === 'ENOENT' || e.code === 'ESRCH'; }
  }
  try { process.kill(-pid, 0); return false; } catch { return true; }
}

function sleepBlocking(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function reapAll({ exitedFn = hasExited, sleepFn = sleepBlocking } = {}) {
  const all = [...reapers.values()];
  reapers.clear();
  const ending = [];
  for (const r of all) { try { const e = r.fn(); if (e && e.remove) ending.push(e); } catch {} }
  let left = REAP_WAIT_MS;
  for (const { pid, remove } of ending) {
    while (!exitedFn(pid) && left > 0) { sleepFn(REAP_POLL_MS); left -= REAP_POLL_MS; }
    if (exitedFn(pid)) remove();
  }
}

const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

function installSignalReaper({ proc = process, exit = (code) => process.exit(code), exitedFn, sleepFn } = {}) {
  const handlers = {};
  for (const sig of Object.keys(SIGNAL_EXIT)) {
    handlers[sig] = () => {
      if (proc.listenerCount(sig) > 1) return;
      reapAll({ exitedFn, sleepFn });
      exit(SIGNAL_EXIT[sig]);
    };
    proc.on(sig, handlers[sig]);
  }
  return () => { for (const sig of Object.keys(handlers)) proc.off(sig, handlers[sig]); };
}

module.exports = {
  register, reapAll, installSignalReaper, SIGNAL_EXIT,
  DEFAULT_REMOTE_PORT, WAIT_PORT_MS,
  hasExited, sshArgv, ssmArgv, kubectlArgv, gcloudArgv, azArgv,
  parseEcsSpec, resolveEcsTarget, diagnoseSsmInstance,
  pickFreePort, portAccepts, substitutePort, waitForPort, waitForSocket, openTransport,
  runSsh, runSshBytes, pinnedSshArgv, pinnedSshRun,
};
