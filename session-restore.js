// session-restore.js — the restore-on-launch core, lifted verbatim from the
// `app:restore-sessions` IPC handler (Phase 2 of the engine extraction). Plain
// Node, zero electron: the handler used to close over main.js module globals, so
// it could never be unit-tested (a test can't require main.js under Electron's
// ABI). This leaf takes those collaborators as an injected deps object instead,
// so both the Electron adapter (a thin main.js closure passes the globals) and a
// future headless engine share ONE restore path, and the failure semantics are
// finally test-pinned.
//
// Load-bearing: a session that throws during restore is NOT removed from
// persistence; it comes back as a `{ failed: true }` entry so the renderer's
// retry/forget UI can offer it. Silently wiping it was the pre-v0.5.3
// "upgrade kills my agents" bug (see CLAUDE.md gotcha).
//
// `readCtxFor` is injected (not inlined) because it moved to main.js alongside
// this extraction — it was a single-consumer local const in ipc-handlers, and the
// closure that now calls this leaf owns it. See its main.js header for the why.

'use strict';

const { voiceModeOf } = require('./voice-settings');
const { adapterFor, postureOf } = require('./cli-adapters');
const { stampServedAge } = require('./proxy-util');
const { isReservedSenderName } = require('./system-senders');
const { wakeOnOf } = require('./assistant-sleep');
const { ARCHIVED, EXITED, NO_TYPE, startFateOf } = require('./startable-workspaces');

function archivedSnapshotFor({ manager, entry }) {
  return {
    name: entry.name,
    type: entry.type,
    cwd: entry.cwd,
    label: entry.label || null,
    backend: entry.backend || null,
    // Team name owning this cwd (sidebar group-by-project key), or null.
    team: manager.teamNameFor(entry.cwd, entry.name),
    archived: true,
    archivedAt: entry.archivedAt,
    createdAt: entry.createdAt || null,
    movedTo: entry.movedTo || null,
    ...(entry.archiveCause ? { archiveCause: entry.archiveCause } : {}),
    ...(entry.asleepAt ? { asleepAt: entry.asleepAt, wakeOn: wakeOnOf(entry) } : {}),
  };
}

function exitedSnapshotFor({ manager, entry }) {
  return {
    name: entry.name,
    type: entry.type,
    cwd: entry.cwd,
    label: entry.label || null,
    backend: entry.backend || null,
    team: manager.teamNameFor(entry.cwd, entry.name),
    exited: true,
    exitedAt: entry.exitedAt,
    exitCode: typeof entry.exitCode === 'number' ? entry.exitCode : null,
    exitSignal: entry.exitSignal || null,
    createdAt: entry.createdAt || null,
  };
}

function liveSnapshotFor({ manager, entry, session, readCtxFor, proxyPoller, quiet = false }) {
  const replay = (!quiet && session.pendingOutput) || null;
  if (!quiet) session.pendingOutput = '';
  return {
    name: entry.name,
    type: entry.type,
    cwd: entry.cwd,
    label: entry.label || null,
    effort: typeof entry.effort === 'string' && entry.effort ? entry.effort : null,
    posture: postureOf(adapterFor(entry.type), Array.isArray(entry.extraArgs) ? entry.extraArgs : []),
    backend: session.backend || null,
    team: manager.teamNameFor(entry.cwd, entry.name),
    replay,
    // Seed the sidebar dot with the CURRENT state — activity events
    // while detached were dropped, so without this a busy or blocked
    // session reattaches showing idle grey until its next transition.
    activity: session.activityState || 'idle',
    compacting: session.compacting || null,
    attention: session.needsAttention || null,
    pendingCount: manager.pendingCountFor(entry.name),
    createdAt: entry.createdAt || null,
    ...readCtxFor(entry.name, entry.type),
    proxy: proxyPoller.snapshot(entry.name),
  };
}

function stampConfigFlags(row, entry) {
  if (entry.noWire === true) row.noWire = true;
  if (entry.io === 'stream') row.io = 'stream';
  if (typeof entry.effort === 'string' && entry.effort) row.effort = entry.effort;
  row.posture = postureOf(adapterFor(entry.type), Array.isArray(entry.extraArgs) ? entry.extraArgs : []);
  row.voice = voiceModeOf(entry);
  if (typeof entry.fixFor === 'string' && entry.fixFor) row.fixFor = entry.fixFor;
  if (entry.worktree && typeof entry.worktree.path === 'string' && entry.worktree.path) row.worktreePath = entry.worktree.path;
  return row;
}

const CREATING_POLL_MS = 50;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startedElsewhere(manager, name, sleepFn) {
  while (!manager.sessions.has(name) && manager._creating && manager._creating.has(name)) {
    await sleepFn(CREATING_POLL_MS);
  }
  return manager.sessions.get(name) || null;
}

async function restoreSessionsForWorkspace({
  workspaceId, persistence, manager, proxyPoller,
  maybeCompactBeforeResume, readCtxFor, log, quiet = false, sleepFn = defaultSleep,
}) {
  const saved = persistence.listForWorkspace(workspaceId);
  const restored = [];
  const reportStartedElsewhere = (entry, session) => {
    log.info('session', `restore ${entry.name}: already started by another path — reported as running`);
    restored.push(liveSnapshotFor({ manager, entry, session, readCtxFor, proxyPoller, quiet }));
  };
  for (const entry of saved) {
    const running = manager.sessions.has(entry.name);
    const fate = startFateOf(entry);
    // Archived sessions keep their record but are NOT re-spawned. Surface them
    // as archived rows so the sidebar's status filter (active/archived/all) has
    // something to show and the operator can resume them on demand.
    if (fate === ARCHIVED && !running) {
      restored.push(archivedSnapshotFor({ manager, entry }));
      continue;
    }
    if (fate === EXITED && !running) {
      restored.push(exitedSnapshotFor({ manager, entry }));
      continue;
    }
    if (running) {
      // Already running — report it and flush any buffered output so the
      // new terminal shows everything that happened while detached
      restored.push(liveSnapshotFor({
        manager, entry, session: manager.sessions.get(entry.name), readCtxFor, proxyPoller, quiet,
      }));
      continue;
    }
    if (fate === NO_TYPE) {
      log.info('session', `restore ${entry.name}: record has no type yet — not started`);
      continue;
    }
    if (isReservedSenderName(entry.name)) log.warn('session', `restoring ${entry.name}: the name is reserved for a system sender — its messages are defused and never marked as the operator's`);
    try {
      // Resume-time bake (opt-in, fail-safe): slim the transcript before
      // --resume so the replayed prefix is small + permanently slimmer. Safe
      // regardless of cache warmth — the bake is byte-identical to the live
      // wire (bake ⊆ live-strip), so it can't bust a warm prefix. No-op unless
      // the compactOnResume setting + a live wirescope are both present.
      await maybeCompactBeforeResume(entry);
      const raced = await startedElsewhere(manager, entry.name, sleepFn);
      if (raced) {
        reportStartedElsewhere(entry, raced);
        continue;
      }
      const cwd = manager.resumeCwdOf(entry);
      await manager.create(
        entry.name,
        entry.type,
        cwd,
        entry.extraArgs || [],
        entry.sessionId,
        workspaceId,
        entry.systemPrompt || null,
        false,
        entry.proxy ?? null,
        entry.agents || [],
        entry.denyBuiltins || [],
        entry.disabledTools || [],
        entry.disabledSkills || [],
        entry.injectSkills || [],
        entry.systemPromptFile || null,
        entry.appendPromptFiles || [],
        Array.isArray(entry.execCommands) ? entry.execCommands : [],
        Array.isArray(entry.intents) ? entry.intents : null,
        (entry.env && typeof entry.env === 'object') ? entry.env : null,
        false,             // mint — a restore re-creates a persisted name by design
        entry.noWire === true,
        Array.isArray(entry.plugins) ? entry.plugins : null,
        Array.isArray(entry.shellDeny) ? entry.shellDeny : null,
        typeof entry.fixFor === 'string' ? entry.fixFor : null,
        entry.io || 'pty',
        typeof entry.effort === 'string' ? entry.effort : null,
        Array.isArray(entry.protectCredentials) ? entry.protectCredentials : null,
        Array.isArray(entry.mcpServers) ? entry.mcpServers : [],
      );
      if (entry.class === 'assistant') persistence.upsert({ name: entry.name, awokeAt: Date.now() });
      restored.push({
        name: entry.name,
        type: entry.type,
        cwd,
        label: entry.label || null,
        backend: (manager.sessions.get(entry.name) || {}).backend || null,
        team: manager.teamNameFor(cwd, entry.name),
        createdAt: entry.createdAt || null,
        ...readCtxFor(entry.name, entry.type),
        proxy: proxyPoller.snapshot(entry.name),
      });
    } catch (err) {
      const raced = await startedElsewhere(manager, entry.name, sleepFn);
      if (raced && err.code !== 'ESESSIONEXISTS') {
        log.warn('session', `restore ${entry.name}: create() threw after the seat went live (${err.message}) — reported as running`);
        restored.push(liveSnapshotFor({ manager, entry, session: raced, readCtxFor, proxyPoller, quiet }));
        continue;
      }
      if (raced) {
        reportStartedElsewhere(entry, raced);
        continue;
      }
      // DO NOT remove from persistence — surface the failure to the UI
      // so the user can retry or delete. Silently wiping was the cause
      // of the "agents vanish after upgrade" bug.
      console.error(`Failed to restore session ${entry.name}:`, err.message);
      log.error('session', `restore failed ${entry.name}: ${err.message}`);
      restored.push({
        name: entry.name,
        type: entry.type,
        cwd: entry.cwd,
        label: entry.label || null,
        team: manager.teamNameFor(entry.cwd, entry.name),
        failed: true,
        error: err.message,
      });
    }
  }
  // Wire-off is persisted config, so it belongs on EVERY row shape this loop
  // emits — live-reattach, freshly restored, archived and failed alike.
  const byName = new Map(saved.map((e) => [e.name, e]));
  for (const r of restored) {
    const entry = byName.get(r.name);
    if (entry) stampConfigFlags(r, entry);
    if (r.proxy) r.proxy = stampServedAge(r.proxy);
  }
  return restored;
}

function rowsToShow({ rows, workspaceId, persistence, manager, proxyPoller, readCtxFor }) {
  if (!manager.windowForWorkspace(workspaceId)) return rows;
  return rows.map((row) => {
    const session = manager.sessions.get(row.name);
    const entry = persistence.get(row.name);
    if (!session || !entry || session.workspaceId !== workspaceId) return row;
    const live = stampConfigFlags(liveSnapshotFor({ manager, entry, session, readCtxFor, proxyPoller }), entry);
    if (live.proxy) live.proxy = stampServedAge(live.proxy);
    return live;
  });
}

function isAsleepAssistant(entry) {
  return !!(entry && entry.class === 'assistant' && entry.archivedAt && entry.asleepAt);
}

module.exports = {
  isAsleepAssistant, restoreSessionsForWorkspace, rowsToShow, liveSnapshotFor, archivedSnapshotFor, exitedSnapshotFor, stampConfigFlags,
};
