#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = process.cwd();
const LEAF = path.basename(ROOT);

const REEXECED = process.env.CLODEX_RUN_TESTS_REEXEC === '1';
const GROUP_KILL_GRACE_MS = REEXECED ? 1500 : 3000;
const PARENT_POLL_MS = 500;

function runtimeFor(env, execPath = process.execPath) {
  const bin = typeof env.CLODEX_NODE === 'string' && env.CLODEX_NODE ? env.CLODEX_NODE : execPath;
  const name = path.basename(bin).replace(/\.exe$/i, '');
  return { bin, env: { ELECTRON_RUN_AS_NODE: '1' }, label: name === 'node' ? 'node' : `${name} as node` };
}

const groups = new Set();
let groupExit = null;
let groupsArmed = false;

function killGroup(pid, sig) {
  try { process.kill(-pid, sig); } catch {}
}

function killGroups(sig) {
  for (const pid of groups) killGroup(pid, sig);
}

function endGroups(sig) {
  if (groupExit !== null) return;
  groupExit = 128 + os.constants.signals[sig];
  killGroups(sig);
  if (!groups.size) process.exit(groupExit);
  setTimeout(() => process.exit(groupExit), GROUP_KILL_GRACE_MS).unref();
}

function armGroups() {
  if (groupsArmed) return;
  groupsArmed = true;
  process.on('exit', () => killGroups('SIGKILL'));
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => endGroups(sig));
  if (REEXECED) {
    const parent = process.ppid;
    setInterval(() => { if (process.ppid !== parent) endGroups('SIGTERM'); }, PARENT_POLL_MS).unref();
  }
}

function spawnGrouped(bin, args, { input = null, ...opts }, onClose) {
  armGroups();
  const out = { stdout: '', stderr: '', error: null };
  let child;
  try {
    child = spawn(bin, args, { ...opts, detached: true });
  } catch (e) {
    setImmediate(() => onClose({ ...out, error: e, status: null, signal: null }));
    return null;
  }
  if (child.pid > 0) groups.add(child.pid);
  child.on('error', (e) => { out.error = e; });
  if (child.stdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { out.stdout += d; }); }
  if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', (d) => { out.stderr += d; }); }
  if (child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(input == null ? undefined : input);
  }
  child.on('exit', () => { if (groups.delete(child.pid)) killGroup(child.pid, 'SIGKILL'); });
  child.on('close', (code, signal) => {
    if (groupExit !== null) process.exit(groupExit);
    onClose({ ...out, status: out.error ? null : code, signal });
  });
  return child;
}

const HOME_DIR = process.env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
const seatRun = (env) => Boolean(env.CLODEX_SEAT_WRAP) || env.CLODEX_SEAT_SANDBOXED === '1';
const KEEP_IN_SEAT_FOLDER = process.env.CLODEX_SEAT_SANDBOXED === '1';
function seatWorkDir() {
  const named = process.env.CLODEX_SEAT_WORK;
  return named && path.isAbsolute(named) ? named : path.join(HOME_DIR, 'projects');
}
const KEEP_DIR = KEEP_IN_SEAT_FOLDER ? path.join(seatWorkDir(), 'test-failures-seat') : path.join(HOME_DIR, 'test-failures');

function suiteLedger(env) {
  return seatRun(env)
    ? { file: path.join(seatWorkDir(), 'suite-runs-seat.jsonl'), mark: { sandboxed: true }, flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK }
    : { file: path.join(HOME_DIR, 'logs', 'suite-runs.jsonl'), mark: {}, flag: 'a' };
}

function ledgerEnv(base, keepRoute = false) {
  const env = {
    ...base,
    CLODEX_SUITE_LEDGER: suiteLedger(base).file,
    CLODEX_SUITE_KIND: 'hand',
  };
  if (base.CLODEX_SEAT) env.CLODEX_SUITE_SEAT = base.CLODEX_SEAT;
  else delete env.CLODEX_SUITE_SEAT;
  delete env.CLODEX_SUITE_TICKET;
  delete env.CLODEX_SUITE_TEAM;
  delete env.CLODEX_SUITE_RUN_ID;
  delete env.CLODEX_SUITE_NAMED;
  if (!keepRoute) {
    delete env.CLODEX_SUITE_ROUTE;
    delete env.CLODEX_SUITE_OVERRIDE;
    delete env.CLODEX_SUITE_ENV_DROPPED;
  }
  return env;
}

function envDroppedLine(raw) {
  let d = null;
  try { d = JSON.parse(String(raw || '')); } catch { return ''; }
  if (!d || !Array.isArray(d.envDropped) || !d.envDropped.length) return '';
  const shown = d.envDropped.filter((x) => x && typeof x.name === 'string' && typeof x.why === 'string').map((x) => `${x.name} (${x.why})`);
  return shown.length ? `team env not applied here: ${shown.join(', ')}${d.envDroppedCut === true ? ', …' : ''}` : '';
}
const SAFE_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const NO_SEAT_DIR = '@none';
const KEEP_PER_SEAT = 5;
function seatFolder(seat) {
  return typeof seat === 'string' && SAFE_NAME_RE.test(seat) ? seat : NO_SEAT_DIR;
}
const SEAT_KEEP_DIR = path.join(KEEP_DIR, seatFolder(process.env.CLODEX_SEAT));
let runId = require('crypto').randomUUID();
function adoptRunId(id) {
  if (typeof id === 'string' && SAFE_NAME_RE.test(id)) runId = id;
}
function keepPath() {
  return path.join(SEAT_KEEP_DIR, `${runId}.txt`);
}
const FAIL_CAP = 2000;
const DIAG_CAP = 400;
const RAW_CAP = 400;
const LOCK_WAIT_MS = 90 * 60 * 1000;
const UNKNOWN_DIGEST_MAX = 1200;
const REPLY_LINE_MAX = 200;

function keepShow() {
  const keep = keepPath();
  const home = os.homedir();
  return home && keep.startsWith(`${home}${path.sep}`) ? `~${keep.slice(home.length)}` : keep;
}

function pruneSeatKeep(written) {
  let entries = [];
  try { entries = fs.readdirSync(SEAT_KEEP_DIR); } catch { return; }
  const logs = [];
  for (const name of entries) {
    if (!name.endsWith('.txt')) continue;
    const full = path.join(SEAT_KEEP_DIR, name);
    if (full === written) continue;
    try {
      const st = fs.lstatSync(full);
      if (st.isFile()) logs.push({ full, at: st.mtimeMs });
    } catch {}
  }
  logs.sort((a, b) => b.at - a.at);
  for (const { full } of logs.slice(KEEP_PER_SEAT - 1)) {
    try { fs.rmSync(full, { force: true }); } catch {}
  }
}

function headCap(lines, cap) {
  if (lines.length <= cap) return lines;
  return [...lines.slice(0, cap), `## (${lines.length - cap} further failure lines dropped)`];
}

function midCap(lines, cap) {
  if (lines.length <= cap) return lines;
  const h = Math.floor(cap / 2);
  return [
    ...lines.slice(0, h),
    `## (${lines.length - cap} diagnostic lines dropped)`,
    ...lines.slice(lines.length - (cap - h)),
  ];
}

function tailCap(lines, cap) {
  if (lines.length <= cap) return lines;
  return [`## (${lines.length - cap} earlier lines dropped)`, ...lines.slice(lines.length - cap)];
}

function failureSections(lines) {
  const at = lines.findIndex((l) => /^Failed tests:\s*$/.test(l));
  return at === -1 ? null : { diag: lines.slice(0, at), fails: lines.slice(at) };
}

function failureRows(lines) {
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^(FAIL\b|not ok\b|\s*✖)/.test(lines[i])) continue;
    rows.push(lines[i]);
    while (i + 1 < lines.length && /^\s/.test(lines[i + 1])) rows.push(lines[++i]);
  }
  return rows;
}

function gitRead(measure, args) {
  try {
    return execFileSync('git', ['-C', measure, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d+Z$/, 'Z');
}

function preserve({
  measure, head, startedIso, count, hay, structured,
}) {
  try {
    fs.mkdirSync(SEAT_KEEP_DIR, { recursive: true });
  } catch { return false; }
  const lines = hay.split('\n');
  const sections = structured ? failureSections(lines) : null;
  const out = [
    '# clodex clodex-run-tests — preserved output of a FAILING run.',
    `# seat:  ${path.basename(SEAT_KEEP_DIR)}`,
    `# run:   ${runId}`,
    `# tree:  ${measure}`,
    `# head:  ${head}`,
    `# start: ${startedIso}`,
    `# when:  ${nowIso()}`,
    `# count: ${count}`,
    '',
  ];
  if (sections) {
    out.push('## failing rows, with the assertion text, diff and stack');
    out.push(...headCap(sections.fails, FAIL_CAP));
    out.push('');
    out.push('## top-level diagnostics (test stdout and the summary)');
    out.push(...midCap(sections.diag, DIAG_CAP));
  } else {
    const rows = failureRows(lines);
    if (rows.length) {
      out.push('## failing rows (every FAIL / not ok / ✖ line, with its indented continuation, wherever it sat in the stream)');
      out.push(...headCap(rows, FAIL_CAP));
      out.push('');
    }
    if (structured) out.push('## no `Failed tests:` block matched — raw tail follows');
    out.push(...tailCap(lines, RAW_CAP));
  }
  const keep = keepPath();
  const tmp = `${keep}.${process.pid}.tmp`;
  try {
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
    const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, `${out.join('\n')}\n`); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, keep);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return false;
  }
  pruneSeatKeep(keep);
  return true;
}

let headSuffix = '';
let tailLine = '';
let preSuffix = '';
let advisory = '';
let outputNote = '';

const OUTPUT_TAIL_MAX = 256 * 1024;
const OUTPUT_PATH_MAX = 1000;

function insideDir(root, p) {
  const rel = path.relative(root, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function confineOutput(want, root) {
  const out = path.resolve(root, want);
  if (!insideDir(root, out)) return { why: `${out} is outside the measured tree` };
  let probe = out;
  let st = null;
  while (!st) {
    try {
      st = fs.lstatSync(probe);
    } catch (e) {
      if (e.code !== 'ENOENT' || probe === root) return { why: `${out} could not be checked: ${e.code || e.message}` };
      probe = path.dirname(probe);
    }
  }
  if (real(probe) !== probe) return { why: `${out} has a symlink in its path at ${probe}` };
  if (probe === out ? !st.isFile() : !st.isDirectory()) return { why: `${probe} is not a ${probe === out ? 'regular file' : 'directory'}` };
  return { file: out };
}

const SHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g)$/;

function confineShotsDir(dir, roots, seatName) {
  if (dir.length > OUTPUT_PATH_MAX || dir.includes('\0') || !path.isAbsolute(dir)) return { why: 'shots must be an absolute directory path' };
  for (const root of roots) {
    const rootReal = real(root);
    if (!rootReal) continue;
    const base = [root, rootReal].find((b) => b === dir || insideDir(b, dir));
    if (!base) continue;
    let probe = dir;
    let st = null;
    while (!st) {
      try {
        st = fs.lstatSync(probe);
      } catch (e) {
        if (e.code !== 'ENOENT' || probe === base) return { why: `directory ${dir} could not be checked: ${e.code || e.message}` };
        probe = path.dirname(probe);
      }
    }
    if (real(probe) !== path.join(rootReal, path.relative(base, probe))) return { why: `directory ${dir} has a symlink in its path at ${probe}` };
    if (!st.isDirectory()) return { why: `path ${probe} is not a directory` };
    return { dir: path.join(rootReal, path.relative(base, dir)) };
  }
  return { why: `directory ${dir} is outside the measured tree and ${seatName}` };
}

function shotListing(dir) {
  const seen = new Map();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return seen; }
  for (const name of names) {
    if (!SHOT_NAME_RE.test(name)) continue;
    let st;
    try { st = fs.lstatSync(path.join(dir, name)); } catch { continue; }
    if (st.isFile()) seen.set(name, { key: `${st.ino}:${st.size}:${st.mtimeMs}`, bytes: st.size });
  }
  return seen;
}

function shotSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function localShotsLine(before, after) {
  let written = 0;
  let bytes = 0;
  for (const [name, row] of after) {
    const was = before.get(name);
    if (was && was.key === row.key) continue;
    written += 1;
    bytes += row.bytes;
  }
  return `shots ${written} file${written === 1 ? '' : 's'} ${shotSize(bytes)}`;
}

function outputTail(text) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= OUTPUT_TAIL_MAX) return buf;
  const room = OUTPUT_TAIL_MAX - Buffer.byteLength(`[output tail: ${buf.length} earlier bytes dropped]\n`);
  const nl = buf.indexOf(0x0a, buf.length - room - 1);
  const start = nl === -1 ? buf.length : nl + 1;
  return Buffer.concat([Buffer.from(`[output tail: ${start} earlier bytes dropped]\n`), buf.subarray(start)]);
}

function writeOutput(want, root, text) {
  const at = confineOutput(want, root);
  if (at.why) return ` (output not written: ${at.why})`;
  const bytes = outputTail(text);
  const tmp = path.join(path.dirname(at.file), `.${path.basename(at.file)}.${process.pid}.tmp`);
  try {
    fs.mkdirSync(path.dirname(at.file), { recursive: true });
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
    const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, at.file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return ` (output not written: ${e.code || e.message})`;
  }
  return ` (output ${path.relative(root, at.file)}, ${bytes.length} B)`;
}

function wordCut(text, room) {
  if (text.length <= room) return text;
  const cut = text.slice(0, Math.max(0, room - 1));
  const space = cut.lastIndexOf(' ');
  return space > 0 ? `${cut.slice(0, space)}…` : '';
}

function emit(msg, code, cap, slow = '') {
  const parts = { base: cap ? String(msg).slice(0, cap) : String(msg), slow, pre: preSuffix, notes: headSuffix, output: outputNote, advisory };
  const order = ['base', 'slow', 'pre', 'notes', 'output', 'advisory'];
  const total = () => order.reduce((n, k) => n + parts[k].length, 0);
  if (code === 0 && (parts.pre || parts.notes || parts.output || parts.advisory)) {
    for (const k of ['advisory', 'slow', 'output', 'pre']) {
      const over = total() - REPLY_LINE_MAX;
      if (over <= 0) break;
      parts[k] = wordCut(parts[k], parts[k].length - over);
    }
    const room = REPLY_LINE_MAX - (total() - parts.advisory.length);
    if (room > parts.advisory.length) parts.advisory = wordCut(advisory, room);
  }
  process.stderr.write(order.map((k) => parts[k]).join('') + '\n' + (tailLine ? `${tailLine}\n` : ''));
  process.exit(code);
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parsePayload(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function worktrees() {
  let out = '';
  try {
    out = execFileSync('git', ['-C', ROOT, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }
  return out
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => real(l.slice('worktree '.length).trim()))
    .filter(Boolean);
}

function resolveMeasure(payload) {
  if (!Object.prototype.hasOwnProperty.call(payload, 'tree')) return ROOT;
  const want = typeof payload.tree === 'string' ? payload.tree : '';
  const refuse = () => emit(
    `[${LEAF}] refused, nothing measured: not a worktree of this repo — ${want || '(empty)'}`,
    1,
    180,
  );
  if (!want) refuse();
  const wantAbs = real(want);
  if (!wantAbs) refuse();
  if (!worktrees().includes(wantAbs)) refuse();
  return wantAbs;
}

const OWN_SCANNERS = [
  'test/architecture-map-complete.test.js',
  'test/changelog-section-ratchet.test.js',
  'test/comment-ratchet.test.js',
  'test/create-mint-census.test.js',
  'test/electron-boundary.test.js',
  'test/free-identifier-leaks.test.js',
  'test/no-live-registry-in-tests.test.js',
  'test/packaging-allowlist.test.js',
  'test/plugin-web-parity.test.js',
  'test/preserve-across-restart.test.js',
  'test/prompt-ratchet.test.js',
  'test/release-script.test.js',
  'test/sigkill-pid-census.test.js',
  'test/source-control-bytes.test.js',
  'test/ssh-keepalive.test.js',
  'test/tmp-roots-pin.test.js',
  'test/web-dist-fresh.test.js',
];

const mdIn = (rel, test) => rel.endsWith('.md') && test(path.posix.dirname(rel));

const LOOP_VERIFY_MODULES = [
  'catalogs.js', 'clodex-paths.js', 'drawer-avail.js', 'fs-util.js', 'git-worktree.js', 'intent-catalog.js',
  'intent-registry.js', 'intent-scanner.js', 'pending-store.js', 'proxy-util.js', 'remind-scheduler.js',
  'session-manager.js', 'stores.js', 'suite-client.js', 'team-box.js', 'team-manifest.js', 'team-tickets.js',
  'test/lib/commit-on-branch.js', 'test/lib/listed-trees.js', 'test/lib/merge-hold-fixture.js', 'test/lib/tmp-roots.js', 'tickets-store.js',
];

const AUTO_MERGE_FIXTURE_SOURCES = [
  'catalogs.js',
  'clodex-paths.js',
  'drawer-avail.js',
  'fs-util.js',
  'git-worktree.js',
  'host-hold.js',
  'intent-catalog.js',
  'intent-registry.js',
  'intent-scanner.js',
  'pending-store.js',
  'proxy-util.js',
  'remind-scheduler.js',
  'session-manager.js',
  'stores.js',
  'suite-client.js',
  'team-box.js',
  'team-manifest.js',
  'team-tickets.js',
  'test/lib/commit-on-branch.js',
  'test/lib/listed-trees.js',
  'test/lib/merge-hold-fixture.js',
  'test/lib/tmp-roots.js',
  'tickets-store.js',
];

const OWN_TREE_READERS = [
  ['test/', (rel) => rel.startsWith('test/'), [
    'test/engine-isolation.test.js',
    'test/execpath-env-as-node.test.js',
    'test/own-tree-readers.test.js',
    'test/real-os-session-deps.test.js',
    'test/test-child-guard.test.js',
    'test/test-client-literal-address.test.js',
    'test/test-kill-guard.test.js',
  ]],
  ['test/ and cli/test *.test.mjs, *.test.cjs', (rel) => /^(test|cli\/test)\/(?!(.*\/)?fixtures\/).*\.test\.[cm]js$/.test(rel), [
    'test/clodex-run-tests-bin.test.js',
  ]],
  ['test/fixtures/', (rel) => rel.startsWith('test/fixtures/'), [
    'test/fixtures-shape.test.js',
  ]],
  ['test/fixtures/assistant-feed', (rel) => rel.startsWith('test/fixtures/assistant-feed/'), [
    'test/assistant-feed.test.js',
  ]],
  ['test/fixtures/assistant-records', (rel) => rel.startsWith('test/fixtures/assistant-records/'), [
    'test/assistant-card-owed.test.js',
    'test/assistant-chat.test.js',
    'test/assistant-context.test.js',
  ]],
  ['test/fixtures/task-ledger', (rel) => rel.startsWith('test/fixtures/task-ledger/'), [
    'test/task-ledger.test.js',
  ]],
  ['test/fixtures/transcript-stats', (rel) => rel.startsWith('test/fixtures/transcript-stats/'), [
    'test/transcript-stats.test.js',
  ]],
  ['test/fixtures/split-states', (rel) => rel.startsWith('test/fixtures/split-states/'), [
    'test/live-split.test.js',
  ]],
  ['test/fixtures/menu-states', (rel) => rel.startsWith('test/fixtures/menu-states/'), [
    'test/live-split.test.js',
    'test/menu-rows.test.js',
  ]],
  ['test/fixtures/status-states', (rel) => rel.startsWith('test/fixtures/status-states/'), [
    'test/status-rows.test.js',
  ]],
  ['scripts/sandbox-verify', (rel) => /^(scripts|test\/fixtures)\/sandbox-verify[/.]/.test(rel), [
    'test/sandbox-verify.test.js',
    'test/sandbox-verify-bind.test.js',
    'test/sandbox-verify-record.test.js',
  ]],
  ['root *.js', (rel) => /^[^/]+\.js$/.test(rel), [
    'test/box-offer-ipc.test.js',
    'test/create-replay-parity.test.js',
    'test/mcp-operator-only.test.js',
    'test/proxy-status-shape.test.js',
    'test/suite-runner-setting.test.js',
    'test/suite-seat-ledger.test.js',
  ]],
  ['tracked *.js outside test/', (rel) => rel.endsWith('.js') && !rel.startsWith('test/'), [
    'test/assistant-wiring.test.js',
    'test/browser-detached.test.js',
    'test/deliver-as-operator.test.js',
    'test/dm-store.test.js',
    'test/hold-recovery-single-source.test.js',
    'test/messages-live.test.js',
    'test/messages-view.test.js',
    'test/operator-web-parity.test.js',
    'test/plugin-core-innocence.test.js',
    'test/record-dropper-census.test.js',
    'test/node-secrets.test.js',
    'test/sandbox-page-tokens.test.js',
    'test/seat-env-host-credentials.test.js',
    'test/spill-resolve-intent.test.js',
  ]],
  ['tracked *.html, *.css, *.json, *.md, *.txt outside test/ and docs/',
    (rel) => /\.(html|css|json|md|txt)$/.test(rel) && !/^(test|docs)\//.test(rel) && rel !== 'CHANGELOG.md', [
      'test/plugin-core-innocence.test.js',
      'test/spill-resolve-intent.test.js',
    ]],
  ['cli/', (rel) => rel.startsWith('cli/'), [
    'test/execpath-env-as-node.test.js',
    'cli/test/load-smoke.test.js',
    'cli/test/patch-node-read-token.test.js',
    'cli/test/transport-socket.test.js',
    'test/box-offer-ipc.test.js',
    'test/suite-runner-setting.test.js',
  ]],
  ['renderer/', (rel) => rel.startsWith('renderer/'), [
    'test/box-offer-ipc.test.js',
    'test/chord-overlay-guard.test.js',
    'test/plugin-invoke-args.test.js',
    'test/popover-detached-anchor.test.js',
    'test/renderer-event-arity.test.js',
    'test/suite-runner-setting.test.js',
    'test/window-native-receiver.test.js',
  ]],
  ['plugins/', (rel) => rel.startsWith('plugins/'), [
    'test/css-parses.test.js',
    'test/engine-headless-plugin-gate.test.js',
    'test/plugin-boundary.test.js',
    'test/plugin-builder-shipped.test.js',
    'test/plugin-kill-switch.test.js',
    'test/plugin-loader.test.js',
    'test/plugin-scope.test.js',
    'test/plugin-style.test.js',
    'test/plugin-surface-gate.test.js',
    'test/window-native-receiver.test.js',
  ]],
  ['resources/library/agents', (rel) => rel.startsWith('resources/library/agents/'), [
    'test/library-agents-seed.test.js',
  ]],
  ['resources/library/kits', (rel) => rel.startsWith('resources/library/kits/'), [
    'test/library-agents-seed.test.js',
    'test/shipped-templates-model.test.js',
    'test/stock-template-tool-floor.test.js',
    'test/team-hand-template-portable.test.js',
    'test/team-kits.test.js',
    'test/team-lead-template-portable.test.js',
  ]],
  ['resources/library/templates', (rel) => rel.startsWith('resources/library/templates/'), [
    'test/shipped-templates-model.test.js',
    'test/team-lead-template-portable.test.js',
  ]],
  ['docs/ *.md', (rel) => mdIn(rel, (dir) => dir === 'docs' || dir.startsWith('docs/')), [
    'test/help-corpus.test.js',
  ]],
  ['docs/ and docs/recipes *.md', (rel) => mdIn(rel, (dir) => dir === 'docs' || dir === 'docs/recipes'), [
    'test/help-panel.test.js',
  ]],
  ['docs/map *.md', (rel) => mdIn(rel, (dir) => dir === 'docs/map'), [
    'test/module-map-fresh.test.js',
  ]],
  ['ticket-loop-verify fixture modules', (rel) => LOOP_VERIFY_MODULES.includes(rel), [
    'test/ticket-loop-verify-box-bypass.test.js',
    'test/ticket-loop-verify-box-cancel.test.js',
    'test/ticket-loop-verify-box-gate.test.js',
    'test/ticket-loop-verify-box-queue.test.js',
    'test/ticket-loop-verify-box-retry.test.js',
    'test/ticket-loop-verify-close-out.test.js',
    'test/ticket-loop-verify-escalation.test.js',
    'test/ticket-loop-verify-rejection.test.js',
    'test/ticket-loop-verify-review-diff.test.js',
    'test/ticket-loop-verify-staging-spawn.test.js',
    'test/ticket-loop-verify-stall-hold.test.js',
    'test/ticket-loop-verify-suite-runner.test.js',
    'test/ticket-loop-verify-suite-verdict.test.js',
  ]],
  ['sources of test/lib/ticket-auto-merge-fixture.js', (rel) => AUTO_MERGE_FIXTURE_SOURCES.includes(rel), [
    'test/ticket-auto-merge-accept.test.js',
    'test/ticket-auto-merge-changelog.test.js',
    'test/ticket-auto-merge-hold.test.js',
    'test/ticket-auto-merge-premerge.test.js',
    'test/ticket-auto-merge-staging.test.js',
    'test/ticket-auto-merge-steps.test.js',
    'test/ticket-auto-merge-trunk.test.js',
    'test/ticket-auto-merge-undecided.test.js',
    'test/ticket-auto-merge-verify.test.js',
    'test/ticket-auto-merge-waiting.test.js',
    'test/ticket-merge-candidate-edges.test.js',
    'test/ticket-merge-candidate-refusals.test.js',
    'test/ticket-merge-candidate-restart.test.js',
    'test/ticket-merge-candidate-runner.test.js',
    'test/ticket-merge-candidate-scratch.test.js',
    'test/ticket-merge-candidate-trunk.test.js',
    'test/ticket-merge-candidate.test.js',
    'test/ticket-merge-chain-asks.test.js',
  ]],
];

function ownTreeReaders(rel) {
  const out = [];
  for (const [, covers, tests] of OWN_TREE_READERS) {
    if (!covers(rel)) continue;
    for (const t of tests) if (!out.includes(t) && !OWN_SCANNERS.includes(t)) out.push(t);
  }
  return out;
}

const LOCK_BOUND = [
  'cli/test/attach.test.js',
  'cli/test/transport.test.js',
  'test/wirescope-env-gate.test.js',
];

const TEST_ROOTS = ['test', 'cli/test'];

function hostTestRoots(raw) {
  if (!raw) return TEST_ROOTS;
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return TEST_ROOTS;
  }
  const ok = Array.isArray(v) && v.length >= 1 && v.length <= 8 && v.every((r) => typeof r === 'string'
    && r.length <= 200 && !/[\s\x00-\x1f\x7f]/.test(r) && !r.startsWith('/') && !r.startsWith('-')
    && r.split('/').every((seg) => seg && seg !== '..' && !seg.startsWith('.')));
  return ok ? v : TEST_ROOTS;
}

function gitLines(measure, args) {
  const out = gitRead(measure, args);
  return out ? out.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

function existsIn(measure, rel) {
  try {
    return fs.statSync(path.join(measure, rel)).isFile();
  } catch {
    return false;
  }
}

function isPoolDir(rel) {
  return rel.split('/').every((seg) => seg !== 'node_modules' && !seg.startsWith('.') && !/fixture/i.test(seg));
}

const TEST_FILE_RE = /\.test\.[cm]?js$/;

function isPoolPath(rel) {
  return TEST_FILE_RE.test(rel) && isPoolDir(path.posix.dirname(rel));
}

const NAMED_MAX = 20;
const NAMED_PATH_MAX = 300;

function namedSet(measure, files) {
  const refuse = (why) => emit(`[${LEAF}] refused, nothing measured: files ${why}`, 1, 400);
  if (!Array.isArray(files)) refuse(`must be an array of test file paths — ${JSON.stringify(files).slice(0, 80)}`);
  if (files.length < 1 || files.length > NAMED_MAX) refuse(`takes 1 to ${NAMED_MAX} paths — got ${files.length}`);
  const out = [];
  for (const f of files) {
    if (typeof f !== 'string') refuse(`entries must be strings — ${JSON.stringify(f).slice(0, 80)}`);
    const shown = JSON.stringify(f.slice(0, 80));
    if (!f || f.length > NAMED_PATH_MAX) refuse(`entry must be 1 to ${NAMED_PATH_MAX} characters — ${shown}`);
    if (/[\s\x00-\x1f\x7f]/.test(f)) refuse(`entry has whitespace or a control character — ${JSON.stringify(f)}`);
    if (f.startsWith('/') || f.startsWith('-')) refuse(`entry must be repo-relative, not starting with / or - — ${shown}`);
    if (f.split(/[\\/]/).includes('..')) refuse(`entry has a .. segment — ${shown}`);
    if (!isPoolPath(f)) refuse(`entry is not a test file (*.test.js, *.test.mjs, *.test.cjs outside fixture, dot and node_modules dirs) — ${shown}`);
    if (!existsIn(measure, f)) refuse(`entry does not exist in ${measure} — ${shown}`);
    if (!out.includes(f)) out.push(f);
  }
  return {
    files: out,
    counts: null,
    named: true,
    locked: out.some((f) => LOCK_BOUND.includes(f)),
  };
}

function testPool(measure, roots = TEST_ROOTS) {
  const found = [];
  const walk = (rel) => {
    let ents;
    try {
      ents = fs.readdirSync(path.join(measure, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (isPoolDir(child)) walk(child);
      } else if (isPoolPath(child)) found.push(child);
    }
  };
  for (const r of roots) walk(r);
  return found.sort();
}

function subjectMatchers(sources) {
  return sources.map((rel) => ({
    rel,
    stem: rel.endsWith('.js') ? rel.slice(0, -3) : null,
    literal: /\.[cm]?js$/.test(rel) || rel.includes('/'),
    base: rel.endsWith('.js') || !rel.includes('/') || rel.startsWith('web-dist/')
      ? null : path.posix.basename(rel),
    joined: rel.includes('/')
      ? new RegExp(rel.split('/').map((seg) => `['"]${seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).join('\\s*,\\s*'))
      : null,
  }));
}

function relPathTargets(testRel, text) {
  const dir = path.posix.dirname(testRel);
  const out = new Set();
  for (const m of text.matchAll(/['"](\.\.?\/[^'"]+)['"]/g)) {
    out.add(path.posix.normalize(path.posix.join(dir, m[1])));
  }
  return out;
}

function selectOwnTests({ tree, roots = TEST_ROOTS, base = 'master' } = {}) {
  const measure = tree;
  const fail = (reason, message) => ({ ok: false, reason, message });
  const resolved = typeof base === 'string' && base && !base.startsWith('-')
    ? gitRead(measure, ['rev-parse', '--verify', '--quiet', base]) : '';
  if (!resolved) {
    return fail('no-base-ref', `own: nothing measured — \`${base}\` does not resolve in ${measure}`);
  }
  const mergeBase = gitRead(measure, ['merge-base', base, 'HEAD']);
  if (!mergeBase) {
    return fail('no-merge-base', `own: nothing measured — no merge base between \`${base}\` and HEAD`);
  }
  const touched = [...new Set([
    ...gitLines(measure, ['diff', '--name-only', '--no-renames', `${mergeBase}..HEAD`]),
    ...gitLines(measure, ['diff', '--name-only', '--no-renames', 'HEAD']),
    ...gitLines(measure, ['ls-files', '--others', '--exclude-standard']),
  ])];
  if (!touched.length) {
    return fail('nothing-touched', `own: nothing to compare — branch equals ${base} and the tree is clean`);
  }
  const live = touched.filter((p) => existsIn(measure, p));
  const changed = live.filter((p) => isPoolPath(p)).sort();
  const sources = live.filter((p) => !isPoolPath(p));
  const seen = new Set(changed);
  const matchers = subjectMatchers(sources);
  const bySubject = [];
  if (matchers.length) {
    for (const t of testPool(measure, roots)) {
      if (seen.has(t)) continue;
      let text = '';
      try {
        text = fs.readFileSync(path.join(measure, t), 'utf8');
      } catch {
        continue;
      }
      const targets = relPathTargets(t, text);
      const hit = matchers.some(
        (m) => (m.stem !== null && targets.has(m.stem))
          || targets.has(m.rel)
          || (m.literal && text.includes(m.rel))
          || (m.joined !== null && m.joined.test(text))
          || (m.base !== null && (text.includes(`'${m.base}'`) || text.includes(`"${m.base}"`))),
      );
      if (!hit) continue;
      bySubject.push(t);
      seen.add(t);
    }
  }
  for (const rel of touched) {
    for (const t of ownTreeReaders(rel)) {
      if (seen.has(t) || !existsIn(measure, t)) continue;
      bySubject.push(t);
      seen.add(t);
    }
  }
  const scanners = [];
  for (const s of OWN_SCANNERS) {
    if (seen.has(s) || !existsIn(measure, s)) continue;
    scanners.push(s);
    seen.add(s);
  }
  const files = [...changed, ...bySubject, ...scanners];
  return {
    ok: true,
    base: mergeBase,
    files,
    changed,
    bySubject,
    scanners,
    counts: `${files.length} files: ${changed.length} changed, `
      + `${bySubject.length} by subject, ${scanners.length} scanners`,
    locked: files.some((f) => LOCK_BOUND.includes(f)),
  };
}

function selectSet(measure, roots = TEST_ROOTS) {
  const r = selectOwnTests({ tree: measure, roots, base: 'master' });
  if (!r.ok) emit(`[${LEAF}] ${r.message}`, 1, 200);
  return { files: r.files, counts: r.counts, locked: r.locked };
}

function readIfFile(p) {
  try {
    return fs.readFileSync(p);
  } catch {
    return null;
  }
}

function seatWrapped(argv, env) {
  const raw = env.CLODEX_SEAT_WRAP;
  if (!raw) return { argv, env };
  const wrap = JSON.parse(raw);
  const out = { ...env };
  delete out.CLODEX_SEAT_WRAP;
  for (const name of wrap.env || []) delete out[name];
  out.CLODEX_SEAT_SANDBOXED = '1';
  return { argv: [...wrap.argv, ...argv], env: out };
}

function omittedNote(stdout) {
  const names = [];
  const OMIT_RE = /^OMIT: (\S+) (.+)$/gm;
  for (let m = OMIT_RE.exec(stdout); m; m = OMIT_RE.exec(stdout)) names.push(m[2]);
  if (!names.length) return { count: 0, note: '', short: '', brief: '', names: '', none: false };
  let shown = names[0];
  let fit = 1;
  while (fit < names.length && `${shown}; ${names[fit]}`.length <= 900) shown = `${shown}; ${names[fit++]}`;
  const list = ` (ps cannot start): ${shown}${fit < names.length ? `; +${names.length - fit} more` : ''}`;
  const short = `, ${names.length} omitted in the seat sandbox`;
  const brief = `, ${names.length} omitted (sandbox)`;
  return { count: names.length, note: `${short}${list}`, short, brief, names: list, none: /^NO RUNNABLE TESTS:/m.test(stdout) };
}

function teamEnvOf(env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return {};
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => typeof v === 'string' && !k.startsWith('CLODEX_')));
}

function reexecInMeasured(measure, rawStdin, routeEnv, teamEnv = {}) {
  if (process.env.CLODEX_RUN_TESTS_REEXEC === '1') return false;
  const theirs = path.join(measure, 'scripts', 'clodex-run-tests.js');
  const theirBytes = readIfFile(theirs);
  if (!theirBytes) return false;
  const ourBytes = readIfFile(__filename);
  if (ourBytes && theirBytes.equals(ourBytes)) return false;
  const wrapped = seatWrapped([process.execPath, theirs], { ...ledgerEnv({ ...process.env, ...teamEnv, CLODEX_RUN_TESTS_REEXEC: '1' }), ...routeEnv, ELECTRON_RUN_AS_NODE: '1' });
  spawnGrouped(wrapped.argv[0], wrapped.argv.slice(1), {
    cwd: ROOT,
    input: rawStdin,
    stdio: ['pipe', 'inherit', 'inherit'],
    env: wrapped.env,
  }, (res) => {
    if (res.error) emit(`[${LEAF}] own: re-exec of ${theirs} failed: ${res.error.message}`, 1, 400);
    if (res.status === null) {
      emit(`[${LEAF}] own: re-exec of ${theirs} failed: killed by ${res.signal || 'an unknown signal'}`, 1, 400);
    }
    process.exit(res.status);
  });
  return true;
}

function wallShow(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function laneRefusal() {
  const refuse = (why) => emit(`[${LEAF}] refused, nothing measured: ${why}`, 1, 300);
  if (typeof payload.lane !== 'string' || !payload.lane) refuse(`lane must be a lane name — ${JSON.stringify(payload.lane)}`.slice(0, 200));
  for (const k of ['files', 'scope', 'shots', 'local']) {
    if (Object.prototype.hasOwnProperty.call(payload, k)) refuse(`lane runs the lane's own command — drop "${k}"`);
  }
  if (!CHANNEL) refuse('a lane runs only on the team\'s test runner, through the host, and this call has no host channel');
  if (!gitRead(measure, ['rev-parse', 'HEAD'])) refuse('a lane run needs a clean tree at a commit and git could not read HEAD');
  const dirty = gitRead(measure, ['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean).length;
  if (dirty) refuse(`a lane run needs a clean tree — ${dirty} uncommitted or untracked path${dirty === 1 ? '' : 's'}; commit first, since the reply names the commit tested`);
}

function laneGreen(stdout, pass, fail, tests, wallMs) {
  let skipped = null;
  const SKIPPED_RE = /^(?:#|ℹ)?\s*skipped:? (\d+)(?: .*)?$/gim;
  for (let m = SKIPPED_RE.exec(stdout); m; m = SKIPPED_RE.exec(stdout)) skipped = m[1];
  const sha = laneReply && laneReply.sha ? laneReply.sha : 'unknown';
  emit(`[${LEAF}] lane ${payload.lane} on ${(laneReply && laneReply.runner) || '?'} at ${sha}: pass ${pass}, fail ${fail}, tests ${tests}${skipped != null ? `, skipped ${skipped}` : ''}, ${Math.round(wallMs / 1000)}s wall`, 0);
}

function lockRefusal(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/another suite run is already going/.test(lines[i])) return lines[i].replace(/^run-tests: /, '');
  }
  return null;
}

module.exports = { selectOwnTests, seatWrapped, omittedNote, TEST_ROOTS, OWN_SCANNERS, OWN_TREE_READERS, ownTreeReaders, failureRows, isPoolPath, testPool, hostTestRoots, envDroppedLine, recordedTotals, SHOT_NAME_RE, localShotsLine, runtimeFor, reducedWorkers };
if (require.main !== module) return;

const CHANNEL = typeof process.send === 'function';
const rawStdin = readStdin();
const payload = parsePayload(rawStdin);
const measure = resolveMeasure(payload);
const hasLane = Object.prototype.hasOwnProperty.call(payload, 'lane');
if (hasLane) laneRefusal();
if (!CHANNEL && reexecInMeasured(measure, rawStdin, {})) return;
const runner = path.join(measure, 'scripts', 'run-tests.js');

const hasScope = Object.prototype.hasOwnProperty.call(payload, 'scope');
const hasFiles = Object.prototype.hasOwnProperty.call(payload, 'files');
if (hasFiles && hasScope) {
  emit(`[${LEAF}] refused, nothing measured: files replaces scope — drop "scope" ${JSON.stringify(payload.scope)}`, 1, 180);
}
const hasShots = Object.prototype.hasOwnProperty.call(payload, 'shots');
if (hasShots && (typeof payload.shots !== 'string' || !payload.shots)) {
  emit(`[${LEAF}] refused, nothing measured: shots must be a non-empty directory path — ${JSON.stringify(payload.shots)}`.slice(0, 180), 1);
}
if (hasShots && !hasFiles) {
  emit(`[${LEAF}] refused, nothing measured: shots needs files — name the test files that write them`, 1, 180);
}
const shotsDir = hasShots ? path.resolve(measure, payload.shots) : null;
const hasOutput = Object.prototype.hasOwnProperty.call(payload, 'output');
if (hasOutput && (typeof payload.output !== 'string' || !payload.output || payload.output.length > OUTPUT_PATH_MAX || payload.output.includes('\0'))) {
  emit(`[${LEAF}] refused, nothing measured: output must be a file path of 1 to ${OUTPUT_PATH_MAX} characters — ${JSON.stringify(payload.output)}`.slice(0, 180), 1);
}
if (hasOutput) {
  const at = confineOutput(payload.output, measure);
  if (at.why) emit(`[${LEAF}] refused, nothing measured: output ${at.why}`.slice(0, 300), 1);
}
const hasAlone = Object.prototype.hasOwnProperty.call(payload, 'alone');
if (hasAlone && typeof payload.alone !== 'boolean') {
  emit(`[${LEAF}] refused, nothing measured: alone must be true or false`, 1, 180);
}
const scope = hasFiles ? 'own' : hasScope ? payload.scope : 'full';
if (scope !== 'full' && scope !== 'own') {
  emit(
    `[${LEAF}] refused, nothing measured: scope must be "full" or "own" — ${JSON.stringify(scope)}`,
    1,
    180,
  );
}
const named = hasFiles ? namedSet(measure, payload.files) : null;

if (!fs.existsSync(runner)) {
  emit(
    `[${LEAF}] no test runner at ${runner} — nothing measured (the merge gate needs the same file)`,
    1,
  );
}

const selected = named || (scope === 'own' ? selectSet(measure, hostTestRoots(process.env.CLODEX_SUITE_TEST_ROOTS)) : null);
let TAG = named ? `named: ${named.files.length} file${named.files.length === 1 ? '' : 's'}: `
  : scope === 'own' ? 'own: ' : '';
let laneReply = null;

function nothingSelected() {
  const at = new Date().toISOString();
  const id = runId;
  const ledger = suiteLedger(process.env);
  const rows = [{
    id,
    phase: 'start',
    kind: 'hand',
    scope: 'own',
    named: 0,
    ticket: null,
    seat: process.env.CLODEX_SEAT || null,
    tree: measure,
    sha: gitRead(measure, ['rev-parse', 'HEAD']) || null,
    dirty: gitRead(measure, ['status', '--porcelain', '--untracked-files=no']) !== '',
    pid: process.pid,
    where: 'none',
    route: null,
    override: null,
    queuedAt: at,
    startedAt: at,
    ...ledger.mark,
  }, {
    id, phase: 'end', outcome: 'pass', pass: 0, fail: 0, tests: 0, endedAt: at, durationMs: 0, ...ledger.mark,
  }];
  try {
    fs.mkdirSync(path.dirname(ledger.file), { recursive: true });
    fs.appendFileSync(ledger.file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''), { flag: ledger.flag });
  } catch {}
  emit(`[${LEAF}] own: 0 test files selected for this branch (nothing run)`, 0);
}

if (!named && selected && !selected.files.length) nothingSelected();

const headLine = `${gitRead(measure, ['rev-parse', '--abbrev-ref', 'HEAD'])} ${gitRead(measure, ['log', '-1', '--format=%h %s'])}`.trim();
const headBefore = gitRead(measure, ['rev-parse', 'HEAD']);
let startedIso = nowIso();
let startedAt = Date.now();

function reducedWorkers({ lockDir, cores = os.availableParallelism(), kill = (pid) => process.kill(pid, 0) }) {
  let pid = null;
  try { pid = Number(fs.readFileSync(path.join(lockDir, 'pid'), 'utf8').trim()); } catch {}
  if (!(Number.isInteger(pid) && pid > 0)) return null;
  try { kill(pid); } catch (e) { if (e.code !== 'EPERM') return null; }
  return Math.min(Math.max(1, cores - 1), Math.max(2, Math.floor(cores / 3)));
}

function runLocal(routeEnv, teamEnv = {}) {
  startedIso = nowIso();
  startedAt = Date.now();
  const childEnv = {
    ...ledgerEnv({ ...process.env, ...teamEnv }, process.env.CLODEX_RUN_TESTS_REEXEC === '1'),
    ...routeEnv,
    CLODEX_TEST_LOCK_DIR: path.join(ROOT, '.test-digest.lock'),
    CLODEX_TEST_LOCK_WAIT_MS: String(LOCK_WAIT_MS),
    CLODEX_TEST_LOCK_NOTE_FD: '3',
    CLODEX_TEST_WRAPPER_PID: String(process.pid),
    CLODEX_SUITE_RUN_ID: runId,
  };
  if (selected && selected.locked) childEnv.CLODEX_TEST_LOCK = '1';
  else delete childEnv.CLODEX_TEST_LOCK;
  if (selected && !selected.locked) childEnv.CLODEX_TEST_SLOW_ADVISORY = '1';
  else delete childEnv.CLODEX_TEST_SLOW_ADVISORY;
  if (named) childEnv.CLODEX_SUITE_NAMED = String(named.files.length);
  const shotsAt = shotsDir ? localShotsDir() : null;
  if (shotsAt) childEnv.CLODEX_SUITE_SHOTS = shotsAt;
  const shotsBefore = shotsAt ? shotListing(shotsAt) : null;
  tailLine = envDroppedLine(childEnv.CLODEX_SUITE_ENV_DROPPED);
  const runtime = runtimeFor(process.env);
  const workers = selected && !selected.locked ? reducedWorkers({ lockDir: childEnv.CLODEX_TEST_LOCK_DIR }) : null;
  const throttle = workers ? [`--test-concurrency=${workers}`] : [];
  const wrapped = seatWrapped([runtime.bin, runner, '--reporter=dot', ...throttle, ...(selected ? selected.files : [])], { ...childEnv, ...runtime.env });
  spawnGrouped(wrapped.argv[0], wrapped.argv.slice(1), {
    cwd: measure,
    env: wrapped.env,
    stdio: ['pipe', 'pipe', 'pipe', 2],
  }, (res) => {
    digest({ ...res, runtime: runtime.label, workers }, Date.now() - startedAt, shotsAt ? `(${localShotsLine(shotsBefore, shotListing(shotsAt))})` : null);
  });
}

function localShotsDir() {
  const seatDir = seatWorkDir();
  const roots = [measure, seatDir];
  const seatName = seatDir === path.join(HOME_DIR, 'projects') ? 'the Clodex projects directory' : 'the seat work folder';
  const first = confineShotsDir(shotsDir, roots, seatName);
  if (first.why) emit(`[${LEAF}] refused, nothing measured: shots ${first.why}`, 1, 300);
  try {
    fs.mkdirSync(first.dir, { recursive: true });
  } catch (e) {
    emit(`[${LEAF}] refused, nothing measured: shots directory could not be made: ${e.code || e.message}`, 1, 300);
  }
  const checked = confineShotsDir(first.dir, roots, seatName);
  if (checked.why) emit(`[${LEAF}] refused, nothing measured: shots ${checked.why}`, 1, 300);
  return checked.dir;
}

function askHost() {
  const flags = {};
  if (selected && selected.locked) flags.CLODEX_TEST_LOCK = '1';
  if (selected && !selected.locked) flags.CLODEX_TEST_SLOW_ADVISORY = '1';
  let answered = false;
  process.on('disconnect', () => {
    if (answered) return;
    if (hasOutput) outputNote = ' (output not written: result unknown)';
    emit(`[${LEAF}] ${TAG}result unknown — the host closed the suite channel before it answered`, 1, 300);
  });
  process.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (typeof m.progress === 'string') {
      process.stderr.write(`${m.progress.slice(0, 400)}\n`);
      return;
    }
    if (answered) return;
    answered = true;
    if (m.run === 'refused') emit(`[${LEAF}] refused, nothing measured: ${m.why}`, 1, 300);
    if (hasLane && m.run === 'local') emit(`[${LEAF}] refused, nothing measured: the host answered local for lane ${payload.lane}; a lane never runs here`, 1, 300);
    if (hasLane) {
      laneReply = { runner: m.runner || null, sha: typeof m.sha === 'string' && m.sha ? m.sha : null };
      TAG = `lane ${payload.lane} at ${laneReply.sha || 'unknown'}: `;
    }
    if (m.run === 'held') {
      if (hasOutput) outputNote = ' (output not written: not started)';
      emit(`[${LEAF}] ${TAG}not started, nothing measured: a restart is waiting on this host; you will be told when to run it again${m.why ? ` (${m.why})` : ''}`, 1, 400);
    }
    if (m.run === 'local') {
      const routeEnv = { CLODEX_SUITE_ROUTE: String(m.why || '') };
      if (m.override) routeEnv.CLODEX_SUITE_OVERRIDE = String(m.override);
      if (typeof m.note === 'string' && m.note) headSuffix += ` ${m.note.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 300)}`;
      if (Array.isArray(m.envDropped) && m.envDropped.length) {
        routeEnv.CLODEX_SUITE_ENV_DROPPED = JSON.stringify({ envDropped: m.envDropped, ...(m.envDroppedCut === true ? { envDroppedCut: true } : {}) });
      }
      const teamEnv = teamEnvOf(m.env);
      if (reexecInMeasured(measure, rawStdin, routeEnv, teamEnv)) return;
      runLocal(routeEnv, teamEnv);
      return;
    }
    if (m.run !== 'remote' || m.unknown) {
      if (hasOutput) outputNote = ' (output not written: result unknown)';
      if (typeof m.note === 'string' && m.note) headSuffix += ` ${m.note}`;
      emit(`[${LEAF}] ${TAG}result unknown — the suite did not complete on runner ${m.runner || '?'}: ${m.unknown || `unexpected reply ${JSON.stringify(m.run)}`}`, 1, UNKNOWN_DIGEST_MAX);
    }
    adoptRunId(m.runId);
    const hops = Array.isArray(m.moved) && m.moved.length ? [m.moved[0].from, ...m.moved.map((x) => x.to)].join(' -> ') : null;
    const via = m.rerouted && m.rerouted.from ? `(rerouted from ${m.rerouted.from} to ${m.rerouted.to})`
      : hops && m.runner ? `(runner ${m.runner}, moved ${hops})` : m.runner ? `(runner ${m.runner})` : null;
    const box = m.box && typeof m.box === 'object'
      ? `(box ${m.box.isolation || 'unstamped'}${m.box.imageId ? `, image ${String(m.box.imageId).replace(/^sha256:/, '').slice(0, 12)}` : ''})` : null;
    const shots = !shotsDir ? null
      : typeof m.shots === 'string' && m.shots ? `(${m.shots.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 200)})` : '(shots not returned: the host did not answer for them)';
    digest({
      status: m.status, signal: m.signal, stdout: m.stdout, stderr: m.stderr, error: null,
      recorded: m.output === 'unavailable' ? m.recorded : null, unavailable: m.output === 'unavailable',
    }, Date.now() - startedAt, [shots, via, box].filter(Boolean).join(' ') || null, m.note ? String(m.note) : null);
  });
  startedIso = nowIso();
  startedAt = Date.now();
  process.send({
    op: 'suite', measure, scope, files: selected ? selected.files : [], flags, local: payload.local === true,
    ...(named ? { named: true } : {}),
    ...(shotsDir ? { shots: shotsDir } : {}),
    ...(hasAlone ? { alone: payload.alone } : {}),
    ...(hasLane ? { lane: payload.lane } : {}),
  });
}

if (CHANNEL) askHost();
else runLocal({});

function recordedTotals(rec) {
  if (!rec || typeof rec !== 'object' || (rec.outcome !== 'pass' && rec.outcome !== 'fail')) return null;
  const { pass, fail, tests } = rec;
  if (![pass, fail, tests].every((n) => Number.isInteger(n) && n >= 0) || pass + fail > tests) return null;
  return { outcome: rec.outcome, pass, fail, tests };
}

function digest(res, wallMs, note, advisoryNote) {
  const headAfter = gitRead(measure, ['rev-parse', 'HEAD']);
  if (headBefore && headAfter && headAfter !== headBefore) {
    preSuffix = ` (HEAD moved to ${headAfter.slice(0, 9)} during the queue; the suite measured the tree at its start)`;
  }
  const stdout = res.stdout || '';
  const reduced = res.workers ? `${res.workers} workers: suite lock held` : '';
  const bareWall = [wallShow(wallMs), res.runtime].filter(Boolean).join(', ');
  const wall = [bareWall, reduced].filter(Boolean).join(', ');
  const stderr = res.stderr || '';
  if (hasOutput) {
    outputNote = res.unavailable ? ' (output not written: runner output unavailable)' : writeOutput(payload.output, measure, stdout);
  }

  let totals = null;
  const TOTALS_RE = /TOTALS: (\d+) pass, (\d+) fail, (\d+) tests/g;
  for (let m = TOTALS_RE.exec(stdout); m; m = TOTALS_RE.exec(stdout)) totals = m;
  const recorded = totals ? null : recordedTotals(res.recorded);
  if (recorded) {
    totals = [null, recorded.pass, recorded.fail, recorded.tests];
    preSuffix += ' (output unavailable; the counts are the runner\'s record)';
  }
  if (note) headSuffix += ` ${note}`;
  if (advisoryNote) advisory = ` ${advisoryNote}`;
  const code = recorded ? (recorded.outcome === 'pass' && recorded.fail === 0 ? 0 : res.status || 1) : res.status;
  const exitCode = code || 1;

  const hay = `${stdout}\n${stderr}`;

  const keptFor = (count, structured, body = hay) => (preserve({
    measure, head: headLine, startedIso, count, hay: body, structured,
  }) ? ` (${keepShow()})` : '');

  if (!totals) {
    const combined = `${hay}${res.error ? `\n${res.error.message}` : ''}`;
    const lines = combined.split('\n').map((l) => l.trim()).filter(Boolean);
    const refusal = lockRefusal(lines);
    if (refusal) emit(refusal, 1, 200);
    const last = lines.length ? lines[lines.length - 1].slice(0, 160) : '';
    const at = keptFor(`no summary (exit ${code})`, false, combined);
    emit(
      `[${LEAF}] ${TAG}no "TOTALS: <n> pass, <n> fail, <n> tests" line (exit ${code})${at}; last: ${last}`,
      exitCode,
    );
  }

  const pass = Number(totals[1]);
  const fail = Number(totals[2]);
  const tests = Number(totals[3]);
  let skipped = 0;
  const SKIPPED_RE = /^SKIPPED: (\d+)$/gm;
  for (let m = SKIPPED_RE.exec(stdout); m; m = SKIPPED_RE.exec(stdout)) skipped = Number(m[1]);
  const omitted = omittedNote(stdout);
  const plainSkips = skipped - omitted.count > 0 ? `, ${skipped - omitted.count} skipped` : '';

  if (tests === 0) {
    const at = keptFor(`0/0, exit ${code}`, false);
    emit(`[${LEAF}] ${TAG}runner executed ZERO tests (exit ${code})${at}`, 1);
  }
  if (omitted.none) {
    const at = keptFor(`no runnable tests (exit ${code})`, false);
    emit(`[${LEAF}] ${TAG}no runnable tests: every selected test is omitted in the seat sandbox (exit ${code})${at}${omitted.note}`, exitCode);
  }

  if (code === 0 && fail === 0) {
    const breakdown = selected && selected.counts ? ` — ${selected.counts}` : '';
    const ADVISORY_RE = /^SLOW \(advisory, unlocked run\): (\d+)ms (.+)$/gm;
    const advised = [];
    for (let m = ADVISORY_RE.exec(stdout); m; m = ADVISORY_RE.exec(stdout)) {
      const name = m[2].length > 60 ? `${m[2].slice(0, 59)}…` : m[2];
      advised.push(` — SLOW(advisory): ${name} ${m[1]}ms`);
    }
    const slow = advised.slice(0, 3).join('') + (advised.length > 3 ? `; +${advised.length - 3} more` : '');
    if (hasLane) laneGreen(stdout, pass, fail, tests, wallMs);
    emit(`[${LEAF}] ${TAG}${pass}/${tests} green (${wall})${plainSkips}${omitted.short}${breakdown}`, 0, undefined, slow + omitted.names);
  }

  const SLOW_RE = /^SLOW: (?:(\d+)ms (.+)|(stale allowlist entry .+))$/gm;
  const ESCAPED_RE = /^ESCAPES: [1-9]/m;
  if (code !== 0 && fail === 0 && !ESCAPED_RE.test(stdout) && !ESCAPED_RE.test(stderr)) {
    const slow = [];
    for (let m = SLOW_RE.exec(stdout); m; m = SLOW_RE.exec(stdout)) {
      slow.push(m[3] ? m[3] : `${m[2]} ${m[1]}ms`);
    }
    if (slow.length) {
      const shown = slow.slice(0, 3).join('; ') + (slow.length > 3 ? `; +${slow.length - 3} more` : '');
      const at = keptFor(`${pass}/${tests} green, 0 failing — slow gate`, false);
      emit(
        `[${LEAF}] ${TAG}${pass}/${tests} green, 0 failing${omitted.short}${at} — SLOW GATE (not a test failure): ${shown}`
        + ' — a test outside your diff tripping the bar is box load: do not re-run, name it in your report',
        exitCode,
      );
    }
  }

  const names = [];
  const NAME_RE = /^ *✖ (.+?) \(\d+(?:\.\d+)?ms\)\s*$/gm;
  for (let m = NAME_RE.exec(hay); m; m = NAME_RE.exec(hay)) names.push(m[1]);

  const at = keptFor(`${pass}/${tests} green, ${fail} failing (exit ${code})`, true);
  const kept = `[${LEAF}] ${TAG}${pass}/${tests} green, ${fail} failing (${bareWall})${plainSkips}${at}${reduced && ` (${reduced})`}`;
  const cap = reduced ? REPLY_LINE_MAX : 180;
  emit(
    `${kept}${omitted.brief}${names.length ? `: ${names.join('; ')}` : ''}`,
    exitCode,
    KEEP_IN_SEAT_FOLDER ? Math.max(cap, kept.length) : cap,
  );
}
