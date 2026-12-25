'use strict';
// sandbox-view.js — pure presentation decisions for the Sandbox dialog.
// Kept as a leaf (no DOM, no window.api) so the copy-selection logic — which
// is the part with real branches — is unit-tested directly; renderer.js does
// only the DOM plumbing around these returns.
//
// NEW module (not a renderer.js extraction), so it is deliberately NOT added to
// test/free-identifier-leaks.test.js RENDERER_SCANNED_MODULES — that guard gates
// move-only extractions, not fresh leaves.

// Docker detection → the dialog's top line, and the stated reason the disabled
// actions carry (sandboxActionGate reuses this copy). The install-vs-start
// distinction is the whole reason detect() separates present from running: the
// remedy differs. KEEP the remedy strings in sync with sandbox.js
// DOCKER_ABSENT_MSG / DOCKER_DOWN_MSG / DOCKER_NO_COMPOSE_MSG — a late compose failure surfaces the same
// copy for the same daemon state.
function detectNotice(detect) {
  const d = detect || {};
  if (detect == null || d.ok === false) {
    return { kind: 'error', text: `Couldn’t check Docker${d.error ? ` — ${d.error}` : '.'}` };
  }
  if (!d.present) {
    return { kind: 'error', text: 'Docker isn’t installed — sandboxes need Docker Desktop.' };
  }
  if (d.timedOut) {
    return { kind: 'warn', text: 'Docker didn’t answer in time — the daemon may be wedged; restart Docker Desktop.' };
  }
  if (!d.running) {
    return { kind: 'warn', text: 'Docker daemon isn’t running — start Docker Desktop.' };
  }
  if (d.compose === false) {
    return { kind: 'error', text: 'Docker Compose plugin isn’t installed — on Debian/Ubuntu run `sudo apt-get install docker-compose-v2`; elsewhere install Docker Desktop.' };
  }
  return { kind: 'ok', text: 'Docker is running.' };
}

// Action gate: given a detect payload, which lifecycle controls the dialog must
// disable and the reason to show. Docker not running (absent OR daemon down)
// gates everything that STARTS or BUILDS — Start, Rebuild, a box row's Start,
// and box-create — because they all fail with raw compose stderr otherwise. Stop
// is NEVER gated (cleanup/teardown must always be reachable), so it is absent
// from the disabled set by construction. `reason` is the detectNotice text while
// gated.
const GATED_ACTIONS = ['start', 'rebuild', 'boxStart', 'boxCreate'];
function sandboxActionGate(detect) {
  const d = detect || {};
  const notice = detectNotice(detect);
  const running = !!d.running && d.compose !== false;
  return {
    running,
    notice,
    reason: running ? null : notice.text,
    disabled: running ? [] : GATED_ACTIONS.slice(),
  };
}

// Element-treatment map for the sandbox MANAGEMENT dialog: given a
// sandboxActionGate() result and the selected box's running state, decide which
// controls to DISABLE and DIM, whether to raise the dominant docker banner, and
// whether Stop stays live. Docker-down must be OBVIOUS (Task 13, Bogdan's field
// report): a gated control is both disabled AND dimmed (greyRichFields precedent),
// the notice reads at banner weight, and Stop stays enabled + undimmed so teardown
// is always reachable — the contrast between a live Stop and dead everything-else
// is the clarity. Start is gated ONLY when the toggle would START; a running box's
// Stop is never gated. `gate` is a sandboxActionGate() return; `running` is the
// box's compose running state. Pure decision leaf — renderer.js only plumbs it.
function sandboxGateTreatment(gate, running) {
  const g = gate || {};
  const gated = !g.running;
  const run = !!running;
  return {
    running: !!g.running,
    notice: g.notice || detectNotice(null),
    reason: g.reason || null,
    gated,
    banner: gated,                  // raise the dominant docker banner while gated
    startDisabled: gated && !run,   // toggle-as-Start; a running box's Stop stays live
    rebuildDisabled: gated,
    boxCreateDisabled: gated,
    dimStart: gated && !run,        // dim Start, never a live Stop
    dimRebuild: gated,
    dimBoxCreate: gated,
    stopLive: gated && run,         // Stop is enabled + undimmed even while gated
  };
}

// A box-list row's Start is gated when docker is down AND that row's box is stopped;
// a running row's Stop is never gated. Separate from sandboxGateTreatment because
// each row carries its own compose running state (the detail treatment uses the
// selected box's).
function boxRowStartGated(gateRunning, rowRunning) {
  return !gateRunning && !rowRunning;
}

// Compose lifecycle state → the status line + whether Start/Stop should read as
// running. absent (never created) and exited both present as "stopped" for the
// button, but the copy differs so the user knows if there's anything to resume.
function statusNotice(state) {
  switch (state) {
    case 'running': return { kind: 'ok', text: 'Sandbox is running.', running: true };
    case 'exited': return { kind: 'idle', text: 'Sandbox is stopped.', running: false };
    default: return { kind: 'idle', text: 'Sandbox has not been created yet.', running: false };
  }
}

function foreignNotice(status) {
  const owner = status && typeof status.foreign === 'string' ? status.foreign.trim() : '';
  if (!owner) return null;
  return { kind: 'warn', text: `Owned by another Clodex instance (${owner}) — read-only here`, running: false };
}

function refLineText(status) {
  const ref = status && typeof status.ref === 'string' ? status.ref.trim() : '';
  if (!ref) return '';
  const sha = status && typeof status.sha === 'string' ? status.sha.trim() : '';
  return sha ? `${ref} @ ${sha.slice(0, 8)}` : ref;
}

// The browser-reachable address of the container's web frontend (the host web
// port publish). localhost, not 127.0.0.1, to match the compose comment + what
// users type.
function openUrl(webPort) {
  return `http://localhost:${webPort}`;
}

// The effective-ports line shown while a box runs (M6b bug #4 follow-on).
// `effective` is status.ports ({web,wirescope,wire} or a subset) or null when
// stopped/absent → '' (the caller hides the line, nothing true to say).
function portsLineText(effective, asked) {
  if (!effective) return '';
  const roles = [['web', 'Web'], ['wirescope', 'Wirescope'], ['wire', 'Peer wire']];
  const parts = [];
  for (const [role, label] of roles) {
    const p = Number(effective[role]);
    if (!Number.isFinite(p)) continue;
    const a = asked ? Number(asked[role]) : NaN;
    parts.push(Number.isFinite(a) && a !== p ? `${label} ${p} (asked ${a})` : `${label} ${p}`);
  }
  return parts.join(' · ');
}

const PORTS_INVALID = 'Ports must be distinct integers between 1024 and 65535.';

function validatePorts(ports) {
  const vals = ['web', 'wirescope', 'wire'].map((k) => (ports ? ports[k] : undefined));
  if (!vals.every((v) => Number.isInteger(v) && v >= 1024 && v <= 65535)) return PORTS_INVALID;
  if (new Set(vals).size !== vals.length) return PORTS_INVALID;
  return null;
}

function sandboxDeleteConfirmText(label) {
  return `Delete sandbox "${label}"? Its container is stopped and removed, it's dropped from the peer list, and its state folder (~/.clodex/boxes/<id>: seats, tickets, login) is deleted. The project folder is not touched.`;
}

function sandboxDeleteToast(label, r) {
  if (!r || r.ok === false) return { failed: true, text: `Delete sandbox failed: ${(r && r.error) || 'unknown error'}`, opts: { kind: 'error', duration: 9000 } };
  if (r.downError) return { failed: false, text: `Sandbox "${label}" deleted, but stop reported: ${r.downError}`, opts: { kind: 'warn', duration: 9000 } };
  return { failed: false, text: `Sandbox "${label}" deleted (volumes left behind).`, opts: { kind: 'peer-ui' } };
}

const FIXED_SHA_RE = /^[0-9a-f]{7,40}$/i;

function sandboxRebuiltLine(label, image) {
  if (!image) return `Rebuilt ${label} on the current code.`;
  if (image.kind === 'image') return `Rebuilt ${label} from image ${image.image}`;
  if (!image.ref) return `Rebuilt ${label} on the dev checkout`;
  const at = image.sha && !String(image.sha).toLowerCase().startsWith(String(image.ref).toLowerCase()) ? `${image.ref} @ ${String(image.sha).slice(0, 8)}` : image.ref;
  const pinned = FIXED_SHA_RE.test(image.ref) ? ' — pinned; set ref to a branch to track it' : '';
  return `Rebuilt ${label} on ${at}${pinned}`;
}

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

function sizeText(bytes) {
  if (bytes % GIB === 0) return `${bytes / GIB}g`;
  return `${Math.round(bytes / MIB)}m`;
}

function usageMemText(bytes) {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GiB`;
  return `${Math.round(bytes / MIB)} MiB`;
}

function limitsLineText(status) {
  const applied = status && status.state === 'running' && status.limits ? status.limits.applied : null;
  if (!applied) return 'applies on the next Start';
  const parts = [];
  if (applied.cpus != null) parts.push(`${applied.cpus} cpu`);
  if (applied.memory != null) parts.push(sizeText(applied.memory));
  if (applied.pids != null) parts.push(`${applied.pids} pids`);
  let text = `applied: ${parts.length ? parts.join(' / ') : 'no limits'}`;
  const u = status.usage;
  if (u && Number.isFinite(u.cpuPercent) && Number.isFinite(u.memBytes)) {
    text += ` · using ${Math.round(u.cpuPercent)}% cpu, ${usageMemText(u.memBytes)}`;
  }
  return text;
}

function figuresHint(figures) {
  const f = figures || {};
  const ncpu = Number.isFinite(f.ncpu) && f.ncpu > 0 ? f.ncpu : null;
  const mem = Number.isFinite(f.memTotal) && f.memTotal > 0 ? f.memTotal : null;
  const gib = mem == null ? null : mem / GIB;
  return {
    cpus: ncpu == null ? 'of unknown cores' : `of ${ncpu} cores`,
    memory: gib == null ? 'of unknown VM memory' : `of ${Number.isInteger(gib) ? gib : gib.toFixed(1)} GiB VM`,
  };
}

function bootstrapLineText(status) {
  const b = status && status.bootstrap;
  const c = (b && b.configured) || {};
  if (!b || !(Number(c.packages) > 0 || c.setup || c.start)) return 'not configured';
  if (b.noHooks === true) return 'running WITHOUT hooks';
  const setup = b.setup && typeof b.setup === 'object' ? b.setup : null;
  const start = b.start && typeof b.start === 'object' ? b.start : null;
  if (b.degraded === true) return `SETUP FAILED${setup ? ` exit ${setup.exit} at ${setup.at}` : ''} — box is degraded`;
  let startText = '';
  if (start && start.exit == null) startText = `start hook running pid ${start.pid}`;
  else if (start) startText = `start hook exited ${start.exit}`;
  if (setup && setup.exit === 0) return `setup ok (script sha ${String(setup.sha || '').slice(0, 8)}) at ${setup.at}${startText ? ` · ${startText}` : ''}`;
  return startText || 'applies on the next Rebuild';
}

function bootstrapHistoryRows(config) {
  const rows = config && Array.isArray(config.bootstrapHistory) ? config.bootstrapHistory : [];
  return rows.filter((h) => h && typeof h === 'object').reverse()
    .map((h) => `${h.at} ${h.writer}/${h.seat || '-'} ${h.field} ${h.sha}`);
}

function normLimits(l) {
  const v = (x) => (x == null ? '' : String(x).trim()) || null;
  const o = l || {};
  return [v(o.cpus), v(o.memory), v(o.pids), v(o.shmSize)];
}

function normBootstrap(b) {
  const o = b || {};
  const pk = Array.isArray(o.packages) ? o.packages.join(' ') : String(o.packages || '');
  return [pk.trim().split(/\s+/).filter(Boolean).join(' '), o.setup || '', o.start || ''];
}

function advancedDirty(applied, editors) {
  const a = applied || {};
  const e = editors || {};
  const differ = (x, y) => x.some((v, i) => v !== y[i]);
  return {
    limits: differ(normLimits(a.limits), normLimits(e.limits)),
    bootstrap: differ(normBootstrap(a.bootstrap), normBootstrap(e.bootstrap)),
  };
}

function saveLabel(base, dirty) {
  return dirty ? `${base} •` : base;
}

module.exports = { advancedDirty, saveLabel, bootstrapLineText, bootstrapHistoryRows, limitsLineText, figuresHint, sandboxRebuiltLine, sandboxDeleteConfirmText, sandboxDeleteToast, detectNotice, sandboxActionGate, sandboxGateTreatment, boxRowStartGated, statusNotice, foreignNotice, refLineText, openUrl, portsLineText, validatePorts };
