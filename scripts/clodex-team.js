#!/usr/bin/env node
'use strict';


const fs = require('fs');
const net = require('net');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Core's clodex-paths.projectDirFor, RE-DERIVED rather than required. A require
// cannot work here: bin-materialize.js copies this script flat by basename into
// <REGISTRY_DIR>/bin/, so `../clodex-paths` would resolve to ~/.clodex/clodex-paths.js
// and throw MODULE_NOT_FOUND at load — killing every verb, not just this one —
// and in the packaged app the source is sealed in app.asar, which is why
// materialization exists at all. Node builtins only, same rule as the constants
// duplicated below.
//
// Keep byte-equivalent to core: sha256 over the RESOLVED path, never the
// realpath. A "cleaner" realpath here would hash a symlinked root as its target,
// read a directory no writer wrote, and print an EMPTY board rather than error.
// test/clodex-team.test.js pins this against core, including a symlinked root.
function projectDirFor(root, projectPath) {
  const real = path.resolve(projectPath);
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 8);
  return path.join(root, 'projects', `${path.basename(real)}-${hash}`);
}

const CLODEX_HOME = process.env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
const TEAMS_DIR = path.join(CLODEX_HOME, 'teams');

function die(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}
function say(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(0);
}

function registryEntry(agent) {
  const regPath = path.join(CLODEX_HOME, 'run', agent, 'agent.json');
  return JSON.parse(fs.readFileSync(regPath, 'utf-8'));
}

function teamFromEnv() {
  const name = process.env.CLODEX_TEAM || '';
  if (!name) say('no team: this seat is on no roster — a lead binds it with [agent:team bind <seat> <role>]');
  const dir = path.join(TEAMS_DIR, name);
  const manifestFile = path.join(dir, 'team.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8'));
  } catch (e) {
    die(`team ${name}: cannot read ${manifestFile}: ${e.message}`);
  }
  if (!manifest || typeof manifest.root !== 'string' || !path.isAbsolute(manifest.root)) {
    die(`team ${name}: "root" must be an absolute path (${manifestFile})`);
  }
  const rosterFile = path.join(dir, 'roster.json');
  let text = null;
  try { text = fs.readFileSync(rosterFile, 'utf-8'); } catch {}
  let seats = [];
  if (text !== null) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (!parsed || !Array.isArray(parsed.seats)) die(`team ${name}: malformed roster ${rosterFile}`);
    seats = parsed.seats.map((r) => r && r.seat).filter((x) => typeof x === 'string' && x);
  }
  return { name, root: path.resolve(manifest.root), manifest, seats };
}

// Deliver one envelope to an agent's socket. Envelope shape must match what
// Transport's receiver decodes: single JSON write, then end.
function sendEnvelope(socketPath, envelope) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection(socketPath, () => {
      conn.end(JSON.stringify({ ...envelope, ...(process.env.CLODEX_AGENT_CRED ? { cred: process.env.CLODEX_AGENT_CRED } : {}) }));
    });
    conn.on('close', resolve);
    conn.on('error', reject);
  });
}


function roleEffort(teamName, stem) {
  if (!stem || !/^[A-Za-z0-9._-]+$/.test(stem)) return null;
  try {
    const tpl = JSON.parse(fs.readFileSync(path.join(TEAMS_DIR, teamName, 'templates', `${stem}.json`), 'utf-8'));
    return tpl && typeof tpl.effort === 'string' && tpl.effort ? tpl.effort : null;
  } catch { return null; }
}

function doRoster(payload) {
  const team = teamFromEnv();
  const manifest = team.manifest;
  const roles = Object.entries(manifest.roles || {})
    .map(([r, def]) => {
      const star = r === manifest.lead ? '*' : '';
      const tmpl = def && typeof def.template === 'string' ? def.template : null;
      const effort = roleEffort(team.name, tmpl || (r === 'reviewer' ? 'clodex-team-reviewer' : null));
      const notes = [tmpl ? `tmpl=${tmpl}` : null, effort ? `effort=${effort}` : null].filter(Boolean);
      return `${r}${star}${notes.length ? `(${notes.join(',')})` : ''}`;
    })
    .join(' ') || '(none)';
  const live = [];
  for (const seat of new Set(team.seats)) {
    if (!/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(seat)) continue;
    try {
      registryEntry(seat);
      live.push(seat);
    } catch {}
  }
  say(`team ${team.name} (root ${team.root}) — roles: ${roles} (*=lead) — live: ${live.length ? live.sort().join(',') : '(none)'}${staleHostLine()}`);
}

function humanizeAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

// Filter vocabulary — MUST match session-manager.js TICKET_FILTERS. Duplicated,
// not shared, for the reason given at projectDirFor above: this script is
// materialized into run/bin/ as a flat basename copy (bin-materialize.js
// materializeExecScripts) and may require node builtins ONLY, so a shared module
// would not resolve at run time.
const TICKET_FILTERS = ['open', 'done', 'cancelled', 'all'];

// Recently-closed window on the default board — MUST match session-manager.js
// RECENT_DONE_MS / RECENT_DONE_CAP, duplicated for the same flat-copy reason.
// The cap is load-bearing: one real day on this team closed 19 tickets, so an
// uncapped 24h window puts back exactly the bloat the open-only default
// removed. Overflow folds into the count line.
const RECENT_DONE_MS = 24 * 60 * 60 * 1000;
const RECENT_DONE_CAP = 10;
const RECENT_DONE_LABEL = `${RECENT_DONE_MS / (60 * 60 * 1000)}h`;

    // Digest grammar must stay in sync with host-stamp.js computeModuleDigest —
    // this file is flat-copied into run/bin/ and cannot require it, and any
    // divergence reports a permanent false stale. Flat top-level *.js only;
    // subdirectories are never descended.
function hostModuleDigest(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  const parts = [];
  for (const name of names.sort()) {
    if (!/\.js$/.test(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) parts.push(`${name}:${Math.round(st.mtimeMs)}:${st.size}`);
    } catch { /* vanished mid-scan */ }
  }
  return parts.length ? parts.join('|') : null;
}

    // macOS `ps` has no `etimes` and there is no /proc, so `lstart` it is; LC_ALL=C
    // because that format carries month and day NAMES.
    // A module newer than the process start time may still be live — require() is
    // lazy — so this evidence means UNCONFIRMED, never proven, staleness.
function hostProcess(pid) {
  let out;
  try {
    out = require('child_process').execFileSync('ps', ['-o', 'lstart=,args=', '-p', String(pid)], {
      encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C' },
    });
  } catch { return null; } // dead pid or no ps — no evidence either way
  const m = /^\s*(\w{3}\s+\w{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/.exec(String(out).trim());
  if (!m) return null;
  const startedAt = new Date(m[1]).getTime();
  if (!Number.isFinite(startedAt)) return null;
  const root = /^(.*?)\/node_modules\/electron\/dist\//.exec(m[2]);
  return { pid, startedAt, root: root ? root[1] : null, packaged: !root };
}

// The one live host, found WITHOUT its cooperation: every agent registration
// records the main process's pid (agent-transport.js), and a pre-t93 host
// cooperated in nothing else.
function liveHost() {
  let names = [];
  try { names = fs.readdirSync(path.join(CLODEX_HOME, 'run')); } catch { return null; }
  const seen = new Set();
  for (const name of names) {
    if (name.startsWith('.')) continue;
    let pid;
    try {
      pid = JSON.parse(fs.readFileSync(path.join(CLODEX_HOME, 'run', name, 'agent.json'), 'utf8')).pid;
    } catch { continue; }
    if (!Number.isInteger(pid) || seen.has(pid)) continue;
    seen.add(pid);
    const proc = hostProcess(pid);
    if (proc) return proc;
  }
  return null;
}

function staleHostLine() {
  try {
    let stamp = null;
    try {
      stamp = JSON.parse(fs.readFileSync(path.join(CLODEX_HOME, 'run', '.host.json'), 'utf8'));
    } catch { /* no stamp — fall through to the evidence path */ }

    if (stamp && typeof stamp.digest === 'string' && typeof stamp.dir === 'string') {
      const current = hostModuleDigest(stamp.dir);
      if (!current || current === stamp.digest) return '';
      const age = typeof stamp.bootedAt === 'number' ? ` ${humanizeAge(Date.now() - stamp.bootedAt)} ago` : '';
      return `\n(STALE HOST: pid ${stamp.pid} booted${age} from OLDER code than is on disk`
        + ' — merged fixes are NOT live until the app is restarted)';
    }

    return staleHostLineFor(liveHost());
  } catch { return ''; }
}

function staleHostLineFor(host) {
  if (!host) return '';           // no running host at all: nothing can be stale
  if (host.packaged) return '';   // asar bytes cannot change post-boot
  let names;
  try { names = fs.readdirSync(host.root); } catch {
    return `\n(HOST UNKNOWN: pid ${host.pid} has no boot stamp and ${host.root} could not be read`
      + ' — cannot tell whether it is running current code)';
  }
  const changed = [];
  for (const name of names.sort()) {
    if (!/\.js$/.test(name)) continue;
    try {
      const st = fs.statSync(path.join(host.root, name));
      if (st.isFile() && st.mtimeMs > host.startedAt) changed.push(name);
    } catch { /* vanished mid-scan */ }
  }
  if (!changed.length) return '';
  const shown = changed.slice(0, 3).join(', ');
  return `\n(HOST MAY BE STALE: ${changed.length} module${changed.length === 1 ? '' : 's'} changed since`
    + ` pid ${host.pid} started ${humanizeAge(Date.now() - host.startedAt)} ago`
    + ` — ${shown}${changed.length > 3 ? ', ...' : ''}.`
    + ' No boot stamp (this host predates the check), so staleness is UNCONFIRMED;'
    + ' restart the app if a fix you expect to be live is not)';
}

function archivedTickets(boardDir) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(boardDir, 'tickets-archive.jsonl'), 'utf-8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return [];
    die(`could not read tickets-archive.jsonl (${(e && e.code) || (e && e.message) || 'unknown error'})`);
  }
  const lastArchived = new Map();
  for (const line of raw.split('\n')) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec && rec.op === 'archive' && rec.row && typeof rec.row.id === 'string' && rec.row.id) lastArchived.set(rec.row.id, rec.row);
  }
  return [...lastArchived.values()];
}

const RETRY_WORDS = Object.freeze({
  'runner-restart': 'runner restarting', 'runner-unreachable': 'runner unreachable', 'box-build-interrupted': 'box build interrupted', 'queue-budget': 'runner busy',
});

function mergeRetryText(r) {
  return `${RETRY_WORDS[r.code] || 'no result from the runner'}, retry ${r.attempts + 1} of ${r.of}`;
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
const BOX_RETRY_MAX = 6;

function stoppedStep(t, holds, root) {
  if (t.state !== 'done' || t.mergeError || t.mergeWaiting || t.closedOut) return null;
  const own = holds.find((h) => h.merges.some((m) => m.ticket === t.id && m.teamRoot === root));
  if (own && ['unverified', 'verifying', 'claimed'].includes(own.state)) return null;
  const event = (Array.isArray(t.events) ? t.events : []).filter((e) => e && (e.kind === 'escalated' || STEP_RESUMES.includes(e.kind))).pop();
  const last = event && event.kind === 'escalated' ? event : null;
  const at = last ? last.at : null;
  if (t.verifyHold) {
    if (!t.boxRetry) return { why: `needs the lead (${t.verifyHold.step || 'verify'})`, since: t.verifyHold.at || at };
  } else if (last && !(t.verifyPhase && t.verifyPhase.since > at)) {
    return { why: `needs the lead (${last.step || 'the loop'})`, since: at };
  }
  if (!t.loopStep && Number.isFinite(t.mergedAt) && t.mergedAt > (Number(t.closedAt) || 0)) return { why: 'merged, close-out needs the lead', since: t.mergedAt };
  return null;
}

function readHostId() {
  try { return fs.readFileSync(path.join(CLODEX_HOME, 'host-id'), 'utf8').trim() || null; } catch { return null; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

function heldLines(holds, { root, team, rows, now, age }) {
  return holds.map((h) => {
    const own = h.merges.find((m) => m.team === team && m.teamRoot === root);
    const m = own || h.merges[0] || {};
    const waiting = rows.find((t) => t.mergeWaiting === 'trunk-held' && (t.mergeWaitingHold || {}).ref === `refs/heads/${h.ref}`);
    const id = (own && own.ticket) || (waiting && waiting.id) || (m.team ? null : '<id>');
    const unhold = `[agent:task unhold ${id}] <reason>`;
    if (h.state === 'unreadable') return `\n${h.ref} is held: its merge-hold record cannot be read, which counts as held — ${unhold}`;
    return `\n${h.ref} is held: ${m.ticket || 'no ticket'}${m.team ? ` of team ${m.team}` : ''}, ${h.state}${h.cause ? ` (${h.cause})` : ''}, since ${h.since === null ? 'an unrecorded time' : `${new Date(h.since).toISOString()} (${age(now - h.since)})`} — `
      + `${h.live ? 'that run ends the hold itself; if it is gone: ' : ''}${id ? `[agent:task verify ${id}] or ${unhold}` : `the lead of team ${m.team} ends the hold`}`;
  }).join('');
}

// Mirror of session-manager.js _taskList — same default (open, plus a capped
// recently-closed-done section and a tail counting done and cancelled
// separately), same filter set, same bounce. The two must change together or
// the intent path and the exec pull disagree about what the board looks like.
//
// Identical CONTENT, not identical bytes: each names the query for the rest in
// its own caller's vocabulary (intent syntax there, payload syntax here). Which
// tickets appear, in which section, and the counts — that is the parity.
//
// An exec caller receives this listing WHOLE only because the def opts into a
// widened reply (`replyMaxBytes` in resources/library/exec/clodex-team.json);
// the dispatcher's default is the last stderr line sliced to 200 chars, which
// for a board is the footer and nothing else. So the rows below are written for
// a reader who sees the whole string, and that is only true while the def keeps
// its cap above what this renders — `filter: "all"` already exceeds it and comes
// back clamped: head rows, a dropped-lines note, and this function's LAST line,
// which is why the counts belong there and the stale notice ahead of them.
//
// Cited by NAME, not by line: this comment carried a line range for exactly one
// commit before the range pointed at unrelated code (t105).
function doTickets(payload) {
  const team = teamFromEnv();
  const filter = payload.filter || 'open';
  if (!TICKET_FILTERS.includes(filter)) {
    die(`unknown filter "${filter}" — use one of: ${TICKET_FILTERS.join(', ')}`);
  }
  let tickets = [];
  const boardDir = projectDirFor(CLODEX_HOME, team.root);
  try {
    const arr = JSON.parse(fs.readFileSync(path.join(boardDir, 'tickets.json'), 'utf-8'));
    if (Array.isArray(arr)) tickets = arr;
  } catch { /* no registry yet — empty */ }
  const onBoard = new Set(tickets.map((t) => t && t.id));
  tickets = tickets.concat(archivedTickets(boardDir).filter((t) => !onBoard.has(t.id)));
  const known = new Map();
  const mine = (t) => {
    if (!t || !t.team || t.team === team.name) return true;
    if (!known.has(t.team)) known.set(t.team, fs.existsSync(path.join(TEAMS_DIR, t.team)));
    return !known.get(t.team);
  };
  const others = new Map();
  for (const t of tickets) {
    if (mine(t) || (filter !== 'all' && t.state !== filter)) continue;
    others.set(t.team, (others.get(t.team) || 0) + 1);
  }
  const othersLine = [...others].map(([name, n]) => `\n(+${n} rows of team ${name})`).join('');
  tickets = tickets.filter((t) => t && mine(t));
  tickets.sort((a, b) => {
    const na = Number(String(a.id).replace(/^t/, '')) || 0;
    const nb = Number(String(b.id).replace(/^t/, '')) || 0;
    return na - nb;
  });
  const now = Date.now();
  const holds = heldRefs(team.root, { fs, host: os.hostname(), hostId: readHostId(), isAlive: pidAlive, now });
  const heldBlock = filter === 'open' ? heldLines(holds, { root: team.root, team: team.name, rows: tickets, now, age: humanizeAge }) : '';
  if (!tickets.length) say(`team ${team.name}: no tickets${heldBlock}${othersLine}`);
  const shown = filter === 'all' ? tickets : tickets.filter((t) => t.state === filter);
  // Mirrors _taskList's `shownFor`: `assignee` is a delivery-time pin to a
  // concrete seat, while the ROLE is what the lead filed the ticket under and
  // what the board reads as. Rendering the pin here would make this leaf and the
  // intent board name different things for the same ticket.
  const shownFor = (t) => t.role || t.assignee || '—';
  // Mirrors _taskList's `respecMark`: the suffix rides the title, which is
  // re-derived from every new spec, so a corrected ticket's row silently changes
  // text between two listings unless it says it was corrected. On BOTH row
  // shapes — "recently closed" is where a lead reconstructs what shipped.
  const respecMark = (t) => (Array.isArray(t.respecs) && t.respecs.length ? ` (respec'd ×${t.respecs.length})` : '');
  const homeSuiteMark = (h) => (h && typeof h === 'object' && typeof h.since === 'number' && typeof h.limitMin === 'number'
    ? `, suite at home (${humanizeAge(now - h.since)} of ${h.limitMin} min)` : '');
  // Mirrors _taskList's `mergeWaitingMark`: a deferred merge is otherwise
  // indistinguishable from a finished one, and the difference decides whether
  // the lead waits or merges by hand.
  // On BOTH row shapes: the stamp lands on a ticket already `done`.
  const mergeWaitingMark = (t) => {
    if (!t.mergeWaiting || t.mergeWaiting === 'trunk-held') return '';
    const { ticket: ahead, team: aheadTeam } = t.mergeWaitingHold || {};
    const [withId] = ((t.mergeCandidate || {}).batch || {}).tickets || [];
    if (t.mergeWaiting === 'testing-candidate' && t.mergeRetry) return ` (accepted: ${mergeRetryText(t.mergeRetry)})`;
    if (t.mergeWaiting === 'testing-candidate' && withId && withId !== t.id) return ` (accepted: tested together with ${withId})`;
    if (t.mergeWaiting === 'testing-candidate') return ` (accepted: testing its merge${homeSuiteMark(t.mergeWaitingHome)})`;
    const behind = ahead ? ` behind ${ahead}${aheadTeam && t.team && aheadTeam !== t.team ? ` of team ${aheadTeam}` : ''}` : '';
    return ` (merge waiting: ${t.mergeWaiting}${behind}${t.mergeWaiting === 'merging' ? homeSuiteMark(t.mergeWaitingHome) : ''})`;
  };
  // Mirrors _taskList's `mergeErrorMark`: the field reads as "this ticket needs
  // a human", so a board that omits it is the one board the lead consults about
  // a merge that has stopped by itself. Shaped unlike the two parenthetical
  // marks beside it. On BOTH row shapes; the merge runs after
  // `task done`, so the closed row is where it is normally read.
  const mergeErrorMark = (t) => (t.mergeError && t.mergeError !== 'unverified' ? ` !! MERGE FAILED: ${t.mergeError}` : '');
  const holdMark = (t) => {
    const mark = mergeMark(t, holds, team.root);
    return mark ? ` ${mark.text}` : '';
  };
  const flakyMark = (t) => {
    const text = filter === 'open' ? '' : flakeMark(t);
    return text ? ` (${text})` : '';
  };
  const capMark = (t) => (t.parked && t.parkedBy === 'cap' ? ` (parked: cap ${t.parkedCap || '?'})` : '');
  const stoppedMark = (t) => {
    const stop = stoppedStep(t, holds, team.root);
    if (!stop) return '';
    return ` !! STOPPED: ${stop.why}${Number.isFinite(stop.since) && stop.since > 0 ? ` (${humanizeAge(now - stop.since)})` : ''}`;
  };
  const retryMark = (t) => {
    const r = t.boxRetry;
    if (!r || t.state !== 'done' || t.loopStep !== 'verify') return '';
    if (r.inFlight) {
      const run = r.run && (r.run.state === 'queued' || r.run.state === 'running') ? r.run : null;
      return run ? ` (auto retry ${r.attempts + 1}/${BOX_RETRY_MAX} ${run.state} on ${run.runner} for ${humanizeAge(now - run.since)})` : '';
    }
    if (!t.verifyHold || r.unconfirmed || now < r.nextAt) return '';
    const reason = r.notAdmitted && r.notAdmitted.reason;
    return reason ? `, due, not admitted: ${reason}` : '';
  };
  const boxHoldMark = (t) => (t.boxHoldReason ? ` held: box — ${t.boxHoldReason}${t.boxRetry ? ` (auto retry ${t.boxRetry.attempts + 1}/${BOX_RETRY_MAX}${t.boxRetry.unconfirmed ? `, waiting: box job ${t.boxRetry.unconfirmed.jobId} not confirmed cancelled` : retryMark(t)})` : ''}` : retryMark(t));
  const reportMark = (t) => (t.done === 'report' ? ' [report]' : '');
  const stagingMark = (t) => (t.staging ? ' [staging]' : t.promotion ? ' [promotion]' : '');
  const unreviewedMark = (t) => (t.state === 'done' && t.unreviewed ? ' [unreviewed]' : '');
  const verifyMark = (t) => {
    if (t.state !== 'done' || t.verifyHold || (t.loopStep !== 'verify' && t.loopStep !== 'review') || stoppedMark(t)) return '';
    const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
    const age = vp && typeof vp.since === 'number' ? ` (${humanizeAge(now - vp.since)})` : '';
    if (vp && vp.phase === 'suite') return `${Number(vp.run) === 2 ? ` in verify: re-measuring${age}` : ` in verify: suite run 1${age}`}${homeSuiteMark(vp.home)}`;
    if (vp && vp.phase === 'reviewer') return ' in verify: spawning reviewer';
    if (vp && vp.phase === 'artifact') return ' in verify: artifact review';
    return ` in verify: review round ${(Number(t.reviewRound) || 0) + 1}`;
  };
  const row = (t) =>
    `${t.id} [${t.state}${t.parked ? ' parked' : ''}]${holdMark(t)}${reportMark(t)}${stagingMark(t)}${unreviewedMark(t)}${boxHoldMark(t)} ${shownFor(t)} ${humanizeAge(now - (t.openedAt || now))} — ${t.title || '(untitled)'}${capMark(t)}${respecMark(t)}${mergeWaitingMark(t)}${mergeErrorMark(t)}${stoppedMark(t)}${flakyMark(t)}`;
  const closedRow = (t) =>
    `${t.id} [${t.state}]${holdMark(t)}${reportMark(t)}${stagingMark(t)}${unreviewedMark(t)}${verifyMark(t)}${boxHoldMark(t)} ${shownFor(t)} closed ${humanizeAge(now - t.closedAt)} ago — ${t.title || '(untitled)'}${respecMark(t)}${mergeWaitingMark(t)}${mergeErrorMark(t)}${stoppedMark(t)}`;
  const lines = shown.map(row);
  const closed = filter === 'open' ? tickets.filter((t) => t.state !== 'open') : [];
  const doneAll = closed.filter((t) => t.state === 'done');
  const recentAll = doneAll
    .filter((t) => t.closedAt && now - t.closedAt < RECENT_DONE_MS)
    .sort((a, b) => b.closedAt - a.closedAt);
  const recent = recentAll.slice(0, RECENT_DONE_CAP);
  const over = recentAll.length - recent.length;
  const recentBlock = recent.length ? `\nrecently closed:\n${recent.map(closedRow).join('\n')}` : '';
  const cancelledAll = closed.filter((t) => t.state === 'cancelled');
  const tail = closed.length
    ? `\n(${over > 0 ? `+${over} more done in the last ${RECENT_DONE_LABEL}; ` : ''}${doneAll.length} done, ${cancelledAll.length} cancelled`
      + ' — ask for filter "done", "cancelled" or "all")'
    : '';
  const head = filter === 'open' ? `team ${team.name} tickets` : `team ${team.name} tickets [${filter}]`;
      // Stale notice goes BEFORE the tail so the counts stay last: the clamp
      // retains the final line, so the counts survive a board that overflows.
  const stale = staleHostLine();
  if (!shown.length) {
    say(closed.length
      ? `team ${team.name}: no open tickets${recentBlock}${heldBlock}${stale}${tail}${othersLine}`
      : `team ${team.name}: no ${filter} tickets${stale}${othersLine}`);
  }
  say(`${head}:\n${lines.join('\n')}${recentBlock}${heldBlock}${stale}${tail}${othersLine}`);
}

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
  const unpriced = { requests: 0, byTicket: new Map() };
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
    const floor = finite(r.unpriced) || 0;
    if (r.kind === 'ticket') {
      if (r.ticket && newest.get(r.ticket) !== r) continue;
      unpriced.requests += floor;
      counts.tickets++;
      const exact = amount !== null && r.attribution !== 'seat-lifetime';
      if (exact) { usd.tickets = round6(usd.tickets + amount); bump(r.role, amount); }
      else counts.unattributed++;
      const e = entryFor(r.ticket);
      if (e) {
        e.hand = exact ? amount : null;
        e.attribution = r.attribution || 'unknown';
        e.requests = finite(r.requests);
        unpriced.byTicket.set(r.ticket, (unpriced.byTicket.get(r.ticket) || 0) + floor);
        e.seat = r.seat || null;
      }
    } else if (r.kind === 'review') {
      counts.reviews++;
      unpriced.requests += floor;
      if (amount !== null) { usd.reviews = round6(usd.reviews + amount); bump('review', amount); }
      else counts.unpriced++;
      const e = entryFor(r.ticket);
      if (e) { e.reviews.push({ round: finite(r.round), usd: amount, verdict: r.verdict || null }); unpriced.byTicket.set(r.ticket, (unpriced.byTicket.get(r.ticket) || 0) + floor); }
    } else if (r.kind === 'seat') {
      counts.standing++;
      unpriced.requests += floor;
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
  return { usd, counts, byTicket, byRole, since, unpriced };
}

function money(v) {
  if (v === null || v === undefined) return 'unknown';
  const n = Number(v) || 0;
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`;
  return `$${n.toFixed(2)}`;
}

function isoDay(ms) {
  if (!Number.isFinite(ms)) return null;
  try { return new Date(ms).toISOString().slice(0, 10); } catch { return null; }
}

function doCost(payload) {
  const team = teamFromEnv();
  const dir = path.join(TEAMS_DIR, team.name);
  const read = readTeamLedger(dir);
  if (read.error) die(`could not read ${path.join(dir, TEAM_LEDGER_FILE)}: ${read.error}`);
  const roll = rollupTeam(read.rows);
  const target = payload.target;
  if (target) {
    const e = roll.byTicket.get(target);
    if (!e) say(`${target}: nothing booked in ${team.name}'s ledger yet (it may still be open, or it closed before cost.jsonl existed)`);
    const reqs = e.requests === null ? '' : ` (${e.requests} req)`;
    const hand = e.hand === null
      ? `hand unattributed${e.attribution ? ` (${e.attribution})` : ''}`
      : `${money(e.hand)} hand${reqs}`;
    const reviews = e.reviews
      .slice()
      .sort((a, b) => (a.round || 0) - (b.round || 0))
      .map((r) => `${r.usd === null ? 'unknown' : money(r.usd)} review r${r.round === null ? '?' : r.round}`);
    const parts = [hand, ...reviews].join(' + ');
    const unpricedHere = roll.unpriced.byTicket.get(target) || 0;
    const floor = unpricedHere > 0 ? ` (at least: ${unpricedHere} request${unpricedHere === 1 ? '' : 's'} on a model with no known price)` : '';
    say(`${target}: ${parts} = ${e.total === null ? 'unknown' : `${unpricedHere > 0 ? 'at least ' : ''}${money(e.total)}`}${floor}`);
  }
  if (!read.rows.length) say(`team ${team.name}: nothing in ${path.join(dir, TEAM_LEDGER_FILE)} yet — cost is booked as tickets close, reviews land and standing seats end a session`);
  const day = isoDay(roll.since);
  const malformed = read.malformed ? ` · ${read.malformed} malformed line${read.malformed === 1 ? '' : 's'}` : '';
  const unattributed = roll.counts.unattributed
    ? ` · ${roll.counts.unattributed} ticket${roll.counts.unattributed === 1 ? '' : 's'} unattributed`
    : '';
  const unpriced = roll.unpriced.requests > 0
    ? ` · ${roll.unpriced.requests} request${roll.unpriced.requests === 1 ? '' : 's'} on a model with no known price, not in the figures`
    : '';
  say(`team ${team.name}: ${roll.unpriced.requests > 0 ? 'at least ' : ''}${money(roll.usd.total)}${day ? ` since ${day}` : ''}`
    + ` · tickets ${money(roll.usd.tickets)} (${roll.counts.tickets})`
    + ` · reviews ${money(roll.usd.reviews)} (${roll.counts.reviews})`
    + ` · standing ${money(roll.usd.standing)} (${roll.counts.standing})`
    + `${unattributed}${unpriced}${malformed}`);
}

async function doRetire(payload) {
  const target = payload.target;
  if (!target || !/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(target)) die('retire needs "target": a session name');
  const seat = process.env.CLODEX_SEAT || '';
  if (!seat || seat !== payload.agent) die(`retire refused: "agent" must be your own seat (${seat || 'no CLODEX_SEAT'})`);
  let info;
  try {
    info = registryEntry(target);
  } catch {
    die(`no live registration for "${target}" — not running (already retired?)`);
  }
  try {
    await sendEnvelope(info.socket, { from: seat, body: '', type: 'team-retire' });
  } catch (e) {
    die(`could not reach "${target}" socket: ${e.message}`);
  }
  process.exit(0);
}


(async () => {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let payload;
  try {
    payload = JSON.parse(raw || '{}');
  } catch (e) {
    die(`payload is not JSON: ${e.message}`);
  }
  const { action, agent } = payload;
  if (!agent || !/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(agent)) die('payload needs "agent": your session name');
  if (action === 'roster') return doRoster(payload);
  if (action === 'tickets') return doTickets(payload);
  if (action === 'cost') return doCost(payload);
  if (action === 'retire') return doRetire(payload);
  die(`unknown action "${action}" (roster|tickets|cost|retire)`);
})().catch((e) => die(e.message));
