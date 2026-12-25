// output.js — Human output is compact, no color, no emoji.
//
// Pure string builders + a thin print seam (injectable for tests).
'use strict';

const { toYaml } = require('./yaml');

function jsonLine(obj) { return JSON.stringify(obj); }

// Strip ANSI escape sequences from raw PTY output so piped `exec` text is clean.
// Reimplemented locally (no app require) and WIDER than intent-scanner's line
// regex, because real terminal bytes carry more than SGR: OSC (title/hyperlink,
// terminated by BEL / ESC-backslash / 0x9C) and CSI with private/intermediate
// params (cursor moves, `?`-mode sets). This is the canonical `ansi-regex`
// pattern (Sindre Sorhus, MIT) inlined to keep the CLI dependency-free — one
// shared-prefix alternation, so OSC vs CSI resolves correctly. Written with
// unicode escapes so the source stays plain ASCII.
const ANSI_RE = new RegExp(
  '[\\u001B\\u009B][[\\]()#;?]*'
  + '(?:'
  +   '(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?'
  +   '(?:\\u0007|\\u001B\\u005C|\\u009C)'
  + '|'
  +   '(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-ntqry=><~]'
  + ')',
  'g');
function stripAnsi(s) { return String(s).replace(ANSI_RE, ''); }

// sessions → a compact table. Columns: NAME TYPE ACTIVITY CWD.
function renderSessions(sessions) {
  const rows = (sessions || []).map((s) => [
    s.name || '',
    s.type || '',
    s.activity || '',
    s.cwd || '',
  ]);
  return table(['NAME', 'TYPE', 'ACTIVITY', 'CWD'], rows);
}

function renderSessionsWide(sessions) {
  const rows = (sessions || []).map((s) => [
    s.name || '',
    s.type || '',
    s.activity || '',
    s.cwd || '',
    s.workspace || '',
  ]);
  return table(['NAME', 'TYPE', 'ACTIVITY', 'CWD', 'WORKSPACE'], rows);
}

function renderNames(type, items) {
  return (items || []).map((it) => `${type}/${it.name || it.id || ''}`).join('\n');
}

function renderWorkspaces(workspaces) {
  const rows = (workspaces || []).map((w) => [w.id || '', w.name || '']);
  return table(['ID', 'NAME'], rows);
}

function renderPeers(peers) {
  const rows = (peers || []).map((p) => [
    p.id || '',
    p.label || '',
    p.online ? 'true' : 'false',
    p.host || '',
    p.version || '',
  ]);
  return table(['ID', 'LABEL', 'ONLINE', 'HOST', 'VERSION'], rows);
}

function renderPeersWide(peers) {
  const rows = (peers || []).map((p) => [
    p.id || '',
    p.label || '',
    p.online ? 'true' : 'false',
    p.host || '',
    p.version || '',
    p.url || '',
    p.platform || '',
  ]);
  return table(['ID', 'LABEL', 'ONLINE', 'HOST', 'VERSION', 'URL', 'PLATFORM'], rows);
}

function renderTeams(teams) {
  return table(['NAME'], (teams || []).map((t) => [t.name || '']));
}

function renderTickets(tickets) {
  const rows = (tickets || []).map((t) => [t.id || '', t.team || '', t.state || '', t.title || '']);
  return table(['ID', 'TEAM', 'STATE', 'TITLE'], rows);
}

function renderTicketsWide(tickets) {
  const rows = (tickets || []).map((t) => [
    t.id || '', t.team || '', t.state || '', t.title || '', t.assignee || '',
    (t.worktree && t.worktree.branch) || '',
  ]);
  return table(['ID', 'TEAM', 'STATE', 'TITLE', 'ASSIGNEE', 'BRANCH'], rows);
}

function renderSandboxes(sandboxes) {
  return table(['ID', 'LABEL'], (sandboxes || []).map((s) => [s.id || '', s.label || '']));
}

function offerCells(source, peer, offer) {
  const o = offer || {};
  const f = o.facts || {};
  const platforms = f.runtime && Array.isArray(f.runtime.platforms) ? f.runtime.platforms : [];
  const r = platforms.length ? f.runtime : {};
  const cpus = Number.isInteger(r.cpus) ? r.cpus : f.cpus;
  const memMb = Number.isInteger(r.memMb) ? r.memMb : f.memMb;
  let memory = '';
  if (Number.isInteger(memMb)) memory = memMb >= 1024 ? `${Math.round(memMb / 1024)}G` : `${memMb}M`;
  return [
    source, peer, o.slots == null ? '' : String(o.slots),
    o.custom && typeof o.custom === 'object' ? String(o.custom.label || 'yes') : '', o.open ? 'yes' : 'no',
    `${f.os || '?'}/${f.arch || '?'}`, cpus == null ? '' : String(cpus), memory,
    platforms.length ? platforms.join(',') : 'none',
  ];
}

function renderOffers(body) {
  const b = body || {};
  const rows = [];
  if (b.own) rows.push(offerCells('self', '-', b.own));
  for (const r of b.offers || []) rows.push(offerCells(r.provenance || '', r.name || '', r.offer));
  return table(['SOURCE', 'PEER', 'SLOTS', 'CUSTOM', 'OPEN', 'OS/ARCH', 'CPUS', 'MEMORY', 'RUNTIME'], rows);
}

function fmtSpan(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

const TESTJOB_QUIET_MS = 5 * 60000;

function testjobsBoxText(box) {
  const b = box || {};
  if (b.state === 'ready') return `box image ${b.image || '?'}`;
  if (b.state === 'held') return `box held: ${b.why || ''}`;
  if (b.state === 'unavailable') return `box unavailable: ${b.why || ''}`;
  if (b.state === 'labels-only') return 'no default box image';
  return 'no box configured';
}

function testjobCells(job, state, age, quiet, passFail) {
  return [
    state, job.team || '-', job.ticket || job.id || '-', job.shadow === true ? `${job.kind || '-'} (shadow)` : job.kind || '-',
    job.isolation || '-', job.image || '-', age, quiet, passFail,
  ];
}

function testjobQuietMs(job, at) {
  if (job.phase !== 'run' || job.runStartedAt == null) return null;
  const gap = at - (job.lastOutputAt != null && job.lastOutputAt > job.runStartedAt ? job.lastOutputAt : job.runStartedAt);
  return gap > TESTJOB_QUIET_MS ? gap : null;
}

const EXCLUSIVE_IGNORED_WHY = { mode: 'runner setting', lane: 'long lane' };

function testjobState(job) {
  const phase = job.phase || '-';
  if (job.exclusive === 'ignored') {
    const why = Object.hasOwn(EXCLUSIVE_IGNORED_WHY, job.exclusiveReason) ? EXCLUSIVE_IGNORED_WHY[job.exclusiveReason] : 'reason not given';
    return `${phase} (exclusive ignored: ${why})`;
  }
  if (job.exclusive !== 'honoured') return phase;
  return phase === 'queued' ? 'waiting for an idle runner (exclusive)' : `${phase} exclusive`;
}

function renderTestjobs(body) {
  const b = body || {};
  if (!b.enabled) return 'test runner: off on this node';
  const snap = b.snapshot;
  if (!snap) return 'test runner: on, not started on this node';
  const at = Number(snap.at) || 0;
  const slots = snap.slots || {};
  const live = (job) => {
    const since = job.startedAt != null ? job.startedAt : job.queuedAt;
    const quiet = testjobQuietMs(job, at);
    return testjobCells(job, testjobState(job), fmtSpan(at - since), quiet == null ? '-' : fmtSpan(quiet), '');
  };
  const rows = [
    ...(snap.running || []).map(live),
    ...(snap.waiting || []).map(live),
    ...(snap.recent || []).map((job) => testjobCells(
      job, job.outcome || '-', job.runMs != null ? fmtSpan(job.runMs) : '-', '-',
      job.pass != null ? `${job.pass}/${job.fail}` : '-')),
  ];
  const quietCount = (snap.running || []).filter((job) => testjobQuietMs(job, at) != null).length;
  const head = `slots ${slots.inUse == null ? '?' : slots.inUse}/${slots.total == null ? '?' : slots.total} in use, ${quietCount ? `${quietCount} quiet, ` : ''}${testjobsBoxText(snap.box)}`;
  return `${head}\n${table(['STATE', 'TEAM', 'TICKET', 'KIND', 'ISOLATION', 'IMAGE', 'AGE', 'QUIET', 'PASS/FAIL'], rows)}`;
}

function inertOutput(text) {
  return String(text)
    .replace(/(?:\x1b[\]P^_X]|[\x90\x98\x9d\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[ -/]*[0-~]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

function renderTestjobOutput(body, { tail = null } = {}) {
  if (body.expired) return 'output expired';
  if (!body.total) return body.live ? 'no output yet' : 'no output';
  let lines = inertOutput(body.text).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let cut = body.offset > 0;
  if (tail != null && lines.length > tail) { lines = lines.slice(lines.length - tail); cut = true; }
  return [...(cut ? ['… earlier output not shown …'] : []), ...lines].join('\n');
}

function renderAgents(agents) {
  const rows = (agents || []).map((a) => [a.name || '', a.model || '', a.description || '']);
  return table(['NAME', 'MODEL', 'DESCRIPTION'], rows);
}

function renderAgentsWide(agents) {
  const rows = (agents || []).map((a) => [a.name || '', a.model || '', a.description || '', a.tools || '']);
  return table(['NAME', 'MODEL', 'DESCRIPTION', 'TOOLS'], rows);
}

function renderDocs(docs) {
  const rows = (docs || []).map((d) => [d.name || '', d.section || '', d.title || '']);
  return table(['NAME', 'SECTION', 'TITLE'], rows);
}

function renderDocHits(hits) {
  const rows = (hits || []).map((h) => [h.name || '', h.heading || '', h.snippet || '']);
  return table(['NAME', 'HEADING', 'SNIPPET'], rows);
}

function renderWorktrees(worktrees) {
  const rows = (worktrees || []).map((w) => [w.path || '', w.branch || '', w.head || '']);
  return table(['PATH', 'BRANCH', 'HEAD'], rows);
}

function renderWorktreesWide(worktrees) {
  const yes = (v) => (v ? 'yes' : '');
  const rows = (worktrees || []).map((w) => [
    w.path || '', w.branch || '', w.head || '',
    yes(w.isMain), yes(w.detached), yes(w.locked), yes(w.prunable),
  ]);
  return table(['PATH', 'BRANCH', 'HEAD', 'MAIN', 'DETACHED', 'LOCKED', 'PRUNABLE'], rows);
}

function renderResources(resources) {
  const rows = (resources || []).map((r) => [
    r.name || '',
    r.singular || '',
    r.scope || '',
    (r.verbs || []).join(','),
  ]);
  return table(['NAME', 'SINGULAR', 'SCOPE', 'VERBS'], rows);
}

function renderDescribe(obj) {
  const entries = Object.entries(obj || {});
  if (!entries.length) return '';
  const w = Math.max(...entries.map(([k]) => k.length));
  return entries
    .map(([k, v]) => `${(k + ':').padEnd(w + 1)} ${describeValue(v)}`)
    .join('\n');
}

function modelOf(extraArgs) {
  const argv = Array.isArray(extraArgs) ? extraArgs.map(String) : [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model' && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith('--model=')) return argv[i].slice('--model='.length);
  }
  return null;
}

function listOr(v, empty = '-') {
  return Array.isArray(v) && v.length ? v.join(', ') : empty;
}

function isoOf(ts) {
  if (ts == null || ts === '') return '-';
  const d = new Date(typeof ts === 'number' ? ts : String(ts));
  return Number.isFinite(d.getTime()) ? d.toISOString() : String(ts);
}

function turnsLine(act) {
  if (act.turnsError) return `- (${act.turnsError})`;
  const n = act.turns == null ? 0 : act.turns;
  return act.turnsPartial ? `${n} (partial, ${act.turnsSkipped || 0} skipped)` : n;
}

function describeSession(body) {
  const { session, capabilities: c, activity: a } = body || {};
  const lines = ['Session', renderDescribe(session || {}), '', 'Capabilities'];
  if (!c) {
    lines.push('capabilities: unavailable (no persisted args)');
  } else {
    const tools = Object.entries(c.effectiveTools || {}).map(([k, v]) => `${k}=${(v && v.value) || v}`);
    const prompts = [c.systemPromptFile, ...(Array.isArray(c.appendPromptFiles) ? c.appendPromptFiles : [])].filter(Boolean);
    lines.push(renderDescribe({
      model: modelOf(c.extraArgs) || '-',
      effort: c.effort || '-',
      io: c.io || '-',
      effectiveTools: listOr(tools),
      disabledTools: listOr(c.disabledTools),
      intents: Array.isArray(c.intents) ? listOr(c.intents) : 'all',
      mcpServers: Array.isArray(c.mcpServers) ? listOr(c.mcpServers) : 'local-only',
      prompts: listOr(prompts),
      plugins: Array.isArray(c.plugins) ? listOr(c.plugins) : 'all',
      execGrants: listOr(c.execGrants),
    }));
  }
  const act = a || {};
  lines.push('', 'Activity', renderDescribe({
    turns: turnsLine(act),
    lastTurn: isoOf(act.lastTurnTs),
    pendingMail: act.pendingMail == null ? 0 : act.pendingMail,
    transcript: act.transcriptPath || '-',
  }));
  return lines.join('\n');
}

function renderProfile(body) {
  if (!body || !body.profile) return '(no profile)';
  return String(body.yaml || '').replace(/\n$/, '');
}

function describePeer(peer) {
  const { sessions, ...rest } = peer || {};
  const lines = [renderDescribe(rest), 'sessions:'];
  for (const s of sessions || []) lines.push(`  ${(s && (s.name || s.id)) || ''}`);
  return lines.join('\n');
}

function describeTeam(team) {
  const { roles, activity, ...rest } = team || {};
  const lines = [renderDescribe(rest), 'roles:'];
  for (const [name, def] of Object.entries(roles || {})) lines.push(`  ${name}  ${describeValue(def)}`);
  lines.push('activity:');
  for (const [key, value] of Object.entries(activity || {})) {
    if (key !== 'roles') { lines.push(`  ${key}  ${describeValue(value)}`); continue; }
    lines.push('  roles:');
    for (const [name, def] of Object.entries(value || {})) lines.push(`    ${name}  ${describeValue(def)}`);
  }
  return lines.join('\n');
}

function describeSandbox(sandbox) {
  const { ports, ...rest } = sandbox || {};
  const lines = [renderDescribe(rest), 'ports:'];
  for (const [name, port] of Object.entries(ports || {})) lines.push(`  ${name}  ${describeValue(port)}`);
  return lines.join('\n');
}

function describeAgent(agent) {
  const { content, ...rest } = agent || {};
  return `${renderDescribe(rest)}\n\n${content == null ? '' : String(content)}`;
}

function describeDoc(doc) {
  const { content, ...rest } = doc || {};
  return `${renderDescribe(rest)}\n\n${content == null ? '' : String(content)}`;
}

function describeValue(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

// transcript messages → role-prefixed lines, blank line between turns.
function renderTranscript(messages, opts = {}) {
  const stamp = opts && opts.timestamps
    ? (m) => `${m.ts == null ? '-' : m.ts} `
    : () => '';
  return (messages || [])
    .map((m) => `${stamp(m)}[${m.role}] ${m.text}`)
    .join('\n\n');
}

// hello identity → a few labeled lines.
function renderInfo(hello) {
  const lines = [
    `app       ${hello.app || ''}`,
    `host      ${hello.host || ''}`,
    `version   ${hello.version || ''}`,
    `platform  ${hello.platform || ''}`,
    `caps      ${(hello.caps || []).join(' ')}`,
  ];
  return lines.join('\n');
}

// Left-aligned monospace-ish table with two-space gutters.
function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] || '').length)));
  const fmt = (cols) => cols.map((c, i) => String(c || '').padEnd(i === cols.length - 1 ? 0 : widths[i])).join('  ').replace(/\s+$/, '');
  return [fmt(headers), ...rows.map(fmt)].join('\n');
}

// A print seam so tests can capture without touching real stdout.
function makePrinter(write = (s) => process.stdout.write(s)) {
  let emitted = 0;
  return {
    format: 'json',
    line(s) { write(s + '\n'); },
    json(obj) {
      if (this.format !== 'yaml') { write(jsonLine(obj) + '\n'); emitted++; return; }
      if (emitted > 0) write('---\n');
      write(toYaml(obj));
      emitted++;
    },
  };
}

module.exports = {
  jsonLine, stripAnsi, ANSI_RE, renderSessions, renderSessionsWide, renderNames, renderWorkspaces,
  renderPeers, renderPeersWide, renderTeams, renderTickets, renderTicketsWide, renderSandboxes, renderOffers, renderTestjobs, renderTestjobOutput, inertOutput, TESTJOB_QUIET_MS,
  renderAgents, renderAgentsWide, renderDocs, renderDocHits, renderWorktrees, renderWorktreesWide,
  renderResources, renderDescribe, renderProfile,
  describeSession, describePeer, describeTeam, describeSandbox, describeAgent, describeDoc,
  renderTranscript, renderInfo, table, makePrinter,
};
