// clodex-paths.js — the single source of truth for the per-agent runtime path
// grammar under ~/.clodex. Pure leaf (like scope-util): no electron, no I/O,
// just string math over an injected root. NOT in the leak-scanner SCANNED
// lists.
//
// LAYOUT. Everything generated for ONE agent lives in a per-agent runtime dir
// with UNSUFFIXED names:
//
//   ~/.clodex/run/<name>/
//     transcript.jsonl   symlink → the CLI's live transcript (was {name}.jsonl)
//     agent.json         socket registry entry           (was {name}.json)
//     agent.sock         per-agent Unix socket            (was {name}.sock)
//     hook.sh            Claude SessionStart hook          (was {name}-hook.sh)
//     hook.json          --settings payload               (was {name}-hook.json)
//     hook-output.json   name-only SessionStart output    (was {name}-hook-output.json)
//     hook-digest.json   memory-digest SessionStart output(was {name}-hook-digest.json)
//     statusline.sh      statusline script                (was {name}-statusline.sh)
//     append-prompt.md   Claude --append-system-prompt-file(was {name}-append-prompt.md)
//     instructions.md    Codex model_instructions_file    (was {name}-instructions.md)
//     ctx                statusline-written ctx numbers    (was {name}-ctx)
//     ctxwarn            high-context reminder text        (was {name}-ctxwarn)
//     ctxwarn.sh         ctxwarn drain hook                (was {name}-ctxwarn.sh)
//     attn.jsonl         Notification-hook attention tail  (was {name}-attn.jsonl)
//     attn.sh            attention append hook             (was {name}-attn.sh)
//     acks               memory-mutation ack queue         (was {name}-acks)
//     acks.sh            ack drain hook                    (was {name}-acks.sh)
//     pending.sh         parked-DM drain hook              (was {name}-pending.sh)
//     ipcdelta.sh        IPC-prompt-delta drain hook (defensive legacy posture:
//                        never existed flat, but stays sweepable)
//     selection.jsonl    queued drawer ATTACHMENTS awaiting the next submit
//     selection.sh       attachment drain hook (same defensive posture)
//     notices.sh         deferred-notice drain hook (same defensive posture;
//                        the QUEUE it drains is at the shared root below)
//     bash-console/      settled Bash calls, one file per record (a DIRECTORY)
//     bash-console.sh    its PostToolUse/PostToolUseFailure spool writer
//     bash-live/         in-flight Bash calls, one observer per call (a DIRECTORY)
//     bash-live.sh       its PreToolUse observer
//     zsh/               generated ZDOTDIR for the drawer terminal's OSC 133
//                        shim — a DIRECTORY, unlike every other kind
//
// 30 per-agent artifacts. SHARED dirs keep their ~/.clodex ROOT spelling:
// messages/ (HARD — --add-dir scope + IPC_PROMPT teaching +
// historical spill pointers), pending/ (parked DMs, claims under pending/.claims/ — pending.sh RELOCATES but
// its BODY still targets ~/.clodex/pending/<name>/), promptcache/ (the frozen
// system prompt + its delta staging) and notices/ (queue.jsonl) — same
// script-RELOCATES-but-BODY-keeps-the-shared-spelling story, and all three MUST
// outlive the run dir, which is rm -rf'd on every exit, or the resume and the
// notice they exist to serve would find them gone,
// fix/ (a deploy-fix session's scratch cwd — fixDirFor; outlives run/<name>/), spill/ (intent-body spill — spillDirFor, confined+resolved by intent-spill.js; content-addressed, outlives run/<name>/ AND the seat; its messages/ subdir holds the never-swept copy of each message spill), agents/, skills/, library/, accounts/ + accounts.json (accounts.js is the authority), account-shadow.jsonl (account-shadow.js),
// plugins/ (the BYO plugin root — plugins/plugin-sources.md §3; deliberately NOT a
// KIND, since it is shared rather than per-agent, and constructed at the engine
// bootstrap like every other entry in this list), clodex.log,
// wire-shadow.jsonl + wire-shadow-diag.jsonl (the global wire log, split into a
// 14-day bulk lane and a kept-forever diagnostics lane — wire/shadow-log.js is
// the authority on which records go where and why),
// codex-session-hook.sh (shared Codex hook, routed by $WB_WRAP_NAME), setup.json, host-id.
//
// SEAT LAYOUT. A seat's durable state is collecting into ONE dir,
// sessions/<seat>/ (seatDirFor, a subdir per SEAT_KINDS entry), reached through
// its old spelling. seat-layout.js owns which spellings are links by now and
// which are still real; runDirFor is NOT rewritten (socket length — notes/).
//
// BASH-MIRRORED GRAMMAR. cli-hooks.js setupCodexHook resolves the agent name at
// RUNTIME ($WB_WRAP_NAME) and so rebuilds these paths in bash (LINK / OUTPUT:
// run/$NAME/{transcript.jsonl,hook-output.json}) — a change to the grammar below
// must reach that template too; the byte-pinned hook test enforces the mirror.

const path = require('path');
const os = require('os');
const crypto = require('crypto');

// The ~/.clodex root a caller falls back to when nothing injected one. Lives
// here, not in team-manifest.js, because both a TEAMS module and a project-scoped
// one (tickets-store) need it: importing it from teams would make the project
// board depend on the team subsystem it was decoupled from.
function defaultClodexHome() {
  return process.env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
}

// kind → the unsuffixed basename inside run/<name>/.
const KINDS = {
  transcript: 'transcript.jsonl',
  registry: 'agent.json',
  socket: 'agent.sock',
  intentSocket: 'intent.sock',
  intentCred: 'intent.cred',
  identScript: 'hook-ident.sh',
  hook: 'hook.sh',
  settings: 'hook.json',
  mcpConfig: 'mcp.json',
  mcpCatalog: 'mcp-tools.json',
  hookOutput: 'hook-output.json',
  hookDigest: 'hook-digest.json',
  statusline: 'statusline.sh',
  appendPrompt: 'append-prompt.md',
  instructions: 'instructions.md',
  ctx: 'ctx',
  ctxwarn: 'ctxwarn',
  ctxwarnScript: 'ctxwarn.sh',
  attn: 'attn.jsonl',
  attnScript: 'attn.sh',
  delivered: 'delivered.jsonl',
  acks: 'acks',
  acksScript: 'acks.sh',
  pendingScript: 'pending.sh',
  subqScript: 'subq.sh',
  ipcdeltaScript: 'ipcdelta.sh',
  selection: 'selection.jsonl',
  selectionScript: 'selection.sh',
  noticeScript: 'notices.sh',
  bashConsole: 'bash-console',
  bashConsoleScript: 'bash-console.sh',
  bashLive: 'bash-live',
  bashLiveScript: 'bash-live.sh',
  bashGuardScript: 'bash-guard.sh',
  pollGuardScript: 'poll-guard.sh',
  pollState: 'poll-state',
  toolBoundaryScript: 'tool-boundary.sh',
  turnScript: 'turn.sh',
  // A DIRECTORY kind, like bashConsole and bashLive above: zsh reads a whole
  // set of startup files from $ZDOTDIR, so the shim must be a dir.
  // The legacy sweep's rmSync is non-recursive and would refuse it, harmlessly:
  // no flat build ever wrote a `{name}-zsh` and the sweep is name-driven, so the
  // entry below exists only to keep every kind sweepable, per the invariant.
  //
  // The basename now UNDER-DESCRIBES it: bash's generated rc lives in this same
  // directory (term-shim.js writes `bashrc` into it). Sharing the dir is what
  // keeps bash out of this table entirely — no new kind, no new legacy suffix,
  // one dir per seat that goes with the seat. Renaming it shell-neutral would
  // strand every shim dir on disk: a migration bought for a nicer word.
  termShim: 'zsh',
  seatConfig: 'xdg',
};

// The OLD flat-grammar suffixes, per kind — what the one-time legacy sweep
// deletes as `{name}{suffix}` at the ~/.clodex root. Name-DRIVEN: the sweep
// only ever builds `{knownName}{suffix}`, never parses arbitrary filenames, so
// the shared collisions (wire-shadow.jsonl, codex-session-hook.sh) can never be
// misattributed to an agent.
const LEGACY_SUFFIXES = {
  transcript: '.jsonl',
  registry: '.json',
  socket: '.sock',
  intentSocket: '-intent.sock',
  intentCred: '-intent.cred',
  identScript: '-hook-ident.sh',
  hook: '-hook.sh',
  settings: '-hook.json',
  mcpConfig: '-mcp.json',
  mcpCatalog: '-mcp-tools.json',
  hookOutput: '-hook-output.json',
  hookDigest: '-hook-digest.json',
  statusline: '-statusline.sh',
  appendPrompt: '-append-prompt.md',
  instructions: '-instructions.md',
  ctx: '-ctx',
  ctxwarn: '-ctxwarn',
  ctxwarnScript: '-ctxwarn.sh',
  attn: '-attn.jsonl',
  attnScript: '-attn.sh',
  delivered: '-delivered.jsonl',
  acks: '-acks',
  acksScript: '-acks.sh',
  pendingScript: '-pending.sh',
  subqScript: '-subq.sh',
  ipcdeltaScript: '-ipcdelta.sh',
  selection: '-selection.jsonl',
  selectionScript: '-selection.sh',
  noticeScript: '-notices.sh',
  bashConsole: '-bash-console',
  bashConsoleScript: '-bash-console.sh',
  bashLive: '-bash-live',
  bashLiveScript: '-bash-live.sh',
  bashGuardScript: '-bash-guard.sh',
  pollGuardScript: '-poll-guard.sh',
  pollState: '-poll-state',
  toolBoundaryScript: '-tool-boundary.sh',
  turnScript: '-turn.sh',
  termShim: '-zsh',
  seatConfig: '-xdg',
};

// The per-agent runtime dir: ~/.clodex/run/<name>/.
function runDirFor(root, name) {
  return path.join(root, 'run', name);
}

const SEAT_KINDS = {
  messages: 'messages',
  notices: 'notices',
  promptcache: 'promptcache',
  memory: 'memory',
  spill: 'spill',
  monitors: 'monitors',
  run: 'run',
};

const LEGACY_SEAT_DIRS = {
  messages: ['messages'],
  notices: ['notices'],
  promptcache: ['promptcache'],
  memory: ['library', 'memory'],
  spill: ['spill'],
  monitors: ['monitors'],
  run: ['run'],
};

function seatDirFor(root, name) {
  return path.join(root, 'sessions', name);
}

function seatPathFor(root, name, kind) {
  const leaf = SEAT_KINDS[kind];
  if (!leaf) throw new Error(`clodex-paths: unknown seat kind '${kind}'`);
  return path.join(seatDirFor(root, name), leaf);
}

function legacySeatPathFor(root, name, kind) {
  const segs = LEGACY_SEAT_DIRS[kind];
  if (!segs) throw new Error(`clodex-paths: unknown seat kind '${kind}'`);
  return path.join(root, ...segs, name);
}

const FIX_DIR_MAX = 64;

function fixDirFor(root, host) {
  let leaf = String(host == null ? '' : host).toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, FIX_DIR_MAX)
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!leaf) leaf = 'peer';
  return path.join(root, 'fix', leaf);
}

function spillDirFor(root, name) {
  return path.join(root, 'spill', name);
}

// The per-PROJECT artifact dir: ~/.clodex/projects/<leaf>-<hash8>/. Task
// artifacts (specs, journals, design notes) and the TICKET BOARD
// (tickets.json — tickets-store.js) live here, NOT in the user's own repo —
// Clodex never writes a user project file, and a `tasks/` convention baked into
// a product other people clone would push our process into theirs.
//
// The leaf is for a human browsing ~/.clodex/projects; the hash is what makes
// it correct. Bare leaves collide silently — every second checkout is named
// `api`, `web`, or `cli`, and two of them sharing an artifact dir is a failure
// with no symptom.
//
// The hash is over the RESOLVED path, not the realpath: a symlinked checkout
// therefore gets a different artifact dir from its target. Deliberate — every
// project dir on disk was minted under this hashing, and switching to realpath
// would silently relocate all of them, orphaning artifacts nobody asked to
// move. Do not "fix" it without a migration.
function projectDirFor(root, projectPath) {
  return path.join(root, 'projects', leafHashKey(projectPath));
}

function leafHashKey(p) {
  const real = path.resolve(p);
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 8);
  return `${path.basename(real)}-${hash}`;
}

function workDirFor(root, projectPath) {
  return path.join(root, leafHashKey(projectPath));
}

function workRootFor({ dataDir, override, inBox = false }) {
  if (override !== undefined && override !== null) {
    if (typeof override !== 'string' || !path.isAbsolute(override)) return { root: null, split: true, source: 'override', error: 'not-absolute' };
    return { root: path.join(override, leafHashKey(dataDir)), split: true, source: 'override' };
  }
  if (inBox) return { root: path.join(dataDir, 'projects'), split: false, source: 'box' };
  return { root: `${path.resolve(dataDir)}-work`, split: true, source: 'default' };
}

// The absolute path to one per-agent artifact. Throws on an unknown kind so a
// typo fails loud at the call site rather than minting a stray file.
function pathFor(root, name, kind) {
  const base = KINDS[kind];
  if (!base) throw new Error(`clodex-paths: unknown kind '${kind}'`);
  return path.join(runDirFor(root, name), base);
}

// Every legacy flat path for one name, for the one-time sweep. Order-stable.
function legacyPathsFor(root, name) {
  return Object.values(LEGACY_SUFFIXES).map((suffix) => path.join(root, `${name}${suffix}`));
}

// The suffix set the orphan pass uses to recognize a stray root-level flat file
// (log-only). Returned longest-first so a reverse match prefers `-hook.sh` over
// a bare `.sh`-less form when deriving the would-be owner name.
function legacySuffixes() {
  return Object.values(LEGACY_SUFFIXES).slice().sort((a, b) => b.length - a.length);
}

function claudeProjectSlug(cwd) {
  return String(cwd == null ? '' : cwd).replace(/[/.]/g, '-');
}

function claudeProjectSlugs(cwd, fs) {
  const literal = claudeProjectSlug(cwd);
  let real = null;
  if (cwd && fs) { try { real = fs.realpathSync(String(cwd)); } catch { real = null; } }
  const realSlug = typeof real === 'string' && real ? claudeProjectSlug(real) : null;
  return realSlug && realSlug !== literal ? [realSlug, literal] : [literal];
}

function claudeProjectDirs(projectsRoot, cwd, fs) {
  return claudeProjectSlugs(cwd, fs).map((slug) => path.join(projectsRoot, slug));
}

function claudeProjectDirFor(projectsRoot, cwd, fs, file = null) {
  const dirs = claudeProjectDirs(projectsRoot, cwd, fs);
  for (const dir of dirs) {
    try { fs.statSync(file ? path.join(dir, file) : dir); return dir; } catch {}
  }
  return dirs[dirs.length - 1];
}

function claudeProjectPlaceDir(projectsRoot, cwd, fs) {
  return claudeProjectDirs(projectsRoot, cwd, fs)[0];
}

module.exports = {
  KINDS, LEGACY_SUFFIXES, runDirFor, fixDirFor, spillDirFor, pathFor, legacyPathsFor, legacySuffixes,
  projectDirFor, workDirFor, workRootFor, defaultClodexHome,
  SEAT_KINDS, seatDirFor, seatPathFor, legacySeatPathFor, claudeProjectSlug, claudeProjectSlugs,
  claudeProjectDirFor, claudeProjectPlaceDir,
};
