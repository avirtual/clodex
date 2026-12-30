'use strict';

// tickets-viewer — engine half. The write surface must stay narrow: a plugin can
// reach none of what `[agent:task …]` also does (_advanceSeat, _reconcileTickets,
// COST.json, the lead-only gates).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// MUST NOT require core: §12's lint refuses a require leaving this directory, so
// core utilities are copied in below. A copy drifts SILENTLY — it returns a
// different answer rather than throwing.
//
// COMPARED TO CORE, in test/tickets-viewer-path-parity.test.js: projectDirFor,
// nextTicketId, ticketTitle, extractTaskDir, ticketStarted, ticketTaskDirRefusal,
// resolveTaskDir, ticketTaskDirLine, ticketTaskDirLineFor, closeLine,
// atomicWriteFileSync, stallMsFor, WATCHDOG_MIN_MS, WATCHDOG_MAX_MS,
// parseTeamLedger, rollupTeam, readTeamLedger, heldRefs, mergeMark, flakeMark, ticketStep. Editing one of
// these to disagree with core fails the suite. A symbol NOT on this list may still be tested
// here, but never against core — so a green suite is not evidence that it agrees.
//
// manifestWarning is a deliberate SUBSET of core's validator, so it must never
// be made byte-equal to it.

let clodexHomeOverride = null;

// Latched at the first test override, NEVER cleared: after one, a null override
// means the test tree is GONE, not that we are in production, so writes refuse
// rather than landing in the operator's real ~/.clodex.
let everOverridden = false;

// Honours CLODEX_HOME because core's REGISTRY_DIR does (clodex-paths.js
// defaultClodexHome), re-derived only because a plugin cannot require core.
function clodexHome() {
  return path.join(clodexHomeOverride || process.env.CLODEX_HOME || path.join(os.homedir(), '.clodex'));
}

function teamsRoot() {
  return path.join(clodexHome(), 'teams');
}

function projectsRoot() {
  return path.join(clodexHome(), 'projects');
}

// The sha256 is over the RESOLVED path: a "cleaner" realpath here hashes a
// symlink's target and points the board at a directory nobody wrote.
function projectDirFor(root, projectPath) {
  const real = path.resolve(projectPath);
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 8);
  return path.join(root, 'projects', `${path.basename(real)}-${hash}`);
}

function nextTicketId(tickets, floor = 0) {
  let max = Number.isSafeInteger(floor) && floor > 0 ? floor : 0;
  for (const t of tickets || []) {
    const m = /^t(\d+)$/.exec(t && t.id);
    if (m) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  return `t${max + 1}`;
}

function ticketTitle(specText) {
  const lines = String(specText == null ? '' : specText).split('\n');
  for (const line of lines) {
    const t = line.trim();
    if (t) return t.length > 80 ? `${t.slice(0, 77)}…` : t;
  }
  return '(untitled)';
}

// Absolute form FIRST, because `tasks/` appears inside it — bare-first truncates an
// absolute path to its tail. Earliest LINE wins: one match over the whole text
// would apply abs-before-rel globally.
function extractTaskDir(specText) {
  const lines = String(specText == null ? '' : specText).split('\n');
  for (const line of lines) {
    const abs = line.match(/(?:~|\/)[A-Za-z0-9._/-]*\/tasks\/[A-Za-z0-9._/-]+/);
    if (abs) return abs[0];
    const m = line.match(/tasks\/[A-Za-z0-9._/-]+/);
    if (m) return m[0];
  }
  return null;
}

// Keep every arm — the ABSENT-key one is the legacy shape and the easy one to drop:
// those records were all dispatched, so reading them as unstarted empties the
// stalled column of the oldest tickets.
function ticketStarted(ticket) {
  if (!ticket) return false;
  if (ticket.startedAt != null) return true;
  if (ticket.role || (ticket.worktree && ticket.worktree.path)) return true;
  if (!Object.prototype.hasOwnProperty.call(ticket, 'startedAt')) return !ticket.parked;
  return false;
}

// `assign` below is the other dispatch door: without this copy the same act is
// refused when typed and allowed when clicked. The SENTENCE is as load-bearing as
// the predicate — it carries the fix instruction.
function ticketTaskDirRefusal(team, ticket, verb, reSend) {
  if (ticket.taskDir) return null;
  // Core's `team.solo` is never persisted; "no team names this project" is the
  // observable equivalent. A solo ticket mints no worktree, so it cannot reach the
  // refusal this gate prevents.
  if (team && team.solo) return null;
  // A re-send is a redelivery — refusing it strands a respawned seat's recovery.
  if (reSend) return null;
  // `respec`, not `reject`: the ticket is still OPEN here.
  return `ticket ${ticket.id} has no task dir, so nothing was ${verb === 'start' ? 'started' : 'assigned'} — its spec names no \`tasks/…\` path on any line, `
    + `and the review step has nowhere to write its diff. Nothing was changed. `
    + `Fix: re-file it with the artifact dir on the spec's first line, or \`[agent:task respec ${ticket.id}]\` <the corrected spec> to replace it in place.`;
}

function writeAllSync(fd, data, label) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let written = 0;
  while (written < buf.length) {
    const n = fs.writeSync(fd, buf, written, buf.length - written);
    if (!(n > 0)) {
      const err = new Error(`short write: ${written}/${buf.length} bytes to ${label}`);
      err.code = 'ENOSPC';
      throw err;
    }
    written += n;
  }
  return written;
}

// Not simplifiable to a writeFileSync: the board is one JSON array rewritten whole,
// so a torn write truncates the entire registry. Temp in the SAME directory (rename
// is atomic only within a volume), and fsync the DIRECTORY too — the rename must be
// durable, not just the bytes.
function atomicWriteFileSync(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW = 0 } = fs.constants;
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    try {
      writeAllSync(fd, data, filePath);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
  let dfd;
  try {
    dfd = fs.openSync(dir, 'r');
    fs.fsyncSync(dfd);
  } catch (_) {} finally {
    if (dfd !== undefined) { try { fs.closeSync(dfd); } catch (_) {} }
  }
}

function openAppend(file, { read = false, mode = 0o600 } = {}) {
  const { O_RDWR, O_WRONLY, O_CREAT, O_APPEND, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try { fd = fs.openSync(file, (read ? O_RDWR : O_WRONLY) | O_CREAT | O_APPEND | O_NOFOLLOW | O_NONBLOCK, mode); } catch (e) {
    if (e.code === 'ELOOP') return { refused: 'link' };
    if (e.code === 'ENXIO') return { refused: 'not-regular' };
    throw e;
  }
  let refused = 'unread';
  try {
    const st = fs.fstatSync(fd);
    refused = !st.isFile() ? 'not-regular' : st.nlink !== 1 ? 'hard-link' : null;
  } finally { if (refused) fs.closeSync(fd); }
  return refused ? { refused } : { fd };
}

const TICKETS_FILE = 'tickets.json';
const ARCHIVE_FILE = 'tickets-archive.jsonl';
const ARCHIVE_META_FILE = 'tickets-archive.meta.json';

function readArchiveMaxId(boardDir) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(boardDir, ARCHIVE_META_FILE), 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return 0;
    throw e;
  }
  try {
    const meta = JSON.parse(raw);
    const maxId = meta && meta.maxId;
    if (Number.isSafeInteger(maxId) && maxId >= 0) return maxId;
  } catch (_) {}
  return 0;
}

const archiveScanCache = new Map();

function scanArchiveAt(boardDir) {
  const file = path.join(boardDir, ARCHIVE_FILE);
  let st = null;
  try { st = fs.statSync(file); } catch (_) { st = null; }
  const hit = archiveScanCache.get(file);
  if (st && hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.scan;
  archiveScanCache.delete(file);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { rows: new Map(), lastArchived: new Map(), maxId: 0 };
    throw e;
  }
  const rows = new Map();
  const lastArchived = new Map();
  let maxId = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    if (!rec || typeof rec !== 'object') continue;
    if (rec.op === 'archive' && rec.row && typeof rec.row === 'object' && typeof rec.row.id === 'string' && rec.row.id) {
      rows.set(rec.row.id, rec.row);
      lastArchived.set(rec.row.id, rec.row);
      const m = /^t(\d+)$/.exec(rec.row.id);
      if (m && Number(m[1]) > maxId) maxId = Number(m[1]);
    } else if (rec.op === 'restore' && typeof rec.id === 'string' && rec.id) rows.delete(rec.id);
  }
  const scan = { rows, lastArchived, maxId };
  if (st) archiveScanCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, scan });
  return scan;
}

function withHistory(boardDir, read) {
  if (!read.ok) return read;
  let lastArchived;
  try {
    lastArchived = scanArchiveAt(boardDir).lastArchived;
  } catch (e) {
    return { ok: false, error: `could not read ${ARCHIVE_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }
  if (!lastArchived.size) return read;
  const onBoard = new Set(read.tickets.map((t) => t.id));
  return { ...read, tickets: read.tickets.concat([...lastArchived.values()].filter((t) => !onBoard.has(t.id))) };
}

function restoreInto(tickets, boardDir, id) {
  if (tickets.some((t) => str(t.id) === id)) return null;
  const scan = scanArchiveAt(boardDir);
  const archived = scan.lastArchived.get(id);
  if (!archived) return null;
  if (scan.rows.has(id)) {
    const file = path.join(boardDir, ARCHIVE_FILE);
    let text = `${JSON.stringify({ op: 'restore', at: new Date().toISOString(), id })}\n`;
    const { fd, refused } = openAppend(file, { read: true, mode: 0o666 });
    if (refused) {
      if (host && host.log) host.log.error(`ticket file refused (${refused}): ${ARCHIVE_FILE}`);
      throw new Error(`refused (${refused})`);
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size > 0) {
        const tail = Buffer.alloc(1);
        fs.readSync(fd, tail, 0, 1, size - 1);
        if (tail[0] !== 0x0a) text = `\n${text}`;
      }
      writeAllSync(fd, text, file);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  const row = JSON.parse(JSON.stringify(archived));
  tickets.push(row);
  return row;
}
// A directory under teams/ is a team only when it carries this, or every stray
// directory lists as an empty team.
const TEAM_FILE = 'team.json';
// A HINT: one that exists may name a path that no longer hashes to the directory
// holding it. Verified before believed — projectRootFor.
const PROJECT_FILE = '.project';

// A name no session can hold: borrowing a seat's would attribute the operator's
// decision to an agent.
const VIEWER_ACTOR = 'viewer';

// Denies BY NAME the two beliefs that have left finished tickets open — that closing
// needs an exec grant, and that a report-shaped dm closes one.
const closeLine = (id) => `CLOSE WITH: [agent:task done ${id}] <your report> — one intent, at the end: it delivers the report to the lead AND marks the ticket done. `
  + `It is a line you emit yourself, like any [agent:…] intent — NOT an exec command, and nothing needs to be granted for it. `
  + `A dm carrying your report does NOT close the ticket: the ticket stays open, and everything downstream of the close (tree verify, review) never runs.\n`;

// Positive containment, never a name pattern: `.` and `..` are spelled entirely in
// legal name characters, so no charset filter can reject them.
function confine(root, name) {
  if (typeof root !== 'string' || !root) return null;
  if (typeof name !== 'string' || !name) return null;
  const dir = path.resolve(root, name);
  if (path.dirname(dir) !== path.resolve(root)) return null;
  return dir;
}

// Split out because `confineUnder` needs the FATAL form: an escaping segment must
// abort the walk, not return a null the loop would then resolve against.
function confineOrThrow(root, name, label = 'name') {
  const dir = confine(root, name);
  if (dir === null) throw new Error(`invalid ${label}: ${name}`);
  return dir;
}

// Copied WHOLE, not narrowed to a "good enough" version: `taskDir` is spec TEXT an
// agent wrote, rendered into a dispatch a hand then cds into. path-confine admits
// ONE segment, so the walk is segment by segment: a target outside the root
// produces leading `..` segments, each failing the direct-child test at the step
// that introduces it.
function confineUnder(root, target) {
  const base = path.resolve(root);
  const rel = path.relative(base, path.resolve(target));
  if (!rel) throw new Error(`invalid taskDir: ${base} is not a task dir`);
  let cur = base;
  for (const seg of rel.split(path.sep)) cur = confineOrThrow(cur, seg, 'taskDir segment');
  return cur;
}

// CLOSED, never "any short alnum tail": a dir named `round.2` or `v2.beta` is a
// directory, and eating its last level names one a level up where nothing looks.
const FILE_TAIL_RE = /\.(?:md|json|txt|log|patch|diff)$/i;
function stripFileTail(p) {
  const parts = p.split(path.sep);
  const i = parts.lastIndexOf('tasks');
  if (i < 0 || parts.length - i < 3) return p;
  if (!FILE_TAIL_RE.test(parts[parts.length - 1])) return p;
  return parts.slice(0, -1).join(path.sep);
}

function resolveTaskDir({ taskDir, projectDir, projectsRoot: root, homedir, workRoot = null }) {
  const raw = String(taskDir == null ? '' : taskDir).trim();
  if (!raw) return null;
  let abs;
  if (raw === '~' || raw.startsWith('~/')) {
    if (!homedir) return null;
    abs = fromWorkRoot(raw, path.join(homedir, raw.slice(1)), root, workRoot);
  } else if (path.isAbsolute(raw)) {
    abs = fromWorkRoot(raw, raw, root, workRoot);
  } else {
    if (!projectDir) return null;
    abs = path.join(projectDir, raw);
  }
  abs = stripFileTail(path.resolve(abs));
  if (!root) return null;
  return fileParentDir(root, confineUnder(root, abs), workRoot);
}

function fromWorkRoot(raw, abs, root, workRoot) {
  if (!workRoot || !root || raw.split(path.sep).includes('..')) return abs;
  const segs = path.relative(workRoot, path.resolve(abs)).split(path.sep);
  return segs.length < 2 || segs[0] === '..' ? abs : path.join(root, ...segs);
}

function fileParentDir(root, p, workRoot) {
  const segs = path.relative(path.resolve(root), p).split(path.sep);
  const i = segs.indexOf('tasks');
  if (i < 0 || segs.length - i < 3) return p;
  const seatSide = (n) => path.join(workRoot, ...segs.slice(0, n));
  try {
    if (workRoot && segs.some((_, n) => n > 0 && !fs.lstatSync(seatSide(n)).isDirectory())) return p;
    if (!fs.lstatSync(workRoot ? seatSide(segs.length) : p).isFile()) return p;
  } catch (_) {
    return p;
  }
  return path.dirname(p);
}

// The WORDING is the deliverable: most live pointers are relative, the repo carries
// a gitignored `tasks/` decoy many collide with by name, and this clause is the only
// thing stopping a hand resolving the pointer against its cwd.
const taskDirRelative = (raw) => !!raw && !raw.startsWith('~') && !path.isAbsolute(raw);

const taskDirRuleClause = (raw) => (taskDirRelative(raw)
  ? ` — the spec's \`${raw}\` is relative to the PROJECT'S ARTIFACT DIR, `
    + `not to your cwd, and a same-named directory inside the repo is NOT it. `
    + `This is the directory itself (the pointer may name a file inside it); it may not exist yet, `
    + `and its absence is not evidence that there is no artifact.`
  : '');
const TICKET_ID_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const taskDirCreateClause = ` So create it rather than working without one.`;
const ticketTaskDirLine = (dir, raw) => {
  const rule = taskDirRuleClause(raw);
  return `TASK DIR: ${dir}${rule}${rule ? taskDirCreateClause : ''}\n`;
};

const SEAT_DIR_RULE = ' — use this path as it stands: it is not under your cwd, and a same-named directory inside the repo is NOT it. '
  + 'It is the directory itself, even where the spec writes another path or a file inside it; it may not exist yet, '
  + 'and its absence is not evidence that there is no artifact.';

function seatWorkBase() {
  return (host && host.paths && host.paths.seatWorkRoot) || null;
}

function seatWorkRefusal(ticket, assignee, reSend) {
  const ask = host && host.paths && host.paths.seatWorkRefusal;
  return !reSend && typeof ask === 'function' ? ask(ticket, assignee, 'assign') : null;
}

function byIdPointerOf(ticket) {
  return ticket && ticket.done === 'report' && TICKET_ID_RE.test(str(ticket.id)) ? `tasks/${ticket.id}` : '';
}

function taskPointerOf(ticket) {
  return str(ticket && ticket.taskDir).trim() || (seatWorkBase() ? byIdPointerOf(ticket) : '');
}

function loopPointerOf(ticket) {
  return taskPointerOf(ticket) || byIdPointerOf(ticket);
}

function seatSideDir(dir) {
  const base = seatWorkBase();
  return base && dir ? path.join(base, path.relative(projectsRoot(), dir)) : dir;
}

// The outer `rule ?` guard is NOT a redundant recomputation of the clause inside
// `ticketTaskDirLine`: it suppresses the WHOLE line for an already-placed pointer.
// A refusing taskDir drops the line rather than throwing — a dispatch must not die
// over a display line.
function ticketTaskDirLineFor(projectDir, ticket) {
  const split = !!seatWorkBase();
  const raw = taskPointerOf(ticket);
  if (!raw) return '';
  let dir = null;
  try {
    dir = resolveTaskDir({
      taskDir: raw,
      projectDir,
      projectsRoot: projectsRoot(),
      workRoot: seatWorkBase(),
      homedir: os.homedir(),
    });
  } catch (_) {
    return '';
  }
  if (!dir) return '';
  if (split) return `TASK DIR: ${seatSideDir(dir)}${SEAT_DIR_RULE}${taskDirCreateClause}\n`;
  const rule = taskDirRuleClause(raw);
  return rule ? ticketTaskDirLine(dir, raw) : '';
}

// Core's TICKET_STALL_MS: a board calling a ticket stalled on a different
// threshold than the nudge uses contradicts the nudge the lead already saw.
const DEFAULT_STALL_MS = 30 * 60 * 1000;

// team.json is agent-writable and every other consumer clamps via loadManifest,
// which this plugin cannot reach — so it clamps itself. `1e400` parses to Infinity,
// a number greater than zero, and an unclamped board would never call anything
// stalled while core kept nudging.
const WATCHDOG_MIN_MS = 5 * 60 * 1000;
const WATCHDOG_MAX_MS = 7 * 24 * 60 * 60 * 1000;

const RECENT_DONE_MS = 24 * 60 * 60 * 1000;
const RECENT_DONE_CAP = 10;
const UNFINISHED_DONE_MS = 14 * 24 * 60 * 60 * 1000;

let host = null;

// NOT tickets-store's `load()`, which answers `[]` for a missing file, an unreadable
// one, invalid JSON and a non-array alike: since this file WRITES, saving an array
// rebuilt from that `[]` erases the registry it failed to parse. A missing file is
// the one read failure that genuinely IS empty.
function readTicketsAt(boardDir) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(boardDir, TICKETS_FILE), 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, tickets: [], malformed: 0 };
    return { ok: false, error: `could not read ${TICKETS_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return { ok: false, error: `${TICKETS_FILE} is not valid JSON` };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: `${TICKETS_FILE} does not contain a ticket array` };
  }
  const tickets = parsed.filter((t) => t && typeof t === 'object' && !Array.isArray(t));
  // Counted, not dropped: a registry half-eaten by a hand-edit would otherwise
  // render as a shorter but perfectly healthy board.
  return { ok: true, tickets, malformed: parsed.length - tickets.length };
}

function readTickets(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot) {
    return { ok: false, error: `cannot locate ${TICKETS_FILE}: no project root` };
  }
  return readTicketsAt(projectDirFor(clodexHome(), projectRoot));
}

// Reading the file IS the existence probe, never an existsSync: that answers false
// for EACCES, EPERM and ELOOP alike, making a team nobody can read
// indistinguishable from one that was never created.
function readManifest(teamDir) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(teamDir, TEAM_FILE), 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { missing: true };
    return { error: `could not read ${TEAM_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }
  let m;
  try {
    m = JSON.parse(raw);
  } catch (_) {
    return { manifest: null, warning: `${TEAM_FILE} is not valid JSON — core would refuse this team` };
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { manifest: null, warning: `${TEAM_FILE} does not contain an object — core would refuse this team` };
  }
  return { manifest: m, warning: manifestWarning(m) };
}

// A deliberate SUBSET of core's loadManifest checks, one-directional: what it names,
// core also rejects; what it misses renders with no warning. It must never call a
// manifest good.
function manifestWarning(m) {
  if (typeof m.root !== 'string' || !path.isAbsolute(m.root)) return `${TEAM_FILE} "root" is not an absolute path — core would refuse this team`;
  if (typeof m.lead !== 'string' || !m.lead) return `${TEAM_FILE} "lead" is not a seat name — core would refuse this team`;
  const roles = m.roles;
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) return `${TEAM_FILE} "roles" is not an object — core would refuse this team`;
  if (!('lead' in roles)) return `${TEAM_FILE} has no "lead" role — core would refuse this team`;
  return null;
}

function stallMsFor(manifest) {
  const raw = manifest && manifest.watchdogMs;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return DEFAULT_STALL_MS;
  return Math.min(WATCHDOG_MAX_MS, Math.max(WATCHDOG_MIN_MS, raw));
}

// Hashes each manifest's root FORWARD: a project key is not invertible. A root
// claimed by two teams keeps the FIRST in sorted order, so the pick is stable rather
// than readdir-order dependent.
function teamIndex() {
  const out = new Map();
  let entries;
  try {
    entries = fs.readdirSync(teamsRoot(), { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const d of entries.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!d.isDirectory()) continue;
    const man = readManifest(path.join(teamsRoot(), d.name));
    const root = man.manifest && man.manifest.root;
    if (typeof root !== 'string' || !root) continue;
    const key = path.basename(projectDirFor(clodexHome(), root));
    if (!out.has(key)) out.set(key, { team: d.name, root, manifest: man.manifest, warning: man.warning || '' });
  }
  return out;
}

// The ORDER is the point: a team manifest is core's and authoritative, while
// `.project` is believed only when it still hashes to the directory holding it —
// one naming another path is a stale file left by a moved checkout.
function projectRootFor(key, known) {
  if (known && known.root) return known.root;
  let raw;
  try {
    raw = fs.readFileSync(path.join(projectsRoot(), key, PROJECT_FILE), 'utf8');
  } catch (_) {
    return '';
  }
  let m;
  try {
    m = JSON.parse(raw);
  } catch (_) {
    return '';
  }
  const p = m && typeof m.path === 'string' ? m.path : '';
  if (!p) return '';
  return path.basename(projectDirFor(clodexHome(), p)) === key ? p : '';
}

function str(v) {
  return v == null ? '' : String(v);
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const COST_FILE = 'COST.json';
const REVIEW_COST_FILE = 'REVIEW-COST.jsonl';
const TEAM_LEDGER_FILE = 'cost.jsonl';

function round6(v) { return Math.round((Number.isFinite(v) ? v : 0) * 1e6) / 1e6; }
function finite(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }

function parseTeamLedger(text) {
  const rows = [];
  let malformed = 0;
  for (const line of String(text == null ? '' : text).split('\n')) {
    if (!line.trim()) continue;
    let o = null;
    try { o = JSON.parse(line); } catch { malformed++; continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.kind !== 'string') { malformed++; continue; }
    rows.push(o);
  }
  return { rows, malformed };
}

function readTeamLedger(teamDir) {
  if (!teamDir) return { rows: [], malformed: 0, error: 'no team directory' };
  let text;
  try {
    text = fs.readFileSync(path.join(teamDir, TEAM_LEDGER_FILE), 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { rows: [], malformed: 0, error: null };
    return { rows: [], malformed: 0, error: (e && e.message) || 'unreadable' };
  }
  return { ...parseTeamLedger(text), error: null };
}

function rollupTeam(rows) {
  const usd = { tickets: 0, reviews: 0, standing: 0, total: 0 };
  const counts = { tickets: 0, reviews: 0, standing: 0, unattributed: 0, unpriced: 0 };
  const byTicket = new Map();
  const byRole = new Map();
  let since = null;
  const bump = (role, amount) => {
    const key = role || '(no role)';
    byRole.set(key, round6((byRole.get(key) || 0) + amount));
  };
  const entryFor = (id) => {
    if (!id) return null;
    if (!byTicket.has(id)) byTicket.set(id, { hand: null, attribution: null, reviews: [], total: null });
    return byTicket.get(id);
  };
  const atOf = (r) => { const v = finite(r.at); return v === null ? -Infinity : v; };
  const newest = new Map();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || typeof r !== 'object' || r.kind !== 'ticket' || !r.ticket) continue;
    const prev = newest.get(r.ticket);
    if (!prev || atOf(r) >= atOf(prev)) newest.set(r.ticket, r);
  }
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || typeof r !== 'object') continue;
    const at = finite(r.at);
    if (at !== null && (since === null || at < since)) since = at;
    const amount = finite(r.usd);
    if (r.kind === 'ticket') {
      if (r.ticket && newest.get(r.ticket) !== r) continue;
      counts.tickets++;
      const exact = amount !== null && r.attribution !== 'seat-lifetime';
      if (exact) { usd.tickets = round6(usd.tickets + amount); bump(r.role, amount); }
      else counts.unattributed++;
      const e = entryFor(r.ticket);
      if (e) {
        e.hand = exact ? amount : null;
        e.attribution = r.attribution || 'unknown';
        e.requests = finite(r.requests);
        e.seat = r.seat || null;
      }
    } else if (r.kind === 'review') {
      counts.reviews++;
      if (amount !== null) { usd.reviews = round6(usd.reviews + amount); bump('review', amount); }
      else counts.unpriced++;
      const e = entryFor(r.ticket);
      if (e) e.reviews.push({ round: finite(r.round), usd: amount, verdict: r.verdict || null });
    } else if (r.kind === 'seat') {
      counts.standing++;
      if (amount !== null) { usd.standing = round6(usd.standing + amount); bump(r.role, amount); }
      else counts.unpriced++;
    }
  }
  usd.total = round6(usd.tickets + usd.reviews + usd.standing);
  for (const e of byTicket.values()) {
    const priced = e.reviews.filter((x) => x.usd !== null);
    if (e.hand === null && !priced.length) { e.total = null; continue; }
    e.total = round6((e.hand || 0) + priced.reduce((a, x) => a + x.usd, 0));
  }
  return { usd, counts, byTicket, byRole, since };
}

function ticketTaskDir(t, projectDir) {
  const pointer = loopPointerOf(t);
  if (!pointer || typeof projectDir !== 'string' || !projectDir) return null;
  try {
    return resolveTaskDir({
      taskDir: pointer,
      projectDir,
      projectsRoot: projectsRoot(),
      workRoot: seatWorkBase(),
      homedir: os.homedir(),
    });
  } catch (_) {
    return null;
  }
}

function ticketCost(t, projectDir) {
  const state = str(t && t.state);
  if (state === 'done' || state === 'cancelled') {
    const dir = ticketTaskDir(t, projectDir);
    if (!dir) return null;
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, COST_FILE), 'utf8')); } catch (_) { rec = null; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
    let reviewsUsd = null;
    let rounds = 0;
    try {
      const parsed = parseTeamLedger(fs.readFileSync(path.join(dir, REVIEW_COST_FILE), 'utf8'));
      for (const row of parsed.rows) {
        rounds++;
        const v = finite(row.usd);
        if (v !== null) reviewsUsd = round6((reviewsUsd || 0) + v);
      }
    } catch (_) {}
    const attribution = (rec.sessions && rec.sessions.attribution) || 'unknown';
    return {
      usd: attribution === 'seat-lifetime' ? null : finite(rec.usd),
      reviewsUsd,
      rounds,
      attribution,
      live: false,
    };
  }
  if (!ticketStarted(t) || t.parked === true) return null;
  const seat = str(t && t.assignee);
  if (!seat || !host || !host.telemetry) return null;
  let snap = null;
  try { snap = host.telemetry.snapshot(seat); } catch (_) { return null; }
  const usd = snap && snap.cost ? finite(snap.cost.usd) : null;
  if (usd === null) return null;
  return { usd, reviewsUsd: null, rounds: 0, attribution: 'live', live: true };
}

function shape(t, now, stallMs, projectDir = null, marks = null) {
  const openedAt = num(t.openedAt);
  // `??`, not `||`: a timestamp of 0 is not "no timestamp", and num() has already
  // turned every genuinely absent value into null.
  const lastActivityAt = num(t.lastActivityAt) ?? openedAt;
  const quietMs = lastActivityAt === null ? null : Math.max(0, now - lastActivityAt);
  // `shownFor` prefers the ROLE: core re-pins `assignee` to a concrete seat at
  // delivery, so rendering it raw names a seat where both boards name the role.
  const assignee = str(t.assignee);
  const role = str(t.role);
  return {
    id: str(t.id) || '(no id)',
    title: str(t.title) || '(untitled)',
    role,
    shownFor: role || assignee,
    // Uncapped: the editor reads this field, so a truncation here is saved back AS
    // the spec. The renderer caps the HEIGHT in CSS instead.
    spec: str(t.spec),
    state: str(t.state) || '(no state)',
    assignee,
    taskDir: str(t.taskDir),
    opener: str(t.opener),
    closedBy: str(t.closedBy),
    openedAt,
    closedAt: num(t.closedAt),
    lastActivityAt,
    ageMs: openedAt === null ? null : Math.max(0, now - openedAt),
    quietMs,
    nudged: num(t.nudgedAt) !== null,
    // `ticketStarted` is the exemption `assignee` does not cover — `add <role>`
    // writes the ROLE into `assignee`, so a never-dispatched ticket reads as assigned.
    stalled: t.state === 'open' && assignee !== '' && !t.parked && ticketStarted(t)
      && quietMs !== null && quietMs >= stallMs,
    // Kept OUT of the stalled count: a backlog ticket's age is worth seeing, and it
    // is not a stall.
    backlog: assignee === '',
    parked: t.parked === true,
    respecCount: Array.isArray(t.respecs) ? t.respecs.length : 0,
    // Two fields and NOT one merge-state enum: mergeError reads as "needs a human"
    // and a ticket waiting its turn does not, so collapsing them re-merges on the
    // wire what core keeps apart on disk.
    mergeWaiting: str(t.mergeWaiting),
    mergeHomeMin: t.mergeWaiting === 'merging' || t.mergeWaiting === 'testing-candidate' ? homeMin(t.mergeWaitingHome) : null,
    mergeError: str(t.mergeError),
    mergeMark: marks ? marks.mark(t) : null,
    ticketStep: marks ? marks.step(t) : null,
    boxHold: str(t.boxHoldReason),
    cost: ticketCost(t, projectDir),
  };
}

// Per-project read failures do NOT fail the list — one corrupt registry must not
// hide the projects that are fine.
function projects() {
  const root = projectsRoot();
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, projects: [] };
    return { ok: false, error: `could not read ${root} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }

  const teams = teamIndex();
  const out = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const known = teams.get(d.name);
    const row = {
      key: d.name,
      leaf: d.name.replace(/-[0-9a-f]{8}$/, ''),
      root: projectRootFor(d.name, known),
      team: known ? known.team : '',
      warning: known ? known.warning : '',
    };
    const read = readTicketsAt(path.join(root, d.name));
    if (!read.ok) {
      out.push({ ...row, error: read.error });
      continue;
    }
    const now = Date.now();
    const stallMs = stallMsFor(known && known.manifest);
    const open = read.tickets.filter((t) => t.state === 'open').map((t) => shape(t, now, stallMs));
    out.push({
      ...row,
      open: open.length,
      stalled: open.filter((t) => t.stalled).length,
      backlog: open.filter((t) => t.backlog).length,
      parked: open.filter((t) => t.parked).length,
    });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { ok: true, projects: out };
}

// NO team is a normal state, and so is a missing teams/ directory — treating its
// ENOENT as a failure makes the ordinary solo install look broken.
function teams() {
  const root = teamsRoot();
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, teams: [] };
    return { ok: false, error: `could not read ${root} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }

  const out = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const man = readManifest(path.join(root, d.name));
    if (man.missing) continue;
    if (man.error) {
      out.push({ team: d.name, error: man.error });
      continue;
    }
    const troot = man.manifest && man.manifest.root;
    out.push({
      team: d.name,
      root: typeof troot === 'string' ? troot : '',
      project: typeof troot === 'string' && troot ? path.basename(projectDirFor(clodexHome(), troot)) : '',
      warning: man.warning || '',
    });
  }
  out.sort((a, b) => (a.team < b.team ? -1 : a.team > b.team ? 1 : 0));
  return { ok: true, teams: out };
}

// The ONLY place a renderer string becomes a path — every read and write goes
// through it.
function resolveProject(key) {
  const dir = confine(projectsRoot(), key);
  if (dir === null) return { ok: false, error: 'a valid project key is required' };
  // Containment is not existence: `confine` accepts any legal single path
  // component, so without this probe a missing project reads as an empty one.
  let st;
  try {
    st = fs.statSync(dir);
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, error: `no project "${key}" under ${projectsRoot()}` };
    return { ok: false, error: `could not read ${key} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }
  if (!st.isDirectory()) return { ok: false, error: `no project "${key}" under ${projectsRoot()}` };
  return { ok: true, dir };
}

function unfinishedStart(t, step) {
  return step && step.code !== 'done' ? step.since ?? num(t.closedAt) ?? -Infinity : -Infinity;
}

function board(projectKey) {
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;

  const known = teamIndex().get(projectKey);
  const read = withHistory(loc.dir, readTicketsAt(loc.dir));
  if (!read.ok) return known && known.warning ? { ...read, warning: known.warning } : read;

  const now = Date.now();
  const stallMs = stallMsFor(known && known.manifest);
  const all = read.tickets;

  const root = projectRootFor(projectKey, known);
  const marks = markerFor(root, now);

  const open = all
    .filter((t) => t.state === 'open')
    .map((t) => shape(t, now, stallMs, loc.dir, marks))
    // Newest first, NOT quietest-first: the stall flag, the `tv-stalled` class and
    // the header count already surface stalls wherever the row sits.
    .sort((a, b) => {
      if (a.openedAt === b.openedAt) return 0;
      if (a.openedAt === null) return -1;
      if (b.openedAt === null) return 1;
      return b.openedAt - a.openedAt;
    });

  const doneAll = all.filter((t) => t.state === 'done');
  const cancelledAll = all.filter((t) => t.state === 'cancelled');

  // done only: mixing in cancelled gives a number answering neither "what got
  // done" nor "what got dropped".
  const recentAll = doneAll
    .filter((t) => num(t.closedAt) !== null && now - t.closedAt < RECENT_DONE_MS)
    .sort((a, b) => b.closedAt - a.closedAt);
  const unfinished = doneAll
    .filter((t) => unfinishedStart(t, marks.step(t)) > now - UNFINISHED_DONE_MS)
    .sort((a, b) => (num(b.closedAt) ?? 0) - (num(a.closedAt) ?? 0));
  const finished = recentAll.filter((t) => !unfinished.includes(t));
  const shown = finished.slice(0, RECENT_DONE_CAP);
  const recent = [...unfinished, ...shown].map((t) => shape(t, now, stallMs, loc.dir, marks));

  return {
    ok: true,
    project: projectKey,
    root,
    team: known ? known.team : '',
    now,
    stallMs,
    warning: known ? known.warning : '',
    open,
    recent,
    counts: {
      open: open.length,
      backlog: open.filter((t) => t.backlog).length,
      parked: open.filter((t) => t.parked).length,
      done: doneAll.length,
      cancelled: cancelledAll.length,
      recentOver: finished.length - shown.length,
      recentWindowMs: RECENT_DONE_MS,
      unknownState: all.length - open.length - doneAll.length - cancelledAll.length,
      malformed: read.malformed,
    },
  };
}

const VERDICT_RE = /^[ \t]*(?:[-*][ \t]*)?(?:\*\*|__)?[ \t]*\bVERDICT\b\W*\b(ACCEPT|REWORK)\b/im;
const TEXT_CAP = 64 * 1024;
const TEXT_CAP_MARKER = '\n…[truncated]';
const SEARCH_HIT_CAP = 50;
const SNIPPET_CHARS = 160;
const VERDICT_TAIL = '.verdict.md';
const DIFF_TAIL = '.diff';

function parseVerdict(text) {
  const m = VERDICT_RE.exec(String(text == null ? '' : text));
  return m ? m[1].toUpperCase() : null;
}

function capText(text) {
  const s = String(text == null ? '' : text);
  return s.length > TEXT_CAP ? s.slice(0, TEXT_CAP) + TEXT_CAP_MARKER : s;
}

function readInDir(dir, name) {
  if (!dir || !name) return null;
  const file = confine(dir, name);
  if (file === null) return null;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
}

function diffStat(text) {
  if (text == null) return null;
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) { files += 1; continue; }
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { files, added, removed };
}

function roundFileNames(id, n) {
  return { verdictFile: `review-${id}-r${n}${VERDICT_TAIL}`, diffFile: `review-${id}-r${n}${DIFF_TAIL}` };
}

function serveRound(entry, dir, roundNo) {
  const verdictFile = str(entry.verdictFile) || null;
  const diffFile = str(entry.diffFile) || null;
  const verdictRaw = verdictFile === null ? null : readInDir(dir, verdictFile);
  const diffRaw = diffFile === null ? null : readInDir(dir, diffFile);
  return {
    round: num(entry.round) ?? roundNo,
    report: entry.report == null ? null : String(entry.report),
    reportedBy: entry.reportedBy == null ? null : String(entry.reportedBy),
    reportedAt: num(entry.reportedAt),
    verdict: entry.verdict == null ? null : String(entry.verdict),
    mustFix: entry.mustFix == null ? null : String(entry.mustFix),
    reviewedAt: num(entry.reviewedAt),
    verdictFile,
    diffFile,
    verdictText: verdictRaw === null ? null : capText(verdictRaw),
    diffStat: diffStat(diffRaw),
  };
}

function deriveRounds(dir, id) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  const present = new Set(names);
  const prefix = `review-${id}-r`;
  const found = new Set();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    let tail = null;
    if (name.endsWith(VERDICT_TAIL)) tail = name.slice(prefix.length, name.length - VERDICT_TAIL.length);
    else if (name.endsWith(DIFF_TAIL)) tail = name.slice(prefix.length, name.length - DIFF_TAIL.length);
    else continue;
    if (!/^\d+$/.test(tail)) continue;
    found.add(Number(tail));
  }
  return [...found].sort((a, b) => a - b).map((n) => {
    const f = roundFileNames(id, n);
    return {
      round: n,
      verdictFile: present.has(f.verdictFile) ? f.verdictFile : null,
      diffFile: present.has(f.diffFile) ? f.diffFile : null,
    };
  });
}

function roundCount(rec, dir, id) {
  if (Array.isArray(rec.rounds) && rec.rounds.length) {
    return rec.rounds.filter((e) => e && typeof e === 'object' && !Array.isArray(e)).length;
  }
  return dir ? deriveRounds(dir, id).length : 0;
}

function ticketRounds(rec, dir, id) {
  if (Array.isArray(rec.rounds) && rec.rounds.length) {
    return rec.rounds
      .filter((e) => e && typeof e === 'object' && !Array.isArray(e))
      .map((e, i) => serveRound(e, dir, i + 1));
  }
  if (!dir) return [];
  const derived = deriveRounds(dir, id);
  return derived.map((d, i) => serveRound({
    ...d,
    report: i === derived.length - 1 && rec.report != null ? String(rec.report) : null,
    verdict: d.verdictFile === null ? null : parseVerdict(readInDir(dir, d.verdictFile)),
  }, dir, d.round));
}

const EVENT_FIELDS = ['kind', 'by', 'to', 'round', 'verdict', 'cause', 'followUp', 'sha', 'step', 'reason', 'closedOut'];

function eventRow(e) {
  const out = {};
  for (const k of EVENT_FIELDS) {
    const v = e[k];
    if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  out.at = num(e.at);
  return out;
}

function ticketDetail(payload) {
  const projectKey = str(payload && payload.project);
  const id = str(payload && payload.id);
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;
  if (!id) return { ok: false, error: 'a ticket id is required' };

  const read = withHistory(loc.dir, readTicketsAt(loc.dir));
  if (!read.ok) return read;
  const rec = read.tickets.find((t) => str(t.id) === id);
  if (!rec) return { ok: false, error: `no ticket "${id}" on ${projectKey}` };

  let dir = null;
  const pointer = loopPointerOf(rec);
  const given = taskPointerOf(rec);
  if (pointer) {
    try {
      dir = resolveTaskDir({
        taskDir: pointer,
        projectDir: loc.dir,
        projectsRoot: projectsRoot(),
        workRoot: seatWorkBase(),
        homedir: os.homedir(),
      });
    } catch (e) {
      if (given) return { ok: false, error: `ticket ${id}: its task dir does not resolve under ${projectsRoot()} (${(e && e.message) || 'refused'})` };
    }
  }

  const known = teamIndex().get(projectKey);
  const now = Date.now();
  const base = shape(rec, now, stallMsFor(known && known.manifest), loc.dir, markerFor(projectRootFor(projectKey, known), now));
  const mergeRaw = dir === null ? null : readInDir(dir, `merge-${id}.msg`);

  return {
    ok: true,
    ticket: {
      ...base,
      spec: str(rec.spec),
      respecs: Array.isArray(rec.respecs)
        ? rec.respecs
          .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
          .map((r) => ({ at: num(r.at), spec: str(r.spec) }))
        : [],
      events: Array.isArray(rec.events)
        ? rec.events.filter((e) => e && typeof e === 'object' && !Array.isArray(e)).map(eventRow)
        : [],
      report: str(rec.report),
      rounds: ticketRounds(rec, dir, id),
      verifyPhase: verifyPhaseRow(rec),
      mergeMsg: mergeRaw === null ? null : capText(mergeRaw),
      taskDirPath: (given && seatSideDir(dir)) || null,
    },
  };
}

function verifyPhaseRow(rec) {
  const vp = rec && rec.verifyPhase;
  if (!vp || typeof vp !== 'object' || (vp.phase !== 'suite' && vp.phase !== 'reviewer')) return null;
  if (rec.state !== 'done' || (rec.loopStep !== 'verify' && rec.loopStep !== 'review')) return null;
  return { phase: vp.phase, since: num(vp.since), run: vp.phase === 'suite' ? (Number(vp.run) === 2 ? 2 : 1) : null, homeMin: vp.phase === 'suite' ? homeMin(vp.home) : null };
}

const HOLD_CAUSE_WORDS = Object.freeze({
  timeout: 'run cut short',
  'no-totals': 'no result',
  error: 'no result',
  'zero-tests': 'no result, zero tests ran',
  'runner-undecided': 'no result from the runner',
  restart: 'a restart was waiting',
  crash: 'the app stopped before a result',
  'head-moved': 'the branch moved during the run',
  'tree-dirty': 'uncommitted changes in the checkout',
  'red-unattributed': 'red with no failing test named',
  'red-then-other': 'two reds with no failing test in common',
  'red-then-undecided': 'red, then no result',
  'red-reverify': 'red, and not a single merge to undo',
  'trunk-red': 'trunk already red',
  'pre-merge-unmeasured': 'pre-merge tree not measured',
  'revert-failed': 'red, and the revert failed',
  'revert-blocked': 'red, and another suite blocked the revert',
  unexpected: 'loop error',
});

const holdCauseWords = (code) => HOLD_CAUSE_WORDS[code] || String(code || '');

function heldRefs(root, { fs, host, hostId, isAlive, now }) {
  let common = null;
  for (let at = path.resolve(root); !common; at = path.dirname(at)) {
    const dot = path.join(at, '.git');
    try {
      if (fs.statSync(dot).isDirectory()) common = dot;
      else {
        const own = path.resolve(at, /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'))[1].trim());
        const link = path.join(own, 'commondir');
        common = fs.existsSync(link) ? path.resolve(own, fs.readFileSync(link, 'utf8').trim()) : own;
      }
    } catch {}
    if (path.dirname(at) === at) break;
  }
  if (!common) return [];
  const dir = path.join(common, 'clodex', 'merge-holds');
  const unread = (ref) => ({ ref, state: 'unreadable', cause: '', live: false, since: null, merges: [] });
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  } catch (e) {
    return e && e.code === 'ENOENT' ? [] : [unread('every branch')];
  }
  const out = [];
  for (const name of names) {
    const row = unread(name.slice(0, -'.json'.length));
    try { row.ref = decodeURIComponent(row.ref).replace(/^refs\/heads\//, ''); } catch {}
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (r.v === 1 && ['claimed', 'verifying', 'unverified'].includes(r.state) && Array.isArray(r.merges)) {
        const o = r.owner || {};
        const away = !host || !hostId || o.host !== host || o.hostId !== hostId;
        row.live = r.state !== 'unverified' && now < o.deadline && (away || !Number.isInteger(o.pid) || o.pid <= 0 || isAlive(o.pid));
        row.cause = r.state === 'unverified' ? holdCauseWords((r.cause || {}).code) : row.live ? '' : away ? 'another host gave no result' : holdCauseWords('crash');
        row.state = row.live ? r.state : 'unverified';
        row.since = Number.isFinite(r.since) && Math.abs(r.since) <= 8.64e15 ? r.since : null;
        row.merges = r.merges.filter(Boolean);
      }
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;
    }
    out.push(row);
  }
  return out;
}

function mergeMark(t, holds, root) {
  const own = holds.find((h) => h.merges.some((m) => m.ticket === t.id && m.teamRoot === root));
  if (t.mergeWaiting === 'trunk-held' && (!own || own.state === 'claimed')) {
    const { ref, ticket, team } = t.mergeWaitingHold || {};
    const on = ticket ? `${ticket}${team && t.team && team !== t.team ? ` of team ${team}` : ''}` : String(ref || 'a held branch').replace(/^refs\/heads\//, '');
    return { needsLead: false, text: `merge waiting on ${on}` };
  }
  if (own && own.state === 'verifying') return { needsLead: false, text: 'merge verifying' };
  if (t.mergeError !== 'unverified' && !(own && own.state === 'unverified')) return null;
  const cause = (own && own.cause) || holdCauseWords((t.mergeHold || {}).cause);
  return { needsLead: true, text: `merge unverified${cause ? `: ${cause}` : ''}` };
}

function flakeMark(t) {
  const { names, count } = t.flakyFirstRun || {};
  if (!Array.isArray(names) || !names.length) return '';
  return `flaky first run: ${names.slice(0, 3).join('; ')}${count > 3 ? ` +${count - 3} more` : ''}`;
}

const STEP_RESUMES = Object.freeze(['done', 'retry', 'reject', 'respec', 'start', 'assign', 'takeover', 'home-bypass', 'verify-release', 'merge-hold-release', 'verdict', 'merged', 'accept']);

const RETRY_WORDS = Object.freeze({
  'runner-restart': 'runner restarting', 'runner-unreachable': 'runner unreachable', 'box-build-interrupted': 'box build interrupted', 'queue-budget': 'runner busy',
});

function mergeRetryText(r) {
  return `${RETRY_WORDS[r.code] || 'no result from the runner'}, retry ${r.attempts + 1} of ${r.of}`;
}

function stepAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function stepText(step, now) {
  return step.since === null ? step.text : step.text.replace(/\([^()]*\)$/, `(${stepAge(now - step.since)})`);
}

function stepHold(t, holds, root, mark) {
  const own = holds.find((h) => h.merges.some((m) => m.ticket === t.id && m.teamRoot === root));
  if (!own && !mark) return null;
  return { state: own ? own.state : null, ref: own ? own.ref : null, since: own ? own.since : null, text: mark ? mark.text : null };
}

function readSuiteLock(root, { fs, isAlive }) {
  const dir = `${root}/.test-digest.lock`;
  let holder = null;
  try {
    const pid = Number(fs.readFileSync(`${dir}/pid`, 'utf8').trim());
    if (pid > 0 && isAlive(pid)) holder = { pid, since: fs.statSync(`${dir}/pid`).mtimeMs };
  } catch {}
  let queue = [];
  let merge = null;
  try {
    const places = fs.readdirSync(`${dir}.queue`)
      .map((name) => /^([01])-(\d{9,})-(\d+)$/.exec(name)).filter(Boolean)
      .map(([name, rank, seq, pid]) => ({ name, rank: Number(rank), seq: Number(seq), pid: Number(pid) }))
      .sort((a, b) => a.rank - b.rank || a.seq - b.seq || a.pid - b.pid)
      .filter((p) => isAlive(p.pid));
    queue = places.map((p) => p.pid);
    const first = places.find((p) => p.rank === 0 && !(holder && holder.pid === p.pid));
    if (first) merge = { pid: first.pid, since: fs.statSync(`${dir}.queue/${first.name}/pid`).mtimeMs };
  } catch (e) {
    if (!e || e.code !== 'ENOENT') queue = null;
  }
  return { holder, queue, merge };
}

function suiteStep(t, vp, lock, step) {
  const { holder, queue } = lock || { holder: null, queue: [] };
  const pid = t.runnerPid;
  const run = t.boxRetry && t.boxRetry.run;
  if (!pid && run && run.state === 'queued') return step('suite-wait', 'checking: waiting for the suite', run.since);
  if (!pid) return step('checking', 'checking: suite running', vp.since);
  if (holder && holder.pid === pid) return step('checking', 'checking: suite running', Math.max(holder.since, vp.since || 0));
  const at = queue ? queue.indexOf(pid) : -1;
  if (at === -1 && (!holder || t.staging)) return step('checking', 'checking: suite running', vp.since);
  const ahead = at === -1 ? 0 : at + (holder ? 1 : 0);
  return step('suite-wait', `checking: waiting for the suite${ahead ? `, ${ahead} run${ahead === 1 ? '' : 's'} ahead` : ''}`, vp.since);
}

function queuedSince(t) {
  const retry = (Array.isArray(t.events) ? t.events : []).filter((e) => e && e.kind === 'retry').pop();
  return Math.max(...[t.reviewedAt, retry && retry.at].filter(Number.isFinite));
}

function mergeStep(t, hold, lock, step) {
  const state = hold ? hold.state : null;
  const cause = /^merge unverified: (.+)$/s.exec((hold && hold.text) || '');
  const unverified = step('merge-unverified', `merge not verified${cause ? `: ${cause[1]}` : ''}`, (hold && hold.since) || (t.mergeHold || {}).since);
  if (state === 'unverified') return unverified;
  if (t.mergeWaiting === 'trunk-held' && (state === null || state === 'claimed')) {
    const { ref, ticket, team } = t.mergeWaitingHold || {};
    const other = ticket && team && t.team && team !== t.team ? ` of team ${team}` : '';
    const on = ticket ? `${ticket}${other}'s ${(t.mergeWaitingHold || {}).live ? 'merge, which is being verified' : 'unverified merge'}` : `an unverified merge on ${String(ref || 'the trunk').replace(/^refs\/heads\//, '')}`;
    return step('merge-held', `accepted: waiting on ${on}`, (t.mergeWaitingHold || {}).since);
  }
  const r = t.mergeRetry;
  const again = r ? mergeRetryText(r) : null;
  if (state === 'verifying' || t.mergeWaiting === 'merging') {
    if (again) return step('merge-verifying', `merged: ${again}`, r.since);
    return step('merge-verifying', `merged: verifying on ${(hold && hold.ref) || 'the trunk'}`, t.mergeWaiting === 'merging' ? t.lastActivityAt : hold.since);
  }
  if (state === 'claimed') return step('merging', 'accepted: merging', hold.since);
  if (t.mergeWaiting === 'testing-candidate' && again) return step('merge-testing', `accepted: ${again}`, r.since);
  if (t.mergeWaiting === 'testing-candidate' && lock && lock.merge) return step('merge-testing', 'accepted: waiting for the suite lock', lock.merge.since);
  const [withId] = ((t.mergeCandidate || {}).batch || {}).tickets || [];
  if (t.mergeWaiting === 'testing-candidate' && withId && withId !== t.id) return step('merge-testing', `accepted: tested together with ${withId}`, t.lastActivityAt);
  if (t.mergeWaiting === 'testing-candidate') return step('merge-testing', 'accepted: testing its merge', t.lastActivityAt);
  const ahead = t.mergeWaiting === 'queued' && t.mergeWaitingHold;
  if (ahead && ahead.ticket) return step('merge-queued', `accepted: waiting on ${ahead.ticket}${ahead.team && t.team && ahead.team !== t.team ? ` of team ${ahead.team}` : ''}'s merge`, queuedSince(t));
  if (t.mergeWaiting) return step('merge-queued', t.mergeWaiting === 'suite-in-flight' ? 'accepted: waiting for the suite lock' : 'accepted: merge queued', queuedSince(t));
  return t.mergeError === 'unverified' ? unverified : null;
}

function lastEscalation(t) {
  const last = (Array.isArray(t.events) ? t.events : []).filter((e) => e && (e.kind === 'escalated' || STEP_RESUMES.includes(e.kind))).pop();
  return last && last.kind === 'escalated' ? last : null;
}

function stoppedAt(t) {
  const last = lastEscalation(t);
  const at = last ? last.at : null;
  if (t.verifyHold) return t.boxRetry ? null : { step: t.verifyHold.step || 'verify', at: t.verifyHold.at || at };
  if (t.mergeError) return { step: `merge: ${t.mergeError}`, at };
  if (!last) return null;
  return t.verifyPhase && t.verifyPhase.since > at ? null : { step: last.step || 'the loop', at };
}

function ticketStep(t, hold, lock, now) {
  const step = (code, text, since = null) => {
    const at = Number.isFinite(since) && since > 0 ? since : null;
    return { code, text: at === null ? text : `${text} (${stepAge(now - at)})`, since: at };
  };
  const stopped = (stop) => step('stopped', `stopped: needs the lead (${stop.step})`, stop.at);
  if (!t || (t.state !== 'open' && t.state !== 'done')) return null;
  if (t.state === 'open') {
    const unstarted = 'startedAt' in t && t.startedAt == null && !t.role && !(t.worktree && t.worktree.path);
    if (!t.assignee || t.parked || t.undeliveredAt || unstarted) return null;
    const last = lastEscalation(t);
    if (last) return stopped({ step: last.step || 'the loop', at: last.at });
    const round = Number(t.reworkRound) || 0;
    return round ? step('rework', `rework, round ${round}`) : step('working', 'working');
  }
  if (t.closedOut) return step('done', 'done');
  const merge = mergeStep(t, hold, lock, step);
  if (merge) return merge;
  const stop = stoppedAt(t);
  if (stop) return stopped(stop);
  if (!t.loopStep && Number.isFinite(t.mergedAt) && t.mergedAt > (Number(t.closedAt) || 0)) return step('stopped', 'stopped: merged, close-out needs the lead', t.mergedAt);
  const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
  if (t.loopStep === 'verify' || t.loopStep === 'review') {
    if (vp && vp.phase === 'suite') return suiteStep(t, vp, lock, step);
    if (t.loopStep === 'review' || vp) return step('review', `in review, round ${(Number(t.reviewRound) || 0) + 1}${t.suiteAfterAccept ? ', suite after ACCEPT' : ''}`, (vp && vp.since) || t.lastActivityAt);
    if (t.suiteAfterAccept) return step('review', 'checking: its review comes next', t.lastActivityAt);
    return step('suite-wait', 'checking: waiting for the suite', t.lastActivityAt);
  }
  return step('done', 'done');
}

function hostIdOf(home) {
  try { return fs.readFileSync(path.join(home, 'host-id'), 'utf8').trim() || null; } catch (_) { return null; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

function markerFor(root, now) {
  const holds = root ? heldRefs(root, { fs, host: os.hostname(), hostId: hostIdOf(clodexHome()), isAlive: pidAlive, now }) : [];
  const lock = root ? readSuiteLock(root, { fs, isAlive: pidAlive }) : null;
  const mark = (t) => mergeMark(t, holds, root);
  return { mark, step: (t) => ticketStep(t, stepHold(t, holds, root, mark(t)), lock, now) };
}

function homeMin(home) {
  return home && typeof home === 'object' ? num(home.limitMin) : null;
}

function snippetAround(text, at, len) {
  if (text.length <= SNIPPET_CHARS) return text;
  const slack = Math.max(0, SNIPPET_CHARS - len);
  let start = Math.max(0, at - Math.floor(slack / 2));
  start = Math.min(start, text.length - SNIPPET_CHARS);
  return text.slice(start, start + SNIPPET_CHARS);
}

function search(payload) {
  const projectKey = str(payload && payload.project);
  const q = str(payload && payload.q);
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;
  const read = withHistory(loc.dir, readTicketsAt(loc.dir));
  if (!read.ok) return read;
  if (!q) return { ok: true, hits: [] };

  const needle = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const scored = [];
  for (const t of read.tickets) {
    let snippet = null;
    for (const field of [str(t.id), str(t.title), str(t.spec), str(t.report)]) {
      const m = needle.exec(field);
      if (!m) continue;
      snippet = snippetAround(field, m.index, m[0].length);
      break;
    }
    if (snippet === null) continue;
    const closedAt = num(t.closedAt);
    scored.push({
      order: closedAt ?? num(t.openedAt) ?? 0,
      hit: { id: str(t.id), title: str(t.title), state: str(t.state) || '(no state)', closedAt, snippet },
    });
  }
  scored.sort((a, b) => b.order - a.order);
  return { ok: true, hits: scored.slice(0, SEARCH_HIT_CAP).map((s) => s.hit) };
}

const CLOSED_STATES = ['done', 'cancelled'];
const CLOSED_PAGE_DEFAULT = 50;
const CLOSED_PAGE_MAX = 100;

function closedPageSize(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return CLOSED_PAGE_DEFAULT;
  return Math.min(CLOSED_PAGE_MAX, Math.max(1, Math.floor(v)));
}

function closedOffset(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 0;
  return Math.floor(v);
}

function closed(payload) {
  const projectKey = str(payload && payload.project);
  const stateArg = str(payload && payload.state) || 'all';
  if (stateArg !== 'all' && !CLOSED_STATES.includes(stateArg)) {
    return { ok: false, error: `state must be one of done, cancelled, all (got "${stateArg}")` };
  }
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;
  const read = withHistory(loc.dir, readTicketsAt(loc.dir));
  if (!read.ok) return read;

  const offset = closedOffset(payload && payload.offset);
  const limit = closedPageSize(payload && payload.limit);

  const scored = [];
  for (const t of read.tickets) {
    const state = str(t.state);
    if (!CLOSED_STATES.includes(state)) continue;
    if (stateArg !== 'all' && state !== stateArg) continue;
    const closedAt = num(t.closedAt);
    scored.push({ order: closedAt ?? num(t.openedAt) ?? 0, t, state, closedAt });
  }
  scored.sort((a, b) => b.order - a.order);
  const marks = markerFor(projectRootFor(projectKey, teamIndex().get(projectKey)), Date.now()).mark;
  return {
    ok: true,
    rows: scored.slice(offset, offset + limit).map(({ t, state, closedAt }) => ({
      id: str(t.id),
      title: str(t.title),
      state,
      assignee: str(t.assignee),
      closedAt,
      verdict: str(t.verdict) || null,
      mergeMark: marks(t),
      flake: flakeMark(t),
      rounds: roundCount(t, ticketTaskDir(t, loc.dir), str(t.id)),
    })),
    total: scored.length,
    offset,
    limit,
  };
}

const FEED_LIMIT_DEFAULT = 200;
const FEED_LIMIT_MAX = 1000;

function feedLimit(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return FEED_LIMIT_DEFAULT;
  return Math.min(FEED_LIMIT_MAX, Math.max(1, Math.floor(v)));
}

function feed(payload) {
  const projectKey = str(payload && payload.project);
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;
  const read = readTicketsAt(loc.dir);
  if (!read.ok) return read;
  const limit = feedLimit(payload && payload.limit);

  const scored = [];
  for (const t of read.tickets) {
    if (!Array.isArray(t.events)) continue;
    const id = str(t.id);
    const title = str(t.title);
    for (const e of t.events) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const ev = eventRow(e);
      if (ev.at === null) continue;
      const row = { at: ev.at, id, title, kind: ev.kind || '', by: ev.by || '' };
      if (ev.verdict !== undefined) row.verdict = ev.verdict;
      if (ev.round !== undefined) row.round = ev.round;
      if (ev.step !== undefined) row.step = ev.step;
      scored.push({ seq: scored.length, row });
    }
  }
  scored.sort((a, b) => (b.row.at - a.row.at) || (b.seq - a.seq));
  return { ok: true, rows: scored.slice(0, limit).map((s) => s.row), limit };
}

function teamCost(projectKey) {
  const known = teamIndex().get(projectKey);
  if (!known || !known.team) return { ok: true, team: '', usd: null, counts: null, since: null };
  const read = readTeamLedger(path.join(teamsRoot(), known.team));
  if (read.error) return { ok: true, team: known.team, usd: null, counts: null, since: null, warning: read.error };
  const roll = rollupTeam(read.rows);
  return {
    ok: true,
    team: known.team,
    usd: read.rows.length ? roll.usd : null,
    counts: read.rows.length ? roll.counts : null,
    since: roll.since,
    malformed: read.malformed,
  };
}

// The refusal described at `everOverridden`. At the write choke point rather than
// at each verb, so a verb added later cannot forget it.
function writeEscapedTestTree() {
  if (everOverridden && clodexHomeOverride === null) {
    return {
      ok: false,
      error: 'refusing to write: the test clodex home was cleared, so this write '
        + 'would land in the real ~/.clodex board',
    };
  }
  return null;
}

// The ONE path every write takes. The load happens HERE, not in the caller, and as
// late as it can: the whole array is rewritten, so anything another writer added
// between the read and the save is lost, and there is no lock to take.
function mutateBoard(projectKey, mutate) {
  // Ahead of resolveProject, so the refusal cannot depend on what happens to exist
  // under the real home.
  const escaped = writeEscapedTestTree();
  if (escaped) return escaped;
  const loc = resolveProject(projectKey);
  if (!loc.ok) return loc;
  const read = readTicketsAt(loc.dir);
  if (!read.ok) return { ok: false, error: `refusing to write: ${read.error}` };
  if (read.malformed) {
    return { ok: false, error: `refusing to write: ${read.malformed} malformed record(s) in ${TICKETS_FILE} would be erased` };
  }

  const outcome = mutate(read.tickets, loc.dir);
  if (outcome && outcome.error) return { ok: false, error: outcome.error };

  try {
    atomicWriteFileSync(path.join(loc.dir, TICKETS_FILE), JSON.stringify(read.tickets, null, 2));
  } catch (e) {
    return { ok: false, error: `could not write ${TICKETS_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
  }
  return { ok: true, ...(outcome && outcome.result ? outcome.result : {}) };
}

function findOpen(tickets, id) {
  const t = tickets.find((x) => str(x.id) === id);
  if (!t) return { error: `no ticket "${id}" on this board` };
  if (t.state !== 'open') return { error: `ticket ${id} is ${str(t.state) || 'in no state'}, not open` };
  return { ticket: t };
}

// Best effort, and it must stay that way: the record is already written when this
// runs, so throwing would report a failed write over a board that did change.
//
// Format and ORDER match core's `${taskDirLine}${closeLine}${specText}`: a seat
// taught to close by one dispatch path and not the other learns the verb is
// optional. `projectKey` is required, not defaulted — most pointers are relative.
function deliverSpec(name, ticket, projectKey) {
  if (!name || !host || !host.sessions) return false;
  let handle;
  try {
    handle = host.sessions.get(name);
  } catch (_) {
    return false;
  }
  if (!handle || !handle.isAlive()) return false;
  // The project dir the board was READ from, never a cwd.
  const loc = resolveProject(str(projectKey));
  // Unreachable from either live caller; here for a future one that forgets the
  // argument, whose only other symptom is a silently missing TASK DIR line.
  if (!loc.ok) host.log.error(`no project dir for ${ticket.id} — the dispatch carries no TASK DIR line`);
  const taskDirLine = loc.ok ? ticketTaskDirLineFor(loc.dir, ticket) : '';
  try {
    handle.inject(`[ticket ${ticket.id}] ${taskDirLine}${closeLine(ticket.id)}${str(ticket.spec)}`, { parkable: true });
    return true;
  } catch (e) {
    host.log.error(`could not deliver ${ticket.id} to ${name}`, e);
    return false;
  }
}

function seatLive(name) {
  if (!name || !host || !host.sessions) return false;
  try {
    const handle = host.sessions.get(name);
    return !!handle && handle.isAlive();
  } catch (_) {
    return false;
  }
}

// Minted field for field as session-manager mints it: `parked` is written ONLY when
// true (a stored `parked: false` is a state core refuses to produce).
function add(payload) {
  const { project, spec, assignee } = payload || {};
  const text = str(spec);
  if (!text.trim()) return { ok: false, error: 'a ticket needs a spec' };
  const who = str(assignee);

  let delivered = false;
  const res = mutateBoard(project, (tickets, boardDir) => {
    let floor;
    try {
      floor = readArchiveMaxId(boardDir);
    } catch (e) {
      return { error: `refusing to add: could not read ${ARCHIVE_META_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
    }
    try {
      floor = Math.max(floor, scanArchiveAt(boardDir).maxId);
    } catch (e) {
      return { error: `refusing to add: could not read ${ARCHIVE_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
    }
    const now = Date.now();
    const ticket = {
      id: nextTicketId(tickets, floor),
      title: ticketTitle(text),
      spec: text,
      assignee: who,
      opener: VIEWER_ACTOR,
      state: 'open',
      openedAt: now,
      closedAt: null,
      lastActivityAt: now,
      nudgedAt: null,
      // An explicit key, never omitted: `ticketStarted` reads an ABSENT `startedAt`
      // as a legacy record, so one minted without the key files as already STARTED.
      // Stamped rather than null when an assignee is given — delivery happens HERE,
      // and a delivered spec whose record says unstarted escapes the watchdog.
      startedAt: who ? now : null,
    };
    const taskDir = extractTaskDir(text);
    if (taskDir) ticket.taskDir = taskDir;
    // `add` WITH an assignee is a dispatch, so it is gated exactly as `assign` is:
    // otherwise a lead refused at assign re-files with the assignee already picked
    // and reaches the state assign just refused.
    //
    // The shared predicate makes the DECISION; its SENTENCE must NOT be reused. That
    // sentence offers `respec <id>`, and the id above was minted but never filed —
    // `nextTicketId` hands it to the next real add, so an operator following it
    // would edit unrelated work.
    if (who && !taskDir) {
      const refuses = !!ticketTaskDirRefusal(
        teamIndex().get(str(project)) ? {} : { solo: true }, ticket, 'assign', false);
      // Refused from INSIDE the callback, so mutateBoard returns before the save
      // and `tickets` is discarded unwritten.
      if (refuses) {
        return { error: 'nothing was filed — the spec names no `tasks/…` path on any line, '
          + 'and the review step has nowhere to write its diff. Nothing was changed. '
          + "Fix: add the artifact dir to the spec's first line and file it again." };
      }
    }
    const noWorkRoot = who ? seatWorkRefusal(ticket, who, false) : null;
    if (noWorkRoot) return { error: `nothing was filed — ${noWorkRoot}` };
    tickets.push(ticket);
    return { result: { id: ticket.id, ticket } };
  });
  if (!res.ok) return res;
  if (who) delivered = deliverSpec(who, res.ticket, project);
  return { ok: true, id: res.id, delivered };
}

// Title and taskDir are DERIVED, so both are recomputed. `taskDir` is DELETED when
// the new spec names none — a stale path into another ticket's artifacts is worse
// than an absence the row knows how to render.
function editSpec(payload) {
  const { project, id, spec } = payload || {};
  const ticketId = str(id);
  const text = str(spec);
  if (!ticketId) return { ok: false, error: 'a ticket id is required' };
  if (!text.trim()) return { ok: false, error: 'a ticket needs a spec' };

  return mutateBoard(project, (tickets, boardDir) => {
    let t;
    try {
      t = tickets.find((x) => str(x.id) === ticketId) || restoreInto(tickets, boardDir, ticketId);
    } catch (e) {
      return { error: `could not restore "${ticketId}" from ${ARCHIVE_FILE} (${(e && e.code) || (e && e.message) || 'unknown error'})` };
    }
    // Editable in any state, unlike the lifecycle verbs: correcting a closed
    // ticket's record is not a lifecycle change.
    if (!t) return { error: `no ticket "${ticketId}" on this board` };
    t.spec = text;
    t.title = ticketTitle(text);
    const taskDir = extractTaskDir(text);
    if (taskDir) t.taskDir = taskDir; else delete t.taskDir;
    t.lastActivityAt = Date.now();
    return { result: {} };
  });
}

// `role` is DELETED, matching core's plain-name assign branch: a stale one makes
// `shownFor` render the old role over the new assignee, naming the wrong holder.
function assign(payload) {
  const { project, id, assignee } = payload || {};
  const ticketId = str(id);
  const who = str(assignee);
  if (!ticketId) return { ok: false, error: 'a ticket id is required' };
  if (!who) return { ok: false, error: 'an assignee is required' };

  const res = mutateBoard(project, (tickets) => {
    const found = findOpen(tickets, ticketId);
    if (found.error) return { error: found.error };
    const t = found.ticket;
    // Core's `_taskAssign` gate: assign is a DISPATCH here, so a ticket the intent
    // verbs refuse must not be dispatchable by clicking. Must stay ABOVE the writes
    // — placed after them it returns this string having already re-pointed the
    // assignee and cleared the park, while promising nothing changed.
    //
    // `reSend` must NOT be widened to `ticketStarted`: a legacy record with no
    // `startedAt` key and no `parked` flag reads as started while owning no seat and
    // no tree.
    const reSend = !!(t.worktree && t.worktree.path);
    const refusal = ticketTaskDirRefusal(
      teamIndex().get(str(project)) ? {} : { solo: true }, t, 'assign', reSend)
      || seatWorkRefusal(t, who, ticketStarted(t) && str(t.assignee) === who && seatLive(who));
    if (refusal) return { error: refusal };
    t.assignee = who;
    t.lastActivityAt = Date.now();
    t.nudgedAt = null;
    delete t.role;
    delete t.parked;
    // Without this an undispatched ticket assigned FROM THE BOARD stays unstarted
    // forever, exempt from both the stall flag above and core's watchdog. Not
    // re-stamped when already set — a re-send must not restate when work started.
    if (!ticketStarted(t)) t.startedAt = t.lastActivityAt;
    return { result: { ticket: t } };
  });
  if (!res.ok) return res;
  return { ok: true, delivered: deliverSpec(who, res.ticket, project) };
}

function closeTicket(payload, state) {
  const { project, id } = payload || {};
  const ticketId = str(id);
  if (!ticketId) return { ok: false, error: 'a ticket id is required' };

  return mutateBoard(project, (tickets) => {
    const found = findOpen(tickets, ticketId);
    if (found.error) return { error: found.error };
    const t = found.ticket;
    const now = Date.now();
    t.state = state;
    t.closedAt = now;
    t.closedBy = VIEWER_ACTOR;
    t.lastActivityAt = now;
    return { result: {} };
  });
}

// Bash sessions are filtered out because they are private — no registry, no socket,
// not DM-able — so offering one produces an assignment that can never be delivered.
function sessions() {
  if (!host || !host.sessions) return { ok: true, sessions: [] };
  let rows;
  try {
    rows = host.sessions.listAll() || [];
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'could not list sessions' };
  }
  const names = rows
    .filter((s) => s && s.name && s.type && s.type !== 'bash')
    .map((s) => String(s.name));
  names.sort();
  return { ok: true, sessions: names };
}

module.exports.activate = (h) => {
  host = h;

  host.ipc.handle('projects', () => projects());
  host.ipc.handle('teams', () => teams());
  host.ipc.handle('board', (key) => board(key));
  host.ipc.handle('teamCost', (key) => teamCost(key));
  host.ipc.handle('sessions', () => sessions());
  host.ipc.handle('ticket', (p) => ticketDetail(p));
  host.ipc.handle('search', (p) => search(p));
  host.ipc.handle('closed', (p) => closed(p));
  host.ipc.handle('feed', (p) => feed(p));

  host.ipc.handle('add', (p) => add(p));
  host.ipc.handle('editSpec', (p) => editSpec(p));
  host.ipc.handle('assign', (p) => assign(p));
  host.ipc.handle('close', (p) => closeTicket(p, 'done'));
  host.ipc.handle('cancel', (p) => closeTicket(p, 'cancelled'));

  host.log.info('activated');
};

module.exports.deactivate = () => {
  host = null;
};

module.exports._internals = {
  confine, readTickets, readTicketsAt, readManifest, stallMsFor, shape,
  board, teams, projects, teamsRoot, projectsRoot, teamIndex, projectRootFor,
  teamCost, readTeamLedger, rollupTeam, parseTeamLedger, ticketCost, ticketTaskDir,
  clodexHome, projectDirFor, nextTicketId, ticketTitle, extractTaskDir, ticketStarted,
  atomicWriteFileSync, openAppend, resolveProject, ticketTaskDirRefusal,
  confineOrThrow, confineUnder, stripFileTail, resolveTaskDir,
  taskDirRuleClause, ticketTaskDirLine, ticketTaskDirLineFor,
  add, editSpec, assign, closeTicket, sessions,
  ticketDetail, search, closed, diffStat, parseVerdict, ticketRounds, deriveRounds, scanArchiveAt,
  VERDICT_RE, TEXT_CAP, TEXT_CAP_MARKER, SEARCH_HIT_CAP, SNIPPET_CHARS,
  CLOSED_PAGE_DEFAULT, CLOSED_PAGE_MAX,
  feed, FEED_LIMIT_DEFAULT, FEED_LIMIT_MAX,
  VIEWER_ACTOR, closeLine,
  DEFAULT_STALL_MS, WATCHDOG_MIN_MS, WATCHDOG_MAX_MS, RECENT_DONE_MS, RECENT_DONE_CAP,
  // Overrides the HOME rather than teams/ or projects/, which must move together:
  // repointing only one reads fixture data against the operator's real boards. NOT
  // on the host surface — hostApi is frozen at "1".
  setClodexHomeForTest(dir) {
    if (dir) everOverridden = true;
    clodexHomeOverride = dir || null;
  },
  boardPathForTest(key) { return path.join(projectsRoot(), key, TICKETS_FILE); },
  setHostForTest(h) { host = h; },
};
