const { nextTicketId, recordEvent, titleLine, ticketTitle, extractTaskDir, extractMustFix, scanVerdict, countMustFix, mustFixTitles, ticketStarted, ticketInFlight, branchSlug, appendReworkReason, suiteProvenanceOf } = require('./tickets-store');
const teamCost = require('./team-cost');
const { defuseSenderLines } = require('./review-gate');
const { bootDialogNote, CODEX_PERMIT_REFUSAL } = require('./attention');
const { holdFingerprint } = require('./permission-holds');
const { isReservedSenderName, reservedSenderError } = require('./system-senders');
const { isReservedSeatName, reservedSeatError } = require('./pending-store');
const { buildReviewScope, ownRunTotals, reviewBeginLine, SUITE_GREEN, SUITE_AFTER_ACCEPT, SENT_BACK_BY_SUITE, SENT_BACK_BY_CONFLICT, quotedPaths } = require('./ticket-review-scope');
const { projectDirFor, workDirFor } = require('./clodex-paths');
const { createTicketFiles, seatWorkRoot } = require('./ticket-files');
const { closesDataFolder } = require('./credential-sandbox');
const { canonicalPath, cwdInData } = require('./seat-import');
const { workRootRefusal } = require('./work-root');
const { TEST_ROOTS } = require('./scripts/clodex-run-tests');
// Not named `path`: inside createTicketMethods that name is the injected one,
// and shadowing it would swap a fixture's probe for the real module.
const nodePath = require('path');
const {
  readTail, lastToolFromFile, lastApiErrorFrom, formatStallBody, formatOrphanBody,
  sumTreeCpuMs, parsePsRows, classifyReviewSeat, formatReviewSeatClause, didGrow,
} = require('./stall-evidence');
const { isDraftOpen, warmthNow } = require('./proxy-util');
const { maskSecrets } = require('./log-mask');
const { resolveAccountLabel, accountMissingError } = require('./accounts');
const { trackedSessionIds: entrySessionIds } = require('./session-info');
const { hostNotice } = require('./host-stamp');
const { idleClearAfterMs, IDLE_CLEAR_MIN_MS, NO_STREAM_NO_SLEEP } = require('./assistant-sleep');
const { localHalf, failingNames } = require('./suite-client');
const { mergeMark, flakeMark, heldLines } = require('./merge-hold');
const { ticketStep, stepText, stepHold, readSuiteLock, mergeRetryText } = require('./ticket-step');
const { RUNNER_ENV_TOKENS } = require('./intent-registry');
const { withoutHostCredentials } = require('./env-scopes');
const { OUTPUT_UNREAD_NOTICE, mergeRunEnv, phaseEnv, localPhaseEnv, localPhaseDropped, envDroppedLine, envDroppedRow, boxVerdict, fallbackOf, FALLBACK_CODES, pickRunner, missingShare, memberArch, PROBE_SETTLE_MS, runnerLoad, pickRecord, consideredOf, pickLine, aloneNote, BUILD_BUDGET_MS, HUNG_RE, HAND_QUEUE_MS } = require('./suite-client');
const { cleanCustom, customName } = require('./box-args');
const { boxText } = require('./box-files');
const {
  matchSeatRole, nameRole, defaultLeadSeat, ROLE_RE, RESERVED_ROLE_KEYS, STOCK_ROLE_DEFS,
  DEFAULT_ROLE_DISPATCH, TRUNK_HEAD, normalizeTestRoots, TEST_ROOTS_MAX, normalizeUnionPaths, UNION_PATHS_MAX, runnerLinkPaths, normalizeRegenPaths, REGEN_PATHS_MAX, REGEN_SCRIPT_RE, effectiveHandCap, DONE_VALUES, normalizeDone, MERGE_LANE_VALUES, normalizeMergeLane, mergeLaneOf, testsBeforeMerge, reviewsBeforeSuite, mergeBatchOf, MERGE_BATCH_MAX, NAME_RE: NODE_NAME_RE, TEST_RUNNER_HANDS, TEST_RUNNER_GATE, TEST_RUNNER_FALLBACK, TEST_RUNNER_WIRE_PUSH: WIRE_PUSH, TEST_RUNNER_POOL_MAX,
  TEST_RUNNER_ENV_RE, TEST_RUNNER_ENV_MAX, TEST_RUNNER_ENV_VALUE_MAX, TEST_RUNNER_RUN_STEP_MS, TEST_RUNNER_RUN_MIN_MS, TEST_RUNNER_RUN_MAX_MS, TEST_RUNNER_RUN_DEFAULT_MS, TEST_RUNNER_QUEUE_MIN_MS, TEST_RUNNER_QUEUE_MAX_MS, TEST_RUNNER_LANES_MAX, TEST_RUNNER_LANE_RUN_MAX_MS, runnerLaneError, normalizeRunnerShares, TEST_RUNNER_SHARES_MAX, WATCHDOG_DEFAULT_MS,
} = require('./team-manifest');
const {
  readTeamJson, listTeamJson, leadExecRefusal, heldLeadExecGrants, teamTemplatePath, teamTemplateSave, mayGrantOf, ownTeamExecGrants, clampToGrantor, teamTemplateRemove, teamPromptSave, teamPromptRemove,
  teamPromptFile,
} = require('./team-prompt-dir');
const { resolveModelId, deriveModelTemplate, deriveEffortTemplate } = require('./team-template-derive');
const { seatType, adapterFor, accountEnvKey, DEFAULT_TYPE, PLATFORMS, hasBypass, hasReadOnlyCap, runsClaudeHooks, resolveEffort, splitPrivilegedArgs, canonicalBypassFlag, setsPosture } = require('./cli-adapters');
const { payloadForm } = require('./exec-schema');
const { readerFor } = require('./transcript-readers');
const { ctxThresholdsFor } = require('./ctx-reminder');
const { formatGatherReport } = require('./team-gather');
const { expandTeamRoot } = require('./team-root-expand');
const { CLAUDE_TOOLS } = require('./catalogs');
const { seatHasPlugin } = require('./plugin-api');
const { BOX_ID_RE, sizeToBytes, runningInSandboxBox, normalizeBootstrap, bootstrapFieldText, bootstrapSha, bootstrapScripts, HEALTH_TIMEOUT_MS, SETUP_TIMEOUT_S } = require('./sandbox');
const { SANDBOX_RELAY_VERBS, SANDBOX_RELAY_BODY_MAX } = require('./relay-protocol');
const { parseWithRegistry, pluginRowFor, intentEnabledForSeat: registryHolds } = require('./intent-registry');
const { ensureDir: ensureDirMode700, atomicWriteFileSync } = require('./fs-util');
const { createStoreJson } = require('./store-json');
const { seedSandboxSessions } = require('./sandbox-seeds');
const { openEscalation } = require('./operator-assistant-tools');
const teamBox = require('./team-box');
const teamStaging = require('./team-staging');
const { hostTestRoots } = require('./own-test-selection');
const { loopWork } = require('./loop-stall');
const { dockerArchOf, ARCH_SPELLINGS, ARCH_REQUIREMENTS, BOX_TREE } = require('./suite-box');
const RUNNER_OWNER = require('crypto').randomUUID();
const { createHash } = require('crypto');

const ARTIFACT_LOOP_FILE_RE = /^(?:\.artifact-r\d+\.json|review-.+\.(?:diff|verdict\.md)|suite-failure-.+|merge-.+\.msg|COST\.json|REVIEW-COST\.jsonl)$/;
const OLD_FOLDER_LOOP_FILE_RE = new RegExp(`${ARTIFACT_LOOP_FILE_RE.source}|^REPORT-t\\d+-r\\d+\\.md$`);
const ARTIFACT_MAX_FILES = 500;
const ARTIFACT_SCOPE_LIST_MAX = 200;

const SANDBOX_ACTIONS = ['up', 'rebuild', 'down', 'status', 'port', 'bootstrap', 'restart'];
const SANDBOX_BOOTSTRAP_FIELDS = ['packages', 'setup', 'start'];
const SANDBOX_BOOTSTRAP_USAGE = 'error: usage: [agent:team sandbox bootstrap packages <pkg …>] | bootstrap setup|start (body) | bootstrap show [packages|setup|start] | bootstrap clear [packages|setup|start]';
const SANDBOX_PORT_PENDING = 'pending: box not running — sandbox up applies';
const SANDBOX_PORT_COVERAGE = 'URLs are for this machine; a remote Docker host shows host:port';
const SANDBOX_DEFAULT_REF = 'master';
const SANDBOX_HOME_DIR = '/home/clodex';
const SANDBOX_WORK_DIR = '/home/clodex/work';
const SANDBOX_TEAM_SUBDIRS = ['prompts', 'templates', 'exec', 'box'];

function seedClaudeToken(mgr, box) {
  if (typeof box.hasAuthToken !== 'function' || box.hasAuthToken()) return { state: 'present' };
  const ids = (mgr.list ? mgr.list() : []).map((b) => b && b.id).filter((id) => id && id !== box.id);
  const order = ['shared', 'sandbox', ...ids.filter((id) => id !== 'shared' && id !== 'sandbox')];
  for (const id of order) {
    if (!ids.includes(id)) continue;
    const donor = mgr.get(id);
    const tok = donor && typeof donor.authToken === 'function' ? donor.authToken() : null;
    if (!tok) continue;
    const r = box.setAuthToken(tok);
    if (r && r.ok === false) return { state: 'failed', from: id, error: r.error };
    return { state: 'seeded', from: id };
  }
  return { state: 'none' };
}

function claudeSeedClause(seed, boxId) {
  if (!seed || seed.state === 'present') return '';
  if (seed.state === 'seeded') return ` · claude token seeded from ${seed.from}`;
  if (seed.state === 'failed') return ` · claude token from ${seed.from} NOT written: ${seed.error}`;
  return ` · NO CLAUDE TOKEN: no box has one to borrow — paste a \`claude setup-token\` for ${boxId} in Settings ▸ Sandboxes, or log in inside the box`;
}

function leadSeedClause(result, leadName) {
  if (result && result.state !== 'failed') return ` · lead ${leadName} ${result.state}`;
  const error = (result && result.error) || 'the box reported nothing for it';
  const hint = /invalid type "undefined"/.test(error) ? ' (the box image predates the team arm — rebuild it)' : '';
  return ` · lead ${leadName} NOT seeded: ${oneLineOf(error)}${hint}`;
}

function sha8(sha) {
  const s = String(sha == null ? '' : sha);
  return s ? s.slice(0, 8) : 'unknown';
}

const sha12 = (sha) => (sha ? String(sha).slice(0, 12) : 'an unreadable commit');
const shortRef = (ref) => String(ref || '').replace(/^refs\/heads\//, '');
const failingOf = (suite) => suite.failing || 'the runner reported no test names';
const capNames = (names) => names.slice(0, 20).join('; ').slice(0, 1000);
const redNames = (suite) => capNames(suite.failingNames || []) || failingOf(suite);
const runnerSilent = (s) => `the runner did not decide (${s.fallback || 'no reason given'}): ${s.fallbackWhy || 'no reason given'}`;
const noUsableResult = ({ suite }) => `the run ended without a usable result (${suite.error || `the runner was killed after it printed ${suite.summary || 'nothing'}`}); that is not a test failure`;
const heldFor = (s) => [s.fallback && runnerSilent(s), s.heldCode === 'restart' ? 'a restart was waiting on this host' : s.homeSpent || s.holdWhy || 'the team is set to fallback:hold', 'nothing was run on this host'].filter(Boolean).join(', ');
const firstRed = ({ first }) => `it FAILED on this host (${first.summary}, FAILING: ${redNames(first)}${first.keptAt ? `; output at ${first.keptAt}` : ''})`;

const UNVERIFIED_CAUSES = Object.freeze({
  'red-then-other': (f) => `${firstRed(f)} and the second run of the same commit failed with no failing test in common (${f.suite.summary}, FAILING: ${redNames(f.suite)}), so the failure is not confirmed`,
  'red-then-undecided': (f) => `${firstRed(f)} and the second run did not decide: ${UNVERIFIED_CAUSES[f.again](f)}; one failure on this host does not revert a merge`,
  'trunk-red': ({ first, failing, once = [], before, merge, target }) => {
    return `trunk already red: ${capNames(failing)}. ${target} was red before this merge: the last suite result for ${sha12(merge.headBefore)}, the commit it was merged onto (${isoTime(before.at)}, recorded with ${before.ticket}), already failed every test ${first ? 'that failed in both runs' : 'that fails now'}, so the merge was not reverted`
      + (before.where ? `. That result is from a run${before.where}` : '')
      + (once.length ? `. Failed in only one of the two runs, so not confirmed: ${capNames(once)}` : '');
  },
  'pre-merge-unmeasured': ({ suite, failing, why, merge, target }) => `pre-merge tree not measured: the suite FAILED (FAILING: ${capNames(failing) || failingOf(suite)}), ${target} has no suite result for ${merge.headBefore ? sha12(merge.headBefore) : 'the commit before this merge'}, the commit it was merged onto, and the run there did not give one: ${why}. So a test that already failed there cannot be told from one this merge broke, and the merge was not reverted`,
  timeout: ({ limit }) => `the run on this host was killed at its ${limit} min limit, with no TOTALS line; that is not a test failure`,
  'no-totals': noUsableResult,
  error: noUsableResult,
  'zero-tests': noUsableResult,
  'runner-undecided': ({ suite }) => `${runnerSilent(suite)}, and ${suite.homeSpent ? `${suite.homeSpent}, so it was not started here again`
    : suite.holdWhy ? `this host cannot decide (${suite.holdWhy})` : 'the team is set to fallback:hold, so the suite was not run on this host'}`,
  restart: ({ suite }) => `${suite.fallback ? `${runnerSilent(suite)}, and ` : ''}a restart was waiting on this host, so the suite was not run here; a verify is refused until that restart is over`,
  'head-moved': ({ suite, merge, bound, rev, expect, site, target }) => {
    if (rev && rev.ok) return `it FAILED (FAILING: ${failingOf(suite)}) and the merge was reverted${rev.sha ? ` as ${sha12(rev.sha)}, but HEAD of ${site} moved in between, so ${target} is not back at the tree it had before the merge` : `, but git could not name the revert commit, so ${target} was not shown to be back at the tree it had before the merge`}`;
    if (suite.held) return `${heldFor(suite)}, and HEAD of ${site} is now ${sha12(bound.now)} (expected ${sha12(expect)})`;
    const [, onAfter, onNow] = bound.branches || [];
    const on = (branch) => (branch && branch !== target ? ` on branch ${branch}` : '');
    const late = bound.after === expect && !on(onAfter);
    const kind = !suite.ran ? 'unfinished' : suite.green || suite.slowOnly ? 'green' : 'red';
    return `HEAD of ${site} was ${sha12(bound.before)}${on((bound.branches || [])[0])} when the run started and `
      + (late ? `${sha12(bound.now)}${on(onNow)} once it had ended` : `${sha12(bound.after)}${on(onAfter)} when it ended`)
      + ` (expected ${sha12(expect)}), so the ${kind} result describes a tree that is not ${expect === merge.sha ? 'this merge' : 'the commit the run was for'} and was discarded`;
  },
  'tree-dirty': ({ suite, site, expect }) => suite.held ? `${heldFor(suite)}, and ${site} has uncommitted changes` : `${site} has uncommitted changes after the run, so the result cannot be tied to ${sha12(expect)} and was discarded`,
  'red-unattributed': ({ suite, kept }) => `the run finished and was not green, but named no failing test (${suite.summary}); a revert needs a failing test, so the merge was kept. Read ${kept && kept.ok ? kept.path : 'the run\'s output'} before trusting it`,
  'red-reverify': ({ suite, target, tip }) => `the suite FAILS on ${target} at ${sha12(tip)} (FAILING: ${failingOf(suite)}), and ${sha12(tip)} is not a single merge the loop may undo`,
  'revert-failed': ({ suite, rev }) => `the suite FAILED (FAILING: ${failingOf(suite)}) and the revert also failed: ${rev.error}${rev.aborted === false ? ' (and `git revert --abort` failed too, so the checkout may be left mid-revert)' : ''}`,
  'revert-blocked': ({ suite, root, holder }) => `the suite FAILED (FAILING: ${failingOf(suite)}) and a test suite is running in ${holder.tree || root} (pid ${holder.pid}), so the revert was not attempted`,
  unexpected: ({ error }) => `the loop threw before it could decide (${error}); that is not a test failure`,
});

function postMergeRoute(suite) {
  if (!suite) return 'none, no run reported back';
  if (suite.decidedBy === 'box') return `runner ${(suite.box && suite.box.runner) || '(unnamed)'}`;
  if (suite.noRunner) return 'none, a restart was waiting on this host';
  if (suite.held) return `runner (${suite.fallback || 'undecided'}), no run on this host`;
  return suite.fallback ? `runner (${suite.fallback}) then home` : 'home';
}

function mergeHoldLine(record, now) {
  if (!record || record.unreadable) return `its merge-hold record cannot be read (${(record && record.error) || 'no record'}), which counts as held`;
  const m = record.merges[0] || {};
  const what = m.sha ? `it carries an unverified merge ${sha12(m.sha)}` : 'a merge onto it was started and has not reported a result';
  return `${what} (${m.ticket || 'no ticket'}, team ${m.team || 'unknown'}, ${(record.cause && record.cause.code) || record.state}, held since ${isoTime(record.since)}, ${humanizeAge(now - record.since)})`;
}

const MERGE_WAITS = Object.freeze(['suite-in-flight', 'queued', 'testing-candidate', 'merging', 'trunk-held']);

function doneReportRides({ team, ticket, session, intent, reentry }) {
  if (reentry || intent.now || session.remote || team.doneReport === 'wake') return false;
  if (!(team.roles && team.roles.reviewer)) return false;
  if (ticket.done === 'report') return true;
  const wt = ticket.worktree;
  return reviewsBeforeSuite(team) && !ticket.staging && !!(wt && wt.branch && wt.baseSha);
}

function latestDoneRode(ticket) {
  const done = ((ticket && ticket.events) || []).filter((e) => e.kind === 'done').pop();
  return !!done && done.delivery === 'ride';
}

const mergeIsWaiting = (t) => !!t && MERGE_WAITS.includes(t.mergeWaiting) && t.state === 'done' && !t.closedOut
  && t.verdict === 'ACCEPT' && !!(t.worktree && t.worktree.branch);
const isoTime = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : 'an unrecorded time');
const candidateIsStale = (t) => !t.closedOut && (t.state !== 'done' || t.verdict !== 'ACCEPT')
  && (t.mergeWaiting === 'testing-candidate' || !!(t.mergeCandidate && !t.mergeCandidate.landedAt));
const testedMergeOf = (t) => (t && t.mergeCandidate && Object.keys(t.mergeCandidate).some((k) => k !== 'rebuilds' && k !== 'batch') ? t.mergeCandidate : null);
const mergeBatchTicketsOf = (t) => (t && t.mergeCandidate && t.mergeCandidate.batch && t.mergeCandidate.batch.tickets) || null;
const candidateUnderTest = (t) => !!t && t.state === 'done' && !t.closedOut && t.mergeWaiting === 'testing-candidate' && !testedMergeOf(t);
const candidatePublishing = (t) => !!t && t.state === 'done' && !t.closedOut && t.mergeWaiting === 'testing-candidate' && !!testedMergeOf(t);
const candidateStoppedText = 'the test of its merge was stopped and nothing was merged';
const publishingRefusal = (verb, id) => `error: ${verb} ${id} refused — its merge passed its suite and is being published, or will be settled after the restart; act on the MERGED notice or the escalation that follows`;
const TREE_REFUSALS = Object.freeze({
  'folder-not-recorded': 'the row names no absolute folder, no branch or no fork point',
  'folder-unread': 'git could not list the worktrees of the team root',
  'folder-not-listed': 'the folder on the row is not a registered worktree of the team repository',
  'folder-is-primary': 'the folder on the row is the primary checkout',
  'folder-bare': 'the folder on the row is a bare repository',
  'folder-prunable': 'git lists the folder on the row as gone',
  'branch-mismatch': 'the folder on the row does not have the branch of the row checked out',
  'folder-shared': 'another unfinished ticket names the same folder',
  'branch-shared': 'another unfinished ticket names the same branch',
});
const ROW_REFUSALS = Object.freeze({
  ...TREE_REFUSALS,
  'staging-mismatch': 'the staging branch of the ticket is not the staging branch the team has now, or is the trunk of the team',
  'head-moved': 'the review diff ends at another commit than the one the row records for this round',
  'tip-not-reviewed': 'the branch is not at the commit the ACCEPT was given for',
});
const STAGING_MISMATCH = 'staging-mismatch';
const HEAD_MOVED_STEP = 'review: head-moved';
const rowRefusedText = (id, key) => `ticket ${id} does not match git or the team settings (${key}): ${ROW_REFUSALS[key]}`;
const holdsItsTree = (t) => t.state === 'open' || (t.state === 'done' && !t.closedOut && !t.acceptedAt);
const CANDIDATE_RETRY_STEPS = Object.freeze(['trunk-moved', 'root-suite', 'trunk-red', 'candidate-undecided', 'suite-in-flight', STAGING_MISMATCH, ...Object.keys(TREE_REFUSALS)]);
const MERGE_OWED_STEPS = Object.freeze(['auto-merge', 'what follows its ACCEPT', 'recovery of its tested merge', 'close-out of its landed merge', 'clearing of its merge stamps']);
const candidateRebuildsOf = (t) => Number(t && t.mergeCandidate && t.mergeCandidate.rebuilds) || 0;
const candidateRecordLacks = (c) => [
  ...['base', 'tip', 'sha', 'tree'].filter((k) => !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(String(c[k] || ''))),
  ...['target', 'branch'].filter((k) => !c[k] || typeof c[k] !== 'string'),
  ...['reviewRound', 'startedAt'].filter((k) => !Number.isFinite(c[k])),
  ...(c.landedOn && typeof c.landedOn === 'object' ? [] : ['landedOn']),
  ...(c.suite && c.suite.outcome === 'pass' && c.suite.summary ? [] : ['a passing suite result']),
];
const heldEntryOf = (record, team, ticketId) => (record && !record.unreadable
  ? record.merges.find((m) => m && m.ticket === ticketId && m.team === team.name && m.teamRoot === team.root) : null) || null;

const boardUnreadText = (e) => `tickets.json could not be read (${(e && e.why) || 'error'})`;
const oneLineOf = (text) => defuseSenderLines(String(text == null ? '' : text).replace(/\s+/g, ' ').trim());
const holdOwnerOf = (record) => `Clodex process ${record.owner.pid} on ${record.owner.host || 'an unnamed host'}`;

function holdRecoveryParts({ ticketId, target, site, sha }) {
  return {
    undo: `\`git -C ${site} revert -m 1 ${sha12(sha)}\``,
    verbs: `[agent:task verify ${ticketId}] runs the suite again on ${target} as it stands; nothing is merged again. `
      + `[agent:task verify ${ticketId} home] <reason> runs it on this host instead of the runner. `
      + `[agent:task unhold ${ticketId}] <reason> ends the hold without a run and records your reason.`,
  };
}

function holdWayOut({ ticketId, record, target, live }) {
  const unhold = `[agent:task unhold ${ticketId}] <reason>`;
  if (live) {
    return `That merge is still being made or verified by ${holdOwnerOf(record)}, which ends the hold itself on a green run or a revert. `
      + `Without a result by ${isoTime(record.owner.deadline)}, ${unhold} can end it.`;
  }
  if (record.unreadable) return `The record does not say which merge it was for: check ${target} yourself, then ${unhold} ends the hold.`;
  const m = record.merges[0] || {};
  const look = m.sha ? '' : `Look at ${m.site || `the checkout of ${target}`} first: finish or abort a merge left there. `;
  return `${look}[agent:task verify ${ticketId}] runs the suite on ${target} as it stands, and a green run ends the hold; ${unhold} ends it without a run.`;
}

const mergeHeldVerbs = ({ id, mergeError, mergeWaiting }) => {
  const why = mergeError === 'unverified' ? 'its merge landed and is unverified' : mergeWaiting === 'trunk-held' ? 'its merge waits behind an unverified one' : null;
  return why ? `. ${why[0].toUpperCase()}${why.slice(1)}: the lead's [agent:task verify ${id}] runs the suite on the trunk again, and [agent:task unhold ${id}] <reason> ends the hold without a run.` : '';
};
const HOLD_VERIFY_RESTART = 'a restart is waiting on this host, so ask again after it';
const holdUntold = (record) => !!(record && !record.unreadable && record.state === 'unverified' && record.cause && record.cause.untold);
const holdAskerOwed = (record) => (record && !record.unreadable && record.state === 'unverified' && record.cause && record.cause.asker) || null;
const holdAskerKept = (record, by) => {
  const { asker } = (record && record.cause) || {};
  return asker && asker.by !== by ? { asker } : {};
};
const holdAutoDue =(record) => !!(record && !record.unreadable && record.state === 'unverified' && record.cause
  && (record.cause.code === 'restart' || (record.cause.code === 'crash' && !((record.auto || {}).crash > 0))));
const holdAutoLine = (target, to = '') => `The loop now runs the suite on ${target} again by itself, once, and reports the result${to}; the verbs are for a result that does not end the hold. `;
const holdRunLine = (record) => {
  const o = record.owner || {};
  return `started ${humanizeAge(Date.now() - (o.startedAt || record.since))} ago by ${o.trigger || 'merge'}, limit ${isoTime(o.deadline)}`;
};

const REVERTS_RE = /This reverts commit ([0-9a-f]{7,40})/;
const PICKED_RE = /\(cherry picked from commit ([0-9a-f]{7,40})\)/;

function standingMergeOf(commits, tip) {
  const lands = new Map();
  let standing = null;
  for (const c of commits) {
    let p = null;
    if (c.parents.slice(1).includes(tip)) p = true;
    else {
      const rev = REVERTS_RE.exec(c.body);
      const ref = (rev || PICKED_RE.exec(c.body) || [])[1];
      const hit = ref ? [...lands.keys()].find((s) => s.startsWith(ref)) : null;
      if (hit) p = rev ? !lands.get(hit) : lands.get(hit);
    }
    if (p === null) continue;
    lands.set(c.sha, p);
    standing = p ? c.sha : null;
  }
  return standing;
}

function sandboxRefClause(st) {
  return (st && st.ref) ? ` (ref ${st.ref})` : '';
}

const HOST_DOCKER_PLATFORM = { arm64: 'linux/arm64', x64: 'linux/amd64' };

function sandboxLimitsRow(st) {
  const lim = (st && st.limits) || {};
  const c = lim.configured || {};
  const parts = [];
  if (c.cpus != null) parts.push(`cpus ${c.cpus}`);
  if (c.memory != null) parts.push(`memory ${c.memory}`);
  if (c.pids != null) parts.push(`pids ${c.pids}`);
  if (c.shmSize != null) parts.push(`shm ${c.shmSize}`);
  const a = lim.applied;
  if (!parts.length) {
    const stale = !!a && ['cpus', 'memory', 'pids'].some((k) => a[k] != null);
    return stale ? 'limits: none (pending)' : 'limits: none';
  }
  const applied = !!a
    && (c.cpus == null ? a.cpus == null : a.cpus === c.cpus)
    && (c.memory == null ? a.memory == null : a.memory === sizeToBytes(c.memory))
    && (c.pids == null ? a.pids == null : a.pids === c.pids)
    && (c.shmSize == null || a.shmSize === sizeToBytes(c.shmSize));
  return `limits: ${parts.join(' / ')} (${applied ? 'applied' : 'pending'})`;
}

function sandboxPlatformRow(st) {
  const p = (st && st.platform) || {};
  if (!p.configured) {
    const host = HOST_DOCKER_PLATFORM[process.arch];
    return p.applied && host && p.applied !== host ? 'platform: host (pending)' : 'platform: host';
  }
  return `platform: ${p.configured} (${p.applied === p.configured ? 'applied' : 'pending'})`;
}

function sandboxBootstrapRows(st) {
  const b = st && st.bootstrap;
  if (!b || typeof b !== 'object') return '';
  const c = b.configured || {};
  const yes = (v) => (v ? 'yes' : 'no');
  const rows = [`bootstrap: ${Number(c.packages) || 0} packages, setup ${yes(c.setup)}, start ${yes(c.start)}`];
  const setup = b.setup && typeof b.setup === 'object' ? b.setup : null;
  if (!setup) rows.push('setup: none');
  else if (setup.exit === 0) rows.push(`setup: ok (script sha ${sha8(boxText(setup.sha))}) at ${boxText(setup.at)}`);
  else rows.push(`setup: FAILED exit ${boxText(setup.exit)} at ${boxText(setup.at)}${setup.timedOut === true ? ' (timed out)' : ''} — fix the script and sandbox rebuild`);
  const start = b.start && typeof b.start === 'object' ? b.start : null;
  if (!start) rows.push('start hook: none');
  else if (start.exit == null) rows.push(`start hook: running pid ${boxText(start.pid)} since ${boxText(start.at)}`);
  else rows.push(`start hook: exited ${boxText(start.exit)} at ${boxText(start.at)}`);
  if (b.noHooks === true) rows.push('bootstrap: hooks disabled for this start');
  return `\n${rows.join('\n')}`;
}

function sandboxDegradedClause(st) {
  return st && st.bootstrap && st.bootstrap.degraded === true ? ' — ENVIRONMENT DEGRADED (setup failed)' : '';
}

function sandboxImageNote(st, report) {
  if (!st || !st.ref || !report || !report.image) return null;
  const refSha = report.refSha || st.sha;
  const from = report.image.sha;
  if (!refSha || from === refSha) return null;
  return { from, text: ` — image is from ${from ? sha8(from) : 'unknown'}, ref is at ${sha8(refSha)}: run rebuild` };
}

function sandboxVersionClause(peerStatus, report) {
  if (report && report.version) return ` · clodex ${report.version}`;
  const labelled = report && report.image && report.image.version;
  if (labelled && !(peerStatus && peerStatus.version && peerStatus.online)) {
    return ` · clodex ${labelled} (from the image label; the box's wire is not answering)`;
  }
  if (!peerStatus || !peerStatus.version) return ' · clodex version unknown (box not reporting on its wire)';
  return peerStatus.online
    ? ` · clodex ${boxText(peerStatus.version)}`
    : ` · clodex ${boxText(peerStatus.version)} (last seen; the box's wire is offline now)`;
}

async function readBoxReport(box) {
  if (typeof box.boxReport !== 'function') return null;
  try { return await box.boxReport(); } catch { return null; }
}

async function readContainerStartedAt(box) {
  if (typeof box.containerStartedAt !== 'function') return null;
  try { return (await box.containerStartedAt()) || null; } catch { return null; }
}

function recreatedClause(before, after) {
  if (!after) return '';
  return before === after ? ' · container NOT restarted (unchanged)' : ' · container restarted';
}

function sandboxAppPortRow(entry, applied, error) {
  const rec = (applied || []).find((r) => r && r.container === entry.container && r.host === entry.host);
  let state = SANDBOX_PORT_PENDING;
  if (error) state = `failed: ${error}`;
  else if (rec && rec.applied) state = 'published';
  else if (rec && rec.error) state = `failed: ${rec.error}`;
  const where = rec && rec.applied && !rec.url ? `:${entry.host} on the Docker host` : `localhost:${entry.host}`;
  return `port ${entry.container} → ${where} (${entry.proto || 'tcp'}, ${state})`;
}

function sandboxAppPortRows(box) {
  if (typeof box.portsState !== 'function') return [];
  const st = box.portsState() || {};
  return (st.ports || []).map((p) => sandboxAppPortRow(p, st.applied));
}

function sandboxPortClause(st) {
  const ports = (st && st.ports) || {};
  if (!ports.web && !ports.wire) return '';
  return ` — web ${ports.web ? `http://127.0.0.1:${ports.web}` : '(no port)'}`
    + ` · wire ${ports.wire ? `:${ports.wire}` : '(no port)'}`;
}

const TEAM_FILE_BODY_MAX = 64 * 1024;

const LANDED_TICKET_LIMIT = 5;

const TICKET_SUITE_LOCK_WAIT_MS = 90 * 60 * 1000;
const HOME_SPENT_MS = 6 * 60 * 60 * 1000;

// The kill timer starts at spawn, so it must stay strictly greater than the lock wait or a queued run is reported killed;
// the running margin must exceed scripts/run-tests.js `RUN_TIMEOUT_MS` so the runner names the hung file first.
const TICKET_SUITE_TIMEOUT_MS = TICKET_SUITE_LOCK_WAIT_MS + 21 * 60 * 1000;
const SUITE_STOP_GRACE_MS = 5000;

const BOX_DECIDE_QUEUE_MS = 5 * 60 * 1000;
const BOX_DECIDE_GUARD_SLACK_MS = 2 * 60 * 1000;

// Keep both bounds: attempts alone let a retry into a busy merge chain stretch to hours,
// a deadline alone lets a fast lock flap spin the timer hundreds of times.
const MERGE_RETRY_DELAY_MS = 30 * 1000;
const MERGE_RETRY_MAX_WAIT_MS = 20 * 60 * 1000;
const MERGE_RETRY_MAX_ATTEMPTS = Math.ceil(MERGE_RETRY_MAX_WAIT_MS / MERGE_RETRY_DELAY_MS);
const MERGE_RETRY_HARD_CAP_MS = 60 * 60 * 1000;
const MERGE_STEP_CEILING_MS = 10 * 60 * 1000;
const MERGE_REBUILD_MAX = 3;
const SUITE_CAPTURE_CHARS = 64 * 1024;
const SUITE_MERGE_MARKER = '.test-digest.merge-waiting';
const BOOT_REQUEUE_LEAD_WAIT_MS = 5 * 60 * 1000;
const BOOT_REQUEUE_LEAD_POLL_MS = 2 * 1000;
const SUBTESTS_FAILED_RE = /^\s*✖ (.+) \(\d+(?:\.\d+)?ms\)\n\s*'\d+ subtests? failed'\s*$/gm;
const UNREVIEWED_VERDICT = 'VERDICT: ACCEPT\n\nMUST-FIX\n(none)\n';

const ARCHIVE_PASS_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ARCHIVE_DRAIN_MAX_PASSES = 20;

// team.json is agent-writable, so the effective allowlist is the intersection of this cap
// and any manifest `tools`: a manifest may narrow it, never widen past it.
const REVIEWER_TOOL_CAP = ['Read', 'Grep', 'Glob'];

const REVIEWER_SHELL_DENY = [
  'Bash(rm:*)', 'Bash(rmdir:*)', 'Bash(mv:*)', 'Bash(cp:*)', 'Bash(touch:*)',
  'Bash(mkdir:*)', 'Bash(chmod:*)', 'Bash(chown:*)', 'Bash(ln:*)', 'Bash(tee:*)',
  'Bash(dd:*)', 'Bash(truncate:*)',
  'Bash(sed -i:*)', 'Bash(sed --in-place:*)', 'Bash(perl -i:*)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git checkout:*)',
  'Bash(git switch:*)', 'Bash(git reset:*)', 'Bash(git restore:*)',
  'Bash(git stash:*)', 'Bash(git push:*)', 'Bash(git pull:*)', 'Bash(git fetch:*)',
  'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git clean:*)',
  'Bash(git worktree:*)', 'Bash(git branch -d:*)', 'Bash(git branch -D:*)',
  'Bash(git tag:*)',
  'Bash(npm:*)', 'Bash(npx:*)', 'Bash(yarn:*)', 'Bash(pnpm:*)', 'Bash(bun:*)',
  'Bash(node -e:*)', 'Bash(node --eval:*)',
  'Bash(curl:*)', 'Bash(wget:*)', 'Bash(ssh:*)', 'Bash(scp:*)',
  'Bash(kill:*)', 'Bash(pkill:*)', 'Bash(killall:*)',
];
const REVIEWER_SHELL_TOOL = 'Bash';

const REVIEWER_CAP_MODES = {
  'tool-denylist': { argv: false, note: null },
  argv: { argv: true, note: 'read-only sandbox (OS-enforced), approvals: never' },
  'settings-profile': { argv: true, note: 'permission profile "reviewer" (:read-only, approvals allowed, writes denied)' },
};

const REVIEWER_ENV_ALLOWLIST = new Set([
  'CLAUDE_CODE_DISABLE_CLAUDE_MDS',
  'FORCE_PROMPT_CACHING_5M',
  'CLODEX_DISABLE_IPC_PROMPT',
  'CLODEX_SPAWNER_HINT',
  'CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS',
  'CLODENT_HOME',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
]);

const SEAT_HOME_ENV_KEYS = ['CLODENT_HOME', 'CLAUDE_CONFIG_DIR'];

function filterTemplateEnv(rawEnv) {
  const env = {};
  const dropped = [];
  const badType = [];
  if (rawEnv && typeof rawEnv === 'object' && !Array.isArray(rawEnv)) {
    for (const [k, v] of Object.entries(rawEnv)) {
      if (!REVIEWER_ENV_ALLOWLIST.has(k)) { dropped.push(k); continue; }
      if (typeof v !== 'string') { badType.push(k); continue; }
      env[k] = v;
    }
  }
  return { sessionEnv: Object.keys(env).length ? env : null, dropped, badType };
}

function templateEnvNotes(label, dropped, badType) {
  return [
    ...(dropped.length ? [`Template "${label}": env keys not allowed, dropped: ${dropped.join(', ')}.`] : []),
    ...(badType.length ? [`Template "${label}": env keys [${badType.join(', ')}] are allowed but their values are not strings — dropped.`] : []),
  ];
}

const ticketCloseVerb = (id) => `[agent:task done ${id}]`;
const HOLD_RECOVERY = {
  hand: (id) => `Fix what the check named, then close the ticket again — ${ticketCloseVerb(id)} <your report>. `
    + 'That re-runs the checks from where they stopped; the ticket stays done and no rework round is counted.',
  // The spec arm must not tell the reader to reject and re-file: that counts a rework round for a defect the hand did not write,
  // and the refused-task-dir subject in `ticket-loop-verify.test.js` asserts it does not.
  spec: (id) => `Re-closing alone will NOT help: the check re-reads the same spec and fails identically. `
    + `Correct the spec's \`tasks/…\` line first — the spec is editable on the board in any state, and the ticket stays held while you do it — `
    + `then ${ticketCloseVerb(id)} <your report> to re-run the checks from here.`,
  // Own arm rather than the hand's advice, which would send a seat to
  // re-commit against a failure its branch never caused.
  infra: (id) => `This is not something the branch can fix — the check could not RUN. `
    + `Once the cause is cleared, ${ticketCloseVerb(id)} <your report> re-runs the checks from here.`,
  box: (id, why) => `No box result decided this verify, and ${why ? `${why}, so the home suite could not decide` : 'fallback:hold kept the home suite from running'}. `
    + `Once the runner can decide, [agent:task verify ${id}] tries the box again.`,
  lead: (id) => `The hand has NOT been told: this conflict is yours to read. `
    + `Decide from the files the hold's evidence names; the one verb that returns it to its hand is [agent:task reject ${id}] <must-fixes>.`,
  unchanged: (id) => `Your call: [agent:task reject ${id}] <what to do> sends it back, [agent:task cancel ${id}] ends it, [agent:task retry ${id}] forces one review.`,
};
const BOX_HOLD_NEXT = {
  transient: (id) => `Try again with [agent:task verify ${id}] once the runner is back.`,
  budget: (id) => `The run or queue limit was hit; try again with [agent:task verify ${id}] when the runner has room.`,
};
const boxHoldNext = (cls, id, reason) => (BOX_HOLD_NEXT[cls]
  ? BOX_HOLD_NEXT[cls](id)
  : `This will not clear by itself: fix the cause (${reason}), then [agent:task verify ${id}].`);
const homeArchOf = (hostArch = process.arch) => dockerArchOf(hostArch) || String(hostArch);
const homeArchHold = (tr, hostArch) => {
  const need = tr && dockerArchOf(tr.arch);
  const home = homeArchOf(hostArch);
  return need && home !== need ? `the home machine is ${home}, the team requires ${need}` : null;
};
const homeArchLine = (tr, hostArch) => (dockerArchOf(tr.arch) && tr.fallback !== 'hold'
  ? `home is ${homeArchOf(hostArch)}: ${homeArchHold(tr, hostArch) ? 'cannot decide, an undecided run is held' : 'can decide'}` : null);
const BOX_HOLD_STEP = 'verify: box';
const homeSuiteOf = (h) => (h && typeof h === 'object' && typeof h.since === 'number' && typeof h.limitMin === 'number'
  ? { since: h.since, limitMin: h.limitMin } : null);
const homeSuiteMark = (h, now) => {
  const home = homeSuiteOf(h);
  return home ? `, suite at home (${humanizeAge(now - home.since)} of ${home.limitMin} min)` : '';
};
const homeRunNext = (kind, limitMin, opts) => {
  const limit = `${limitMin} min limit`;
  if (kind === 'merge candidate' && opts && opts.preMerge) return `This run is on the trunk commit a failed would-be merge was built on, in a scratch checkout: when every test that failed in both runs with the merge already fails there, the trunk is reported red to you; anything else, a kill at the ${limit} included, sends the ticket back to the hand. Nothing is merged either way.`;
  if (kind === 'staging check') return `Its result, or a kill at the ${limit}, is reported to you; nothing is reverted.`;
  if (kind === 'merge candidate' && opts && opts.mate) return `This run is on the would-be merges of two tickets, in a scratch checkout: a pass publishes both; anything else, a kill at the ${limit} included, merges nothing, and each ticket is then merged and tested on its own.`;
  if (kind === 'merge candidate') return `This run is on the would-be merge, in a scratch checkout: a pass publishes that merge; a failure is measured once more, and one that shares a failing test with the first run sends the ticket back to the hand; anything else, a kill at the ${limit} included, merges nothing and comes back to you.`;
  if (kind === 'pre-merge') return `This run is on the commit a failed merge was put onto, in a scratch checkout: when every test that fails with the merge already fails there, the merge is kept; a finished run that names every failing test and lacks one of them reverts it; anything else, a kill at the ${limit} included, keeps it. Where it is kept, the branch it is on stays held and comes back to you.`;
  if (kind === 'post-merge' && opts && opts.remeasure) return `This is the second run of a merge that failed on this host: a failure that shares a failing test with the first run reverts the merge, unless the branch already failed it before; a pass ends the hold as on any green; anything else, a kill at the ${limit} included, keeps the merge, holds the branch it is on and comes back to you.`;
  if (opts && opts.recovery) return `A pass ends the hold on that branch; a failure on the merge commit itself is measured once more before a revert; anything else, a kill at the ${limit} included, leaves it held and comes back to you.`;
  if (kind === 'post-merge') return `A pass closes the ticket; a failure is measured once more before a revert; a kill at the ${limit} keeps the merge, holds the branch it is on and escalates to you.`;
  if (opts && opts.firstRedByBox) return 'This is the re-measure of a red the runner decided, and that red stands whatever this run says: the ticket goes back to the hand.';
  if (opts && opts.remeasure) return `This is the re-measure of a red run: a pass spawns the reviewer; a failure or a kill at the ${limit} sends the ticket back to the hand.`;
  return `A pass spawns the reviewer; a failure is re-measured once; a kill at the ${limit} escalates to you.`;
};
const BIN_MISSING_RETRY_MS = Object.freeze([2000, 5000, 10000]);
const BIN_MISSING_RE = /\bresolved=NOT FOUND on PATH\b/;
const RETRY_REVIEW_STEP = 'review: spawn';
const REWORK_UNCHANGED_STEP = 'review: rework-unchanged';
const heldUnchanged = (t) => t.state === 'done' && t.loopStep === 'verify' && !!t.verifyHold && t.verifyHold.step === REWORK_UNCHANGED_STEP;
const sha256Of = (text) => createHash('sha256').update(text).digest('hex');
const specShaOf = (t) => sha256Of(String(t.spec == null ? '' : t.spec));
const isReportCopy = (id, name) => name.startsWith(`REPORT-${id}-r`) && /^\d+\.md$/.test(name.slice(`REPORT-${id}-r`.length));
function unchangedSinceRework(ticket, now) {
  if (!ticket || !now) return null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const round = Number(ticket.reviewRound) || 0;
  const rework = Number(ticket.reworkRound) || 0;
  const landed = list(ticket.rounds).filter((r) => r && Number(r.round) === round);
  const was = round && landed.length === 1 ? landed[0] : null;
  if (!was || was.verdict !== 'REWORK' || !Number.isFinite(was.reviewedAt)) return null;
  if (list(ticket.reworkReasons).some((r) => !r || (r.by !== 'ticket-loop' && !(r.at < was.reviewedAt)))) return null;
  if (list(ticket.events).some((e) => e && e.kind === 'review-forced' && e.reworkRound === rework)) return null;
  const report = ticket.done === 'report';
  if (report && !(Number.isInteger(was.artifactFiles) && was.artifactFiles === now.artifactFiles)) return null;
  const texts = report ? ['specSha', 'artifactSha', 'reportSha'] : ['specSha', 'headSha', 'reviewBase'];
  if (!texts.every((k) => typeof was[k] === 'string' && was[k] && typeof now[k] === 'string')) return null;
  const same = texts.filter((k) => !(k === 'reportSha' && now.artifactFiles > 0)).every((k) => was[k] === now[k]);
  return same ? was : null;
}
const ARTIFACT_STEP = 'verify: artifact';
const FOLDER_MOVED = 'folder-moved';
const oldFolderText = ({ from, to, count }) => (count === 0
  ? `Only files under ${to} are reviewed; close this ticket again.`
  : `Only files under ${to} are reviewed: copy what belongs to your submission there, then close this ticket again. `
    + `${count == null ? 'An unknown number of' : count} file(s) of this ticket are in ${from}, where seats kept task files before; files left there are not part of it.`);
const REPORT_TREE_STEP = 'verify: report tree';
const REPORT_TREE_TRIED = 'read the commits, the index and the files of the ticket tree; removed nothing, reset nothing, stashed nothing';
const REPORT_TREE_LIST_MAX = 20;
const REPORT_TREE_NAME_MAX = 200;
const VERIFY_HOST_HELD = 'a restart is waiting on this host, so the box run was not started';
const verifyIsCurrent = (t, round) => !!t && t.loopStep === 'verify' && (Number(t.reworkRound) || 0) === round;
const BOX_RETRY_DELAY_MIN = Object.freeze([1, 2, 4, 8, 15, 15]);
const BOX_RETRY_MAX = BOX_RETRY_DELAY_MIN.length;
const BOX_RETRY_WINDOW_MS = 60 * 60 * 1000;
const MERGE_ASK_DELAY_MIN = Object.freeze([1, 2, 4, 15, 15, 20]);
const MERGE_ASK_MAX = MERGE_ASK_DELAY_MIN.length;
const MERGE_ASK_WINDOW_MS = 75 * 60 * 1000;
const RUNNER_UNUSABLE_NOTICE_MS = 24 * 60 * 60 * 1000;
const RUNNER_BOX_FILE = 'runner-box.json';
const STAGING_CHECK_FILE = 'staging-check.json';
const CHAIN_ASKS_FILE = 'chain-asks.json';
const CHAIN_ASKS_KEPT = 20;
const CHAIN_ASK_OWNER_MS = 24 * 60 * 60 * 1000;
const SLOW_GATE_FIX = 'These are tests a file your branch changed contains, and each ran past the six-second '
  + 'bar. Nothing asserted wrong: inject the clock or the timeout constant through a seam, '
  + 'or list the test in test/slow-tests.json with the mechanism it genuinely waits on.';
const NEVER_RAN_RE = /^run-tests: (?:another suite run is already going|could not (?:take|reclaim|return|join|create|start) )/;
const RUNNER_USABLE_BOX = new Set(['ready', 'building', 'can-build']);
const SLOTS_HELD_TEXT = new Map([['alone', 'a job running alone'], ['draining', 'draining'], ['fenced', 'fenced for a restart'], ['maintenance', 'maintenance pass']]);
const runnerBoxSince = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
function runnerBoxFix(state, why) {
  const w = String(why || '');
  if (/; no build: .*GiB free/.test(w)) return 'freeing disk space on that runner lets it build the image';
  if (state === 'no-image' && !/; no build: /.test(w)) return 'turning on "Build box images that teams ask for" in that runner\'s Preferences, or loading an image labelled for the box there, fixes it';
  if (state === 'ambiguous') return 'removing all but one image labelled for the box on that runner fixes it';
  return null;
}
const HAND_QUIET_MS = 60_000;
const boxRetryable = (code) => !!(FALLBACK_CODES[code] && FALLBACK_CODES[code].retry === true);
const boxRetryAgain = (code, why, prior) => boxRetryable(code) || (!!prior && /^runner refused the job: /.test(String(why || '')));
const boxRetrySince = (r) => (Number.isFinite(r.since) ? r.since : r.lastEndedAt);
function boxRetryState(t, now) {
  const r = t && t.boxRetry;
  if (!r || t.state !== 'done' || t.loopStep !== 'verify') return null;
  const base = { n: r.attempts + 1, deadline: boxRetrySince(r) + BOX_RETRY_WINDOW_MS };
  if (r.inFlight) {
    const run = r.run && (r.run.state === 'queued' || r.run.state === 'running') ? r.run : null;
    return run ? { ...base, kind: run.state, since: run.since, runner: run.runner, cancelAt: run.cancelAt } : null;
  }
  if (!t.verifyHold || r.unconfirmed || now < r.nextAt) return { ...base, kind: 'armed' };
  return { ...base, kind: 'due', reason: (r.notAdmitted && r.notAdmitted.reason) || null };
}
const HOME_BYPASS_REASON_MAX = 500;
const holdRecoveryText = (cls, id, why) => (HOLD_RECOVERY[cls] || HOLD_RECOVERY.hand)(id, why);
// Not shared with `_notifyHandOfHold` (second person, and the person is the message) or `_notifyMergeLanded`,
// whose closing accept intent is inert only because prose precedes it on its line; ticket-auto-merge.test.js pins it.
const NOTHING_TORN_DOWN = 'Nothing was torn down — the worktree and the branch are exactly as they were.';

const VERDICT_BRIEF_TITLES = 5;
const VERDICT_BRIEF_TITLE_BYTES = 160;
const ticketCloseLine = (id) => `CLOSE WITH: ${ticketCloseVerb(id)} <your report> — one intent, at the end: it delivers the report to the lead AND marks the ticket done. `
  + `It is a line you emit yourself, like any [agent:…] intent — NOT an exec command, and nothing needs to be granted for it. `
  + `A dm carrying your report does NOT close the ticket: the ticket stays open, and everything downstream of the close (tree verify, review) never runs.\n`;
// The relative-path gate lives here, not at call sites: both helpers are exported, and a caller gating on mere presence
// would call an absolute path relative to the artifact dir.
const taskDirRelative = (raw) => !!raw && !raw.startsWith('~') && !nodePath.isAbsolute(raw);

// One clause shared by the hand's dispatch and the reviewer's scope so the rule has a single wording;
const taskDirRuleClause = (raw) => (taskDirRelative(raw)
  ? ` — the spec's \`${raw}\` is relative to the PROJECT'S ARTIFACT DIR, `
    + `not to your cwd, and a same-named directory inside the repo is NOT it. `
    + `This is the directory itself (the pointer may name a file inside it); it may not exist yet, `
    + `and its absence is not evidence that there is no artifact.`
  : '');
const taskDirCreateClause = ` So create it rather than working without one.`;
const ticketTaskDirLine = (dir, raw) => {
  const rule = taskDirRuleClause(raw);
  return `TASK DIR: ${dir}${rule}${rule ? taskDirCreateClause : ''}\n`;
};
const SEAT_DIR_RULE = ' — use this path as it stands: it is not under your cwd, and a same-named directory inside the repo is NOT it. '
  + 'It is the directory itself, even where the spec writes another path or a file inside it; it may not exist yet, '
  + 'and its absence is not evidence that there is no artifact.';
const seatDirLine = (dir) => `TASK DIR: ${dir}${SEAT_DIR_RULE}${taskDirCreateClause}\n`;
const CWD_REFUSALS = Object.freeze({
  'cwd-in-data': "this role has a protect list and its working folder is inside Clodex's data folder, where such a seat cannot write. Give the team or the role a working folder outside the data folder.",
  'cwd-unreadable': "this role has a protect list and Clodex could not read where its working folder is, so it cannot tell whether such a seat can write there. Repair the link or the access rights on the way to that folder.",
});
const DEFAULT_REVIEWER_TEMPLATE = 'clodex-team-reviewer';
const DEFAULT_LEAD_TEMPLATE = 'clodex-team-lead';
const REVIEWER_PROMPT_PREFIX = 'clodex-team-reviewer';

const REVIEWER_FALLBACK = {
  systemPromptFile: 'clodex-team-reviewer',
  intents: [],
  tools: ['Read', 'Grep', 'Glob'],
  env: {
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    FORCE_PROMPT_CACHING_5M: '1',
    CLODEX_DISABLE_IPC_PROMPT: '1',
    CLODEX_SPAWNER_HINT: 'off',
    // Plain digits, never exponent form: the CLI parses '6e4' as 6. Read's 25000-token default
    // makes a reviewer paginate through the one diff we most want read in a single pass.
    CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '60000',
  },
};

// Template extraArgs are refused wholesale (--allowedTools, --mcp-config and --dangerously-skip-permissions ride there,
// and REVIEWER_TOOL_CAP screens none); only a rebuilt `--model` is carved out, since it grants no authority.
function reviewerModelArgs(extraArgs, adapter) {
  const a = Array.isArray(extraArgs) ? extraArgs : [];
  const flag = (adapter || adapterFor(DEFAULT_TYPE)).model.flags[0];
  const usable = (v) => typeof v === 'string' && v && !v.startsWith('-');
  for (let i = 0; i < a.length; i++) {
    const tok = a[i];
    if (typeof tok !== 'string') continue;
    if (tok === '--model' || tok === '-m') {
      // A value-less --model is dropped, not emitted bare: it would swallow the next argv token.
      const v = a[i + 1];
      if (usable(v)) return { args: [flag, v], refused: null };
      return { args: [], refused: typeof v === 'string' ? `${tok} ${v}` : tok };
    }
    if (tok.startsWith('--model=')) {
      const v = tok.slice('--model='.length);
      return usable(v) ? { args: [flag, v], refused: null } : { args: [], refused: tok };
    }
  }
  return { args: [], refused: null };
}

const TICKET_STALL_MS = WATCHDOG_DEFAULT_MS;
const TICKET_WATCH_MS = 60 * 60 * 1000;

// Bounds the rung-2 wake's deferral of the first alarm (sweeps plus jitter take 2-3 minutes),
// so a probe stuck at `unknown` alarms rather than deferring forever.
const WAKE_GRACE_MS = 5 * 60 * 1000;

const MERGED_ACCEPT_NUDGE_MS = 10 * 60 * 1000;
const EARLY_WAKE_MS = 5 * 60 * 1000;

function humanizeAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function recordCapEnd(ticket, kind, by, now) {
  const evs = Array.isArray(ticket.events) ? ticket.events : [];
  const park = [...evs].reverse().find((e) => e && e.kind === 'cap-park');
  const waitMs = park && Number.isFinite(park.at) ? Math.max(0, now - park.at) : undefined;
  recordEvent(ticket, { at: now, kind, by, waitMs });
}

const CAP_PARK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function capParkSummary(tickets, now) {
  const head = 'cap parks in the last 7 days:';
  let parks = 0;
  const waits = [];
  for (const t of tickets) {
    const evs = Array.isArray(t && t.events) ? t.events : [];
    evs.forEach((e, i) => {
      if (!e || e.kind !== 'cap-park' || !(e.at >= now - CAP_PARK_WINDOW_MS)) return;
      parks++;
      const end = evs.slice(i + 1).find((x) => x && ['cap-park', 'cap-start', 'cap-drop'].includes(x.kind));
      if (end && end.kind !== 'cap-park' && Number.isFinite(end.waitMs)) waits.push(end.waitMs);
    });
  }
  if (!parks) return `${head} no parks recorded`;
  if (!waits.length) return `${head} ${parks} — none started or dropped yet`;
  waits.sort((a, b) => a - b);
  const mid = waits.length >> 1;
  const median = waits.length % 2 ? waits[mid] : Math.round((waits[mid - 1] + waits[mid]) / 2);
  return `${head} ${parks} — median wait ${humanizeAge(median)}, longest ${humanizeAge(waits[waits.length - 1])}`;
}

function closeOutDetail(ticketId, text) {
  const s = String(text == null ? '' : text).trim();
  const head = `ticket ${ticketId} accepted — `;
  return s.startsWith(head) ? s.slice(head.length) : s;
}

// No `rejected` filter: reject reopens a ticket to 'open', so it would always answer none and read as nothing rejected.
// Mirrored in scripts/clodex-team.js.
const TICKET_FILTERS = ['open', 'done', 'cancelled', 'all'];

const RECENT_DONE_MS = 24 * 60 * 60 * 1000;
const RECENT_DONE_CAP = 10;
const RECENT_DONE_LABEL = `${RECENT_DONE_MS / (60 * 60 * 1000)}h`;

function mintedForTicket(entry, ticket = null) {
  if (!entry || entry.ephemeral !== true || !entry.ticketId) return false;
  if (!ticket) return true;
  return entry.ticketId === ticket.id;
}

function standingSeat(entry) {
  return !mintedForTicket(entry) && !(entry && entry.reviewFor);
}

function seatCwdInTree(root, seatCwd, treePath) {
  if (!treePath) return seatCwd;
  if (!root || !seatCwd) return treePath;
  const rel = nodePath.relative(nodePath.resolve(root), nodePath.resolve(seatCwd));
  if (!rel) return treePath;
  if (rel === '..' || rel.startsWith('..' + nodePath.sep) || nodePath.isAbsolute(rel)) return treePath;
  return nodePath.join(treePath, rel);
}

function ignoreCwdDir(fs, seatCwd, cwdDir) {
  const dir = nodePath.join(seatCwd, cwdDir);
  const file = nodePath.join(dir, '.gitignore');
  try {
    let cur = null;
    try { cur = fs.readFileSync(file, 'utf8'); } catch { cur = null; }
    if (cur === '*\n') return null;
    if (cur !== null) return `${file} already exists and is not the \`*\` marker, so it was left as is; the hand's tree may show ${cwdDir}/ contents as untracked`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, '*\n');
    return null;
  } catch (e) {
    return `could not write ${file} (${e.message}); the hand's tree will show ${cwdDir}/ as untracked`;
  }
}

function createTicketMethods(deps, shared) {
  const {
    AGENT_NAME_RE,
    DEFAULT_WORKSPACE_ID,
    REGISTRY_DIR,
    addRole,
    setRole,
    removeRole,
    renameRole,
    setTeamWatchdog,
    setTeamTrunk,
    setLead,
    createTeam,
    kitCatalog,
    resolveKit,
    teamsDir,
    refreshAppMenu,
    gatherTeam,
    resolveTeam,
    teamOf,
    teamOfSeat,
    teamsOfCwd,
    bindSeat,
    unbindSeat,
    rosterOf,
    pruneStaleRows,
    intentEnabledForSeat,
    resolveSystemPromptFile,
    childProcess,
    ensureDir,
    findProjectRoot,
    fs,
    os,
    path,
    pathFor,
    getAccounts,
    getPeerManager,
    getPluginBundles,
    getPersistence,
    getRemindScheduler,
    getSandboxManager,
    getTemplates,
    getUiSettings,
    listAllTemplates,
    getUserDataPath,
    getWorkRoot,
    recheckWorkRoot,
    seatFolderSplit,
    gitWorktree,
    isAlive,
    listTeams,
    loadManifest,
    log,
    mergeHold,
    withoutPrivilegedIntentsFor,
    PENDING_DIR,
    parkedTexts,
  } = deps;
  const ticketFiles = createTicketFiles({ fs, path, ensureDir, log });
  const seedFetch = deps.fetch || ((...a) => globalThis.fetch(...a));
  const accountStore = () => {
    try { return (typeof getAccounts === 'function' && getAccounts()) || null; }
    catch { return null; }
  };
  const resolveAccount = (label) => resolveAccountLabel(accountStore(), label);
  const allTemplates = () => (typeof listAllTemplates === 'function'
    ? listAllTemplates().filter((t) => t && !t.team)
    : getTemplates().list());
  const {
    // Constructed once by createSessionManager: core's list() badge and these verbs must agree on cache and ordering,
    // which two stores would not.
    ticketsStore,
    // Passed in rather than required, so its export keeps its home and no require cycle forms.
    nameConflict,
    caseConflictError,
    // Derived core-side; re-deriving it here would put the same default in two files.
    SPEC_CONFIRM_MS,
    findPeerByOrigin,
    peerOriginSuffix,
    SELF_LABEL,
  } = shared;

  // Aliased to the spec latch's window, not re-derived: two numbers for one question drift, and the confirm term cannot be
  // gated away since a wake just inside the grace window still opens a full take-window.
  const WAKE_CONFIRM_MS = SPEC_CONFIRM_MS;

  // Injectable so a test can reach the kill arm: a runner that never exits is SIGKILLed and escalates, never rejects.
  const TICKET_SUITE_TIMEOUT = Number.isFinite(deps.ticketSuiteTimeoutMs)
    ? deps.ticketSuiteTimeoutMs : TICKET_SUITE_TIMEOUT_MS;

  return {
    // The three-marker filter is an identity read off the record, with no stat: a sweep keyed on a missing recorded path
    // would drop records for an unmounted volume or a moved repo. Stale `worktree` pointers are left unswept on purpose.
    sweepReviewerGraveyard() {
      const swept = [];
      const corpses = getPersistence().list()
        .filter((e) => e && e.ephemeral === true && e.reviewFor && e.archivedAt)
        .map((e) => e.name);
      for (const name of corpses) {
        this.clearHintForRecord(name);
        getPersistence().remove(name);
        this._dropSeatTmp(name);
        swept.push(name);
      }
      if (swept.length) {
        log.info('migrate', `swept ${swept.length} archived reviewer seat(s): ${swept.join(', ')}`);
      }
      return swept;
    },

    _validateSeatName(name) {
      if (!name) return { ok: false, error: 'usage [agent:spawn name:X cwd:Y [template:Z]]' };
      if (!AGENT_NAME_RE.test(name)) {
        return { ok: false, error: `invalid name "${name}" — allowed [a-zA-Z0-9._-], 1-64 chars` };
      }
      if (isReservedSeatName(name)) return { ok: false, error: reservedSeatError(name) };
      if (isReservedSenderName(name)) return { ok: false, error: reservedSenderError(name) };
      if (this.sessions.has(name) || getPersistence().get(name)) {
        const rec = this.sessions.has(name) ? null : getPersistence().get(name);
        if (rec && rec.exitedAt) {
          return { ok: false, error: `name taken "${name}" — it belongs to a stopped agent (stopped ${runnerBoxSince(rec.exitedAt)}); resuming it, or removing it (Delete Session, forget, retire with discard), frees the name` };
        }
        return { ok: false, error: `name taken "${name}"` };
      }
      const folded = nameConflict(name, { live: this.sessions.keys(), saved: getPersistence().list() || [] });
      if (folded) return { ok: false, error: caseConflictError(name, folded.name) };
      return { ok: true };
    },

    _resolveSpawnTemplate(spawner, v, spawnerTeam = this._teamOfOrNull(spawner)) {
      if (v.includes('/') || v.startsWith('~') || v.startsWith('.')) {
        let p = v.replace(/^~(?=$|\/)/, os.homedir());
        if (!path.isAbsolute(p)) p = path.resolve(spawner.cwd || os.homedir(), p);
        let obj;
        try {
          p = fs.realpathSync(p);
          const roots = [
            typeof REGISTRY_DIR === 'string' && REGISTRY_DIR ? path.join(REGISTRY_DIR, 'library', 'templates') : null,
            spawnerTeam && typeof spawnerTeam.dir === 'string' && spawnerTeam.dir ? path.join(spawnerTeam.dir, 'templates') : null,
          ].filter(Boolean).map((r) => { try { return fs.realpathSync(r); } catch { return null; } }).filter(Boolean);
          const inside = roots.some((r) => {
            const rel = path.relative(r, p);
            return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
          });
          if (!inside) return { ok: false, error: 'template path must be under the library or the team templates dir' };
          obj = JSON.parse(fs.readFileSync(p, 'utf-8'));
        } catch (e) {
          const why = e.code === 'ENOENT' ? 'not found'
            : (e instanceof SyntaxError ? `invalid JSON (${e.message})` : e.message);
          return { ok: false, error: `template file ${v}: ${why}` };
        }
        if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !obj.type) {
          return { ok: false, error: `template file ${v}: not a template object (needs a "type")` };
        }
        return { ok: true, tpl: obj };
      }
      const own = readTeamJson({ fs, path }, spawnerTeam, 'templates', v);
      if (own) return { ok: true, tpl: { ...own, name: v, id: v } };
      const wanted = v.toLowerCase();
      const all = allTemplates();
      const matches = all.filter(t => (t.name || '').toLowerCase() === wanted);
      if (matches.length === 0) {
        const names = all.map(t => t.name).filter(Boolean);
        return { ok: false, error: `no template named "${v}"${names.length ? ` — available: ${names.join(', ')}` : ' — none saved'}` };
      }
      if (matches.length > 1) {
        return { ok: false, error: `ambiguous — ${matches.length} templates named "${v}", rename to disambiguate` };
      }
      return { ok: true, tpl: matches[0] };
    },

    _handleSpawnIntent(spawner, intent, opts = {}) {
      const reply = typeof opts.onReply === 'function'
        ? (msg, data) => opts.onReply(msg, data)
        : (msg) => {
          if (/^error:/.test(msg)) this.recordMisfire(spawner, 'bounce', intent, msg);
          this._injectText(spawner, `[agent:spawn] ${msg}`, { parkable: true });
        };
      const name = (intent.name || '').trim();
      const seatName = this._validateSeatName(name);
      if (!seatName.ok) { reply(`error: ${seatName.error}`); return; }

      let spawnerTeam = null;
      try { spawnerTeam = this._teamOf(spawner); } catch { spawnerTeam = null; }

      let tpl = null;
      if (intent.template) {
        const resolved = this._resolveSpawnTemplate(spawner, intent.template, spawnerTeam);
        if (!resolved.ok) { reply(`error: ${resolved.error}`); return; }
        tpl = resolved.tpl;
      }
      let tplLabel = tpl ? (tpl.name || intent.template) : null;

      const rawCwd = (intent.cwd || (tpl && tpl.cwd) || '').trim();
      if (!rawCwd) {
        reply(tpl
          ? `error: template "${tplLabel}" has no cwd — add cwd: to the spawn`
          : 'error: usage [agent:spawn name:X cwd:Y [template:Z]]');
        return;
      }
      // Resolved from the spawner's team so one shipped template serves every team; an unresolved root must refuse, not fall back.
      const spawnerRoot = (spawnerTeam && spawnerTeam.root) || '';
      const expandedCwd = expandTeamRoot(rawCwd, spawnerRoot);
      if (!expandedCwd.ok) {
        reply(`error: ${tpl ? `template "${tplLabel}" cwd: ` : ''}${expandedCwd.reason}`);
        return;
      }
      const cwd = path.resolve(expandedCwd.value.replace(/^~(?=$|\/)/, os.homedir()));

      let leadNote = '';
      let leadRoleTemplate = false;
      let targetTeam = null;
      try { targetTeam = this._teamOf({ name, cwd }); } catch { targetTeam = null; }
      if (!tpl && targetTeam && name === targetTeam.lead) {
        const stem = (targetTeam.roles && targetTeam.roles.lead && targetTeam.roles.lead.template)
          || DEFAULT_LEAD_TEMPLATE;
        const shape = this._templateShape(stem, targetTeam);
        if (shape && shape.tpl) {
          tpl = shape.tpl;
          tplLabel = tpl.name || stem;
          leadRoleTemplate = true;
          leadNote = ` (lead of team ${targetTeam.name})`;
        } else {
          leadNote = ` — lead role template "${stem}" not installed, spawned with no template`;
        }
      }
      // A bare `worktree:` that parsed to nothing must not spawn a normal seat silently, which drops the isolation asked for.
      const branch = (intent.worktree || '').trim() || null;
      if (intent.worktree != null && !branch) {
        reply('error: worktree: needs a branch name — [agent:spawn name:X cwd:Y worktree:<branch>]');
        return;
      }
      let type;
      try { type = seatType(tpl, spawner); } catch (e) { reply('error: spawn: ' + e.message); return; }
      const workspaceId = spawner.workspaceId || DEFAULT_WORKSPACE_ID;

      const spawnerRec = getPersistence().get(spawner.name) || {};
      const spawnerArgs = spawnerRec.extraArgs || [];
      const spawnerAdapter = adapterFor(spawner.type) || adapterFor(DEFAULT_TYPE);
      const postureArgs = hasBypass(spawnerAdapter, spawnerArgs) ? [...adapterFor(type).posture.bypassArgs] : [];
      const operator = opts.operator === true;
      const leadByCreator = leadRoleTemplate && typeof intentEnabledForSeat === 'function'
        && intentEnabledForSeat('team-create', spawnerRec);
      const spawnerIsLead = !!(spawnerTeam && spawnerTeam.lead === spawner.name);
      const mayGrant = spawnerIsLead ? mayGrantOf(spawnerRec, targetTeam && spawnerTeam && targetTeam.name === spawnerTeam.name ? ownTeamExecGrants({ fs, path }, spawnerTeam, spawner.name, spawnerRec) : []) : { execCommands: spawnerRec.execCommands, extraArgs: spawnerArgs };
      const clampToSpawner = (list, key) => {
        if (!Array.isArray(list)) return [];
        if (operator || leadByCreator) return list;
        const src = key === 'execCommands' ? mayGrant.execCommands : spawnerRec[key];
        const own = Array.isArray(src) ? src.map(String) : [];
        return list.filter((x) => own.includes(String(x)));
      };

      const proxy = tpl ? (tpl.proxy ?? null) : (spawner.proxy ?? null);
      const tplArgs = (tpl && Array.isArray(tpl.extraArgs) && tpl.extraArgs.length) ? tpl.extraArgs : null;
      if (tplArgs && tplArgs.some((t) => typeof t !== 'string')) {
        reply(`error: template "${tplLabel}" extraArgs must be strings`);
        return;
      }
      if (!operator && tplArgs) {
        const key = ([f, v]) => `${canonicalBypassFlag(f)}\0${v}`;
        const own = new Set(splitPrivilegedArgs(mayGrant.extraArgs).pairs.map(key));
        const unheld = [...new Set(splitPrivilegedArgs(tplArgs).pairs.filter((p) => !own.has(key(p))).map(([f]) => f))];
        if (unheld.length) {
          reply(`error: template "${tplLabel}" carries ${unheld.join(', ')}, which ${spawner.name} does not — a spawned seat cannot hold more than its spawner`);
          return;
        }
      }
      const childArgs = !tplArgs ? postureArgs
        : (setsPosture(adapterFor(type), tplArgs) ? tplArgs : [...tplArgs, ...postureArgs]);
      let spawnArgs = childArgs;
      if (!operator && hasReadOnlyCap(spawnerAdapter, spawnerArgs)) {
        const childAdapter = adapterFor(type);
        const capArgs = childAdapter && childAdapter.readOnlyCap && childAdapter.readOnlyCap.args;
        if (!Array.isArray(capArgs) || !capArgs.length) {
          reply(`error: ${spawner.name} is read-only and a ${type} seat cannot be capped read-only by argv — a spawned seat cannot hold more than its spawner`);
          return;
        }
        if (!hasReadOnlyCap(childAdapter, childArgs)) {
          const want = new Map();
          for (let c = 0; c + 1 < capArgs.length; c += 2) want.set(capArgs[c], capArgs[c + 1]);
          const lifting = [...new Set(splitPrivilegedArgs(childArgs).pairs
            .filter(([f, v]) => want.has(f) && v !== want.get(f)).map(([f]) => f))];
          if (lifting.length) {
            reply(`error: template "${tplLabel}" carries ${lifting.join(', ')}, which lifts ${spawner.name}'s read-only cap — a spawned seat cannot hold more than its spawner`);
            return;
          }
          spawnArgs = [...childArgs, ...capArgs];
        }
      }
      const spawnerSession = this.sessions.get(spawner.name) || {};
      const inherited = (key) => {
        const lists = [tpl && tpl[key]];
        if (!operator) lists.push(spawnerRec[key], spawnerSession[key], spawner[key]);
        return [...new Set(lists.filter(Array.isArray).flat().filter((x) => typeof x === 'string'))];
      };
      const denyBuiltins = inherited('denyBuiltins');
      const disabledTools = inherited('disabledTools');
      const shellDenyList = operator ? [] : inherited('shellDeny');
      const shellDeny = shellDenyList.length ? shellDenyList : null;
      const beyondTemplate = (key, list) => {
        const own = Array.isArray(tpl && tpl[key]) ? tpl[key] : [];
        return list.filter((x) => !own.includes(x));
      };
      const toolsAdded = beyondTemplate('disabledTools', disabledTools);
      const builtinsAdded = beyondTemplate('denyBuiltins', denyBuiltins);
      const shellAdded = beyondTemplate('shellDeny', shellDenyList).length;
      const inheritedNote = (toolsAdded.length || builtinsAdded.length)
        ? ` — inherited from ${spawner.name} beyond the template, denied on ${name}: `
          + [toolsAdded.join(', '), builtinsAdded.length ? `agents: ${builtinsAdded.join(', ')}` : ''].filter(Boolean).join('; ')
          + (shellAdded ? `; and ${shellAdded} shell rule${shellAdded === 1 ? '' : 's'}` : '')
          + ' — a seat cannot give a child a tool it is denied; the operator can enable them on the child'
        : '';
      const seatGrants = clampToSpawner(tpl && tpl.execCommands, 'execCommands');
      const mcpServers = clampToSpawner(tpl && tpl.mcpServers, 'mcpServers').map(String);
      const execDropped = Array.isArray(tpl && tpl.execCommands)
        ? tpl.execCommands.map(String).filter((c) => !seatGrants.map(String).includes(c)) : [];
      const tplIntents = Array.isArray(tpl && tpl.intents) ? tpl.intents : null;
      const pluginIntents = tplIntents ? tplIntents.filter((t) => pluginRowFor(t)) : [];
      const keptPlugin = pluginIntents.filter((t) => operator || registryHolds(t, spawnerRec) || (mayGrant.intents || []).includes(t));
      const childIntents = tplIntents
        ? [...withoutPrivilegedIntentsFor(tplIntents).filter((t) => !pluginRowFor(t)), ...keptPlugin] : null;
      const pluginDropped = pluginIntents.filter((t) => !keptPlugin.includes(t));
      const coreDropped = tplIntents ? tplIntents.filter((t) => !pluginRowFor(t) && !childIntents.includes(t)) : [];
      const noWire = (tpl && tpl.noWire) === true && (operator || spawnerRec.noWire === true || spawner.noWire === true);
      const credLists = [spawnerRec.protectCredentials, tpl && tpl.protectCredentials].filter(Array.isArray);
      const protectCredentials = credLists.length
        ? [...new Set(credLists.flat().filter((p) => typeof p === 'string'))] : null;
      if (!operator && protectCredentials && protectCredentials.length && !runsClaudeHooks(type)) {
        reply(`error: ${type} does not enforce a credential sandbox — a ${type} seat cannot carry the protectCredentials its spawner holds (${protectCredentials.join(', ')})`);
        return;
      }
      const agents = (tpl && tpl.agents) || [];
      const disabledSkills = (tpl && tpl.disabledSkills) || [];
      const injectSkills = (tpl && tpl.injectSkills) || [];
      const systemPromptFile = (tpl && tpl.systemPromptFile) || null;
      const appendPromptFiles = (tpl && tpl.appendPromptFiles) || [];
      const plugins = (tpl && Array.isArray(tpl.plugins)) ? tpl.plugins.map(String) : null;
      const { sessionEnv: tplEnv, dropped: envDropped, badType: envBadType } = filterTemplateEnv(tpl && tpl.env);
      let { env: sessionEnv, clamped: envClamped } = operator
        ? { env: tplEnv, clamped: [] } : this._clampSeatHomeEnv(tplEnv, spawnerRec.env);

      const grantWarn = (targetTeam && name === targetTeam.lead && !seatGrants.includes('clodex-team'))
        ? ` — WARNING: lead seat has no clodex-team exec grant (${tplLabel ? `template "${tplLabel}"` : 'no template'} carries none, or the spawner holds none);`
          + ' the roster verb will bounce until granted'
        : '';

      let roleNote = '';
      let bindTo = null;
      let spawnRoleDef = null;
      {
        let seatTeam = targetTeam;
        const onRoster = (t, seat) => {
          if (!t) return false;
          if (typeof teamOfSeat !== 'function') return t.lead === seat || (t.roster || []).some((r) => r.seat === seat);
          const held = teamOfSeat(seat);
          return !!(held && held.name === t.name);
        };
        if (!onRoster(seatTeam, name)) {
          const viaSpawner = onRoster(spawnerTeam, spawner.name) ? nameRole(spawnerTeam, name) : null;
          if (viaSpawner) {
            seatTeam = spawnerTeam;
            bindTo = { team: spawnerTeam.name, role: viaSpawner, by: spawner.name };
          } else if (seatTeam && nameRole(seatTeam, name)) {
            bindTo = { team: seatTeam.name, role: nameRole(seatTeam, name), by: 'inferred' };
          }
        }
        const heldRow = (!bindTo && seatTeam && seatTeam.lead !== name && Array.isArray(seatTeam.roster))
          ? seatTeam.roster.find((r) => r && r.seat === name) || null : null;
        const recreated = !!(heldRow && heldRow.gen != null);
        const spawnRole = bindTo ? bindTo.role : (!recreated && onRoster(seatTeam, name) ? matchSeatRole(seatTeam, name) : null);
        spawnRoleDef = (spawnRole && seatTeam && seatTeam.roles && seatTeam.roles[spawnRole]) || null;
        if (spawnRoleDef && spawnerTeam && seatTeam.name === spawnerTeam.name) {
          const pin = this._roleAccountPin(spawnRoleDef, type);
          if (!pin.ok) { reply(`error: ${accountMissingError(spawnRole, pin.missing)}`); return; }
          sessionEnv = this._withAccountPin(sessionEnv, pin);
        }
        if (!seatTeam) {
          const shared = this._teamsOf({ cwd });
          if (shared.length > 1) roleNote = ` — WARNING: root shared by ${shared.join(', ')}: seat joins neither — a lead binds it with [agent:team bind ${name} <role>]`;
        }
        if (recreated) {
          roleNote = ` — NOTE: "${name}" lands on NO team: team ${seatTeam.name}'s row for that name belongs to an earlier seat`
            + ` — a lead binds it with [agent:team bind ${name} ${heldRow.role}]`;
        } else if (seatTeam && matchSeatRole(seatTeam, name) === null) {
          const roles = seatTeam.roles || {};
          const has = (k) => Object.prototype.hasOwnProperty.call(roles, k);
          let concrete = null;
          if (tplLabel) {
            if (has(tplLabel)) concrete = tplLabel;
            else concrete = Object.keys(roles).find((k) => roles[k] && roles[k].template === tplLabel) || null;
          }
          roleNote = ` — NOTE: "${name}" binds to NO role on team ${seatTeam.name}`
            + ' (roles bind by seat name, not template): '
            + (concrete
              ? `to fill role ${concrete} name it ${seatTeam.name}-${concrete}`
              : `a seat for role X is named ${seatTeam.name}-X`)
            + `; tickets reach this seat only by name ([agent:task assign <id> ${name}])`;
        }
      }

      const awakeCap = !opts.awakeHeld && tpl && tpl.class === 'assistant' && Number(tpl.sleep && tpl.sleep.maxAwake) > 0
        ? Number(tpl.sleep.maxAwake) : 0;
      setImmediate(async () => {
        let wt = null;
        let spawnCwd = cwd;
        let awakeHeld = false;
        try {
          if (awakeCap) {
            const full = await this.makeAwakeRoom(tpl.name || null, awakeCap, name);
            if (full) { reply('error: at capacity — retry in 30s'); return; }
            awakeHeld = true;
          }
          if (bindTo) await this._bindRosterSeat(bindTo.team, name, bindTo.role, { by: bindTo.by });
          if (branch) {
            const r = await gitWorktree.createWorktree(cwd, branch);
            if (!r || !r.ok) {
              reply(`error: worktree "${branch}": ${(r && r.error) || 'could not be created'} — nothing spawned`);
              return;
            }
            wt = { path: r.path, branch: r.branch };
            spawnCwd = r.path;
          } else {
            ensureDir(cwd);
          }
          const spawnIdleMs = idleClearAfterMs(spawnRoleDef && spawnRoleDef.idleClear) || idleClearAfterMs(tpl && tpl.idleClear);
          if (spawnIdleMs) this._spawnIdleClear.set(name, { afterMs: spawnIdleMs });
          const spawned = await this.create(
            name, type, spawnCwd, spawnArgs, null, workspaceId,
            null, false, proxy, agents, denyBuiltins, disabledTools, disabledSkills, injectSkills, systemPromptFile, appendPromptFiles,
            seatGrants,
            // `[]` intents (everything gated) is a real value that must apply; an absent key passes null so create() keeps the
            // all-enabled default.
            childIntents,
            sessionEnv, true,
            noWire,
            plugins, shellDeny, null,
            (tpl && tpl.io) === 'stream' ? 'stream' : 'pty',
            (tpl && typeof tpl.effort === 'string' && tpl.effort) ? tpl.effort : null,
            protectCredentials, mcpServers, (tpl && tpl.class) || null,
          ).finally(() => this._spawnIdleClear.delete(name));
          if (wt) {
            try { getPersistence().setWorktree(name, wt); } catch { /* best-effort */ }
          }
          this._applyTemplatePersistence(name, tpl);
          this._applyRoleIdleClear(name, spawnRoleDef);
          try {
            getPersistence().upsert({ name, spawnedBy: (!operator && spawnerTeam && spawnerTeam.lead === spawner.name) ? spawner.name : null });
          } catch (e) { log.warn('intent', `spawn ${name}: spawnedBy not recorded (${e.message})`); }
          this._sendToSession(name, 'session:context-action', {
            action: 'reattach', name, type, cwd: spawnCwd, backend: (this.sessions.get(name) || {}).backend || null, noWire: !!(this.sessions.get(name) || {}).noWire, io: (this.sessions.get(name) || {}).io || 'pty',
            ephemeral: this._isEphemeralSeat(name),
            // Agent-initiated, so it must not take the keyboard while the operator works elsewhere.
            background: true,
          });
          const where = wt ? `${spawnCwd} (worktree, branch ${wt.branch})` : spawnCwd;
          this._broadcast('ipc-message', {
            type: 'spawn', from: spawner.name, to: name, body: `spawn → ${name} @ ${where}` + (tpl ? ` (template ${tplLabel})` : ''),
          });
          log.info('intent', `spawn by ${spawner.name} → ${name} (${type}) @ ${where}` + (tpl ? ` via template "${tplLabel}"` : ''));
          const envLost = [...envDropped, ...envBadType];
          if (envLost.length) log.warn('intent', `spawn by ${spawner.name} → ${name}: template env keys dropped: ${envLost.join(', ')}`);
          const promptWarn = (spawned && spawned.missingPrompt) ? ` — WARNING: ${spawned.missingPrompt}` : '';
          reply(`ok: spawned "${name}" (${type}) @ ${where}` + (tpl ? ` via template "${tplLabel}"` : '')
            + leadNote
            + roleNote
            + grantWarn
            + promptWarn
            + (coreDropped.length ? ` — privileged intents are operator grants a template cannot carry, dropped: ${coreDropped.join(', ')}` : '')
            + (pluginDropped.length ? ` — plugin intents ${spawner.name} does not hold, dropped: ${pluginDropped.join(', ')} (the operator grants them in the seat's Intents checklist)` : '')
            + (execDropped.length ? ` — exec commands ${spawner.name} does not hold, dropped: ${execDropped.join(', ')}` : '')
            + inheritedNote
            + (envDropped.length ? ` — env keys not allowed, dropped: ${envDropped.join(', ')}` : '')
            + (envClamped.length ? ` — env ${envClamped.join(', ')} is neither ${spawner.name}'s own value nor a registered account dir, dropped` : '')
            + (envBadType.length ? ` — env keys [${envBadType.join(', ')}] are allowed but their values are not strings — dropped (quote the value in the template)` : '')
            + (tpl && tpl.class === 'assistant' && tpl.io !== 'stream' ? ` — NOTE: ${NO_STREAM_NO_SLEEP}` : ''),
            { dropped: envDropped, badType: envBadType });
        } catch (err) {
          log.error('intent', `spawn by ${spawner.name} → ${name} failed: ${err.message}`);
          if (this.sessions.has(name)) {
            reply(`warning: "${name}" is running, but its spawn did not finish: ${err.message}`
              + (wt ? ` — its worktree ${wt.path} is kept` : ''));
            return;
          }
          if (wt) {
            const r = await gitWorktree.removeWorktree(wt.path).catch(() => ({ ok: false }));
            log.info('worktree', `${r && r.ok ? 'removed' : 'ORPHANED'} ${wt.path} after failed spawn of ${name}`);
          }
          reply(`error: ${err.message}`);
        } finally {
          if (awakeHeld) this.releaseAwakeRoom(tpl.name || null, name);
        }
      });
    },

    _roleInUse(team, roleKey) {
      const seats = new Set();
      for (const s of this.sessions.values()) {
        if (!s.agentType || s._dead) continue;
        if (matchSeatRole(team, s.name) === roleKey) seats.add(s.name);
      }
      try {
        for (const e of getPersistence().list()) {
          if (e && e.name && matchSeatRole(team, e.name) === roleKey) seats.add(e.name);
        }
      } catch { seats.add('<persisted-seat check unavailable>'); }
      const tickets = [];
      try {
        for (const tk of ticketsStore.read(team.root)) {
          if (!tk || (tk.role !== roleKey && tk.assignee !== roleKey)) continue;
          if (tk.state === 'open' || (tk.state === 'done' && (tk.loopStep || tk.mergeWaiting))) tickets.push(tk.id);
        }
      } catch { tickets.push('<ticket check unavailable>'); }
      return { seats: [...seats], tickets };
    },

    _teamInUse(team) {
      const seats = new Set();
      for (const s of this.sessions.values()) {
        if (!s.agentType || s._dead) continue;
        if (matchSeatRole(team, s.name) !== null) seats.add(s.name);
      }
      const tickets = [];
      const own = this._ownRowFilter(team);
      let board = [];
      let unread = null;
      try { board = ticketsStore.loadForSave(team.root); } catch (e) { unread = boardUnreadText(e); }
      for (const tk of board) {
        if (!tk || tk.state === 'cancelled' || !own(tk)) continue;
        if (tk.state !== 'done'
          || tk.loopStep || tk.mergeWaiting || (!tk.closedOut && tk.worktree && tk.worktree.branch)) tickets.push(tk.id);
      }
      let saved = null;
      try {
        const names = new Set();
        for (const e of getPersistence().list()) {
          if (e && e.name && !seats.has(e.name) && matchSeatRole(team, e.name) !== null) names.add(e.name);
        }
        saved = names.size;
      } catch { saved = null; }
      return { seats: [...seats], tickets, saved, ...(unread ? { unread } : {}) };
    },

    teamActivity(teamName) {
      const team = loadManifest(teamName);
      const tickets = ticketsStore.withArchive(team.root, ticketsStore.read(team.root)).filter((t) => t && t.id);

      const roles = {};
      for (const [key, def] of Object.entries(team.roles || {})) {
        if (key === 'reviewer') continue;
        roles[key] = {
          dispatch: (def && def.dispatch) || DEFAULT_ROLE_DISPATCH,
          live: [],
          open: [],
          last: null,
        };
      }

      const landedAt = (t) => (t.acceptedAt != null ? t.acceptedAt : (t.closedAt != null ? t.closedAt : null));

      const stepOf = this._ticketStepReader(team);
      const inReview = (t) => {
        if (t.state !== 'done') return false;
        const step = stepOf(t);
        return !!step && step.code === 'review' && step.text.startsWith('in review');
      };
      const seatTicket = (seatName) => {
        const open = tickets.find((t) => t.assignee === seatName && t.state === 'open');
        const loop = this._seatTicketStep(tickets, seatName, open, stepOf);
        if (open) return { ticket: open.id, step: 'working', ticketStep: loop };
        for (const t of tickets) {
          if (t.assignee !== seatName) continue;
          if (inReview(t)) return { ticket: t.id, step: 'review', ticketStep: loop };
          if (t.state === 'done' && t.loopStep === 'verify') return { ticket: t.id, step: t.verifyHold ? 'held' : 'verify', ticketStep: loop };
        }
        return { ticket: null, step: null, ticketStep: loop };
      };

      for (const s of this.sessions.values()) {
        if (!s || !s.agentType || s._dead) continue;
        const role = matchSeatRole(team, s.name);
        if (role === null || !Object.prototype.hasOwnProperty.call(roles, role)) continue;
        roles[role].live.push({ seat: s.name, ...seatTicket(s.name) });
      }

      for (const t of tickets) {
        const bucket = (typeof t.role === 'string' && Object.prototype.hasOwnProperty.call(roles, t.role))
          ? roles[t.role] : null;
        if (!bucket) continue;
        if (t.state === 'open') {
          bucket.open.push({
            id: t.id,
            title: t.title == null ? null : t.title,
            assignee: t.assignee == null ? null : t.assignee,
            step: t.parked ? 'parked' : (t.undeliveredAt ? 'undelivered' : 'working'),
          });
          continue;
        }
        const landed = (t.state === 'done' && t.closedOut) || t.state === 'cancelled';
        if (!landed) continue;
        const at = landedAt(t);
        if (at == null) continue;
        if (bucket.last && bucket.last.at >= at) continue;
        bucket.last = {
          id: t.id,
          title: t.title == null ? null : t.title,
          at,
          outcome: t.mergeError ? 'merge-failed' : (t.state === 'cancelled' ? 'cancelled' : 'accepted'),
        };
      }

      const reviewer = { live: [], last: null };
      for (const t of tickets) {
        if (!inReview(t)) continue;
        const landedRounds = Number(t.reviewRound) || 0;
        const round = landedRounds + 1;
        const num = /^t?(\d+)$/.exec(String(t.id));
        const scoped = num ? `${team.name}-reviewer-${num[1]}-r${round}` : null;
        const live = scoped ? this.sessions.get(scoped) : null;
        reviewer.live.push({
          ticket: t.id,
          round,
          seat: (live && live.agentType && !live._dead) ? scoped : null,
        });
      }
      for (const t of tickets) {
        if (t.reviewedAt == null || t.unreviewed) continue;
        if (reviewer.last && reviewer.last.at >= t.reviewedAt) continue;
        reviewer.last = {
          ticket: t.id,
          round: Number(t.reviewRound) || 0,
          verdict: t.verdict == null ? null : t.verdict,
          at: t.reviewedAt,
        };
      }

      const openRows = [];
      const landedRows = [];
      for (const t of tickets) {
        const inVerify = t.state === 'done' && (t.loopStep === 'verify' || t.loopStep === 'review');
        if (t.state === 'open' || inVerify) {
          let step = 'working';
          let since = null;
          let round = null;
          let run = null;
          let home = null;
          if (inVerify && t.verifyHold) step = 'held';
          else if (inVerify) {
            step = 'review';
            round = (Number(t.reviewRound) || 0) + 1;
            const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
            if (vp && (vp.phase === 'suite' || vp.phase === 'reviewer')) {
              step = vp.phase === 'suite' ? 'suite' : 'reviewer-spawn';
              since = typeof vp.since === 'number' ? vp.since : null;
              if (vp.phase === 'suite') run = Number(vp.run) === 2 ? 2 : 1;
              if (vp.phase === 'suite') home = homeSuiteOf(vp.home);
            }
          } else if (t.parked) step = 'parked';
          else if (t.undeliveredAt) step = 'undelivered';
          else if (!ticketStarted(t)) step = 'backlog';
          else since = typeof t.startedAt === 'number' ? t.startedAt : null;
          openRows.push({
            sort: typeof t.openedAt === 'number' ? t.openedAt : 0,
            row: {
              id: t.id,
              title: t.title == null ? null : t.title,
              assignee: t.assignee == null ? null : t.assignee,
              step,
              since,
              round,
              ...(run == null ? {} : { run }),
              ...(home ? { home } : {}),
              ticketStep: stepOf(t),
            },
          });
          continue;
        }
        if (!((t.state === 'done' && t.closedOut) || t.state === 'cancelled')) continue;
        const at = landedAt(t);
        if (at == null) continue;
        landedRows.push({
          id: t.id,
          title: t.title == null ? null : t.title,
          at,
          outcome: t.mergeError ? 'merge-failed' : (t.state === 'cancelled' ? 'cancelled' : 'accepted'),
          rounds: Number(t.reviewRound) || 0,
        });
      }
      openRows.sort((a, b) => a.sort - b.sort);
      const open = openRows.map((e) => e.row);
      const landed = landedRows.sort((a, b) => b.at - a.at);
      landed.length = Math.min(landed.length, LANDED_TICKET_LIMIT);

      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const counts = {
        open: tickets.filter((t) => t.state === 'open').length,
        verify: tickets.filter((t) => t.loopStep === 'verify').length,
        done24h: tickets.filter((t) => t.closedAt != null && t.closedAt >= dayAgo).length,
      };

      return { ok: true, team: team.name, roles, reviewer, counts, tickets: { open, landed } };
    },

    _teamOf(session) {
      const name = session && session.name;
      const cwd = session && session.cwd;
      if (typeof teamOf === 'function') return teamOf({ name, cwd });
      return cwd ? resolveTeam(cwd) : null;
    },

    _leadGrantTeamOf(seat) {
      if (typeof teamOfSeat !== 'function' || typeof seat !== 'string' || !seat) return null;
      try {
        const t = teamOfSeat(seat);
        return t && typeof t === 'object' && typeof t.name === 'string' ? t : null;
      } catch { return null; }
    },

    _heldLeadExecGrants(seat, rec) {
      let seatRec = rec;
      if (seatRec === undefined) { try { seatRec = getPersistence().get(seat); } catch { seatRec = null; } }
      if (!seatRec || !Array.isArray(seatRec.teamExecGrants) || !seatRec.teamExecGrants.length) return { team: null, ids: [] };
      const team = this._leadGrantTeamOf(seat);
      if (!team) return { team: null, ids: [] };
      let leadRec = null;
      try { leadRec = getPersistence().get(team.lead); } catch { leadRec = null; }
      return { team, ids: heldLeadExecGrants({ fs, path }, team, seatRec, leadRec) };
    },

    _teamOfOrNull(session) {
      try { return this._teamOf(session); } catch { return null; }
    },

    _teamByName(name) {
      try { return loadManifest(name) || null; } catch { return null; }
    },

    _teamNow(queued) {
      let now = null;
      let threw = false;
      try { now = typeof loadManifest === 'function' ? loadManifest(queued.name) || null : null; } catch { threw = true; }
      if (now) return now.root === queued.root ? { team: now, gone: null } : { team: queued, gone: `now has the root ${now.root}, not ${queued.root}` };
      let folderGone = false;
      try { folderGone = typeof teamsDir === 'string' && fs.existsSync(teamsDir) && !fs.existsSync(path.join(teamsDir, queued.name)); } catch { folderGone = false; }
      return { team: queued, gone: threw && folderGone ? 'was deleted' : null };
    },

    _teamsOf(session) {
      const cwd = session && session.cwd;
      if (!cwd || typeof teamsOfCwd !== 'function') return [];
      try { return teamsOfCwd(cwd); } catch { return []; }
    },

    _teamsOfRoot(root) {
      try {
        if (typeof teamsOfCwd === 'function') return teamsOfCwd(root);
        const t = resolveTeam(root);
        return t ? [t.name] : [];
      } catch { return []; }
    },

    _noTeamError(session) {
      const shared = this._teamsOf(session);
      const seat = session && session.name;
      if (shared.length > 1) {
        return `error: teams ${shared.join(', ')} share this root and ${seat} is on neither roster — a lead binds it with [agent:team bind ${seat} <role>]`;
      }
      return 'error: this session is not on a team (no team.json owns its cwd)';
    },

    _bindRosterSeat(teamName, seat, role, opts = {}) {
      if (typeof bindSeat !== 'function' || !teamName) return Promise.resolve(null);
      return bindSeat(teamName, seat, role, opts).then((r) => {
        if (r && !r.ok) log.warn('team', `roster bind ${seat} → ${teamName} (${role}) refused: ${r.error}`);
        else if (r && !r.unchanged && opts.by === 'inferred') log.info('team', `team ${teamName}: seat ${seat} inferred as ${role} from its name`);
        return r;
      }).catch((e) => {
        log.warn('team', `roster bind ${seat} → ${teamName} (${role}) failed: ${e.message}`);
        return null;
      });
    },

    _rosterText(team) {
      let r;
      try { r = rosterOf(team.name); } catch (e) { return `error: roster of ${team.name} unreadable: ${e.message}`; }
      const lines = [`[team ${team.name}] roster.json — ${r.rows.length} row${r.rows.length === 1 ? '' : 's'}`];
      for (const row of r.rows) {
        const since = row.since ? new Date(row.since).toISOString() : 'unknown';
        lines.push(`- ${row.seat} · ${row.role} · by ${row.by}${row.ticket ? ` (${row.ticket})` : ''} · since ${since}${row.state !== 'live' ? ` · ${row.state}` : ''}`);
      }
      if (r.quarantine) {
        const held = r.quarantine.seats.filter((x) => x !== team.lead);
        lines.push(`QUARANTINED: ${r.quarantine.file} — on no team until a lead binds them: ${held.join(', ') || '(no seat names readable)'}`);
      } else if (!r.rows.length) {
        lines.push('no rows — a seat here resolves by root and name until it is bound');
      }
      return lines.join('\n');
    },

    _teamBind(session, team, intent, reply) {
      const seat = intent.name || null;
      const role = intent.role || null;
      if (!seat || !role) { reply('error: bind needs a seat and a role — [agent:team bind <seat> <role>]'); return; }
      let senderRec = null;
      try { senderRec = getPersistence().get(session.name); } catch { senderRec = null; }
      if (typeof intentEnabledForSeat !== 'function' || !intentEnabledForSeat('team-create', senderRec)) {
        reply(`error: bind needs the operator's team-create grant on ${session.name} — adopting an existing seat into a team is operator-authorised`);
        return;
      }
      if (RESERVED_ROLE_KEYS.has(role)) {
        reply(`error: role "${role}" is reserved — the lead moves with [agent:team set-lead <seat>], and reviewers are bound by the loop`);
        return;
      }
      let rec = null;
      try { rec = getPersistence().get(seat); } catch { rec = null; }
      if (!rec) { reply(`error: no saved seat "${seat}" — bind adopts an existing seat; spawn it first`); return; }
      if (typeof bindSeat !== 'function') { reply('error: the roster is unavailable on this host'); return; }
      bindSeat(team.name, seat, role, { by: session.name }).then((r) => {
        if (!r || !r.ok) { reply(`error: ${(r && r.error) || 'bind failed'}`); return; }
        log.info('team', `team ${team.name}: ${session.name} bound ${seat} as ${role}`);
        reply(`bound ${seat} to team ${team.name} as ${role} — its exec grants, template and credentials are unchanged`);
      }).catch((e) => reply(`error: bind failed: ${e.message}`));
    },

    _teamUnbind(session, team, intent, reply) {
      const seat = intent.name || null;
      if (!seat) { reply('error: unbind needs a seat — [agent:team unbind <seat>]'); return; }
      let ids = [];
      try {
        const board = ticketsStore.read(team.root);
        ids = board.filter((t) => t && t.state === 'open' && t.assignee === seat).map((t) => t.id);
        ids = [...new Set([...ids, ...this._openTicketsFor(team, seat).map((t) => t.id)])];
      } catch { ids = ['<ticket check unavailable>']; }
      if (ids.length) { reply(`error: ${seat} holds open ticket${ids.length > 1 ? 's' : ''} ${ids.join(', ')} — close or reassign before unbinding`); return; }
      if (typeof unbindSeat !== 'function') { reply('error: the roster is unavailable on this host'); return; }
      unbindSeat(team.name, seat).then((r) => {
        if (!r || !r.ok) { reply(`error: ${(r && r.error) || 'unbind failed'}`); return; }
        log.info('team', `team ${team.name}: ${session.name} unbound ${seat} (was ${r.row.role})`);
        reply(`unbound ${seat} from team ${team.name} (was ${r.row.role})`);
      }).catch((e) => reply(`error: unbind failed: ${e.message}`));
    },

    _forgetTeam(teamName, root) {
      let dropped = 0;
      for (const [name, w] of this._ticketWatch) {
        if (!w) continue;
        let gone = w.root === root;
        if (root == null) {
          gone = this._teamsOfRoot(w.root || '').length === 0;
        }
        if (gone) { this._ticketWatch.delete(name); dropped += 1; }
      }
      if (dropped) log.info('team', `forgot ${dropped} ticket watch(es) for deleted team "${teamName}"`);
      return dropped;
    },

    _grantDropNote(label, who, grants, { remember = true } = {}) {
      if (!grants || !grants.length) return '';
      if (!(this._grantDropSaid instanceof Set)) this._grantDropSaid = new Set();
      const key = JSON.stringify([who, [...grants].sort()]);
      if (this._grantDropSaid.has(key)) return '';
      if (remember) this._grantDropSaid.add(key);
      return ` — ${label} ${grants.join(', ')}, which ${who} neither holds nor may grant, dropped`;
    },

    // `opts.ticketId` is the caller's explicit claim that routes the verdict to the ticket; never derive it from scope text,
    // or an ad-hoc review that mentions a ticket id diverts its verdict there and the asker is told nothing.
    _handleTeamReview(session, body, opts = {}) {
      const onReply = (opts && typeof opts.onReply === 'function') ? opts.onReply : null;
      const reply = onReply || ((msg) => this._injectText(session, `[agent:team-review] ${msg}`, { parkable: true }));
      const reviewTicket = (opts && opts.ticketId) || null;
      const addDirs = (opts && Array.isArray(opts.addDirs)) ? opts.addDirs.filter((d) => typeof d === 'string' && d) : [];
      const attach = (opts && Array.isArray(opts.attach)) ? opts.attach.filter((p) => typeof p === 'string' && p) : [];
      const scope = String(body == null ? '' : body).trim();
      if (!scope) { reply('error: a review scope is required — [agent:team-review] <what to review>'); return; }

      let team;
      try { team = this._teamOf(session); } catch { team = null; }
      if (!team) { reply(this._noTeamError(session)); return; }
      if (team.lead !== session.name) {
        reply(`error: only the team lead (${team.lead}) can request a review`);
        return;
      }

      if (!reviewTicket) {
        let inVerify = [];
        let soon = false;
        try {
          // A held ticket sits at `verify` but will spawn no reviewer, so refusing it advises a wait that never ends;
          // `verifyHold` separates a running check from a stopped one, which `loopStep` alone cannot.
          const rows = ticketsStore.load(team.root).filter((t) => t && t.loopStep === 'verify' && !t.verifyHold);
          inVerify = rows.map((t) => t.id);
          soon = rows.every((t) => t.suiteAfterAccept);
        } catch { inVerify = []; }
        if (inVerify.length) {
          const many = inVerify.length > 1;
          reply(`error: ${many ? 'tickets' : 'ticket'} ${inVerify.join(', ')} ${many ? 'are' : 'is'} in the loop's verify step — the loop spawns its OWN reviewer for ${many ? 'each' : 'it'} once ${soon ? 'the review diff is written — seconds, with no suite before the review —' : "the branch's full suite passes — usually a couple of minutes, longer if the suite is queued behind the box-wide lock —"} and it looks unreviewed the whole time. A review requested here is not attached to ${many ? 'any of them' : 'it'}: its verdict lands nowhere and it re-reads the same diff. Wait for the loop's reviewer. To send an ALREADY-reviewed ticket back for another round, that is [agent:task reject <id>] with the must-fixes, not a second reviewer; no reviewer spawned`);
          return;
        }
      }
      const def = team.roles && team.roles.reviewer;
      if (!def) { reply(`error: team "${team.name}" has no "reviewer" role to spawn`); return; }

      const templateOverride = (opts && opts.template) || null;
      const templateName = templateOverride || def.template || DEFAULT_REVIEWER_TEMPLATE;
      // Caught: this handler runs from an unawaited async _handleIntent, so an uncaught throw becomes an unhandled rejection
      // and the lead is told nothing; the resolver's fail-closed guard is only useful if it is fail-visible.
      let shape;
      try {
        shape = this.resolveSeatShape(team, 'reviewer', 'review', session, templateOverride);
      } catch (err) {
        reply(`error: ${err && err.message ? err.message : String(err)}`);
        return;
      }
      const reviewTpl = shape.tpl;
      const type = shape.type;
      const roundTicket = reviewTicket ? this._loadTicket(team, reviewTicket) : null;
      if (reviewTicket && !roundTicket) {
        log.warn('intent', `team-review for ticket ${reviewTicket}: ticket not readable from the board — falling back to the counter name and a seat-index round (rounds may collapse in the cost rollup)`);
      }
      const treePath = roundTicket && roundTicket.worktree && typeof roundTicket.worktree.path === 'string'
        ? roundTicket.worktree.path
        : null;
      let treeOk = false;
      if (treePath) {
        try { treeOk = fs.statSync(treePath).isDirectory(); } catch { treeOk = false; }
      }
      const cwd = treeOk ? seatCwdInTree(team.root, shape.cwd, treePath) : shape.cwd;
      const tplWarn = reviewTpl
        ? ''
        : ` — NOTE: reviewer template "${templateName}" not found for this team or in the library; spawned from built-in defaults (install it to customize)`;
      const reviewerSystemPrompt = shape.systemPromptFile;
      // Resolved above the name reservation: an unwired `path` or REGISTRY_DIR throws here, and after the upsert that burns a reviewer name.
      // The dep stays optional; required, it breaks every fixture.
      const resolvePromptFile = typeof resolveSystemPromptFile === 'function'
        ? (stem) => resolveSystemPromptFile(stem, null, team)
        : (stem) => path.join(REGISTRY_DIR, 'library', 'prompts', 'system', `${stem}.md`);
      const promptFile = reviewerSystemPrompt ? resolvePromptFile(reviewerSystemPrompt) : null;
      const promptEscapeWarn = shape.promptEscaped
        ? ` — NOTE: reviewer systemPromptFile "${shape.promptEscaped}" contains a path separator or "..", which could escape the prompt directories it is resolved against; ignored, using the built-in default "${REVIEWER_FALLBACK.systemPromptFile}"`
        : '';
      const envWarn = (shape.envDropped.length
        ? ` — reviewer template env keys [${shape.envDropped.join(', ')}] are outside the allowed set [${[...REVIEWER_ENV_ALLOWLIST].join(', ')}] — dropped (env is an authority surface; requires operator approval)`
        : '')
        + (shape.envBadType.length
          ? ` — reviewer template env keys [${shape.envBadType.join(', ')}] are allowed but their values are not strings — dropped (quote the value in the template)`
          : '')
        + ((shape.envClamped || []).length ? ` — reviewer template env ${shape.envClamped.join(', ')} is neither the opener's own value nor a registered account dir, dropped` : '');
      const capNote = shape.capNote
        ? ` — ${shape.capNote}${shape.toolsIgnored ? ' (template tools ignored)' : ''}`
        : '';
      const capWarn = shape.beyondCap.length
        ? ` — requested [${shape.beyondCap.join(', ')}] beyond the reviewer cap [${REVIEWER_TOOL_CAP.join(', ')}] — requires operator approval; spawned with [${shape.effectiveTools.join(', ')}]`
        : '';
      const argsWarn = shape.modelRefused
        ? ` — reviewer template model "${shape.modelRefused}" is not a usable model name (a value is required and cannot begin with "-") — ignored; spawned on the default model (fix the template's "extraArgs")`
        : '';
      // Warned, never fatal: refusing the review over a directory blocks the ticket, but silence leaves a reviewer
      // reading the right repo from the wrong place.
      const cwdWarn = (shape.cwdFallback ? ` — NOTE: ${shape.cwdFallback}` : '')
        + ((treePath && !treeOk)
          ? ` — NOTE: ticket ${reviewTicket} records worktree ${treePath} but it is not a directory; reviewer spawned at ${cwd}`
          : '');

      // A `tools` the cap cannot honor must refuse, never fall back to the full cap: widening past the request is never automatic.
      // Both refuse before the name-mint loop, whose synchronous upsert is the reservation.

      // Own message: telling an author to add cap members to a string sends them to the wrong edit.
      if (shape.toolsMalformed) {
        reply(`error: reviewer template "${templateName}" has a "tools" that is not an array (${typeof (shape.tpl && shape.tpl.tools)}) — it cannot be intersected with the reviewer cap [${REVIEWER_TOOL_CAP.join(', ')}], and falling back to the full cap would grant more than the template asked for; no reviewer spawned (make "tools" an array, or remove it to accept the full cap)`);
        return;
      }
      // An empty intersection, including `[]`, must refuse: effectiveTools is [] so disabledTools inverts to every tool
      // and the seat could not read the diff.
      if (shape.requestedTools && shape.effectiveTools.length === 0) {
        reply(`error: reviewer template "${templateName}" requests tools [${shape.requestedTools.join(', ')}], none of which are within the reviewer cap [${REVIEWER_TOOL_CAP.join(', ')}] — the seat would spawn with no tools at all and could not read the diff; no reviewer spawned (fix the template's "tools")`);
        return;
      }
      if (shape.accountMissing) {
        reply(`error: ${accountMissingError('reviewer', shape.accountMissing)}`);
        return;
      }

      const ticketRound = roundTicket ? (Number(roundTicket.reviewRound) || 0) + 1 : 0;
      // Digits-only rather than name-checked: this path falls back to the counter name, unlike `_mintTicketSeat`,
      // whose caller can act on a refusal.
      const ticketNum = /^t?(\d+)$/.exec(String(reviewTicket || ''));
      let name = null;
      if (ticketRound > 0 && ticketNum) {
        const scoped = `${team.name}-reviewer-${ticketNum[1]}-r${ticketRound}`;
        if (!this.sessions.has(scoped) && !getPersistence().get(scoped)) name = scoped;
      }
      let n = 1;
      if (!name) {
        do { name = `${team.name}-reviewer-${n++}`; } while (this.sessions.has(name) || getPersistence().get(name));
      }

      const reviewRound = ticketRound > 0 ? ticketRound : n - 1;
      // Scraping scope prose for an id the caller already gave ties the label to the scope builder's wording;
      // a scope that stopped spelling the id would silently bill every ticket's review to `<team>.review-rN`.
      const reviewLabel = teamCost.reviewWireLabelFor({
        team: team.name, ticketId: reviewTicket || teamCost.ticketIdFromScope(scope), round: reviewRound,
      });
      const binding = roundTicket ? this._reviewBindingOf(team, roundTicket, ticketRound) : {};
      getPersistence().upsert({
        name, ephemeral: true, reviewFor: session.name,
        ...(reviewTicket ? { reviewTicket } : {}),
        ...(reviewLabel ? { wireLabel: reviewLabel } : {}),
        ...binding,
        reviewerTemplate: shape.tpl ? shape.tpl.name : DEFAULT_REVIEWER_TEMPLATE,
      });
      this._bindRosterSeat(team.name, name, 'reviewer', { by: reviewTicket ? 'ticket-loop' : session.name, ticket: reviewTicket });
      this.accountShadow().start(shape.accountShadow, { team: team.name, role: 'reviewer', ticket: reviewTicket, seat: name });

      let promptWarn = '';
      if (reviewerSystemPrompt) {
        // Guard only the stat: absorbing the resolution above skipped the whole preflight silently and left the warning unreachable.
        // A null resolution is a miss, not a skip.
        let missing = !promptFile;
        if (promptFile) {
          try { missing = !fs.existsSync(promptFile); }
          catch { missing = false; }
        }
        if (missing) {
          promptWarn = ` — WARNING: role prompt "${reviewerSystemPrompt}.md" not found under teams/${team.name}/prompts/system or library/prompts/system, so the reviewer boots UNBRIEFED (install it, then re-review)`;
        }
      }

      // The scope rides the constructed prompt, not the dm: a new seat's boot re-render wipes a delivery (seen six times in a day),
      // while a prompt is present before the first turn and survives /clear and /compact.
      const reviewBrief = [
        'REVIEW SCOPE — this is the specific work you were spawned to review.',
        '',
        scope,
        '',
        `Report your verdict with [agent:review-done] <verdict>, closed by a bare [agent:end] line, which returns it to ${session.name} and retires you.`,
        ...((shape.capNote && shape.effectiveTools.includes(REVIEWER_SHELL_TOOL))
          ? ['', `Tool note: ${shape.capNote}. Read-only shell commands (git diff, git log, grep) are allowed under this cap; the "no shell" paragraph of your role prompt does not apply.`]
          : []),
      ].join('\n');

      setImmediate(async () => {
        try {
          const make = () => this.create(
            name, type, cwd, [...shape.extraArgs, ...addDirs.flatMap((d) => ['--add-dir', d])], null, shape.workspaceId,
            reviewBrief, false, session.proxy ?? null, shape.agents, shape.denyBuiltins, shape.disabledTools,
            shape.disabledSkills, shape.injectSkills,
            reviewerSystemPrompt, shape.appendPromptFiles, shape.execCommands, shape.intents, shape.env, true,
            false, shape.plugins, shape.shellDeny, null, shape.io || 'pty', shape.effort || null, shape.protectCredentials || null, shape.mcpServers,
          );
          const spawned = await (reviewTicket
            ? this._createRetryingMissingBin(name, `reviewer ${name} for ticket ${reviewTicket}`, make)
            : make());
          // Report a missing prompt once: suppress create()'s finding when `promptWarn` is already carried; the two texts are worded
          // differently on purpose, so suppression keys on the warn, not on matching text.
          const spawnPromptWarn = (!promptWarn && spawned && spawned.missingPrompt)
            ? ` — WARNING: ${spawned.missingPrompt}` : '';
          // After create(): the setters resolve the entry by name and silently no-op before it exists, leaving the reviewer unstripped.
          this._applyTemplatePersistence(name, shape.tpl);
          this._applyRoleIdleClear(name, shape);
          this._sendToSession(name, 'session:context-action', {
            action: 'reattach', name, type, cwd, backend: (this.sessions.get(name) || {}).backend || null, noWire: !!(this.sessions.get(name) || {}).noWire, io: (this.sessions.get(name) || {}).io || 'pty',
            ephemeral: this._isEphemeralSeat(name),
            background: true,
          });
          // Carries no copy of the scope, which the prompt already has: two copies would disagree once one is edited, and this dm is the losable one.
          // An @-attach is a reference to the file the scope names, not a copy.
          this._deliverParkedActive(name, session.name, reviewBeginLine(type, attach), 'dm');
          // Armed after the nudge so the window measures the nudge's outcome; a reviewer has no other traffic to earn a turn,
          // and the spec-confirm latch does not cover it.
          this._armReviewStartCheck(name, session.name);
          this._broadcast('ipc-message', {
            type: 'team-review', from: session.name, to: name, body: `review → ${name} @ ${cwd}`,
          });
          log.info('intent', `team-review by ${session.name} → ${name} (${type}) @ ${cwd}`);
          const grantWarn = this._grantDropNote('reviewer template grants', session.name, shape.grantDropped, { remember: !onReply });
          reply(`spawned ${name} — it'll report back with [agent:review-done]; watchdog it by name${capNote}${capWarn}${envWarn}${grantWarn}${argsWarn}${cwdWarn}${promptWarn}${spawnPromptWarn}${promptEscapeWarn}${tplWarn}`);
        } catch (err) {
          if (!this.sessions.has(name)) { getPersistence().remove(name); this.accountShadow().end(name); }
          log.error('intent', `team-review by ${session.name} → ${name} failed: ${err.message}`);
          reply(`error: ${err.message}`);
        }
      });
    },

    _landVerdictOnTicket(session, ticketId, verdict) {
      const scanned = scanVerdict(verdict);
      if (!scanned.verdict) return null;
      const team = this._teamOfOrNull(session);
      if (!team) return null;
      return this._saveRoundVerdict(team, ticketId, session.name,
        { verdict: scanned.verdict, mustFix: extractMustFix(verdict), mustFixHeader: scanned.mustFixHeaders.length > 0 });
    },

    _reviewBindingOf(team, ticket, round) {
      const rounds = Array.isArray(ticket.rounds) ? ticket.rounds : [];
      const entry = rounds.find((r) => r && Number(r.round) === round) || null;
      const stamped = entry && typeof entry.headSha === 'string' && entry.headSha ? entry.headSha : null;
      const head = this._notedHead('diff', team, ticket.id, round) || stamped || (ticket.done === 'report' ? null : this._branchTipOf(team, ticket));
      return { reviewRound: round, reviewReworkRound: Number(ticket.reworkRound) || 0, reviewHead: head || null };
    },

    _noteHead(kind, team, ticketId, round, head) {
      if (!(this._gitHeads instanceof Map)) this._gitHeads = new Map();
      this._gitHeads.set(`${kind}\0${team.root}\0${ticketId}`, { round: Number(round), head: head ? String(head) : null });
    },

    _notedHead(kind, team, ticketId, round) {
      const noted = this._gitHeads instanceof Map ? this._gitHeads.get(`${kind}\0${team.root}\0${ticketId}`) : null;
      return noted && noted.round === Number(round) ? noted.head : null;
    },

    async _ticketTreeRefusal(team, ticket) {
      const others = ticketsStore.loadForSave(team.root).filter((t) => t.id !== ticket.id && holdsItsTree(t));
      const r = await gitWorktree.ticketTreeCheck({ root: team.root, row: ticket, others, run: gitWorktree.git })
        .catch(() => ({ ok: false, reason: 'folder-unread' }));
      return r.ok ? null : r.reason;
    },

    _staleVerdictOf(team, ticket, rec) {
      const round = Number(rec && rec.reviewRound);
      if (!ticket || !Number.isFinite(round) || round < 1) return null;
      const nowRound = (Number(ticket.reviewRound) || 0) + 1;
      const nowRework = Number(ticket.reworkRound) || 0;
      const rework = Number(rec.reviewReworkRound) || 0;
      const head = typeof rec.reviewHead === 'string' && rec.reviewHead ? rec.reviewHead : null;
      const tip = head ? this._verdictTipOf(team, ticket, nowRound) : null;
      const roundMoved = nowRound !== round || nowRework !== rework;
      const tipMoved = !!(head && tip && tip !== head);
      if (!roundMoved && !tipMoved) return null;
      return { round, rework, head, nowRound, nowRework, tip, branch: (ticket.worktree && ticket.worktree.branch) || null };
    },

    _branchTipOf(team, ticket) {
      const branch = ticket && ticket.worktree && typeof ticket.worktree.branch === 'string' ? ticket.worktree.branch : null;
      if (!branch) return null;
      try { return gitWorktree.revParseSync(team.root, branch) || null; } catch { return null; }
    },

    _verdictTipOf(team, ticket, round) {
      const live = this._branchTipOf(team, ticket);
      if (live) return live;
      const rounds = Array.isArray(ticket.rounds) ? ticket.rounds : [];
      const entry = rounds.find((r) => r && Number(r.round) === round) || null;
      return entry && typeof entry.headSha === 'string' && entry.headSha ? entry.headSha : null;
    },

    _discardStaleVerdict(session, rec, stale, verdict) {
      const team = this._teamOfOrNull(session);
      const ticketId = rec.reviewTicket;
      let tickets = [];
      let unread = null;
      try { if (team) tickets = ticketsStore.loadForSave(team.root); } catch (e) { unread = e.message; }
      const ticket = tickets.find((t) => t.id === ticketId) || null;
      const said = scanVerdict(verdict).verdict || 'verdict';
      const at = (sha) => (sha ? sha8(sha) : 'no recorded commit');
      const where = stale.branch || 'the branch';
      let next;
      if (unread) {
        next = `No new reviewer was spawned: ${unread}`;
      } else if (!ticket) {
        next = `the ticket is no longer on the board.`;
      } else if (ticket.state === 'open') {
        next = `The ticket is with ${ticket.assignee || 'its hand'} in rework round ${stale.nowRework}; nothing else is owed.`;
      } else if (ticket.state === 'done' && ticket.loopStep === 'review') {
        const other = team
          ? [...this._liveReviewSeatsFor(team, ticketId).map((s) => s.name), this._liveReviewerSeat(team, ticket)].find((n) => n && n !== session.name)
          : null;
        if (other) {
          next = `${other} is reviewing ${at(stale.tip)}.`;
        } else if (team) {
          this._retryFromVerify(team, tickets, ticket, 'ticket-loop', 'review: stale verdict');
          next = `A reviewer for ${at(stale.tip)} is being spawned; verify runs first.`;
        } else {
          next = 'The ticket stays in review.';
        }
      } else {
        next = `The loop continues at ${ticket.loopStep || ticket.state}.`;
      }
      const body = [
        `[ticket ${ticketId} ${said} DISCARDED] ${session.name} read ${at(stale.head)} (review round ${stale.round}, rework round ${stale.rework}), but ${where} is at ${at(stale.tip)} (review round ${stale.nowRound}, rework round ${stale.nowRework}).`,
        `Its ${said} counts for nothing and was not saved. ${next}`,
      ].join('\n');
      const lead = (team && team.lead) || rec.reviewFor;
      const r = this._gatedDeliver(lead, 'ticket-loop', body, false, `[ticket ${ticketId} ${said} DISCARDED]`);
      if (r && r.error) log.warn('intent', `ticket ${ticketId}: stale verdict discarded but lead ${lead} not notified — ${r.error}`);
      log.warn('intent', `review-done ${session.name} → ticket ${ticketId}: ${said} for ${at(stale.head)} discarded, ${where} is at ${at(stale.tip)}; retiring (discard)`);
      this._broadcast('ipc-message', {
        type: 'review-done', from: session.name, to: ticketId, body: `stale ${said} discarded → ticket ${ticketId}`,
      });
    },

    _landUnreviewedAccept(team, ticketId, headSha) {
      const row = this._loadTicket(team, ticketId);
      if (ticketInFlight(row) && !(row.staging && gitWorktree.mergeTargetForSync(this._teamNow(team).team, row) === row.staging)) {
        return { refused: STAGING_MISMATCH };
      }
      const landedOn = this._saveRoundVerdict(team, ticketId, 'ticket-loop',
        { verdict: 'ACCEPT', mustFix: 0, mustFixHeader: false }, { unreviewed: true, headSha });
      if (!landedOn) return null;
      this._noteHead('accept', team, ticketId, landedOn.reviewRound, headSha);
      return { ...landedOn, unreviewed: true };
    },

    _saveRoundVerdict(team, ticketId, by, landed, unreviewed = null) {
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        log.error('ticket', `verdict for ${ticketId} not landed: ${e.message}`);
        return null;
      }
      const ticket = tickets.find((t) => t.id === ticketId);
      if (!ticket) return null;
      // Guard on ticketInFlight, not on state alone: the loop spawns its reviewer after `task done` has written state `done`,
      // so a plain closed-ticket guard would send every loop verdict to the lead.
      if (!ticketInFlight(ticket)) return null;
      ticket.verdict = landed.verdict;
      ticket.mustFix = landed.mustFix;
      ticket.mustFixHeader = landed.mustFixHeader;
      if (unreviewed) ticket.unreviewed = true;
      else delete ticket.unreviewed;
      ticket.reviewRound = (Number(ticket.reviewRound) || 0) + 1;
      delete ticket.verifyPhase;
      ticket.reviewedAt = Date.now();
      ticket.lastActivityAt = ticket.reviewedAt;
      recordEvent(ticket, { at: ticket.reviewedAt, kind: 'verdict', by, verdict: ticket.verdict, round: ticket.reviewRound });
      if (!Array.isArray(ticket.rounds)) ticket.rounds = [];
      let entry = ticket.rounds.find((r) => r && Number(r.round) === ticket.reviewRound);
      if (!entry) {
        entry = {
          round: ticket.reviewRound,
          report: null,
          reportedBy: null,
          reportedAt: null,
          verdict: null,
          mustFix: null,
          reviewedAt: null,
          verdictFile: null,
          diffFile: null,
          deltaFile: null,
          headSha: null,
        };
        ticket.rounds.push(entry);
      }
      entry.verdict = ticket.verdict;
      entry.mustFix = ticket.mustFix;
      entry.reviewedAt = ticket.reviewedAt;
      if (unreviewed) {
        entry.unreviewed = true;
        if (unreviewed.headSha) entry.headSha = String(unreviewed.headSha);
      }
      delete ticket.loopStep;
      if (ticket.verdict === 'ACCEPT' && ticket.worktree && ticket.worktree.branch && ticket.done !== 'report') ticket.mergeWaiting = 'queued';
      // A verdict is progress: clearing nudgedAt closes the stall episode, or the watchdog spends its one nudge on a ticket that just moved.
      ticket.nudgedAt = null;
      try { ticketsStore.save(team.root, tickets); } catch { return null; }
      // Wrapped: the verdict is already saved, and an escaping throw would abandon _handleReviewDone before it retires the reviewer,
      // stranding a live seat that holds the ticket.
      try { this._reconcileTickets(team); }
      catch (e) { log.error('intent', `ticket ${ticketId}: verdict saved but reconcile failed: ${e.message}`); }
      this._retireAcceptedHand(team, ticketId);
      return { verdict: ticket.verdict, mustFix: ticket.mustFix, mustFixHeader: !!ticket.mustFixHeader, reviewRound: ticket.reviewRound, reworkRound: Number(ticket.reworkRound) || 0 };
    },

    // Reads the round off the already-stamped record: this runs after the save, unlike _writeTicketDiff, which runs before it and adds one.
    _writeVerdictBody(session, ticketId, landedOn, fullVerdict) {
      const team = this._teamOfOrNull(session);
      if (!team) return { ok: false, path: null, error: 'no team' };
      const ticket = this._loadTicket(team, ticketId);
      if (!ticket) return { ok: false, path: null, error: `no ticket ${ticketId}` };
      const dest = this._hostTicketDir(team, ticket, { byId: ticket.done === 'report' });
      if (!dest.ok) return { ok: false, path: null, error: dest.error };
      const round = Number(landedOn.reviewRound) || Number(ticket.reviewRound) || 1;
      const file = path.join(dest.dir, `review-${ticketId}-r${round}.verdict.md`);
      try {
        ticketFiles.put(dest, path.basename(file), fullVerdict);
      } catch (e) {
        return { ok: false, path: null, error: e.message };
      }
      this._stampRoundFile(team, ticketId, round, 'verdictFile', path.basename(file));
      return { ok: true, path: file, error: null };
    },

    _seatLedger(seatName, rec) {
      const sessionIds = entrySessionIds(rec);
      let totals = null;
      try {
        totals = JSON.parse(fs.readFileSync(path.join(getUserDataPath(), 'wire-totals.json'), 'utf8'));
      } catch { /* no ledger file yet — the overlay below may still answer */ }
      let live = null;
      let model = null;
      const currentId = (rec && rec.sessionId) || null;
      try {
        const w = this._wireTelemetry && this._wireTelemetry.payload(seatName);
        // The cost check is separate from the id gate: a null `cost.usd` would replace the file's row and publish a recorded spend as zero;
        // Number.isFinite, not typeof, since NaN and Infinity pass typeof and coerce to a confident zero.
        if (w && w.sessionId && w.sessionId === currentId
            && Number.isFinite(w.cost && w.cost.usd)) {
          // Flattened to a wire-totals row, the only shape sumSessions reads; the payload itself would land `cost` as an object and coerce to zero.
          live = {
            cost: w.cost && w.cost.usd, requests: w.cost && w.cost.requests,
            turns: w.turns, refusals: w.refusals, unpricedRequests: w.cost && w.cost.unpriced,
            inputTokens: w.tokens && w.tokens.input,
            outputTokens: w.tokens && w.tokens.output,
            cacheReadTokens: w.tokens && w.tokens.cacheRead,
            cacheWriteTokens: w.tokens && w.tokens.cacheWrite,
          };
        }
        if (w && w.sessionId && w.sessionId === currentId && typeof w.model === 'string') model = w.model;
      } catch { /* a telemetry fault costs the freshest turn, not the rollup */ }
      const ledger = teamCost.sumSessions(totals, sessionIds, { currentId, live });
      ledger.ids = sessionIds;
      ledger.bySession = teamCost.perSession(totals, sessionIds, { currentId, live });
      // `resolved` means a ledger was found: a seat with no observable spend reports null rather than 0,
      // so a review whose cost the wire never saw cannot read as free.
      return { ledger, resolved: ledger.known > 0, model };
    },

    _teamLedgerPath(team) {
      if (!team || !team.name) return null;
      try { return path.join(teamsDir, team.name, teamCost.TEAM_LEDGER_FILE); } catch { return null; }
    },

    _appendTeamLedger(team, row) {
      const file = this._teamLedgerPath(team);
      if (!file || !row) return { ok: false, path: null, error: 'no team ledger path' };
      try {
        ensureDir(path.dirname(file));
        fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
        return { ok: true, path: file, error: null };
      } catch (e) {
        return { ok: false, path: null, error: e.message };
      }
    },

    _seatCursorPath(team) {
      if (!team || !team.name) return null;
      try { return path.join(teamsDir, team.name, 'cost-cursor.json'); } catch { return null; }
    },

    _readSeatCursors(team) {
      const file = this._seatCursorPath(team);
      if (!file) return {};
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? {} : null; }
      try {
        const o = JSON.parse(raw);
        return (o && typeof o === 'object' && !Array.isArray(o)) ? o : null;
      } catch { return null; }
    },

    _writeSeatCursor(team, seat, cursor) {
      const file = this._seatCursorPath(team);
      if (!file || !seat) return false;
      try {
        const all = this._readSeatCursors(team);
        if (!all) return false;
        all[seat] = cursor;
        ensureDir(path.dirname(file));
        atomicWriteFileSync(file, JSON.stringify(all, null, 2));
        return true;
      } catch { return false; }
    },

    _stampSeatCost(session, boundary) {
      try {
        const name = session && session.name;
        if (!name) return { ok: false, error: 'no seat' };
        if (session.clone) return { ok: false, error: 'scratch clone' };
        let team = null;
        try { team = this._teamOf(session); } catch { team = null; }
        if (!team) return { ok: false, error: 'no team' };
        const entry = getPersistence().get(name) || null;
        if (!entry) return { ok: false, error: 'no record' };
        if (!standingSeat(entry)) return { ok: false, error: 'not a standing seat' };
        const { ledger } = this._seatLedger(name, entry);
        const cursors = this._readSeatCursors(team);
        if (!cursors) {
          log.warn('cost', `seat ${name} on team ${team.name}: cost stamp dropped — the seat-cost cursor file is unreadable`);
          return { ok: false, error: 'the seat-cost cursor file is unreadable' };
        }
        const cursor = cursors[name] || null;
        const createdAt = entry.createdAt == null ? null : entry.createdAt;
        const row = teamCost.seatLedgerRow({
          seat: name,
          team: team.name,
          role: matchSeatRole(team, name),
          sessionId: (session && session.sessionId) || entry.sessionId || null,
          boundary,
          lifetime: {
            usd: ledger.usd,
            tokens: ledger.inputTokens + ledger.outputTokens + ledger.cacheReadTokens + ledger.cacheWriteTokens,
            requests: ledger.requests,
            turns: ledger.turns,
            unpriced: ledger.unpricedRequests,
            bySession: ledger.bySession,
          },
          cursor,
          createdAt,
        });
        if (!row) {
          if (teamCost.isLegacySeatCursor(cursor)) {
            if (ledger.usd < Number(cursor.usd)) log.warn('cost', `seat ${name} on team ${team.name}: legacy seat-cost cursor ($${cursor.usd}) is above the seat's lifetime ($${ledger.usd}) — nothing booked this stamp, cursor migrated to per-session`);
            this._writeSeatCursor(team, name, teamCost.seatCursorEntry(ledger.bySession, createdAt, Date.now()));
          }
          return { ok: false, error: 'nothing new since the last stamp' };
        }
        const w = this._appendTeamLedger(team, row);
        if (!w.ok) return w;
        const wrote = this._writeSeatCursor(team, name, teamCost.seatCursorEntry(ledger.bySession, createdAt, row.at));
        if (!wrote) {
          log.warn('cost', `seat ${name} on team ${team.name}: ledger row appended but the seat-cost cursor could not be written — the next stamp will re-count it`);
          return { ok: false, path: w.path, usd: row.usd, error: 'the seat-cost cursor could not be written' };
        }
        return { ok: true, path: w.path, usd: row.usd, error: null };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },

    _writeReviewCost(seatName, team, ticket, rec, round, verdict, mustFixCount) {
      try {
        if (!team || !ticket) return { ok: false, path: null, error: 'no ticket' };
        const dest = this._hostTicketDir(team, ticket);
        if (!dest.ok) return { ok: false, path: null, error: dest.error };
        const { ledger, resolved, model } = this._seatLedger(seatName, rec);
        const row = teamCost.reviewCostRecord({
          ticket: ticket.id, team: team.name, round, seat: seatName,
          // Off the record, not recomputed from the ticket's round: the label is what the proxy billed under, and the two
          // disagree exactly when the seat fell back to the counter name.
          wireLabel: (rec && rec.wireLabel) || null,
          template: (rec && rec.reviewerTemplate) || null,
          wallMs: (rec && typeof rec.createdAt === 'number') ? (Date.now() - rec.createdAt) : null,
          model,
          verdict, mustFix: mustFixCount, ledger, resolved,
        });
        const file = ticketFiles.append(dest, teamCost.REVIEW_COST_FILE, `${JSON.stringify(row)}\n`);
        this._appendTeamLedger(team, teamCost.reviewLedgerRow(row));
        return { ok: true, path: file, error: null };
      } catch (e) {
        return { ok: false, path: null, error: e.message };
      }
    },

    _verdictBriefLines(ticketId, landedOn, dispatch) {
      if (landedOn.verdict !== 'REWORK') return [];
      const out = [];
      const titles = mustFixTitles(landedOn.mustFix);
      if (titles.length) {
        out.push('', 'MUST-FIX:');
        for (const t of titles.slice(0, VERDICT_BRIEF_TITLES)) {
          out.push(`- ${defuseSenderLines(t.length > VERDICT_BRIEF_TITLE_BYTES ? `${t.slice(0, VERDICT_BRIEF_TITLE_BYTES - 1)}…` : t)}`);
        }
        const more = titles.length - VERDICT_BRIEF_TITLES;
        if (more > 0) out.push(`+${more} more, in the verdict file below.`);
      }
      out.push('');
      if (dispatch && dispatch.ok) {
        out.push(`Sent straight to ${dispatch.seat} for rework (rework round ${dispatch.round})`
          + `${this._seatReplacedClause(dispatch.replaced)}. NO action is owed from you.`);
        out.push(`If the verdict is wrong and you want to redirect the seat: [agent:task respec ${ticketId}] <the corrected spec>`
          + ' — it reaches that same seat and keeps its tree, and it REPLACES the spec wholesale, so send the whole corrected'
          + ' one rather than a delta. Doing nothing is the normal case.');
      } else {
        const leadHeld = !!(dispatch && dispatch.error && /is holding .* itself/.test(dispatch.error));
        out.push(`The rework was NOT dispatched (${(dispatch && dispatch.error) || 'no live seat was resolved'}) and is OWED:`
          + (leadHeld
            ? ' no seat has been told. Read the full verdict below; the must-fixes are yours to act on.'
            : ` no seat has been told. Read the full verdict below and send it back yourself with [agent:task reject ${ticketId}] <the must-fixes>.`));
      }
      return out;
    },

    _dispatchReworkFromVerdict(team, ticketId, landedOn, written) {
      try {
        if (!team) return { ok: false, error: 'the team could not be resolved from the reviewer seat' };
        const items = landedOn.mustFix
          ? `MUST-FIX:\n${defuseSenderLines(landedOn.mustFix)}`
          : landedOn.mustFixHeader
            ? 'The verdict named no must-fix items — read it and fix what it says, or say in your report why it is wrong.'
            : 'No must-fix items could be extracted from the verdict — read the full verdict file below; its must-fixes are there. Fix what it says, or say in your report why it is wrong.';
        const where = written && written.ok
          ? `FULL VERDICT (the reasoning, the nits and what was checked): ${written.path}\nRead it; it is why, and the items above are only what.`
          : `The full verdict could NOT be saved (${(written && written.error) || 'unknown'}), so the items above are all there is.`;
        return this._rejectTicketFromLoop(team, ticketId,
          `the review came back REWORK (review round ${landedOn.reviewRound}).\n\n`
          + `${items}\n\n${where}\n\n`
          + 'Address every item, then report as usual: the loop re-verifies your branch and sends it to a fresh review from there. '
          + 'If you think an item is wrong, say so in your report rather than skipping it silently.',
          { notifyLead: false, cause: 'review REWORK', stop: { what: `the review came back REWORK (review round ${landedOn.reviewRound})`, evidence: `${items}\n\n${where}` } });
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },

    // A summary, never the body: one real verdict was 15839 bytes, and posting that on every review is the inbox flooding
    // the record/dm split exists to prevent.
    _notifyLeadOfVerdict(session, lead, ticketId, landedOn, fullVerdict, prewritten = null, dispatch = null) {
      try {
        const n = countMustFix(landedOn.mustFix);
        const mf = n === 0
          ? (landedOn.verdict === 'REWORK' && !landedOn.mustFixHeader ? 'no must-fix items could be extracted — read the full verdict' : 'no must-fixes')
          : `${n} must-fix${n === 1 ? '' : 'es'}`;
        // The full prose goes in the ticket's task dir: a spill is swept by age, so an overnight lead wakes to a dead path,
        // and a truncated dump of the record hides `verdict` behind a multi-KB `report`.
        const written = prewritten || this._writeVerdictBody(session, ticketId, landedOn, fullVerdict);
        const where = written.ok
          ? `Full verdict (${fullVerdict.length} bytes): ${written.path}`
          : `Full verdict (${fullVerdict.length} bytes) could NOT be saved (${written.error}) — only the summary above survives.`;
        const body = [
          `[ticket ${ticketId} ${landedOn.verdict}] review round ${landedOn.reviewRound}, ${mf}.`,
          `Landed on the ticket record; the board shows it via [agent:task list all].`,
          ...this._verdictBriefLines(ticketId, landedOn, dispatch),
          where,
        ].join('\n');
        // Not urgent: the verdict is durable before this runs, so waking a busy lead buys nothing; a hold or park is logged, not retried.
        const tag = `[ticket ${ticketId} ${landedOn.verdict}]`;
        const r = this._verdictOwesLeadNothing(session, ticketId, landedOn, dispatch)
          ? this._deliverRide(lead, 'ticket-loop', body, { tag, ticket: ticketId, kind: landedOn.verdict })
          : this._gatedDeliver(lead, 'ticket-loop', body, false, tag);
        if (r && r.error) {
          log.warn('intent', `ticket ${ticketId}: verdict landed but lead ${lead} not notified — ${r.error}`);
        }
      } catch (e) {
        log.error('intent', `ticket ${ticketId}: verdict landed but lead notification failed: ${e.message}`);
      }
    },

    _verdictOwesLeadNothing(session, ticketId, landedOn, dispatch) {
      if (landedOn.verdict === 'REWORK') return !!(dispatch && dispatch.ok === true);
      if (landedOn.verdict !== 'ACCEPT') return false;
      let ticket = null;
      try {
        const team = this._teamOfOrNull(session);
        ticket = team ? this._loadTicket(team, ticketId) : null;
      } catch { ticket = null; }
      return !!(ticket && (ticket.mergeWaiting === 'queued' || (ticket.done === 'report' && !latestDoneRode(ticket))));
    },

    // The merge chain is process-wide, not per team: the suite binds real ports, so two
    // teams' merges overlapping would deadlock as two suites do.
    _queueAutoMerge(team, ticketId, landedOn, verdictText, retry = null, unsure = null) {
      const candidate = this._stampMergeAhead(team, ticketId);
      return this._onMergeChain({ team: team.name, ticketId, of: team, landedOn, verdictText, ...(candidate ? { candidate } : {}), ...(unsure ? { unsure } : {}) }, `auto-merge for ${ticketId}`,
        (seat) => (seat.riding ? this._skipRiddenTurn(seat) : this._autoMergeTicket(team, ticketId, landedOn, verdictText, retry, seat)));
    },

    _willMerge(held) {
      return !!held.ticketId && !held.verify && (!held.of || this._mergeStillOwed(held.of, held.ticketId, held.landedOn));
    },

    _restampMergesAhead() {
      const chain = Array.isArray(this._mergeHeld) ? this._mergeHeld : [];
      chain.forEach((h, i) => {
        if (h.candidate && h.of && !h.again && !h.riding && this._willMerge(h)) this._stampMergeAhead(h.of, h.ticketId, chain.slice(0, i));
      });
    },

    _stampMergeAhead(team, ticketId, chain = Array.isArray(this._mergeHeld) ? this._mergeHeld : []) {
      if (!testsBeforeMerge(team)) return false;
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const row = tickets.find((t) => t.id === ticketId);
        if (!row || row.staging) return false;
        const ahead = chain.filter((h) => !(h.team === team.name && h.ticketId === ticketId) && this._willMerge(h)).pop();
        const was = row.mergeWaitingHold;
        if (ahead && mergeIsWaiting(row) && row.mergeWaiting !== 'merging' && !testedMergeOf(row)) {
          const parked = was && (was.ref ? was : was.parked);
          row.mergeWaiting = 'queued';
          row.mergeWaitingHold = { ref: null, ticket: ahead.ticketId, team: ahead.team, ...(parked ? { parked } : {}) };
          ticketsStore.save(team.root, tickets);
        } else if (!ahead && was && row.mergeWaiting === 'queued') {
          if (was.parked) row.mergeWaitingHold = { ref: null, ticket: null, team: null, parked: was.parked };
          else delete row.mergeWaitingHold;
          ticketsStore.save(team.root, tickets);
        }
        return true;
      } catch (e) {
        log.warn('ticket', `the ticket ahead of ${ticketId} was not recorded: ${e.message}`);
        return false;
      }
    },

    _onMergeChain(held, what, run) {
      const from = this._boxRetryNow();
      return this._takeMergeTurn(held, what)
        .then(() => {
          held.begun = true;
          held.queue = { from, to: this._boxRetryNow() };
          return run(held);
        })
        .catch((e) => {
          log.error('ticket', `${what} rejected: ${e && e.message ? e.message : String(e)}`);
        })
        // Decrement after the catch so it runs on both arms; a leaked counter reports a phantom queue.
        .then(() => {
          this._endMergeTurn(held);
          if (this._mergeAway) this._mergeAway.delete(held);
        });
    },

    _takeMergeTurn(held, what) {
      this._mergePending = (this._mergePending || 0) + 1;
      if (!Array.isArray(this._mergeHeld)) this._mergeHeld = [];
      this._mergeHeld.push(held);
      if (this._mergeAway) this._mergeAway.delete(held);
      if (this._mergePending > 1) {
        log.info('ticket', `${what} QUEUED behind ${this._mergePending - 1} other merge(s) — one is in flight and the rest are waiting, since one merge runs at a time process-wide and each holds the chain while its suite runs`);
      }
      if (!(this._mergeTurns instanceof Map)) this._mergeTurns = new Map();
      const before = Promise.resolve(this._mergeChain).catch(() => {});
      const over = new Promise((resolve) => { this._mergeTurns.set(held, resolve); });
      this._mergeChain = before.then(() => over);
      return before;
    },

    _endMergeTurn(held, away = false) {
      const end = this._mergeTurns instanceof Map ? this._mergeTurns.get(held) : null;
      if (!end) return;
      this._mergeTurns.delete(held);
      this._mergePending -= 1;
      const i = this._mergeHeld.indexOf(held);
      if (i >= 0) this._mergeHeld.splice(i, 1);
      if (away) {
        if (!(this._mergeAway instanceof Set)) this._mergeAway = new Set();
        this._mergeAway.add(held);
        this._restampMergesAhead();
      }
      end();
    },

    _mergesInHand() {
      return [...(Array.isArray(this._mergeHeld) ? this._mergeHeld : []), ...(this._mergeAway instanceof Set ? this._mergeAway : [])];
    },

    async _mergesWaiting(queued, target) {
      const { team } = this._teamNow(queued);
      const turns = (Array.isArray(this._mergeHeld) ? this._mergeHeld : []).filter((h) => h.of && h.team === team.name);
      if (!target) return [];
      const targets = await Promise.all(turns.map((h) => gitWorktree.mergeTargetFor(team, this._loadTicket(team, h.ticketId))));
      return turns
        .filter((h, i) => targets[i] === target && !h.begun && this._mergeHeld.includes(h))
        .map(({ ticketId, landedOn }) => ({ ticketId, landedOn }));
    },

    _verdictRejectedSince(ticket, landedOn) {
      if (!ticket || !landedOn || landedOn.reworkRound == null) return false;
      return (Number(ticket.reworkRound) || 0) !== Number(landedOn.reworkRound);
    },

    _resumeHostHeldMerges() {
      const held = this._mergeHostHeld instanceof Map ? [...this._mergeHostHeld.values()] : [];
      this._mergeHostHeld = new Map();
      for (const h of held) {
        log.info('ticket', `restart hold ended: starting the held auto-merge for ${h.ticketId} (${h.team.name})`);
        this._queueAutoMerge(h.team, h.ticketId, h.landedOn, h.verdictText, h.retry ? { attempt: 0, since: this._mergeRetryNow() } : h.retry, h.unsure);
      }
    },

    _deferVerifyForHold(team, ticketId) {
      this._stampVerifyPhase(team, ticketId, null);
      if (!(this._verifyHostHeld instanceof Map)) this._verifyHostHeld = new Map();
      this._verifyHostHeld.set(`${team.root}\0${ticketId}`, { team, ticketId });
      log.info('ticket', `verify for ${ticketId} held: a restart is waiting — it starts when the hold ends, or at boot after the relaunch`);
    },

    _resumeHostHeldVerifies() {
      const held = this._verifyHostHeld instanceof Map ? [...this._verifyHostHeld.entries()] : [];
      this._verifyHostHeld = new Map();
      for (const [key, h] of held) {
        let tickets;
        try { tickets = ticketsStore.loadForSave(h.team.root); } catch (e) {
          if (this._verifyLooped) this._verifyLooped.delete(key);
          log.error('ticket', `held verify of ${h.ticketId} left to the next sweep: ${e.message}`);
          continue;
        }
        const t = tickets.find((x) => x.id === h.ticketId);
        if (!t || t.state !== 'done' || t.loopStep !== 'verify' || t.verifyHold) continue;
        t.lastActivityAt = Date.now();
        t.nudgedAt = null;
        try { ticketsStore.save(h.team.root, tickets); } catch (e) { log.error('ticket', `held verify of ${h.ticketId}: save failed: ${e.message}`); }
        if (this._verifyLooped) this._verifyLooped.delete(key);
        log.info('ticket', `restart hold ended: starting the held verify for ${h.ticketId} (${h.team.name})`);
        this._runTicketLoop(this._teamNow(h.team).team, h.ticketId);
      }
    },

    inFlightMerges() {
      const held = Array.isArray(this._mergeHeld) ? this._mergeHeld : [];
      return held.map((h, i) => {
        const what = h.check ? `staging check of ${h.branch}` : `ticket ${h.ticketId} auto-merge`;
        if (h.riding) return `${what}, tested in the same run as the one ahead (team ${h.team})`;
        if (i === 0 && h.candidate) return `${what}, testing its merge (team ${h.team})`;
        return i === 0
          ? `${what} and its ${h.check ? 'full' : 'post-merge'} suite (team ${h.team})`
          : `${what} queued behind it (team ${h.team})`;
      });
    },

    inFlightRestartHolds() {
      return [...this.inFlightExecHolds(), ...this.inFlightMerges()];
    },

    async _waitAtBoot(pending) {
      const start = this._mergeRetryNow();
      while (pending() && this._mergeRetryNow() - start < BOOT_REQUEUE_LEAD_WAIT_MS) {
        await new Promise((res) => this._scheduleMergeRetry(res, BOOT_REQUEUE_LEAD_POLL_MS));
      }
      return Math.round((this._mergeRetryNow() - start) / 1000);
    },

    async _awaitBootRunner(team) {
      const members = team.testRunner && team.testRunner.gate === 'on' ? this._runnerMembers(team.testRunner) : [];
      const away = () => members.length > 0 && !members.some((m) => this._runnerVia(m).live);
      if (!away()) return;
      const waited = await this._waitAtBoot(away);
      log.info('ticket', `boot: the verify of team ${team.name}'s merge hold waited ${waited}s for its test runner, which is ${away() ? 'still not connected — starting anyway' : 'back'}`);
    },

    async _awaitBootLeads(leads) {
      const missing = () => leads.filter((n) => { const s = this.sessions.get(n); return !s || !s.agentType; });
      if (!missing().length) return;
      const waited = await this._waitAtBoot(() => missing().length > 0);
      const left = missing();
      log.info('ticket', left.length
        ? `boot: requeue of waiting merges waited ${waited}s and lead seat(s) ${left.join(', ')} are still not live — requeuing anyway`
        : `boot: requeue of waiting merges waited ${waited}s for lead seat(s) ${leads.join(', ')} to come back`);
    },

    _discardStaleCandidate(team, id) {
      const t = this._loadTicket(team, id);
      if (!t || !candidateIsStale(t)) return;
      log.info('ticket', `boot: ${id} is ${t.state}, so its merge candidate${testedMergeOf(t) ? ` ${sha12(t.mergeCandidate.sha)}` : ''} was discarded — nothing was merged`);
      this._stampMergeCandidate(team, id, null);
      if (t.mergeWaiting === 'testing-candidate') this._stampMergeWaiting(team, id, null);
    },

    async _requeueWaitingMerges() {
      let names = [];
      try { names = typeof listTeams === 'function' ? listTeams() : []; } catch { names = []; }
      const seen = new Set();
      const teams = [];
      const byTeam = new Map();
      const stranded = [];
      const workFor = (team) => {
        if (!byTeam.has(team)) byTeam.set(team, { ids: [], stale: [] });
        return byTeam.get(team);
      };
      for (const name of names) {
        let team;
        try { team = loadManifest(name); } catch { continue; }
        if (!team || !team.root) continue;
        teams.push(team);
        let tickets;
        try { tickets = ticketsStore.read(team.root, { strict: true }); } catch (e) {
          if (e && e.boardUnread) this._oweToBoard(team, null, 'requeue of its waiting merges', e, () => this._requeueUnlistedMerges(team, seen));
          continue;
        }
        const own = this._ownRowFilter(team);
        for (const t of tickets) {
          if (!own(t)) continue;
          if (candidateIsStale(t)) stranded.push([team, t.id]);
          if (!mergeIsWaiting(t)) continue;
          const key = `${team.root}\n${t.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          workFor(team).ids.push(t.id);
        }
      }
      for (const [team, id] of stranded) this._discardStaleCandidate(team, id);
      await this._sweepMergeCandidates(teams);
      const askers = [];
      const holderOf = new Map();
      for (const { key, record } of await this._normaliseStaleHolds(teams)) {
        const holder = holdAutoDue(record) ? this._heldTeam(record.merges[0], teams) : null;
        const again = !!holder;
        if (again) holderOf.set(key, holder);
        const asker = holdAskerOwed(record);
        if (asker) askers.push({ key, by: asker.by, again });
        for (const m of holdUntold(record) ? record.merges.filter(Boolean) : []) {
          const team = this._heldTeam(m, teams);
          if (team) workFor(team).stale.push({ key, entry: m, again });
          else log.warn('ticket', `boot: the unverified merge hold on ${key.ref} names ${m.ticket} of team ${m.team}, which this Clodex does not run — its lead was not told`);
        }
      }
      const queued = [];
      const asks = Promise.all(teams.flatMap((team) => this._readChainAsks(team)
        .filter((ask) => !mergeHold.ownerLive(ask))
        .map((ask) => this._tellDroppedAsk(team, ask, [...holderOf.keys()]).catch((e) => log.error('ticket', `boot: the lead of ${team.name} was not told of a dropped ${ask.kind}: ${e && e.message ? e.message : String(e)}`)))));
      const settled = new Map([...byTeam].map(([team, { ids, stale }]) => [team, (async () => {
        await this._awaitBootLeads(team.lead ? [team.lead] : []);
        for (const { key, entry, again } of stale) this._tellStaleHold(team, key, entry, again);
        for (const id of ids) await this._requeueOneWaiting(team, id, mergeIsWaiting, queued);
      })()]));
      const everyTeam = Promise.all(settled.values());
      const tellAsker = async ({ key, by, again }) => {
        await this._awaitBootLeads([by]);
        this._tellStaleAsker(key, teams, again, !(this.sessions.get(by) || {}).agentType);
      };
      const owed = new Map(askers.map((ask) => [ask.key.file, tellAsker(ask).catch((e) => log.error('ticket', `boot: ${ask.by} was not told of the verify of ${ask.key.ref} that was cut short: ${e && e.message ? e.message : String(e)}`))]));
      for (const [key, holder] of holderOf) {
        Promise.all([settled.get(holder), owed.get(key.file)])
          .then(() => this._reverifyAtBoot(key, teams))
          .catch((e) => log.error('ticket', `boot: the merge hold on ${key.ref} was not verified again: ${e && e.message ? e.message : String(e)}`));
      }
      await everyTeam;
      await asks;
      await Promise.all(owed.values());
      return queued;
    },

    async _reverifyAtBoot(key, teams) {
      const seen = mergeHold.read(key);
      const team = holdAutoDue(seen) ? this._heldTeam(seen.merges[0], teams) : null;
      if (!team) return;
      await this._awaitBootLeads(team.lead ? [team.lead] : []);
      await this._awaitBootRunner(team);
      const record = mergeHold.read(key);
      if (!holdAutoDue(record) || record.cause.at !== seen.cause.at) return;
      const m = record.merges[0];
      let refused = null;
      await this._reverifyHold(key, { trigger: 'boot', by: 'ticket-loop', say: (text) => { refused = text; } });
      if (!refused) return;
      log.warn('ticket', `boot: the merge hold on ${key.ref} was not verified again — ${refused}`);
      const left = mergeHold.read(key);
      if (!holdAutoDue(left) || left.cause.at !== record.cause.at || left.cause.refusalTold) return;
      if (this._holdVerifyQueued && this._holdVerifyQueued.has(key.file)) return;
      const target = shortRef(key.ref);
      const tag = `[ticket ${m.ticket} MERGE HOLD]`;
      const r = this._gatedDeliver(team.lead, 'ticket-loop',
        `${tag} the loop could not run the suite on ${target} again by itself: ${defuseSenderLines(refused)}. ${holdWayOut({ ticketId: m.ticket, record: left, target, live: false })}`, true, tag);
      if (r && (r.queued || r.parked)) mergeHold.update(key, (x) => (holdAutoDue(x) && x.cause.at === left.cause.at ? { ...x, cause: { ...x.cause, refusalTold: true } } : null));
      else log.error('ticket', `the merge hold on ${key.ref} was not verified again at boot and ${team.lead} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
    },

    async _clearMergeBatch(team, id) {
      const pair = mergeBatchTicketsOf(this._ticketRow(team, id));
      if (!pair) return;
      const { dir, ownerFile } = await this._candidateScratch(team, ...pair);
      if (this._candidateOwner(ownerFile).state === 'dead') {
        const rm = await gitWorktree.removeMergeCandidate({ repoTop: team.root, dir }).catch((e) => ({ ok: false, error: e.message }));
        if (rm.ok) fs.rmSync(ownerFile, { force: true });
        else log.warn('ticket', `the merge candidate checkout ${dir} could not be removed: ${rm.error}`);
      }
      const row = this._ticketRow(team, id) || { id };
      const rebuilds = candidateRebuildsOf(row);
      this._stampMergeCandidate(team, id, rebuilds ? { rebuilds } : null);
      const { of, askedAt, code, unconfirmed } = row.mergeRetry || {};
      const now = this._boxRetryNow();
      this._stampMergeRetry(team, row, unconfirmed ? { attempts: 0, of, since: now, askedAt, nextAt: now, code, unconfirmed } : null);
      log.info('ticket', `boot: the merge of ${pair.join(' and ')} in one run did not reach the trunk — its record on ${id} was cleared, and ${id} is merged on its own`);
    },

    async _requeueUnlistedMerges(team, seen) {
      await this._awaitBootLeads(team.lead ? [team.lead] : []);
      let tickets;
      try { tickets = ticketsStore.read(team.root, { strict: true }); } catch (e) {
        this._oweToBoard(team, null, 'requeue of its waiting merges', e, () => this._requeueUnlistedMerges(team, seen));
        return;
      }
      const own = this._ownRowFilter(team);
      const rows = tickets.filter((t) => own(t) && !this._mergeInWork(team, t.id));
      for (const t of rows.filter(candidateIsStale)) this._discardStaleCandidate(team, t.id);
      const waits = (t) => mergeIsWaiting(t) && !this._mergeInWork(team, t.id);
      for (const { id } of rows.filter(mergeIsWaiting)) {
        const key = `${team.root}\n${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await this._requeueOneWaiting(team, id, waits, []);
      }
    },

    _mergeInWork(team, id) {
      const key = `${team.root}\n${id}`;
      const trunks = this._mergeTrunkHeld instanceof Map ? [...this._mergeTrunkHeld.values()] : [];
      return this._mergesInHand().some((h) => h.team === team.name && h.ticketId === id && !h.recheck)
        || trunks.some((h) => h.waiting.has(key))
        || (this._mergeHostHeld instanceof Map && this._mergeHostHeld.has(key))
        || this._lockWaitsOf(team).some((w) => w.ticketId === id)
        || MERGE_OWED_STEPS.some((step) => this._boardOwed instanceof Map && this._boardOwed.has(this._boardOwedKey(team, id, step)));
    },

    _requeueOneWaiting(team, id, isWaiting, queued) {
      return this._requeueWaitingRow(team, id, isWaiting, queued)
        .catch((e) => this._oweToBoard(team, id, 'requeue of its waiting merge', e, () => this._requeueOneWaiting(team, id, isWaiting, queued)));
    },

    async _requeueWaitingRow(team, id, isWaiting, queued) {
      let t = this._ticketRow(team, id);
      if (!isWaiting(t)) return;
      const recorded = !!testedMergeOf(t) && (t.mergeWaiting === 'testing-candidate' || !!t.mergeCandidate.landedAt);
      if (recorded && t.mergeWaiting !== 'merging') { this._recoverMergeCandidate(team, id); return; }
      if (t.mergeWaiting === 'testing-candidate') {
        if (await this._candidateRunElsewhere(team, id)) return;
        await this._clearMergeBatch(team, id);
        t = this._ticketRow(team, id);
        if (isWaiting(t) && t.mergeWaiting === 'testing-candidate' && !testedMergeOf(t)) this._requeueMergeAtBoot(team, t, { queued });
        return;
      }
      const branch = t.worktree.branch;
      const target = await gitWorktree.mergeTargetFor(team, t).catch(() => null);
      let onTarget = false;
      if (target) {
        const m = await gitWorktree.isMerged(team.root, branch, target).catch(() => null);
        onTarget = !!(m && m.ok && m.merged);
      }
      const key = target ? await mergeHold.keyFor(team.root, target) : null;
      const record = key && key.ok ? await this._currentHold(key, team) : null;
      t = this._ticketRow(team, id);
      if (!isWaiting(t)) return;
      const entry = heldEntryOf(record, team, t.id);
      if (t.mergeWaiting !== 'merging' && !entry && testsBeforeMerge(team) && !t.staging) onTarget = false;
      if (t.mergeWaiting === 'merging' || (onTarget && (entry || t.mergeWaiting === 'queued'))) {
        if (entry && mergeHold.ownerLive(record)) {
          log.warn('ticket', `boot: ${t.id} is stamped merge waiting (${t.mergeWaiting}) and its merge hold on ${key.ref} belongs to Clodex process ${record.owner.pid} on ${record.owner.host || 'an unnamed host'} until ${isoTime(record.owner.deadline)} — left alone until then`);
          this._watchHeldTrunk(key, `${team.root}\n${t.id}`, {
            lead: team.lead, ticketId: t.id, since: record.since, told: true, live: false, tell: () => true, stay: (r, alive) => alive,
            run: () => this._onMergeChain({ team: team.name, ticketId: t.id, recheck: true }, `merge hold check for ${t.id}`, () => this._requeueOneWaiting(team, id, isWaiting, [])),
          });
        } else if (entry && t.mergeError === 'unverified') this._stampMergeWaiting(team, t.id, null);
        else if (entry && t.mergeRetry && holdAutoDue(record) && record.cause.code === 'restart') log.info('ticket', `boot: the merge of ${t.id} was waiting to ask the test runner again — its hold on ${key.ref} is verified again with that count`);
        else if (entry) this._escalateStaleMerge(team, t, { target, key, record, entry });
        else await this._escalateUnrecordedMerge(team, t, { branch, target, key, record });
        return;
      }
      if (onTarget) {
        this._stampMergeWaiting(team, t.id, null);
        log.info('ticket', `boot: ${t.id} is stamped merge waiting (${t.mergeWaiting}) but ${branch} is already on ${target} — not requeued, stamp cleared`);
        return;
      }
      this._requeueMergeAtBoot(team, t, { queued });
    },

    _requeueMergeAtBoot(team, t, { queued = [], note = null } = {}) {
      const landedOn = { verdict: t.verdict, mustFix: t.mustFix == null ? null : t.mustFix, mustFixHeader: !!t.mustFixHeader, reviewRound: Number(t.reviewRound) || 1, reworkRound: Number(t.reworkRound) || 0 };
      let verdictText = null;
      const round = Array.isArray(t.rounds) ? t.rounds.find((r) => r && Number(r.round) === landedOn.reviewRound) : null;
      if (round && round.verdictFile) {
        const dest = this._hostTicketDir(team, t);
        if (dest.ok) verdictText = ticketFiles.readText(dest, round.verdictFile);
      }
      const from = t.unreviewed ? 'unreviewed (staging)' : verdictText == null ? 'rebuilt from the record\'s verdict and mustFix' : `read from ${round.verdictFile}`;
      if (t.unreviewed) verdictText = UNREVIEWED_VERDICT;
      else if (verdictText == null) verdictText = `VERDICT: ${t.verdict}\n\nMUST-FIX\n${t.mustFix || '(none)'}\n`;
      log.info('ticket', note
        ? `requeued the auto-merge for ${t.id} (${team.name}) — ${note}; attempt 0, no rebuild used, verdict ${from}`
        : `boot: requeued the auto-merge for ${t.id} (${team.name}) — it was waiting (${t.mergeWaiting}) when the relaunch dropped its retry timer; attempt 0, the wait cap restarts now, verdict ${from}`);
      this._queueAutoMerge(team, t.id, landedOn, verdictText, { attempt: 0, since: this._mergeRetryNow() }, t.mergeUnsure);
      queued.push(t.id);
    },

    async _normaliseStaleHolds(teams) {
      const stale = [];
      const repos = new Set();
      for (const team of teams) {
        try {
          const common = await gitWorktree.commonDir(team.root);
          if (!common.ok || repos.has(common.dir)) continue;
          repos.add(common.dir);
          for (const { key, record } of mergeHold.list(common.dir)) {
            if (!key.ref) continue;
            const got = await this._normaliseDeadHold(key, record, mergeHold.ownerLive, teams);
            if (holdUntold(got.record) || holdAskerOwed(got.record) || holdAutoDue(got.record)) stale.push({ key, record: got.record });
          }
        } catch (e) {
          log.error('ticket', `boot: the merge holds of ${team.root} could not be checked: ${e && e.message ? e.message : String(e)}`);
        }
      }
      return stale;
    },

    async _normaliseDeadHold(key, record, live = mergeHold.ownerLive, bootTeams = null) {
      if (!record || record.unreadable || record.state === 'unverified' || live(record)) return { record, changed: false };
      const target = shortRef(key.ref);
      const first = record.merges[0] || {};
      const { pid, host, instance, trigger, by, forTicket } = record.owner || {};
      const gone = `Clodex process ${pid || '(unrecorded)'} on ${host || 'an unnamed host'} stopped or ran past its deadline`;
      let filled = {};
      let detail = `${gone} before it recorded a result for the post-merge suite${trigger ? ` (${trigger}, by ${by})` : ''}, so there is none`;
      if (!first.sha) {
        const at = await this._claimLanding(key, first.branch, first.tip);
        if (at.sha) filled = { sha: at.sha, headBefore: at.headBefore, mergedAt: at.at || record.since };
        detail = at.sha ? `${gone} after ${first.branch} was merged and before a post-merge suite reported a result`
          : at.on === false ? `${gone} after it claimed ${target} and before ${first.branch} was merged: ${first.branch} is not on ${target}`
            : at.on ? `${gone} after it claimed ${target}: ${first.branch} is on ${target}, but no merge of it stands there`
              : `${gone} after it claimed ${target}, and git could not tell whether ${first.branch || 'its branch'} was merged`;
      }
      const holder = bootTeams && first.sha ? this._heldTeam(first, bootTeams) : null;
      const retry = holder ? (this._loadTicket(holder, first.ticket) || {}).mergeRetry : null;
      if (retry) detail = `${gone} while it ${retry.asking ? 'ran the suite on' : 'waited to ask'} the test runner again (retry ${retry.attempts + 1} of ${retry.of})`;
      const waited = !!retry && !retry.asking;
      const now = Date.now();
      const cause = { code: waited ? 'restart' : 'crash', at: now, route: 'none, the process ended first', elapsedMs: Math.max(0, now - record.since), runnerMs: null, homeMs: null, detail, ...(waited ? {} : { untold: true }), ...(by && forTicket ? { asker: { by, trigger, ticket: forTicket } } : holdAskerKept(record, by)) };
      const upd = mergeHold.update(key, (r) => (r.state === record.state && r.since === record.since && !live(r) && (r.owner || {}).instance === instance
        ? { ...r, state: 'unverified', cause, merges: r.merges.map((m, i) => (i === 0 ? { ...m, ...filled } : m)) } : null));
      if (!upd.ok) {
        log.warn('ticket', `the dead merge hold on ${key.ref} could not be marked unverified: ${upd.error}`);
        return { record: mergeHold.read(key), changed: false };
      }
      const { tree } = record.preMerge || {};
      const rm = tree ? await gitWorktree.removeWorktree(tree, { repo: key.repo }).catch((e) => ({ ok: false, error: e.message })) : null;
      if (rm && !rm.ok) log.warn('ticket', `the pre-merge checkout ${tree} left by a stopped run could not be removed: ${rm.error}`);
      log.warn('ticket', `the merge hold on ${key.ref} in ${key.repo} was ${record.state} and its owner is gone — it is unverified now: ${detail}`);
      return { record: upd.record, changed: true };
    },

    async _currentHold(key, team, found = mergeHold.read(key)) {
      const { record } = await this._normaliseDeadHold(key, found);
      this._tellStaleAsker(key, [team]);
      if (holdUntold(record)) {
        for (const m of record.merges.filter(Boolean)) {
          const holder = this._heldTeam(m, [team]);
          if (holder) this._tellStaleHold(holder, key, m);
          else log.warn('ticket', `the unverified merge hold on ${key.ref} names ${m.ticket} of team ${m.team}, which this Clodex does not run — its lead was not told`);
        }
      }
      return record;
    },

    async _claimLanding(key, branch, reviewed = null) {
      const tip = reviewed || (branch ? await gitWorktree.revParse(key.repo, `refs/heads/${branch}`).catch(() => null) : null);
      if (!tip) return { sha: null, on: null };
      const found = await this._standingMerge({ root: key.repo }, tip, key.ref);
      if (found) return { sha: found.sha, at: found.at, headBefore: await gitWorktree.revParse(key.repo, `${found.sha}^1`).catch(() => null), on: true };
      const off = await gitWorktree.git(key.repo, ['rev-list', '--count', tip, `^${key.ref}`]).catch(() => null);
      return { sha: null, on: off && off.ok ? off.stdout.trim() === '0' : null };
    },

    _heldTeam(entry, near = []) {
      const fits = (t) => !!t && !!entry && t.name === entry.team && t.root === entry.teamRoot;
      const known = near.find(fits);
      if (known) return known;
      let team = null;
      try { team = entry && entry.team && typeof loadManifest === 'function' ? loadManifest(entry.team) : null; } catch { team = null; }
      return fits(team) ? team : null;
    },

    _tellStaleHold(team, key, entry, again = false) {
      const record = mergeHold.read(key);
      if (!record || record.unreadable || record.state !== 'unverified' || !record.cause) return;
      const target = shortRef(key.ref);
      let row;
      try { row = this._ticketRow(team, entry.ticket); } catch (e) {
        this._oweToBoard(team, entry.ticket, `notice of its merge hold on ${target}`, e, () => {
          const now = mergeHold.read(key);
          if (holdUntold(now) && now.since === record.since) this._tellStaleHold(team, key, entry, again);
        });
        return;
      }
      const told = () => mergeHold.update(key, (r) => {
        if (!holdUntold(r) || r.since !== record.since) return null;
        const { untold, ...cause } = r.cause;
        return { ...r, cause };
      });
      if (!entry.sha && mergeIsWaiting(row)) { told(); return; }
      if (entry.sha && row && row.state === 'done' && !row.closedOut) {
        this._escalateStaleMerge(team, row, { target, key, record, entry, again });
        told();
        return;
      }
      const tag = `[ticket ${entry.ticket} MERGE HOLD]`;
      const r = this._gatedDeliver(team.lead, 'ticket-loop',
        `${tag} merges onto ${target} are held for ${entry.ticket}: ${record.cause.detail}. The ticket itself is ${row ? row.state : 'not on the board'} and was left as it is. ${again ? holdAutoLine(target) : ''}${holdWayOut({ ticketId: entry.ticket, record, target, live: false })}`, true, tag);
      if (r && (r.queued || r.parked)) told();
      else log.error('ticket', `the merge hold on ${key.ref} is unverified but ${team.lead} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
    },

    _tellStaleAsker(key, near = [], again = false, gone = false) {
      const record = mergeHold.read(key);
      const asker = holdAskerOwed(record);
      if (!asker) return;
      const target = shortRef(key.ref);
      const holders = record.merges.map((m) => ({ team: this._heldTeam(m, near), ticket: m && m.ticket })).filter((h) => h.team);
      if (!holders.some((h) => h.team.lead === asker.by)) {
        const instead = gone && holders[0] && holders[0].team.lead ? holders[0] : null;
        const [to, who, ticketId] = instead ? [instead.team.lead, `${asker.by} (not running now)`, instead.ticket] : [asker.by, 'you', asker.ticket];
        const tag = `[ticket ${ticketId} MERGE HOLD]`;
        const r = this._gatedDeliver(to, 'ticket-loop',
          `${tag} the suite run ${who} asked for on ${target} did not end its hold: ${record.cause.detail}. ${again ? holdAutoLine(target, instead ? '' : ` to the lead of ${record.merges[0].ticket}`) : ''}${holdWayOut({ ticketId, record, target, live: false })}`, true, tag);
        if (!(r && (r.queued || r.parked))) {
          log.error('ticket', `the verify of ${key.ref} was cut short but ${instead ? `${to}, the lead (${asker.by}, who asked for it, is not running),` : `${to}, who asked for it,`} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
          return;
        }
      }
      mergeHold.update(key, (r) => {
        if (!holdAskerOwed(r) || r.since !== record.since) return null;
        const { asker: owed, ...cause } = r.cause;
        return { ...r, cause };
      });
    },

    _escalateStaleMerge(team, t, { target, key, record, entry, again = false }) {
      const branch = entry.branch || t.worktree.branch;
      const sha = entry.sha || t.mergeWaitingSha || null;
      const shown = sha ? sha12(sha) : 'a commit git could not name';
      const site = entry.site || team.root;
      const { undo, verbs } = holdRecoveryParts({ ticketId: t.id, target, site, sha });
      log.warn('ticket', `${t.id}: its merge ${shown} is on ${target} with no result — escalated as unverified, not requeued`);
      this._stampMergeHold(team, t.id, { ref: key.ref, sha, cause: record.cause.code, since: record.since });
      this._stampMergeError(team, t.id, 'unverified');
      this._stampMergeWaiting(team, t.id, null);
      this._escalateTicket(team, t.id, 'merge: unverified',
        `the post-merge suite for merge ${shown} of ${branch} on ${target} did not decide: ${record.cause.detail}`,
        `merged ${branch} as ${shown}. ${again ? 'Nothing' : 'Nothing was run again, nothing'} was reverted and no result is claimed. Merges onto ${target} are held for every team on this repository until it is verified.`,
        { recovery: `${again ? holdAutoLine(target) : ''}${verbs}${sha ? ` To undo the merge instead: ${undo}, then verify or unhold.` : ''}` });
    },

    async _escalateUnrecordedMerge(team, t, { branch, target, key, record }) {
      let sha = t.mergeWaitingSha || null;
      if (!sha && target) {
        const mb = await gitWorktree.mergeBase(team.root, target, branch).catch(() => null);
        sha = mb && mb.ok ? mb.sha : null;
      }
      const onWhat = target || 'the merge target';
      const shown = sha || '<the merge commit>';
      let site = team.root;
      if (t.staging && target) {
        const targetPath = await this._stagingTreeTarget(team, target);
        const s = await teamStaging.stagingSite({ gitWorktree, root: team.root, branch: target, targetPath }).catch(() => null);
        site = s && s.ok ? s.dir : targetPath;
      }
      const torn = record && record.unreadable ? ` ${onWhat} is held by a record that cannot be read, so later merges onto it wait: once that is done, [agent:task unhold ${t.id}] <reason> ends the hold.` : '';
      log.warn('ticket', `boot: ${t.id} was stamped merge waiting (${t.mergeWaiting}), its merge ${shown} reached ${onWhat} and no merge hold names it — escalated, not requeued`);
      this._stampMergeError(team, t.id, 'unexpected');
      this._stampMergeWaiting(team, t.id, null);
      this._escalateTicket(team, t.id, 'merge: unexpected',
        `the app relaunched while the auto-merge of ${branch} was ${t.mergeWaiting === 'merging' ? 'running its post-merge suite' : 'queued'}, and ${branch} is on ${onWhat} as ${shown} — no result of its post-merge suite is on record, so that merge is UNVERIFIED`,
        `nothing was re-run and nothing was reverted. Run the suite in ${site}; if it is red, \`git -C ${site} revert -m 1 ${shown}\` undoes the merge.${torn}`);
    },

    _parkHeldMerge(team, ticketId, { key, record, branch, landedOn, verdictText, unsure }) {
      this._stampMergeRetry(team, { id: ticketId }, null);
      const row = this._loadTicket(team, ticketId) || {};
      const was = (row.mergeWaitingHold || {}).parked || row.mergeWaitingHold;
      const m = (record.unreadable ? null : record.merges[0]) || {};
      const hold = { ref: key.ref, ticket: m.ticket || null, team: m.team || null, since: record.since || null };
      const live = mergeHold.ownerLive(record);
      const told = !!was && !was.untold && was.ref === hold.ref && was.since === hold.since && !(was.live && !live);
      const stamp = (untold, alive) => this._stampMergeWaiting(team, ticketId, 'trunk-held', null, { ...hold, ...(alive ? { live: true } : {}), ...(untold ? { untold: true } : {}) }, unsure);
      stamp(!told, live);
      const tell = (now, alive) => {
        if ((this._loadTicket(team, ticketId) || {}).mergeWaiting !== 'trunk-held') return true;
        const sent = this._tellMergeWaiting(team, ticketId, { key, record: now, branch, live: alive });
        if (sent) stamp(false, alive);
        return sent;
      };
      log.info('ticket', `auto-merge for ${ticketId} waits: ${shortRef(key.ref)} is held: ${mergeHoldLine(record, Date.now())}`);
      this._watchHeldTrunk(key, `${team.root}\n${ticketId}`, {
        lead: team.lead, ticketId, since: record.since, live, tell, told: told || tell(record, live),
        stay: (r, alive) => alive || r.unreadable || r.state === 'unverified',
        run: () => this._queueAutoMerge(team, ticketId, landedOn, verdictText, null, unsure),
      });
    },

    _tellMergeWaiting(team, ticketId, { key, record, branch, live }) {
      const target = shortRef(key.ref);
      const m = (record.unreadable ? null : record.merges[0]) || {};
      const holder = this._heldTeam(m, [team]);
      const tag = `[ticket ${ticketId} MERGE WAITING]`;
      const cause = !m.sha && record.cause ? ` ${record.cause.detail}.` : '';
      const lead = holder && holder.lead && holder.lead !== team.lead ? ` The lead of team ${holder.name} is ${holder.lead}.` : '';
      const body = `${tag} ${target} is held, so ${branch} was not merged yet: ${mergeHoldLine(record, Date.now())}.${cause}${lead} `
        + `It merges by itself when the hold ends; there is nothing to send again. ${holdWayOut({ ticketId, record, target, live })}`;
      const r = this._gatedDeliver(team.lead, 'ticket-loop', body, false, tag);
      const sent = !!(r && (r.queued || r.parked));
      if (!sent) log.warn('ticket', `ticket ${ticketId} waits behind a merge hold but ${team.lead} was not told (${(r && (r.error || r.held)) || 'unknown delivery failure'}) — sent again at the next check`);
      return sent;
    },

    _watchHeldTrunk(key, id, waiter) {
      if (!(this._mergeTrunkHeld instanceof Map)) this._mergeTrunkHeld = new Map();
      const held = this._mergeTrunkHeld.get(key.file);
      if (held) { held.waiting.set(id, waiter); return; }
      const made = { key, waiting: new Map([[id, waiter]]) };
      this._mergeTrunkHeld.set(key.file, made);
      this._scheduleMergeRetry(() => this._checkHeldTrunk(made), MERGE_RETRY_DELAY_MS);
    },

    _checkHeldTrunk(held) {
      const { file } = held.key;
      if (this._mergeTrunkHeld.get(file) !== held) return;
      const record = mergeHold.read(held.key);
      const live = !!record && mergeHold.ownerLive(record);
      for (const [id, w] of [...held.waiting]) {
        try {
          if (record && record.since === w.since && w.stay(record, live)) {
            if (!w.told || (w.live && !live)) {
              w.told = false;
              w.live = live;
              w.told = w.tell(record, live);
            }
            continue;
          }
          held.waiting.delete(id);
          w.run();
        } catch (e) {
          log.error('ticket', `the check of the merge waiting behind ${held.key.ref} (${w.ticketId}) threw: ${e && e.message ? e.message : String(e)}`);
        }
      }
      if (held.waiting.size) this._scheduleMergeRetry(() => this._checkHeldTrunk(held), MERGE_RETRY_DELAY_MS);
      else this._mergeTrunkHeld.delete(file);
    },

    _takeHeldMerges(file) {
      const held = this._mergeTrunkHeld instanceof Map ? this._mergeTrunkHeld.get(file) : null;
      if (!held) return [];
      this._mergeTrunkHeld.delete(file);
      return [...held.waiting.values()];
    },

    _wakeHeldMerges(file) {
      for (const w of this._takeHeldMerges(file)) w.run();
    },

    _heldWaiters(file) {
      const held = this._mergeTrunkHeld instanceof Map ? this._mergeTrunkHeld.get(file) : null;
      return held ? [...held.waiting.values()].map(({ lead, ticketId }) => ({ lead, ticketId })) : [];
    },

    _holdRunning(key, record) {
      if (!record || record.unreadable || record.state === 'unverified') return false;
      return mergeHold.mine(record) ? !!(this._holdBusy && this._holdBusy.has(key.file)) : mergeHold.ownerLive(record);
    },

    _markHoldBusy(file, on) {
      if (!(this._holdBusy instanceof Set)) this._holdBusy = new Set();
      if (on) this._holdBusy.add(file);
      else this._holdBusy.delete(file);
    },

    async _heldTrunkOf(team, ticket) {
      const target = await gitWorktree.mergeTargetFor(team, ticket).catch(() => null);
      if (!target) return { target: null, key: null, record: null, entry: null, error: `the merge target of ${ticket.id} is unknown, so its merge hold could not be read` };
      const key = await mergeHold.keyFor(team.root, target);
      if (!key.ok) return { target, key: null, record: null, entry: null, error: `git could not name the repository of ${team.root}, so the merge hold on ${target} could not be read: ${key.error}` };
      const record = mergeHold.read(key);
      const entry = heldEntryOf(record, team, ticket.id);
      const named = !!record && (!!record.unreadable || !!entry || ticket.mergeWaiting === 'trunk-held');
      return {
        target, key, record, entry,
        error: record && !named ? `${target} is held: ${mergeHoldLine(record, Date.now())}, and ${ticket.id} is neither named by that hold nor waiting behind it` : null,
      };
    },

    async _taskVerifyLanded(session, team, ticket, { home, reason, refusal }, reply, ack) {
      const { id } = ticket;
      const h = await this._heldTrunkOf(team, ticket);
      if (!h.record) { reply(`${refusal}${h.error ? `; ${h.error}` : `; ${h.target} is not held, so there is no landed merge to verify either`}`); return; }
      if (h.error) { reply(`error: ${h.error}; nothing was started`); return; }
      const unhold = `[agent:task unhold ${id}] <reason>`;
      if (h.record.unreadable) {
        reply(`error: the merge hold on ${h.target} cannot be read (${h.record.error}), so there is no merge to verify; it counts as held until ${unhold} ends it. Nothing was started`);
        return;
      }
      if (h.record.state !== 'unverified' && mergeHold.elsewhere(h.record)) {
        reply(`error: the merge hold on ${h.target} belongs to ${holdOwnerOf(h.record)}, and a verify here cannot end it; ${unhold} can, after ${isoTime(h.record.owner.deadline)}. Nothing was started`);
        return;
      }
      if (this._holdRunning(h.key, h.record)) {
        reply(`error: ${h.target} is already being verified (${holdRunLine(h.record)}); nothing was started`);
        return;
      }
      await this._reverifyHold(h.key, {
        trigger: home ? 'verify-home' : 'verify', by: session.name, forceHome: !!home, reason: reason || null, asked: { team, ticket }, say: reply, ack,
      });
    },

    async _reverifyHold(key, { trigger, by = 'ticket-loop', forceHome = false, reason = null, asked = null, say = null, ack = null }) {
      const target = shortRef(key.ref);
      const refuse = (why) => {
        if (say) say(`error: ${why}; nothing was started`);
        else log.warn('ticket', `the re-verify (${trigger}) of ${key.ref} was not started: ${why}`);
      };
      if (deps.hostHold && deps.hostHold.active()) { refuse(HOLD_VERIFY_RESTART); return; }
      if (!(this._holdVerifyQueued instanceof Set)) this._holdVerifyQueued = new Set();
      if (this._holdVerifyQueued.has(key.file)) { refuse(`a verify of ${target} is already waiting its turn`); return; }
      const standing = mergeHold.read(key);
      const first = (standing && !standing.unreadable && standing.merges[0]) || {};
      const chained = { ...(asked ? { team: asked.team.name, ticketId: asked.ticket.id } : { team: first.team || null, ticketId: first.ticket || null }), verify: true };
      this._holdVerifyQueued.add(key.file);
      const started = asked ? this._noteChainAsk(asked.team, { kind: 'verify', by, ticket: asked.ticket.id, target, home: !!forceHome }) : () => {};
      if (this._mergePending && ack) ack(`ticket ${chained.ticketId}: the verify of ${target} starts after the ${this._mergePending} merge or verify run(s) before it`);
      await this._onMergeChain(chained, `verify of the merge hold on ${key.ref}`, async (seat) => {
        this._holdVerifyQueued.delete(key.file);
        try {
          await this._runHoldVerify(key, { target, trigger, by, forceHome, reason, asked, refuse, ack, seat, started });
        } finally {
          started();
        }
      });
    },

    _noteChainAsk(team, ask) {
      const id = require('crypto').randomUUID();
      const asks = this._readChainAsks(team);
      this._writeChainAsks(team, [...asks, { ...ask, id, at: Date.now(), owner: mergeHold.owner(CHAIN_ASK_OWNER_MS) }].slice(-CHAIN_ASKS_KEPT));
      return () => this._dropChainAsk(team, id);
    },

    _dropChainAsk(team, id) {
      const asks = this._readChainAsks(team);
      if (asks.some((a) => a.id === id)) this._writeChainAsks(team, asks.filter((a) => a.id !== id));
    },

    _chainAsksPath(team) {
      return path.join(teamsDir, team.name, CHAIN_ASKS_FILE);
    },

    _readChainAsks(team) {
      try {
        const file = this._chainAsksPath(team);
        if (this._chainAsksUnread && this._chainAsksUnread.has(file)) return [];
        const say = (line) => log.error('ticket', line.split(path.dirname(file) + path.sep).join(''));
        const r = createStoreJson({ fs, log: { warn: say, error: say } }).readStoreJson(file, Array.isArray);
        if (r.state === 'unreadable') (this._chainAsksUnread || (this._chainAsksUnread = new Set())).add(file);
        return (r.state === 'ok' ? r.value : []).filter((a) => a && a.id && a.owner && typeof a.by === 'string' && (a.kind === 'check' ? a.branch : a.kind === 'verify' && a.ticket && a.target));
      } catch { return []; }
    },

    _writeChainAsks(team, asks) {
      try {
        const file = this._chainAsksPath(team);
        if (this._chainAsksUnread && this._chainAsksUnread.has(file)) return;
        ensureDir(path.dirname(file));
        atomicWriteFileSync(file, `${JSON.stringify(asks, null, 2)}\n`);
      } catch (e) {
        log.error('ticket', `the queued verify and check requests of ${team.name} were not written, so a restart drops them untold: ${e.code || e.message}`);
      }
    },

    async _tellDroppedAsk(team, ask, due) {
      await this._awaitBootLeads([ask.by]);
      const seat = this.sessions.get(ask.by);
      const gone = ask.by !== team.lead && !(seat && seat.agentType);
      const to = gone ? team.lead : ask.by;
      const who = gone ? `${ask.by} (not running now)` : 'you';
      const r = ask.kind === 'check'
        ? this._gatedDeliver(to, 'ticket-loop', `[staging check] ${ask.branch}: the check ${who} asked for at ${isoTime(ask.at)} was queued or running when the app stopped, and has no result. [agent:team staging check] asks for it again.`, true, '[staging check]')
        : await this._tellDroppedVerify(team, ask, due, { to, who });
      if (r && (r.queued || r.parked)) this._dropChainAsk(team, ask.id);
      else log.error('ticket', `the ${ask.kind === 'check' ? `staging check of ${ask.branch}` : `verify of ${ask.target}`} was dropped by a restart and ${gone ? `${to}, the lead (${ask.by}, who asked for it, is not running),` : `${to}, who asked for it,`} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
    },

    async _tellDroppedVerify(team, { ticket, target, home, at }, due, { to, who }) {
      const key = await mergeHold.keyFor(team.root, target);
      const record = key.ok ? mergeHold.read(key) : null;
      const again = !!record && (record.state === 'verifying' || (holdAutoDue(record) && !record.cause.refusalTold)) && due.some((k) => k.file === key.file);
      const next = key.ok && !record ? `${target} is not held any more, so there is nothing to verify.`
        : `${again ? holdAutoLine(target) : ''}[agent:task verify ${ticket}${home ? ' home] <reason>' : ']'} asks for it again.`;
      const tag = `[ticket ${ticket} MERGE HOLD]`;
      return this._gatedDeliver(to, 'ticket-loop', `${tag} the verify of ${target} ${who} asked for at ${isoTime(at)} had not started when the app stopped, so it was dropped and nothing was run. ${next}`, true, tag);
    },

    async _runHoldVerify(key, { target, trigger, by, forceHome, reason, asked, refuse, ack, seat, started }) {
      if (deps.hostHold && deps.hostHold.active()) { refuse(HOLD_VERIFY_RESTART); return; }
      const running = (r) => this._holdRunning(key, r);
      const { record } = await this._normaliseDeadHold(key, mergeHold.read(key), running);
      if (!record) { refuse(`${target} is not held any more`); return; }
      if (record.unreadable) { refuse(`the merge hold on ${target} cannot be read (${record.error})`); return; }
      if (record.state !== 'unverified') { refuse(`${target} is already being verified (${holdRunLine(record)})`); return; }
      const m = record.merges[0] || {};
      const holder = this._heldTeam(m, asked ? [asked.team] : []);
      const team = holder || (asked && asked.team);
      if (!team) { refuse(`team ${m.team}, which the hold on ${target} names, is not run by this Clodex`); return; }
      const row = holder ? this._loadTicket(holder, m.ticket) : null;
      const ticket = holder ? row || { id: m.ticket } : asked.ticket;
      const own = !!holder && await this._leftUnverified(holder, row, m);
      const site = m.site || team.root;
      const tip = await gitWorktree.revParse(team.root, key.ref).catch(() => null);
      const cur = await gitWorktree.currentBranch(site).catch((e) => ({ ok: false, error: e.message }));
      const dirty = await gitWorktree.isDirty(site).catch((e) => ({ ok: false, error: e.message }));
      const off = !tip ? `git could not name the tip of ${target}`
        : !cur.ok ? `git could not say which branch ${site} is on (${cur.error})`
          : cur.branch !== target || cur.head !== tip ? `${site} is on ${cur.branch || 'no branch'} at ${sha12(cur.head)}, not on ${target} at ${sha12(tip)}`
            : !dirty.ok ? `git could not report the state of ${site} (${dirty.error})`
              : dirty.dirty ? `${site} has uncommitted changes, so no result there could be tied to ${sha12(tip)}` : null;
      if (off) { refuse(off); return; }
      const { homeMs, totalMs } = this._postMergeCeilings(team);
      const upd = mergeHold.update(key, (r) => (r.state === 'unverified' && r.since === record.since
        ? { ...r, state: 'verifying', ...(trigger === 'boot' && r.cause && r.cause.code === 'crash' ? { auto: { ...r.auto, crash: ((r.auto || {}).crash || 0) + 1 } } : {}), owner: { ...mergeHold.owner(forceHome ? homeMs : totalMs), startedAt: Date.now(), trigger, by, ...(asked ? { forTicket: asked.ticket.id } : {}) } } : null));
      if (!upd.ok) { refuse(`the merge hold on ${target} could not be taken for a run (${upd.error})`); return; }
      started();
      this._pushTicketSteps(team.root);
      this._markHoldBusy(key.file, true);
      try {
        log.info('ticket', `the merge hold on ${key.ref} is verified again at ${tip} (${trigger}, by ${by})${reason ? `: ${oneLineOf(reason)}` : ''}`);
        if (ack) {
          const routed = !forceHome && team.testRunner && team.testRunner.peer && team.testRunner.gate === 'on';
          ack(`ticket ${asked ? asked.ticket.id : ticket.id}: re-running the post-merge suite on ${target} at ${sha12(tip)} (${routed ? 'routed' : 'on this host'}); nothing is merged again. The hold stays until it passes.`);
        }
        const ownBase = m.sha ? await gitWorktree.mergeBase(team.root, `${m.sha}^1`, `${m.sha}^2`).catch(() => null) : null;
        await this._verifyLandedMerge({
          team, ticket, key, merge: m, target, site, trigger, by, reason, forceHome, expect: tip, landedOn: { reviewRound: m.reviewRound }, ownBase, hold: upd.record, own, asked, seat,
        });
      } finally {
        this._markHoldBusy(key.file, false);
      }
    },

    async _leftUnverified(team, row, m) {
      if (!m.sha || !row || row.state !== 'done' || row.closedOut) return false;
      if (row.mergeError === 'unverified') return true;
      if (!mergeIsWaiting(row) || (Number(row.reviewRound) || 1) !== (Number(m.reviewRound) || 1)) return false;
      const tip = await gitWorktree.revParse(team.root, row.worktree.branch).catch(() => null);
      return !!tip && tip === await this._mergedTipOf(team, m);
    },

    async _mergedTipOf(team, m) {
      return m.tip || gitWorktree.revParse(team.root, `${m.sha}^2`).catch(() => null);
    },

    async _mergeFate(team, m, target) {
      const standing = await this._standingMerge(team, await this._mergedTipOf(team, m), target);
      if (standing) return { standing: standing.sha, revertedBy: null, gone: false };
      const rev = await gitWorktree.git(team.root, ['log', '-1', '--format=%H', `--grep=This reverts commit ${m.sha}`, target, `^${m.sha}`]).catch(() => null);
      const revertedBy = (rev && rev.ok && rev.stdout.trim()) || null;
      const on = await gitWorktree.isMerged(team.root, m.sha, target).catch(() => null);
      return { standing: null, revertedBy, gone: !!revertedBy || !!(on && on.ok && !on.merged) };
    },

    async _settleHold({ key, merges, target, near, ended, actor = null }, { suite = null, slowOwned = [], held = null, note = null, waiting = [] } = {}) {
      const said = [];
      const told = new Set(actor ? [actor] : []);
      const others = new Set(waiting.map((w) => w.lead));
      for (const m of merges.filter((x) => x && x.sha)) {
        try {
          const team = this._heldTeam(m, near);
          if (!team) {
            log.warn('ticket', `the hold on ${key.ref} ended and it named ${m.ticket} of team ${m.team}, which this Clodex does not run — its lead closes it with task accept`);
            said.push(`${m.ticket} of team ${m.team} is not run here`);
            continue;
          }
          const row = this._ticketRow(team, m.ticket);
          if (!(await this._leftUnverified(team, row, m))) {
            if (row && row.mergeError === 'unverified') this._stampMergeError(team, m.ticket, null);
            log.info('ticket', `the hold on ${key.ref} ended; ${m.ticket} is ${row ? row.state : 'not on the board'} and was left as it is`);
            said.push(`${m.ticket} left as it is (${row ? row.state : 'not on the board'})`);
            others.add(team.lead);
            continue;
          }
          said.push(await this._settleHeldMerge({ key, team, row, merge: m, target, ended }, { suite, slowOwned, held, note }));
          told.add(team.lead);
        } catch (e) {
          log.error('ticket', `the hold on ${key.ref} ended but ${m.ticket} was not settled: ${e && e.message ? e.message : String(e)}`);
          said.push(`${m.ticket} could not be settled (${e && e.message ? e.message : String(e)})`);
        }
      }
      const how = ended.how === 'override' ? `ended by ${ended.by} at ${sha12(ended.tip)}: "${oneLineOf(ended.reason)}"` : `green at ${sha12(ended.tip)}`;
      for (const lead of others) {
        if (!lead || told.has(lead)) continue;
        const r = this._gatedDeliver(lead, 'ticket-loop', `[merge hold] ${held || `${target} is no longer held: ${how}. Waiting merges start now.`}`, false, '[merge hold]');
        if (!(r && (r.queued || r.parked))) log.warn('ticket', `the end of the hold on ${key.ref} did not reach ${lead} (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
      }
      return said;
    },

    async _settleHeldMerge({ key, team, row, merge, target, ended }, { suite, slowOwned, held, note }) {
      const { id } = row;
      const fate = await this._mergeFate(team, merge, target);
      this._stampMergeWaiting(team, id, null);
      if (fate.standing) {
        const line = ended.how === 'override'
          ? `NOT verified: ${ended.by} ended the hold at ${sha12(ended.tip)} — "${oneLineOf(ended.reason)}".`
          : `Verified by a re-run on ${target} at ${sha12(ended.tip)}, ${Math.max(0, Math.round((Date.now() - (merge.mergedAt || Date.now())) / 60000))} min after the merge.`;
        await this._settleLandedMerge(
          { team, ticket: row, key, merge, target, landedOn: { reviewRound: merge.reviewRound }, mergeStartedAt: merge.mergedAt, overridden: ended.how === 'override' },
          { suite, slowOwned, held: [line, note, held].filter(Boolean).join(' ') },
        );
        const after = this._loadTicket(team, id);
        return `${id} ${after && after.closedOut ? 'closed out' : 'not closed out, its MERGED notice says what is owed'}`;
      }
      const tag = `[ticket ${id}]`;
      const back = `[agent:task reject ${id}] <must-fixes> sends it back`;
      if (fate.gone) this._stampMergeError(team, id, 'reverted');
      const body = fate.gone
        ? `${tag} the hold on ${target} ended, and its merge ${sha12(merge.sha)} no longer stands there${fate.revertedBy ? ` (reverted by ${sha12(fate.revertedBy)})` : ''}. The ticket was not closed out and the branch is untouched: ${back}`
          + `${fate.revertedBy ? `; to land it after all, revert ${sha12(fate.revertedBy)} on ${target}` : `, or merge it again by hand`}, then [agent:task accept ${id}].`
        : `${tag} the hold on ${target} ended, but git could not show whether its merge ${sha12(merge.sha)} still stands there. The ticket was not closed out and the branch is untouched: check ${target}, then [agent:task accept ${id}], or ${back}.`;
      const r = this._gatedDeliver(team.lead, 'ticket-loop', held ? `${body} ${held}` : body, false, tag);
      if (!(r && (r.queued || r.parked))) log.error('ticket', `${id}: its merge ${merge.sha} was not found standing on ${target} but ${team.lead} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
      return `${id} ${fate.gone ? 'not standing' : 'not shown to stand'}, not closed out`;
    },

    _tellHoldRun(ctx, text) {
      const { asked, team, own, merge } = ctx;
      const to = new Map();
      if (own === false && this._heldTeam(merge, [team])) to.set(team.lead, merge.ticket);
      if (asked && (own === false || asked.team.lead !== team.lead)) to.set(asked.team.lead, asked.ticket.id);
      for (const [lead, id] of to) {
        const tag = `[ticket ${id} MERGE HOLD]`;
        const r = this._gatedDeliver(lead, 'ticket-loop', `${tag} ${defuseSenderLines(text(id))}`, true, tag);
        if (!(r && (r.queued || r.parked))) log.error('ticket', `the result of the verify of ${ctx.key.ref} did not reach ${lead} (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
      }
    },

    // Two seams, not one: a test usually replaces only the clock or only the delay.
    _mergeRetryNow() { return Date.now(); },

    // unref'd so a pending retry never keeps the process, or a test file, alive.
    _scheduleMergeRetry(fn, ms) {
      const t = setTimeout(fn, ms);
      if (t && t.unref) t.unref();
      return t;
    },

    _lockWaitsOf(team) {
      if (!(this._mergeLockWaits instanceof Map)) this._mergeLockWaits = new Map();
      let list = this._mergeLockWaits.get(team.root);
      if (!list) { list = []; this._mergeLockWaits.set(team.root, list); }
      return list;
    },

    _deferMergeForLock(wait) {
      this._lockWaitsOf(wait.team).push(wait);
      this._scheduleMergeRetry(() => this._requeueLockWait(wait), MERGE_RETRY_DELAY_MS);
    },

    _requeueLockWait(wait) {
      const list = this._lockWaitsOf(wait.team);
      const i = list.indexOf(wait);
      if (i < 0) return false;
      list.splice(i, 1);
      const heldMs = (wait.retry.heldMs || 0) + Math.max(0, this._mergeRetryNow() - wait.deferredAt);
      try { this._queueAutoMerge(wait.team, wait.ticketId, wait.landedOn, wait.verdictText, { ...wait.retry, heldMs }, wait.unsure); }
      catch (e) { log.error('ticket', `auto-merge retry for ${wait.ticketId} failed to requeue: ${e && e.message ? e.message : String(e)}`); }
      return true;
    },

    _requeueLockWaits(team, ticketId) {
      const waits = this._lockWaitsOf(team).slice().sort((a, b) => a.firstSince - b.firstSince);
      if (!waits.length) return 0;
      log.info('ticket', `auto-merge for ${ticketId} found ${team.root}'s lock free: ${waits.length} merge(s) deferred behind it requeued, oldest first (${waits.map((w) => w.ticketId).join(', ')})`);
      for (const w of waits) this._requeueLockWait(w);
      return waits.length;
    },

    _suiteLockHolder(team) {
      let pid = null;
      try {
        pid = Number(fs.readFileSync(path.join(team.root, '.test-digest.lock', 'pid'), 'utf8').trim()) || null;
      } catch { return null; }
      if (!pid || !isAlive(pid)) return null;
      let tree = null;
      try { tree = fs.readFileSync(path.join(team.root, '.test-digest.lock', 'tree'), 'utf8').trim() || null; } catch {}
      return { pid, tree };
    },

    _writeMergeMarker(team, ticketId, at) {
      const file = path.join(team.root, SUITE_MERGE_MARKER);
      const tmp = `${file}.tmp-${process.pid}`;
      try {
        fs.writeFileSync(tmp, `${JSON.stringify({ ticket: ticketId, at })}\n`);
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        log.error('ticket', `merge-waiting marker for ${ticketId} could not be written: ${e.message}`);
      }
    },

    _clearMergeMarker(team, ticketId) {
      const file = path.join(team.root, SUITE_MERGE_MARKER);
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')).ticket; } catch { return; }
      if (owner !== ticketId) return;
      try { fs.rmSync(file, { force: true }); } catch {}
    },

    _stampMergeError(team, ticketId, step) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!step) { if (!('mergeError' in rec) && !('escalationUndelivered' in rec)) return; delete rec.mergeError; }
        else {
          rec.mergeError = step;
          recordEvent(rec, { kind: 'merge-failed', by: 'ticket-loop', step });
        }
        if (step !== 'unverified') delete rec.mergeHold;
        delete rec.escalationUndelivered;
        rec.lastActivityAt = Date.now();
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `merge error stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampMergeHold(team, ticketId, hold) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (hold) rec.mergeHold = hold;
        else delete rec.mergeHold;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `merge hold stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    // Kept apart from mergeError, which reads as needs a human; a ticket waiting its turn needs none.
    _stampMergeWaiting(team, ticketId, why, sha = null, hold = null, unsure = null) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!why) {
          if (!['mergeWaiting', 'mergeWaitingSha', 'mergeWaitingHome', 'mergeWaitingHold', 'mergeUnsure'].some((k) => k in rec)) return;
          delete rec.mergeUnsure;
          delete rec.mergeWaiting;
          delete rec.mergeWaitingSha;
        } else {
          rec.mergeWaiting = why;
          if (sha) rec.mergeWaitingSha = sha;
          else delete rec.mergeWaitingSha;
        }
        delete rec.mergeWaitingHome;
        if (hold) rec.mergeWaitingHold = hold;
        else delete rec.mergeWaitingHold;
        if (unsure) rec.mergeUnsure = unsure;
        rec.lastActivityAt = Date.now();
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `merge waiting stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampMergeCandidate(team, ticketId, change) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return false;
        if (change) rec.mergeCandidate = change;
        else if (!('mergeCandidate' in rec)) return true;
        else delete rec.mergeCandidate;
        ticketsStore.save(team.root, tickets);
        return true;
      } catch (e) {
        log.error('ticket', `merge candidate stamp for ${ticketId} failed: ${e.message}`);
        return false;
      }
    },

    _mergeStillOwed(team, ticketId, landedOn) {
      try { return !this._mergeAbandonedWhy(team, ticketId, landedOn); } catch (e) {
        if (!e.boardUnread) throw e;
        return true;
      }
    },

    _mergeAbandonedWhy(team, ticketId, landedOn) {
      return this._acceptAbandonedWhy(this._ticketRow(team, ticketId), landedOn);
    },

    _acceptAbandonedWhy(now, landedOn) {
      if (!now) return 'gone';
      if (now.state !== 'done') return `${now.state}, not done`;
      if (this._verdictRejectedSince(now, landedOn)) return `back from a rejection of this ACCEPT (rework round ${now.reworkRound})`;
      if (now.closedOut) return 'still done but ACCEPTED and closed out';
      return null;
    },

    _mergeMessage(ticket, branch, rounds) {
      return [
        `Merge ${ticket.id}: ${ticketTitle(ticket.spec)}`,
        '',
        `Branch: ${branch}`,
        ...(ticket.unreviewed ? ['Unreviewed staging merge: own-scope tests only.'] : [`Review rounds: ${rounds}`, `Verdict: ACCEPT (auto-merged by the ticket loop)`]),
        '',
      ].join('\n');
    },

    async _mergeReady(team, ticket, landedOn, verdictText) {
      const no = (step, evidence, tried) => ({ ok: false, step, evidence, tried });
      const { branch, baseSha } = ticket.worktree || {};
      // Read must-fixes from the verdict text, not landedOn.mustFix: the gate deciding whether work
      // reaches the trunk must not trust a count another caller computed.
      const scanned = scanVerdict(verdictText);
      const reworkLines = scanned.verdicts.filter((v) => v.value === 'REWORK').map((v) => v.line);
      if (reworkLines.length || scanned.ambiguous) {
        const where = [
          reworkLines.length ? `VERDICT: REWORK on line${reworkLines.length === 1 ? '' : 's'} ${reworkLines.join(', ')}` : null,
          scanned.mustFixHeaders.length > 1 ? `${scanned.mustFixHeaders.length} MUST-FIX headers on lines ${scanned.mustFixHeaders.join(', ')}` : null,
        ].filter(Boolean).join('; ');
        return no('must-fix', `the verdict is ambiguous: ${where} (unquoted, outside code blocks)`,
          'nothing was merged — an ambiguous verdict is the lead\'s to read, not the loop\'s to merge');
      }
      const mustFix = extractMustFix(verdictText == null ? '' : String(verdictText));
      const n = countMustFix(mustFix);
      if (n > 0) {
        return no('must-fix', `the verdict is ACCEPT but its MUST-FIX body is not empty (${n} item${n === 1 ? '' : 's'}): ${String(mustFix).slice(0, 800)}`,
          'nothing was merged — an ACCEPT that still lists must-fixes is a contradiction the lead resolves, not the loop');
      }

      const refused = await this._ticketTreeRefusal(team, ticket);
      if (refused) return { ...no(refused, rowRefusedText(ticket.id, refused), 'read `git worktree list` in the team root and the other rows of the board; nothing was merged'), opts: { retry: true } };

      // isMerged(root, X, Y) asks whether X is an ancestor of Y, so the base goes first.
      const anc = await gitWorktree.isMerged(team.root, baseSha, branch)
        .catch((e) => ({ ok: false, error: e.message }));
      if (!anc.ok) {
        return no('base-is-ancestor', `git could not confirm ${baseSha} is an ancestor of ${branch}: ${anc.error}`,
          `ran isMerged(${baseSha}, ${branch}); nothing was merged`);
      }
      if (!anc.merged) {
        return no('base-is-ancestor', `${baseSha} is NOT an ancestor of ${branch} — the branch was rebased or reset, so it is not the tree the review was written against; or the trunk moved while the ticket started, so the recorded base is wrong, and merging the trunk into the branch and closing again clears it`,
          `ran isMerged(${baseSha}, ${branch}); nothing was merged`);
      }

      const now = this._loadTicket(team, ticket.id) || ticket;
      const round = Array.isArray(now.rounds) ? now.rounds.find((r) => r && Number(r.round) === Number(landedOn.reviewRound)) : null;
      const reviewedSha = round && round.headSha ? String(round.headSha) : null;
      if (!reviewedSha) {
        return no('moved', 'the review round carries no headSha, so the reviewed tree cannot be identified',
          'read rounds[reviewRound].headSha; nothing was merged');
      }
      const accepted = this._notedHead('accept', team, ticket.id, landedOn.reviewRound) || reviewedSha;
      const tip = await gitWorktree.revParse(team.root, `refs/heads/${branch}`);
      if (tip !== accepted || reviewedSha !== accepted) {
        return no('tip-not-reviewed', `${rowRefusedText(ticket.id, 'tip-not-reviewed')}. ${branch} is at ${String(tip || 'an unresolvable ref').slice(0, 12)}, the ACCEPT of review round ${landedOn.reviewRound} is for ${accepted.slice(0, 12)}, and the row records ${reviewedSha.slice(0, 12)}`,
          'resolved the branch by git at this merge turn; nothing was merged');
      }
      return { ok: true, tip };
    },

    // `retry` is a parameter, not manager state: two tickets can wait on one lock and would
    // share a field's attempt count and deadline.
    async _autoMergeTicket(queued, ticketId, landedOn, verdictText, retry = null, seat = null) {
      const { team, gone } = this._teamNow(queued);
      let deferred = false;
      const abandonedWhy = () => this._mergeAbandonedWhy(team, ticketId, landedOn);
      const holdForRestart = () => {
        deferred = true;
        if (!(this._mergeHostHeld instanceof Map)) this._mergeHostHeld = new Map();
        const { unsure } = seat || {};
        this._mergeHostHeld.set(`${team.root}\n${ticketId}`, { team, ticketId, landedOn, verdictText, retry, unsure });
        const { mergeWaiting, mergeWaitingHold } = this._loadTicket(team, ticketId) || {};
        const { parked } = mergeWaitingHold || {};
        if (mergeWaiting !== 'trunk-held') this._stampMergeWaiting(team, ticketId, 'queued', null, parked ? { ref: null, ticket: null, team: null, parked } : null, unsure);
        log.info('ticket', `auto-merge for ${ticketId} held: a restart is waiting — it starts when the hold ends, or at boot after the relaunch`);
      };
      const waitForBoard = (e) => {
        this._oweToBoard(team, ticketId, 'auto-merge', e, () => this._queueAutoMerge(team, ticketId, landedOn, verdictText, retry, (seat || {}).unsure));
        deferred = true;
      };
      const fail = (step, evidence, tried, opts = {}) => {
        let why = null;
        try { why = merged === null ? abandonedWhy() : null; } catch (e) { waitForBoard(e); return; }
        if (why) {
          log.info('ticket', `auto-merge for ${ticketId} ABANDONED at ${step}: the ticket is ${why} — nothing was merged, no MERGE FAILED stamped`);
          return;
        }
        // Stamp before the DM: the DM can fail, so the board must carry what it may not.
        this._stampMergeError(team, ticketId, step);
        this._escalateTicket(team, ticketId, `merge: ${step}`, evidence, tried, opts);
      };
      let merged = null;
      let target = null;
      let site = team.root;
      let key = null;
      let claimed = false;
      let busy = null;
      try {
        if (gone) {
          log.info('ticket', `auto-merge for ${ticketId} ABANDONED: team "${team.name}" ${gone} while the merge waited — nothing was merged and nobody is left to tell`);
          return;
        }
        const ticket = this._ticketRow(team, ticketId);
        if (!ticket) return;
        if (ticket.state !== 'done') return;
        if (this._verdictRejectedSince(ticket, landedOn)) {
          log.info('ticket', `auto-merge for ${ticketId} CANCELLED: the round ${landedOn.reviewRound} ACCEPT that queued it was rejected by the lead (rework round ${ticket.reworkRound}) — nothing was merged; the rework goes through review again`);
          return;
        }
        // Gate on closedOut, not acceptedAt or state: accept leaves state at done, and acceptedAt is
        // stamped on arms that do not close out, where the merge is still owed.
        if (ticket.closedOut) {
          log.info('ticket', `auto-merge for ${ticketId} ABANDONED: the ticket was ACCEPTED and closed out while the merge was pending — nothing was merged`);
          return;
        }
        if (deps.hostHold && deps.hostHold.active()) {
          holdForRestart();
          return;
        }
        const wt = ticket.worktree || {};
        const branch = wt.branch;
        const baseSha = wt.baseSha;
        if (!branch || !baseSha) {
          if (branch || baseSha || wt.path) fail('folder-not-recorded', rowRefusedText(ticketId, 'folder-not-recorded'), 'nothing was merged', { retry: true });
          return;
        }
        const stagingMoved = () => fail(STAGING_MISMATCH, rowRefusedText(ticketId, STAGING_MISMATCH), 'compared the row with team.json and the trunk; nothing was merged', { retry: true });
        target = await gitWorktree.mergeTargetFor(team, ticket).catch(() => null);
        if (ticket.staging ? !target : ticket.unreviewed || landedOn.unreviewed) { stagingMoved(); return; }
        if (!target) {
          const cause = team.trunk === TRUNK_HEAD
            ? 'trunk is @head and this ticket recorded no base branch'
            : `no trunk is set and ${team.root} has no origin/HEAD, main, master or checked-out branch`;
          fail('on-master', `could not resolve the merge target branch for ${team.name}: ${cause}`,
            'nothing was merged; set one with [agent:team trunk <branch>]');
          return;
        }

        const ready = await this._mergeReady(team, ticket, landedOn, verdictText);
        if (!ready.ok) { fail(ready.step, ready.evidence, ready.tried, ready.opts); return; }
        const reviewedSha = ready.tip;

        key = await mergeHold.keyFor(team.root, target);
        if (!key.ok) {
          fail('hold-unreadable', `git could not name the repository of ${team.root}, so the merge hold could not be checked: ${key.error}`, 'nothing was merged');
          return;
        }
        const park = (record) => {
          const left = abandonedWhy();
          if (left) {
            log.info('ticket', `auto-merge for ${ticketId} ABANDONED behind the merge hold on ${target}: the ticket is ${left} — nothing was merged`);
            return;
          }
          deferred = true;
          this._clearMergeMarker(team, ticketId);
          this._parkHeldMerge(team, ticketId, { key, record, branch, landedOn, verdictText, unsure: (seat || {}).unsure });
        };
        const standing = mergeHold.read(key);
        if (standing) { park((await this._currentHold(key, team, standing)) || standing); return; }

        if (ticket.staging) {
          const sc = await this._stagingMergeDir(team, target).catch((e) => ({ ok: false, path: null, error: e.message }));
          if (!sc.ok) {
            fail('on-staging', `the checkout of the staging branch ${target} at ${sc.path || 'an unresolved path'} could not be prepared: ${sc.error}`,
              `nothing was merged; ${branch} still waits to land on ${target}`);
            return;
          }
          site = sc.dir;
        }
        const siteName = site === team.root ? 'the root checkout' : 'the staging checkout';
        const dirty = await gitWorktree.isDirty(site).catch((e) => ({ ok: false, error: e.message }));
        if (!dirty.ok) {
          fail('clean-tree', `git could not report the state of ${siteName} ${site}: ${dirty.error}`,
            'nothing was merged — an unknown tree state is never read as clean');
          return;
        }
        if (dirty.dirty) {
          fail('clean-tree', `${siteName} ${site} has uncommitted changes, so a merge would mix them into the merge commit`,
            'nothing was merged; run `git -C ' + site + ' status` to see what is uncommitted');
          return;
        }
        const cur = await gitWorktree.currentBranch(site).catch((e) => ({ ok: false, error: e.message }));
        if (!cur.ok) {
          fail(ticket.staging ? 'on-staging' : 'on-master', `git could not say which branch ${site} is on: ${cur.error}`,
            'nothing was merged');
          return;
        }
        if (cur.branch !== target) {
          fail(ticket.staging ? 'on-staging' : 'on-master', `${siteName} is on "${cur.branch}", not ${ticket.staging ? `the staging branch ${target} this ticket was filed for` : `the team's trunk ${target}`} — merging here would land ${branch} on the wrong branch`,
            `nothing was merged; check out ${target} in ${site} and merge ${branch} by hand`);
          return;
        }

        // The lock probe is not a hold: a suite starting between it and the merge still races,
        // and closing that needs the lock held across merge, suite and revert.
        const holder = this._suiteLockHolder(team);
        if (holder) {
          // Scheduled, not slept: a sleep would hold the chain and block every merge process-wide.
          // Bounded by attempts and deadline because a stale lock is invisible to isAlive.
          const now = this._mergeRetryNow();
          const inTree = holder.tree ? ` in ${holder.tree}` : '';
          let attempt = (retry && retry.attempt) || 0;
          const total = (retry && retry.heldMs) || 0;
          let heldBase = (retry && retry.heldBase) || 0;
          const firstSince = (retry && (retry.firstSince || retry.since)) || now;
          const holderPids = [...new Set([...((retry && retry.holderPids) || []), holder.pid])];
          const lastHolderPid = retry && retry.lastHolderPid;
          if (lastHolderPid && lastHolderPid !== holder.pid) {
            log.info('ticket', `auto-merge for ${ticketId}: holder changed (pid ${lastHolderPid} → pid ${holder.pid}${inTree}) — budget reset`);
            attempt = 0;
            heldBase = total;
          }
          const waited = total - heldBase;
          if (total < MERGE_RETRY_HARD_CAP_MS && attempt < MERGE_RETRY_MAX_ATTEMPTS && waited < MERGE_RETRY_MAX_WAIT_MS) {
            const holds = holder.tree
              ? `a suite running in ${holder.tree} holds ${team.root}'s lock (pid ${holder.pid})`
              : `a suite holds ${team.root}'s lock (pid ${holder.pid})`;
            log.info('ticket', `auto-merge for ${ticketId} deferred: ${holds} — retry ${attempt + 1}/${MERGE_RETRY_MAX_ATTEMPTS} in ${Math.round(MERGE_RETRY_DELAY_MS / 1000)}s, ${Math.round(waited / 1000)}s waited so far`);
            const next = { attempt: attempt + 1, firstSince, heldMs: total, heldBase, lastHolderPid: holder.pid, holderPids };
            this._deferMergeForLock({ team, ticketId, landedOn, verdictText, retry: next, unsure: (seat || {}).unsure, firstSince, deferredAt: now });
            if (this._mergeStillOwed(team, ticketId, landedOn)) {
              deferred = true;
              this._stampMergeWaiting(team, ticketId, 'suite-in-flight', null, null, (seat || {}).unsure);
              this._writeMergeMarker(team, ticketId, now);
            }
            return;
          }
          // The message reports that every sample found the lock held, not a wedge: the pid was verified
          // alive, and naming a wedge invites clearing a valid lock.
          const what = holder.tree
            ? `a test suite is running in ${holder.tree} and holds the lock of the root checkout ${team.root} (pid ${holder.pid})`
            : `a test suite is already running in the root checkout ${team.root} (pid ${holder.pid})`;
          const n = holderPids.length;
          const tried = total >= MERGE_RETRY_HARD_CAP_MS
            ? `it waited ${Math.round(total / 1000)}s, past the one-hour cap, and the lock was held on every sample by ${n} distinct suite${n === 1 ? '' : 's'}`
            : `it already retried ${attempt} time${attempt === 1 ? '' : 's'} over ${Math.round(waited / 1000)}s and the lock was held on every sample`;
          fail('suite-in-flight', `${what} — merging now would rewrite the files under it`,
            `nothing was merged, and the loop will NOT retry by itself — ${tried}. That can be one wedged run or several legitimate ones back to back, so check \`ps\` for a live \`node --test\` before concluding anything, and do not clear the lock by hand. To land it by hand: \`git -C ${site} merge --no-ff ${reviewedSha}\`, then run the suite in ${site}. Otherwise re-review the ticket.`,
            { retry: true });
          return;
        }
        this._requeueLockWaits(team, ticketId);

        const ownBase = await gitWorktree.mergeBase(team.root, target, branch).catch(() => ({ ok: false }));
        const rounds = Number(landedOn && landedOn.reviewRound) || Number(ticket.reviewRound) || 1;
        if (testsBeforeMerge(team) && !ticket.staging) {
          const leave = () => { deferred = true; };
          await this._mergeThroughCandidate({ team, ticket, ticketId, target, key, branch, tip: reviewedSha, rounds, landedOn, abandonedWhy, fail, park, holdForRestart, leave, rebuilds: candidateRebuildsOf(ticket), seat });
          return;
        }

        if (ticket.staging && await gitWorktree.mergeTargetFor(this._teamNow(team).team, this._ticketRow(team, ticketId)).catch(() => null) !== target) { stagingMoved(); return; }
        const why = abandonedWhy();
        if (why) {
          log.info('ticket', `auto-merge for ${ticketId} ABANDONED at the merge step: the ticket is ${why} — nothing was merged`);
          return;
        }
        const got = mergeHold.claim(key, { ticket: ticketId, team: team.name, teamRoot: team.root, branch, site, tip: reviewedSha, reviewRound: rounds }, MERGE_STEP_CEILING_MS);
        if (!got.ok) {
          if (got.held) park(got.held);
          else fail('hold-unwritable', `the merge hold on ${target} could not be claimed: ${got.error}`, `nothing was merged; no merge starts without a claim, which is the file ${key.file}`);
          return;
        }
        claimed = true;
        busy = key.file;
        this._markHoldBusy(busy, true);
        // The message goes through a file, never -m: it carries an agent-written title and is multi-line.
        const msg = this._mergeMessage(ticket, branch, rounds);
        let msgFile = null;
        try {
          const dest = this._hostTicketDir(team, ticket);
          msgFile = ticketFiles.put(dest.ok ? dest : { dir: os.tmpdir(), base: os.tmpdir() }, `merge-${ticketId}.msg`, msg);
          if (dest.ok) this._stampMergeMsgFile(team, ticketId, path.basename(msgFile));
        } catch (e) {
          fail('merge', `the merge message could not be written: ${e.message}`,
            'nothing was merged — the message file is written before the merge so a failure here costs nothing');
          return;
        }
        const mergeStartedAt = Date.now();
        merged = await gitWorktree.mergeNoFf(site, reviewedSha, msgFile, { unionPaths: team.unionPaths || [] })
          .catch((e) => ({ ok: false, error: e.message }));
        if (!merged.ok) {
          const decision = !merged.wedged && merged.headBefore
            ? await this._conflictReturnDecision(team, this._loadTicket(team, ticketId) || ticket, { where: 'merge', cwd: site, targetSha: merged.headBefore, tip: reviewedSha })
            : { back: false, why: 'not a conflict' };
          if (decision.back) {
            this._returnByConflict({ team, ticketId, target, branch }, decision, abandonedWhy);
            return;
          }
          // Report off `wedged`, never `aborted`: a merge that failed before it started also fails to
          // abort, and a wedged-checkout claim about an untouched tree is a false alarm.
          fail('merge', `git merge --no-ff ${reviewedSha} (${branch}) failed:\n${merged.error}${this._conflictEscalationLines(decision).map((l) => `\n${l}`).join('')}`,
            merged.wedged
              ? `ran the merge in ${site}; \`git merge --abort\` ALSO failed and MERGE_HEAD is still there, so the checkout is left mid-merge and needs a human`
              : `ran the merge in ${site}; the checkout is back where it was (no MERGE_HEAD)`);
          return;
        }
        if (!merged.moved) {
          // git merge --no-ff on an already-merged branch exits 0 and creates nothing, so ok alone
          // would announce a merge that did not happen.
          fail('merge', `git merge --no-ff ${branch} exited 0 but HEAD did not move — the branch was already contained in ${target}, so no merge commit exists`,
            `ran the merge in ${site}; nothing to revert`);
          return;
        }
        claimed = false;
        const merge = {
          sha: merged.sha, headBefore: merged.headBefore, ticket: ticketId, team: team.name, teamRoot: team.root,
          branch, site, tip: reviewedSha, mergedAt: Date.now(), reviewRound: rounds,
        };
        this._stampMergeWaiting(team, ticketId, 'merging', merged.sha);
        mergeHold.update(key, (r) => (mergeHold.mine(r)
          ? { ...r, state: 'verifying', merges: [merge], owner: mergeHold.owner(this._postMergeCeilings(team).totalMs) } : null));
        await this._verifyLandedMerge({ team, ticket, key, merge, target, site, trigger: 'merge', landedOn, merged, ownBase, mergeStartedAt, seat });
      } catch (e) {
        if (e && e.boardUnread && !(merged && merged.ok)) { waitForBoard(e); return; }
        fail('unexpected', `the auto-merge threw: ${e && e.message ? e.message : String(e)}`,
          merged && merged.ok && merged.sha
            ? `the merge commit ${merged.sha} IS on ${target} and was NOT verified — \`git -C ${site} revert -m 1 ${merged.sha}\` undoes it`
            : 'nothing was merged');
      } finally {
        if (busy) this._markHoldBusy(busy, false);
        if (claimed) this._releaseMergeHold(key, { how: 'claim-dropped' });
        if (!deferred) this._endMergeStamps(team, ticketId, landedOn);
      }
    },

    _endMergeStamps(team, ticketId, landedOn) {
      let left;
      try { left = this._ticketRow(team, ticketId); } catch (e) {
        this._oweToBoard(team, ticketId, 'clearing of its merge stamps', e, () => {
          if (!this._mergesInHand().some((h) => h.team === team.name && h.ticketId === ticketId)) this._endMergeStamps(team, ticketId, landedOn);
        });
        return;
      }
      if (testsBeforeMerge(team) && mergeIsWaiting(left) && this._verdictRejectedSince(left, landedOn)) return;
      this._stampMergeRetry(team, { id: ticketId }, null);
      this._stampMergeWaiting(team, ticketId, null);
      this._clearMergeMarker(team, ticketId);
      if (left && left.mergeCandidate && !testedMergeOf(left)) this._stampMergeCandidate(team, ticketId, null);
    },

    async _mergeThroughCandidate(ctx) {
      const { team, ticket, ticketId, target, key, branch, tip, landedOn, abandonedWhy, fail, park, holdForRestart, leave } = ctx;
      const byHand = this._mergeByHand(ctx);
      const held = (Array.isArray(this._mergeHeld) ? this._mergeHeld : []).find((h) => h.team === team.name && h.ticketId === ticketId);
      if (held) held.candidate = true;
      const abandoned = (when) => {
        const why = abandonedWhy();
        if (why) log.info('ticket', `auto-merge for ${ticketId} ABANDONED ${when}: the ticket is ${why} — nothing was merged`);
        return !!why;
      };
      const movedWhileWaiting = (base, used) => {
        const next = Math.min(used + ctx.runnerRetry.rebuild, MERGE_REBUILD_MAX);
        log.info('ticket', `auto-merge for ${ticketId}: ${target} moved off ${sha12(base)} while the loop waited to ask the test runner again — ${next}/${MERGE_REBUILD_MAX} rebuilds used, built again on the new tip`);
        return next;
      };
      let batched = mergeBatchOf(this._teamByName(team.name) || team) < MERGE_BATCH_MAX;
      for (let { rebuilds } = ctx; ;) {
        if (abandoned('before its candidate was built')) return;
        const standing = mergeHold.read(key);
        if (standing) { park((await this._currentHold(key, team, standing)) || standing); return; }
        if (deps.hostHold && deps.hostHold.active()) { holdForRestart(); return; }
        const base = await gitWorktree.revParse(team.root, `refs/heads/${target}`).catch(() => null);
        if (!base) { fail('candidate', `git could not name the tip of ${target}`, 'nothing was merged'); return; }
        const mate = batched ? null : await this._batchMate(ctx);
        const elsewhere = await this._candidateRunElsewhere(team, ticketId);
        if (abandoned('before its candidate was built')) return;
        if (elsewhere) { leave(); return; }
        if (mate) {
          batched = true;
          if (await this._mergeBatch(ctx, mate, base)) return;
          continue;
        }
        const startedAt = Date.now();
        this._stampMergeCandidate(team, ticketId, rebuilds ? { rebuilds } : null);
        this._stampMergeWaiting(team, ticketId, 'testing-candidate');
        const run = await this._testMergeCandidate(ctx, base);
        if (run.outcome === 'restart') continue;
        if (run.outcome === 'trunk-moved') { rebuilds = movedWhileWaiting(base, rebuilds); continue; }
        if (run.outcome === 'abandoned') {
          log.info('ticket', `auto-merge for ${ticketId} ABANDONED while its candidate was tested: the ticket is ${abandonedWhy()} — nothing was merged`);
          return;
        }
        if (run.outcome === 'unbuilt') {
          const merging = run.step === 'merge' || run.step === 'already-merged';
          const unsure = run.step === 'already-merged' ? (ctx.seat || {}).unsure : null;
          const decision = run.step === 'merge'
            ? await this._conflictReturnDecision(team, this._loadTicket(team, ticketId) || ticket, { where: 'merge', targetSha: base, tip })
            : { back: false, why: 'not a merge failure' };
          if (decision.back) { this._returnByConflict(ctx, decision, abandonedWhy); return; }
          fail(merging ? 'merge' : 'candidate', `the would-be merge of ${branch} at ${sha12(tip)} onto ${target} at ${sha12(base)} could not be built (${run.step}):\n${run.error}`
              + `${run.scratch ? `\nScratch checkouts tried: ${run.scratch.passed}, whose folder is not writable, then ${run.scratch.dir}.` : ''}`
              + `${unsure ? `\nThe merge of ${unsure.tickets.join(' and ')} in one run passed its suite as ${sha12(unsure.sha)}, its last commit. Publishing it was refused (${unsure.why}), and git could not say whether it landed.` : ''}`
              + this._conflictEscalationLines(decision).map((l) => `\n${l}`).join(''),
            unsure
              ? `this run merged nothing. Look at \`git -C ${team.root} log --first-parent -3 ${target}\`: if ${unsure.sha} is there, the tested merge of both landed, and [agent:task accept ${ticketId}] closes this ticket out`
              : 'nothing was merged: it was built in a scratch checkout, and the root checkout was not touched');
          return;
        }
        if (run.outcome === 'undecided') {
          if (ticket.suiteAfterAccept && run.slow && await this._sendBackBySlowGate(ctx, run)) return;
          fail('candidate-undecided', `${this._candidateUndecidedText(ctx, run)}${run.scratch ? `\nThe scratch checkout was ${run.scratch.dir}, not ${run.scratch.passed}.` : ''}`,
            `built the merge as ${sha12(run.built.sha)} in a scratch checkout and ran the suite there ${run.first ? 'twice' : 'once'}; nothing was merged and ${target} did not move. The ACCEPT stands. ${byHand}`,
            { retry: true });
          return;
        }
        if (run.outcome === 'red') {
          const trunk = await this._trunkUnderRed(ctx, run);
          if (trunk.restart) continue;
          if (trunk.moved) { rebuilds = movedWhileWaiting(base, rebuilds); continue; }
          this._sendBackBySuite(ctx, run, trunk);
          return;
        }

        const record = {
          base, tip, sha: run.built.sha, tree: run.built.tree, target, branch, reviewRound: ctx.rounds, startedAt,
          landedOn: { reviewRound: ctx.rounds, reworkRound: landedOn.reworkRound ?? null },
          merged: Object.fromEntries(['unioned', 'unionedPaths', 'regenerated', 'rehomed', 'rehomeFailed'].filter((k) => run.built[k]).map((k) => [k, run.built[k]])),
          suite: { ...this._suiteProvenance(run.suite), summary: `${run.suite.summary}${this._suiteWhere(run.suite)}${run.scratch ? `, in scratch checkout ${run.scratch.dir}` : ''}`, notes: this._candidateNotes(run) },
        };
        if (rebuilds) record.rebuilds = rebuilds;
        if (!this._stampMergeCandidate(team, ticketId, record)) {
          fail('candidate', `the tested merge ${sha12(record.sha)} could not be recorded on the ticket, and no merge is published without that record`, `nothing was merged. ${byHand}`);
          return;
        }
        this._stampFlakyFirstRun(team, ticketId, run.first);
        const landed = await this._landMergeCandidate(team, ticketId, { tested: record });
        if (landed.ok) return;
        rebuilds = this._candidateNotPublished(ctx, record, landed, rebuilds);
        if (rebuilds === null) return;
      }
    },

    async _batchMate({ team, ticket, ticketId, target }) {
      const own = this._loadTicket(team, ticketId);
      if (ticket.promotion || !own || own.mergeBatched) return null;
      for (const { ticketId: id, landedOn } of await this._mergesWaiting(team, target).catch(() => [])) {
        const row = this._loadTicket(team, id);
        const seat = this._mergeHeld.find((h) => h.ticketId === id && h.landedOn === landedOn && !h.begun);
        if (id === ticketId || !seat || !row || row.staging || row.promotion || row.mergeBatched || (row.mergeRetry || {}).unconfirmed || this._mergeAbandonedWhy(team, id, landedOn)) continue;
        const ready = await this._mergeReady(team, row, landedOn, seat.verdictText);
        if (ready.ok) return { ticketId: id, ticket: row, seat, landedOn, branch: row.worktree.branch, tip: ready.tip, rounds: Number(landedOn.reviewRound) || Number(row.reviewRound) || 1 };
      }
      return null;
    },

    _skipRiddenTurn(seat) {
      seat.riding.skipped = true;
      log.info('ticket', `auto-merge for ${seat.ticketId}: its turn is passed over, since its merge is tested together with ${seat.riding.with}`);
    },

    _stampMergeBatch(team, both, change) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rows = both.map((x) => tickets.find((t) => t.id === x.ticketId));
        rows.forEach((row, i) => { if (row) change(row, i); });
        ticketsStore.save(team.root, tickets);
        return rows.every(Boolean);
      } catch (e) {
        log.error('ticket', `merge batch stamp for ${both.map((x) => x.ticketId).join(' and ')} failed: ${e.message}`);
        return false;
      }
    },

    async _mergeBatch(ctx, mate, base) {
      const { team, ticketId, target } = ctx;
      const both = [{ ticketId, ticket: ctx.ticket, landedOn: ctx.landedOn, branch: ctx.branch, tip: ctx.tip, rounds: ctx.rounds }, mate];
      const tickets = both.map((x) => x.ticketId);
      const abandonedWhy = () => {
        for (const x of both) {
          const why = this._mergeAbandonedWhy(team, x.ticketId, x.landedOn);
          if (why) return `${x.ticketId} is ${why}`;
        }
        return null;
      };
      const kept = (row) => { const rebuilds = candidateRebuildsOf(row); return rebuilds ? { rebuilds } : {}; };
      if (abandonedWhy()) return false;
      const startedAt = Date.now();
      const joined = this._stampMergeBatch(team, both, (row, i) => {
        if (i) delete row.mergeRetry;
        row.mergeCandidate = { ...kept(row), batch: { tickets } };
        row.mergeBatched = true;
        row.mergeWaiting = 'testing-candidate';
        delete row.mergeWaitingSha; delete row.mergeWaitingHome; delete row.mergeWaitingHold;
        row.lastActivityAt = startedAt;
      });
      if (!joined) return false;
      mate.seat.riding = { with: ticketId };
      const own = { ...ctx, runnerRetry: null, abandonedWhy, mate };
      let why;
      let rode = true;
      try {
        const run = await this._testMergeBatch(own, both, base);
        rode = run.outcome !== 'unbuilt';
        why = run.why || abandonedWhy();
        if (!why) {
          const { sha, tree, merges } = run.built;
          const batch = { tickets, base, merges: merges.map((m, i) => ({ ticket: tickets[i], tip: m.tip, sha: m.sha })), sha, tree };
          const suite = { ...this._suiteProvenance(run.suite), summary: `${run.suite.summary}${this._suiteWhere(run.suite)}${run.scratch ? `, in scratch checkout ${run.scratch.dir}` : ''}`, notes: this._candidateNotes(run) };
          const recorded = this._stampMergeBatch(team, both, (row, i) => {
            const { tip, sha: own, ...merged } = merges[i];
            const { branch, rounds, landedOn } = both[i];
            row.mergeCandidate = {
              base: i ? merges[i - 1].sha : base, tip, sha: own, target, branch, reviewRound: rounds, startedAt,
              landedOn: { reviewRound: rounds, reworkRound: landedOn.reworkRound ?? null }, merged, suite, batch, ...kept(row),
            };
          });
          const refused = recorded ? await this._publishMergeCandidate(team, { base, sha, target, riders: both }) : { code: 'candidate', error: 'the tested merge could not be recorded on both tickets' };
          if (refused) why = `${refused.code}: ${refused.error}`;
          if (refused && refused.unknown) {
            const unsure = { tickets, sha, why };
            ctx.seat.unsure = unsure;
            mate.seat.unsure = unsure;
          }
        }
      } catch (e) {
        why = e && e.boardUnread ? boardUnreadText(e) : `it threw: ${e && e.message ? e.message : String(e)}`;
      }
      if (why) {
        const back = this._retakeMergeTurn(own);
        this._discardMergeBatch(team, both, { why, rode });
        if (back) {
          ctx.seat.again = false;
          this._stampMergeAhead(team, ticketId, this._mergeHeld.slice(0, this._mergeHeld.indexOf(ctx.seat)));
          await back;
        }
        return false;
      }
      for (const x of both) await this._landMergeCandidate(team, x.ticketId, { landed: true });
      this._stampMergeWaiting(team, mate.ticketId, null);
      this._clearMergeMarker(team, mate.ticketId);
      return true;
    },

    _retakeMergeTurn({ team, ticketId, landedOn, seat, runnerRetry }) {
      const turn = runnerRetry ? runnerRetry.turn : undefined;
      if (turn === undefined || !seat || !this._mergeStillOwed(team, ticketId, landedOn)) return null;
      if (turn) return turn.mine ? null : turn.came;
      seat.again = true;
      return this._takeMergeTurn(seat, `the merge of ${ticketId} on its own`);
    },

    _discardMergeBatch(team, both, { why, rode }) {
      const [first, mate] = both;
      this._stampMergeBatch(team, both, (row) => {
        if (!mergeBatchTicketsOf(row)) return;
        const rebuilds = candidateRebuildsOf(row);
        if (rebuilds) row.mergeCandidate = { rebuilds };
        else delete row.mergeCandidate;
        if (!rode) delete row.mergeBatched;
        if (row.mergeWaiting === 'testing-candidate') row.mergeWaiting = 'queued';
        delete row.mergeWaitingHome; delete row.mergeRetry;
      });
      const { seat } = mate;
      const { unsure } = seat;
      const text = `the merge of ${first.ticketId} and ${mate.ticketId} in one run was discarded (${defuseSenderLines(why)}) — ${unsure ? `git could not say whether its last commit ${sha12(unsure.sha)} landed` : 'nothing was merged by it'}, and each accepted ticket is merged on its own`;
      log.info('ticket', text);
      this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: text });
      const { skipped } = seat.riding;
      seat.riding = null;
      if (skipped && this._mergeStillOwed(team, mate.ticketId, mate.landedOn)) this._queueAutoMerge(team, mate.ticketId, mate.landedOn, seat.verdictText, null, unsure);
      else this._restampMergesAhead();
    },

    _testMergeBatch(ctx, both, base) {
      const { team, ticketId, target, abandonedWhy } = ctx;
      const names = both.map((x) => x.ticketId).join(' and ');
      return this._inCandidateScratch(team, ticketId, async (dir) => {
        const built = await gitWorktree.buildMergeCandidate({
          repoTop: team.root, base, tips: both.map((x) => ({ tip: x.tip, message: this._mergeMessage(x.ticket, x.branch, x.rounds) })), dir, unionPaths: team.unionPaths || [], ...this._regenBuild(team),
        });
        if (!built.ok) {
          const at = both.find((x) => x.tip === built.tip);
          return { outcome: 'unbuilt', why: `${at ? `the merge of ${at.ticketId}` : 'it'} could not be built (${built.step}): ${built.error}` };
        }
        for (const w of this._linkSetupPaths(this._teamNow(team).team, dir)) log.warn('worktree', `merge candidate checkout ${dir}: ${w}`);
        const left = abandonedWhy();
        if (left) return { outcome: 'abandoned', why: left };
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `tickets ${names}: suite running on their would-be merges, one after the other, at ${sha12(built.sha)} onto ${target}, before ${target} moves` });
        const { verdict, code, suite } = await this._runCandidateSuite(ctx, built);
        if (verdict === 'green') return { outcome: 'green', built, suite, first: null };
        const gone = abandonedWhy();
        if (gone) return { outcome: 'abandoned', why: gone };
        const output = suite.ran ? await this._keepCandidateOutput(ctx, suite) : null;
        return { outcome: 'undecided', why: `its suite was not green: ${code || verdict}, ${suite.summary || suite.error || heldFor(suite)}${suite.ran && !suite.green ? `, FAILING: ${redNames(suite)}` : ''}${output && output.ok ? `; output at ${output.path}` : ''}` };
      }, ctx.mate.ticketId);
    },

    _mergeByHand({ team, tip }) {
      return `To land it by hand: \`git -C ${team.root} merge --no-ff ${tip}\`, then run the suite in ${team.root}.`;
    },

    _candidateNotPublished({ team, ticketId, fail }, record, landed, rebuilds) {
      const { base, tip, sha, target, branch } = record;
      this._stampMergeCandidate(team, ticketId, null);
      if (landed.code === 'abandoned') {
        log.info('ticket', `auto-merge for ${ticketId} ABANDONED before the publish: the ticket is ${landed.error} — the tested merge ${sha12(sha)} was discarded`);
        return null;
      }
      if (['trunk-moved', 'root-suite', 'held'].includes(landed.code)) {
        const next = landed.code === 'held' ? rebuilds : rebuilds + 1;
        if (next <= MERGE_REBUILD_MAX) {
          if (next) this._stampMergeCandidate(team, ticketId, { rebuilds: next });
          log.info('ticket', `auto-merge for ${ticketId}: the tested merge ${sha12(sha)} was discarded (${landed.code}: ${landed.error}) — ${next}/${MERGE_REBUILD_MAX} rebuilds used, tested again from zero`);
          return next;
        }
        fail(landed.code, `the merge of ${branch} was built and tested ${rebuilds + 1} times and could not be published after any of them. The last one merged ${sha12(tip)} onto ${target} at ${sha12(base)}: ${landed.error}`,
          `nothing was merged, and the loop will NOT retry: ${MERGE_REBUILD_MAX} rebuilds is its limit. The ACCEPT stands, and a retry starts the count again. ${this._mergeByHand({ team, tip })}`,
          { retry: true });
        return null;
      }
      const exact = `\`git -C ${team.root} merge --ff-only ${sha}\` lands exactly the tested merge while ${target} is still at ${sha12(base)}`;
      fail(landed.code, `the merge of ${branch} passed its suite as ${sha12(sha)} but was not published (${landed.code}): ${landed.error}`,
        landed.unknown
          ? `ran the fast-forward of ${target} in ${team.root}, and git could not say whether it landed: look at \`git -C ${team.root} log -1 ${target}\` first. If it did not, ${exact}`
          : `nothing was merged.${landed.code === 'moved' ? ' A commit landed on the branch after the review.' : ` Once that is cleared, ${exact}`}`);
      return null;
    },

    _recoverMergeCandidate(team, ticketId) {
      return this._onMergeChain({ team: team.name, ticketId, candidate: true }, `recovery of the tested merge of ${ticketId}`, () => this._recoverCandidateTurn(team, ticketId)
        .catch((e) => this._oweToBoard(team, ticketId, 'recovery of its tested merge', e, () => this._recoverMergeCandidate(team, ticketId))));
    },

    async _recoverCandidateTurn(team, ticketId) {
      const t = this._ticketRow(team, ticketId);
      if (!mergeIsWaiting(t) || !testedMergeOf(t)) return;
      const fail = (step, evidence, tried, opts = {}) => {
        const why = this._mergeAbandonedWhy(team, ticketId, { reworkRound: Number(t.reworkRound) || 0 });
        if (why) {
          log.info('ticket', `boot: recovery of the tested merge of ${ticketId} ABANDONED at ${step}: the ticket is ${why} — no MERGE FAILED stamped`);
          return;
        }
        this._stampMergeError(team, ticketId, step);
        this._escalateTicket(team, ticketId, `merge: ${step}`, evidence, tried, opts);
      };
      let again = false;
      try {
        again = await this._settleCandidateAtBoot(team, t, fail);
      } catch (e) {
        if (e && e.boardUnread) throw e;
        fail('unexpected', `the recovery of its tested merge after a restart threw: ${e && e.message ? e.message : String(e)}`,
          `look at \`git -C ${team.root} log -3 ${t.mergeCandidate.target}\` for ${sha12(t.mergeCandidate.sha)} first; the loop will not try again`);
      }
      const row = again ? this._ticketRow(team, ticketId) : null;
      if (mergeIsWaiting(row)) { this._requeueMergeAtBoot(team, row); return; }
      this._stampMergeWaiting(team, ticketId, null);
      this._clearMergeMarker(team, ticketId);
    },

    async _settleCandidateAtBoot(team, t, fail) {
      const c = t.mergeCandidate;
      const odd = (why, tried = null, step = 'candidate-record') => {
        const { suite, merged, landedOn, ...fields } = c;
        fail(step, `a restart cut the merge of ${t.id} short, and the record of its tested merge does not match the repository: ${why}.\nRecord: ${oneLineOf(JSON.stringify({ ...fields, landedOn, suite: suite && suite.summary }))}`,
          tried || `merged nothing and reverted nothing. Look at \`git -C ${team.root} log --merges -3 ${oneLineOf(c.target || '')}\`: if the merge is there, [agent:task accept ${t.id}] closes the ticket out; if not, ${this._mergeByHand({ team, tip: oneLineOf(c.tip || t.worktree.branch) })}`);
        return false;
      };
      const tested = c.batch ? { ...c, sha: c.batch.sha, tree: c.batch.tree } : c;
      const onTarget = () => gitWorktree.isMerged(team.root, tested.sha, c.target).catch((e) => ({ ok: false, error: e.message }));
      const treeOf = async () => {
        const got = await gitWorktree.git(team.root, ['rev-parse', '--verify', '--quiet', `${tested.sha}^{tree}`]);
        return got.ok ? got.stdout.trim() : null;
      };
      if (c.batch && !c.landedAt) {
        const at = await onTarget();
        if (at.ok ? !at.merged : await treeOf() === null) {
          await this._clearMergeBatch(team, t.id);
          return true;
        }
      }
      const lacks = candidateRecordLacks(tested);
      if (lacks.length) return odd(`it lacks ${lacks.join(', ')}`);
      const on = await onTarget();
      if (!on.ok) return odd(`git could not say whether ${c.target} contains ${sha12(tested.sha)} (${on.error})`);
      const tree = await treeOf();
      if (tree !== tested.tree) return odd(`${sha12(tested.sha)} has tree ${tree}, not the tested ${tested.tree}${on.merged ? `, and it is on ${c.target}` : ''}`);
      if (on.merged) {
        const fate = await this._mergeFate(team, c, c.target);
        const kept = `merged nothing, reverted nothing and removed nothing: the ticket is not closed out and ${c.branch} is untouched. `;
        const back = `[agent:task reject ${t.id}] <must-fixes> sends it back`;
        if (fate.revertedBy) {
          return odd(`${sha12(c.sha)} was published on ${c.target} and later reverted by ${sha12(fate.revertedBy)}`,
            `${kept}${back}; to land it after all, revert ${sha12(fate.revertedBy)} on ${c.target}, then [agent:task accept ${t.id}]`, 'reverted');
        }
        if (!fate.standing) {
          return odd(`git could not show whether ${sha12(c.sha)}, which is on ${c.target}, still stands there`,
            `${kept}Check ${c.target}, then [agent:task accept ${t.id}], or ${back}`);
        }
        log.info('ticket', `boot: the tested merge ${sha12(c.sha)} of ${t.id} is on ${c.target} and was not closed out — finishing the close-out`);
        await this._landMergeCandidate(team, t.id, { landed: true, restarted: true });
        return false;
      }
      if (c.landedAt) return odd(`it says ${sha12(c.sha)} was published at ${isoTime(c.landedAt)}, and ${c.target} does not contain it`);
      if (this._mergeAbandonedWhy(team, t.id, c.landedOn)) {
        log.info('ticket', `boot: the tested merge ${sha12(c.sha)} of ${t.id} belongs to an earlier round — discarded, nothing was merged`);
        this._stampMergeCandidate(team, t.id, null);
        return true;
      }
      const landed = await this._landMergeCandidate(team, t.id, { restarted: true });
      if (landed.ok) return false;
      return this._candidateNotPublished({ team, ticketId: t.id, fail }, c, landed, candidateRebuildsOf(t)) !== null;
    },

    async _sweepMergeCandidates(teams) {
      const seen = new Set();
      for (const team of teams) {
        try {
          const scratchDir = this._candidateFallbackDir(await gitWorktree.repoToplevel(team.root) || team.root);
          for (const dir of (await gitWorktree.listMergeCandidates(team.root, { scratchDir })).dirs) {
            if (seen.has(dir)) continue;
            seen.add(dir);
            const file = await gitWorktree.candidateOwnerFile({ repoTop: team.root, dir });
            const { state, record } = this._candidateOwner(file);
            if (state === 'none') {
              log.info('ticket', `boot: ${dir} is named like a merge candidate checkout, but no owner record says the loop made it — left alone`);
              continue;
            }
            if (state !== 'dead') {
              log.info('ticket', `boot: the merge candidate checkout ${dir} belongs to ${holdOwnerOf(record)}, which is running — left alone`);
              continue;
            }
            const rm = await gitWorktree.removeMergeCandidate({ repoTop: team.root, dir });
            if (rm.ok) fs.rmSync(file, { force: true });
            if (rm.ok) log.info('ticket', `boot: removed the merge candidate checkout ${dir}, left by a run that stopped`);
            else log.warn('ticket', `boot: the leftover merge candidate checkout ${dir} could not be removed: ${rm.error}`);
          }
        } catch (e) {
          log.warn('ticket', `boot: leftover merge candidate checkouts of ${team.root} could not be checked: ${e && e.message ? e.message : String(e)}`);
        }
      }
    },

    _claimCandidateDir(team, file) {
      try {
        ensureDir(path.dirname(file));
        fs.writeFileSync(file, JSON.stringify({ owner: mergeHold.owner(2 * this._postMergeCeilings(this._teamNow(team).team).totalMs + MERGE_STEP_CEILING_MS) }));
      } catch (e) {
        log.warn('ticket', `the owner of a merge candidate checkout could not be recorded, so if this run is cut short nothing removes that checkout: ${e.message}`);
      }
    },

    _candidateOwner(file) {
      let record = null;
      try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { record = null; }
      if (!record || !record.owner || !Number.isInteger(record.owner.pid)) return { state: 'none', record: null };
      if (!mergeHold.ownerLive(record)) return { state: 'dead', record };
      return { state: mergeHold.mine(record) ? 'mine' : 'elsewhere', record };
    },

    async _scratchPlace(team, leaf, heldIn = () => false) {
      const top = await gitWorktree.repoToplevel(team.root) || team.root;
      const usual = this._treesInRoot(team) ? this._inRootTreeTarget(team, leaf).targetPath : this._besideCheckout(team.root, top, leaf);
      const spare = path.join(this._candidateFallbackDir(top), leaf);
      const heldThere = !fs.existsSync(usual) && await heldIn(spare);
      if (!heldThere && this._canCreateAt(usual)) return { dir: usual };
      return { dir: spare, passed: usual };
    },

    async _candidateScratch(team, ticketId, secondId = null) {
      const leaf = `merge-candidate-${ticketId}${secondId ? `-${secondId}` : ''}`;
      const ownerOf = (dir) => gitWorktree.candidateOwnerFile({ repoTop: team.root, dir });
      const place = await this._scratchPlace(team, leaf, async (dir) => { const file = await ownerOf(dir); return !!file && fs.existsSync(file); });
      return { ...place, ownerFile: await ownerOf(place.dir) };
    },

    _checkoutNames(names, checkout, root) {
      const real = (p) => {
        try { return fs.realpathSync(p); } catch {}
        try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch { return p; }
      };
      const to = real(root);
      const spellings = [...new Set([checkout, real(checkout), root, to, BOX_TREE])].sort((a, b) => b.length - a.length);
      const any = new RegExp(`(?:${spellings.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-]|\\.\\w)`, 'g');
      return (names || []).map((n) => n.replace(any, () => to));
    },

    _besideCheckout(root, top, leaf) {
      const plain = gitWorktree.defaultWorktreePath(root, leaf);
      const real = gitWorktree.defaultWorktreePath(top, leaf);
      let settled = plain;
      try { settled = path.join(fs.realpathSync(path.dirname(plain)), path.basename(plain)); } catch {}
      return settled === real ? plain : real;
    },

    _candidateFallbackDir(top) {
      let home = REGISTRY_DIR;
      try { home = fs.realpathSync(REGISTRY_DIR); } catch {}
      return path.join(home, 'scratch', path.basename(projectDirFor(home, top)));
    },

    _canCreateAt(dir) {
      let parent = path.dirname(dir);
      while (!fs.existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
      try { fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK); return true; } catch { return false; }
    },

    async _candidateRunElsewhere(team, ticketId) {
      const pair = mergeBatchTicketsOf(this._ticketRow(team, ticketId));
      let scratch = await this._candidateScratch(team, ticketId);
      if (pair && this._candidateOwner(scratch.ownerFile).state !== 'elsewhere') scratch = await this._candidateScratch(team, ...pair);
      const { dir, ownerFile } = scratch;
      const { state, record } = this._candidateOwner(ownerFile);
      if (state !== 'elsewhere') return false;
      if (!(this._candidatesElsewhere instanceof Set)) this._candidatesElsewhere = new Set();
      const id = `${team.root}\n${ticketId}`;
      if (this._candidatesElsewhere.has(id)) return true;
      this._candidatesElsewhere.add(id);
      log.info('ticket', `${ticketId}: ${holdOwnerOf(record)} is testing its merge in ${dir} — the checkout and the ticket are left alone while that owner lives`);
      this._tellCandidateElsewhere(team, ticketId, { dir, ownerFile, record });
      const waits = (t) => mergeIsWaiting(t) && !testedMergeOf(t);
      const again = async () => {
        try {
          if (waits(this._loadTicket(team, ticketId)) && this._candidateOwner(ownerFile).state === 'elsewhere') {
            this._scheduleMergeRetry(again, MERGE_RETRY_DELAY_MS);
            return;
          }
          this._candidatesElsewhere.delete(id);
          await this._requeueOneWaiting(team, ticketId, waits, []);
        } catch (e) {
          log.error('ticket', `the check of the merge of ${ticketId} tested by another Clodex threw: ${e && e.message ? e.message : String(e)}`);
          this._candidatesElsewhere.add(id);
          this._scheduleMergeRetry(again, MERGE_RETRY_DELAY_MS);
        }
      };
      this._scheduleMergeRetry(again, MERGE_RETRY_DELAY_MS);
      return true;
    },

    _tellCandidateElsewhere(team, ticketId, { dir, ownerFile, record }) {
      const tag = `[ticket ${ticketId} MERGE WAITING]`;
      const body = `${tag} its merge waits for ${holdOwnerOf(record)}, which is recorded as testing it in ${dir}. The loop looks again every ${Math.round(MERGE_RETRY_DELAY_MS / 1000)} s and tests the merge here once that process is gone or at ${isoTime(record.owner.deadline)}. `
        + `If process ${record.owner.pid} is not a Clodex, its pid was reused: delete ${ownerFile} and ${dir}, and the next look takes the merge up.`;
      try {
        const r = this._gatedDeliver(team.lead, 'ticket-loop', body, true, tag);
        if (!(r && (r.queued || r.parked))) log.error('ticket', `${team.lead} was NOT told that the merge of ${ticketId} waits for another Clodex (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
      } catch (e) {
        log.error('ticket', `${team.lead} was NOT told that the merge of ${ticketId} waits for another Clodex (${e.message})`);
      }
    },

    async _inCandidateScratch(team, ticketId, work, secondId = null) {
      const { dir, ownerFile, passed } = await this._candidateScratch(team, ticketId, secondId);
      const placed = (out) => (passed ? { ...out, scratch: { dir, passed } } : out);
      const drop = async () => {
        const { state, record } = this._candidateOwner(ownerFile);
        if (state === 'elsewhere') return { ok: false, error: `it belongs to ${holdOwnerOf(record)}, which is running` };
        const rm = await gitWorktree.removeMergeCandidate({ repoTop: team.root, dir }).catch((e) => ({ ok: false, error: e.message }));
        if (rm.ok && ownerFile) fs.rmSync(ownerFile, { force: true });
        return rm;
      };
      const foreign = this._candidateOwner(ownerFile).state === 'none' && fs.existsSync(dir);
      const clear = foreign ? { ok: false, error: 'no owner record says the loop made it, so it was not removed: move it away' } : await drop();
      if (!clear.ok) return placed({ outcome: 'unbuilt', step: 'scratch', error: `${dir} is in the way (${clear.error})` });
      if (ownerFile) this._claimCandidateDir(team, ownerFile);
      try {
        return placed(await work(dir));
      } finally {
        const rm = await drop();
        if (!rm.ok) log.warn('ticket', `the merge candidate checkout ${dir} could not be removed: ${rm.error}`);
      }
    },

    _testMergeCandidate(ctx, base) {
      const { team, ticket, ticketId, target, branch, tip, rounds, abandonedWhy } = ctx;
      const restarting = () => !!(deps.hostHold && deps.hostHold.active());
      const tell = (body) => this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} ${body}` });
      return this._inCandidateScratch(team, ticketId, async (dir) => {
        const built = await gitWorktree.buildMergeCandidate({ repoTop: team.root, base, tip, message: this._mergeMessage(ticket, branch, rounds), dir, unionPaths: team.unionPaths || [], ...this._regenBuild(team) });
        if (!built.ok) return { outcome: 'unbuilt', step: built.step, error: built.error };
        for (const w of this._linkSetupPaths(this._teamNow(team).team, dir)) log.warn('worktree', `merge candidate checkout ${dir}: ${w}`);
        if (abandonedWhy()) return { outcome: 'abandoned' };
        tell(`suite running on its would-be merge ${sha12(built.sha)} onto ${target}, before ${target} moves`);
        const one = await this._runCandidateSuite(ctx, built);
        if (abandonedWhy()) return { outcome: 'abandoned' };
        if (one.verdict === 'green') return { outcome: 'green', built, suite: one.suite, first: null };
        if (one.code === 'restart' || one.code === 'trunk-moved') return { outcome: one.code };
        one.kept = await this._keepCandidateOutput(ctx, one.suite);
        if (abandonedWhy()) return { outcome: 'abandoned' };
        if (one.verdict === 'undecided') return { outcome: 'undecided', built, first: null, ...one };
        if (restarting()) return { outcome: 'restart' };
        tell(`suite red on its would-be merge (${defuseSenderLines(failingOf(one.suite))}) — measured once more`);
        this._stampHomeSuite(team, ticketId, true, null);
        const two = await this._runCandidateSuite(ctx, built, { remeasure: true });
        if (abandonedWhy()) return { outcome: 'abandoned' };
        if (two.verdict === 'green') return { outcome: 'green', built, suite: two.suite, first: one.suite, firstKept: one.kept };
        if (two.code === 'restart' || two.code === 'trunk-moved') return { outcome: two.code };
        two.kept = await this._keepCandidateOutput(ctx, two.suite);
        const atRoot = (s) => this._checkoutNames(s.failingNames, built.dir, team.root);
        const seen = new Set(atRoot(one.suite));
        const common = one.verdict === 'red' && two.verdict === 'red' ? atRoot(two.suite).filter((n) => seen.has(n)) : [];
        const both = { built, first: one.suite, firstKept: one.kept, suite: two.suite, kept: two.kept, common };
        if (common.length) return { outcome: 'red', ...both };
        const slow = one.code === 'slow-only' && two.code === 'slow-only' ? two.suite.slow.filter((n) => one.suite.slow.includes(n)) : null;
        return { outcome: 'undecided', ...both, slow, code: two.verdict === 'red' ? 'red-then-other' : two.code };
      });
    },

    async _trunkUnderRed(ctx, { built, first, suite }) {
      const { team, ticketId, target, key, abandonedWhy } = ctx;
      const sha = built.base;
      const known = mergeHold.lastResult(key, sha);
      if (known || ![first, suite].every((s) => s.namesComplete)) return { known };
      const none = (why) => ({ known: null, note: `The suite was run on ${target} at ${sha12(sha)} too, to compare, and gave no usable result: ${defuseSenderLines(why)}.` });
      const spent = mergeHold.lastResult(key, sha, { unusable: true });
      if (spent) return none(spent.why);
      if (deps.hostHold && deps.hostHold.active()) return { restart: true };
      const run = await this._inCandidateScratch(team, ticketId, async (dir) => {
        const co = await gitWorktree.checkoutDetached({ repoTop: team.root, dir, ref: sha });
        if (!co.ok) return { error: `no scratch checkout of it could be made (${co.error})` };
        for (const w of this._linkSetupPaths(this._teamNow(team).team, dir)) log.warn('worktree', `merge candidate checkout ${dir}: ${w}`);
        if (abandonedWhy()) return { error: 'the merge was abandoned' };
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} suite red twice on its would-be merge — the suite now runs on ${target} at ${sha12(sha)}, without the branch` });
        this._stampHomeSuite(team, ticketId, true, null);
        return this._runCandidateSuite(ctx, { dir, sha, base: null }, { preMerge: true });
      });
      if (!run.suite) {
        log.warn('ticket', `auto-merge for ${ticketId}: ${target} at ${sha12(sha)} was not measured: ${run.error}`);
        return { known: null };
      }
      if (run.code === 'restart') return { restart: true };
      if (run.code === 'trunk-moved') return { moved: true };
      if (abandonedWhy()) return { known: null };
      const { verdict, code, suite: on } = run;
      const failing = verdict === 'green' || verdict === 'slow' ? []
        : verdict === 'red' && on.namesComplete ? mergeHold.keptNames(this._checkoutNames(on.failingNames, built.dir, team.root)) : null;
      const why = failing ? null
        : verdict === 'red' ? `it failed (${on.summary}, FAILING: ${redNames(on)}) and its list of failing tests may be incomplete`
          : on.held ? heldFor(on) : on.ran ? `${on.summary}, but ${code}` : on.error || code;
      const at = Date.now();
      if (failing || (on.startedAt && !on.held && !on.neverRan)) {
        try { ensureDir(path.dirname(key.file)); } catch {}
        const kept = mergeHold.recordResult(key, { merge: { team: team.name, ticket: ticketId }, by: 'ticket-loop', result: { sha, at, failing, ...(why ? { why: oneLineOf(why) } : {}) } });
        if (!kept.ok) log.warn('ticket', `the suite result for ${target} at ${sha12(sha)} was not recorded, so the next red there measures it again: ${kept.error}`);
      }
      if (!failing) return none(why);
      return {
        known: { at, ticket: ticketId, failing },
        note: `The suite also ran once on ${target} at ${sha12(sha)}, without the branch: ${defuseSenderLines(on.summary)}${failing.length ? `, FAILING: ${defuseSenderLines(redNames(on))}` : ''}.`,
      };
    },

    async _runCandidateSuite(ctx, built, how = {}) {
      const { team, ticket, target } = ctx;
      const mate = ctx.mate ? { id: ctx.mate.ticketId, round: Number(ctx.mate.ticket.reworkRound) || 0 } : null;
      const branch = mate ? `${ctx.branch} and ${ctx.mate.branch}` : ctx.branch;
      if (!ctx.runnerRetry) {
        const { ownerFile } = await this._candidateScratch(team, ticket.id, mate && mate.id);
        const riders = [{ id: ticket.id, round: Number(ticket.reworkRound) || 0 }, ...(mate ? [mate] : [])];
        ctx.runnerRetry = {
          spent: false, resume: true, seat: ctx.seat, rebuild: 0,
          extend: () => { if (ownerFile) this._claimCandidateDir(team, ownerFile); },
          current: () => {
            try { return riders.every(({ id, round }) => { const row = this._ticketRow(team, id); return candidateUnderTest(row) && (Number(row.reworkRound) || 0) === round; }); } catch (e) {
              if (!e.boardUnread) throw e;
              return true;
            }
          },
        };
      }
      ctx.runnerRetry.moved = async () => {
        const tip = await gitWorktree.revParse(team.root, `refs/heads/${target}`).catch(() => null);
        return !!tip && tip !== (built.base || built.sha);
      };
      const suite = await this._runTicketSuite(team, ticket, built.dir, { merge: true, kind: 'candidate', site: team.root, runnerRetry: ctx.runnerRetry, ...(mate ? { mate } : {}), ...how }, built.base ? { sha: built.sha, base: built.base } : null)
        .catch((e) => ({ ran: false, green: false, error: `the run threw: ${e && e.message ? e.message : String(e)}` }));
      if (suite.cancelled === 'trunk-moved') return { suite, verdict: 'undecided', code: 'trunk-moved' };
      const at = await gitWorktree.headSha(built.dir);
      const d = await gitWorktree.isDirty(built.dir).catch(() => null);
      const named = (head) => ({ ok: true, branch: built.base ? `${branch} merged onto ${target} as` : target, head });
      Object.assign(suite, { head: named(built.sha), headEnd: named(at) });
      const { verdict, code } = mergeHold.postMergeVerdict(suite, { expect: built.sha, before: built.sha, after: at, now: at, branchOk: true, dirty: d && d.ok ? d.dirty : true });
      return verdict === 'green' && !suite.green ? { suite, verdict: 'slow', code: 'slow-only' } : { suite, verdict, code };
    },

    async _keepCandidateOutput({ team, ticket, rounds }, suite) {
      if (suite.held) return { ok: false, path: null, error: 'no suite ran' };
      try {
        return await this._writeTicketSuiteFailure(team, ticket, suite, rounds);
      } catch (e) {
        const error = `the preservation threw: ${e && e.message ? e.message : String(e)}`;
        log.error('ticket', `ticket ${ticket.id}: merge candidate suite output could not be preserved — ${error}`);
        return { ok: false, path: null, error };
      }
    },

    _candidateNotes({ suite, first, firstKept }) {
      const flake = first && oneLineOf(`Likely flake: ${redNames(first)}. The first run of that merge failed (${first.summary}) and a second run of the same commit passed.${firstKept && firstKept.ok ? ` Output of the first run: ${firstKept.path}.` : ''}`);
      return defuseSenderLines([flake, this._suiteLateRed(suite), envDroppedLine(suite.envDropped)].filter(Boolean).join('\n')) || null;
    },

    _candidateUndecidedText({ branch, tip, target }, { built, suite, first, firstKept, kept, code }) {
      const said = (s) => (s.held ? heldFor(s) : s.error || (s.green ? s.summary : `${s.summary}, FAILING: ${redNames(s)}`));
      const file = (k) => (k && k.ok ? `; output at ${k.path}` : '');
      return `the suite on the would-be merge ${sha12(built.sha)} of ${branch} at ${sha12(tip)} onto ${target} at ${sha12(built.base)} did not decide (${code}): `
        + (first ? `run 1: ${said(first)}${file(firstKept)}. Run 2: ${said(suite)}${file(kept)}` : `${said(suite)}${file(kept)}`)
        + `${this._suiteWhere(suite)}${envDroppedLine(suite.envDropped) ? `\n${envDroppedLine(suite.envDropped)}` : ''}`;
    },

    async _sendBackBySlowGate(ctx, { built, suite, slow }) {
      const { team, ticket, target, branch, tip } = ctx;
      const owned = await this._slowTestsOwned(team, ticket, slow).catch(() => []);
      if (!owned.length || ctx.abandonedWhy()) return false;
      const what = `the suite's slow gate tripped on the would-be merge of ${branch} onto ${target} — ${defuseSenderLines(suite.summary)}, 0 failing${this._suiteWhere(suite)}`;
      const evidence = `SLOW GATE: ${defuseSenderLines(owned.join('; '))}`;
      this._sendBackMerge(ctx, built, { what, evidence }, `${evidence}\n\n${SLOW_GATE_FIX}\n\n`
        + `Review accepted ${branch} at ${sha12(tip)}. The suite then ran twice on its merge with ${target} at ${sha12(built.base)}, in a scratch checkout, and these ran past the bar both times; ${target} did not move. Close this ticket again once they are fixed.`);
      return true;
    },

    _sendBackMerge({ team, ticketId, target }, built, { what, evidence }, detail) {
      const rejected = this._rejectTicketFromLoop(team, ticketId, `sent back by the suite: ${what}\n\n${detail}`,
        { cause: 'sent back by the suite', stop: { what, evidence }, sentBackBy: SENT_BACK_BY_SUITE });
      if (rejected.ok) return;
      if (!rejected.reopened) this._stampMergeError(team, ticketId, 'suite');
      this._escalateTicket(team, ticketId, 'merge: suite', `${what} and the rework could not be sent back: ${rejected.error}\n${evidence}`,
        `ran the suite twice on the would-be merge ${sha12(built.sha)}; nothing was merged and ${target} did not move`);
    },

    async _conflictReturnDecision(team, ticket, { where, cwd = team.root, targetSha, tip = null, branchTip = tip }) {
      const no = (why, extra = {}) => ({ back: false, why, ...extra });
      if (ticket.conflictReturn) return no('used', { used: ticket.conflictReturn });
      if (ticket.promotion) return no('promotion');
      if (!targetSha || !branchTip) return no('unresolved');
      const kind = await gitWorktree.classifyMergeConflict(cwd, targetSha, branchTip)
        .catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
      if (!kind.ok) return no('classifier', { error: kind.error });
      if (kind.clean) return no('clean');
      if (!kind.ordinary) return no('not-ordinary', { kinds: kind.kinds, paths: kind.paths });
      const mb = await gitWorktree.mergeBase(cwd, targetSha, branchTip).catch(() => ({ ok: false }));
      const mark = { at: Date.now(), where, target: targetSha, tip, base: mb && mb.ok ? mb.sha : null, paths: kind.paths };
      return { back: true, mark, paths: kind.paths };
    },

    _conflictEscalationLines(decision) {
      if (decision.why === 'used') {
        const { used } = decision;
        return [`The one automatic return this ticket gets was used at ${isoTime(used.at)}, at its ${used.where === 'merge' ? 'merge' : 'verify'} step (target ${sha12(used.target)}${used.tip ? `, accepted tip ${sha12(used.tip)}` : ''}; conflicted then: ${quotedPaths(used.paths)}).`];
      }
      if (decision.why === 'not-ordinary') {
        return ['Not returned to the hand by itself: this is not a plain content conflict. Per path: '
          + Object.entries(decision.kinds || {}).map(([p, k]) => `${quotedPaths([p])} — ${defuseSenderLines(String(k))}`).join('; ') + '.'];
      }
      if (decision.why === 'promotion') return ['Not returned to the hand by itself: a promotion has no hand to send it to.'];
      if (decision.why === 'classifier') return [`Not returned to the hand by itself: the conflict could not be classified (${defuseSenderLines(String(decision.error))}).`];
      return [];
    },

    _conflictMustFix({ branch, target, mark }) {
      const { target: targetSha, tip, base, paths } = mark;
      return [
        `sent back by the loop: review accepted ${branch} at ${tip}, and its merge into ${target} at ${targetSha} (merge base ${base || 'unknown'}) could not be built — the trunk changed the same files.`,
        '',
        `CONFLICTED: ${quotedPaths(paths)}`,
        '',
        `Merge ${targetSha} into your branch; do not rebase and do not rewrite the accepted commits. Resolve each conflict, run the suite, and close this ticket again.`,
        '',
        'Your report must give, per conflicted file: what the target changed, what the ticket changed, which behaviour the resolution keeps, and how both were checked. '
          + 'Where one is practical, add a focused assertion for the interaction of the two changes.',
        '',
        'If the two changes want contradicting behaviour, stop and ask the lead instead of choosing.',
      ].join('\n');
    },

    _returnByConflict({ team, ticketId, target, branch }, decision, abandonedWhy) {
      const { mark } = decision;
      const why = abandonedWhy ? abandonedWhy() : null;
      if (why) {
        log.info('ticket', `auto-merge for ${ticketId} ABANDONED before its conflict return: the ticket is ${why} — nothing was merged`);
        return { ok: true, abandoned: why };
      }
      const what = `the would-be merge of ${branch} at ${sha12(mark.tip)} onto ${target} at ${sha12(mark.target)} could not be built: the trunk changed the same files`;
      const evidence = `CONFLICTED: ${quotedPaths(mark.paths)}`;
      const rejected = this._rejectTicketFromLoop(team, ticketId, this._conflictMustFix({ branch, target, mark }),
        { cause: 'merge conflict after accept', stop: { what, evidence }, sentBackBy: SENT_BACK_BY_CONFLICT, conflictReturn: mark });
      if (rejected.ok) return rejected;
      if (!rejected.reopened) this._stampMergeError(team, ticketId, 'merge');
      this._escalateTicket(team, ticketId, 'merge: merge', `${what} and the rework could not be sent back: ${rejected.error}\n${evidence}`,
        `nothing was merged and ${target} did not move`);
      return rejected;
    },

    _sendBackBySuite(ctx, { built, suite, first, firstKept, kept, common }, { known, note = null }) {
      const { team, ticketId, target, branch, tip, abandonedWhy, fail } = ctx;
      const why = abandonedWhy();
      if (why) {
        log.info('ticket', `auto-merge for ${ticketId} ABANDONED after a red candidate suite: the ticket is ${why} — nothing was merged`);
        return;
      }
      const what = `the full suite FAILS on the would-be merge of ${branch} onto ${target} — ${defuseSenderLines(suite.summary)}${this._suiteWhere(suite)}`;
      const failing = `FAILING in both runs: ${defuseSenderLines(capNames(common))}\nRun 1: ${defuseSenderLines(redNames(first))}\nRun 2: ${defuseSenderLines(redNames(suite))}`;
      const output = kept.ok
        ? `FULL OUTPUT (assertion text, diff and stack): ${kept.path}${firstKept.ok ? `\nRun 1: ${firstKept.path}` : ''}\nRead it instead of re-running the suite.`
        : `The failing output could not be preserved (${kept.error}), so the names above are all there is.`;
      const evidence = `${failing}${note ? `\n${note}` : ''}\n\n${output}`;
      const onTrunk = known && this._checkoutNames(known.failing, team.root, team.root);
      if (known && [first, suite].every((s) => s.namesComplete) && this._checkoutNames(common, built.dir, team.root).every((n) => onTrunk.includes(n))) {
        fail('trunk-red', `${what}\n${evidence}\n\nEvery test that fails in both runs already failed on ${target} at ${sha12(built.base)} without this branch, on record since ${isoTime(known.at)}`,
          `ran the suite twice on the would-be merge ${sha12(built.sha)}; nothing was merged and nothing was sent back to the hand. The ACCEPT stands: fix ${target}, then retry. ${this._mergeByHand({ team, tip })}`,
          { retry: true });
        return;
      }
      this._sendBackMerge(ctx, built, { what, evidence }, `${evidence}\n\n`
        + `Review accepted ${branch} at ${sha12(tip)}. The suite then ran twice on its merge with ${target} at ${sha12(built.base)}, in a scratch checkout; ${target} did not move.\n`
        + `Merge ${target} into your branch, fix these there, then close this ticket again. If one of them fails on ${target} without your branch, say so in your report instead.`);
    },

    async _publishMergeCandidate(team, { base, sha, target, riders }) {
      const key = await mergeHold.keyFor(team.root, target);
      for (const { branch, tip } of riders) {
        const at = await gitWorktree.revParse(team.root, branch).catch(() => null);
        if (at !== tip) return { ok: false, code: 'moved', error: `${branch} is at ${sha12(at)}, not at the reviewed ${sha12(tip)}` };
      }
      if (!key.ok) return { ok: false, code: 'hold-unreadable', error: key.error };
      const standing = mergeHold.read(key);
      if (standing) return { ok: false, code: 'held', error: `${target} is held: ${mergeHoldLine(standing, Date.now())}` };
      const holder = this._suiteLockHolder(team);
      const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } };
      if (holder && (!holder.tree || real(holder.tree) === real(team.root))) {
        return { ok: false, code: 'root-suite', error: `a suite (pid ${holder.pid}) is running in the root checkout ${team.root}, and moving ${target} would rewrite the files under it` };
      }
      for (const { ticketId, landedOn } of riders) {
        const why = this._mergeAbandonedWhy(team, ticketId, landedOn);
        if (why) return { ok: false, code: 'abandoned', error: why };
      }
      const pub = await gitWorktree.publishMergeCandidate({ repoTop: team.root, trunk: target, base, sha })
        .catch((e) => ({ ok: false, code: 'git-failed', error: e && e.message ? e.message : String(e) }));
      if (!pub.ok) {
        const on = await gitWorktree.isMerged(team.root, sha, target).catch(() => null);
        if (!(on && on.ok && on.merged)) return { ...pub, unknown: !(on && on.ok) };
      }
      return null;
    },

    async _landMergeCandidate(team, ticketId, { landed = false, restarted = false, tested = null } = {}) {
      let ticket;
      try { ticket = this._ticketRow(team, ticketId); } catch (e) {
        if (!landed) throw e;
        const what = 'close-out of its landed merge';
        this._oweToBoard(team, ticketId, what, e, () => this._onMergeChain({ team: team.name, ticketId }, `${what} for ${ticketId}`, () => this._landMergeCandidate(team, ticketId, { landed, restarted })));
        return { ok: true };
      }
      const c = ticket && ticket.mergeCandidate && (tested || ticket.mergeCandidate);
      if (!c) return { ok: false, code: 'no-record', error: 'the ticket carries no tested merge' };
      const { base, sha, target, branch } = c;
      if (!landed) {
        const refused = await this._publishMergeCandidate(team, { base, sha, target, riders: [{ ticketId, tip: c.tip, branch, landedOn: c.landedOn }] });
        if (refused) return refused;
      }
      if (!c.landedAt && (this._loadTicket(team, ticketId) || {}).mergeCandidate) this._stampMergeCandidate(team, ticketId, { ...c, landedAt: Date.now() });
      await this._settleLandedMerge({
        team, ticket, target, landedOn: c.landedOn, mergeStartedAt: c.startedAt, merged: c.merged, candidate: true, restarted,
        with: c.batch ? { ticket: c.batch.tickets.find((id) => id !== ticketId), sha: c.batch.sha } : null,
        merge: { sha, headBefore: base, branch, reviewRound: c.reviewRound },
      }, { suite: { ran: true, green: true, summary: c.suite.summary }, held: c.suite.notes });
      return { ok: true };
    },

    _mergeRunner(team) {
      const tr = team.testRunner;
      return (tr && tr.peer && tr.gate === 'on' && this._runnerGateNow(team)) || tr;
    },

    _postMergeCeilings(team, tr = this._mergeRunner(team)) {
      const homeMs = TICKET_SUITE_TIMEOUT;
      if (!tr || !tr.peer || tr.gate !== 'on') return { runnerMs: null, homeMs, totalMs: homeMs };
      const boxMs = TICKET_SUITE_TIMEOUT + this._runnerRunExtra(tr) + 2 * this._gateQueueMs(tr) + BOX_DECIDE_GUARD_SLACK_MS + BUILD_BUDGET_MS;
      return { runnerMs: Number.isInteger(tr.runMs) ? tr.runMs : TEST_RUNNER_RUN_DEFAULT_MS, homeMs, totalMs: homeMs + boxMs };
    },

    async _verifyLandedMerge(ctx) {
      const { team, ticket, key, merge, target, site, trigger, landedOn, ownBase } = ctx;
      const ticketId = ticket.id;
      const { branch } = merge;
      const expect = ctx.expect || merge.sha;
      if (merge.sha) ctx.mergeEnv = { sha: merge.sha, base: merge.headBefore || await gitWorktree.revParse(team.root, `${merge.sha}^1`).catch(() => null) || '' };
      const staged = !!ticket.staging;
      if (trigger !== 'boot') this._stampMergeRetry(team, ticket, null);
      ctx.runnerRetry = {
        spent: false, resume: trigger === 'boot', seat: ctx.seat,
        extend: (ms) => mergeHold.update(key, (r) => (mergeHold.mine(r) ? { ...r, owner: { ...r.owner, deadline: mergeHold.owner(this._postMergeCeilings(this._teamNow(team).team).totalMs + ms).deadline } } : null)),
      };
      let suite = null;
      let first = null;
      let kept = null;
      let rev = null;
      let pre = null;
      const undecided = (code, more = {}) => this._keepUnverifiedMerge(ctx, { code, expect, suite, first, pre, kept, ...more });
      const preserve = async () => {
        try {
          return await this._writeTicketSuiteFailure(team, ticket, suite,
            Number(landedOn && landedOn.reviewRound) || Number(ticket.reviewRound) || 1);
        } catch (e) {
          const error = `the preservation threw: ${e && e.message ? e.message : String(e)}`;
          log.error('ticket', `ticket ${ticketId}: post-merge suite output could not be preserved — ${error}`);
          return { ok: false, path: null, error };
        }
      };
      const readBound = async () => {
        const d = await gitWorktree.isDirty(site).catch(() => null);
        const cur = await gitWorktree.currentBranch(site).catch(() => null);
        const heads = [suite.head, suite.headEnd, cur];
        const [before, after, now] = heads.map((h) => (h && h.head) || null);
        return { expect, before, after, now, branchOk: heads.every((h) => !!h && h.branch === target), dirty: d && d.ok ? d.dirty : true, branches: heads.map((h) => (h && h.branch) || null) };
      };
      try {
        if (staged && !ctx.hold) {
          await this._settleLandedMerge(ctx, { suite, held: this._releaseMergeHold(key, { how: 'green', by: 'ticket-loop', tip: expect }) });
          return;
        }
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} post-merge suite running on ${target}` });
        const outside = ctx.asked && ctx.asked.team.lead !== team.lead ? { asker: { lead: ctx.asked.team.lead, ticketId: ctx.asked.ticket.id } } : {};
        suite = await this._runTicketSuite(team, ticket, site, { merge: true, runnerRetry: ctx.runnerRetry, ...(ctx.hold ? { recovery: true } : {}), ...outside, ...(ctx.forceHome ? { forceHome: true } : {}) }, ctx.mergeEnv);
        if (ctx.forceHome) Object.assign(suite, { decidedBy: 'home', bypass: { by: ctx.by, reason: ctx.reason, at: new Date().toISOString(), sha: expect } });
        if (ctx.own !== false) this._stampSuiteProvenance(team, ticketId, 'postMerge', suite);
        let bound = await readBound();
        const waiting = this._heldWaiters(key.file);
        const judge = () => {
          const v = mergeHold.postMergeVerdict(suite, bound);
          if (v.verdict !== 'undecided') suite.measured = v.verdict === 'green' ? [] : mergeHold.keptNames(suite.failingNames);
          return v;
        };
        const settleGreen = async (note = null) => {
          const held = this._releaseMergeHold(key, {
            how: 'green', by: ctx.by || 'ticket-loop', tip: bound.now, reason: ctx.reason || null, result: { sha: bound.now, at: Date.now(), failing: suite.measured },
          });
          const slowOwned = suite.slowOnly
            ? await this._slowTestsOwned(team, ticket, suite.slow, ownBase && ownBase.ok ? ownBase.sha : null).catch(() => [])
            : [];
          if (ctx.own !== false) this._stampFlakyFirstRun(team, ticketId, first);
          if (ctx.hold) {
            await this._settleHold({
              key, merges: ctx.hold.merges, target, near: [team], ended: { how: 'green', by: ctx.by, tip: bound.now },
            }, { suite, slowOwned, held, note, waiting: ctx.asked ? [...waiting, { lead: ctx.asked.team.lead }] : waiting });
            return;
          }
          await this._settleLandedMerge(ctx, { suite, slowOwned, held: [note, held].filter(Boolean).join(' ') || null });
        };
        let said = judge();
        if (said.verdict === 'green') { await settleGreen(); return; }

        if (!suite.green && !suite.held) kept = await preserve();
        if (said.verdict !== 'red') { await undecided(said.code, { bound }); return; }
        const record = mergeHold.read(key);
        const alone = trigger === 'merge' || !!(record && !record.unreadable && record.merges.length === 1);
        if (expect !== merge.sha || !alone) { await undecided('red-reverify', { bound }); return; }

        let common = [];
        let once = [];
        if (suite.decidedBy !== 'box' && !ctx.forceHome && (suite.fallback || trigger === 'boot')) {
          first = suite;
          this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} post-merge suite red on this host (${defuseSenderLines(failingOf(first))}) — measured once more before a revert` });
          suite = await this._remeasureLanded(ctx, outside);
          if (ctx.own !== false) this._stampSuiteProvenance(team, ticketId, 'postMerge', suite);
          bound = await readBound();
          said = judge();
          if (said.verdict === 'green') {
            await settleGreen(oneLineOf(`Likely flake: ${redNames(first)}. The first run on this host failed (${first.summary}) and a second run of the same commit passed.${kept && kept.ok ? ` Output of the first run: ${kept.path}.` : ''}`));
            return;
          }
          if (!suite.green && !suite.held) {
            const again = await preserve();
            if (again.ok && kept && kept.ok) first.keptAt = kept.path;
            if (again.ok || !(kept && kept.ok)) kept = again;
          }
          const ofFirst = this._checkoutNames(first.failingNames, site, site);
          const ofSecond = this._checkoutNames(suite.failingNames, site, site);
          const names = new Set(ofFirst);
          common = said.verdict === 'red' ? ofSecond.filter((n) => names.has(n)) : [];
          once = [...new Set([...ofFirst, ...ofSecond])].filter((n) => !common.includes(n));
          if (!common.length) {
            await undecided(said.verdict === 'red' ? 'red-then-other' : 'red-then-undecided', { bound, again: said.code });
            return;
          }
        }
        const twice = first ? `\nMeasured twice: the first run on this host also failed (${first.summary}, FAILING: ${redNames(first)}${first.keptAt ? `; output at ${first.keptAt}` : ''}). Failing in both runs: ${capNames(common)}` : '';

        const failing = first ? common : suite.failingNames || [];
        let before = merge.headBefore ? mergeHold.lastResult(key, merge.headBefore) : null;
        const measured = before ? null : await this._measurePreMerge(ctx, outside);
        if (measured) {
          pre = measured.suite;
          bound = await readBound();
          said = mergeHold.postMergeVerdict(suite, bound);
          if (said.verdict !== 'red') { await undecided(said.code, { bound }); return; }
          if (!measured.before) { await undecided('pre-merge-unmeasured', { bound, failing, why: measured.why }); return; }
          before = measured.before;
        }
        const onRecord = this._checkoutNames(before.failing, site, site);
        if (failing.length && [first, suite].every((s) => !s || s.namesComplete) && this._checkoutNames(failing, site, site).every((n) => onRecord.includes(n))) {
          await undecided('trunk-red', { bound, failing, before, once });
          return;
        }
        const preNote = measured ? `\nNo suite result for ${target} at ${sha12(merge.headBefore)}, the commit it was merged onto, was on record, so the suite ran there before the revert${measured.where ? `,${measured.where}` : ''}: ${pre.summary}${before.failing.length ? `, FAILING: ${redNames(pre)}` : ''}.` : '';

        // The revert rewrites the shared checkout like the merge, so it takes the same lock gate.
        const holder = this._suiteLockHolder(team);
        if (holder && ![suite, pre].some((s) => s && s.runnerPid === holder.pid)) { await undecided('revert-blocked', { bound, holder }); return; }
        bound = await readBound();
        said = mergeHold.postMergeVerdict(suite, bound);
        if (said.verdict !== 'red') { await undecided(said.code, { bound }); return; }
        rev = await gitWorktree.revertCommit(site, merge.sha)
          .catch((e) => ({ ok: false, error: e.message }));
        if (!rev.ok) { await undecided('revert-failed', { bound, rev }); return; }
        if (!(await this._sameTree(site, rev.sha, merge.headBefore))) { await undecided('head-moved', { bound, rev }); return; }
        const held = this._releaseMergeHold(key, {
          how: 'reverted', by: 'ticket-loop', tip: rev.sha,
          result: { sha: rev.sha, at: before.at, failing: before.failing },
        });
        this._tellHoldRun(ctx, () => `the suite FAILS on ${target} at ${sha12(expect)}, which is merge ${sha12(merge.sha)} of ${merge.ticket} — ${suite.summary}, FAILING: ${failingOf(suite)}.${twice ? `${twice}.` : ''} The merge was REVERTED as ${sha12(rev.sha)}${held ? `. ${held}` : `, and ${target} is no longer held.`}${preNote}`);
        if (ctx.own === false) return;
        const after = this._loadTicket(team, ticketId);
        const branchRef = await gitWorktree.refState(team.root, `refs/heads/${branch}`).catch(() => 'unknown');
        const closedOut = !!(after && after.closedOut);
        const branchFate = closedOut && branchRef === 'unknown'
          ? `the state of branch ${branch} could not be checked (git failed) after an accept (${after.acceptedBy || 'the lead'}) closed the ticket out while the suite ran`
          : closedOut && branchRef === 'gone'
            ? `the branch was DELETED by an accept (${after.acceptedBy || 'the lead'}) that closed the ticket out while the suite ran — restore it with \`git -C ${team.root} branch ${branch} ${merge.sha}^2\``
            : 'the branch is untouched';
        if (ctx.hold) this._stampMergeWaiting(team, ticketId, null);
        this._stampMergeError(team, ticketId, 'suite');
        this._escalateTicket(team, ticketId, 'merge: suite',
          `the suite FAILS on ${target} after the merge — ${suite.summary}${this._suiteWhere(suite)}\nFAILING: ${suite.failing || '(the runner reported no test names)'}${twice}${preNote}`
            + (envDroppedLine(suite.envDropped) ? `\n${envDroppedLine(suite.envDropped)}` : ''),
          `merged ${branch} as ${merge.sha}, ran the suite in ${site}, then REVERTED the merge (${rev.sha}) — ${target} is back at the tree of ${sha12(merge.headBefore)} and ${branchFate}`
            + (kept.ok
              ? ` Full output (assertion text, diff and stack) preserved at ${kept.path} — read it instead of re-running, which would measure the reverted tree.`
              : ` The failing output could not be preserved (${kept.error}).`)
            + (held ? ` ${held}` : ''));
      } catch (e) {
        await undecided('unexpected', { rev, error: e && e.message ? e.message : String(e) });
      }
    },

    async _measurePreMerge(ctx, outside) {
      const { team, key, merge, site, target } = ctx;
      const sha = merge.headBefore;
      const out = { suite: null, before: null, why: null, where: '' };
      let passed;
      let tree;
      const no = (why) => Object.assign(out, { why: passed ? `${why}. The scratch checkout was ${tree}, not ${passed}, whose folder is not writable` : why });
      if (!sha) return no('git could not name that commit');
      const spent = (mergeHold.read(key) || {}).preMerge;
      if (spent && spent.sha === sha && spent.ended) return no(`the one run this hold gets there ended at ${isoTime(spent.ended)} with no usable result: ${spent.why}`);
      const leaf = `pre-merge-${sha12(merge.sha)}`;
      const mark = (preMerge) => mergeHold.update(key, (r) => (mergeHold.mine(r) ? { ...r, preMerge } : null));
      const drop = () => gitWorktree.removeWorktree(tree, { repo: key.repo }).catch((e) => ({ ok: false, error: e.message }));
      try {
        ({ dir: tree, passed } = await this._scratchPlace(team, leaf));
        out.where = passed ? ` in scratch checkout ${tree}` : '';
        const marked = mark({ sha, tree });
        if (!marked.ok) return no(`the merge hold could not be updated (${marked.error})`);
        const clear = await drop();
        if (!clear.ok) return no(`${tree} is in the way (${clear.error})`);
        const co = await gitWorktree.checkoutDetached({ repoTop: site, dir: tree, ref: sha });
        if (!co.ok) return no(`no scratch checkout of it could be made (${co.error})`);
        for (const w of this._linkSetupPaths(this._teamNow(team).team, tree)) log.warn('worktree', `pre-merge checkout ${tree}: ${w}`);
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${merge.ticket} post-merge suite red on ${target} — the suite now runs on ${sha12(sha)}, the commit it was merged onto, before a revert` });
        const suite = await this._remeasureLanded(ctx, { ...outside, ...(ctx.forceHome ? { forceHome: true } : {}) }, { cwd: tree, preMerge: true, site });
        const at = await gitWorktree.headSha(tree);
        const d = await gitWorktree.isDirty(tree).catch(() => null);
        Object.assign(suite, { head: { branch: null, head: co.sha }, headEnd: { branch: null, head: at } });
        const { verdict, code } = mergeHold.postMergeVerdict(suite, { expect: sha, before: co.sha, after: at, now: at, branchOk: true, dirty: d && d.ok ? d.dirty : true });
        out.suite = suite;
        if (verdict === 'green' || (verdict === 'red' && suite.namesComplete)) {
          const result = { sha, at: Date.now(), failing: verdict === 'green' ? [] : mergeHold.keptNames(this._checkoutNames(suite.failingNames, tree, site)) };
          const kept = mergeHold.recordResult(key, { merge, by: ctx.by || 'ticket-loop', result });
          if (!kept.ok) no(`its result could not be recorded (${kept.error})`);
          out.before = { at: result.at, ticket: merge.ticket, failing: result.failing, where: out.where };
        } else if (verdict === 'red') no(`it failed (${suite.summary}, FAILING: ${redNames(suite)}) and its list of failing tests may be incomplete`);
        else no(suite.held ? heldFor(suite) : suite.ran ? `${suite.summary}, but ${code}` : suite.error || code);
        if (suite.ran) mark({ sha, tree, ended: Date.now(), why: out.why });
        return out;
      } catch (e) {
        return no(`it threw (${e && e.message ? e.message : String(e)})`);
      } finally {
        const rm = tree ? await drop() : { ok: true };
        if (!rm.ok) log.warn('ticket', `the pre-merge checkout ${tree} could not be removed: ${rm.error}`);
      }
    },

    async _remeasureLanded(ctx, outside, { cwd = ctx.site, ...how } = { remeasure: true }) {
      const { ticket, key } = ctx;
      const { team } = this._teamNow(ctx.team);
      const ends = mergeHold.owner(this._postMergeCeilings(team).totalMs).deadline;
      mergeHold.update(key, (r) => (mergeHold.mine(r) ? { ...r, owner: { ...r.owner, deadline: ends } } : null));
      const routed = team.testRunner && team.testRunner.peer && team.testRunner.gate === 'on';
      this._stampHomeSuite(team, ticket.id, true, null);
      if ((!routed || outside.forceHome) && deps.hostHold && deps.hostHold.active()) return { ran: false, green: false, held: true, heldCode: 'restart', noRunner: true };
      return this._runTicketSuite(team, ticket, cwd, { merge: true, runnerRetry: ctx.runnerRetry, ...how, ...(ctx.hold ? { recovery: true } : {}), ...outside }, how.preMerge ? null : ctx.mergeEnv)
        .catch((e) => ({ ran: false, green: false, error: `the run threw: ${e && e.message ? e.message : String(e)}` }));
    },

    async _sameTree(cwd, a, b) {
      const tree = async (ref) => {
        const r = ref ? await gitWorktree.git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]).catch(() => null) : null;
        return r && r.ok ? r.stdout.trim() : null;
      };
      const [ta, tb] = [await tree(a), await tree(b)];
      return !!ta && ta === tb;
    },

    _releaseMergeHold(key, how) {
      const r = mergeHold.release(key, { ...how, when: mergeHold.mine });
      if (r.ok) { this._wakeHeldMerges(key.file); return null; }
      const left = mergeHold.read(key);
      log.warn('ticket', `merge hold on ${key.ref} was not released as ${how.how}: ${r.error}`);
      return left && (mergeHold.mine(left) || !mergeHold.ownerLive(left)) ? `The merge hold on ${shortRef(key.ref)} could not be ended (${r.error}), so the next merge onto it waits: [agent:task unhold ${((left.merges || [])[0] || {}).ticket || '<id>'}] <reason> ends it.` : null;
    },

    async _keepUnverifiedMerge(ctx, { code, expect, suite = null, first = null, again = null, kept = null, bound = null, holder = null, rev = null, error = null, failing = [], once = [], before = null, pre = null, why = null }) {
      const { team, ticket, key, merge, target, site, trigger } = ctx;
      const ticketId = ticket.id;
      const now = Date.now();
      const { runnerMs, homeMs } = this._postMergeCeilings(team, (ctx.runnerRetry || {}).runner);
      const limit = Math.ceil(homeMs / 60000);
      const elapsedMs = Math.max(0, now - (merge.mergedAt || now));
      const route = postMergeRoute(suite);
      const tip = await gitWorktree.revParse(site, `refs/heads/${target}`).catch(() => null);
      const facts = { suite: suite || {}, first, again, merge, kept, bound: bound || {}, holder, rev, error, failing, once, before, why, target, site, root: team.root, tip, expect, limit };
      const detail = UNVERIFIED_CAUSES[code](facts);
      const reverted = !!(rev && rev.ok);
      const runOf = (s, as, was) => ({
        at: now, trigger: as, by: ctx.by || 'ticket-loop', route: s && s.held ? 'none' : s && s.decidedBy === 'box' ? 'box' : 'home',
        tested: (s && !s.held && s.head && s.head.head) || null, headEnd: (s && s.headEnd && s.headEnd.head) || null,
        outcome: s && s.ran ? (s.green || s.slowOnly ? 'green' : 'red') : 'undecided', code: was,
        summary: (s && (s.summary || s.error)) || error || null, ref: (s && s.box && s.box.jobId) || null,
        ...(s && s.measured ? { failing: s.measured } : {}),
        ...(s && s.noRunner ? { noRunner: true } : {}),
        ...(ctx.reason ? { reason: ctx.reason } : {}),
      });
      const ended = first ? [runOf(first, trigger, 'red'), runOf(suite, 'remeasure', code)] : [runOf(suite, trigger, code)];
      if (pre) ended.push(runOf(pre, 'pre-merge', `on ${sha12(merge.headBefore)}`));
      const cause = {
        code, at: now, route, elapsedMs, runnerMs, homeMs, detail,
        ...(code === 'head-moved' || again === 'head-moved' ? { headWas: (bound || {}).before || null, headIs: (bound || {}).now || null } : {}),
      };
      const upd = mergeHold.update(key, (r) => (mergeHold.mine(r) ? {
        ...r, state: 'unverified', cause: { ...cause, ...holdAskerKept(r, ctx.by) }, runs: [...(r.runs || []), ...ended],
        merges: r.merges.map((m) => (m && m.ticket === merge.ticket && !m.sha ? { ...m, ...merge } : m)),
      } : null));
      const left = upd.ok ? upd.record : mergeHold.read(key);
      const ours = !!left && (left.unreadable || mergeHold.mine(left) || left.merges.some((m) => m && m.sha === merge.sha));
      const record = ours ? left : null;
      if (!upd.ok) log.warn('ticket', `merge hold on ${key.ref} could not be marked unverified (${code}): ${upd.error}`);
      const runs = record && Array.isArray(record.runs) && record.runs.length ? record.runs : ended;
      const output = kept && kept.ok ? ` Full output preserved at ${kept.path}.` : '';
      const notEnded = (id) => `the suite run on ${target} did not end its hold: ${detail}. Route: ${route}.${output} ${record ? holdWayOut({ ticketId: id, record, target, live: false }) : `The hold it was for is gone (${upd.error}).`}`;
      this._tellHoldRun(ctx, notEnded);
      if (ctx.own === false) return;
      if (ctx.hold) {
        const row = this._loadTicket(team, ticketId);
        if (!row || row.state !== 'done' || row.closedOut) {
          log.info('ticket', `the verify of ${key.ref} did not decide and ${ticketId} is ${row ? row.state : 'not on the board'} — its row was left alone`);
          this._tellHoldRun({ ...ctx, own: false, asked: null }, notEnded);
          return;
        }
        this._stampMergeWaiting(team, ticketId, null);
      }
      const { undo, verbs } = holdRecoveryParts({ ticketId, target, site, sha: merge.sha });
      const recovery = !record ? `run the suite in ${site} yourself.${reverted ? '' : ` To undo the merge instead: ${undo}.`}`
        : reverted ? verbs
          : ['revert-failed', 'revert-blocked'].includes(code) ? `undo the merge: ${undo}${holder ? ', once that suite finishes' : ''}, then verify or unhold. ${verbs}`
            : `${code === 'restart' ? 'The next start of the app runs the suite again by itself. If the restart is dropped, it does not. ' : code === 'trunk-red' ? `A fix that lands through the loop needs the hold ended first; the next merge is then compared with this result. ` : ''}${verbs} To undo the merge instead: ${undo}, then verify or unhold.`;
      if (record) this._stampMergeHold(team, ticketId, { ref: key.ref, sha: merge.sha, cause: code, since: record.since || now });
      this._stampMergeError(team, ticketId, 'unverified');
      const at = tip ? `${sha12(tip)}, which is ${tip === merge.sha ? 'that merge' : 'NOT that merge'}` : 'a commit git could not name';
      const env = suite ? envDroppedLine(suite.envDropped) : null;
      this._escalateTicket(team, ticketId, 'merge: unverified',
        `the post-merge suite for merge ${sha12(merge.sha)} of ${merge.branch} on ${target} did not decide: ${detail}. Route: ${route}. `
          + `Elapsed: ${Math.round(elapsedMs / 60000)} min since the merge landed. Ceilings: ${runnerMs ? `runner ${Math.ceil(runnerMs / 60000)} min, ` : ''}this host ${limit} min (of which up to ${Math.round(TICKET_SUITE_LOCK_WAIT_MS / 60000)} min is lock wait). `
          + `${target} is at ${at}.`
          + (kept && kept.ok ? `\nFull output (assertion text, diff and stack) preserved at ${kept.path} — read it.` : kept ? `\nThe output could not be preserved (${kept.error}).` : '')
          + (env ? `\n${env}` : ''),
        `merged ${merge.branch} as ${sha12(merge.sha)}; ${runs.map((r) => `${r.route === 'none' ? `${r.noRunner ? '' : 'got no result from the runner and '}ran nothing on this host (${r.trigger})` : `ran the suite (${r.trigger}, ${r.route})`}: ${r.outcome}, ${r.code}`).join('; ')}. `
          + (reverted ? `The merge was reverted as ${rev.sha ? sha12(rev.sha) : 'a commit git could not name'}` : 'Nothing was reverted') + ' and no result is claimed. '
          + (record ? `Merges onto ${target} are held for every team on this repository until it is verified.`
            : left ? `The hold on this merge is gone, and ${target} is held for another one: ${mergeHoldLine(left, now)}.`
              : `The merge hold is gone (${upd.error}), so merges onto ${target} are NOT held.`),
        { recovery });
    },

    async _settleLandedMerge(ctx, { suite = null, slowOwned: mergeSlowOwned = [], held = null }) {
      const { team, ticket, merge, target, landedOn, mergeStartedAt } = ctx;
      const merged = { ...(ctx.merged || {}), sha: merge.sha, headBefore: merge.headBefore };
      const ticketId = ticket.id;
      const { branch } = merge;
      const rounds = merge.reviewRound;
      const staged = !!ticket.staging;
      const slowPass = !!(suite && suite.ran && suite.slowOnly);
      const during = ctx.candidate ? 'while the tested merge was published' : 'while the post-merge suite ran';
      try {
        this._stampMergeError(team, ticketId, null);
        // The range is headBefore..sha, what this merge added, not what the branch carries: they differ
        // when the trunk already had the entry.
        const changelog = await this._mergeTouchedChangelog(team, merged.headBefore, merged.sha);
        // Close out before the notice, which reports the final state, and re-read the row since a suite
        // has run; wrapped so a throw costs the close-out, not the notice.
        let closeOut = null;
        try {
          const fresh = ticketsStore.loadForSave(team.root);
          const row = fresh.find((t) => t.id === ticketId);
          // state before acceptedAt: a reopened row can still carry an older acceptedAt.
          const rejectedSince = !!row && this._verdictRejectedSince(row, landedOn);
          const reopened = row && (row.state !== 'done' || rejectedSince);
          const acceptedInFlight = !reopened && row && (row.acceptedAt || row.closedOut);
          const duringSuite = !!(row && ((row.acceptedAt && row.acceptedAt >= mergeStartedAt) || row.closedOut));
          const when = duringSuite ? during : 'before the merge landed';
          // closedOut, not the accepted stamp, picks the sentence: some accept arms stamp yet keep the
          // tree, and calling those a close-out would hide the kept tree.
          const finishedInFlight = acceptedInFlight && !!row.closedOut;
          const who = row && (row.acceptedBy || 'the lead');
          if (reopened) {
            log.info('ticket', `ticket ${ticketId} was reopened (${row.state}) ${during} — the merge stands and the loop tore nothing down`);
          } else if (acceptedInFlight) {
            log.info('ticket', `ticket ${ticketId} was accepted by ${who} ${when} — the loop reports that instead of closing out again`);
          }
          closeOut = !row
            ? { ok: false, closedOut: false, text: `the ticket row for ${ticketId} could not be re-read after the merge` }
            : reopened
              ? { ok: false, closedOut: false, reopened: true, state: rejectedSince ? `rejected, rework round ${row.reworkRound}` : row.state,
                text: `the ticket was reopened (${rejectedSince ? `rejected, rework round ${row.reworkRound}` : row.state}) ${during}, so the seat, worktree and branch were left alone` }
              : finishedInFlight
                ? { ok: true, closedOut: true, already: true,
                  text: `ticket ${ticketId} accepted — ${who} accepted it ${during}` }
                : acceptedInFlight
                  ? { ok: false, closedOut: false, already: true,
                    text: `${who} accepted it ${when}, but that accept did not finish the cleanup `
                      + '(tree or branch kept)' }
                  : await this._closeOutMergedTicket(team, row, fresh, { by: 'ticket-loop' });
        } catch (e) {
          log.error('ticket', `loop close-out for ${ticketId} failed after a green merge: ${e.message}`);
          closeOut = { ok: false, closedOut: false, text: `the loop's close-out threw (${e.message})` };
        }
        const mergedTip = await gitWorktree.revParse(team.root, `${merged.sha}^2`).catch(() => null);
        const branchTip = await gitWorktree.revParse(team.root, branch).catch(() => null);
        this._notifyMergeLanded(team, ticketId, {
          branch, target, sha: merged.sha, rounds, summary: suite ? `${suite.summary}${this._suiteWhere(suite)}` : null, changelog, unioned: merged.unioned, unionedPaths: merged.unionedPaths, regenerated: merged.regenerated, rehomed: merged.rehomed, rehomeFailed: merged.rehomeFailed, closeOut, mergedTip, branchTip,
          slow: slowPass ? suite.slow.filter((n) => !mergeSlowOwned.includes(n)) : null,
          slowOwned: slowPass ? mergeSlowOwned : null, late: suite ? this._suiteLateRed(suite) : null, envLine: suite ? envDroppedLine(suite.envDropped) : null, staged, heldLine: held, testedFirst: !!ctx.candidate, testedWith: ctx.with, restarted: !!ctx.restarted,
        });
      } catch (e) {
        this._stampMergeError(team, ticketId, 'unexpected');
        this._escalateTicket(team, ticketId, 'merge: unexpected', `the close-out after the merge threw: ${e && e.message ? e.message : String(e)}`,
          `the merge commit ${merge.sha} IS on ${target} and ${suite ? `${ctx.candidate ? 'the suite passed on it before the merge' : 'its post-merge suite passed'} (${suite.summary})` : ctx.overridden ? 'the lead ended its hold without a passing run' : 'a staging merge runs no suite after it'}; the loop did not finish closing the ticket out`);
      }
    },

    async _mergeTouchedChangelog(team, base, head) {
      try {
        if (!base || !head) return { known: false, error: 'the merge did not report both ends of its range' };
        const d = await gitWorktree.diffText(team.root, base, head)
          .catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
        if (!d || !d.ok || typeof d.text !== 'string') {
          return { known: false, error: (d && d.error) || 'git diff returned nothing readable' };
        }
        // A non-empty diff with no `diff --git` header is not evidence: a global GIT_EXTERNAL_DIFF
        // emits none, and reading that as no CHANGELOG.md is a false OWED on every merge.
        if (d.text.trim() && !/^diff --git /m.test(d.text)) {
          return { known: false, error: 'the diff carried no git headers to read' };
        }
        let present = false;
        try { present = fs.statSync(path.join(team.root, 'CHANGELOG.md')).isFile(); } catch { present = false; }
        const rootChangelog = /^(?:[^\s/]+\/)?CHANGELOG\.md$/;
        const touched = [...d.text.matchAll(/^diff --git (\S+) (\S+)$/gm)]
          .some((h) => rootChangelog.test(h[1]) || rootChangelog.test(h[2]));
        return { known: true, touched, present };
      } catch (e) {
        return { known: false, error: e && e.message ? e.message : String(e) };
      }
    },

    _notifyMergeLanded(team, ticketId, { branch, target = null, sha, rounds, summary, changelog, unioned, unionedPaths = null, regenerated = null, rehomed = null, rehomeFailed = null, closeOut = null, slow = null, slowOwned = null, mergedTip = null, branchTip = null, late = null, envLine = null, staged = false, heldLine = null, testedFirst = false, testedWith = null, restarted = false }) {
      try {
        const into = target || gitWorktree.mergeTargetForSync(team, this._loadTicket(team, ticketId));
        const testedText = testedWith ? `tested before the merge, together with ${testedWith.ticket}, at ${sha12(testedWith.sha)}` : `tested before the merge at ${sha12(sha)}`;
        const collapse = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
        const oneLine = (v) => collapse(v, 300);
        const wideLine = (v) => collapse(v, 600);
        const measured = !!(changelog && changelog.known === true && typeof changelog.touched === 'boolean');
        const changelogLine = measured
          ? (changelog.touched
            // Claim only that the range touched the file, not that an entry was written: a typo fix trips
            // the same header.
            ? `CHANGELOG.md was CHANGED by this merge — the branch touched it, so an entry may already be on ${into}. Look before adding one, or you will write a duplicate.`
            // `=== false`: a result carrying no `present` is not a measured absence.
            : changelog.present === false
              ? `This repo has no CHANGELOG.md at its root — no entry is owed.`
              : `This merge carried no CHANGELOG.md change — an entry is owed only if the change is user-visible (the merge never authors one itself).`)
          // Use diff --stat <sha>^1 <sha>, not show --stat, so the command does not depend on the lead's git config.
          // Wording stays apart from HOLD_RECOVERY's infra arm: hold-recovery-single-source.test.js reads a shared 5-gram as a copy.
          : `CHANGELOG.md: UNKNOWN — the probe did not answer (${oneLine((changelog && changelog.error) || 'no result')}). This is neither of the other two answers: run \`git -C ${team.root} diff --stat ${sha}^1 ${sha}\` before deciding, because a release shipped on the belief that an entry landed ships with no notes.`;
        const landed = this._loadTicket(team, ticketId) || {};
        const stamp = landed.suiteRemeasured;
        const verifyRun = suiteProvenanceOf(landed).verify;
        const bypassed = verifyRun && verifyRun.bypass ? verifyRun : null;
        const closedOutOk = !!(closeOut && closeOut.ok && closeOut.closedOut);
        // A reopen gets its own arm: `Step owed:` names a verb `_taskAccept` refuses.
        const stepLine = closeOut && closeOut.reopened
          ? `Reopened by rework (${closeOut.state}) during the ${testedFirst ? 'merge' : 'post-merge suite'}: the merge is on ${into}, `
            + `nothing was torn down, and the rework round's tree is the one now live. No step is owed here.`
          : closedOutOk
            ? `Closed out: ${wideLine(closeOutDetail(ticketId, closeOut.text))}`
            : `Step owed: \`[agent:task accept ${ticketId}]\` — alone in a reply, no tool call beside it. `
              + `The loop could not close it out: ${wideLine(closeOutDetail(ticketId, (closeOut && closeOut.text) || 'it did not run'))}`;
        const quiet = closedOutOk && !closeOut.already
          && !(mergedTip && branchTip && mergedTip !== branchTip)
          && !(slow && slow.length) && !(slowOwned && slowOwned.length) && !unioned && !(unionedPaths && unionedPaths.length) && !(regenerated && regenerated.length) && !rehomed && !rehomeFailed && !stamp && !bypassed && !late && !envLine && !heldLine
          && measured && (changelog.touched === true || changelog.present === false);
        const unchecked = `No cold review and no suite on ${into} after the merge: staging tickets are checked when the branch is.`;
        const body = quiet
          ? `[ticket ${ticketId} MERGED] ${branch} → ${into} as ${sha} — closed out (${closeOut.remote ? 'standing remote seat not retired' : 'seat retired'}, tree removed, branch deleted)${staged ? `. ${unchecked}` : `; ${rounds} review round(s); suite ${defuseSenderLines(oneLine(summary))}${testedFirst ? `, ${testedText}` : ''}.`}${restarted ? ' The loop completed it after a restart.' : ''}`
          : [
          `[ticket ${ticketId} MERGED] ${branch} → ${into} as ${sha}`,
          ...(mergedTip && branchTip && mergedTip !== branchTip
            ? [`Merged ${branch} at ${mergedTip}, NOT its tip: the branch is now at ${branchTip}, and the commits after ${mergedTip.slice(0, 8)} are not on ${into}.`]
            : []),
          '',
          stepLine,
          '',
          staged && summary == null ? unchecked : summary == null ? `Review rounds: ${rounds}.` : `Review rounds: ${rounds}. Suite ${testedFirst ? testedText : `on ${into} after the merge`}: ${defuseSenderLines(summary)}.`,
          ...(restarted ? ['The loop completed this merge after a restart.'] : []),
          ...(bypassed ? [`Verify passed${this._suiteWhere(bypassed)}.`] : []),
          ...(late ? [defuseSenderLines(late)] : []),
          ...(envLine ? [defuseSenderLines(envLine)] : []),
          ...(heldLine ? [heldLine] : []),
          ...(slowOwned && slowOwned.length ? [`slow gate tripped by tests this diff touched (load-only, 0 failing; merge kept): ${defuseSenderLines(wideLine(slowOwned.join('; ')))}`] : []),
          ...(slow && slow.length ? [`slow gate tripped by tests outside this diff: ${defuseSenderLines(wideLine(slow.join('; ')))}`] : []),
          ...(unioned ? [`${unioned} conflicted with a bullet another ticket merged first; the loop kept BOTH (the earlier one above this ticket's). Read ## Unreleased once before the next release.`] : []),
          ...(unionedPaths && unionedPaths.length ? [`${defuseSenderLines(unionedPaths.join(', '))} conflicted with a change another ticket merged first; the file(s) are on the team's union-paths, so the loop kept BOTH sides (the earlier ticket's first).`] : []),
          ...(regenerated && regenerated.length ? [`${defuseSenderLines(regenerated.map((r) => `${r.file} (rebuilt by npm run ${r.script})`).join(', '))} conflicted with a change another ticket merged first; the file(s) are on the team's regen-paths, so the loop rebuilt them in the would-be merge and the suite ran on the result.`] : []),
          ...(rehomed ? [`${rehomed.file}: a release stamped the section this branch wrote into, so the loop moved its ${rehomed.lines} added line(s) under the current ## Unreleased, after the bullets already there.`] : []),
          ...(rehomeFailed ? [`CHANGELOG.md: this branch's added line(s) are still under a release heading stamped after it was cut — the loop could not move them under ## Unreleased (${defuseSenderLines(oneLine(rehomeFailed))}). Move them by hand before the next release.`] : []),
          ...(stamp ? [`Verify suite was re-measured. First run: ${defuseSenderLines(oneLine(stamp.first)) || 'unrecorded'} (${defuseSenderLines(wideLine(stamp.firstFailing)) || 'no names recorded'}).`] : []),
          changelogLine,
          ...(closedOutOk || (closeOut && (closeOut.reopened || closeOut.tornDown)) ? [] : [`Nothing was torn down: the worktree and the branch are still there. [agent:task accept ${ticketId}] retires them when you are ready.`]),
        ].join('\n');
        this._stampMerged(team, ticketId, sha);
        const r = this._gatedDeliver(team.lead, 'ticket-loop', body, false, `[ticket ${ticketId} MERGED]`);
        if (!(r && (r.queued || r.parked))) {
          log.error('ticket', `ticket ${ticketId} merged as ${sha} but ${team.lead} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
        }
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} merged: ${branch} → ${into}` });
        log.info('intent', `ticket ${ticketId} auto-merged: ${branch} → ${into} as ${sha}`);
      } catch (e) {
        log.error('ticket', `merge notification for ${ticketId} failed: ${e.message}`);
      }
    },

    _carryOutAccept(team, ticketId, landedOn, verdict) {
      let row;
      try { row = this._ticketRow(team, ticketId); } catch (e) {
        this._oweToBoard(team, ticketId, 'what follows its ACCEPT', e, () => this._carryOutAccept(team, ticketId, landedOn, verdict));
        return;
      }
      if (row && row.done === 'report') this._landReportAccept(team, ticketId, landedOn);
      else this._queueAutoMerge(team, ticketId, landedOn, verdict);
    },

    _handleReviewDone(session, body, kept = null) {
      const reply = (msg) => this._injectText(session, `[agent:review-done] ${msg}`, { parkable: true });
      const verdict = String(body == null ? '' : body).trim();
      if (!verdict) { reply('error: a verdict is required — [agent:review-done] <verdict>'); return; }

      const recorded = getPersistence().get(session.name);
      const rec = recorded || kept;
      if (!rec || !rec.ephemeral || !rec.reviewFor) {
        reply('error: review-done is only for an ephemeral reviewer seat spawned by [agent:team-review]');
        return;
      }
      const lead = rec.reviewFor;
      let landedOn = null;
      let stale = null;
      if (rec.reviewTicket) {
        const team = this._teamOfOrNull(session);
        const step = `verdict of ${session.name}`;
        let row = null;
        try { row = team ? this._ticketRow(team, rec.reviewTicket) : null; } catch (e) {
          this._oweToBoard(team, rec.reviewTicket, step, e, () => this._handleReviewDone(session, body, rec));
          return;
        }
        if (team && this._boardOwed) this._boardOwed.delete(this._boardOwedKey(team, rec.reviewTicket, step));
        stale = team ? this._staleVerdictOf(team, row, rec) : null;
        if (!stale) landedOn = this._landVerdictOnTicket(session, rec.reviewTicket, verdict);
        if (landedOn) this._noteHead('accept', team, rec.reviewTicket, landedOn.reviewRound, rec.reviewHead);
      }

      // Booked on the unparsed-verdict arm too (that seat spent money and is reaped), one round past
      // the stamped one since nothing landed to bump the counter.
      let booked = false;
      const bookReview = () => {
        try {
          if (booked || !recorded || !rec.reviewTicket) return;
          booked = true;
          const team = this._teamOfOrNull(session);
          const ticket = team ? this._loadTicket(team, rec.reviewTicket) : null;
          const round = landedOn
            ? Number(landedOn.reviewRound)
            : stale ? stale.round : (Number(ticket && ticket.reviewRound) || 0) + 1;
          const w = this._writeReviewCost(
            session.name, team, ticket, rec, round, landedOn ? landedOn.verdict : null,
            landedOn ? countMustFix(landedOn.mustFix) : null,
          );
          if (!w.ok) {
            log.warn('intent', `ticket ${rec.reviewTicket}: review cost for round ${round} not captured (${w.error}) — the seat is about to be reaped, so this round's spend is unrecoverable`);
          }
        } catch (e) {
          log.error('intent', `ticket ${rec.reviewTicket}: review cost booking threw (${e.message}) — the verdict is already durable and the seat still retires`);
        }
      };

      if (stale) {
        this._discardStaleVerdict(session, rec, stale, verdict);
        this._sendToSession(session.name, 'session:context-action', {
          action: 'retired', name: session.name, disposition: 'discard',
        });
        bookReview();
        this.kill(session.name);
        return;
      }
      if (landedOn) {
        const rework = landedOn.verdict === 'REWORK';
        let written;
        try {
          written = this._writeVerdictBody(session, rec.reviewTicket, landedOn, verdict);
        } catch (e) {
          written = { ok: false, path: null, error: `the verdict body write threw: ${e && e.message ? e.message : String(e)}` };
        }
        const team = this._teamOfOrNull(session);
        if (!rework) this._notifyLeadOfVerdict(session, lead, rec.reviewTicket, landedOn, verdict, written);
        this._broadcast('ipc-message', {
          type: 'review-done', from: session.name, to: rec.reviewTicket, body: `verdict → ticket ${rec.reviewTicket}`,
        });
        log.info('intent', `review-done ${session.name} → ticket ${rec.reviewTicket} (${landedOn.verdict}, round ${landedOn.reviewRound}); retiring (discard)`);
        this._sendToSession(session.name, 'session:context-action', {
          action: 'retired', name: session.name, disposition: 'discard',
        });
        bookReview();
        this.kill(session.name);
        if (landedOn.verdict === 'ACCEPT' && team) this._carryOutAccept(team, rec.reviewTicket, landedOn, verdict);
        if (rework) {
          const dispatch = this._dispatchReworkFromVerdict(team, rec.reviewTicket, landedOn, written);
          if (!dispatch.ok) {
            log.warn('intent', `ticket ${rec.reviewTicket}: REWORK landed but the rework was not dispatched (${dispatch.error}) — the lead's brief says it is owed`);
            if (team) this._recordTicketEvent(team.root, rec.reviewTicket, { kind: 'escalated', by: 'ticket-loop', step: 'rework not sent' });
          }
          if (!dispatch.promotion) this._notifyLeadOfVerdict(session, lead, rec.reviewTicket, landedOn, verdict, written, dispatch);
        }
        return;
      }
      const stopTeam = rec.reviewTicket ? this._teamOfOrNull(session) : null;
      const stopTicket = stopTeam ? this._loadTicket(stopTeam, rec.reviewTicket) : null;
      const stop = stopTicket && ticketInFlight(stopTicket) ? scanVerdict(verdict).stopped : null;
      const notice = stop
        ? `[ticket ${rec.reviewTicket}] the verdict did not land as an ACCEPT: ${stop.why} — line ${stop.line}: "${stop.text.length > 200 ? `${stop.text.slice(0, 200)}…` : stop.text}". Nothing was merged; the ticket stays at review with no reviewer. [agent:task reject ${rec.reviewTicket}] <must-fixes> sends it back for a rework round; [agent:task accept ${rec.reviewTicket}] accepts it yourself (the branch is merged by you, not the loop). The full verdict follows.\n\n${verdict}`
        : verdict;
      const r = this._gatedDeliver(lead, session.name, notice, false);
      if (r && r.error) {
        reply(`error: ${r.error} — verdict NOT delivered, seat kept live; re-fire [agent:review-done] once ${lead} is reachable`);
        return;
      }
      this._broadcast('ipc-message', {
        type: 'review-done', from: session.name, to: lead, body: `verdict → ${lead}`,
      });
      log.info('intent', `review-done ${session.name} → ${lead}; retiring (discard)`);
      this._sendToSession(session.name, 'session:context-action', {
        action: 'retired', name: session.name, disposition: 'discard',
      });
      bookReview();
      this.kill(session.name);
    },

    async _classifyTeamRoot(root) {
      let st = null;
      try { st = fs.statSync(root); } catch { st = null; }
      if (!st) {
        let parentIsDir = false;
        try { parentIsDir = fs.statSync(nodePath.dirname(root)).isDirectory(); } catch { parentIsDir = false; }
        return parentIsDir ? { kind: 'new-absent' } : { kind: null, error: 'parent-missing' };
      }
      if (!st.isDirectory()) return { kind: null, error: 'is-file' };
      let entries = [];
      try { entries = fs.readdirSync(root); } catch { entries = []; }
      if (entries.length === 0) return { kind: 'new-empty' };
      if (!(await gitWorktree.repoToplevel(root))) return { kind: null, error: 'files-no-repo' };
      if (!(await gitWorktree.hasCommit(root))) return { kind: null, error: 'repo-no-commits' };
      return { kind: 'takeover' };
    },

    async _handleTeamCreate(session, intent) {
      const reply = (msg) => this._injectText(session, `[agent:team] ${msg}`, { parkable: true });
      const name = intent.name || null;
      const root = intent.root || null;
      const kitList = () => {
        const lines = kitCatalog();
        return lines.length ? `\n${lines.join('\n')}` : ' none are installed';
      };
      if (intent.kit === '?') {
        reply(`kits:${kitList()}`);
        return;
      }
      if (!name) { reply('error: create needs a team name — [agent:team create <name> root:<abs-path> [lead:<seat>]]'); return; }
      if (!root || !nodePath.isAbsolute(root)) {
        reply(`error: create needs an absolute root — [agent:team create ${name} root:<abs-path>]`);
        return;
      }
      const mode = intent.mode == null ? 'kickstart' : String(intent.mode);
      if (mode !== 'kickstart' && mode !== 'interview') {
        reply(`error: mode "${intent.mode}" is not kickstart or interview — no team was created`);
        return;
      }
      if (intent.shareRootError) {
        reply(`error: ${intent.shareRootError} — no team was created`);
        return;
      }
      const shareRoot = intent.shareRoot === true;
      const doneOpt = intent.done !== undefined ? { done: intent.done } : {};
      let kitDef = null;
      try { kitDef = resolveKit(intent.kit); } catch (err) {
        reply(`error: ${err.message} — no team was created. Kits:${kitList()}`);
        return;
      }
      const cls = await this._classifyTeamRoot(root);
      if (!cls.kind) {
        const refusals = {
          'parent-missing': `error: root ${root} — its parent ${nodePath.dirname(root)} does not exist; `
            + 'Clodex creates the leaf, never the path — no team was created',
          'is-file': `error: root ${root} is a file, not a directory — no team was created`,
          'files-no-repo': `error: root ${root} has files but no git repo — run git init there yourself `
            + '(Clodex will not make a first commit of files it did not create) and re-fire — no team was created',
          'repo-no-commits': `error: root ${root} is a git repo with no commits — `
            + 'make one (git commit --allow-empty -m init) and re-fire — no team was created',
        };
        reply(refusals[cls.error]);
        return;
      }
      const brief = String(intent.body == null ? '' : intent.body).replace(/^\n/, '');
      const hasBrief = brief.trim().length > 0;
      if (!hasBrief && mode === 'interview') {
        reply('error: mode:interview needs a brief body — no team was created');
        return;
      }
      if (hasBrief) {
        const bytes = Buffer.byteLength(brief, 'utf-8');
        if (bytes > TEAM_FILE_BODY_MAX) {
          reply(`error: brief too long (${bytes} > ${TEAM_FILE_BODY_MAX} bytes) — no team was created`);
          return;
        }
      }
      let lead;
      try { lead = defaultLeadSeat(name, intent.lead || null); } catch (err) {
        reply(`error: ${err.message}`);
        return;
      }
      if (hasBrief) {
        const seatName = this._validateSeatName(lead);
        if (!seatName.ok) {
          reply(`error: lead seat ${lead}: ${seatName.error} — no team was created`);
          return;
        }
      }
      try {
        createTeam({ name, root, lead, kit: intent.kit, shareRoot, ...doneOpt, dryRun: true });
      } catch (err) {
        reply(`error: ${err.message}`);
        return;
      }
      if (cls.kind !== 'takeover') {
        if (cls.kind === 'new-absent') {
          try { fs.mkdirSync(root); } catch (err) {
            reply(`error: could not create ${root} (${err.message}) — no team was created`);
            return;
          }
        }
        const init = await gitWorktree.initRepo(root);
        if (!init || !init.ok) {
          reply(`error: could not git init ${root} (${(init && init.error) || 'unknown'}) — no team was created`);
          return;
        }
      }
      const rootClause = cls.kind === 'takeover' ? '(existing repo, untouched)' : "(new, git init'd)";
      const kitRoles = (kitDef && Object.keys(kitDef.roles).length) ? kitDef.roles : STOCK_ROLE_DEFS;
      const roles = hasBrief ? {
        ...kitRoles,
        hand: { ...kitRoles.hand, dispatch: 'worktree' },
      } : undefined;
      let team;
      try {
        team = createTeam({ name, root, lead, roles, kit: intent.kit, shareRoot, ...doneOpt });
      } catch (err) {
        reply(`error: ${err.message}`);
        return;
      }
      const dir = nodePath.join(teamsDir, team.name);
      const kitClause = team.kitSeeded ? ` from kit ${team.kitSeeded}` : '';
      const copiedClause = (Array.isArray(team.templatesCopied) && team.templatesCopied.length
        ? `; templates copied to templates/<role>.json for ${team.templatesCopied.join(', ')}`
        : '')
        + (Array.isArray(team.promptsCopied) && team.promptsCopied.length
          ? `; prompts copied to prompts/system/<role>.md for ${team.promptsCopied.join(', ')}`
          : '');
      if (hasBrief) {
        const res = teamPromptSave(this._teamFileDeps(), team.name, 'append', 'team-project', brief);
        if (!res.ok) {
          try { fs.unlinkSync(nodePath.join(dir, 'team.json')); } catch {}
          try { fs.unlinkSync(nodePath.join(dir, 'roster.json')); } catch {}
          try { fs.rmdirSync(nodePath.join(dir, 'prompts', 'append')); } catch {}
          for (const r of (Array.isArray(team.promptsCopied) ? team.promptsCopied : [])) {
            try { fs.unlinkSync(nodePath.join(dir, 'prompts', 'system', `${r}.md`)); } catch {}
          }
          try { fs.rmdirSync(nodePath.join(dir, 'prompts', 'system')); } catch {}
          try { fs.rmdirSync(nodePath.join(dir, 'prompts')); } catch {}
          for (const r of (Array.isArray(team.templatesCopied) ? team.templatesCopied : [])) {
            try { fs.unlinkSync(nodePath.join(dir, 'templates', `${r}.json`)); } catch {}
          }
          try { fs.rmdirSync(nodePath.join(dir, 'templates')); } catch {}
          for (const c of (Array.isArray(team.execCopied) ? team.execCopied : [])) {
            try { fs.unlinkSync(nodePath.join(dir, 'exec', `${c}.json`)); } catch {}
          }
          try { fs.rmdirSync(nodePath.join(dir, 'exec')); } catch {}
          try { fs.rmdirSync(dir); } catch {}
          this._refreshAppMenuQuietly();
          reply(`error: could not save the brief (${res.error}) — no team was created; `
            + `re-fire [agent:team create ${name} root:${root}${intent.lead ? ` lead:${intent.lead}` : ''}`
            + `${intent.mode ? ` mode:${intent.mode}` : ''}${intent.kit ? ` kit:${intent.kit}` : ''}] with the brief`);
          return;
        }
      }
      try { if (typeof refreshAppMenu === 'function') refreshAppMenu(); } catch {}
      if (hasBrief) {
        const head = `team "${team.name}" created${kitClause} — root ${team.root} ${rootClause}, lead ${team.lead}, dir ${dir}; `
          + `hand takes a branch + worktree + seat per ticket; brief saved to prompts/append/team-project.md${copiedClause}`;
        const isNew = cls.kind !== 'takeover';
        const rootArm = isNew
          ? `You are the lead of team ${team.name}. This is your first turn. Root ${team.root} is a NEW project — `
            + 'Clodex created and git-init\'d it, and it is empty apart from one empty commit. Follow '
            + '"First turn on a fresh team" in your prompt.'
          : `You are the lead of team ${team.name}. This is your first turn. Root ${team.root} is an EXISTING `
            + 'project you are taking over — Clodex touched none of its files. Follow "First turn on a fresh team" '
            + 'in your prompt.';
        const opener = mode === 'interview'
          ? `${rootArm} The brief is a STARTING POINT another agent wrote from a few words of the operator's, `
            + 'not a spec: follow the INTERVIEW arm of "First turn on a fresh team" — ask before you file.'
          : rootArm;
        const onReply = (msg) => {
          if (/^ok: spawned/.test(msg)) {
            const bare = msg.match(/lead role template "[^"]*" not installed, spawned with no template/);
            if (bare) {
              reply(`${head}; ${team.lead} spawned in the root WITHOUT its template (${bare[0]}) `
                + '— NOT briefed: the brief composes only through that template; install it and respawn.');
              return;
            }
            const briefedClause = mode === 'interview'
              ? 'and briefed (interview mode: it will ask the operator before filing a ticket).'
              : 'and briefed.';
            const leadTemplate = (team.roles && team.roles.lead && team.roles.lead.template) || DEFAULT_LEAD_TEMPLATE;
            reply(`${head}; ${team.lead} spawned in the root on template ${leadTemplate} ${briefedClause} `
              + `Ask ${team.lead} for your first ticket.`);
            this._deliverParkedActive(team.lead, session.name, opener, 'dm');
            return;
          }
          reply(`${head}; ${team.lead} could NOT be spawned (${msg.replace(/^error: /, '')}) — the team is on disk; `
            + `re-fire [agent:spawn name:${team.lead} cwd:${team.root}] yourself. `
            + `Then tell it: root is ${isNew ? 'NEW' : 'an EXISTING project (TAKEOVER)'}`
            + `${mode === 'interview' ? ', interview mode' : ''} — the opener is only delivered on a successful spawn.`);
        };
        this._handleSpawnIntent(session, { name: team.lead, cwd: team.root }, { onReply });
        return;
      }
      reply(`team "${team.name}" created${kitClause} — root ${team.root}, lead ${team.lead}, dir ${dir}${copiedClause}. `
        + 'Next: spawn the lead in that root, then [agent:team role-add …] from it.');
    },

    _handleTeam(session, intent) {
      if (intent.sub === 'fresh') {
        this._teamFresh(session, intent).catch((e) => log.error('intent', `team fresh: ${(e && (e.code || e.name)) || 'error'}`));
        return;
      }
      const reply = (msg) => {
        if (/^error:/.test(msg)) this.recordMisfire(session, 'bounce', intent, msg);
        this._injectText(session, `[agent:team] ${msg}`, { parkable: true });
      };
      let team;
      try { team = this._teamOf(session); } catch { team = null; }
      if (!team) { reply(this._noTeamError(session)); return; }
      if (team.lead !== session.name) {
        reply(`error: only the team lead (${team.lead}) can edit team metadata`);
        return;
      }
      const name = intent.name || null;
      const BRIEF_MAX = 500;
      try {
        switch (intent.sub) {
          case 'role-add': {
            if (!name) { reply('error: role-add needs a role name — [agent:team role-add <name>] <brief>'); return; }
            const brief = String(intent.body == null ? '' : intent.body).trim();
            if (brief.length > BRIEF_MAX) { reply(`error: brief too long (${brief.length} > ${BRIEF_MAX} chars)`); return; }
            let def = {
              prompt: intent.prompt || null,
              template: intent.template || null,
              brief: brief || null,
            };
            if (intent.dispatch) def.dispatch = intent.dispatch;
            if (intent.cwd) def.cwd = intent.cwd;
            if (intent.account) {
              const acct = this._resolveRoleAccount(intent.account);
              if (!acct.ok) { reply(`error: ${acct.error}`); return; }
              if (acct.label) def.account = acct.label;
            }
            if (intent.idleClear) {
              const ic = this._parseRoleIdleClear(intent.idleClear);
              if (!ic.ok) { reply(`error: ${ic.error}`); return; }
              if (ic.value) def.idleClear = ic.value;
            }
            const stockDef = STOCK_ROLE_DEFS[name];
            const stockSubstituted = !!stockDef && !team.roles[name] && !RESERVED_ROLE_KEYS.has(name)
              && !brief && !intent.prompt && !intent.template && !intent.dispatch && !intent.cwd
              && !intent.account && !intent.model && !intent.effort && !intent.idleClear;
            if (stockSubstituted) def = { ...stockDef };
            let addClause = '';
            let addUndo = null;
            if (intent.model) {
              const derived = this._deriveRoleModelTemplate(team, name, intent);
              if (!derived.ok) { reply(`error: ${derived.error}`); return; }
              def.template = name;
              addClause = derived.clause;
              addUndo = derived.undo;
            }
            if (intent.effort) {
              const derivedE = this._deriveRoleEffortTemplate(team, name, intent.model ? { ...intent, template: name } : intent);
              if (!derivedE.ok) { if (addUndo) addUndo(); reply(`error: ${derivedE.error}`); return; }
              def.template = name;
              addClause += derivedE.clause;
              const priorUndo = addUndo;
              addUndo = () => { derivedE.undo(); if (priorUndo) priorUndo(); };
            }
            let added;
            try { added = addRole(team.name, name, def); }
            catch (err) { if (addUndo) addUndo(); throw err; }
            const addCopied = (Array.isArray(added && added.templatesCopied) && added.templatesCopied.length
              ? `; templates copied to templates/<role>.json for ${added.templatesCopied.join(', ')}`
              : '')
              + (Array.isArray(added && added.promptsCopied) && added.promptsCopied.length
                ? `; prompts copied to prompts/system/<role>.md for ${added.promptsCopied.join(', ')}`
                : '');
            reply(`role "${name}" added to ${team.name}${addClause}${addCopied}${stockSubstituted ? ' (stock definition)' : ''}`);
            return;
          }
          case 'role-set': {
            if (!name) { reply('error: role-set needs a role name — [agent:team role-set <name>] <brief>'); return; }
            const brief = String(intent.body == null ? '' : intent.body).trim();
            if (brief.length > BRIEF_MAX) { reply(`error: brief too long (${brief.length} > ${BRIEF_MAX} chars)`); return; }
            const patch = {};
            if (brief) patch.brief = brief;
            if (intent.prompt) patch.prompt = intent.prompt;
            if (intent.template) patch.template = intent.template;
            if (intent.dispatch) patch.dispatch = intent.dispatch;
            if (intent.cwd) patch.cwd = intent.cwd;
            if (intent.account) {
              const acct = this._resolveRoleAccount(intent.account);
              if (!acct.ok) { reply(`error: ${acct.error}`); return; }
              patch.account = acct.label || '';
            }
            if (intent.idleClear) {
              const ic = this._parseRoleIdleClear(intent.idleClear);
              if (!ic.ok) { reply(`error: ${ic.error}`); return; }
              patch.idleClear = ic.value;
            }
            let setClause = '';
            let setUndo = null;
            if (intent.model) {
              const derived = this._deriveRoleModelTemplate(team, name, intent);
              if (!derived.ok) { reply(`error: ${derived.error}`); return; }
              patch.template = name;
              setClause = derived.clause;
              setUndo = derived.undo;
            }
            let ownDerivedTemplate = false;
            if (intent.effort) {
              const derivedE = this._deriveRoleEffortTemplate(team, name, intent.model ? { ...intent, template: name } : intent);
              if (!derivedE.ok) { if (setUndo) setUndo(); reply(`error: ${derivedE.error}`); return; }
              patch.template = name;
              ownDerivedTemplate = derivedE.reserved;
              setClause += derivedE.clause;
              const priorUndo = setUndo;
              setUndo = () => { derivedE.undo(); if (priorUndo) priorUndo(); };
            }
            if (name === 'lead' && patch.template) {
              const leadShape = this._templateShape(patch.template, team);
              const over = leadShape ? clampToGrantor({ ...(getPersistence().get(session.name) || {}), grantable: null }, leadShape).dropped : [];
              if (over.length) {
                if (setUndo) setUndo();
                reply(`error: template "${patch.template}" grants ${over.join(', ')}, which ${session.name} does not hold — only the operator can give the lead role more than its seat holds`);
                return;
              }
            }
            let savedTeam;
            try {
              if (ownDerivedTemplate) savedTeam = setRole(team.name, name, patch, { ownDerivedTemplate: true });
              else savedTeam = setRole(team.name, name, patch);
            }
            catch (err) { if (setUndo) setUndo(); throw err; }
            const idleSeats = 'idleClear' in patch ? this._syncRoleIdleClear(team, savedTeam, name) : [];
            if (idleSeats.length) setClause += `; idle clear applied to ${idleSeats.join(', ')}`;
            reply(`role "${name}" updated on ${team.name}${setClause}`);
            return;
          }
          case 'role-rm': {
            if (!name) { reply('error: role-rm needs a role name — [agent:team role-rm <name>]'); return; }
            const used = this._roleInUse(team, name);
            if (used.seats.length || used.tickets.length) {
              const parts = [];
              if (used.seats.length) parts.push(`seat(s): ${used.seats.join(', ')}`);
              if (used.tickets.length) parts.push(`in-flight ticket(s): ${used.tickets.join(', ')}`);
              reply(`error: role "${name}" is in use — ${parts.join('; ')}; reassign/retire them first`);
              return;
            }
            removeRole(team.name, name);
            reply(`role "${name}" removed from ${team.name}`);
            return;
          }
          case 'role-rename': {
            const from = intent.name || null;
            const to = intent.to || null;
            if (!from || !to) { reply('error: role-rename needs <from> <to> — [agent:team role-rename <from> <to>]'); return; }
            const used = this._roleInUse(team, from);
            if (used.seats.length || used.tickets.length) {
              const parts = [];
              if (used.seats.length) parts.push(`seat(s): ${used.seats.join(', ')}`);
              if (used.tickets.length) parts.push(`in-flight ticket(s): ${used.tickets.join(', ')}`);
              reply(`error: role "${from}" is in use — ${parts.join('; ')}; reassign/retire them first`);
              return;
            }
            renameRole(team.name, from, to);
            reply(`role "${from}" renamed to "${to}" on ${team.name}`);
            return;
          }
          case 'gather': {
            const dry = !!intent.dry;
            const result = gatherTeam(team.name, { dry });
            reply(formatGatherReport(result, { dry }));
            return;
          }
          case 'set-lead': {
            if (!name) { reply('error: set-lead needs a seat name — [agent:team set-lead <seat>]'); return; }
            setLead(team.name, name);
            reply(`lead of ${team.name} is now "${name}"`);
            return;
          }
          case 'roster': {
            reply(this._rosterText(team));
            return;
          }
          case 'bind': {
            this._teamBind(session, team, intent, reply);
            return;
          }
          case 'unbind': {
            this._teamUnbind(session, team, intent, reply);
            return;
          }
          case 'watchdog': {
            if (intent.ms == null || !Number.isFinite(intent.ms)) {
              reply('error: watchdog needs a millisecond number — [agent:team watchdog <ms>]');
              return;
            }
            const m = setTeamWatchdog(team.name, intent.ms);
            const clamp = m.watchdogMs !== intent.ms ? ` (clamped from ${intent.ms})` : '';
            reply(`watchdog set to ${m.watchdogMs}ms on ${team.name}${clamp}`);
            return;
          }
          case 'template-save': {
            const stem = intent.stem || null;
            if (!stem) { reply('error: template-save needs a stem — [agent:team template-save <stem>] <json>'); return; }
            const raw = String(intent.body == null ? '' : intent.body);
            const bytes = Buffer.byteLength(raw, 'utf-8');
            if (bytes > TEAM_FILE_BODY_MAX) { reply(`error: template body too long (${bytes} > ${TEAM_FILE_BODY_MAX} bytes)`); return; }
            let parsed;
            try { parsed = JSON.parse(raw); }
            catch (err) { reply(`error: template body is not JSON (${err.message})`); return; }
            const leadStem = (team.roles && team.roles.lead && team.roles.lead.template) || DEFAULT_LEAD_TEMPLATE;
            const saver = { name: session.name, lead: team.lead, record: getPersistence().get(session.name) || null, holdOnly: stem === leadStem };
            const res = teamTemplateSave(this._teamFileDeps(), team.name, stem, parsed, { saver });
            if (!res.ok) { reply(`error: ${res.error}`); return; }
            this._refreshAppMenuQuietly();
            const execNamed = (res.stripped || []).filter((s) => s !== 'grantable' && s !== 'extraArgs').map((s) => (s === 'execCommands' && Array.isArray(parsed.execCommands) && parsed.execCommands.length
              ? `execCommands (${parsed.execCommands.map(String).join(', ')})` : s));
            const savedIntents = Array.isArray(parsed.intents) ? parsed.intents.map(String) : [];
            const pluginHeld = savedIntents.filter((t) => pluginRowFor(t) && !(res.stripped || []).includes(t));
            const whyStripped = session.name === team.lead ? `which ${session.name} neither holds nor may grant` : 'which only the team lead may carry into a template';
            const corePrivileged = typeof withoutPrivilegedIntentsFor === 'function'
              ? savedIntents.filter((t) => !pluginRowFor(t) && !withoutPrivilegedIntentsFor([t]).length) : [];
            reply(`template "${stem}" saved to ${res.file}${res.mcpIgnored ? ': mcpServers is operator-set; the stored list is unchanged' : ''}`
              + (res.kept ? `; kept ${res.kept.join(', ')} from the template it replaces` : '')
              + (execNamed.length ? `; stripped ${execNamed.join(', ')}, ${whyStripped} — the stored values are unchanged` : '')
              + ((res.stripped || []).includes('grantable') ? '; grantable is operator-only and was ignored' : '')
              + ((res.stripped || []).includes('extraArgs') ? '; extraArgs was ignored: it must be an array of strings' : '')
              + (corePrivileged.length ? `; privileged intents are operator grants a template cannot carry, every spawn drops: ${corePrivileged.join(', ')}` : '')
              + (pluginHeld.length ? `; plugin intents ${pluginHeld.join(', ')} reach a spawned seat only when its spawner holds them or, as its team lead, may grant them` : ''));
            return;
          }
          case 'template-rm': {
            const stem = intent.stem || null;
            if (!stem) { reply('error: template-rm needs a stem — [agent:team template-rm <stem>]'); return; }
            const users = this._rolesNaming(team, 'template', stem);
            if (users.length) {
              reply(`error: template "${stem}" is still named by role(s): ${users.join(', ')} — repoint them with [agent:team role-set …] first`);
              return;
            }
            const res = teamTemplateRemove(this._teamFileDeps(), team.name, stem);
            if (!res.ok) { reply(`error: ${res.error}`); return; }
            this._refreshAppMenuQuietly();
            reply(`template "${stem}" removed from ${res.file}`);
            return;
          }
          case 'prompt-save': {
            const kind = intent.kind || null;
            const stem = intent.stem || null;
            if (!stem) { reply('error: prompt-save needs a kind and a stem — [agent:team prompt-save system|append <stem>] <markdown>'); return; }
            const raw = String(intent.body == null ? '' : intent.body);
            const bytes = Buffer.byteLength(raw, 'utf-8');
            if (bytes > TEAM_FILE_BODY_MAX) { reply(`error: prompt body too long (${bytes} > ${TEAM_FILE_BODY_MAX} bytes)`); return; }
            const res = teamPromptSave(this._teamFileDeps(), team.name, kind, stem, raw);
            if (!res.ok) { reply(`error: ${res.error}`); return; }
            this._refreshAppMenuQuietly();
            reply(`prompt ${kind}/${stem} saved to ${res.file}`);
            return;
          }
          case 'prompt-rm': {
            const kind = intent.kind || null;
            const stem = intent.stem || null;
            if (!stem) { reply('error: prompt-rm needs a kind and a stem — [agent:team prompt-rm system|append <stem>]'); return; }
            const users = kind === 'system' ? this._rolesNaming(team, 'prompt', stem) : [];
            if (users.length) {
              reply(`error: prompt system/${stem} is still named by role(s): ${users.join(', ')} — repoint them with [agent:team role-set …] first`);
              return;
            }
            const res = teamPromptRemove(this._teamFileDeps(), team.name, kind, stem);
            if (!res.ok) { reply(`error: ${res.error}`); return; }
            this._refreshAppMenuQuietly();
            reply(`prompt ${kind}/${stem} removed from ${res.file}`);
            return;
          }
          case 'trunk': {
            this._handleTeamTrunk(team, intent, reply).catch((err) => reply(`error: ${(err && err.message) || err}`));
            return;
          }
          case 'staging': {
            this._handleTeamStaging(team, intent, reply).catch((err) => reply(`error: ${(err && err.message) || err}`));
            return;
          }
          case 'test-roots': {
            this._handleTeamTestRoots(team, intent, reply);
            return;
          }
          case 'union-paths': {
            this._handleTeamUnionPaths(team, intent, reply);
            return;
          }
          case 'regen-paths': {
            this._handleTeamRegenPaths(team, intent, reply);
            return;
          }
          case 'done': {
            this._handleTeamDone(team, intent, reply);
            return;
          }
          case 'merge-lane': {
            this._handleTeamMergeLane(team, intent, reply);
            return;
          }
          case 'merge-batch': {
            this._handleTeamMergeBatch(team, intent, reply);
            return;
          }
          case 'worktrees': {
            this._handleTeamWorktrees(team, intent, reply);
            return;
          }
          case 'hands': {
            this._handleTeamHands(session, team, intent, reply);
            return;
          }
          case 'runner': {
            return this._handleTeamRunner(team, intent, reply, session.name).catch((err) => reply(`error: ${(err && err.message) || err}`));
          }
          case 'sandbox': {
            this._handleTeamSandbox(team, intent, reply, session).catch((err) => reply(`error: ${(err && err.message) || err}`));
            return;
          }
          case 'box': {
            reply(this._handleTeamBox(team, intent, session));
            return;
          }
          case 'exec-grant':
          case 'exec-revoke':
          case 'exec-list': {
            reply(this._handleTeamExecGrant(session, team, intent));
            return;
          }
          default:
            reply(`error: unknown team verb "${intent.sub}" — use role-add | role-set | role-rm | role-rename | set-lead | roster | bind | unbind | watchdog | gather | template-save | template-rm | prompt-save | prompt-rm | sandbox | box | trunk | staging | test-roots | union-paths | regen-paths | done | merge-lane | merge-batch | worktrees | hands | runner | exec-grant | exec-revoke | exec-list | fresh`);
        }
      } catch (err) {
        reply(`error: ${err.message}`);
      }
    },

    _handleTeamExecGrant(session, team, intent) {
      const lead = session.name;
      const io = { fs, path };
      const rec = (n) => { try { return getPersistence().get(n) || null; } catch { return null; } };
      if (intent.sub === 'exec-list') {
        const stems = listTeamJson(io, team, 'exec').map((e) => e.stem);
        const leadRec = rec(lead);
        const delegable = stems.filter((s) => !leadExecRefusal(io, team, leadRec, s));
        let rows = [];
        try { rows = rosterOf(team.name).rows || []; } catch { rows = []; }
        const seats = [...new Set([team.lead, ...rows.map((r) => r.seat)])];
        const lines = [`team ${team.name} exec definitions: ${stems.length ? stems.join(', ') : 'none'}`,
          `you may delegate: ${delegable.length ? delegable.join(', ') : 'none'}${team.leadExecGrants === false ? ' (the operator has switched lead grants off for this team)' : ''}`];
        const staleWhy = (g, sr) => {
          if (team.leadExecGrants === false) return 'lead grants off';
          if (g.by !== team.lead) return `granted by ${g.by}, not the lead`;
          if (g.gen !== (typeof sr.createdAt === 'number' ? sr.createdAt : null)) return 'older seat generation';
          if (!readTeamJson(io, team, 'exec', g.id)) return 'definition gone';
          return leadExecRefusal(io, team, leadRec, g.id) ? 'lead may no longer run it' : 'seat on another team';
        };
        let omitted = 0;
        for (const s of seats) {
          const sr = rec(s);
          const held = this._heldLeadExecGrants(s, sr);
          const stale = [];
          for (const g of (sr && Array.isArray(sr.teamExecGrants) ? sr.teamExecGrants : [])) {
            if (!g || typeof g !== 'object' || typeof g.id !== 'string' || g.team !== team.name || held.ids.includes(g.id)) continue;
            const row = `${g.id} (${staleWhy(g, sr)})`;
            if (!stale.includes(row)) stale.push(row);
          }
          const live = this.sessions.has(s) || !!(sr && sr.class === 'assistant' && sr.archivedAt);
          if (!held.ids.length && !stale.length && !live) { omitted++; continue; }
          lines.push(`- ${s}: ${held.ids.length ? held.ids.join(', ') : 'no lead grants'}${stale.length ? `; not passing: ${stale.join(', ')}` : ''}`);
        }
        if (omitted) lines.push(`${omitted} other roster seat${omitted === 1 ? '' : 's'}, none live, no lead grants`);
        return lines.join('\n');
      }
      const verb = intent.sub;
      const seat = intent.name || null;
      const id = intent.id || null;
      const audit = (outcome) => log.info('team', `${verb} team=${team.name} lead=${lead} seat=${seat || '-'} id=${id || '-'} outcome=${outcome}`);
      const refuse = (why) => { audit(`refused: ${why}`); return `error: ${verb} refused — ${why}`; };
      if (!seat || !id) return refuse(`${verb} needs a seat and a command id — [agent:team ${verb} <seat> <id>]`);
      if (team.leadExecGrants === false) return refuse(`the operator has switched lead grants off for team ${team.name}`);
      if (seat.includes('@')) return refuse(`${seat} is a peer's seat; a lead grants only seats this host stores`);
      if (AGENT_NAME_RE && !AGENT_NAME_RE.test(seat)) return refuse(`"${seat}" is not a seat name`);
      const seatRec = rec(seat);
      if (!seatRec) return refuse(`no stored seat "${seat}" on this host`);
      const held = seat === team.lead ? team : this._leadGrantTeamOf(seat);
      if (!held || held.name !== team.name) return refuse(`${seat} is not on team ${team.name}'s roster`);
      const prior = Array.isArray(seatRec.teamExecGrants) ? seatRec.teamExecGrants.filter((g) => g && typeof g === 'object') : [];
      const mine = (g) => g.id === id && g.team === team.name;
      if (verb === 'exec-revoke') {
        if (!prior.some(mine)) return refuse(`${seat} holds no lead grant of "${id}" from team ${team.name} — operator and template grants are changed in the seat's settings, not here`);
        getPersistence().setTeamExecGrants(seat, prior.filter((g) => !mine(g)));
        audit('revoked');
        return `revoked lead grant of "${id}" from ${seat}${Array.isArray(seatRec.execCommands) && seatRec.execCommands.includes(id) ? ` — ${seat} still holds it as an operator grant` : ''}; it drops from ${seat}'s list at its next [agent:context reload] or respawn`;
      }
      const why = leadExecRefusal(io, team, rec(lead), id);
      if (why) return refuse(why);
      const gen = typeof seatRec.createdAt === 'number' ? seatRec.createdAt : null;
      if (prior.some((g) => mine(g) && g.by === team.lead && g.gen === gen)) { audit('unchanged'); return `${seat} already holds "${id}" by lead grant — nothing changed`; }
      if (Array.isArray(seatRec.execCommands) && seatRec.execCommands.includes(id)) { audit('unchanged'); return `${seat} already holds "${id}" as an operator grant — nothing changed`; }
      getPersistence().setTeamExecGrants(seat, [...prior.filter((g) => !mine(g)), { id, team: team.name, by: lead, at: Date.now(), gen }]);
      audit('granted');
      const def = readTeamJson(io, team, 'exec', id) || {};
      if (seat !== lead) {
        this._deliverMessage(seat, 'team', `team lead ${lead} gave you exec command "${id}" — payload ${payloadForm(def.schema)}. You may invoke it now; it appears in your EXEC COMMANDS list after your next [agent:context reload] or respawn.`, 'dm');
      }
      return `granted "${id}" to ${seat}: it may invoke it now, and sees it in its EXEC COMMANDS list after its next [agent:context reload] or respawn`;
    },

    async _handleTeamTrunk(team, intent, reply) {
      const derived = await gitWorktree.mergeTargetFor({ root: team.root });
      if (!intent.branch) {
        if (team.trunk === TRUNK_HEAD) {
          reply(`trunk of ${team.name} is @head — each ticket merges into the branch the root was on when it started`);
          return;
        }
        reply(team.trunk
          ? `trunk of ${team.name} is "${team.trunk}" (set in team.json; the repo's default would be ${derived ? `"${derived}"` : 'unresolvable'})`
          : `trunk of ${team.name} is ${derived ? `"${derived}"` : 'unresolvable'} (derived from the repo's default branch; not set — [agent:team trunk <branch>] sets it)`);
        return;
      }
      if (intent.branch === TRUNK_HEAD) {
        if (team.staging) {
          reply(`error: ${team.name} has the staging branch "${team.staging}" — an @head trunk cannot sit beside a staging branch; clear it with [agent:team staging off] first`);
          return;
        }
        setTeamTrunk(team.name, TRUNK_HEAD);
        reply(`trunk of ${team.name} set to @head — each ticket merges into the branch the root was on when it started`);
        return;
      }
      const branches = await gitWorktree.localBranches(team.root);
      if (!branches) { reply(`error: could not list the branches of ${team.root}`); return; }
      if (!branches.includes(intent.branch)) {
        const shown = branches.slice(0, 20).join(', ') + (branches.length > 20 ? `, … (${branches.length} in all)` : '');
        reply(`error: no branch "${intent.branch}" in ${team.root} — it has: ${shown || '(no branches)'}`);
        return;
      }
      if (team.staging && intent.branch === team.staging) {
        reply(`error: "${intent.branch}" is the staging branch of ${team.name} — the trunk cannot be the staging branch; clear it with [agent:team staging off] first`);
        return;
      }
      const m = setTeamTrunk(team.name, intent.branch);
      reply(`trunk of ${team.name} set to "${m.trunk}" — accepted tickets now merge into it`);
    },

    async _handleTeamStaging(team, intent, reply) {
      if (intent.branch === 'check') {
        await this._requestStagingCheck(team, reply);
        return;
      }
      if (intent.branch === 'promote') {
        await this._promoteStaging(team, reply);
        return;
      }
      if (!intent.branch) {
        if (!team.staging) {
          reply(`staging of ${team.name}: none set — [agent:team staging <branch>] sets it`);
          return;
        }
        const targetPath = await this._stagingTreeTarget(team, team.staging);
        const s = await teamStaging.stagingSite({ gitWorktree, root: team.root, branch: team.staging, targetPath });
        const where = !s.ok ? `in none yet: ${s.error}`
          : s.where === 'root' ? `in the root checkout ${team.root}`
            : s.where === 'worktree' ? `in the loop's checkout ${s.dir}`
              : s.blocked ? `nowhere yet — blocked: ${targetPath} exists and is not a worktree of ${team.staging}`
                : `in a checkout created at the first staging merge (${targetPath})`;
        const lines = await this._stagingStatusLines(team, team.staging);
        reply([`staging of ${team.name} is "${team.staging}" — [agent:task add <role> staging] cuts a ticket from it and merges it back there; staging merges happen ${where}`, ...lines].join('\n'));
        return;
      }
      const retire = async (old) => {
        if (!old || old === intent.branch) return '';
        const targetPath = await this._stagingTreeTarget(team, old);
        const held = new Set(this._mergesInHand().filter((h) => h.team === team.name).map((h) => h.ticketId));
        let tickets;
        try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
          log.warn('intent', `staging of ${team.name}: the loop's checkout of ${old} was kept, ${boardUnreadText(e)}`);
          return `; kept the loop's checkout of ${old} (${boardUnreadText(e)}, so whether a merge still needs it is not known)`;
        }
        const busy = tickets
          .filter((t) => t.staging === old && (!t.team || t.team === team.name) && (held.has(t.id) || t.mergeWaiting))
          .map((t) => t.id);
        const checking = (Array.isArray(this._mergeHeld) ? this._mergeHeld : []).some((h) => h.check && h.team === team.name && h.branch === old);
        if (busy.length || checking) {
          const what = [busy.length ? `the merge of ${busy.join(', ')}` : null, checking ? 'a staging check' : null].filter(Boolean).join(' and ');
          const s = await teamStaging.stagingSite({ gitWorktree, root: team.root, branch: old, targetPath });
          if (s.ok && s.where === 'worktree') return `; kept the loop's checkout of ${old} at ${s.dir} (${what} is in flight)`;
          return '';
        }
        const r = await teamStaging.retireStagingCheckout({ gitWorktree, root: team.root, branch: old, targetPath });
        if (r.removed) return `; removed the loop's checkout of ${old} at ${r.path}`;
        return r.path ? `; kept the loop's checkout of ${old} at ${r.path} (${r.why})` : '';
      };
      const promoting = team.staging && intent.branch !== team.staging ? teamStaging.openPromotion(ticketsStore.loadForSave(team.root), team.name) : null;
      if (promoting) {
        reply(`error: staging of ${team.name} cannot be ${intent.branch === 'off' ? 'cleared' : 'changed'} while promotion ${promoting.id} is open — it ends merged or stopped, or [agent:task cancel ${promoting.id}] drops it`);
        return;
      }
      if (intent.branch === 'off') {
        const held = ticketsStore.loadForSave(team.root).filter((t) => t.state === 'open' && t.staging && (!t.team || t.team === team.name)).map((t) => t.id);
        if (held.length) {
          reply(`error: staging of ${team.name} cannot be cleared while open tickets are stamped for it: ${held.join(', ')} — close or cancel them first`);
          return;
        }
        const old = team.staging;
        deps.setTeamStaging(team.name, null);
        reply(`staging of ${team.name} cleared${await retire(old)}`);
        return;
      }
      if (team.trunk === TRUNK_HEAD) {
        reply(`error: the trunk of ${team.name} is @head — a staging branch needs a fixed trunk; set one with [agent:team trunk <branch>] first`);
        return;
      }
      const branches = await gitWorktree.localBranches(team.root);
      if (!branches) { reply(`error: could not list the branches of ${team.root}`); return; }
      if (!branches.includes(intent.branch)) {
        const shown = branches.slice(0, 20).join(', ') + (branches.length > 20 ? `, … (${branches.length} in all)` : '');
        reply(`error: no branch "${intent.branch}" in ${team.root} — it has: ${shown || '(no branches)'}`);
        return;
      }
      const trunk = await gitWorktree.mergeTargetFor({ root: team.root, trunk: team.trunk });
      if (trunk && intent.branch === trunk) {
        reply(`error: "${intent.branch}" is the trunk of ${team.name} — the staging branch cannot be the trunk`);
        return;
      }
      const old = team.staging;
      const m = deps.setTeamStaging(team.name, intent.branch);
      reply(`staging of ${team.name} set to "${m.staging}" — [agent:task add <role> staging] now cuts a ticket from it and merges it back there${await retire(old)}`);
    },

    _stagingCheckNow() { return Date.now(); },

    async _stagingStatusLines(team, branch) {
      const out = [];
      const tip = await gitWorktree.revParse(team.root, `refs/heads/${branch}`).catch(() => null);
      const trunk = await gitWorktree.mergeTargetFor({ root: team.root, trunk: team.trunk }).catch(() => null);
      if (!tip || !trunk) {
        out.push(`ahead of the trunk: unknown — ${!tip ? `${branch} does not resolve` : 'no trunk resolves'}`);
      } else {
        const a = await this._stagingAhead(team, branch, trunk, tip);
        if (!a.ok) {
          out.push(`ahead of ${trunk}: unknown — ${a.error}`);
        } else {
          out.push(`${a.count} commit${a.count === 1 ? '' : 's'} ahead of ${trunk}, ${a.ids.length} of them merges of unreviewed tickets${a.ids.length ? ` (${a.ids.join(', ')})` : ''}`);
        }
      }
      const rec = this._readStagingCheck(team);
      const mine = rec && rec.branch === branch ? rec : null;
      let behind = null;
      if (mine && tip) {
        const anc = await gitWorktree.git(team.root, ['merge-base', '--is-ancestor', mine.sha, tip]);
        if (anc.code === 0) {
          const c = await gitWorktree.git(team.root, ['rev-list', '--count', `${mine.sha}..${tip}`]);
          if (c.ok) behind = Number(c.stdout.trim());
        }
      }
      out.push(teamStaging.lastCheckLine(mine, { behind, age: mine ? humanizeAge(this._stagingCheckNow() - Date.parse(mine.at)) : null }));
      return out;
    },

    async _stagingAhead(team, branch, trunk, tip) {
      const n = await gitWorktree.git(team.root, ['rev-list', '--count', `${trunk}..${tip}`]);
      const m = await gitWorktree.git(team.root, ['rev-list', '--merges', '--parents', `${trunk}..${tip}`]);
      if (!n.ok || !m.ok) return { ok: false, error: String((n.ok ? m : n).stderr).trim() };
      let tickets = [];
      try { tickets = ticketsStore.load(team.root); } catch {}
      const ids = teamStaging.unreviewedMerges(tickets, { team: team.name, branch, tips: teamStaging.mergedTips(m.stdout) });
      return { ok: true, count: Number(n.stdout.trim()), ids };
    },

    async _stagingCheckSite(team, branch) {
      const sc = await this._stagingMergeDir(team, branch).catch((e) => ({ ok: false, path: null, error: e.message }));
      if (!sc.ok) return { ok: false, error: `the checkout of the staging branch ${branch} at ${sc.path || 'an unresolved path'} could not be prepared: ${sc.error}` };
      const dirty = await gitWorktree.isDirty(sc.dir).catch((e) => ({ ok: false, error: e.message }));
      if (!dirty.ok) return { ok: false, error: `git could not report the state of the staging checkout ${sc.dir}: ${dirty.error}` };
      if (dirty.dirty) return { ok: false, error: `the staging checkout ${sc.dir} has uncommitted changes, so a suite there would not measure ${branch}` };
      const cur = await gitWorktree.currentBranch(sc.dir).catch((e) => ({ ok: false, error: e.message }));
      if (!cur.ok) return { ok: false, error: `git could not say which branch ${sc.dir} is on: ${cur.error}` };
      if (cur.branch !== branch) return { ok: false, error: `the staging checkout ${sc.dir} is on "${cur.branch}", not ${branch}` };
      return { ok: true, dir: sc.dir };
    },

    async _requestStagingCheck(team, reply) {
      const branch = team.staging;
      if (!branch) {
        reply(`error: staging of ${team.name}: none set — [agent:team staging <branch>] sets the branch a check runs on`);
        return;
      }
      const tipOf = () => gitWorktree.revParse(team.root, `refs/heads/${branch}`).catch(() => null);
      if (!(this._stagingCheckAsked instanceof Set)) this._stagingCheckAsked = new Set();
      const queued = (Array.isArray(this._mergeHeld) ? this._mergeHeld : []).find((h) => h.check && h.team === team.name);
      if (queued || this._stagingCheckAsked.has(team.name)) {
        if (queued && queued.sha) {
          reply(`staging check of ${queued.branch} already running at ${queued.sha.slice(0, 12)} — not queued again`);
        } else {
          const now = await tipOf();
          reply(`staging check of ${queued ? queued.branch : branch} already waiting — it reads the tip when it starts (now ${now ? now.slice(0, 12) : 'unresolved'}); not queued again`);
        }
        return;
      }
      this._stagingCheckAsked.add(team.name);
      try {
        const site = await this._stagingCheckSite(team, branch);
        if (!site.ok) { reply(`error: ${site.error}`); return; }
        const sha = await tipOf();
        if (!sha) { reply(`error: ${branch} does not resolve in ${team.root}`); return; }
        const held = { team: team.name, check: true, branch, sha: null };
        const ended = this._noteChainAsk(team, { kind: 'check', by: team.lead, branch });
        this._onMergeChain(held, `staging check of ${branch}`, () => this._runStagingCheck(team, branch, held).finally(ended));
        reply(`staging check of ${branch} at ${sha.slice(0, 12)} queued`);
      } finally {
        this._stagingCheckAsked.delete(team.name);
      }
    },

    async _promoteStaging(team, reply) {
      const staging = team.staging;
      if (!staging) {
        reply(`error: staging of ${team.name}: none set — [agent:team staging <branch>] sets the branch a promotion takes into the trunk`);
        return;
      }
      if (!(this._promoting instanceof Set)) this._promoting = new Set();
      const open = teamStaging.openPromotion(ticketsStore.loadForSave(team.root), team.name);
      if (open || this._promoting.has(team.name)) {
        reply(open
          ? `error: promotion ${open.id} of ${team.name} is already open — it ends merged or stopped, or [agent:task cancel ${open.id}] drops it`
          : `error: a promotion of ${team.name} is being filed — not filed again`);
        return;
      }
      const boardNow = ticketsStore.loadForSave(team.root);
      const busy = this._mergesInHand().filter((h) => h.team === team.name)
        .map((h) => (h.check ? `the staging check of ${h.branch}` : (boardNow.find((t) => t.id === h.ticketId) || {}).staging ? `the staging merge of ${h.ticketId}` : null))
        .filter(Boolean);
      if (busy.length) {
        reply(`error: ${busy.join(' and ')} is in flight on the merge chain — promote once it lands, so the frozen tip includes it`);
        return;
      }
      this._promoting.add(team.name);
      try {
        const tip = await gitWorktree.revParse(team.root, `refs/heads/${staging}`).catch(() => null);
        if (!tip) { reply(`error: ${staging} does not resolve in ${team.root}`); return; }
        const trunk = await gitWorktree.mergeTargetFor({ root: team.root, trunk: team.trunk }).catch(() => null);
        if (!trunk) { reply(`error: no trunk resolves for ${team.name} — set one with [agent:team trunk <branch>]`); return; }
        const t12 = tip.slice(0, 12);
        const ahead = await this._stagingAhead(team, staging, trunk, tip);
        if (!ahead.ok) { reply(`error: could not count ${staging} against ${trunk}: ${ahead.error}`); return; }
        if (ahead.count === 0) { reply(`error: ${staging} is not ahead of ${trunk} — nothing to promote`); return; }
        const rec = this._readStagingCheck(team);
        if (rec && rec.branch === staging && rec.sha === tip && rec.outcome === 'red') {
          reply(`error: the last staging check of ${staging} at ${t12} is red — fix it on ${staging} first; a tip known red is not promoted`);
          return;
        }
        const mb = await gitWorktree.git(team.root, ['merge-base', '--all', trunk, tip]);
        const bases = mb.ok ? mb.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
        if (bases.length !== 1) {
          reply(`error: ${trunk} and ${staging} need exactly one merge base to promote; git merge-base --all answered: ${mb.ok ? bases.join(' ') || '(nothing)' : (String(mb.stderr).trim() || `exit ${mb.code}`)}`);
          return;
        }
        const base = bases[0];
        const branch = teamStaging.promoteBranch(tip);
        const existing = await gitWorktree.revParse(team.root, `refs/heads/${branch}`).catch(() => null);
        if (existing && existing !== tip) {
          reply(`error: branch ${branch} exists at ${existing.slice(0, 12)}, not at ${t12} — delete or rename it, then promote again`);
          return;
        }
        const inRoot = this._treesInRoot(team) ? this._inRootTreeTarget(team, branch) : null;
        const r = await gitWorktree.createWorktree(team.root, branch, { base: tip, ...(inRoot ? { targetPath: inRoot.targetPath } : {}) })
          .catch((e) => ({ ok: false, error: e.message }));
        if (!r || !r.ok) { reply(`error: the worktree of ${branch} could not be created: ${(r && r.error) || 'unknown'}`); return; }
        if (fs.existsSync(path.join(team.root, 'package.json'))) {
          const e = this._linkWorktreeNodeModules(team.root, r.path);
          if (e) log.warn('worktree', `promotion tree ${r.path}: ${e}`);
        }
        for (const w of this._linkSetupPaths(team, r.path)) log.warn('worktree', `promotion tree ${r.path}: ${w}`);
        const tickets = ticketsStore.loadForSave(team.root);
        const now = Date.now();
        const id = nextTicketId(tickets, Math.max(ticketsStore.readMeta(team.root).maxId, ticketsStore.archiveMaxId(team.root)));
        const title = teamStaging.promotionTitle({ staging, trunk, count: ahead.count, ids: ahead.ids });
        const taskDir = `tasks/promote-${t12}`;
        const report = teamStaging.promotionReport({ staging, tip, base });
        const ticket = {
          id, title, spec: teamStaging.promotionSpec({ title, staging, trunk, tip, base, taskDir }),
          assignee: team.lead, opener: team.lead, state: 'done',
          openedAt: now, closedAt: now, closedBy: team.lead, lastActivityAt: now, nudgedAt: null, startedAt: now,
          ...(team.solo ? {} : { team: team.name }),
          promotion: { staging, tip, base },
          worktree: { path: r.path, branch, baseSha: base, baseBranch: trunk },
          taskDir, report, reportedBy: team.lead,
          rounds: [{ round: 1, report, reportedBy: team.lead, reportedAt: now, verdict: null, mustFix: null, reviewedAt: null, verdictFile: null, diffFile: null, deltaFile: null, headSha: null }],
          loopStep: 'verify', suiteProvenance: { verify: null, postMerge: null },
        };
        recordEvent(ticket, { at: now, kind: 'add', by: team.lead });
        recordEvent(ticket, { at: now, kind: 'done', by: team.lead, round: 1 });
        tickets.push(ticket);
        ticketsStore.save(team.root, tickets);
        this._reconcileTickets(team);
        log.info('intent', `staging promote of ${team.name}: ${id} at ${t12} (${ahead.count} commits since ${base.slice(0, 12)})`);
        this._runTicketLoop(team, id);
        reply(`promotion of ${staging} at ${t12} filed as ${id}: ${ahead.count} commit${ahead.count === 1 ? '' : 's'} since ${base.slice(0, 12)}; verify, review and merge follow`);
      } finally {
        this._promoting.delete(team.name);
      }
    },

    _stopPromotion(team, ticketId, { what, evidence }) {
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === ticketId);
      if (!ticket) return { ok: false, error: `ticket ${ticketId} is gone` };
      const now = Date.now();
      ticket.state = 'cancelled';
      ticket.closedAt = now;
      ticket.closedBy = 'ticket-loop';
      ticket.lastActivityAt = now;
      recordEvent(ticket, { at: now, kind: 'cancel', by: 'ticket-loop', reason: String(what).split('\n')[0] });
      delete ticket.loopStep;
      delete ticket.verifyPhase;
      delete ticket.mergeWaiting; delete ticket.mergeWaitingHold; delete ticket.mergeCandidate; delete ticket.mergeRetry; delete ticket.mergeUnsure;
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      this._retireReviewSeatsFor(team, ticketId, 'promotion stopped');
      const trunk = (ticket.worktree && ticket.worktree.baseBranch) || 'the trunk';
      const body = teamStaging.promotionStopText({ id: ticketId, what, evidence, trunk, staging: ticket.promotion.staging });
      const r = this._gatedDeliver(team.lead, 'ticket-loop', body, false, `[promotion ${ticketId} STOPPED]`);
      if (r && r.error) log.warn('intent', `promotion ${ticketId} stopped but lead ${team.lead} not notified — ${r.error}`);
      this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `promotion ${ticketId} stopped: ${String(what).split('\n')[0]}` });
      log.info('intent', `promotion ${ticketId} stopped: ${String(what).split('\n')[0]}`);
      this._promotionTeardown = this._removePromotionTree(team, ticket)
        .then((text) => log.info('ticket', `promotion ${ticketId}: ${text}`))
        .catch((e) => log.error('ticket', `promotion ${ticketId}: teardown failed: ${e && e.message ? e.message : String(e)}`));
      return { ok: true, error: null, promotion: true };
    },

    async _removePromotionTree(team, ticket) {
      const wt = ticket.worktree || {};
      const tip = ticket.promotion && ticket.promotion.tip;
      if (wt.path && fs.existsSync(wt.path)) {
        const d = await gitWorktree.isDirty(wt.path).catch((e) => ({ ok: false, error: e.message }));
        if (!d.ok || d.dirty) return `kept ${wt.path} and ${wt.branch} (${d.ok ? 'uncommitted changes' : d.error})`;
      }
      const rm = await gitWorktree.removeWorktree(wt.path, { repo: team.root }).catch((e) => ({ ok: false, error: e.message }));
      if (!rm.ok) return `kept ${wt.path} and ${wt.branch} (the worktree could not be removed: ${rm.error})`;
      const del = await gitWorktree.deleteBranchIfAt(team.root, wt.branch, tip).catch((e) => ({ ok: false, error: e.message }));
      return del.ok ? `removed ${wt.path} and deleted ${wt.branch}` : `removed ${wt.path}; kept ${wt.branch} (${del.error})`;
    },

    async _runStagingCheck(team, branch, held) {
      const sha = await gitWorktree.revParse(team.root, `refs/heads/${branch}`).catch(() => null);
      const tell = (text) => {
        const body = `[staging check] ${branch} at ${sha ? sha.slice(0, 12) : 'an unresolved tip'}: ${text}`;
        const r = this._gatedDeliver(team.lead, 'ticket-loop', body, false, '[staging check]');
        if (!(r && (r.queued || r.parked))) log.error('ticket', `staging check of ${branch} (${team.name}) finished but ${team.lead} was NOT told (${(r && (r.error || r.held)) || 'unknown delivery failure'})`);
      };
      const record = (outcome, summary) => this._writeStagingCheck(team, { branch, sha, outcome, summary, at: new Date(this._stagingCheckNow()).toISOString() });
      if (!sha) { tell(`could not run — ${branch} does not resolve in ${team.root}`); return; }
      if (deps.hostHold && deps.hostHold.active()) { tell('not run — a restart is waiting; ask again after it'); return; }
      const site = await this._stagingCheckSite(team, branch);
      if (!site.ok) {
        record('could-not-run', site.error);
        tell(`could not run — ${defuseSenderLines(site.error)}`);
        return;
      }
      held.sha = sha;
      const suite = await this._runTicketSuite(team, { id: 'staging-check' }, site.dir, { merge: true, kind: 'staging-check' });
      const outcome = suite.ran ? (suite.green ? 'green' : 'red') : 'could-not-run';
      const summary = suite.ran ? `${suite.summary}${this._suiteWhere(suite)}` : String(suite.error || 'no reason given');
      record(outcome, summary);
      let kept = null;
      if (outcome !== 'green' && suite.output) {
        try {
          kept = await this._writeTicketSuiteFailure(team, { id: 'staging-check', taskDir: `tasks/${teamStaging.stagingLeaf(branch)}`, worktree: { branch } }, suite, null);
        } catch (e) {
          kept = { ok: false, path: null, error: e && e.message ? e.message : String(e) };
        }
      }
      tell([
        `${outcome === 'could-not-run' ? 'could not run' : outcome} — ${defuseSenderLines(summary)}`,
        ...(outcome === 'red' ? [`FAILING: ${defuseSenderLines(suite.failing || '(the runner reported no test names)')}`] : []),
        ...(kept ? [kept.ok ? `Full output preserved at ${kept.path}` : `The failing output could not be preserved (${kept.error}).`] : []),
        envDroppedLine(suite.envDropped),
      ].filter(Boolean).join('\n'));
    },

    _handleTeamTestRoots(team, intent, reply) {
      const roots = Array.isArray(intent.roots) ? intent.roots : [];
      const deflt = TEST_ROOTS.join(' ');
      if (!roots.length) {
        reply(team.testRoots
          ? `test roots of ${team.name}: ${team.testRoots.join(' ')} (set in team.json; the default would be ${deflt})`
          : `test roots of ${team.name}: ${deflt} (the default; not set — [agent:team test-roots <dir> …] sets it)`);
        return;
      }
      if (roots.length === 1 && roots[0] === 'off') {
        deps.setTeamTestRoots(team.name, null);
        reply(`test roots of ${team.name} cleared — own test runs look under the default ${deflt}`);
        return;
      }
      if (roots.length > TEST_ROOTS_MAX) {
        reply(`error: test-roots takes 1 to ${TEST_ROOTS_MAX} directories — got ${roots.length}`);
        return;
      }
      const picked = [];
      for (const r of roots) {
        const n = normalizeTestRoots([r]);
        if (!n) {
          reply(`error: test root "${r.slice(0, 80)}" is not a repo-relative directory — at most 200 characters, no .., empty or dot segment, no whitespace and no leading / or -`);
          return;
        }
        let isDir = false;
        try { isDir = fs.statSync(path.join(team.root, n[0])).isDirectory(); } catch { isDir = false; }
        if (!isDir) {
          reply(`error: test root "${n[0]}" is not a directory in ${team.root}`);
          return;
        }
        picked.push(n[0]);
      }
      const m = deps.setTeamTestRoots(team.name, picked);
      reply(`test roots of ${team.name} set to ${m.testRoots.join(' ')} — a hand's own test run now finds the tests for its changed code there`);
    },

    _handleTeamUnionPaths(team, intent, reply) {
      const paths = Array.isArray(intent.paths) ? intent.paths : [];
      if (!paths.length) {
        reply(team.unionPaths
          ? `union paths of ${team.name}: ${team.unionPaths.join(' ')} (set in team.json; a merge conflict confined to CHANGELOG.md and these files is resolved by keeping both sides)`
          : `union paths of ${team.name}: none (not set — only a CHANGELOG.md conflict is resolved at the merge; [agent:team union-paths <path> …] sets it)`);
        return;
      }
      if (paths.length === 1 && paths[0] === 'off') {
        deps.setTeamUnionPaths(team.name, null);
        reply(`union paths of ${team.name} cleared — only a CHANGELOG.md conflict is resolved at the merge`);
        return;
      }
      if (paths.length > UNION_PATHS_MAX) {
        reply(`error: union-paths takes 1 to ${UNION_PATHS_MAX} files — got ${paths.length}`);
        return;
      }
      const picked = [];
      for (const p of paths) {
        const n = normalizeUnionPaths([p]);
        if (!n) {
          reply(`error: union path "${p.slice(0, 80)}" is not a repo-relative file — at most 200 characters, no .., empty or dot segment, no whitespace, no glob character and no leading / or -`);
          return;
        }
        let isFile = false;
        try { isFile = fs.lstatSync(path.join(team.root, n[0])).isFile(); } catch { isFile = false; }
        if (!isFile) {
          reply(`error: union path "${n[0]}" is not a file in ${team.root}`);
          return;
        }
        if ((team.regenPaths || []).some((e) => e.file === n[0])) {
          reply(`error: union path "${n[0]}" is on the team's regen-paths — a file is unioned or rebuilt, not both`);
          return;
        }
        picked.push(n[0]);
      }
      const m = deps.setTeamUnionPaths(team.name, picked);
      reply(`union paths of ${team.name} set to ${m.unionPaths.join(' ')} — a merge conflict confined to CHANGELOG.md and these files is now resolved by keeping both sides`);
    },

    _regenBuild(team) {
      const routed = !!(team.testRunner && team.testRunner.peer && team.testRunner.gate === 'on');
      const regenPaths = !routed && Array.isArray(team.regenPaths) ? team.regenPaths : [];
      if (!regenPaths.length) return {};
      return { regenPaths, regenRun: { link: (dir) => this._linkWorktreeNodeModules(team.root, dir), env: withoutHostCredentials(process.env) } };
    },

    _handleTeamRegenPaths(team, intent, reply) {
      const tokens = Array.isArray(intent.paths) ? intent.paths : [];
      const show = (e) => `${e.file}=${e.script}${(e.gen || []).map((p) => ` gen:${p}`).join('')}${(e.check || []).map((p) => ` check:${p}`).join('')}`;
      if (!tokens.length) {
        reply(team.regenPaths
          ? `regen paths of ${team.name}: ${team.regenPaths.map(show).join(' ')} (set in team.json; a would-be merge whose conflict is confined to CHANGELOG.md, union-paths and these files is rebuilt by the named scripts and tested)`
          : `regen paths of ${team.name}: none (not set — a conflict on a generated file goes back to the hand; [agent:team regen-paths <file>=<npm script> gen:<path>|check:<path> …] sets it)`);
        return;
      }
      if (tokens.length === 1 && tokens[0] === 'off') {
        deps.setTeamRegenPaths(team.name, null);
        reply(`regen paths of ${team.name} cleared — a conflict on a generated file goes back to the hand`);
        return;
      }
      let scripts = null;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(team.root, 'package.json'), 'utf8'));
        scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      } catch (e) {
        reply(`error: regen-paths needs a readable package.json in ${team.root} to check the scripts against (${e.message})`);
        return;
      }
      const isFile = (rel) => { try { return fs.lstatSync(path.join(team.root, rel)).isFile(); } catch { return false; } };
      const entries = [];
      for (const t of tokens) {
        const m = t.match(/^(gen|check):(.+)$/);
        if (m) {
          const cur = entries[entries.length - 1];
          if (!cur) { reply(`error: "${t.slice(0, 80)}" comes before any <file>=<script> entry`); return; }
          const n = normalizeUnionPaths([m[2]]);
          if (!n) { reply(`error: ${m[1]} path "${m[2].slice(0, 80)}" is not a repo-relative file — at most 200 characters, no .., empty or dot segment, no whitespace, no glob character and no leading / or -`); return; }
          if (!isFile(n[0])) { reply(`error: ${m[1]} path "${n[0]}" is not a file in ${team.root}`); return; }
          (cur[m[1]] = cur[m[1]] || []).push(n[0]);
          continue;
        }
        const eq = t.indexOf('=');
        if (eq < 1 || eq === t.length - 1) { reply(`error: "${t.slice(0, 80)}" is not <file>=<npm script>`); return; }
        const n = normalizeUnionPaths([t.slice(0, eq)]);
        if (!n) { reply(`error: regen path "${t.slice(0, eq).slice(0, 80)}" is not a repo-relative file — at most 200 characters, no .., empty or dot segment, no whitespace, no glob character and no leading / or -`); return; }
        if (!isFile(n[0])) { reply(`error: regen path "${n[0]}" is not a file in ${team.root}`); return; }
        if ((team.unionPaths || []).includes(n[0])) { reply(`error: regen path "${n[0]}" is on the team's union-paths — a file is unioned or rebuilt, not both`); return; }
        const script = t.slice(eq + 1);
        if (!REGEN_SCRIPT_RE.test(script)) { reply(`error: "${script.slice(0, 80)}" is not an npm script name — letters, digits and _ : . @ / -, at most 100 characters, starting with a letter, digit or _`); return; }
        if (typeof scripts[script] !== 'string') { reply(`error: "${script.slice(0, 80)}" is not a script in ${path.join(team.root, 'package.json')}`); return; }
        entries.push({ file: n[0], script });
      }
      if (entries.length > REGEN_PATHS_MAX) { reply(`error: regen-paths takes 1 to ${REGEN_PATHS_MAX} files — got ${entries.length}`); return; }
      const bare = entries.find((e) => !e.gen && !e.check);
      if (bare) { reply(`error: regen path "${bare.file}" names neither gen:<generator> nor check:<freshness test> — a change to one of those on either side keeps the file from being rebuilt, so at least one is required`); return; }
      if (!normalizeRegenPaths(entries)) { reply(`error: regen-paths refused — a file is repeated, or a gen/check path is the file itself`); return; }
      const m = deps.setTeamRegenPaths(team.name, entries);
      reply(`regen paths of ${team.name} set to ${m.regenPaths.map(show).join(' ')} — a would-be merge whose conflict is confined to CHANGELOG.md, union-paths and these files is now rebuilt by the named scripts and tested`);
    },

    _handleTeamDone(team, intent, reply) {
      const current = team.done || 'code';
      const what = (v) => (v === 'report'
        ? 'report — a ticket closes through a cold review of its snapshotted task-dir artifacts; no suite, no merge'
        : 'code — a ticket closes through its branch, the suite, a cold diff review and a merge');
      if (!intent.mode) {
        reply(`done of ${team.name}: ${what(current)} — [agent:team done code|report] sets it`);
        return;
      }
      if (!normalizeDone(intent.mode)) {
        reply(`error: done must be ${DONE_VALUES.join(' or ')}, not "${intent.mode}"`);
        return;
      }
      const m = deps.setTeamDone(team.name, intent.mode);
      reply(`done of ${team.name} set to ${what(m.done)} — tickets filed from now on take it; open tickets keep the policy they were filed under`);
    },

    _handleTeamMergeLane(team, intent, reply) {
      const what = (v) => ({
        candidate: 'candidate (the suite runs on the would-be merge commit before the trunk moves)',
        'review-first': 'review-first (no suite before the review; the suite runs once, on the accepted would-be merge, before the trunk moves)',
      }[v] || 'post (merge first, then the suite on the trunk)');
      if (!intent.value) {
        reply(`merge lane of ${team.name}: ${what(mergeLaneOf(team))} — ${team.mergeLane ? 'set in team.json' : 'the default; not set'}; [agent:team merge-lane ${MERGE_LANE_VALUES.join('|')}] sets it`);
        return;
      }
      if (!normalizeMergeLane(intent.value)) {
        reply(`error: merge lane must be ${MERGE_LANE_VALUES.join(' or ')}, not "${intent.value}"`);
        return;
      }
      const lane = mergeLaneOf(deps.setTeamMergeLane(team.name, intent.value));
      reply(`merge lane of ${team.name} set to ${{
        candidate: 'candidate — each merge that starts from now on is tested before the trunk moves; staging tickets keep their own order',
        'review-first': 'review-first — a ticket closed from now on goes to review with no suite first, and each merge that starts from now on is tested before the trunk moves; staging tickets keep their own order',
      }[lane] || what(lane)}`);
    },

    _handleTeamMergeBatch(team, intent, reply) {
      const on = `${MERGE_BATCH_MAX} (two accepted tickets waiting for the same trunk are tested in one merge, and the trunk moves once)`;
      const off = 'off (each ticket is merged and tested on its own)';
      const verb = `[agent:team merge-batch ${MERGE_BATCH_MAX}|off]`;
      if (!intent.value) {
        const idle = team.mergeBatch && !testsBeforeMerge(team);
        reply(`merge batch of ${team.name}: ${team.mergeBatch ? on : off} — ${team.mergeBatch ? 'set in team.json' : 'the default; not set'}${idle ? `, and without effect while the merge lane is ${mergeLaneOf(team)}` : ''}; ${verb} sets it`);
        return;
      }
      if (![String(MERGE_BATCH_MAX), 'off'].includes(intent.value)) {
        reply(`error: merge batch must be ${MERGE_BATCH_MAX} or off, not "${intent.value}"`);
        return;
      }
      if (intent.value !== 'off' && !testsBeforeMerge(team)) {
        reply(`error: merge batch needs the merge lane candidate or review-first, and ${team.name} is on ${mergeLaneOf(team)} — [agent:team merge-lane candidate|review-first] first`);
        return;
      }
      const m = deps.setTeamMergeBatch(team.name, intent.value === 'off' ? null : MERGE_BATCH_MAX);
      reply(`merge batch of ${team.name} set to ${m.mergeBatch ? `${on}; it applies to each merge that starts from now on` : off}`);
    },

    _handleTeamWorktrees(team, intent, reply) {
      if (!intent.value) {
        const where = (v) => (v === 'in-root' ? `in-root (${path.join(team.root, '.clodex-wt', '<branch>')})` : 'sibling (beside the root)');
        if (team.worktrees) {
          reply(`worktrees of ${team.name}: ${where(team.worktrees)} — set in team.json`);
          return;
        }
        const derived = this._treesInRoot(team) ? 'in-root' : 'sibling';
        reply(`worktrees of ${team.name}: ${where(derived)} — not set; derived from ${derived === 'in-root' ? 'running inside a sandbox box' : 'running outside a sandbox box'} — [agent:team worktrees sibling|in-root] sets it`);
        return;
      }
      if (!['sibling', 'in-root'].includes(intent.value)) {
        reply(`error: worktrees must be sibling or in-root, not "${intent.value}"`);
        return;
      }
      const m = deps.setTeamWorktrees(team.name, intent.value);
      reply(`worktrees of ${team.name} set to ${m.worktrees} — new ticket trees are minted ${m.worktrees === 'in-root' ? `under ${path.join(team.root, '.clodex-wt')}` : 'beside the root'}; existing trees stay where they are`);
    },

    _handleTeamHands(session, team, intent, reply) {
      if (!intent.value) {
        const { cap, source } = this._handCap(team);
        const own = this._ownRowFilter(team);
        const summary = capParkSummary(ticketsStore.read(team.root).filter(own), this._capClockNow());
        reply(`hand cap of ${team.name}: ${cap == null ? 'off' : `${cap} (${source})`} — [agent:team hands <n|off>] sets it\n${summary}`);
        return;
      }
      const n = intent.value === 'off' ? null : (/^[0-9]+$/.test(intent.value) ? Number(intent.value) : NaN);
      if (n !== null && !(Number.isInteger(n) && n > 0)) {
        reply(`error: hands must be a positive integer or off, not "${intent.value}"`);
        return;
      }
      const m = deps.setTeamMaxHands(team.name, n);
      reply(m.maxHands == null
        ? `hand cap of ${team.name} set to off — task start no longer parks for a cap`
        : `hand cap of ${team.name} set to ${m.maxHands} — a task start past it parks the ticket until a hand retires`);
      this._startCapParked(m, session);
    },

    _capClockNow() { return Date.now(); },

    _runnerPeerStatus(name) {
      const pm = typeof getPeerManager === 'function' ? getPeerManager() : null;
      if (!pm || typeof findPeerByOrigin !== 'function') return null;
      return findPeerByOrigin(pm.statuses() || [], name) || null;
    },

    _runnerDesk() {
      return typeof deps.getSuiteDesk === 'function' ? deps.getSuiteDesk() : null;
    },

    _runnerDialedIn(name) {
      const desk = this._runnerDesk();
      if (!desk) return null;
      const row = (desk.origins() || []).find((o) => o && o.origin === name) || null;
      if (!row && !desk.attached(name)) return null;
      return { attached: desk.attached(name), lastClaim: row ? row.lastClaim : null };
    },

    _runnerInfoText(r, seen) {
      const flat = (v) => String(v == null ? '?' : v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 120);
      const q = (r.info && r.info.queue) || {};
      const queue = (q.running ? 1 : 0) + (Array.isArray(q.queued) ? q.queued.length : 0);
      const e = (r.info && r.info.env) || {};
      seen.envKey = typeof e.envKey === 'string' && e.envKey ? e.envKey : null;
      seen.reachable = true;
      seen.info = r.info || null;
      const b = (r.info && r.info.box) || null;
      const be = (b && b.env) || {};
      seen.box = b;
      seen.boxEnvKey = b && b.state === 'ready' && typeof be.envKey === 'string' && be.envKey ? be.envKey : null;
      const id12 = String((be.box && be.box.imageId) || '').replace(/^sha256:/, '').slice(0, 12);
      const sighted = seen.sight ? this._runnerBoxSighting(seen.sight.team, seen.sight.peer, r.info, seen.sight.want) : null;
      const box = !b ? '' : b.state === 'ready'
        ? `, box ready ${flat(be.platform)}/${flat(be.arch)} image ${flat(id12 || null)} key ${flat(be.envKey)}`
        : b.state === 'building' || b.state === 'can-build' || b.state === 'probing' ? `, box ${b.state}: ${flat(b.why)}`
          : `, box unavailable${sighted ? ` since ${runnerBoxSince(sighted.since)}` : ''}: ${flat(b.why)}`;
      const lim = (r.info && r.info.limits) || {};
      const runMax = Number.isFinite(lim.maxTimeoutMs) ? `, run max ${lim.maxTimeoutMs / TEST_RUNNER_RUN_STEP_MS} min` : '';
      return `queue ${queue}, env ${flat(e.runner)} ${flat(e.platform)}/${flat(e.arch)} node ${flat(e.node)} key ${flat(e.envKey)}${runMax}${box}`;
    },

    _runnerClockNow() { return Date.now(); },

    _runnerBoxPath(team) {
      return path.join(teamsDir, team.name, RUNNER_BOX_FILE);
    },

    _readRunnerBox(team) {
      try {
        const o = JSON.parse(fs.readFileSync(this._runnerBoxPath(team), 'utf8'));
        return o && typeof o.definitionHash === 'string' && o.runners && typeof o.runners === 'object' && !Array.isArray(o.runners) ? o : null;
      } catch { return null; }
    },

    _runnerBoxSighting(team, peer, info, want) {
      if (!team || !team.name || !peer || !info || !want || typeof want.definitionHash !== 'string') return null;
      const b = info.box || null;
      const prev = this._readRunnerBox(team);
      const same = !!prev && prev.definitionHash === want.definitionHash;
      if (b && b.state === 'probing') return same ? prev.runners[peer] || null : null;
      const s = same ? prev : { definitionHash: want.definitionHash, runners: {} };
      let changed = !!prev && !same;
      const usable = !!b && RUNNER_USABLE_BOX.has(b.state);
      let ep = s.runners[peer] || null;
      if (usable) {
        if (ep) { delete s.runners[peer]; changed = true; }
        ep = null;
      } else {
        const now = this._runnerClockNow();
        const why = String((b && b.why) || 'the runner reports no box').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 300);
        const state = b && typeof b.state === 'string' ? b.state : 'none';
        if (!ep) { ep = { since: now, state, why }; s.runners[peer] = ep; changed = true; }
        else if (ep.why !== why || ep.state !== state) { Object.assign(ep, { state, why }); changed = true; }
        if (ep.told == null && team.lead && now - ep.since >= RUNNER_UNUSABLE_NOTICE_MS) {
          ep.told = now;
          if (this._writeRunnerBox(team, s)) this._notifyRunnerUnusable(team, peer, want, ep);
          return ep;
        }
      }
      if (changed) this._writeRunnerBox(team, s);
      return ep;
    },

    _writeRunnerBox(team, s) {
      try {
        const file = this._runnerBoxPath(team);
        ensureDir(path.dirname(file));
        atomicWriteFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
        return true;
      } catch (e) {
        log.error('ticket', `runner box state of ${team.name} not written: ${e.message}`);
        return false;
      }
    },

    _stagingCheckPath(team) {
      return path.join(teamsDir, team.name, STAGING_CHECK_FILE);
    },

    _readStagingCheck(team) {
      try {
        return teamStaging.checkRecord(JSON.parse(fs.readFileSync(this._stagingCheckPath(team), 'utf8')));
      } catch { return null; }
    },

    _writeStagingCheck(team, rec) {
      try {
        const file = this._stagingCheckPath(team);
        ensureDir(path.dirname(file));
        atomicWriteFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
        return true;
      } catch (e) {
        log.error('ticket', `staging check record of ${team.name} not written: ${e.message}`);
        return false;
      }
    },

    _notifyRunnerUnusable(team, peer, want, ep) {
      try {
        const tag = `[runner ${peer} NO BOX]`;
        const fix = runnerBoxFix(ep.state, ep.why);
        const body = `${tag} ${peer} has had no usable box for the box definition ${want.definitionHash.slice(0, 12)} of ${team.name} since ${runnerBoxSince(ep.since)} (over ${RUNNER_UNUSABLE_NOTICE_MS / 3600000} h), so it takes none of the team's box jobs: ${defuseSenderLines(ep.why)}.${fix ? ` ${fix[0].toUpperCase()}${fix.slice(1)}.` : ''}`;
        this._gatedDeliver(team.lead, 'ticket-loop', body, false, tag);
      } catch (e) {
        log.error('ticket', `runner box notice for ${peer} did not reach the lead of ${team.name}: ${e.message}`);
      }
    },

    async _runnerPullReach(name, seen = {}, want = null) {
      const flat = (v) => String(v == null ? '?' : v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 120);
      const dialed = this._runnerDialedIn(name);
      seen.attached = !!(dialed && dialed.attached);
      if (!this._runnerDesk()) return 'not attached (no suite desk on this node)';
      if (!seen.attached) {
        const ago = dialed && dialed.lastClaim != null ? Math.max(0, Date.now() - dialed.lastClaim) : null;
        const when = ago == null ? 'never' : ago < 60000 ? `${Math.floor(ago / 1000)}s ago` : `${Math.floor(ago / 60000)}m ago`;
        return `not attached (last claim ${when})`;
      }
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client) return 'attached; no suite client on this node';
      const r = want ? await client.reachable(name, 'pull', want) : await client.reachable(name, 'pull');
      if (!r || !r.ok) return `attached, but its info route failed: ${flat(r && r.why)}`;
      return `attached, ${this._runnerInfoText(r, seen)}`;
    },

    async _runnerReach(peer, seen = {}, want = null) {
      const flat = (v) => String(v == null ? '?' : v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 120);
      if (!peer) return 'not a known peer';
      if (!peer.online) return 'offline';
      if (!Array.isArray(peer.caps) || !peer.caps.includes('suite')) return 'online without the suite capability';
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client) return 'online with the suite capability; no suite client on this node';
      const r = want ? await client.reachable(peer.id, WIRE_PUSH, want) : await client.reachable(peer.id);
      if (!r || !r.ok) return `online with the suite capability, but its info route failed: ${flat(r && r.why)}`;
      return `reachable, suite capability, ${this._runnerInfoText(r, seen)}`;
    },

    _runnerReachFor(cur, seen = {}, want = null) {
      return cur.wire === 'pull' ? this._runnerPullReach(cur.peer, seen, want) : this._runnerReach(this._runnerPeerStatus(cur.peer), seen, want);
    },

    _runnerWant(team, cur) {
      if (!cur || cur.box !== true) return null;
      const def = this._shadowBox(team);
      return def === true ? null : { definitionHash: def.definitionHash, rev: def.rev };
    },

    _runnerMembers(tr) {
      if (!tr || !tr.peer) return [];
      const pool = Array.isArray(tr.pool) ? tr.pool : [];
      return [{ peer: tr.peer, wire: tr.wire || WIRE_PUSH }, ...pool.map((p) => ({ peer: p.peer, wire: p.wire || WIRE_PUSH }))];
    },

    _runnerVia(member) {
      if (member.wire === 'pull') {
        const desk = this._runnerDesk();
        return { live: !!(desk && desk.attached(member.peer)), via: { peer: member.peer, wire: 'pull', name: member.peer } };
      }
      const peer = this._runnerPeerStatus(member.peer);
      const live = !!(peer && peer.online && Array.isArray(peer.caps) && peer.caps.includes('suite'));
      return { live, via: peer ? { peer: peer.id, wire: WIRE_PUSH, name: member.peer } : null };
    },

    async _pickPool(tr, box, exclude = [], { claim = true, id = null, record = true, team = null, settled = false } = {}) {
      const members = this._runnerMembers(tr).filter((m) => !exclude.includes(m.peer));
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!members.length || !client || typeof client.reachable !== 'function') return null;
      const want = box && typeof box === 'object' ? box : null;
      const rows = await Promise.all(members.map(async (m) => {
        const { live, via } = this._runnerVia(m);
        if (!live || !via) return { ...m, live: false, info: null };
        const r = await Promise.resolve().then(() => client.reachable(via.peer, via.wire, want)).catch(() => null);
        const why = r && !r.ok ? (/refused/.test(r.why || '') ? 'refused' : r.timedOut ? 'timeout' : null) : null;
        return { ...m, live: true, info: r && r.ok ? r.info : null, ...(why ? { why } : {}) };
      }));
      if (team && want) for (const m of rows) if (m.info) this._runnerBoxSighting(team, m.peer, m.info, want);
      const sent = typeof client.sentTo === 'function' ? rows.map((m) => (m.info ? { ...m, sent: client.sentTo(m.peer, m.info) } : m)) : rows;
      const counted = typeof client.lastChosen === 'function' ? sent.map((m) => (m.info ? { ...m, lastChosenAt: client.lastChosen(m.peer) } : m)) : sent;
      const pick = pickRunner(counted, { box, shares: tr.shares || [], ...(tr.exclusive === true ? { exclusive: true } : {}), ...(tr.arch ? { arch: tr.arch } : {}) });
      if (pick.probing && !settled) {
        const sleep = typeof deps.archSettleSleep === 'function' ? deps.archSettleSleep : (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
        await sleep(PROBE_SETTLE_MS);
        return this._pickPool(tr, box, exclude, { claim, id, record, team, settled: true });
      }
      const runId = pick.chosen && claim && typeof client.claim === 'function' ? client.claim(pick.member.peer) : null;
      if (record) log.info('suite-client', pickLine(id || runId, pick));
      const ranked = pick.chosen ? pick.ranks.find((r) => !r.skipped && r.member === pick.member.peer) : null;
      return {
        chosen: pick.chosen ? { peer: pick.member.peer, wire: pick.member.wire } : null, runId,
        pick: { ...pickRecord(pick), considered: consideredOf(pick, this._runnerMembers(tr).map((m) => m.peer).filter((p) => exclude.includes(p))) },
        fit: ranked ? { load: ranked.load, tier: ranked.tier, exclusive: pick.member.info.exclusive || null } : null,
        ...(pick.fallback ? { fallback: pick.fallback, arch: pick.arch } : {}),
        ...(!pick.chosen && !pick.fallback && pick.arch && pick.member ? { lead: { peer: pick.member.peer, wire: pick.member.wire } } : {}),
        ...(pick.probing && !pick.member ? { probing: pick.ranks.filter((r) => r.why === 'arch-probing').map((r) => r.member) } : {}),
      };
    },

    async _pickGateRunner(tr, box, exclude = [], opts = {}) {
      const p = await this._pickPool(tr, box, exclude, opts);
      return p && p.chosen ? { ...p.chosen, ...(p.runId ? { runId: p.runId } : {}), pick: p.pick } : null;
    },

    _runnerRepick(tr, box) {
      return async (failed, id = null) => {
        if (!tr.arch) {
          const next = (await this._pickGateRunner(tr, box, [failed], { claim: false, id })) || this._runnerMembers(tr)[0];
          return next ? this._runnerVia(next).via : null;
        }
        const p = await this._pickPool(tr, box, [failed], { claim: false, id });
        const next = (p && p.chosen) || this._runnerMembers(tr).find((m) => m.peer === failed) || (p && p.lead) || null;
        if (!next) return null;
        const { via } = this._runnerVia(next);
        return via;
      };
    },

    _runnerTimeout(tr) {
      return tr && Number.isInteger(tr.runMs) ? { timeoutMs: tr.runMs } : {};
    },

    _runnerRunExtra(tr) {
      return tr && Number.isInteger(tr.runMs) ? Math.max(0, tr.runMs - TEST_RUNNER_RUN_DEFAULT_MS) : 0;
    },

    _runnerQueueExtra(tr) {
      return tr && Number.isInteger(tr.queueMs) ? Math.max(0, tr.queueMs - TICKET_SUITE_LOCK_WAIT_MS) : 0;
    },

    _gateQueueMs(tr) {
      return tr && Number.isInteger(tr.queueMs)
        ? Math.min(TEST_RUNNER_QUEUE_MAX_MS, Math.max(TEST_RUNNER_QUEUE_MIN_MS, tr.queueMs)) : BOX_DECIDE_QUEUE_MS;
    },

    _runnerReroute(tr, box) {
      return async (lost, id = null) => {
        const next = await this._pickGateRunner(tr, box, [lost], { claim: false, id });
        if (!next || next.peer === lost) return null;
        return this._runnerVia(next).via;
      };
    },

    _runnerMove(tr, box) {
      return async (current, id = null) => {
        const p = await this._pickPool(tr, box, [], { claim: false, id, record: false });
        const fit = p && p.chosen && p.chosen.peer !== current ? p.fit : null;
        if (!fit) return null;
        const { load } = fit;
        const idle = load.free > 0 && load.pending === 0 && load.queue === 0 && fit.tier === 0
          && (tr.exclusive !== true || (fit.exclusive === 'honour' && load.inUse === 0));
        if (!idle) return null;
        const { via } = this._runnerVia(p.chosen);
        if (via) log.info('suite-client', `pool move for job ${String(id || 'none').slice(0, 8)}: ${current} -> ${p.chosen.peer} (slots ${load.inUse}/${load.total}, box tier ${fit.tier})`);
        return via ? { ...via, considered: p.pick.considered } : null;
      };
    },

    _handBox(team) {
      const tr = team && team.testRunner;
      return tr && tr.box === true ? this._shadowBox(team) : false;
    },

    async _handRunners(tr, box = false) {
      const pooled = this._runnerMembers(tr).length > 1;
      const p = pooled || tr.arch ? await this._pickPool(tr, box) : null;
      const chosen = p && p.chosen;
      if (p && p.fallback) return { chosen: null, fallback: p.fallback, arch: p.arch, pick: p.pick };
      if (p && p.probing) return { chosen: null, probing: p.probing, pick: p.pick };
      return {
        chosen: chosen ? chosen.peer : p && p.lead ? p.lead.peer : null, repick: chosen ? this._runnerRepick(tr, box) : null, reroute: this._runnerReroute(tr, box),
        ...(p && pooled ? { requeue: this._runnerMove(tr, box) } : {}),
        ...(p && p.runId ? { runId: p.runId } : {}), ...(p ? { pick: p.pick } : {}),
      };
    },

    _runnerInvalid(team) {
      return (team.droppedFields || []).some((d) => d && d.field === 'testRunner' && d.status === 'invalid');
    },

    _runnerTallyData(team, envKey, definitionHash = null) {
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client || typeof client.tally !== 'function') return undefined;
      const q = { team: team.name, envKey: envKey || null, ...(definitionHash ? { definitionHash } : {}) };
      try { return client.tally(q) || null; } catch { return null; }
    },

    _runnerTallyView(team, envKey) {
      const t = this._runnerTallyData(team, envKey);
      return t && t.envKey && (t.agree || t.disagree) ? { envKey: t.envKey, agree: t.agree, disagree: t.disagree, outcomeAgreed: t.outcomeAgreed || 0, sameCounts: t.sameCounts || 0 } : null;
    },

    _runnerUnknownText(team) {
      const d = (team.droppedFields || []).find((x) => x && x.field === 'testRunner' && x.unknownKey !== undefined);
      return d ? `off: team.json testRunner holds a setting this version does not know (${d.unknownKey || 'one unknown key'}); a newer Clodex probably wrote it. Suites run here until this node is updated or the key is removed.` : null;
    },

    _runnerStored(team) {
      const cur = team.testRunner || null;
      const why = cur ? null : this._runnerUnknownText(team);
      if (!cur) return { peer: null, hands: 'off', gate: 'off', wire: null, invalid: this._runnerInvalid(team), ...(why ? { why } : {}), setup: false, env: false, tally: null };
      return {
        peer: cur.peer, hands: cur.hands, gate: cur.gate || 'off', wire: cur.wire || WIRE_PUSH, invalid: false, setup: !!cur.setup, env: !!cur.env, ...(cur.fallback === 'hold' ? { fallback: 'hold' } : {}),
        tally: this._runnerTallyView(team, null),
        ...(this._runnerMembers(cur).length > 1 ? { members: this._runnerMembers(cur).length } : {}),
      };
    },

    async _runnerProbe(team) {
      const cur = team.testRunner || null;
      if (!cur) return { wire: null, attached: null, online: false, suite: false, reachable: false, reach: null, tally: null };
      const pull = cur.wire === 'pull';
      const status = pull ? null : this._runnerPeerStatus(cur.peer);
      const seen = {};
      const reach = await this._runnerReachFor(cur, seen);
      return {
        wire: pull ? 'pull' : WIRE_PUSH, attached: pull ? seen.attached === true : null,
        online: pull ? seen.attached === true : !!(status && status.online),
        suite: pull ? seen.attached === true : !!(status && Array.isArray(status.caps) && status.caps.includes('suite')),
        reachable: seen.reachable === true, reach, tally: this._runnerTallyView(team, seen.envKey),
        ...(this._runnerMembers(cur).length > 1
          ? { members: this._runnerMembers(cur).length, poolLines: (await this._runnerPoolLines(cur)).map((p) => p.line) } : {}),
      };
    },

    _runnerDecideTally(team) {
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client || typeof client.decideTally !== 'function') return '';
      let t;
      try { t = client.decideTally({ team: team.name }); } catch { return ''; }
      if (!t || !(t.box || t.home || t.held || t.bypassed)) return '; gate runs: none yet';
      const flat = (v) => String(v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 60);
      const why = (t.fallbacks || []).map((f) => `${flat(f.reason)} ${f.count}`).join(', ');
      const heldWhy = (t.holds || []).map((f) => `${flat(f.reason)} ${f.count}`).join(', ');
      const held = t.held ? `, ${t.held} held${heldWhy ? ` (${heldWhy})` : ''}` : '';
      const bypassed = t.bypassed ? `, ${t.bypassed} bypassed` : '';
      const per = (t.runners || []).map((r) => `${flat(r.runner)} ${r.box} box, ${r.home} home`).join('; ');
      return `; gate runs: ${t.box} decided by the box, ${t.home} fell back to home${why ? ` (${why})` : ''}${held}${bypassed}${per ? `; per runner: ${per}` : ''}`;
    },

    _runnerLabelTally(team, cur) {
      if (cur.gate === 'on') return this._runnerDecideTally(team);
      const def = this._shadowBox(team);
      if (def === true) return '; box comparisons: none — the team has no box definition and the runner has no box image';
      return this._runnerTally(team, cur, null, def.definitionHash);
    },

    _runnerTally(team, cur, envKey, definitionHash = null) {
      if (cur.gate === 'on') return this._runnerDecideTally(team);
      const flat = (v) => String(v == null ? '?' : v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 120);
      const short = (v) => flat(String(v).replace(/^sha256:/, '').slice(0, 12));
      const t = this._runnerTallyData(team, envKey, definitionHash);
      if (t === undefined) return '';
      const shadowing = cur.gate === 'shadow';
      const image = definitionHash && t && t.platforms && t.platforms.remote && t.platforms.remote.imageId;
      const under = definitionHash ? `box definition ${short(definitionHash)}${image ? ` image ${short(image)}` : ''}` : `env ${flat(t && t.envKey)}`;
      if (definitionHash ? !t || !(t.agree || t.disagree || t.skipped) : !t || !t.envKey) {
        return !shadowing ? '' : definitionHash ? `; comparisons under ${under}: none yet` : '; comparisons: none yet';
      }
      if (!t.agree && !t.disagree && !t.skipped && !shadowing) return '';
      const one = (t.oneSided || []).slice(0, 10).map((o) => `${flat(o.name)} (${o.side} only, ${o.count}x)`);
      const more = (t.oneSided || []).length > 10 ? ` (+${t.oneSided.length - 10} more)` : '';
      const p = t.platforms;
      const where = p && p.local && p.remote
        ? ` (local ${flat(p.local.os)}/${flat(p.local.arch)}, runner ${flat(p.remote.os)}/${flat(p.remote.arch)}${p.remote.isolation === 'container' ? ' box' : ''})`
        : '';
      const runs = t.agree + t.disagree;
      return `; comparisons under ${under}: ${runs} run${runs === 1 ? '' : 's'}, outcome agreed ${t.outcomeAgreed || 0}, same counts ${t.sameCounts || 0}`
        + (t.skipped ? `, ${t.skipped} skipped (tree not sent)` : '')
        + where
        + (one.length ? `; failed on one side only: ${one.join(', ')}${more}` : '');
    },

    async _runnerPoolLines(cur, want = null, team = null) {
      return Promise.all(this._runnerMembers(cur).map(async (mbr) => {
        const seen = team && want ? { sight: { team, peer: mbr.peer, want } } : {};
        const reach = await this._runnerReachFor(mbr, seen, want);
        const load = seen.reachable === true ? runnerLoad(seen.info) : null;
        const held = load && seen.info.slots ? SLOTS_HELD_TEXT.get(seen.info.slots.held) : null;
        return { seen, line: `${mbr.peer}, wire ${mbr.wire} — ${reach}${load ? `, slots ${load.inUse}/${load.total} in use${held ? ` (${held})` : ''}` : ''}` };
      }));
    },

    async _runnerPoolText(team, cur) {
      const want = this._runnerWant(team, cur);
      const probes = await this._runnerPoolLines(cur, want, team);
      const lines = [`test runner of ${team.name}: ${probes.length} runners, hands ${cur.hands} (hand runs use the pool), gate ${cur.gate || 'off'}${cur.fallback === 'hold' ? ', fallback hold' : ''}${this._runnerLimitsText(cur)}`];
      for (const p of probes) lines.push(p.line);
      const archs = probes.map((p, i) => [this._runnerMembers(cur)[i].peer, p.seen.reachable === true ? memberArch(p.seen.info, cur.box === true) : null]).filter(([, a]) => a);
      if (!cur.arch && new Set(archs.map(([, a]) => a)).size > 1) lines.push(`runners of mixed architecture: ${archs.map(([peer, a]) => `${peer} ${a}`).join(', ')}`);
      const seen = probes[0].seen;
      const tally = cur.box === true && seen.reachable === true && (want || !seen.box) ? this._runnerLabelTally(team, cur) : this._runnerTally(team, cur, cur.box === true ? seen.boxEnvKey : seen.envKey);
      if (tally) lines.push(tally.replace(/^; /, ''));
      const home = homeArchLine(cur, deps.hostArch);
      if (home) lines.push(home);
      return lines.join('\n') + this._runnerSharesText(cur, probes.map((p, i) => ({ peer: this._runnerMembers(cur)[i].peer, seen: p.seen }))) + this._runnerLanesText(team, cur);
    },

    _stopMemberRuns(team, name, next) {
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      const held = client && typeof client.stopOn === 'function'
        ? client.stopOn({ team: team.name, runner: name, why: 'runner removed from the pool: resubmit' }) : { stopped: 0, left: 0 };
      const stopped = held.stopped + this._cancelBoxRuns(team, 'superseded', next, name);
      const left = held.left ? `; ${held.left} post-merge run${held.left === 1 ? '' : 's'} on it left to finish` : '';
      return `; stopped ${stopped} job${stopped === 1 ? '' : 's'} bound to it${left}`;
    },

    async _handleRunnerPool(team, cur, op, name, reply) {
      if (!cur) {
        reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
        return;
      }
      if (!name) {
        reply(`error: name the runner — [agent:team runner ${op} <peer>]`);
        return;
      }
      if (!NODE_NAME_RE.test(name)) {
        reply(`error: "${name}" is not a peer name`);
        return;
      }
      const pool = Array.isArray(cur.pool) ? cur.pool : [];
      if (op === 'rm') {
        if (name === cur.peer) {
          if (!pool.length) {
            reply(`error: ${name} is the only test runner of ${team.name} — [agent:team runner off] parks its settings`);
            return;
          }
          const [next, ...rest] = pool;
          const wire = next.wire || WIRE_PUSH;
          const m = deps.setTeamTestRunner(team.name, { peer: next.peer, wire, pool: rest.length ? rest : null });
          reply(`test runner ${name} removed from ${team.name}; ${m.testRunner.peer} is now the first runner, wire ${wire}, hands ${m.testRunner.hands} — ${this._runnerMembers(m.testRunner).length} left${this._stopMemberRuns(team, name, m)}`);
          return;
        }
        if (!pool.some((p) => p.peer === name)) {
          reply(`error: ${name} is not a test runner of ${team.name}`);
          return;
        }
        const rest = pool.filter((p) => p.peer !== name);
        const m = deps.setTeamTestRunner(team.name, { pool: rest.length ? rest : null });
        reply(`test runner ${name} removed from ${team.name} — ${this._runnerMembers(m.testRunner).length} left${this._stopMemberRuns(team, name, m)}`);
        return;
      }
      if (name === cur.peer) {
        reply(`error: ${name} is already the first test runner of ${team.name}`);
        return;
      }
      if (pool.some((p) => p.peer === name)) {
        reply(`error: ${name} is already in the runner pool of ${team.name}`);
        return;
      }
      if (pool.length + 1 >= TEST_RUNNER_POOL_MAX) {
        reply(`error: ${team.name} already has ${TEST_RUNNER_POOL_MAX} test runners, the most a team can name`);
        return;
      }
      const peer = this._runnerPeerStatus(name);
      const pull = !peer && !!this._runnerDialedIn(name);
      if (!peer && !pull) {
        reply(`error: "${name}" is not a known peer and no node by that name has dialed in — add it as a peer first`);
        return;
      }
      if (peer && peer.online && !(Array.isArray(peer.caps) && peer.caps.includes('suite'))) {
        reply(`error: peer ${name} is online but does not advertise the suite capability — the runner node needs CLODEX_SUITE_RUNNER=1`);
        return;
      }
      const wire = pull ? 'pull' : WIRE_PUSH;
      const m = deps.setTeamTestRunner(team.name, { pool: [...pool, { peer: name, wire }] });
      const reach = pull ? await this._runnerPullReach(name)
        : !peer.online ? 'warning: the peer is offline, so its suite capability is unchecked' : await this._runnerReach(peer);
      reply(`test runner ${name} added to ${team.name}, wire ${wire} — ${this._runnerMembers(m.testRunner).length} runners; ${reach}`);
    },

    _runnerLimitsText(cur) {
      const run = Number.isInteger(cur.runMs) ? `run ${cur.runMs / TEST_RUNNER_RUN_STEP_MS} min` : `run ${TEST_RUNNER_RUN_DEFAULT_MS / TEST_RUNNER_RUN_STEP_MS} min (default)`;
      const flat = (v) => String(v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 60);
      const envs = RUNNER_ENV_TOKENS.map(([tok, key]) => [tok, Object.entries(cur[key] || {})]).filter(([, keys]) => keys.length)
        .map(([tok, keys]) => `, ${tok} ${keys.map(([k, v]) => `${flat(k)}=${flat(v)}`).join(' ')}`).join('');
      const set = Number.isInteger(cur.queueMs);
      const gateMs = cur.gate === 'shadow' ? TICKET_SUITE_LOCK_WAIT_MS + this._runnerQueueExtra(cur) : this._gateQueueMs(cur);
      const queue = `queue ${(set ? cur.queueMs : HAND_QUEUE_MS) / TEST_RUNNER_RUN_STEP_MS} min hands, ${gateMs / TEST_RUNNER_RUN_STEP_MS} min gate${set ? '' : ' (default)'}`;
      return `, ${run}, ${queue}${cur.exclusive === true ? ', exclusive on' : ''}${cur.arch ? `, arch ${cur.arch}` : ''}${envs}`;
    },

    _handleRunnerLimits(team, cur, intent, reply) {
      if (intent.value || intent.hands != null || intent.gate != null || intent.fallback != null) {
        reply('error: set run:, queue:, exclusive:, arch:, hand-env:, verify-env: and merge-env: in their own [agent:team runner] intent, apart from the peer, hands, gate and fallback');
        return;
      }
      if (!cur) {
        reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
        return;
      }
      if (intent.archRepeated) {
        reply('error: name arch: once per [agent:team runner] intent');
        return;
      }
      if (intent.runRepeated) {
        reply('error: name run: once per [agent:team runner] intent');
        return;
      }
      if (intent.queueRepeated) {
        reply('error: name queue: once per [agent:team runner] intent');
        return;
      }
      if (intent.exclusiveRepeated) {
        reply('error: name exclusive: once per [agent:team runner] intent');
        return;
      }
      const patch = {};
      if (intent.exclusive != null) {
        if (intent.exclusive === 'on') patch.exclusive = true;
        else if (intent.exclusive === 'off') patch.exclusive = null;
        else {
          reply(`error: exclusive must be on or off — not "${intent.exclusive}"`);
          return;
        }
      }
      if (intent.arch != null) {
        if (intent.arch === 'any') patch.arch = null;
        else if (dockerArchOf(intent.arch)) patch.arch = dockerArchOf(intent.arch);
        else {
          reply(`error: arch must be one of ${ARCH_REQUIREMENTS.join(', ')} (${Object.keys(ARCH_SPELLINGS).filter((k) => !ARCH_REQUIREMENTS.includes(k)).map((k) => `${k} means ${ARCH_SPELLINGS[k]}`).join(', ')}) — not "${intent.arch}"`);
          return;
        }
      }
      if (intent.queue != null) {
        const min = TEST_RUNNER_QUEUE_MIN_MS / TEST_RUNNER_RUN_STEP_MS;
        const max = TEST_RUNNER_QUEUE_MAX_MS / TEST_RUNNER_RUN_STEP_MS;
        if (intent.queue === 'off') patch.queueMs = null;
        else if (/^\d+$/.test(intent.queue) && Number(intent.queue) >= min && Number(intent.queue) <= max) patch.queueMs = Number(intent.queue) * TEST_RUNNER_RUN_STEP_MS;
        else {
          reply(`error: queue must be a whole number of minutes from ${min} to ${max}, or off — not "${intent.queue}"`);
          return;
        }
      }
      if (intent.run != null) {
        const min = TEST_RUNNER_RUN_MIN_MS / TEST_RUNNER_RUN_STEP_MS;
        const max = TEST_RUNNER_RUN_MAX_MS / TEST_RUNNER_RUN_STEP_MS;
        if (intent.run === 'off') patch.runMs = null;
        else if (/^\d+$/.test(intent.run) && Number(intent.run) >= min && Number(intent.run) <= max) patch.runMs = Number(intent.run) * TEST_RUNNER_RUN_STEP_MS;
        else {
          reply(`error: run must be a whole number of minutes from ${min} to ${max}, or off — not "${intent.run}"`);
          return;
        }
      }
      for (const [label, key] of RUNNER_ENV_TOKENS) {
        if (!intent[key]) continue;
        let next = { ...(cur[key] || {}) };
        for (const tok of intent[key]) {
          if (tok === 'off') { next = {}; continue; }
          const eq = tok.indexOf('=');
          const name = eq > 0 ? tok.slice(0, eq) : tok;
          if (eq <= 0 || !TEST_RUNNER_ENV_RE.test(name)) {
            reply(`error: ${label} takes KEY=VALUE, KEY= or off, with KEY matching ${TEST_RUNNER_ENV_RE.source} — not "${tok}"`);
            return;
          }
          const value = tok.slice(eq + 1);
          if (value.length > TEST_RUNNER_ENV_VALUE_MAX) {
            reply(`error: ${label} ${name} is ${value.length} characters; the most is ${TEST_RUNNER_ENV_VALUE_MAX}`);
            return;
          }
          if (value === '') delete next[name];
          else next[name] = value;
        }
        const merged = Object.keys({ ...(cur.env || {}), ...next }).length;
        if (merged > TEST_RUNNER_ENV_MAX) {
          reply(`error: env and ${label} together would name ${merged} variables; the most is ${TEST_RUNNER_ENV_MAX}`);
          return;
        }
        patch[key] = Object.keys(next).length ? next : null;
      }
      const m = deps.setTeamTestRunner(team.name, patch);
      reply(`test runner of ${team.name}${this._runnerLimitsText(m.testRunner).replace(/^,/, ':')}`);
    },

    _runnerLaneLine(l) {
      return `run ${l.runMs / TEST_RUNNER_RUN_STEP_MS} min, argv ${l.argv.length ? l.argv.join(' ') : '(none)'}, env ${Object.keys(l.env || {}).join(' ') || '(none)'}`;
    },

    _runnerLanesText(team, cur) {
      const flat = (v) => String(v).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 80);
      const lanes = Object.entries((cur && cur.lanes) || {}).map(([name, l]) => `${name} (${this._runnerLaneLine(l)})`);
      const dropped = (team.lanesDropped || []).map((d) => `lane ${d.name == null ? 'map' : `"${flat(d.name)}"`} in team.json is invalid and ignored: ${flat(d.why)}`);
      return [lanes.length ? `lanes: ${lanes.join('; ')}` : null, ...dropped].filter(Boolean).map((l) => `\n${l}`).join('');
    },

    _handleRunnerLane(team, cur, intent, reply) {
      if (!cur) {
        reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
        return;
      }
      const name = intent.lane;
      const usage = '[agent:team runner lane <name> run:<minutes> env:KEY=VALUE] <arguments>, or [agent:team runner lane <name> off]';
      if (!name) {
        reply(`error: name the lane — ${usage}`);
        return;
      }
      const nameWhy = runnerLaneError(name, { argv: [], runMs: TEST_RUNNER_RUN_STEP_MS });
      if (nameWhy) {
        reply(`error: ${nameWhy} — not "${String(name).slice(0, 64)}"`);
        return;
      }
      if (intent.laneOther.length) {
        reply(`error: a lane takes only run: and env: — not "${String(intent.laneOther[0]).slice(0, 64)}"`);
        return;
      }
      const lanes = { ...(cur.lanes || {}) };
      if (intent.laneOff) {
        if (intent.laneExtra.length || intent.argv.length || intent.run != null || intent.laneEnv.length) {
          reply(`error: lane ${name} off takes nothing else — ${usage}`);
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(lanes, name)) {
          reply(`error: team ${team.name} has no lane ${name}`);
          return;
        }
        delete lanes[name];
        deps.setTeamTestRunner(team.name, { lanes: Object.keys(lanes).length ? lanes : null });
        reply(`lane ${name} removed from ${team.name}`);
        return;
      }
      if (intent.laneExtra.length) {
        reply(`error: the lane's arguments go after the bracket — not "${String(intent.laneExtra[0]).slice(0, 64)}" inside it`);
        return;
      }
      if (intent.runRepeated) {
        reply('error: name run: once per [agent:team runner lane] intent');
        return;
      }
      const max = TEST_RUNNER_LANE_RUN_MAX_MS / TEST_RUNNER_RUN_STEP_MS;
      if (intent.run == null || !/^\d+$/.test(intent.run) || Number(intent.run) < 1 || Number(intent.run) > max) {
        reply(`error: a lane needs run:<minutes>, a whole number from 1 to ${max}${intent.run != null ? ` — not "${String(intent.run).slice(0, 32)}"` : ''}`);
        return;
      }
      const env = {};
      for (const tok of intent.laneEnv) {
        const eq = tok.indexOf('=');
        if (eq <= 0) {
          reply(`error: env takes KEY=VALUE — not "${String(tok).slice(0, 64)}"`);
          return;
        }
        env[tok.slice(0, eq)] = tok.slice(eq + 1);
      }
      const lane = { argv: intent.argv, ...(Object.keys(env).length ? { env } : {}), runMs: Number(intent.run) * TEST_RUNNER_RUN_STEP_MS };
      const why = runnerLaneError(name, lane);
      if (why) {
        reply(`error: lane ${name}: ${why}`);
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(lanes, name) && Object.keys(lanes).length >= TEST_RUNNER_LANES_MAX) {
        reply(`error: team ${team.name} already has ${TEST_RUNNER_LANES_MAX} lanes, the most a team can define`);
        return;
      }
      const replaced = Object.prototype.hasOwnProperty.call(lanes, name);
      lanes[name] = lane;
      const m = deps.setTeamTestRunner(team.name, { lanes });
      reply(`lane ${name} of ${team.name} ${replaced ? 'replaced' : 'set'}: ${this._runnerLaneLine(m.testRunner.lanes[name])}`);
    },

    _handleRunnerShare(team, cur, intent, reply) {
      if (!cur) {
        reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
        return;
      }
      const usage = '[agent:team runner share <name> <version>], or [agent:team runner share <name> off]';
      const { share: name, shareVersion: version } = intent;
      if (!name || !version || intent.shareExtra.length) {
        reply(`error: ${intent.shareExtra.length ? `a share takes a name and a version only — not "${String(intent.shareExtra[0]).slice(0, 64)}"` : 'name the share and its version'} — ${usage}`);
        return;
      }
      if (!normalizeRunnerShares([{ share: name, version: 'v' }])) {
        reply(`error: a share name is 1 to 64 letters, digits, . _ or -, and not only dots — not "${String(name).slice(0, 64)}"`);
        return;
      }
      const rows = (cur.shares || []).filter((r) => r.share !== name);
      const had = rows.length !== (cur.shares || []).length;
      if (version === 'off') {
        if (!had) {
          reply(`error: team ${team.name} asks for no share ${name}`);
          return;
        }
        deps.setTeamTestRunner(team.name, { shares: rows.length ? rows : null });
        reply(`share ${name} removed from ${team.name}`);
        return;
      }
      if (!normalizeRunnerShares([{ share: name, version }])) {
        reply(`error: a share version is 1 to 64 letters, digits, . _ or - — not "${String(version).slice(0, 64)}"`);
        return;
      }
      if (!had && rows.length >= TEST_RUNNER_SHARES_MAX) {
        reply(`error: team ${team.name} already asks for ${TEST_RUNNER_SHARES_MAX} shares, the most a team can ask for`);
        return;
      }
      const next = had ? (cur.shares || []).map((r) => (r.share === name ? { share: name, version } : r)) : [...rows, { share: name, version }];
      deps.setTeamTestRunner(team.name, { shares: next });
      reply(`share ${name} of ${team.name} ${had ? 'replaced' : 'set'}: version ${version}`);
    },

    _runnerSharesText(cur, probes) {
      const rows = (cur && cur.shares) || [];
      if (!rows.length) return '';
      const state = (seen, row) => (seen.reachable !== true ? 'runner unreachable' : missingShare(seen.info, [row]) ? 'not offered' : 'offered');
      const each = rows.map((row) => `${row.share}@${row.version} ${probes.length === 1 ? state(probes[0].seen, row) : `(${probes.map((p) => `${p.peer} ${state(p.seen, row)}`).join(', ')})`}`);
      return `\nshares: ${each.join('; ')}`;
    },

    _runnerParkIdentity(team) {
      let block = null;
      try { block = JSON.parse(fs.readFileSync(team.file, 'utf8')).testRunner; } catch { block = null; }
      const peer = block && typeof block.peer === 'string' && NODE_NAME_RE.test(block.peer) ? block.peer : null;
      const row = peer && block.wire !== 'pull' ? this._runnerPeerStatus(peer) : null;
      return { peer, peerId: row && row.id ? row.id : null };
    },

    _runnerParkedWhose(p) {
      return `${p.wire === 'pull' ? 'pull ' : ''}runner ${p.peer || '(no name stored)'}`;
    },

    _runnerParkedKeys(p) {
      return [...p.keys, ...(p.unknown ? [`${p.unknown} unknown key${p.unknown === 1 ? '' : 's'}`] : [])].join(', ') || 'no keys';
    },

    _runnerParkedText(team) {
      const p = team.runnerParked;
      if (!p) return '';
      const drop = '[agent:team runner drop] deletes them';
      if (p.invalid) return '\nparked: parkedRunner in team.json is not the entry that off writes, so no settings can be restored from it — correct it there, or [agent:team runner drop] deletes it';
      const back = team.testRunner || this._runnerInvalid(team) ? 'a runner is set, so they stay parked'
        : !p.peer ? 'no name was stored, so naming a runner does not bring them back'
        : p.fault && (p.wire === 'pull' || p.rowStored) ? 'the block is not valid, so a restore is refused until it is corrected in team.json (parkedRunner)'
        : p.wire === 'pull' ? `[agent:team runner ${p.peer} restore] brings them back with delegation off`
          : !p.rowStored ? this._runnerNoRowText(p)
          : `[agent:team runner ${p.peer}] brings them back with delegation off, if that is still the same peer row`;
      return `\nparked: settings of ${this._runnerParkedWhose(p)} since ${p.at}: ${this._runnerParkedKeys(p)} — ${back}; ${drop}`;
    },

    _runnerNoRowText(p) {
      return `no peer row was stored for ${p.peer || 'the runner'}, so naming it does not bring the settings back`;
    },

    _runnerOffText(p, { faultRemains, rowKnown, kept }) {
      if (!p || p.invalid) return '';
      const noRow = p.wire !== 'pull' && !rowKnown;
      const back = noRow ? `${this._runnerNoRowText(p).replace(/^n/, 'N')}.`
        : faultRemains ? 'The block was ignored as invalid; it is parked as it stood and will not come back until corrected in team.json (parkedRunner).'
          : p.wire === 'pull' ? `[agent:team runner ${p.peer} restore] brings them back, with delegation off.`
            : `Naming ${p.peer} again brings them back, with delegation off.`;
      const links = kept.length ? ` Its link folders were kept as linkPaths: ${kept.map(oneLineOf).join(', ')}.` : '';
      return `\nIts settings are parked in team.json: ${this._runnerParkedKeys(p)}. ${back} [agent:team runner drop] deletes them.${links}`;
    },

    _runnerRestoredText(r, wire) {
      const lanes = r.restored.includes('lanes') ? ', except a run that names one of its lanes' : '';
      return `\nrestored from its parked settings: ${r.restored.join(', ') || 'no other keys'}${r.notRestored.length ? `; not restored: ${r.notRestored.join(', ')}` : ''}.`
        + ` hands and the gate are off and a pool is not restored, so nothing is delegated until you turn hands or the gate on${lanes}.`
        + (wire === 'pull' ? ' Matched by name only.' : ' Matched by its peer row, which is the configured destination and not proof of the same machine.');
    },

    _logRunnerParked(team, actor, what, p, extra = '') {
      const about = p.invalid ? 'an invalid parkedRunner entry' : `the settings of ${this._runnerParkedWhose(p)}${extra} (${this._runnerParkedKeys(p)}; generation ${p.gen})`;
      log.info('team', `team ${team.name}: ${actor || '-'} ${what} ${about}`);
    },

    _handleRunnerOff(team, cur, reply, actor) {
      const r = deps.parkTeamTestRunner(team.name, this._runnerParkIdentity(team));
      const m = r.team;
      if (!r.parked) {
        reply(r.already ? `test runner of ${team.name} is already off, so nothing is changed${this._runnerParkedText(m)}`
          : `test runner of ${team.name} is already off and no settings are parked`);
        return;
      }
      if (m.runnerParked) this._logRunnerParked(team, actor, 'parked', m.runnerParked);
      this._cancelBoxRuns(team, 'runner-off', m);
      const n = this._reverifyBoxHeld(m, 'runner-off');
      const kept = runnerLinkPaths(cur).filter((p) => (m.linkPaths || []).includes(p));
      reply(`test runner of ${team.name} removed${n ? ` — re-verifying ${n} ticket${n === 1 ? '' : 's'} held at "${BOX_HOLD_STEP}"` : ''}${this._runnerOffText(m.runnerParked, { faultRemains: r.faultRemains, rowKnown: r.rowKnown, kept })}`);
    },

    _handleRunnerDrop(team, reply, actor) {
      const p = team.runnerParked;
      if (!p) {
        reply(`error: no runner settings are parked for ${team.name}, so nothing is deleted`);
        return;
      }
      deps.dropTeamParkedRunner(team.name, { gen: p.gen, invalid: p.invalid === true });
      this._logRunnerParked(team, actor, 'dropped', p);
      const beside = team.testRunner ? `; the test runner ${team.testRunner.peer} is unchanged` : '';
      reply(p.invalid ? `the invalid parkedRunner entry of ${team.name} is deleted from team.json${beside}`
        : `parked settings of ${this._runnerParkedWhose(p)} deleted from team.json: ${this._runnerParkedKeys(p)}${beside}`);
    },

    async _handleTeamRunner(team, intent, reply, actor = null) {
      const cur = team.testRunner || null;
      if (intent.value === 'lane' && intent.laneOther) {
        this._handleRunnerLane(team, cur, intent, reply);
        return;
      }
      if (intent.value === 'share' && intent.shareExtra) {
        this._handleRunnerShare(team, cur, intent, reply);
        return;
      }
      if (intent.run != null || intent.queue != null || intent.exclusive != null || intent.arch != null || RUNNER_ENV_TOKENS.some(([, key]) => intent[key])) {
        this._handleRunnerLimits(team, cur, intent, reply);
        return;
      }
      const fb = intent.fallback != null ? intent.fallback : null;
      if (fb != null) {
        if (!TEST_RUNNER_FALLBACK.includes(fb)) {
          reply(`error: fallback must be one of ${TEST_RUNNER_FALLBACK.join(' | ')}, not "${fb}"`);
          return;
        }
        if (intent.value) {
          reply('error: set the peer and the fallback in two separate [agent:team runner] intents');
          return;
        }
        if (!cur) {
          reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
          return;
        }
        if (fb === 'hold' && (intent.gate != null ? intent.gate : cur.gate) !== 'on') {
          reply('error: fallback:hold needs gate:on');
          return;
        }
      }
      const released = (m) => {
        if (!(cur && cur.fallback === 'hold') || (m.testRunner && m.testRunner.fallback === 'hold')) return '';
        const n = this._reverifyBoxHeld(m, m.testRunner && m.testRunner.gate === 'on' ? 'fallback-home' : 'gate-off');
        return ` — re-verifying ${n} ticket${n === 1 ? '' : 's'} held at "${BOX_HOLD_STEP}"`;
      };
      if (fb != null && intent.gate == null && intent.hands == null) {
        const m = deps.setTeamTestRunner(team.name, { fallback: fb });
        reply(`test runner fallback of ${team.name} set to ${m.testRunner.fallback || 'home'}${released(m)}`);
        return;
      }
      if (intent.gate != null) {
        if (intent.value || intent.hands != null) {
          reply('error: set the peer, the hands mode and the gate mode in separate [agent:team runner] intents');
          return;
        }
        if (!TEST_RUNNER_GATE.includes(intent.gate)) {
          reply(`error: gate must be one of ${TEST_RUNNER_GATE.join(' | ')}, not "${intent.gate}"`);
          return;
        }
        if (!cur) {
          reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
          return;
        }
        if (intent.gate === 'on' && this._shadowBox(team) === true) {
          reply('error: gate:on needs a box definition — only a container result can decide the gate; set one with [agent:team box set] first');
          return;
        }
        const reset = fb == null && intent.gate !== 'on' && cur.fallback === 'hold';
        const m = deps.setTeamTestRunner(team.name, { gate: intent.gate, ...(fb != null ? { fallback: fb } : {}), ...(reset ? { fallback: 'home' } : {}) });
        if (intent.gate !== 'on') this._cancelBoxRuns(team, 'gate-off', m);
        const said = fb != null ? `, fallback ${m.testRunner.fallback || 'home'}` : '';
        reply(`test runner gate mode of ${team.name} set to ${m.testRunner.gate}${said}${reset ? ' — fallback reset to home (fallback:hold needs gate:on)' : ''}${released(m)}`);
        return;
      }
      if (intent.hands != null && intent.value) {
        reply('error: set the peer and the hands mode in two separate [agent:team runner] intents');
        return;
      }
      if (intent.hands != null) {
        if (!TEST_RUNNER_HANDS.includes(intent.hands)) {
          reply(`error: hands must be one of ${TEST_RUNNER_HANDS.join(' | ')}, not "${intent.hands}"`);
          return;
        }
        if (!cur) {
          reply('error: no test runner is set — name one first with [agent:team runner <peer>]');
          return;
        }
        const m = deps.setTeamTestRunner(team.name, { hands: intent.hands, ...(fb != null ? { fallback: fb } : {}) });
        reply(`test runner hands mode of ${team.name} set to ${m.testRunner.hands}${fb != null ? `, fallback ${m.testRunner.fallback || 'home'}` : ''}${released(m)}`);
        return;
      }
      if (!intent.value) {
        if (!cur) {
          const why = this._runnerUnknownText(team);
          if (why) { reply(`test runner of ${team.name}: ${why}${this._runnerParkedText(team)}`); return; }
          const bad = this._runnerInvalid(team);
          reply(`test runner of ${team.name}: off${bad ? ' (team.json testRunner is invalid and ignored)' : ''} — [agent:team runner <peer>] names one${this._runnerParkedText(team)}`);
          return;
        }
        if (this._runnerMembers(cur).length > 1) {
          reply(`${await this._runnerPoolText(team, cur)}${this._runnerParkedText(team)}`);
          return;
        }
        const want = this._runnerWant(team, cur);
        const seen = want ? { sight: { team, peer: cur.peer, want } } : {};
        const reach = await this._runnerReachFor(cur, seen, want);
        reply(`test runner of ${team.name}: ${cur.peer}, wire ${cur.wire || WIRE_PUSH}, hands ${cur.hands}, gate ${cur.gate || 'off'}${cur.fallback === 'hold' ? ', fallback hold' : ''}${this._runnerLimitsText(cur)} — ${reach}${cur.box === true && seen.reachable === true && (want || !seen.box) ? this._runnerLabelTally(team, cur) : this._runnerTally(team, cur, cur.box === true ? seen.boxEnvKey : seen.envKey)}${homeArchLine(cur, deps.hostArch) ? `\n${homeArchLine(cur, deps.hostArch)}` : ''}${this._runnerSharesText(cur, [{ peer: cur.peer, seen }])}${this._runnerLanesText(team, cur)}${this._runnerParkedText(team)}`);
        return;
      }
      if (intent.value === 'off') {
        this._handleRunnerOff(team, cur, reply, actor);
        return;
      }
      if (intent.value === 'drop') {
        this._handleRunnerDrop(team, reply, actor);
        return;
      }
      if (intent.value === 'add' || intent.value === 'rm') {
        await this._handleRunnerPool(team, cur, intent.value, intent.target, reply);
        return;
      }
      if (!NODE_NAME_RE.test(intent.value)) {
        reply(`error: "${intent.value}" is not a peer name`);
        return;
      }
      if (cur && Array.isArray(cur.pool) && cur.pool.some((p) => p.peer === intent.value)) {
        reply(`error: ${intent.value} is already in the runner pool of ${team.name} — [agent:team runner rm ${intent.value}] first`);
        return;
      }
      const peer = this._runnerPeerStatus(intent.value);
      const pull = !peer && !!this._runnerDialedIn(intent.value);
      if (!peer && !pull) {
        reply(`error: "${intent.value}" is not a known peer and no node by that name has dialed in — add it as a peer first`);
        return;
      }
      if (peer && peer.online && !(Array.isArray(peer.caps) && peer.caps.includes('suite'))) {
        reply(`error: peer ${intent.value} is online but does not advertise the suite capability — the runner node needs CLODEX_SUITE_RUNNER=1`);
        return;
      }
      const wire = pull ? 'pull' : WIRE_PUSH;
      const live = !!cur || this._runnerInvalid(team);
      const parked = team.runnerParked || null;
      if (intent.restore && live) {
        reply(`error: a test runner is set${cur ? ` (${cur.peer})` : ''} for ${team.name}, and nothing is restored over it`);
        return;
      }
      if (intent.restore && !parked) {
        reply(`error: no runner settings are parked for ${team.name}, so there is nothing to restore — [agent:team runner ${intent.value}] names it`);
        return;
      }
      let m;
      let tail = '';
      if (parked && !live) {
        const r = deps.restoreTeamTestRunner(team.name, { gen: parked.gen, peer: intent.value, wire, peerId: peer ? peer.id : null, byName: intent.restore === true });
        m = r.team;
        this._logRunnerParked(team, actor, 'restored', parked, ` as ${intent.value}`);
        tail = this._runnerRestoredText(r, wire);
      } else {
        m = deps.setTeamTestRunner(team.name, cur ? { peer: intent.value, wire } : { peer: intent.value, hands: pull ? 'off' : 'full', wire });
        if (parked) tail = `\nThe parked settings${parked.invalid ? '' : ` of ${this._runnerParkedWhose(parked)}`} remain untouched; [agent:team runner drop] deletes them.`;
      }
      const tr = m.testRunner;
      const reach = pull ? await this._runnerPullReach(tr.peer)
        : !peer.online ? 'warning: the peer is offline, so its suite capability is unchecked' : await this._runnerReach(peer);
      reply(`test runner of ${team.name} set to ${tr.peer}${pull ? ', wire pull' : ''}, hands ${tr.hands} — ${reach}${tail}`);
    },

    _handCap(team) {
      const inBox = runningInSandboxBox(deps.env || process.env);
      let cpuMax = null;
      let cpus = 1;
      if (inBox && team.maxHands === undefined) {
        try { cpuMax = fs.readFileSync(deps.cpuMaxFile || '/sys/fs/cgroup/cpu.max', 'utf8'); } catch { cpuMax = null; }
        try { cpus = os.cpus().length; } catch { cpus = 1; }
      }
      return effectiveHandCap({ maxHands: team.maxHands, inBox, cpuMax, cpus });
    },

    _liveHandCount(team) {
      const inflight = this._capInflight || (this._capInflight = new Set());
      const names = new Set();
      const tickets = ticketsStore.read(team.root);
      const holdsUnaccepted = (name) => tickets.some((t) => t.assignee === name && t.startedAt
        && (t.state === 'open' || (t.state === 'done' && !t.acceptedAt)));
      for (const s of this.sessions.values()) {
        if (!s || s._dead || s._archived) continue;
        const role = matchSeatRole(team, s.name);
        if (role && this._ticketDispatchMode(team, role).mode !== 'standing' && holdsUnaccepted(s.name)) names.add(s.name);
      }
      for (const name of [...inflight]) {
        if (this.sessions.has(name)) { inflight.delete(name); continue; }
        if (holdsUnaccepted(name)) names.add(name);
        else inflight.delete(name);
      }
      return names.size;
    },

    _handSeatGone(session) {
      if (!session) return;
      if (this._capInflight) this._capInflight.delete(session.name);
      let team;
      try { team = this._teamOf(session); } catch { team = null; }
      if (!team || team.solo) return;
      const role = matchSeatRole(team, session.name);
      if (!role || this._ticketDispatchMode(team, role).mode === 'standing') return;
      this._startCapParked(team, this.sessions.get(team.lead));
    },

    _startCapParked(team, lead) {
      if (!lead || lead.name !== team.lead) return;
      if (deps.hostHold && deps.hostHold.active()) return;
      const num = (t) => Number(String(t.id).replace(/^t/, '')) || 0;
      const own = this._ownRowFilter(team);
      const queue = ticketsStore.read(team.root)
        .filter((t) => own(t) && t.state === 'open' && t.parked && (t.parkedBy === 'cap' || t.parkedBy === 'restart'))
        .sort((a, b) => num(a) - num(b));
      const told = this._capWorkRootTold || (this._capWorkRootTold = new Map());
      for (const t of queue) {
        const head = t.parkedBy === 'restart' ? 'restart hold ended' : 'cap freed';
        let refused = false;
        const rowKey = `${team.root}\n${t.id}`;
        const known = (t.parkedBy === 'cap' && told.get(rowKey)) || null;
        let workRoot = null;
        const reply = (msg, reason = null) => {
          refused = true;
          workRoot = reason;
          if (reason && known === reason) return;
          this._injectText(lead, `[agent:task] ${head}: ${msg}`, { parkable: true });
        };
        const ack = (msg) => this._taskAck(lead, `[agent:task] ${head}: ${msg}`);
        const { cap } = this._handCap(team);
        if (t.parkedBy === 'cap' && cap != null && this._liveHandCount(team) >= cap) continue;
        try {
          this._taskStart(lead, team, { id: t.id, reviewer: null }, reply, ack, known);
          if (workRoot && t.parkedBy === 'cap') told.set(rowKey, workRoot); else told.delete(rowKey);
          if (refused && t.parkedBy === 'restart') this._dropRestartPark(team, t.id);
        } catch (e) {
          if (!e.boardUnread) throw e;
          log.error('ticket', `${head}: ${t.id} left parked for the next sweep: ${e.message}`);
          return;
        }
      }
    },

    _dropRestartPark(team, id) {
      const tickets = ticketsStore.loadForSave(team.root) || [];
      const row = tickets.find((x) => x.id === id);
      if (!row || row.state !== 'open' || row.parkedBy !== 'restart') return;
      delete row.parkedBy;
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      log.info('intent', `restart hold ended: ${id} refused — left as a plain park`);
    },

    _holdDispatch(session, team, tickets, ticket, ack, reviewer = null) {
      const hold = deps.hostHold;
      if (!hold || !hold.held('dispatch', ticket.id)) return false;
      const now = Date.now();
      if (ticket.parkedBy === 'cap') recordCapEnd(ticket, 'cap-drop', session.name, this._capClockNow());
      if (ticket.parkedBy !== 'restart') recordEvent(ticket, { at: now, kind: 'restart-park', by: session.name });
      ticket.parked = true;
      ticket.parkedBy = 'restart';
      delete ticket.parkedCap;
      if (reviewer) ticket.reviewerTemplate = reviewer;
      ticket.lastActivityAt = now;
      ticket.nudgedAt = null;
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      const asker = this._hostHoldAsker();
      log.info('intent', `task dispatch by ${session.name}: ${ticket.id} parked — held for the waiting restart (asked by ${asker})`);
      ack(`ticket ${ticket.id} held until the waiting restart ends (asked by ${asker}) — it starts by itself then`);
      return true;
    },

    _teamSandboxFile(team) {
      return path.join(teamsDir, team.name, 'sandbox.json');
    },

    _shipTeamIntoBox(team, box) {
      if (typeof box.stateDir !== 'function') {
        return { dir: null, line: 'sandbox: this box has no state dir; team not shipped' };
      }
      const dest = path.join(box.stateDir(), 'dot', 'teams', team.name);
      const manifest = path.join(dest, 'team.json');
      if (fs.existsSync(manifest)) {
        return { dir: dest, line: `team ${team.name} already present in the box (kept)` };
      }
      ensureDirMode700(dest);
      for (const sub of SANDBOX_TEAM_SUBDIRS) {
        const src = path.join(team.dir, sub);
        if (!fs.existsSync(src)) continue;
        fs.cpSync(src, path.join(dest, sub), { recursive: true });
      }
      const obj = JSON.parse(fs.readFileSync(team.file || path.join(team.dir, 'team.json'), 'utf-8'));
      const translated = box.translateHostPath(team.root) || {};
      obj.root = translated.container || SANDBOX_WORK_DIR;
      for (const role of Object.values(obj.roles || {})) {
        if (role && typeof role === 'object') delete role.account;
      }
      delete obj.removedRoleAccounts;
      delete obj.sandboxed;
      delete obj.parkedRunner;
      atomicWriteFileSync(manifest, `${JSON.stringify(obj, null, 2)}\n`);
      return { dir: dest, line: `team ${team.name} shipped into the box (teams/${team.name})` };
    },

    _readBoxFile(team, rel, body) {
      if (body.trim()) return { error: `box set takes file:${rel} or a body, not both` };
      if (!team.root) return { error: 'this team has no root to read file: from' };
      const root = path.resolve(team.root);
      const inside = (base, p) => p === base || p.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
      const abs = path.resolve(root, rel);
      if (!inside(root, abs)) return { error: `file:${rel} is outside the team root ${root}` };
      let real;
      let realRoot;
      try { realRoot = fs.realpathSync(root); } catch { return { error: `the team root ${root} does not exist` }; }
      try { real = fs.realpathSync(abs); } catch { return { error: `file:${rel} does not exist` }; }
      if (!inside(realRoot, real)) return { error: `file:${rel} resolves to ${real}, outside the team root ${realRoot}` };
      const st = fs.statSync(real);
      if (!st.isFile()) return { error: `file:${rel} is ${st.isDirectory() ? 'a directory' : 'not a regular file'}` };
      if (st.size > TEAM_FILE_BODY_MAX) return { error: `file:${rel} is ${st.size} bytes; the cap is ${TEAM_FILE_BODY_MAX}` };
      const buf = fs.readFileSync(real);
      return { text: buf.toString('utf8'), bytes: buf.length };
    },

    _handleTeamBox(team, intent, session) {
      const action = intent.action || 'show';
      const seat = session ? session.name : null;
      const teamDir = team.dir || path.join(teamsDir, team.name);
      const head = (r) => `box definition rev ${r.rev} · definition hash ${r.definitionHash}`;
      const keptNote = (r) => (r.kept ? `; box.json was damaged and is kept as ${r.kept}, rev restarts at 1` : '');
      if (action === 'show') return teamBox.showBox(teamDir);
      if (action === 'clear') {
        const r = teamBox.clearBox(teamDir, { seat, log });
        if (r.ok === false) return `error: ${r.error} — the stored box definition is unchanged`;
        return r.removed
          ? `box definition cleared (was rev ${r.rev}); kept in history — the next set or init is rev ${r.rev + 1}${keptNote(r)}`
          : 'no box definition to clear';
      }
      if (action === 'set') {
        let text = String(intent.body == null ? '' : intent.body);
        let read = '';
        if (intent.file != null) {
          const got = this._readBoxFile(team, String(intent.file), text);
          if (got.error) return `error: ${got.error} — the stored box definition is unchanged`;
          text = got.text;
          read = `read ${intent.file} (${got.bytes} bytes), `;
        }
        const r = teamBox.writeBox(teamDir, text, { seat, log });
        if (!r.ok) return `error: box definition refused, the stored one is unchanged: ${r.error}`;
        return `${head(r)} — ${read}${r.changed ? `saved to ${r.file}` : 'unchanged, nothing written'}; checked for form; not built${keptNote(r)}`;
      }
      if (action === 'init') {
        if (teamBox.readBox(teamDir).definition != null) return 'error: this team already has a box definition — [agent:team box clear] first';
        const mgr = typeof getSandboxManager === 'function' ? getSandboxManager() : null;
        const box = mgr ? mgr.get(`team-${team.name}`) : null;
        if (!box) return 'error: this team has no sandbox box config to generate from — [agent:team box set] <Dockerfile> instead';
        const bootstrap = box.getConfig().bootstrap;
        const text = teamBox.definitionFromBootstrap(bootstrap);
        if (text == null) return 'error: the team sandbox bootstrap has no packages and no setup to generate from — [agent:team box set] <Dockerfile> instead';
        const r = teamBox.writeBox(teamDir, text, { seat, log, fromBootstrap: teamBox.bootstrapAncestor(bootstrap) });
        if (!r.ok) return `error: the generated definition was refused: ${r.error}`;
        return `${head(r)} — generated from bootstrap ${r.meta.fromBootstrap}, saved to ${r.file}; checked for form; not built${keptNote(r)}`;
      }
      return `error: box action must be set | init | show | clear (got "${action}")`;
    },

    async _handleTeamSandbox(team, intent, reply, session = null) {
      const action = intent.action || 'up';
      if (!SANDBOX_ACTIONS.includes(action)) {
        reply(`error: sandbox action must be ${SANDBOX_ACTIONS.join(' | ')} (got "${action}")`);
        return;
      }
      const mgr = typeof getSandboxManager === 'function' ? getSandboxManager() : null;
      const env = deps.env || process.env;
      if (!mgr && runningInSandboxBox(env) && action === 'restart') {
        reply('sandbox restart is desktop-only: it kills every seat in the box, including the one asking — ask the operator, or a desktop seat');
        return;
      }
      if (!mgr && session && runningInSandboxBox(env) && SANDBOX_RELAY_VERBS.includes(action) && env.CLODEX_HOST_LABEL) {
        let args = '';
        if (action === 'port') args = [intent.op, intent.spec, intent.proto ? `proto:${intent.proto}` : null, intent.label].filter(Boolean).join(' ');
        else if (action === 'bootstrap') args = [intent.op, ...(intent.op === 'packages' ? (intent.packages || []) : [intent.field])].filter(Boolean).join(' ');
        const task = { kind: 'sandbox', verb: action, args };
        if (action === 'bootstrap' && typeof intent.body === 'string' && intent.body) {
          const bytes = Buffer.byteLength(intent.body, 'utf8');
          if (bytes > SANDBOX_RELAY_BODY_MAX) { reply(`error: bootstrap.${intent.op} is ${bytes} bytes; the cap is ${SANDBOX_RELAY_BODY_MAX}`); return; }
          task.body = intent.body;
        }
        const r = this._sendToFederatedTarget(session.name, `board@${env.CLODEX_HOST_LABEL}`, `sandbox ${action}${args ? ` ${args}` : ''}`, false, {
          session, onBounce: (m) => reply(m), task,
        });
        if (r && r.queued) reply(`sandbox ${action} sent to the host — its answer follows`);
        return;
      }
      if (!mgr) { reply('error: sandboxes are not enabled on this host — inside a sandbox box there is no docker; run [agent:team sandbox …] from a desktop seat, or use Settings > Sandboxes on the desktop'); return; }

      const boxId = `team-${team.name}`;
      if (!BOX_ID_RE.test(boxId)) {
        reply(`error: box id "${boxId}" must be lowercase letters, digits, dashes or underscores (no dots, no spaces) — rename the team`);
        return;
      }
      let box = mgr.get(boxId);
      if (!box && ['status', 'down', 'port', 'bootstrap', 'restart'].includes(action)) {
        let removed = false;
        let staleFile = null;
        if (action === 'down') {
          staleFile = this._teamSandboxFile(team);
          try { fs.unlinkSync(staleFile); removed = true; } catch {}
        }
        reply(removed
          ? `sandbox ${boxId}: no box — stale ${staleFile} removed`
          : `sandbox ${boxId}: no box — this team has none; [agent:team sandbox up] creates it`);
        return;
      }
      if (!box) {
        const made = mgr.create(boxId, `${team.name}-team`);
        if (made && made.ok === false) { reply(`error: ${made.error}`); return; }
        box = mgr.get(boxId);
        if (!box) { reply(`error: sandbox ${boxId} could not be created`); return; }
        const granted = box.setConfig({ relay: true }, { writer: 'host' });
        if (granted && granted.ok === false) { reply(`error: ${granted.error}`); return; }
      }

      const file = this._teamSandboxFile(team);
      if (action === 'down') {
        const r = await box.down();
        if (r && r.ok === false) { reply(`error: ${r.error}`); return; }
        if (typeof box.unregisterPeer === 'function') box.unregisterPeer();
        try { fs.unlinkSync(file); } catch {}
        reply(`sandbox ${boxId} down — ${file} removed, peer entry ${boxId} unregistered`);
        return;
      }
      if (['status', 'port', 'bootstrap', 'restart'].includes(action)) {
        reply((await this._sandboxVerb(team, box, action, intent, { seat: session ? session.name : null })).reply);
        return;
      }

      const patch = { workDir: team.root };
      if (intent.ref) patch.ref = intent.ref;
      else if (!box.getConfig().ref) patch.ref = SANDBOX_DEFAULT_REF;
      return this._bringUpTeamBox(team, { mgr, box, boxId, patch, action, reply });
    },

    _sandboxPeerStatus(boxId) {
      const pm = typeof getPeerManager === 'function' ? getPeerManager() : null;
      return pm ? ((pm.statuses() || []).find((p) => p && p.id === boxId) || null) : null;
    },

    async _sandboxVerb(team, box, verb, intent, { relay = false, seat = null } = {}) {
      const boxId = `team-${team.name}`;
      if (verb === 'status') {
        const st = await box.status({ live: true });
        const rows = sandboxAppPortRows(box);
        if (relay) {
          const dto = { state: st.state, ports: rows, limits: st.limits, platform: st.platform, bootstrap: st.bootstrap };
          return { reply: `sandbox ${boxId} ${dto.state}${sandboxDegradedClause(dto)}\n${dto.ports.length ? dto.ports.join('\n') : 'ports: none'}\n${sandboxLimitsRow(dto)}\n${sandboxPlatformRow(dto)}${sandboxBootstrapRows(dto)}` };
        }
        const report = await readBoxReport(box);
        const stale = sandboxImageNote(st, report);
        return { reply: `sandbox ${boxId} ${st.state}${sandboxRefClause(st)}${stale ? stale.text : ''}${sandboxPortClause(st)}${sandboxVersionClause(this._sandboxPeerStatus(boxId), report)}${sandboxDegradedClause(st)}\n${rows.length ? rows.join('\n') : 'ports: none'}\n${sandboxLimitsRow(st)}\n${sandboxPlatformRow(st)}${sandboxBootstrapRows(st)}` };
      }
      if (verb === 'restart') {
        const r = await box.restart();
        if (r && r.ok === false) return { reply: `error: ${r.error}` };
        return { reply: `restarting ${boxId} — every seat inside it dies and is restored by the box; the start hook runs after healthz` };
      }
      if (verb === 'bootstrap') return { reply: this._sandboxBootstrap(box, intent, seat) };
      let out = null;
      await this._handleTeamSandboxPort(box, intent, (m) => { out = m; });
      return { reply: out };
    },

    _sandboxBootstrap(box, intent, seat) {
      const op = intent.op || null;
      const field = intent.field || null;
      const current = normalizeBootstrap(box.getConfig().bootstrap);
      const target = typeof box.bootstrapApplyTarget === 'function' ? box.bootstrapApplyTarget() : 'rebuild';
      const appliesOn = (fields) => (fields.length === 1 && fields[0] === 'start' && target === 'restart' ? 'restart' : 'rebuild');
      const save = (patch) => {
        const saved = box.setConfig({ bootstrap: { ...current, ...patch } }, { writer: 'intent', seat });
        if (saved && saved.ok === false) return { error: `error: ${saved.error}` };
        return { bootstrap: normalizeBootstrap(saved && saved.bootstrap ? saved.bootstrap : { ...current, ...patch }) };
      };
      if (op === 'packages') {
        const packages = Array.isArray(intent.packages) ? intent.packages : [];
        if (!packages.length) return 'error: bootstrap packages needs at least one package name — [agent:team sandbox bootstrap clear packages] empties the list';
        const r = save({ packages });
        if (r.error) return r.error;
        return `bootstrap packages saved (${r.bootstrap.packages.length}): ${r.bootstrap.packages.join(' ')} — applies on the next sandbox rebuild`;
      }
      if (op === 'setup' || op === 'start') {
        const body = String(intent.body == null ? '' : intent.body);
        if (!body.trim()) return `error: bootstrap ${op} needs a body — [agent:team sandbox bootstrap ${op}] <script> … [agent:end]`;
        const r = save({ [op]: body });
        if (r.error) return r.error;
        const text = r.bootstrap[op];
        return `bootstrap ${op} saved (${Buffer.byteLength(text, 'utf8')} B, sha ${bootstrapSha(text).slice(0, 8)}) — applies on the next sandbox ${appliesOn([op])}`;
      }
      if (op === 'show' || op === 'clear') {
        if (field && !SANDBOX_BOOTSTRAP_FIELDS.includes(field)) return SANDBOX_BOOTSTRAP_USAGE;
        const fields = field ? [field] : SANDBOX_BOOTSTRAP_FIELDS;
        if (op === 'clear') {
          const patch = {};
          for (const f of fields) patch[f] = f === 'packages' ? [] : '';
          const r = save(patch);
          if (r.error) return r.error;
          return `bootstrap ${fields.join(', ')} cleared — applies on the next sandbox ${appliesOn(fields)}`;
        }
        const history = Array.isArray(box.getConfig().bootstrapHistory) ? box.getConfig().bootstrapHistory : [];
        return fields.map((f) => {
          const text = bootstrapFieldText(current, f);
          const row = [...history].reverse().find((h) => h && h.field === f);
          const changed = row ? `last changed ${row.at} by ${row.writer}/${row.seat || '-'}` : 'never changed';
          const setupSh = bootstrapScripts(current)['setup.sh'];
          let script = '';
          if (f === 'setup') script = setupSh ? ` · script sha ${bootstrapSha(setupSh).slice(0, 8)}` : ' · no script';
          return `## ${f} (${Buffer.byteLength(text, 'utf8')} B, sha ${bootstrapSha(text).slice(0, 8)}${script}, ${changed})\n${text}`;
        }).join('\n');
      }
      return SANDBOX_BOOTSTRAP_USAGE;
    },

    async _remoteSandboxVerb({ peerId, origin, from, verb, args, body }) {
      const mgr = typeof getSandboxManager === 'function' ? getSandboxManager() : null;
      const box = mgr && typeof peerId === 'string' ? mgr.get(peerId) : null;
      if (!box) return { reply: `error: peer "${peerId}" is not a managed box` };
      const name = peerId.startsWith('team-') ? peerId.slice('team-'.length) : null;
      let team = null;
      try { team = name ? loadManifest(name) : null; } catch { team = null; }
      if (!team) return { reply: `error: no team owns box ${peerId}` };
      if (box.getConfig().relay !== true) return { reply: 'error: this box has no relay grant (Sandbox panel ▸ Advanced)' };
      const text = String(args == null ? '' : args);
      const intent = /[\]\r\n]/.test(text) ? null : parseWithRegistry(`[agent:team sandbox ${verb}${text ? ` ${text}` : ''}]`);
      if (!intent || intent.type !== 'team' || intent.sub !== 'sandbox' || intent.action !== verb) {
        return { reply: `error: bad sandbox ${verb} arguments` };
      }
      if (verb === 'bootstrap') intent.body = typeof body === 'string' ? body : '';
      let r;
      try {
        r = await this._sandboxVerb(team, box, verb, intent, { relay: true, seat: `${from}@${peerId}` });
      } catch (e) {
        r = { reply: `error: ${(e && e.message) || e}` };
      }
      log.info('intent', `relayed sandbox ${verb} from ${from}@${origin} on ${peerId}: ${String(r.reply || '').split('\n')[0]}`);
      return r;
    },

    async _handleTeamSandboxPort(box, intent, reply) {
      const prior = ((box.portsState() || {}).ports || []).map((p) => ({ ...p }));
      if (intent.op === 'list') {
        const rows = sandboxAppPortRows(box);
        reply(`${rows.length ? rows.join('\n') : 'ports: none'}\n${SANDBOX_PORT_COVERAGE}`);
        return;
      }
      const m = /^(\d+)(?::(\d+))?$/.exec(intent.spec || '');
      if (intent.op === 'rm') {
        if (!m || m[2] !== undefined) { reply('error: usage: [agent:team sandbox port rm <container>]'); return; }
        const container = Number(m[1]);
        const next = prior.filter((p) => p.container !== container);
        if (next.length === prior.length) { reply(`error: no port ${container} is listed`); return; }
        const saved = await box.setConfig({ ports: next }, { writer: 'intent' });
        if (saved && saved.ok === false) { reply(`error: ${saved.error}`); return; }
        const applied = (box.portsState() || {}).applied || [];
        let state = 'unpublished';
        if (saved && saved.portsError) state = `failed: ${saved.portsError} — \`sandbox up\` retries the removal`;
        else if (applied.some((r) => r && r.container === container)) state = SANDBOX_PORT_PENDING;
        reply(`port ${container} removed (${state})`);
        return;
      }
      if (intent.op !== 'add' || !m) {
        reply('error: usage: [agent:team sandbox port add <container>[:<host>] [proto:tcp|http|https] [label]] | port rm <container> | port list');
        return;
      }
      const entry = { container: Number(m[1]), host: Number(m[2] || m[1]), proto: intent.proto || 'tcp', allInterfaces: false };
      if (intent.label) entry.label = intent.label;
      const existing = prior.find((p) => p.container === entry.container && p.host === entry.host);
      if (existing) {
        reply(`already listed: ${sandboxAppPortRow(existing, (box.portsState() || {}).applied)}`);
        return;
      }
      const saved = await box.setConfig({ ports: [...prior, entry] }, { writer: 'intent' });
      if (saved && saved.ok === false) { reply(`error: ${saved.error}`); return; }
      const st = box.portsState() || {};
      const row = (st.ports || []).find((p) => p.container === entry.container && p.host === entry.host) || entry;
      reply(sandboxAppPortRow(row, st.applied, saved && saved.portsError));
    },

    async _bringUpTeamBox(team, { mgr, box, boxId, patch, action, reply }) {
      const file = this._teamSandboxFile(team);
      const saved = box.setConfig(patch);
      if (saved && saved.ok === false) { reply(`error: ${saved.error}`); return { ok: false }; }

      const seed = seedClaudeToken(mgr, box);

      const startedBefore = await readContainerStartedAt(box);
      const r = action === 'rebuild' ? await box.rebuild() : await box.up();
      if (r && r.ok === false) { reply(`error: ${r.error}`); return { ok: false }; }
      if (r && r.peerRegistered === false) reply(`peer NOT registered: ${r.peerError}`);
      const st = await box.status();
      const startedAfter = await readContainerStartedAt(box);
      const early = sandboxImageNote(st, await readBoxReport(box));
      const imageNote = early ? early.text : '';
      const ports = (st && st.ports) || (r && r.ports) || {};
      const token = box.remoteToken();
      let shipped;
      try {
        shipped = this._shipTeamIntoBox(team, box);
      } catch (e) {
        shipped = { dir: null, line: `team NOT shipped: ${e.message}` };
      }
      reply(shipped.line);
      const record = {
        boxId,
        ref: (st && st.ref) || null,
        sha: (st && st.sha) || null,
        webUrl: ports.web ? `http://127.0.0.1:${ports.web}` : null,
        wireUrl: ports.wire ? `http://127.0.0.1:${ports.wire}` : null,
        token,
        webToken: box.webToken(),
        teamDir: shipped.dir,
        startedAt: startedAfter,
      };
      ensureDirMode700(path.dirname(file));
      atomicWriteFileSync(file, `${JSON.stringify(record, null, 2)}\n`);

      const configured = normalizeBootstrap(box.getConfig().bootstrap);
      const healthMs = configured.packages.length || configured.setup ? HEALTH_TIMEOUT_MS + SETUP_TIMEOUT_S * 1000 : HEALTH_TIMEOUT_MS;
      const health = await box.waitHealthy(healthMs);
      if (!health || health.ok === false) { reply(`error: ${(health && health.error) || 'health check failed'}${imageNote}`); return { ok: false }; }
      const booted = await box.status();
      const setupRec = booted && booted.bootstrap && booted.bootstrap.degraded ? (booted.bootstrap.setup || {}) : null;
      if (setupRec) {
        reply(`box ${boxId} is up but ENVIRONMENT DEGRADED: setup failed exit ${boxText(setupRec.exit)} at ${boxText(setupRec.at)} — no seats seeded; fix the script ([agent:team sandbox bootstrap show setup]) and [agent:team sandbox rebuild], or Start without hooks from the Sandbox panel${imageNote}`);
        return { ok: false, degraded: true };
      }

      const seeds = [
        { name: 'bash', type: 'bash', cwd: SANDBOX_HOME_DIR },
        { name: team.lead, team: team.name },
      ];
      const seeded = await seedSandboxSessions({
        wireUrl: record.wireUrl, token, seeds, optional: [team.lead], fetch: seedFetch,
      });
      if (!seeded || seeded.ok === false) { reply(`error: ${oneLineOf((seeded && seeded.error) || 'seeding failed')}${imageNote}`); return { ok: false }; }
      const results = seeded.results || [];
      const leadResult = results.find((r) => r.name === team.lead);
      const ready = results.filter((r) => r.name !== team.lead && r.state !== 'failed').map((r) => r.name);

      const report = await readBoxReport(box);
      const stale = sandboxImageNote(record, report);
      reply(`sandbox ${boxId} ${action} @ ${stale ? (stale.from ? sha8(stale.from) : 'unknown') : sha8(record.sha)}${sandboxRefClause(record)}`
        + `${stale ? stale.text : ''}`
        + `${sandboxVersionClause(this._sandboxPeerStatus(boxId), report)}`
        + `${sandboxPortClause({ ports })}`
        + ` · healthy in ${Math.round((health.ms || 0) / 1000)}s`
        + `${recreatedClause(startedBefore, startedAfter)}`
        + ` · seeded ${ready.join(', ')}`
        + ` · token in ${file}`
        + `${claudeSeedClause(seed, boxId)}`
        + `${leadSeedClause(leadResult, team.lead)}`);
      return { ok: true, record, webUrl: record.webUrl };
    },

    _teamFileDeps() {
      return { fs, path, teamsDir, listTeams };
    },

    _deriveRoleModelTemplate(team, name, intent) {
      const roles = (team && team.roles && typeof team.roles === 'object') ? team.roles : {};
      if (!ROLE_RE.test(name)) return { ok: false, error: `role name "${name}" must match ${ROLE_RE} (${team.file})` };
      if (RESERVED_ROLE_KEYS.has(name)) return { ok: false, error: `the "${name}" role is operator-owned topology; ${intent.sub === 'role-add' ? 'add' : 'edit'} it via the app, not an intent/mutator (${team.file})` };
      if (intent.sub === 'role-set' && !roles[name]) return { ok: false, error: `role "${name}" not found on team "${team.name}" — use role-add (${team.file})` };
      if (intent.sub === 'role-add' && roles[name]) return { ok: false, error: `role "${name}" already exists on team "${team.name}" — use role-set` };
      const current = roles[name] && typeof roles[name] === 'object' ? roles[name].template : null;
      const sharers = this._rolesNaming(team, 'template', name).filter((r) => r !== name);
      if (sharers.length) return { ok: false, error: `template "${name}" is named by role(s): ${sharers.join(', ')} — model: would re-model them too; name a different role or repoint them first` };
      const stem = intent.template || current || 'clodex-team-hand';
      let base = readTeamJson({ fs, path }, team, 'templates', stem);
      if (!base) {
        try { base = allTemplates().find((t) => t && t.name === stem) || null; }
        catch { base = null; }
      }
      if (!base) return { ok: false, error: `no template "${stem}" to derive from` };
      const baseType = base.type || DEFAULT_TYPE;
      const adapter = adapterFor(baseType);
      if (!adapter) return { ok: false, error: `template "${stem}" names type "${base.type}" — known: ${PLATFORMS.join(', ')}` };
      const id = resolveModelId(baseType, intent.model);
      if (!id) {
        const aliases = Object.keys(adapter.model.aliases);
        return { ok: false, error: aliases.length
          ? `model "${intent.model}" is not a model id or alias (${aliases.join(', ')})`
          : `model "${intent.model}" is not a model id — Codex takes no aliases` };
      }
      const deps = this._teamFileDeps();
      const target = teamTemplatePath(deps, team.name, name);
      let prior = null;
      try { prior = target ? fs.readFileSync(target) : null; } catch { prior = null; }
      const res = teamTemplateSave(deps, team.name, name, deriveModelTemplate(base, name, id), { derived: true });
      if (!res.ok) return { ok: false, error: res.error };
      this._refreshAppMenuQuietly();
      const undo = () => {
        try {
          if (prior != null) { fs.writeFileSync(res.file, prior); return; }
          fs.unlinkSync(res.file);
          try { fs.rmdirSync(path.dirname(res.file)); } catch {}
        } catch {}
        this._refreshAppMenuQuietly();
      };
      return { ok: true, undo, clause: ` — template "${name}" derived from ${stem} with --model ${id} (${res.file})${res.kept ? `; kept ${res.kept.join(', ')}` : ''}` };
    },

    _deriveRoleEffortTemplate(team, name, intent) {
      const roles = (team && team.roles && typeof team.roles === 'object') ? team.roles : {};
      if (!ROLE_RE.test(name)) return { ok: false, error: `role name "${name}" must match ${ROLE_RE} (${team.file})` };
      const reviewerOnly = name === 'reviewer' && intent.sub === 'role-set'
        && !intent.model && !intent.prompt && !intent.template && !intent.dispatch && !intent.cwd;
      if (RESERVED_ROLE_KEYS.has(name) && !reviewerOnly) {
        return { ok: false, error: `the "${name}" role is operator-owned topology; ${intent.sub === 'role-add' ? 'add' : 'edit'} it via the app, not an intent/mutator${name === 'reviewer' ? ' — effort: (with account:) is the only kv it takes alone' : ''} (${team.file})` };
      }
      if (intent.sub === 'role-set' && !roles[name]) return { ok: false, error: `role "${name}" not found on team "${team.name}" — use role-add (${team.file})` };
      if (intent.sub === 'role-add' && roles[name]) return { ok: false, error: `role "${name}" already exists on team "${team.name}" — use role-set` };
      if (!reviewerOnly) {
        const sharers = this._rolesNaming(team, 'template', name).filter((r) => r !== name);
        if (sharers.length) return { ok: false, error: `template "${name}" is named by role(s): ${sharers.join(', ')} — effort: would re-effort them too; name a different role or repoint them first` };
      }
      const current = roles[name] && typeof roles[name] === 'object' ? roles[name].template : null;
      const stem = intent.template || current || (reviewerOnly ? DEFAULT_REVIEWER_TEMPLATE : 'clodex-team-hand');
      let base = readTeamJson({ fs, path }, team, 'templates', stem);
      if (!base) {
        try { base = allTemplates().find((t) => t && t.name === stem) || null; }
        catch { base = null; }
      }
      if (!base) return { ok: false, error: `no template "${stem}" to derive from` };
      const rolePrompt = roles[name] && typeof roles[name].prompt === 'string' ? roles[name].prompt : null;
      if (reviewerOnly && current && current !== name && rolePrompt
          && typeof base.systemPromptFile === 'string' && base.systemPromptFile && base.systemPromptFile !== rolePrompt) {
        return { ok: false, error: `reviewer names template "${current}" explicitly; set Effort on that template in the editor (${team.file})` };
      }
      const baseType = base.type || DEFAULT_TYPE;
      if (!adapterFor(baseType)) return { ok: false, error: `template "${stem}" names type "${base.type}" — known: ${PLATFORMS.join(', ')}` };
      const effort = resolveEffort(baseType, intent.effort);
      if (effort && typeof effort === 'object') return { ok: false, error: effort.error };
      const deps = this._teamFileDeps();
      const target = teamTemplatePath(deps, team.name, name);
      let prior = null;
      try { prior = target ? fs.readFileSync(target) : null; } catch { prior = null; }
      const res = teamTemplateSave(deps, team.name, name, deriveEffortTemplate({ ...base, type: baseType }, name, effort), { derived: true });
      if (!res.ok) return { ok: false, error: res.error };
      this._refreshAppMenuQuietly();
      const undo = () => {
        try {
          if (prior != null) { fs.writeFileSync(res.file, prior); return; }
          fs.unlinkSync(res.file);
          try { fs.rmdirSync(path.dirname(res.file)); } catch {}
        } catch {}
        this._refreshAppMenuQuietly();
      };
      const what = effort ? `effort ${effort}` : 'no effort (the CLI default)';
      return { ok: true, undo, reserved: RESERVED_ROLE_KEYS.has(name), clause: ` — template "${name}" derived from ${stem} with ${what} (${res.file})${res.kept ? `; kept ${res.kept.join(', ')}` : ''}` };
    },

    _refreshAppMenuQuietly() {
      try { if (typeof refreshAppMenu === 'function') refreshAppMenu(); } catch {}
    },

    _rolesNaming(team, field, stem) {
      const roles = (team && team.roles && typeof team.roles === 'object') ? team.roles : {};
      return Object.entries(roles)
        .filter(([, def]) => def && typeof def === 'object' && def[field] === stem)
        .map(([roleName]) => roleName)
        .sort();
    },

    _staleHostSuffix(now = Date.now(), seams = {}) {
      try {
        const dir = seams.dir || __dirname;
        const runRoot = seams.runRoot || path.join(REGISTRY_DIR, 'run');
        const notice = hostNotice(
          runRoot,
          dir,
          { pid: process.pid, startedAt: now - Math.round(process.uptime() * 1000), root: dir },
          { now },
        );
        return notice ? ` — NOTE: ${notice}` : '';
      } catch { return ''; }
    },

    _hostIsThisTeamsCode(team, seams = {}) {
      const dir = seams.dir || __dirname;
      const root = team && team.root;
      if (!root) return false;
      try { return fs.realpathSync(root) === fs.realpathSync(dir); } catch { return false; }
    },

    _handleTask(session, intent) {
      let stale = '';
      const reply = (msg) => {
        if (/^error:/.test(msg)) this.recordMisfire(session, 'bounce', intent, msg);
        this._injectText(session, `[agent:task] ${msg}${stale}`, { parkable: true });
      };
      const ack = (msg) => this._taskAck(session, `[agent:task] ${msg}${stale}`);
      if (intent.sub === 'done' && intent.extra) {
        const report = String(intent.body == null ? '' : intent.body).trim();
        reply(`error: done does not take the word "${intent.extra}" — after the ticket id only \`now\` is accepted (deliver the report to the lead at once); ticket kept open, report NOT delivered${this._spillRejectedPayload(session, 'task done', report)}`);
        return;
      }
      if (intent.sub === 'done' && intent.board && intent.board !== SELF_LABEL) {
        const report = String(intent.body == null ? '' : intent.body).trim();
        if (!report) { reply('error: done needs a report — [agent:task done <id>] <what you did>'); return; }
        const r = this._sendToFederatedTarget(session.name, `board@${intent.board}`, report, false, {
          session, onBounce: (m) => reply(m), task: { kind: 'done', id: intent.id },
        });
        if (r && r.queued) reply(`done ${intent.id}@${intent.board} sent to that board — its answer follows.`);
        return;
      }
      let team;
      try { team = this._teamOf(session); } catch { team = null; }
      const shared = team ? [] : this._teamsOf(session);
      if (shared.length > 1) {
        if (intent.sub === 'list') { this._sharedTaskList(session, shared, intent, reply); return; }
        reply(`${this._noTeamError(session)}${this._spillRejectedPayload(session, `task ${intent.sub}`, String(intent.body == null ? '' : intent.body).trim())}`);
        return;
      }
      // This is the only rejecting return reached before the verb runs, so the payload spill lives here
      // rather than in each verb.
      if (!team) {
        team = this._soloContext(session);
        if (!team) { reply(`error: this session is not on a team and is not inside a git repository — a ticket needs a project to belong to${this._spillRejectedPayload(session, `task ${intent.sub}`, String(intent.body == null ? '' : intent.body).trim())}`); return; }
      }
      try { stale = this._hostIsThisTeamsCode(team) ? this._staleHostSuffix() : ''; } catch { stale = ''; }
      try {
        switch (intent.sub) {
          case 'add': this._taskAdd(session, team, intent, reply, ack); break;
          case 'assign': this._taskAssign(session, team, intent, reply, ack); break;
          case 'start': this._taskStart(session, team, intent, reply, ack); break;
          case 'done': this._taskDone(session, team, intent, reply); break;
          case 'reject': this._taskReject(session, team, intent, reply, ack); break;
          case 'respec': this._taskRespec(session, team, intent, reply, ack); break;
          case 'cancel': this._taskCancel(session, team, intent, reply, ack); break;
          case 'accept': this._taskAccept(session, team, intent, reply, ack).catch((e) => {
            log.warn('intent', `task accept ${intent.id} by ${session.name} failed: ${e.message}`);
            reply(`error: accept ${intent.id || ''} failed: ${e.message}`);
          }); break;
          case 'park': this._taskPark(session, team, intent, reply, ack); break;
          case 'verify': this._taskVerify(session, team, intent, reply, ack); break;
          case 'unhold': this._taskUnhold(session, team, intent, reply, ack).catch((e) => {
            log.warn('intent', `task unhold ${intent.id} by ${session.name} failed: ${e.message}`);
            reply(`error: unhold ${intent.id || ''} failed: ${e.message}`);
          }); break;
          case 'retry': this._taskRetry(session, team, intent, reply, ack); break;
          case 'list': this._taskList(session, team, intent, reply); break;
        }
      } catch (e) {
        log.warn('intent', `task ${intent.sub} ${intent.id || ''} by ${session.name} failed: ${e.message}`);
        reply(`error: task ${intent.sub} failed: ${e.message}`);
      }
    },

    _seatTicketLead(seat) {
      const rec = getPersistence().get(seat.name);
      const ticketId = rec && rec.ticketId;
      if (!ticketId) {
        const by = rec && typeof rec.spawnedBy === 'string' ? rec.spawnedBy : null;
        const byTeam = (by && by !== seat.name && this.sessions.has(by)) ? this._teamOfOrNull(this.sessions.get(by)) : null;
        return (byTeam && byTeam.lead === by) ? { lead: by, ticketId: null } : null;
      }
      const team = this._teamOfOrNull(seat);
      if (!team || !team.lead || team.lead === seat.name) return null;
      return { lead: team.lead, ticketId };
    },

    _relayPermissionToLead(seat, id) {
      try {
        const rec = seat.streamPermissions && seat.streamPermissions.get(id);
        if (!rec) return;
        const sent = seat._permRelayed || (seat._permRelayed = new Set());
        if (sent.has(id)) return;
        const owner = this._seatTicketLead(seat);
        if (!owner) return;
        sent.add(id);
        if (owner.ticketId && seat._permHold) seat._permHold.ids.add(id);
        else if (owner.ticketId) {
          const team = this._teamOfOrNull(seat);
          if (team && team.root && this._recordTicketEvent(team.root, owner.ticketId, { kind: 'permission-hold', by: 'permission', seat: seat.name })) {
            seat._permHold = { root: team.root, ticketId: owner.ticketId, ids: new Set([id]) };
          }
        }
        const flat = (v) => maskSecrets(String(v || '')).replace(/\r\n|[\n\v\f\r\x85\p{Zl}\p{Zp}]/gu, ' ⏎ ');
        const tag = `[permission ${seat.name} ${flat(id)}]`;
        const preview = flat(rec.preview || rec.displayName).slice(0, 300);
        const tool = flat(rec.toolName || rec.displayName || 'a tool').slice(0, 80);
        const r = this._gatedDeliver(owner.lead, 'permission',
          `${tag} ${owner.ticketId ? `ticket ${owner.ticketId}` : 'spawned by you'}: ${tool} — ${preview}\n`
          + `Answer: [agent:permit ${seat.name} ${flat(id)} allow] or [agent:permit ${seat.name} ${flat(id)} deny]; the Requests list in the attention view still works.`,
          false, tag);
        if (r && r.error) {
          log.warn('intent', `permission relay for ${seat.name} ${id} to ${owner.lead} failed: ${r.error}`);
          this._shadowLog({ type: 'permission-relay-error', seat: seat.name, id, error: r.error });
        }
      } catch (e) {
        this._shadowLog({ type: 'permission-relay-error', seat: seat && seat.name, id, error: e.message });
      }
    },

    _releasePermissionHold(seat) {
      const hold = seat && seat._permHold;
      if (!hold) return;
      const live = seat.streamPermissions;
      if (live && [...hold.ids].some((id) => live.has(id))) return;
      seat._permHold = null;
      this._recordTicketEvent(hold.root, hold.ticketId, { kind: 'permission-released', by: 'permission', seat: seat.name });
    },

    _recordTicketEvent(root, ticketId, ev) {
      try {
        const tickets = ticketsStore.loadForSave(root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return false;
        recordEvent(rec, ev);
        ticketsStore.save(root, tickets);
        return true;
      } catch (e) {
        log.error('ticket', `${ev.kind} event for ${ticketId} not recorded: ${e.message}`);
        return false;
      }
    },

    _handlePermit(session, intent) {
      const reply = (msg) => this._injectText(session, msg, { parkable: true });
      const name = intent.seat;
      const seat = this.sessions.get(name);
      const owner = seat ? this._seatTicketLead(seat) : null;
      if (!owner || owner.lead !== session.name) { reply(`permit: only ${name}'s lead can answer its requests`); return; }
      const say = (what) => reply(`[agent:permit] ${name} ${intent.id}: ${what}`);
      const refusal = this._permitRefusal(seat);
      if (refusal) { say(refusal); return; }
      const rec = seat.streamPermissions && seat.streamPermissions.get(intent.id);
      if (!rec) { say('request is stale'); return; }
      const { pick, error } = this._permitChoice(rec, intent.choice);
      if (!pick) { say(error); return; }
      const r = this.seatPermission(name, rec.id, pick.id, 'lead');
      if (!r || !r.ok) { say((r && r.error) || 'failed'); return; }
      const verb = intent.choice === 'allow' ? 'allowed' : 'denied';
      this._shadowLog({ type: 'permit', seat: name, id: rec.id, choice: pick.id, by: session.name });
      log.warn('session', `${name}: ${verb} ${rec.displayName || rec.toolName || 'a permission request'} by its lead ${session.name}`);
      say(verb);
    },

    _permitRefusal(seat) {
      if (seat._codexPrompt) return CODEX_PERMIT_REFUSAL;
      if (seat.io !== 'stream') return 'not a stream seat';
      return null;
    },

    _permitChoice(rec, choice) {
      const choices = Array.isArray(rec.choices) ? rec.choices : [];
      const pick = choices.find((c) => c && c.kind === choice);
      if (!pick) return { pick: null, error: `no ${choice} choice — available: ${choices.map((c) => c && c.id).filter(Boolean).join(', ') || '(none)'}` };
      return { pick, error: null };
    },

    operatorPermit(name, id, fingerprint, answer) {
      const seat = this.sessions.get(name);
      const rec = seat && !seat._dead && seat.streamPermissions ? seat.streamPermissions.get(id) : null;
      if (!rec) return { ok: false, error: 'no such request' };
      if (holdFingerprint(name, seat.incarnation || null, rec) !== fingerprint) return { ok: false, error: 'request changed' };
      const refusal = this._permitRefusal(seat);
      if (refusal) return { ok: false, error: refusal };
      const { pick, error } = this._permitChoice(rec, answer);
      if (!pick) return { ok: false, error };
      const r = this.seatPermission(name, rec.id, pick.id, 'operator');
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'failed' };
      const verb = answer === 'allow' ? 'allowed' : 'denied';
      this._shadowLog({ type: 'permit', seat: name, id: rec.id, choice: pick.id, by: 'operator' });
      log.warn('session', `${name}: ${verb} ${rec.displayName || rec.toolName || 'a permission request'} by the operator`);
      const owner = this._seatTicketLead(seat);
      if (owner) {
        const tag = `[permission ${name} ${maskSecrets(String(id)).replace(/\s+/gu, ' ')}]`;
        const d = this._gatedDeliver(owner.lead, 'permission', `${tag} the operator ${verb} this request through the operator protocol; nothing is left for you to answer.`, false, tag);
        if (d && d.error) log.warn('intent', `operator permit note for ${name} ${id} to ${owner.lead} failed: ${d.error}`);
      }
      return { ok: true };
    },

    _remoteTaskDone({ senderTag, origin, ticketId, report }) {
      let names = [];
      try { names = typeof listTeams === 'function' ? listTeams() : []; } catch { names = []; }
      for (const name of names) {
        let team;
        try { team = loadManifest(name); } catch { continue; }
        if (!team || !team.root || team.sandboxed) continue;
        let tickets;
        try { tickets = ticketsStore.read(team.root); } catch { continue; }
        if (!tickets.some((t) => t.id === ticketId && t.assignee === senderTag && (!t.team || t.team === team.name))) continue;
        const pseudo = { name: senderTag, cwd: team.root, agentType: null, remote: true };
        let captured = null;
        this._taskDone(pseudo, team, { sub: 'done', id: ticketId, body: report }, (msg) => { captured = msg; });
        log.info('intent', `remote task done ${ticketId} from ${senderTag} (origin ${origin}) on ${team.name}: ${String(captured || 'closed').split('\n')[0]}`);
        return {
          ok: !/^error:/.test(captured || ''),
          reply: captured || `ticket ${ticketId} done — report delivered to ${team.lead}`,
          lead: team.lead,
        };
      }
      return { ok: false, reply: `no ticket ${ticketId} assigned to ${senderTag} on this host` };
    },

    _assigneeMissText(team, who) {
      let stopped = null;
      try { stopped = this.sessions.has(who) ? null : getPersistence().get(who); } catch { stopped = null; }
      if (stopped && stopped.exitedAt) return `"${who}" is a seat on ${team && team.name} but it is stopped — it can be resumed, then assigned to`;
      return ((team && team.solo)
        ? `"${who}" is not a live session in ${team.name} — with no team, an assignee is a live session name`
        : `"${who}" is neither a team role nor a live seat on ${team.name}`)
        + (String(who).includes('@') ? ' (name@peer needs that peer online with dm federation)' : '');
    },

    _foreignRowRefusal(team, ticket) {
      if (!team || team.solo || !ticket || !ticket.team || ticket.team === team.name) return null;
      let owner;
      try { owner = loadManifest(ticket.team); } catch { return null; }
      return `error: ${ticket.id} belongs to team ${ticket.team} — its lead (${(owner && owner.lead) || 'unknown'}) dispatches it`;
    },

    _ownRowFilter(team) {
      if (!team || team.solo) return () => true;
      let names = null;
      return (t) => {
        if (!t || !t.team || t.team === team.name) return true;
        if (!names) {
          try { names = typeof listTeams === 'function' ? new Set(listTeams()) : null; } catch { names = null; }
          if (!names) return false;
        }
        return !names.has(t.team);
      };
    },

    _teamsOnRoot(root) {
      let names = [];
      try { names = typeof listTeams === 'function' ? listTeams() : []; } catch { names = []; }
      return names.filter((n) => { try { return loadManifest(n).root === root; } catch { return false; } });
    },

    _isRemoteSeat(name) {
      return typeof name === 'string' && name.includes('@');
    },

    boxPathFor(team, hostPath) {
      const rel = path.relative(team.root, hostPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      return path.posix.join(SANDBOX_WORK_DIR, rel.split(path.sep).join('/'));
    },

    _treeRuleText(ticket) {
      return ticket.done === 'report'
        ? 'This ticket closes on its task-folder files and your report: commit nothing and leave no changed or untracked file in this tree, or its `done` is refused (ignored files pass that check and are deleted with the tree at ACCEPT, so findings belong in the task folder); never push, do not merge.'
        : `Commit to ${ticket.worktree.branch} as you go, never push, do not merge.`;
    },

    _boxWorkInLine(team, ticket, seat) {
      const boxTree = (this._isRemoteSeat(seat) && ticket && ticket.worktree && ticket.worktree.path && team && team.root)
        ? this.boxPathFor(team, ticket.worktree.path) : null;
      if (!boxTree) return '';
      return `WORK IN: ${boxTree} (git worktree, branch ${ticket.worktree.branch}) — this is your cwd on ${seat.slice(seat.indexOf('@') + 1)}; `
        + `the same tree is ${ticket.worktree.path} on the board's host. `
        + `${this._treeRuleText(ticket)} `
        + `The shared checkout is ${SANDBOX_WORK_DIR}; do not edit files there. `
        + 'Never run `git worktree prune`, `git worktree add` or `git gc --prune` in this tree or the shared checkout from your host — '
        + "its git is older than the board's and would delete this tree's admin entry on both sides; plain add/commit/log/diff/status are fine.\n";
    },

    _resolveRemoteAssignee(who) {
      const at = who.indexOf('@');
      const name = who.slice(0, at);
      const origin = who.slice(at + 1);
      if (!AGENT_NAME_RE || !AGENT_NAME_RE.test(name) || !AGENT_NAME_RE.test(origin)) return null;
      if (typeof findPeerByOrigin !== 'function' || typeof getPeerManager !== 'function') return null;
      const pm = getPeerManager();
      const peer = pm ? findPeerByOrigin(pm.statuses() || [], origin) : null;
      if (!peer || !peer.online || !Array.isArray(peer.caps) || !peer.caps.includes('dm')) return null;
      return `${name}@${(typeof peerOriginSuffix === 'function' && peerOriginSuffix(peer, AGENT_NAME_RE)) || origin}`;
    },

    _resolveAssignee(team, who) {
      if (!who) return null;
      if (this._isRemoteSeat(who)) return this._resolveRemoteAssignee(who);
      if (team.roles && Object.prototype.hasOwnProperty.call(team.roles, who)) return who;
      if (this._teamLiveSeatNames(team).includes(who)) return who;
      return null;
    },

    _resolvableAssignTarget(team, ticket) {
      const t = ticket || {};
      return this._resolveAssignee(team, t.role)
        || this._resolveAssignee(team, t.assignee)
        || '<role|name>';
    },

    _ticketAssigneeSeat(team, ticket, liveNames = null) {
      const a = ticket && ticket.assignee;
      if (!a) return null;
      if (this._isRemoteSeat(a)) return a;
      const live = liveNames || this._teamLiveSeatNames(team);
      const isRoleKey = (k) => !!(k && team.roles && Object.prototype.hasOwnProperty.call(team.roles, k));
      const firstSeatFor = (roleKey) => {
        for (const name of live) {
          if (matchSeatRole(team, name) === roleKey) return name;
        }
        return null;
      };
      if (isRoleKey(a)) return firstSeatFor(a);
      if (live.includes(a)) return a;
      if (ticket.worktree) return null;
      if (this._seatMintPending(a)) return a;
      if (!isRoleKey(ticket.role)) return null;
      return firstSeatFor(ticket.role);
    },

    _seatMintPending(name) {
      try {
        const rec = getPersistence().get(name);
        return !!(rec && rec.ephemeral === true && !rec.createdAt);
      } catch { return false; }
    },

    _repinTicketToSeat(team, ticket) {
      const a = ticket && ticket.assignee;
      if (!a) return null;
      const isRoleKey = (k) => !!(k && team.roles && Object.prototype.hasOwnProperty.call(team.roles, k));
      // Two shapes re-pin: a ticket still on its role, and one whose pinned seat died and degraded to
      // ticket.role; leaving the latter pinned to a dead name re-degrades it on every resolution.
      const role = isRoleKey(a) ? a : (ticket.role || null);
      if (!isRoleKey(role)) return null;
      if (a !== role && this._teamLiveSeatNames(team).includes(a)) return null;
      const seat = this._ticketAssigneeSeat(team, ticket);
      if (!seat || seat === team.lead || seat === a) return null;
      ticket.role = role;
      ticket.assignee = seat;
      return seat;
    },

    // `replay` marks a redelivery in the text itself: the seat cannot tell a replay from a fresh
    // assignment, so unmarked it silently double-executes.
    // `onWrite(disposition)` fires when the bytes are durable ('injected' or 'parked'), never on enqueue;
    // a caller that persists "this seat has been told" must stamp from it, not from the `queued` return.
    // `fromBacklog` is caller-supplied and never stamped on the ticket: the assignee is already reassigned
    // here, and a flag on disk would resurface on a later replay describing a state long gone.
    _deliverTicketSpec(team, ticket, specText, fromName, urgent = false, replay = false, respec = false, onWrite = null, fromBacklog = false, prelude = '', alsoOpen = '') {
      const seat = this._ticketAssigneeSeat(team, ticket);
      if (!seat) return { undelivered: true };
      if (seat === team.lead) return { self: true };
      const remote = this._isRemoteSeat(seat);
      if (remote && replay) return { undelivered: true, remote: true };
      // Worded true of both replay cases (respawn, and never reached a seat): "your process restarted"
      // would be false in the second.
      // Working tree first, since a dead incarnation may never have written an artifact; three branches,
      // because a done/not-done pair sends partial work down the destructive "start over".
      // A respec is marked like a replay: a spilled body looks like a fresh dispatch, and a seat reading it
      // that way compacts and starts clean, discarding in-flight work.
      const head = replay
        ? `[ticket ${ticket.id} REPLAY] this ticket was already open and assigned to you when this process `
          + `started, so an earlier incarnation of you may have already done some or all of it. `
          + `BEFORE you build, edit, or commit anything: run \`git status\` and \`git log\` and check the task `
          + `artifact. Then — if the work is DONE, close the ticket instead of redoing it; if NOTHING was `
          + `started, do the task as specified below; if it is PARTIALLY done, do NOT restart it — report what `
          + `you found and ask how to proceed.\n`
        : respec
          ? `[ticket ${ticket.id} RESPEC] the lead has REPLACED this ticket's spec — you are already working `
            + `it, so do NOT start over and do NOT compact: keep the tree and the context you have. The text `
            + `below SUPERSEDES the spec you were given; re-read it, keep whatever work still applies, and `
            + `discard only what the new spec contradicts. If work you have already done is now out of scope, `
            + `say so in your report rather than silently reverting it.\n`
          : `[ticket ${ticket.id}] `;
      const respecCount = Array.isArray(ticket.respecs) ? ticket.respecs.length : 0;
      const supersededLine = (!respec && respecCount)
        ? `This ticket's spec was REPLACED ${respecCount === 1 ? 'once' : `${respecCount} times`} while it was open, and only the `
          + `current revision is below — the earlier ones are recorded on the ticket but are NOT reproduced here, so a `
          + `correction written as a delta reads as the whole job. If work is already in the tree that the text below never `
          + `mentions, it is more likely a superseded instruction than stray work: do not delete it on that basis, report it.\n`
        : '';
      const backlogLine = fromBacklog
        ? `This ticket had no assignee until this dispatch, so its body was written while nobody was on it and may `
          + `tell you it is blocked, parked, or awaiting someone's word before you start. On that ONE question — whether to `
          + `begin — the board is current and the body is a filing-time snapshot: the board says start, so start. This `
          + `discharges nothing else. Every other caveat, constraint, scope fence and hazard in the body stands exactly as `
          + `written. And if the body gates on a specific condition you cannot confirm was met, report that rather than `
          + `assuming it was discharged.\n`
        : '';
      const hasTree = !!(ticket && ticket.worktree && ticket.worktree.path);
      const boxTree = (remote && hasTree && team && team.root) ? this.boxPathFor(team, ticket.worktree.path) : null;
      const wtLine = (!remote && hasTree)
        ? `WORK IN: ${ticket.worktree.path} (git worktree, branch ${ticket.worktree.branch}) — this is your cwd. `
          + `${this._treeRuleText(ticket)} `
          + `${team && team.root ? `The shared checkout is ${team.root}; do not edit files there.` : ''}\n`
        : boxTree ? this._boxWorkInLine(team, ticket, seat) : '';
      // Separate from `WORK IN:`, which must stay the tree root (git commands run there); `role || assignee`
      // because `role` is unset until pinned, and hasOwnProperty because a seat name can equal a prototype key.
      const roleName = (ticket && (ticket.role || ticket.assignee)) || '';
      const roleDef = (team && team.roles && roleName
        && Object.prototype.hasOwnProperty.call(team.roles, roleName)) ? team.roles[roleName] : null;
      // Read through `_roleCwdRel`, the spawn resolver's helper, never raw `roleDef.cwd`: a hand-edited
      // `../../x` or `/etc` would name a path outside the worktree.
      const roleCwdRel = this._roleCwdRel(roleDef).rel;
      // Rides only on a cwd the spawn resolver accepted (it also refuses a missing dir, an escaping symlink and
      // a nested team.json); a symlink that exists only inside the worktree stays unseen.
      const roleCwdHonored = !!roleCwdRel && !!(team && team.root)
        && this._resolveRoleCwd(team, roleDef).fallback === null;
      const areaRoot = remote ? boxTree : (hasTree ? ticket.worktree.path : null);
      const areaLine = (roleCwdHonored && areaRoot)
        ? `YOUR AREA in that tree: ${remote ? path.posix.join(areaRoot, roleCwdRel) : path.join(areaRoot, roleCwdRel)} — your role works in "${roleCwdRel}". `
          + `The tree ROOT above stays the path for git commands and for the suite; this is where your files live.\n`
        : '';
      // The tree check is a second condition: a role edited to `spawn` mid-flight, or a mint failure, can leave a
      // real worktree on the record, and the text must yield to that pointer.
      const sharedLine = (roleDef && (roleDef.dispatch === 'spawn' || (roleDef.dispatch === 'worktree' && ticket && ticket.done === 'report'))
        && !(ticket && ticket.worktree && ticket.worktree.path))
        ? `You are working in the SHARED checkout alongside other seats — you have no worktree and no branch of your own, `
          + `so do tree work only and leave committing to the lead.\n`
        : '';
      const remoteLine = remote
        ? `REMOTE: you are on ${seat.slice(seat.indexOf('@') + 1)}; this ticket's board is on ${SELF_LABEL}. Close it with [agent:task done ${ticket.id}@${SELF_LABEL}] <report> — it crosses the wire to the board; the board's answer comes back as [agent:task] text.\n`
        : '';
      // Rendered beside the spec, never into it: `ticket.spec` is the lead's text and only `respec` replaces it.
      const taskDirLine = remote ? '' : this._ticketTaskDirRender(team, ticket).line;
      const closeLine = remote ? '' : ticketCloseLine(ticket.id);
      // Every dispatch spills (close line ~410 chars, worktree ~730, threshold 500), so the pointer line must
      // carry the id and the close verb; a spilled body shows only "Message (N bytes) attached".
      const r = this._gatedDeliver(seat, fromName, `${prelude}${head}${remoteLine}${supersededLine}${backlogLine}${wtLine}${areaLine}${sharedLine}${taskDirLine}${alsoOpen}${closeLine}${specText}`, urgent,
        replay
          ? `[ticket ${ticket.id} REPLAY] close with ${ticketCloseVerb(ticket.id)}`
          : respec
            ? `[ticket ${ticket.id} RESPEC] close with ${ticketCloseVerb(ticket.id)}`
            : `[ticket ${ticket.id}] close with ${ticketCloseVerb(ticket.id)}`,
        // Arm first, then the caller's hook in the finally, so a throw in either cannot skip the other; the catch
        // logs because no caller sees a throw from here, and an unwatched spec must not also be invisible.
        (disposition, why) => {
          try { this._armSpecConfirm(seat, ticket.id, disposition, null, why); }
          catch (e) { log.error('intent', `spec latch arm failed for ${seat} on ${ticket.id}: ${e.message}`); }
          finally { if (onWrite) { try { onWrite(disposition, seat); } catch (e) { log.error('intent', `delivery stamp for ${seat} on ${ticket.id} failed: ${e.message}`); } } }
        }, { ticketMessage: true });
      if (!r || r.error) return { undelivered: true };
      if (r.parked) return { parked: r.parked, reason: r.reason || null };
      if (r.held) return { held: true, reason: r.held };
      return { queued: true };
    },

    _armSpecConfirm(seatName, ticketId, disposition, redirect = null, divertedBy = null) {
      if (this._isRemoteSeat(seatName)) return;
      const s = this.sessions.get(seatName);
      if (!s || !s.agentType || s._dead) return;
      const kind = redirect ? 'redirect' : 'spec';
      const live = s._specUnconfirmed;
      if (disposition === 'parked' && divertedBy === 'window' && live && live.ticketId === ticketId
          && live.kind === kind && !live.windowRearmed) {
        live.retried = false;
        live.windowRearmed = true;
        log.info('intent', `${kind} write of ${ticketId} parked by the turn-start window on ${seatName} — latch kept for one typed redelivery`);
        return;
      }
      if (disposition !== 'injected') {
        if (disposition === 'parked' && redirect && redirect.carried && live
            && live.ticketId === ticketId && live.kind === kind) {
          this._pruneOwedSpent(s, { ticketId, kind });
          s._specUnconfirmed = { ...live, ...redirect };
          log.info('intent', `${kind} write of ${ticketId} parked on ${seatName} carrying the unconfirmed ${live.label || 'rejection'} — latch kept`);
          return s._specUnconfirmed;
        }
        // Pruned on this call's ticket and kind, outside the latch-match guard below: `_drainOwedSpec` refuses
        // to run while a latch is set, so a parked redelivery finds the slot empty.
        this._pruneOwedSpent(s, { ticketId, kind });
        // Matched on kind too: a parked redirect must not retire a spec latch still watching an earlier dispatch.
        if (s._specUnconfirmed && s._specUnconfirmed.ticketId === ticketId
            && s._specUnconfirmed.kind === kind) {
          s._specUnconfirmed = null;
          clearTimeout(s._specConfirmTimer);
          s._specConfirmTimer = null;
        }
        return;
      }
      // Runs at write time, after the gates: a seat that went busy meanwhile is already working, and a latch
      // over a submitted spec would run its full window with no edge to clear it.
      if (s.activityState !== 'idle') return;
      // The retry budget carries over on ticket and kind only, never label: a second redirect's Ctrl-U destroys
      // the first's draft anyway, so separate budgets would promise a distinction the PTY cannot deliver.
      const prior = s._specUnconfirmed;
      const retried = !!(prior && prior.ticketId === ticketId && prior.kind === kind && prior.retried);
      const rearmed = !!(prior && prior.ticketId === ticketId && prior.kind === kind && prior.windowRearmed);
      // This write's Ctrl-U already destroyed the prior ticket's draft and the assignment below overwrites its
      // watcher, so the loss is owed a redelivery here rather than a second watcher.
      if (prior && prior.ticketId !== ticketId) this._oweDisplacedSpec(s, prior);
      clearTimeout(s._specConfirmTimer);
      // Anchor at write time: a respawned seat's transcript already holds this ticket's marker, and unanchored
      // every later turn matches it. No transcript yet anchors at 0, not -1, so a fresh dispatch stays answerable.
      const size = this._seatTranscriptSize(seatName);
      const since = size < 0 ? 0 : size;
      let sinceFile = null;
      try { sinceFile = fs.realpathSync(pathFor(REGISTRY_DIR, seatName, 'transcript')); } catch {}
      const carry = this._redirectCarry(seatName, ticketId, prior, redirect);
      s._specUnconfirmed = redirect
        ? { ticketId, kind, at: Date.now(), retried, since, sinceFile, ...redirect, ...carry }
        : { ticketId, kind, at: Date.now(), retried, since, sinceFile };
      if (rearmed) s._specUnconfirmed.windowRearmed = true;
      this._armSpecConfirmTimer(s);
      return s._specUnconfirmed;
    },

    _redirectCarry(seatName, ticketId, prior, redirect) {
      if (!(redirect && prior && prior.ticketId === ticketId && prior.kind === 'redirect'
          && typeof prior.reason === 'string' && prior.reason)) return null;
      if (prior.reason === redirect.reason) return prior.carried ? { reason: prior.reason, carried: true } : null;
      if (this._seatTranscriptHas(seatName, ticketId, prior.since, undefined, prior.sinceFile) === true) return null;
      const first = prior.carried ? prior.reason
        : `[ticket ${ticketId} ${prior.label || 'rejected'}] ${prior.reason}`;
      return { reason: `${first}\n[ticket ${ticketId} ${redirect.label}] ${redirect.reason}`, carried: true };
    },

    // One builder for the first delivery and the redelivery, so a replay is the first copy plus a head and
    // cannot drift from it.
    _redirectDeliveryText(ticketId, label, reason, replay = false, remoteLead = null, box = null) {
      const head = replay
        ? `[ticket ${ticketId} ${label} REDELIVERY] this was already sent to you once and no turn followed, so `
          + `you may already be holding an unsubmitted copy of it — if you have already acted on these points, `
          + `keep going rather than starting them again.\n`
        : '';
      const close = remoteLead
        ? `REMOTE: close with [agent:task done ${ticketId}@${SELF_LABEL}] <report>; it crosses the wire to the board.\n`
        : ticketCloseLine(ticketId);
      const workIn = remoteLead && box ? this._boxWorkInLine(box.team, box.ticket, box.seat) : '';
      const dirLine = box && !box.inSpec && !remoteLead ? this._seatSideLine(box.team, box.ticket, box.seat) : '';
      return `${head}[ticket ${ticketId} ${label}] ${workIn}${dirLine}${close}${reason}`;
    },

    _armSpecConfirmTimer(session) {
      session._specConfirmTimer = setTimeout(() => {
        session._specConfirmTimer = null;
        try { this._checkSpecConfirm(session); }
        catch (e) { log.error('intent', `spec confirmation check failed for ${session.name}: ${e.message}`); }
      }, SPEC_CONFIRM_MS);
      // Unref'd so the 90s window never keeps a process alive, notably every test file that dispatches a ticket.
      if (session._specConfirmTimer.unref) session._specConfirmTimer.unref();
    },

    _oweDisplacedSpec(session, prior) {
      const key = `${prior.ticketId}:${prior.kind}`;
      const spent = prior.retried || !!(session._specOwedSpent && session._specOwedSpent.has(key));
      const what = prior.kind === 'redirect'
        ? `${prior.label || 'rejection'} for ${prior.ticketId}` : `spec for ${prior.ticketId}`;
      if (spent) {
        let team; try { team = this._teamOf(session) || this._soloContext(session); } catch { team = null; }
        if (team && team.solo) {
          let tickets;
          try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
            this._oweToBoard(team, prior.ticketId, `notice of a displaced ${prior.kind || 'spec'}`, e, () => this._oweDisplacedSpec(session, prior));
            return;
          }
          team = this._soloOpenerTeam(team, tickets.find((t) => t.id === prior.ticketId));
        }
        log.error('intent', `${what} was displaced on ${session.name} with its redelivery budget spent — escalating`);
        if (team) {
          this._escalateTicket(team, prior.ticketId,
            prior.kind === 'redirect' ? 'redirect-undelivered' : 'spec-undelivered',
            `${session.name} never started a turn after ${what} was written, and a later dispatch to the same seat `
            + `cleared its composer — it is not stalled on the work, it was never told`,
            'the redelivery budget for this ticket was already spent, so no further copy was written');
        }
        return;
      }
      if (!session._specOwed) session._specOwed = [];
      if (session._specOwed.some((o) => `${o.ticketId}:${o.kind}` === key)) return;
      session._specOwed.push(prior);
      log.warn('intent', `${what} on ${session.name} was displaced by a dispatch of ${session.name}'s next ticket — queued for redelivery`);
      this._broadcast('ipc-message', {
        ts: Date.now(), from: 'clodex', to: session.name,
        kind: 'spec-displaced',
        body: `ticket ${prior.ticketId} was written but its draft was cleared by a later dispatch — queued for redelivery`,
      });
      if (!session._specOwedTimer) this._armSpecOwedTimer(session);
    },

    // Released once a write is no longer destroyable (receipt or park), not on proof the seat read it: a
    // parked file on disk cannot be destroyed by a later Ctrl-U.
    // Deletes one ticket+kind key, never the whole set: a turn on one ticket is no evidence about another's destroyed draft.
    _pruneOwedSpent(session, u) {
      if (!session._specOwedSpent || !u) return;
      session._specOwedSpent.delete(`${u.ticketId}:${u.kind}`);
      if (!session._specOwedSpent.size) session._specOwedSpent = null;
    },

    _armSpecOwedTimer(session) {
      session._specOwedTimer = setTimeout(() => {
        session._specOwedTimer = null;
        try { this._drainOwedSpec(session); }
        catch (e) { log.error('intent', `displaced-spec drain failed for ${session.name}: ${e.message}`); }
      }, SPEC_CONFIRM_MS);
      if (session._specOwedTimer.unref) session._specOwedTimer.unref();
    },

    // The wait on a live latch is uncapped on purpose: it resolves itself in every case except a permission
    // dialog, where a write must not be attempted at all.
    _drainOwedSpec(session) {
      const queue = session._specOwed;
      if (!queue || !queue.length) return;
      if (session._dead || !this.sessions.has(session.name)) { session._specOwed = []; return; }
      // A redelivery still in the gates (up to 5 minutes against a 90s re-arm) arms no latch yet, so
      // `_specOwedInFlight` also blocks the drain; it is cleared from the write.
      if (session._specUnconfirmed || session._specOwedInFlight) { this._armSpecOwedTimer(session); return; }
      const u = queue[0];
      const rearm = () => { if (queue.length) this._armSpecOwedTimer(session); };
      const isRedirect = u.kind === 'redirect';
      const step = isRedirect ? 'redirect-undelivered' : 'spec-undelivered';
      const what = isRedirect ? `${u.label || 'rejection'} for ${u.ticketId}` : `spec for ${u.ticketId}`;
      let team; try { team = this._teamOf(session) || this._soloContext(session); } catch { team = null; }
      if (!team) { this._armSpecOwedTimer(session); return; }
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        log.warn('intent', `${what} stays owed to ${session.name}, ${boardUnreadText(e)}`);
        this._armSpecOwedTimer(session);
        return;
      }
      queue.shift();
      const ticket = tickets.find((t) => t.id === u.ticketId);
      team = this._soloOpenerTeam(team, ticket);
      if (!ticket || ticket.state !== 'open') { rearm(); return; }
      // Logged: this is the only drop taken on a substring heuristic, and a false true would silently recreate
      // the original loss.
      if (this._seatTranscriptHas(session.name, u.ticketId, u.since, undefined, u.sinceFile) === true) {
        log.info('intent', `displaced ${isRedirect ? 'redirect' : 'spec'} for ${u.ticketId} dropped at ${session.name}: its transcript shows the seat received it`);
        rearm();
        return;
      }
      const holder = this._ticketAssigneeSeat(team, ticket);
      if (holder && holder !== session.name) {
        log.info('intent', `displaced ${u.kind === 'redirect' ? 'redirect' : 'spec'} for ${u.ticketId} dropped at ${session.name}: the ticket now resolves to ${holder}`);
        rearm();
        return;
      }
      if (!holder) {
        log.error('intent', `${what} is stranded — displaced at ${session.name} and the ticket now resolves to no live seat`);
        this._escalateTicket(team, u.ticketId, step,
          `${session.name} was written to and never started a turn, a later dispatch cleared its composer, `
          + `and the ticket no longer resolves to any live seat`,
          `the ${isRedirect ? 'rejection' : 'spec'} was injected once; no redelivery was attempted because there is nobody to deliver to`);
        rearm();
        return;
      }
      (session._specOwedSpent || (session._specOwedSpent = new Set())).add(`${u.ticketId}:${u.kind}`);
      log.warn('intent', `redelivering ${what} to ${session.name} — its first copy was destroyed by a later dispatch`);
      this._broadcast('ipc-message', {
        ts: Date.now(), from: 'clodex', to: session.name,
        kind: isRedirect ? 'redirect-unconfirmed' : 'spec-unconfirmed',
        body: `ticket ${u.ticketId} displaced by a later dispatch — redelivering`,
      });
      session._specOwedInFlight = true;
      const done = () => { session._specOwedInFlight = false; };
      const r = isRedirect
        ? this._deliverRedirectReplay(team, ticket, session.name, u, done)
        : this._deliverTicketSpec(team, ticket, ticket.spec, 'clodex-team', true, true, false, done);
      if (!r || !(r.queued || r.parked)) {
        // Reached nobody: no latch arms and no onWrite fires, so this is the flag's only way home.
        session._specOwedInFlight = false;
        const why = (r && (r.reason || (r.held && 'held') || (r.undelivered && 'no live seat resolves')))
          || 'unknown delivery failure';
        log.error('intent', `redelivery of displaced ${u.ticketId} to ${session.name} reached nobody (${why}) — escalating`);
        this._escalateTicket(team, u.ticketId, step,
          `${session.name} never started a turn after ${what} was written, a later dispatch cleared its composer, `
          + `and the redelivery could not be handed to a seat: ${why}`,
          `the ${isRedirect ? 'rejection' : 'spec'} was injected once and a redelivery was attempted after it was displaced`);
      }
      rearm();
    },

    _armReviewStartCheck(seatName, leadName) {
      const s = this.sessions.get(seatName);
      if (!s || !(adapterFor(s.agentType) || {}).caps?.transcript || s._dead) return;
      if (!s._reviewStartArmedAt) {
        s._reviewStartArmedAt = Date.now();
        s._reviewStartSize = Math.max(0, this._seatTranscriptSize(seatName));
        s._reviewStartFile = null;
        try { s._reviewStartFile = fs.realpathSync(pathFor(REGISTRY_DIR, seatName, 'transcript')); } catch {}
      }
      s._reviewStartTimer = setTimeout(() => {
        s._reviewStartTimer = null;
        try { this._checkReviewStarted(s, leadName); }
        catch (e) { log.error('intent', `review start check failed for ${seatName}: ${e.message}`); }
      }, SPEC_CONFIRM_MS);
      // Unref'd so the timer never keeps the process, or a test file, alive.
      if (s._reviewStartTimer.unref) s._reviewStartTimer.unref();
    },

    _checkReviewStarted(session, leadName) {
      if (!session || session._dead) return;
      if (!this.sessions.has(session.name)) return;
      // A permission dialog produces no turn and is not this defect: re-arm uncapped rather than alarm.
      if (session.needsAttention && session.needsAttention.kind === 'permission') {
        this._armReviewStartCheck(session.name, leadName);
        return;
      }
      if (session.activityState !== 'idle') return;
      if (this._seatTurnSince(session.name, session._reviewStartSize || 0, undefined, session._reviewStartFile || null) === true) return;

      if (!session._reviewNudgeRetried) {
        session._reviewNudgeRetried = true;
        log.warn('intent', `reviewer ${session.name} has taken no turn ${SPEC_CONFIRM_MS / 1000}s after spawn — re-sending the start nudge once`);
        this._broadcast('ipc-message', {
          ts: Date.now(), from: 'clodex', to: session.name, kind: 'review-renudged',
          body: `${session.name} never started — re-sending the start nudge`,
        });
        // Restates no scope; the trailing clause makes a nudge that parks and drains after the seat's first turn
        // harmless, since that race cannot be closed from outside the seat.
        this._deliverParkedActive(session.name, leadName,
          'Your review scope is in your system prompt. Begin — ignore this if you have already started.', 'dm');
        // Re-armed so a seat that stays silent after the retry is still escalated.
        this._armReviewStartCheck(session.name, leadName);
        return;
      }

      log.error('intent', `reviewer ${session.name}'s transcript has not grown after a re-sent nudge — it never took a first turn`);
      this._broadcast('ipc-message', {
        ts: Date.now(), from: 'clodex', to: session.name, kind: 'review-unstarted',
        body: `${session.name} never started its review`,
      });
      this._gatedDeliver(leadName, 'clodex-team',
        // `|| Date.now()` yields a visibly wrong 0s rather than NaN for a session that reaches here unarmed.
        `[review ${session.name}] spawned ${Math.round((Date.now() - (session._reviewStartArmedAt || Date.now())) / 1000)}s ago, was re-sent its start nudge, and has STILL taken no turn — its transcript holds no turn record since spawn, so it never started. `
        + 'Its scope is in its system prompt and is intact; what was lost is the nudge that starts it, and re-sending it did not help. '
        + `Recover with an urgent dm to ${session.name} re-sending the scope and telling it to ignore the message if it already has it — NOT a respawn, which mints a second seat and strands this one's mail.`,
        false, `[review ${session.name}] never started`);
    },

    // -1, not 0, for an unreadable link: 0 is a real size, and an fs error must not read as a seat that
    // produced nothing.
    _seatTranscriptSize(name) {
      try {
        const link = pathFor(REGISTRY_DIR, name, 'transcript');
        return fs.statSync(fs.realpathSync(link)).size;
      } catch { return -1; }
    },

    _seatTranscriptHas(name, ticketId, from = 0, tailBytes = 1 << 20, fromFile = null) {
      const tail = this._seatTranscriptTail(name, from, tailBytes, fromFile);
      if (tail === null) return null;
      return tail.includes(`[ticket ${ticketId}]`) || tail.includes(`[ticket ${ticketId} `);
    },

    // Readable with nothing appended is a definite no, not an unknown: null here would surrender fresh seats
    // and wire-routed edges that beat the CLI's append.
    _seatTranscriptTail(name, from = 0, tailBytes = 1 << 20, fromFile = null) {
      let target = null;
      try { target = fs.realpathSync(pathFor(REGISTRY_DIR, name, 'transcript')); } catch {}
      if (!fromFile || target === fromFile) return target ? this._transcriptFileTail(target, from, tailBytes) : null;
      const anchored = this._transcriptFileTail(fromFile, from, tailBytes);
      if (anchored === null) return null;
      const fresh = target ? this._transcriptFileTail(target, 0, tailBytes) : null;
      return fresh === null ? anchored : `${anchored}\n${fresh}`;
    },

    _transcriptFileTail(target, from = 0, tailBytes = 1 << 20) {
      let fd;
      try {
        const size = fs.statSync(target).size;
        if (size <= from) return '';
        const start = Math.max(from, size - tailBytes);
        const len = size - start;
        const buf = Buffer.alloc(len);
        fd = fs.openSync(target, 'r');
        fs.readSync(fd, buf, 0, len, start);
        return buf.toString('utf8');
      } catch { return null; }
      finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch {} } }
    },

    _seatTurnSince(name, from = 0, tailBytes = 1 << 20, fromFile = null) {
      const tail = this._seatTranscriptTail(name, from, tailBytes, fromFile);
      if (tail === null) return null;
      const s = this.sessions.get(name);
      const reader = readerFor((((s && adapterFor(s.agentType)) || {}).transcript || {}).reader);
      for (const line of tail.split('\n')) {
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        for (const rec of reader.expand(obj)) {
          const c = reader.classify(rec);
          if (c.turnStart || c.isReply || c.turnEnd) return true;
        }
      }
      return false;
    },

    _soloOpenerTeam(team, ticket) {
      if (!team || !team.solo || !ticket) return team;
      const add = (Array.isArray(ticket.events) ? ticket.events : []).find((e) => e && e.kind === 'add');
      return { ...team, lead: ticket.opener || (add && add.by) || null };
    },

    _checkSpecConfirm(session) {
      const u = session._specUnconfirmed;
      if (!u || session._dead) return;
      // Re-arm uncapped: the operator may answer at any time and a seat that never woke is still worth
      // catching later; the timer is unref'd and cleanup clears it.
      if (session._codexPrompt || session._codexWait || (session.needsAttention && session.needsAttention.kind === 'permission')) {
        this._armSpecConfirmTimer(session);
        return;
      }
      // Second look before spending a redelivery: on a wire-routed seat the clearing edge can race the CLI's
      // append, so a consumed spec can still be armed here.
      if (this._seatTranscriptHas(session.name, u.ticketId, u.since, undefined, u.sinceFile) === true) {
        this._pruneOwedSpent(session, u);
        session._specUnconfirmed = null;
        return;
      }
      let team; try { team = this._teamOf(session) || this._soloContext(session); } catch { return; }
      if (!team) return;
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        log.warn('intent', `the delivery check of ${u.ticketId} at ${session.name} is taken again, ${boardUnreadText(e)}`);
        this._armSpecConfirmTimer(session);
        return;
      }
      const ticket = tickets.find((t) => t.id === u.ticketId);
      team = this._soloOpenerTeam(team, ticket);
      if (!ticket || ticket.state !== 'open') { session._specUnconfirmed = null; return; }
      const holder = this._ticketAssigneeSeat(team, ticket);
      // Reassigned to a live seat (the documented recovery): it clears its own latch, so redelivering here would
      // inject a REPLAY into a seat mid-work and escalate naming the wrong seat.
      if (holder && holder !== session.name) {
        // Logged because this branch also covers the role resolver picking a different sibling, which means a
        // silent seat went unwatched.
        log.info('intent', `${u.kind === 'redirect' ? 'redirect' : 'spec'} latch for ${u.ticketId} dropped at ${session.name}: the ticket now resolves to ${holder}`);
        session._specUnconfirmed = null;
        return;
      }
      // Not dropped quietly like reassignment: the spec reached no one. Each arm reports what was actually lost, so
      // a redirect is not reported as an undelivered spec.
      const isRedirect = u.kind === 'redirect';
      const step = isRedirect ? 'redirect-undelivered' : 'spec-undelivered';
      const what = isRedirect ? `${u.label || 'rejection'} for ${u.ticketId}` : `spec for ${u.ticketId}`;
      const wrote = isRedirect ? `the ${u.label || 'rejection'} was written` : 'its spec was written';

      if (!holder) {
        session._specUnconfirmed = null;
        log.error('intent', `${what} is stranded — ${session.name} never started a turn and the ticket now resolves to no live seat`);
        this._escalateTicket(team, u.ticketId, step,
          `${session.name} never started a turn after ${wrote}, and the ticket no longer resolves to any live seat`,
          `the ${isRedirect ? 'rejection' : 'spec'} was injected once; no redelivery was attempted because there is nobody to deliver to`);
        return;
      }

      const bootDialog = this._bootDialogOf(session);
      if (bootDialog) {
        session._specUnconfirmed = null;
        log.error('intent', `${what} unconfirmed on ${session.name}: ${bootDialogNote(bootDialog)} — escalating`);
        this._escalateTicket(team, u.ticketId, step,
          `${session.name} never started a turn after ${wrote}: ${bootDialogNote(bootDialog)}`,
          u.retried
            ? `the ${isRedirect ? 'rejection' : 'spec'} was injected once and redelivered once after the confirmation window`
            : `the ${isRedirect ? 'rejection' : 'spec'} was injected once; no redelivery was attempted, since it would be typed into the dialog`);
        return;
      }

      if (!u.retried) {
        // Safe to redeliver because the latch is still set: the seat cannot have consumed the spec without clearing
        // it, and the leading Ctrl-U replaces an unsubmitted draft rather than concatenating.
        u.retried = true;
        log.warn('intent', `${what} unconfirmed on ${session.name} after ${SPEC_CONFIRM_MS / 1000}s (no turn started) — redelivering once`);
        this._broadcast('ipc-message', {
          ts: Date.now(), from: 'clodex', to: session.name,
          kind: isRedirect ? 'redirect-unconfirmed' : 'spec-unconfirmed',
          body: `ticket ${u.ticketId} ${isRedirect ? `${u.label || 'rejection'} written` : 'spec written'} but no turn started — redelivering`,
        });
        // The redirect rebuilds from the latch snapshot because its reason is persisted nowhere on the record
        // (only `reworkRound` is).
        const r = isRedirect
          ? this._deliverRedirectReplay(team, ticket, session.name, u)
          : this._deliverTicketSpec(team, ticket, ticket.spec, 'clodex-team', true, true);
        // A redelivery that reached nobody arms nothing, so the escalation below would be unreachable; `parked`
        // counts as reached: durable, just not confirmable from here.
        if (!r || !(r.queued || r.parked)) {
          const why = (r && (r.reason || (r.held && 'held') || (r.undelivered && 'no live seat resolves')))
            || 'unknown delivery failure';
          session._specUnconfirmed = null;
          log.error('intent', `redelivery of ${u.ticketId} to ${session.name} reached nobody (${why}) — escalating`);
          this._escalateTicket(team, u.ticketId, step,
            `${session.name} never started a turn after ${wrote}, and the redelivery could not be handed to a seat: ${why}`,
            `the ${isRedirect ? 'rejection' : 'spec'} was injected once and a redelivery was attempted after the confirmation window`);
          return;
        }
        if (r.parked) { session._specUnconfirmed = null; return; }
        // The arm rides the write, so a redelivery queued and never written arms no timer; re-arm here (a later
        // write's arm replaces this timer and carries `retried`).
        if (!session._specConfirmTimer) this._armSpecConfirmTimer(session);
        return;
      }

      session._specUnconfirmed = null;
      log.error('intent', `${what} still unconfirmed on ${session.name} after a redelivery — escalating`);
      const evidence = isRedirect
        ? `${session.name} never saw the ${u.label || 'rejection'}: it was written twice and the seat started no turn `
          + `(no activity for ${Math.round((Date.now() - u.at) / 1000)}s). It is not stalled on the work — it was never told.`
        : `${session.name} was written to twice and never started a turn (no activity for ${Math.round((Date.now() - u.at) / 1000)}s after dispatch)`;
      this._escalateTicket(team, u.ticketId, step, evidence,
        `the ${isRedirect ? 'rejection' : 'spec'} was injected once and redelivered once after the confirmation window`);
    },

    // Same return shape and arm-first onWrite as _deliverTicketSpec, which _checkSpecConfirm's retry arm reads;
    // the seat is not re-resolved because the caller already settled it.
    _deliverRedirectReplay(team, ticket, seatName, u, onWrite = null) {
      const text = this._redirectDeliveryText(ticket.id, u.label, u.reason, true, null, { team, ticket, seat: seatName });
      const r = this._gatedDeliver(seatName, u.from || 'clodex-team', text, true,
        `[ticket ${ticket.id} ${u.label} REDELIVERY] close with ${ticketCloseVerb(ticket.id)}`,
        // Same finally as _deliverTicketSpec: an arm that throws must not leave the caller's in-flight flag set.
        (disposition, why) => {
          try {
            this._armSpecConfirm(seatName, ticket.id, disposition,
              { label: u.label, reason: u.reason, from: u.from, ...(u.carried && disposition === 'injected' ? { carried: true } : {}) }, why);
          } catch (e) { log.error('intent', `redirect latch arm failed for ${seatName} on ${ticket.id}: ${e.message}`); }
          finally { if (onWrite) { try { onWrite(disposition); } catch {} } }
        }, { ticketMessage: true });
      if (!r || r.error) return { undelivered: true };
      if (r.parked) return { parked: r.parked, reason: r.reason || null };
      if (r.held) return { held: true, reason: r.held };
      return { queued: true };
    },

    _recordUndeliveredDispatch(team, tickets, ticket, d) {
      if (!d || !d.undelivered) return;
      ticket.undeliveredAt = Date.now();
      recordEvent(ticket, { at: ticket.undeliveredAt, kind: 'undelivered', by: 'ticket-loop' });
      ticketsStore.save(team.root, tickets);
    },

    _ticketDeliverySuffix(d, assignee, team = null, ticket = null) {
      if (d.undelivered) {
        const role = team && team.roles
          && Object.prototype.hasOwnProperty.call(team.roles, assignee) ? team.roles[assignee] : null;
        if (role) {
          const tmpl = typeof role.template === 'string' && role.template ? role.template : '<tmpl>';
          const id = (ticket && ticket.id) || '<id>';
          return ` — NOTE: no live seat for "${assignee}" yet; spec not delivered.`
            + ` A seat takes role ${assignee} by NAME: [agent:spawn name:${team.name}-${assignee} template:${tmpl}];`
            + ` or [agent:task assign ${id} <seat>] sends it to a seat by name`;
        }
        return ` — NOTE: no live seat for "${assignee}" yet; spec not delivered (reassign or wait for it to spawn)`;
      }
      if (d.held) return ` — NOTE: spec NOT delivered (${d.reason || 'held'}); the seat cannot be parked for, so it has not seen the spec — re-send when it clears`;
      if (d.parked) return ` — NOTE: spec parked, not injected (${d.reason || 'held'}); it drains on the seat's next turn`;
      return '';
    },

    _openTicketsFor(team, seatName, excludeId = null) {
      const role = matchSeatRole(team, seatName);
      const live = this._teamLiveSeatNames(team);
      const own = this._ownRowFilter(team);
      return ticketsStore.loadForSave(team.root)
        .filter((t) => own(t) && t.state === 'open' && t.id !== excludeId && t.assignee != null && !t.parked
          && ticketStarted(t)
          && (t.assignee === seatName || (role && t.assignee === role)
            || this._ticketAssigneeSeat(team, t, live) === seatName))
        .sort((a, b) => (a.openedAt || 0) - (b.openedAt || 0)
          || (Number(String(a.id).replace(/^t/, '')) || 0) - (Number(String(b.id).replace(/^t/, '')) || 0));
    },

    _advanceSeat(team, seatName, closed, delivery = null) {
      if (team && team.solo) return null;
      if (this._isRemoteSeat(seatName)) return null;
      if (!ticketStarted(closed)) return null;
      const step = `advance of seat ${seatName}`;
      let queue;
      try { queue = this._openTicketsFor(team, seatName, closed && closed.id); } catch (e) {
        this._oweToBoard(team, null, step, e, () => { this._advanceSeat(team, seatName, closed); });
        return null;
      }
      if (this._boardOwed instanceof Map) this._boardOwed.delete(this._boardOwedKey(team, null, step));
      const next = queue.find((t) => this._ticketAssigneeSeat(team, t) === seatName);
      if (!next) return null;
      if (next !== queue[0]) {
        log.info('intent', `advance for ${seatName} skipped ${queue.indexOf(next)} ticket(s) ahead of ${next.id}: they resolve to another seat`);
      }
      // Reloaded from the store: the array `_openTicketsFor` built is filtered, not the array on disk.
      if (this._repinTicketToSeat(team, next)) {
        try {
          const all = ticketsStore.loadForSave(team.root);
          const t = all.find((x) => x.id === next.id);
          if (t) { t.role = next.role; t.assignee = next.assignee; ticketsStore.save(team.root, all); }
        } catch (e) { log.error('intent', `pin of ${next.id} to ${seatName} not saved: ${e.message}`); }
      }
      // REPLAY-marked: every ticket reachable here was already dispatched once via `start` or `assign`, and
      // unmarked the seat compacts and starts clean over work in flight.
      const d = this._deliverTicketSpec(team, next, next.spec, 'clodex-team', true /* urgent */, true /* replay */);
      if (delivery) delivery.d = d || {};
      log.info('intent', `seat ${seatName} advanced to ${next.id} after closing ${closed && closed.id}`);
      return next;
    },

    _stampSpecDelivered(team, ticketId, session, { repin, tree = null } = {}) {
      if (!session) return;
      const tickets = ticketsStore.loadForSave(team.root);
      const rec = tickets.find((x) => x.id === ticketId);
      if (!rec) return;
      // Re-checked at write time, up to 5 minutes after the decision to deliver: a wrong stamp suppresses the
      // replay for a seat that no longer holds the ticket, while a dropped one costs one REPLAY re-send.
      if (this._ticketAssigneeSeat(team, rec) !== session.name) {
        log.info('intent', `replay stamp for ${ticketId} dropped at ${session.name}: the ticket now resolves elsewhere`);
        return;
      }
      rec.deliveredTo = { seat: session.name, incarnation: session.incarnation, at: Date.now() };
      if (tree) rec.worktree = tree;
      // Replay is a hand-off too, so it re-pins and rides this save; the minted-seat dispatch passes
      // `repin: false` because its ticket was pinned before the spawn's save.
      if (repin) this._repinTicketToSeat(team, rec);
      ticketsStore.save(team.root, tickets);
      log.info('intent', repin
        ? `replayed ${ticketId} to ${session.name} (respawn)`
        : `stamped ${ticketId} delivered to ${session.name} (spawn)`);
    },

    _alsoOpenLines(board, open, ticket, seat) {
      if (!seatWorkRoot({ seatFolderSplit, getWorkRoot }) || this._isRemoteSeat(seat)) return '';
      return open.filter((t) => t.id !== ticket.id && this._ticketAssigneeSeat(this._soloOpenerTeam(board, t), t) === seat).map((t) => {
        const { dir } = this._ticketTaskDirRender(board, t);
        return dir
          ? `TASK DIR: ${dir} — ticket ${t.id}, also open and yours; its spec is not in this message.\n`
          : `ALSO OPEN: ticket ${t.id}, also yours; it has no task folder and its spec is not in this message.\n`;
      }).join('');
    },

    _replayOpenTickets(session) {
      if (!session || !session.agentType || session._dead) return true;
      let team; try { team = this._teamOf(session) || this._soloContext(session); } catch { return true; }
      if (!team) return true;
      let open;
      try { open = this._openTicketsFor(team, session.name); } catch (e) {
        this._oweToBoard(team, null, `replay of the open tickets of ${session.name}`, e, () => this._replayTicketsOnce(session));
        return false;
      }
      if (!open.length) return true;
      let held = false;
      for (const t of open) {
        const board = this._soloOpenerTeam(team, t);
        const d = t.deliveredTo;
        if (d && d.seat === session.name && d.incarnation === session.incarnation) continue;
        // `_openTicketsFor` matches a role ticket to every seat filling it, but delivery resolves to the first live
        // one: without this, two seats send seat #1 the spec twice and stamp seat #2.
        if (this._ticketAssigneeSeat(board, t) !== session.name) continue;
        if (!t.spec) continue;   // hand-edited record — delivering it injects literal "undefined"
        const stamp = () => this._stampSpecDelivered(board, t.id, session, { repin: true });
        const r = this._deliverTicketSpec(board, t, t.spec, 'clodex-team', true, true, false, stamp, false, '', this._alsoOpenLines(board, open, t, session.name));
        // Only `held` is retried: it is a property of the seat now, while `self` and `undelivered` are structural
        // and would repeat.
        if (r && r.held) held = true;
        if (!r || !(r.queued || r.parked)) continue;
        return true;
      }
      return !held;
    },

    // Re-checks rather than delivering while the paste latch is missing: a write inside the boot re-render
    // window is stamped delivered but lost; only the deadline forces delivery.
    _armReplayFallback(session, periodMs, deadline) {
      session._replayFallbackTimer = setTimeout(() => {
        session._replayFallbackTimer = null;
        if (session._dead || !session._replayTicketsPending) return;
        if (session._bootDrainTimer || session._bootReplayTimer) return;
        if (!session._bootReadySeen && Date.now() < deadline) {
          this._armReplayFallback(session, periodMs, deadline);
          return;
        }
        this._replayTicketsOnce(session);
      }, periodMs);
    },

    // A `held` verdict delivers and stamps nothing, so it must not consume the flag: the other claude edge is
    // still to come.
    _replayTicketsOnce(session) {
      if (!session || !session._replayTicketsPending || session._dead) return;
      let done = false;
      try { done = this._replayOpenTickets(session); }
      catch (e) { log.error('inject', `ticket replay failed for ${session.name}: ${e.message}`); done = true; }
      if (done) session._replayTicketsPending = false;
    },

    // Only a role-addressed ticket qualifies for a one-shot mode: a seat-addressed one names a session whose cwd is fixed at spawn,
    // so it can be neither moved into a worktree nor made one-shot.
    _ticketDispatchMode(team, assignee) {
      const standing = { mode: 'standing', def: null };
      if (!team || !assignee || !team.roles) return standing;
      if (!Object.prototype.hasOwnProperty.call(team.roles, assignee)) return standing;
      const def = team.roles[assignee];
      if (!def) return standing;
      if (def.dispatch !== 'spawn' && def.dispatch !== 'worktree') return standing;
      // team.json is hand-editable and can predate the manifest's write-time refusal, so the resolver repeats it.
      if (assignee === 'lead' || assignee === 'reviewer') return standing;
      return { mode: def.dispatch, def };
    },

    // The name is `<team>-<role>-<n>` so matchSeatRole, which strips a trailing `[-_]?\d+`, still resolves the seat to its role.
    _mintTicketSeat(team, roleKey, ticket) {
      const n = String(ticket.id).replace(/^t/, '');
      const name = `${team.name}-${roleKey}-${n}`;
      if (!AGENT_NAME_RE.test(name)) return { ok: false, error: `seat name "${name}" is not name-legal` };
      // `name` rides the refusal so callers need not re-derive it; a second copy of the rule would drift.
      if (this.sessions.has(name) || getPersistence().get(name)) return { ok: false, taken: true, name, error: `seat name "${name}" is taken` };
      return { ok: true, name, branch: this._ticketBranchName(ticket) };
    },

    _ticketBranchName(ticket) {
      // Slug from the untruncated first line, not the 80-char-capped title: behind a ~67-char task-dir path
      // the title leaves ~13 characters and sibling tickets get identical branch names.
      const slug = branchSlug(ticket.spec == null ? ticket.title : titleLine(ticket.spec));
      // A recorded branch wins: a re-derived name forks a second branch off HEAD and strands the previous seat's commits,
      // including when a locked tree makes createWorktree refuse, which is the wanted outcome.
      const recorded = ticket.worktree && ticket.worktree.branch;
      return recorded || (slug ? `${ticket.id}-${slug}` : String(ticket.id));
    },

    // The two dispositions are opposites: a worktree seat's uncommitted work goes with the delete, a spawn seat's work in the shared
    // checkout survives it; a ticket with no `worktree` pointer is the spawn case.
    _ticketDeleteCost(ticket) {
      const p = ticket && ticket.worktree && ticket.worktree.path;
      return p
        ? `that also deletes its worktree, so anything the seat left UNCOMMITTED in ${p} is lost (committed work survives on the branch).`
        : `it had no worktree of its own, so nothing on disk is removed — anything it left in the shared checkout survives.`;
    },

    // Dispatch-time half of verify's task-dir check, run before any seat or worktree is minted; only a MISSING taskDir moves here.
    // Not in `_deliverTicketSpec`, whose funnel also carries the replays a respawned seat depends on.
    _ticketTaskDirRefusal(team, ticket, verb, reSend) {
      if (ticket.taskDir) return null;
      if (ticket.done === 'report') return null;
      // Solo boards mint no worktree and get no loop step, so they never reach the verify-time refusal this gate avoids.
      if (team && team.solo) return null;
      // A re-send is the redelivery a respawned seat recovers through and stays ungated; assign must not derive it from
      // `ticketStarted`, since a legacy record reads started while owning no seat or tree.
      if (reSend) return null;
      return `ticket ${ticket.id} has no task dir, so nothing was ${verb === 'start' ? 'started' : 'assigned'} — its spec names no \`tasks/…\` path on any line, `
        + `and the review step has nowhere to write its diff. Nothing was changed. `
        + `Fix: re-file it with the artifact dir on the spec's first line, or \`[agent:task respec ${ticket.id}]\` <the corrected spec> to replace it in place.`;
    },

    _ticketWorkRootRefusal(ticket, assignee, verb, reSend = false) {
      if (reSend || this._isRemoteSeat(assignee)) return null;
      const unusable = this._workRootUnusable();
      if (!unusable) return null;
      const outcome = {
        start: 'was not started. Nothing was changed.',
        assign: 'was not assigned. Nothing was changed.',
        rework: 'got no replacement seat.',
      }[verb];
      return { reason: unusable.reason, text: `${unusable.line} Ticket ${ticket.id} ${outcome}` };
    },

    _workRootUnusable() {
      if (typeof seatFolderSplit !== 'function' || seatFolderSplit() !== true) return null;
      const state = recheckWorkRoot();
      const line = state.split === true ? workRootRefusal(state) : null;
      if (!line) {
        const told = this._capWorkRootTold || new Map();
        for (const [row, reason] of told) if (!Object.hasOwn(CWD_REFUSALS, reason)) told.delete(row);
      }
      return line ? { reason: state.reason, line } : null;
    },

    _ticketCwdRefusal(team, ticket, roleKey, verb, mode, branch) {
      const reason = this._ticketCwdTrouble(team, ticket, roleKey, mode, branch);
      if (reason) return { reason, text: `${verb} refused: ${CWD_REFUSALS[reason]}` };
      if (this._capWorkRootTold) this._capWorkRootTold.delete(`${team.root}\n${ticket.id}`);
      return null;
    },

    _ticketCwdTrouble(team, ticket, roleKey, mode, branch) {
      const { platform } = deps;
      const inBox = runningInSandboxBox(deps.env || process.env);
      if (!closesDataFolder({ workRoot: seatWorkRoot({ seatFolderSplit, getWorkRoot }), inBox, platform })) return null;
      const def = (team.roles && team.roles[roleKey]) || null;
      const shape = this._templateShape(def && def.template, team);
      if (!shape || !shape.protectCredentials || !shape.protectCredentials.length) return null;
      let cwd;
      try { cwd = this._ticketSeatCwd(team, ticket, def, mode, branch); } catch { return 'cwd-unreadable'; }
      return cwdInData(cwd, REGISTRY_DIR, { fs, platform });
    },

    _ticketSeatCwd(team, ticket, def, mode, branch) {
      const roleCwd = this._resolveRoleCwd(team, def).cwd;
      if (mode === 'spawn') return roleCwd;
      const wt = ticket.worktree;
      if (wt && wt.path && wt.branch && fs.existsSync(path.join(wt.path, '.git'))) return seatCwdInTree(team.root, roleCwd, wt.path);
      if (this._treesInRoot(team)) return seatCwdInTree(team.root, roleCwd, path.join(team.root, '.clodex-wt', branch));
      const root = canonicalPath(team.root, fs);
      let top = root;
      while (!fs.existsSync(path.join(top, '.git')) && top !== path.dirname(top)) top = path.dirname(top);
      if (!fs.existsSync(path.join(top, '.git'))) top = root;
      return seatCwdInTree(team.root, roleCwd, gitWorktree.defaultWorktreePath(top, branch));
    },

    // Read off the persisted record, not the session's cwd: a role area sits below the tree root and a seat
    // whose tree went missing resumes in the shared checkout.
    _ticketTreeHolder(treePath) {
      if (!treePath) return null;
      const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
      const want = real(treePath);
      for (const s of this.sessions.values()) {
        if (!s.agentType || s._dead) continue;
        let rec; try { rec = getPersistence().get(s.name); } catch { rec = null; }
        const held = rec && rec.worktree && rec.worktree.path;
        if (held && real(held) === want) return s.name;
      }
      return null;
    },

    // Read from git, not the record alone: the record survives the tree, so a recorded path proves nothing about the disk.
    async _existingTicketTree(team, ticket) {
      const wt = ticket && ticket.worktree;
      if (!wt || !wt.path || !wt.branch) return null;
      let listed;
      try { listed = await gitWorktree.listWorktrees(team.root); } catch { return null; }
      if (!listed || !listed.ok) return null;
      // git prints realpath'd paths while the record keeps /tmp as created (/private/tmp on macOS); compare canonically
      // or the match fails and every reuse mints a second tree.
      const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
      const want = real(wt.path);
      // `prunable` is why this reads the listing: a tree deleted by hand stays registered and listed, so path and branch
      // alone would hand the seat a dead `WORK IN:` path.
      const hit = listed.worktrees.find((e) => e.path && !e.isMain && !e.prunable && !e.locked
        && e.branch === wt.branch && real(e.path) === want);
      if (!hit) return null;
      // git emits `prunable` only from 2.36, so on older git the flag never arrives; the existence check is additional,
      // not a replacement, since existence alone races and misses a directory holding no worktree.
      try { if (!fs.existsSync(path.join(hit.path, '.git'))) return null; } catch { return null; }
      // Reuse bypasses git's refusal to check one branch out twice, so the holder is looked for here: two agents in one
      // checkout committing onto one branch is the collision the mechanism exists to prevent.
      if (this._ticketTreeHolder(wt.path)) return null;
      // baseSha was captured at mint and is unrecoverable, so dropping it on reuse downgrades the close-time commit count
      // to its merge-base fallback.
      return { path: wt.path, branch: wt.branch, ...(wt.baseSha ? { baseSha: wt.baseSha } : {}), ...(wt.baseBranch ? { baseBranch: wt.baseBranch } : {}) };
    },

    async _orphanTicketTree(team, branch) {
      let listed;
      try { listed = await gitWorktree.listWorktrees(team.root); } catch { return null; }
      if (!listed || !listed.ok) return null;
      const hit = listed.worktrees.find((e) => e.path && !e.isMain && !e.prunable && !e.locked && e.branch === branch);
      if (!hit) return null;
      try { if (!fs.existsSync(path.join(hit.path, '.git'))) return null; } catch { return null; }
      if (this._ticketTreeHolder(hit.path)) return null;
      return { ok: true, path: hit.path, branch, baseSha: null };
    },

    async _ticketForkPoint(team, base, branch) {
      const mb = await gitWorktree.mergeBase(team.root, base, branch).catch(() => null);
      return (mb && mb.ok && mb.sha) || null;
    },

    async _rootBaseBranch(team) {
      const cur = await gitWorktree.currentBranch(team.root).catch(() => null);
      const branch = cur && cur.ok && cur.branch ? cur.branch : null;
      if (!branch && team.trunk === TRUNK_HEAD) {
        return { error: `error: trunk is @head but ${team.root} is not on a branch (detached HEAD) — check out the branch this ticket should merge into first` };
      }
      return { branch };
    },

    // A template is agent-writable: privileged intents are stripped and env is confined to REVIEWER_ENV_ALLOWLIST,
    // and only an operator's local GUI create or edit may grant those.
    _templateShape(tplName, team) {
      if (!tplName) return null;
      let tpl = null;
      const own = readTeamJson({ fs, path }, team, 'templates', tplName);
      if (own) tpl = { ...own, name: tplName, id: tplName };
      else {
        try { tpl = allTemplates().find((t) => t && t.name === tplName) || null; }
        catch { tpl = null; }
      }
      if (!tpl) return null;
      const { sessionEnv, dropped, badType } = filterTemplateEnv(tpl.env);
      return {
        tpl,
        extraArgs: (Array.isArray(tpl.extraArgs) && tpl.extraArgs.some((a) => typeof a === 'string')) ? tpl.extraArgs.filter((a) => typeof a === 'string') : null,
        effort: (typeof tpl.effort === 'string' && tpl.effort) ? tpl.effort : null,
        agents: tpl.agents || [],
        denyBuiltins: tpl.denyBuiltins || [],
        disabledTools: tpl.disabledTools || [],
        disabledSkills: tpl.disabledSkills || [],
        injectSkills: tpl.injectSkills || [],
        systemPromptFile: tpl.systemPromptFile || null,
        appendPromptFiles: tpl.appendPromptFiles || [],
        execCommands: Array.isArray(tpl.execCommands) ? tpl.execCommands : [],
        mcpServers: Array.isArray(tpl.mcpServers) ? tpl.mcpServers.filter((s) => typeof s === 'string') : [],
        intents: withoutPrivilegedIntentsFor(Array.isArray(tpl.intents) ? tpl.intents : null),
        sessionEnv,
        envDropped: dropped,
        envBadType: badType,
        noWire: tpl.noWire === true,
        io: tpl.io === 'stream' ? 'stream' : 'pty',
        // Not `|| []`: absent means every shipped bundle, `[]` means none.
        plugins: Array.isArray(tpl.plugins) ? tpl.plugins.map(String) : null,
        protectCredentials: Array.isArray(tpl.protectCredentials) ? tpl.protectCredentials.filter((p) => typeof p === 'string') : null,
      };
    },

    _teamRoleEfforts(team) {
      const out = {};
      const roles = (team && team.roles && typeof team.roles === 'object') ? team.roles : {};
      for (const [role, def] of Object.entries(roles)) {
        const stem = (def && typeof def.template === 'string' && def.template)
          ? def.template : (role === 'reviewer' ? DEFAULT_REVIEWER_TEMPLATE : null);
        if (!stem) continue;
        let shape = null;
        try { shape = this._templateShape(stem, team); } catch { shape = null; }
        if (shape && shape.effort) out[role] = shape.effort;
      }
      return out;
    },

    // Lexical and root-free because _resolveRoleCwd (joins onto team.root) and the AREA line (joins onto the worktree) resolve against
    // different bases; one shared verdict keeps the AREA line from accepting `cwd: "/etc"` that the resolver refuses.
    _roleCwdRel(def) {
      const raw = def && typeof def.cwd === 'string' ? def.cwd.trim() : '';
      if (!raw) return { rel: '', raw: '', reason: null };
      if (path.isAbsolute(raw)) return { rel: '', raw, reason: 'absolute' };
      // Normalized before the leading-`..` test: `api/../../elsewhere` does not start with `..` but collapses to one.
      const norm = path.normalize(raw);
      if (norm === '..' || norm.startsWith(`..${path.sep}`)) return { rel: '', raw, reason: 'escape' };
      // "." is the team root: treated as absent, or the AREA line would repeat the tree root the WORK IN: line already names.
      if (norm === '.') return { rel: '', raw, reason: null };
      return { rel: norm, raw, reason: null };
    },

    _resolveRoleCwd(team, def) {
      const root = team && team.root;
      // Re-checked at spawn: team.json is hand-editable and may predate the write gate.
      const { rel, raw, reason } = this._roleCwdRel(def);
      if (!root) return { cwd: root, fallback: null };
      if (reason === 'absolute') {
        return { cwd: root, fallback: `role cwd "${raw}" is absolute (it must be relative to the team root) — the seat was spawned at the root of its checkout instead` };
      }
      if (reason === 'escape') {
        return { cwd: root, fallback: `role cwd "${raw}" resolves outside the team root — the seat was spawned at the root of its checkout instead` };
      }
      if (!rel) return { cwd: root, fallback: null };
      const resolved = path.resolve(root, rel);
      let isDir = false;
      try { isDir = fs.statSync(resolved).isDirectory(); } catch { isDir = false; }
      if (!isDir) {
        return { cwd: root, fallback: `role cwd "${rel}" does not exist under the team root (Clodex never creates it) — the seat was spawned at the root of its checkout instead` };
      }
      // Confined on the real paths of both sides: a `link` to another project passes the lexical check, and a root under /tmp is itself a symlink on macOS.
      const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
      const realRoot = real(root);
      const realCwd = real(resolved);
      if (!realRoot || !realCwd) {
        return { cwd: root, fallback: `role cwd "${rel}" does not exist under the team root (Clodex never creates it) — the seat was spawned at the root of its checkout instead` };
      }
      const within = path.relative(realRoot, realCwd);
      if (within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within)) {
        return { cwd: root, fallback: `role cwd "${rel}" resolves outside the team root (it is a symlink to ${realCwd}) — the seat was spawned at the root of its checkout instead` };
      }
      // Compared by root, not name: only a hand-edit gives two manifests one root, while a nested team.json is a different root.
      let owner = null;
      try { owner = resolveTeam(resolved); } catch { owner = null; }
      if (owner && path.resolve(owner.root) !== path.resolve(root)) {
        return { cwd: root, fallback: `role cwd "${rel}" belongs to team "${owner.name}" (its own team.json at ${owner.root} owns that directory), so a seat there would join THAT team's board — the seat was spawned at the root of its checkout instead` };
      }
      return { cwd: resolved, fallback: null };
    },

    _resolveRoleAccount(label) {
      return resolveAccount(label);
    },

    _clampSeatHomeEnv(env, spawnerEnv) {
      if (!env) return { env, clamped: [] };
      const norm = (p) => (typeof p === 'string' && path.isAbsolute(p) ? path.resolve(p) : '');
      const registered = (dir) => {
        const store = accountStore();
        if (!store || typeof store.labelFor !== 'function') return false;
        let label;
        try { label = store.labelFor(dir); } catch { return false; }
        const r = resolveAccount(label);
        return !!(r.ok && r.configDir && norm(r.configDir) === dir);
      };
      const own = (spawnerEnv && typeof spawnerEnv === 'object') ? spawnerEnv : {};
      const out = { ...env };
      const clamped = [];
      for (const key of SEAT_HOME_ENV_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(out, key)) continue;
        const dir = norm(out[key]);
        if (dir && (dir === norm(own[key]) || registered(dir))) continue;
        delete out[key];
        clamped.push(key);
      }
      return { env: Object.keys(out).length ? out : null, clamped };
    },

    _teamRolePromptStem(team, roleKey, templateOverride) {
      const def = (team && team.roles && team.roles[roleKey]) || null;
      const seededTpl = !!(def && def.template && def.template === roleKey);
      const explicitTpl = !!(templateOverride || (def && def.template && !seededTpl));
      const ownRolePrompt = (def && typeof def.prompt === 'string' && def.prompt)
        ? teamPromptFile({ fs, path }, team, 'system', def.prompt)
        : null;
      return (ownRolePrompt && !explicitTpl) ? def.prompt : null;
    },

    // One shape for both spawn paths: a second copy of the env allowlist filter can be edited without the other.
    // `opener` cannot be derived from (team, roleKey): workspaceId and permission posture are inherited from it.
    resolveSeatShape(team, roleKey, purpose, opener, templateOverride = null) {
      const shape = this._decideSeatShape(team, roleKey, purpose, opener, templateOverride);
      const accountShadow = this._accountShadowChoice(shape);
      return accountShadow ? { ...shape, accountShadow } : shape;
    },

    _accountShadowChoice(shape) {
      try {
        const { envKey } = adapterFor(shape.type).account;
        const names = (list) => Array.isArray(list) && list.includes(envKey);
        if (envKey !== accountEnvKey(DEFAULT_TYPE) || shape.account) return null;
        if ((shape.env && shape.env[envKey]) || names(shape.envDropped) || names(shape.envBadType) || names(shape.envClamped)) return null;
        return this.accountShadow().decide({ extraArgs: shape.extraArgs, env: shape.env });
      } catch { return null; }
    },

    _decideSeatShape(team, roleKey, purpose, opener, templateOverride) {
      if (purpose !== 'ticket' && purpose !== 'review') {
        throw new Error(`resolveSeatShape: unknown purpose "${purpose}" (expected 'ticket' or 'review')`);
      }
      const def = (team && team.roles && team.roles[roleKey]) || null;
      const review = purpose === 'review';
      const rawShape = this._templateShape(
        review
          ? (templateOverride || (def && def.template) || DEFAULT_REVIEWER_TEMPLATE)
          : (def && def.template),
        team,
      );
      const tpl = (rawShape && rawShape.tpl) || null;
      if (tpl && tpl.class === 'assistant') throw new Error('assistant templates cannot back a ticket or review seat');
      const type = review ? seatType(tpl, null) : seatType(tpl, opener);
      const openerAdapter = adapterFor(opener.type) || adapterFor(DEFAULT_TYPE);
      const seatAdapter = adapterFor(type);
      const cap = review ? seatAdapter.readOnlyCap : null;
      if (review && !cap) {
        throw new Error(`reviewer template "${(tpl && tpl.name) || DEFAULT_REVIEWER_TEMPLATE}" is type "${type}", which cannot be capped read-only in this build`);
      }
      const capKind = cap ? cap.enforce : null;
      const capMode = (capKind !== null && Object.prototype.hasOwnProperty.call(REVIEWER_CAP_MODES, capKind))
        ? REVIEWER_CAP_MODES[capKind] : null;
      if (review && !capMode) {
        throw new Error(`reviewer template "${(tpl && tpl.name) || DEFAULT_REVIEWER_TEMPLATE}" is type "${type}", whose read-only cap "${capKind}" cannot be enforced in this build`);
      }
      const capArgs = !!capMode && capMode.argv;
      const toolsGated = !capArgs || cap.denylist === true;
      const openerRec = getPersistence().get(opener.name) || {};
      const leadArgs = openerRec.extraArgs || [];
      const postureArgs = hasBypass(openerAdapter, leadArgs) ? [...seatAdapter.posture.bypassArgs] : [];
      const capPairs = (seatAdapter.readOnlyCap && Array.isArray(seatAdapter.readOnlyCap.args) && rawShape
        && hasReadOnlyCap(seatAdapter, rawShape.extraArgs || []))
        ? splitPrivilegedArgs(seatAdapter.readOnlyCap.args).pairs.map((p) => p.join('\0')) : [];
      const keepGroup = (g) => (postureArgs.length > 0 && setsPosture(seatAdapter, g.tokens))
        || (capPairs.length > 0 && g.pairs.every((p) => capPairs.includes(p.join('\0'))));
      const grantClamp = (rawShape && team && team.lead === opener.name) ? clampToGrantor(openerRec, rawShape, keepGroup, ownTeamExecGrants({ fs, path }, team, opener.name, openerRec)) : null;
      const bundles = grantClamp && typeof getPluginBundles === 'function' ? (getPluginBundles() || []) : [];
      const leadHasPlugin = (p) => {
        const b = bundles.find((x) => x && String(x.id) === p);
        return seatHasPlugin(p, Array.isArray(openerRec.plugins) ? openerRec.plugins.map(String) : null, !!b && b.shipped === true);
      };
      const leadMcp = Array.isArray(openerRec.mcpServers) ? openerRec.mcpServers.map(String) : [];
      const keptPlugins = grantClamp && Array.isArray(rawShape.plugins) ? rawShape.plugins.filter(leadHasPlugin) : null;
      const keptMcp = grantClamp ? rawShape.mcpServers.filter((s) => leadMcp.includes(s)) : null;
      const shape = grantClamp ? {
        ...rawShape,
        execCommands: grantClamp.execCommands,
        extraArgs: grantClamp.extraArgs && grantClamp.extraArgs.length ? grantClamp.extraArgs : null,
        intents: grantClamp.intents,
        mcpServers: keptMcp,
        ...(keptPlugins ? { plugins: keptPlugins, tpl: { ...rawShape.tpl, plugins: keptPlugins } } : {}),
      } : rawShape;
      const grantDropped = grantClamp ? [
        ...grantClamp.dropped,
        ...(keptPlugins ? rawShape.plugins.filter((p) => !keptPlugins.includes(p)) : []),
        ...rawShape.mcpServers.filter((s) => !keptMcp.includes(s)),
      ] : [];
      const homeEnv = this._clampSeatHomeEnv((shape && shape.sessionEnv) || null, openerRec.env);
      const workspaceId = opener.workspaceId || DEFAULT_WORKSPACE_ID;
      const roleCwd = this._resolveRoleCwd(team, def);
      const accountLabel = (def && typeof def.account === 'string' && def.account) ? def.account : null;
      const roleIdleClear = idleClearAfterMs(def && def.idleClear) ? { afterMs: idleClearAfterMs(def.idleClear) } : null;
      const accountPin = this._roleAccountPin(def, type);
      const accountDir = accountPin.ok ? accountPin.dir : null;
      const accountMissing = accountPin.ok ? null : accountPin.missing;
      const withAccount = (env) => this._withAccountPin(env, accountPin);

      if (!review) {
        return {
          type,
          // Resolved against the MAIN checkout on purpose: _resolveRoleCwd stats the directory and checks nested-team ownership,
          // neither answerable for a tree not yet minted; a worktree dispatch re-roots it at the spawn site.
          cwd: roleCwd.cwd,
          // Carried on the shape, not re-resolved at call sites, where it could disagree with the directory actually used.
          cwdFallback: roleCwd.fallback,
          tpl: (shape && shape.tpl) || tpl,
          extraArgs: (shape && shape.extraArgs) ? (setsPosture(seatAdapter, shape.extraArgs) ? shape.extraArgs : [...shape.extraArgs, ...postureArgs]) : postureArgs,
          effort: (shape && shape.effort) || null,
          agents: (shape && shape.agents) || [],
          denyBuiltins: (shape && shape.denyBuiltins) || [],
          disabledTools: (shape && shape.disabledTools) || [],
          disabledSkills: (shape && shape.disabledSkills) || [],
          injectSkills: (shape && shape.injectSkills) || [],
          effectiveTools: null,
          shellDeny: null,
          // null even when the template carries `tools`: off the review path nothing is asked of the cap, and reporting a request would invite callers to act on it.
          requestedTools: null,
          toolsMalformed: false,
          modelRefused: null,
          systemPromptFile: this._teamRolePromptStem(team, roleKey, null)
            || (shape && shape.systemPromptFile) || (def && def.prompt) || null,
          appendPromptFiles: (shape && shape.appendPromptFiles) || [],
          execCommands: (shape && shape.execCommands) || [],
          mcpServers: (shape && shape.mcpServers) || [],
          // `[]` (everything gated) must apply; null keeps the all-enabled default.
          intents: shape ? shape.intents : null,
          plugins: shape ? shape.plugins : null,
          protectCredentials: (shape && shape.protectCredentials) || null,
          io: (shape && shape.io) || 'pty',
          env: withAccount(homeEnv.env),
          account: accountLabel,
          accountMissing,
          idleClear: roleIdleClear,
          envDropped: (shape && shape.envDropped) || [],
          envBadType: (shape && shape.envBadType) || [],
          envClamped: homeEnv.clamped,
          grantDropped,
          beyondCap: [],
          capNote: null,
          toolsIgnored: false,
          promptEscaped: null,
          workspaceId,
          ephemeral: true,
        };
      }

      // Only the reviewer template may narrow the cap; a role def's `tools` is inert and must not read as a second source.
      // Only an absent `tools` takes the full cap; `null` is refused with the other non-arrays.
      const rawTools = tpl ? tpl.tools : undefined;
      const toolsMalformed = rawTools !== undefined && !Array.isArray(rawTools);
      const requestedTools = Array.isArray(rawTools) ? rawTools : null;
      const wantsShell = !toolsMalformed && !!requestedTools && requestedTools.includes(REVIEWER_SHELL_TOOL);
      // Fail-closed on malformed, so the shape alone cannot spawn a widened seat even if a caller forgets the refusal.
      const cappedTools = toolsMalformed
        ? []
        : (requestedTools
          ? REVIEWER_TOOL_CAP.filter((t) => requestedTools.includes(t))
          : REVIEWER_TOOL_CAP.slice());
      const effectiveTools = wantsShell
        ? [...REVIEWER_TOOL_CAP, REVIEWER_SHELL_TOOL]
        : cappedTools;
      const beyondCap = requestedTools
        ? requestedTools.filter((t) => !REVIEWER_TOOL_CAP.includes(t)
          && !(wantsShell && t === REVIEWER_SHELL_TOOL))
        : [];

      // Presence test on the raw template env: a template whose keys were all dropped filters to the same empty result as one
      // with no env, but the first asked for an env and must not get the default.
      const tplSuppliedEnv = !!(tpl && tpl.env && typeof tpl.env === 'object' && !Array.isArray(tpl.env));

      const modelArgs = reviewerModelArgs(rawShape && rawShape.extraArgs, seatAdapter);

      let systemPromptFile = this._teamRolePromptStem(team, roleKey, templateOverride)
        || ((tpl && typeof tpl.systemPromptFile === 'string' && tpl.systemPromptFile)
          ? tpl.systemPromptFile
          : ((def && def.prompt) || REVIEWER_FALLBACK.systemPromptFile));
      // A traversing stem from the agent-writable template is rejected here (resolvePromptFile's fallback is a bare path.join) and rides back on `promptEscaped`.
      let promptEscaped = null;
      if (systemPromptFile.includes('/') || systemPromptFile.includes('\\') || systemPromptFile.includes('..')) {
        promptEscaped = systemPromptFile;
        systemPromptFile = REVIEWER_FALLBACK.systemPromptFile;
      }

      return {
        type,
        // Honored on this arm too; the reviewer stays agent-unwritable via RESERVED_ROLE_KEYS, so only the operator's GUI can set its cwd.
        cwd: roleCwd.cwd,
        cwdFallback: roleCwd.fallback,
        tpl: (shape && shape.tpl) || tpl,
        // reviewerModelArgs is an allowlist of one flag: a reviewer template's extraArgs are deliberately dropped,
        // and mirroring the ticket arm here reverts that.
        extraArgs: capArgs ? [...modelArgs.args, ...cap.args] : [...postureArgs, ...modelArgs.args],
        shellDeny: (!capArgs && wantsShell) ? REVIEWER_SHELL_DENY.slice() : null,
        // Carried, not re-derived at the call site, where re-parsing would put a second copy of the allowlist.
        modelRefused: modelArgs.refused,
        effort: (shape && shape.effort) || null,
        agents: [],
        denyBuiltins: [],
        disabledTools: toolsGated ? CLAUDE_TOOLS.filter((t) => !effectiveTools.includes(t)) : [],
        disabledSkills: (tpl && Array.isArray(tpl.disabledSkills)) ? tpl.disabledSkills.slice() : ['*'],
        injectSkills: [],
        // Carried, not recomputed from disabledTools: the warning prints REVIEWER_TOOL_CAP order and inverting the denylist would print CLAUDE_TOOLS order.
        effectiveTools: toolsGated ? effectiveTools : [],
        // Carried so the refusal prints the exact list asked for, without borrowing beyondCap, which means what the template overreached for.
        requestedTools: toolsGated ? requestedTools : null,
        // A separate key: requestedTools null also means absent, and the caller must refuse one and not the other.
        toolsMalformed: toolsGated ? toolsMalformed : false,
        systemPromptFile,
        appendPromptFiles: [],
        execCommands: [],
        mcpServers: [],
        // `[]`, not null: the reviewer's fallback gates every intent, where null would leave create() all-enabled.
        intents: (shape && Array.isArray(shape.intents)) ? shape.intents : [],
        plugins: shape ? shape.plugins : null,
        protectCredentials: (shape && shape.protectCredentials) || null,
        io: (shape && shape.io) || 'pty',
        // An object always; the fallback applies when the template supplied no env object, else the reviewer boots without CLODEX_DISABLE_IPC_PROMPT.
        // REVIEWER_FALLBACK.env skips the allowlist pass: it is the shipped set and is not agent-writable.
        env: withAccount(tplSuppliedEnv ? { ...(homeEnv.env || {}) } : { ...REVIEWER_FALLBACK.env }),
        account: accountLabel,
        accountMissing,
        idleClear: roleIdleClear,
        envDropped: (shape && shape.envDropped) || [],
        envBadType: (shape && shape.envBadType) || [],
        envClamped: homeEnv.clamped,
        grantDropped: grantDropped.filter((t) => Array.isArray(rawShape && rawShape.intents) && rawShape.intents.includes(t)),
        beyondCap: toolsGated ? beyondCap : [],
        capNote: (cap && cap.note) || (capMode ? capMode.note : null),
        toolsIgnored: !toolsGated && rawTools !== undefined,
        promptEscaped,
        workspaceId,
        ephemeral: true,
      };
    },

    // These are persistence writes that must land after create() mints the entry, since setStripLevel on a missing entry is a silent no-op.
    // Takes the template, not a shape: one caller has none, and a synthetic `{ tpl }` there goes inert once this reads another shape field.
    _applyTemplatePersistence(name, tpl) {
      if (!tpl) return;
      if (tpl.stripLevel === 1 || tpl.stripLevel === 2) getPersistence().setStripLevel(name, tpl.stripLevel);
      if (tpl.autoCompact === false) getPersistence().setAutoCompact(name, false);
      if (Array.isArray(tpl.plugins)) getPersistence().setPlugins(name, tpl.plugins);
      const idleClear = { afterMs: idleClearAfterMs(tpl.idleClear) };
      if (idleClear.afterMs) getPersistence().upsert({ name, idleClear });
      if (tpl.class === 'assistant') {
        getPersistence().upsert({ name, class: 'assistant', template: tpl.name || null, awokeAt: Date.now(), ...(tpl.sleep && typeof tpl.sleep === 'object' ? { sleep: { ...tpl.sleep } } : {}) });
        const live = this.sessions.get(name);
        if (live) live._assistant = true;
      }
    },

    _applyRoleIdleClear(name, def) {
      const afterMs = idleClearAfterMs(def && def.idleClear);
      if (afterMs) getPersistence().setIdleClear(name, { afterMs });
    },

    _roleAccountPin(def, type) {
      const label = (def && typeof def.account === 'string' && def.account) ? def.account : null;
      if (!label) return { ok: true, envKey: null, dir: null };
      const account = adapterFor(type).account;
      const acct = (account.bootstrap || !account.envKey) ? { ok: false, label, reason: 'platform' } : resolveAccount(label);
      if (!acct.ok) return { ok: false, missing: { label: acct.label, reason: acct.reason } };
      return { ok: true, envKey: account.envKey, dir: acct.configDir || null };
    },

    _withAccountPin(env, pin) {
      if (!pin || !pin.ok || !pin.dir) return env;
      return { ...(env || {}), [pin.envKey]: pin.dir };
    },

    _syncRoleIdleClear(before, saved, roleKey) {
      const roleOf = (t) => (t && t.roles && t.roles[roleKey]) || null;
      const was = idleClearAfterMs(roleOf(before) && roleOf(before).idleClear);
      const now = idleClearAfterMs(roleOf(saved) && roleOf(saved).idleClear);
      if (was === now || !saved) return [];
      const seats = (Array.isArray(saved.roster) ? saved.roster : []).filter((r) => r && r.role === roleKey && r.seat).map((r) => r.seat);
      return seats.filter((seat) => getPersistence().setIdleClear(seat, now ? { afterMs: now } : null));
    },

    _parseRoleIdleClear(v) {
      const s = String(v).trim().toLowerCase();
      if (s === 'off') return { ok: true, value: null };
      const afterMs = /^\d+$/.test(s) ? idleClearAfterMs({ afterMs: Number(s) * 60000 }) : 0;
      if (!afterMs) return { ok: false, error: `idle-clear:${v} — give whole minutes (at least ${IDLE_CLEAR_MIN_MS / 60000}) or off` };
      return { ok: true, value: { afterMs } };
    },

    // `mode` defaults to 'worktree', never 'spawn', so a path that never asked for one cannot put a seat in the operator's checkout.
    // `fromBacklog` defaults false because `_taskStart` refuses backlog tickets, so nothing it dispatches was backlog.
    _spawnRetryWait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); },

    async _createRetryingMissingBin(name, what, make) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          const spawned = await make();
          if (attempt > 1) log.info('intent', `${what} started on attempt ${attempt} after its CLI did not resolve on PATH`);
          return spawned;
        } catch (err) {
          const missing = !!err && BIN_MISSING_RE.test(String(err.message)) && !this.sessions.has(name);
          if (!missing) throw err;
          const wait = BIN_MISSING_RETRY_MS[attempt - 1];
          if (wait === undefined) {
            err.message = `${err.message} — ${attempt} attempts made, the CLI did not resolve on PATH on any of them`;
            throw err;
          }
          log.warn('intent', `${what}: the CLI did not resolve on PATH (attempt ${attempt}) — trying again in ${wait / 1000} s`);
          await this._spawnRetryWait(wait);
        }
      }
    },

    _spawnTicketSeat(opener, team, ticket, roleKey, seat, mode = 'worktree', fromBacklog = false, prelude = '') {
      const isSpawn = mode === 'spawn';
      const reply = (msg) => this._injectText(opener, `[agent:task] ${msg}`, { parkable: true });
      const ack = (msg) => this._taskAck(opener, `[agent:task] ${msg}`);
      // The wire label must be on the record before the deferred create() reads it back to mint the proxy id.
      const seatLabel = teamCost.wireLabelFor({
        team: team.name, ticketId: ticket.id, role: roleKey,
      });
      getPersistence().upsert({
        name: seat.name, ephemeral: true,
        wireLabel: seatLabel || null,
        ticketId: ticket.id,
      });
      if (!team.solo) this._bindRosterSeat(team.name, seat.name, roleKey, { by: 'ticket-loop', ticket: ticket.id });
      let treeGone = false;
      let clearWarn = '';
      // Reloaded from the store, not the caller's array, which may no longer be what is on disk.
      const unpin = () => {
        try {
          const all = ticketsStore.loadForSave(team.root);
          const t = all.find((x) => x.id === ticket.id);
          if (!t) return true;
          t.assignee = roleKey;
          delete t.role;
          if (isSpawn || treeGone) delete t.worktree;
          // The dispatch is rolled back, so its stamp goes too or `start` refuses the ticket forever; memory follows disk because the catch reads the in-memory copy.
          t.startedAt = null;
          ticketsStore.save(team.root, all);
          ticket.startedAt = null;
          return true;
        } catch (e) {
          log.error('intent', `ticket ${ticket.id} not released from ${seat.name}: ${e.message}`);
          return false;
        }
      };
      const notReleased = `the ticket stays pinned to "${seat.name}", because its board row could not be written`;
      const clearTicketTree = () => {
        try {
          const all = ticketsStore.loadForSave(team.root);
          const t = all.find((x) => x.id === ticket.id);
          // Memory follows disk even on the early return: the catch's un-pin reads `ticket.worktree` in memory, and a save that threw earlier would leave the two disagreeing.
          if (!t || !t.worktree) { delete ticket.worktree; return; }
          delete t.worktree;
          ticketsStore.save(team.root, all);
          delete ticket.worktree;
        } catch (e) {
          log.error('intent', `ticket ${ticket.id} still names its old tree on the board: ${e.message}`);
          if (isSpawn) clearWarn = ` — NOTE: the ticket's board row still names its old tree: ${e.message}`;
        }
      };
      const claimTree = (w) => {
        if (!w || !w.path) return;
        try {
          // A spread, not a mutation of `w`: that object is also written onto the ticket record, where `main` has no reader.
          getPersistence().setWorktree(seat.name, { ...w, ...(team.root ? { main: team.root } : {}) });
          // Compared canonically: a record from another route can name the same tree through a symlinked prefix (/tmp vs /private/tmp).
          const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
          const want = real(w.path);
          for (const e of getPersistence().list()) {
            if (e.name !== seat.name && e.worktree && e.worktree.path && real(e.worktree.path) === want) {
              getPersistence().setWorktree(e.name, null);
            }
          }
        } catch { /* best-effort */ }
      };
      setImmediate(async () => {
        let wt = null;
        // A reused tree carries the only commits that survived the previous seat, so only a tree this spawn created is rolled back.
        let reused = false;
        let linkWarn = '';
        let stampWarn = '';
        try {
          const existing = isSpawn ? null : await this._existingTicketTree(team, ticket);
          // A spawn dispatch clears a tree already on the record (worktree role first, re-assigned to spawn after that seat died): left in place
          // it outvotes the mode in readers such as `loopEligible` and _taskAccept's destroy arm.
          if (isSpawn) { clearTicketTree(); delete ticket.worktree; }
          else if (existing) { wt = existing; reused = true; }
          else {
            // Fork from HEAD, not the default branch: a ticket is written against the lead's tree, which may have unpushed commits,
            // and merging a fork of origin/HEAD back would revert them.
            const priorWt = (ticket.worktree && ticket.worktree.branch === seat.branch) ? ticket.worktree : null;
            const base = priorWt && priorWt.baseBranch ? { branch: priorWt.baseBranch } : ticket.staging ? { branch: ticket.staging } : await this._rootBaseBranch(team);
            if (base.error) {
              getPersistence().remove(seat.name);
              const released = (ticket.worktree && ticket.worktree.path) || unpin();
              reply(released ? base.error : `${base.error}; ${notReleased}`);
              return;
            }
            const orphan = ticket.worktree && ticket.worktree.path ? null : await this._orphanTicketTree(team, seat.branch);
            const inRoot = orphan || !this._treesInRoot(team) ? null : this._inRootTreeTarget(team, seat.branch);
            const r = orphan || await gitWorktree.createWorktree(team.root, seat.branch, { base: ticket.staging || 'HEAD', ...(inRoot ? { targetPath: inRoot.targetPath } : {}) });
            if (orphan) reused = true;
            if (!r || !r.ok) {
              getPersistence().remove(seat.name);
              // Un-pin only when the ticket names no tree: with one, a role-assigned ticket's live WORK IN: pointer is replayed into every seat filling the role.
              const pinned = !!(ticket.worktree && ticket.worktree.path);
              const released = pinned || unpin();
              reply(!released
                ? `ticket ${ticket.id}: worktree "${seat.branch}" could not be created (${(r && r.error) || 'unknown'}) — no seat spawned; ${notReleased}; re-assign it to retry`
                : pinned
                ? `ticket ${ticket.id}: worktree "${seat.branch}" could not be created (${(r && r.error) || 'unknown'}) — no seat spawned; the ticket stays pinned to "${ticket.assignee || roleKey}" and still names its tree ${ticket.worktree.path}; re-assign it to retry`
                : `ticket ${ticket.id}: worktree "${seat.branch}" could not be created (${(r && r.error) || 'unknown'}) — no seat spawned, ticket left assigned to "${roleKey}"`);
              return;
            }
            // createWorktree returns no baseSha for a branch that already exists and `rec.worktree = wt` overwrites wholesale, so the prior fork point is carried
            // (only when the branch matches) or `loopEligible` silently goes false; the HEAD it forked from has moved by close time.
            const prior = (ticket.worktree && ticket.worktree.branch === r.branch)
              ? ticket.worktree.baseSha : null;
            const keep = r.baseSha || prior || await this._ticketForkPoint(team, base.branch || ticket.staging || 'HEAD', r.branch);
            wt = { path: r.path, branch: r.branch, ...(keep ? { baseSha: keep } : {}), ...(base.branch ? { baseBranch: base.branch } : {}) };
          }
          // Skipped for a spawn seat rather than writing `worktree: null`: absent is what every reader tests for, and a stored null is a second spelling of it.
          if (!isSpawn) {
            ticket.worktree = wt;
            try {
              const all = ticketsStore.loadForSave(team.root);
              const rec = all.find((x) => x.id === ticket.id);
              if (rec) { rec.worktree = wt; ticketsStore.save(team.root, all); }
            } catch (e) {
              log.error('intent', `ticket ${ticket.id}: tree ${wt.path} not stamped on the board: ${e.message}`);
              stampWarn = ` — NOTE: tree ${wt.path} was not stamped on the ticket's board row: ${e.message}; it is written when the spec is delivered`;
            }
          }
          // Warns, never aborts: a dep-less tree can still read and commit. Gated on package.json because the
          // `npm install` advice is false for a non-node root.
          if (!isSpawn && wt && wt.path && fs.existsSync(path.join(team.root, 'package.json'))) {
            const e = this._linkWorktreeNodeModules(team.root, wt.path);
            if (e) linkWarn = ` — NOTE: ${e}; the seat starts without dependencies (require() and npm run build:web will fail there until the root has a node_modules)`;
          }
          const shape = this.resolveSeatShape(team, roleKey, 'ticket', opener);
          if (shape.accountMissing) {
            throw new Error(accountMissingError(roleKey, shape.accountMissing));
          }
          this.accountShadow().start(shape.accountShadow, { team: team.name, role: roleKey, ticket: ticket.id, seat: seat.name });
          // Not inside resolveSeatShape: the tree is minted after the shape is built, and the review path shares that resolver with no tree.
          const seatCwd = seatCwdInTree(team.root, shape.cwd, wt && wt.path);
          let cwdDirWarn = '';
          const cwdDir = adapterFor(shape.type).cwdDir;
          if (cwdDir && wt && wt.path) {
            const e = ignoreCwdDir(fs, seatCwd, cwdDir);
            if (e) cwdDirWarn = ` — NOTE: ${e}`;
          }
          const spawned = await this._createRetryingMissingBin(seat.name, `ticket ${ticket.id} seat ${seat.name}`, () => this.create(
            seat.name, shape.type, seatCwd,
            shape.extraArgs, null,
            shape.workspaceId, null, false, opener.proxy ?? null,
            shape.agents, shape.denyBuiltins,
            shape.disabledTools, shape.disabledSkills,
            shape.injectSkills,
            shape.systemPromptFile,
            shape.appendPromptFiles,
            shape.execCommands,
            shape.intents,
            // The `false` is noWire, a literal and never `shape.noWire`: an agent-writable template could blind the wire that measures this seat's cost;
            // it also cannot be dropped, since the plugin list after it is positional.
            { ...shape.env, CLODEX_TICKET: ticket.id }, true,
            false, shape.plugins, null, null, shape.io || 'pty', shape.effort || null, shape.protectCredentials || null, shape.mcpServers,
          ));
          // First, before anything that can throw: until claimed the seat lives in a tree no record names, so _ticketTreeHolder is blind
          // to it and session:kill orphans the checkout.
          claimTree(wt);
          this._applyTemplatePersistence(seat.name, shape.tpl);
          this._applyRoleIdleClear(seat.name, shape);
          this._sendToSession(seat.name, 'session:context-action', {
            // The cwd create() actually got: it feeds the sidebar row's dataset.cwd, and after a restart the row is rebuilt from the persistence record, which is this path.
            action: 'reattach', name: seat.name, type: (this.sessions.get(seat.name) || {}).agentType || null,
            cwd: seatCwd, backend: (this.sessions.get(seat.name) || {}).backend || null,
            noWire: !!(this.sessions.get(seat.name) || {}).noWire,
            io: (this.sessions.get(seat.name) || {}).io || 'pty',
            ephemeral: this._isEphemeralSeat(seat.name),
            background: true,
          });
          const d = this._deliverTicketSpec(team, ticket, ticket.spec, 'clodex-team', true, false, false,
            () => this._stampSpecDelivered(team, ticket.id, this.sessions.get(seat.name), { repin: false, tree: stampWarn ? wt : null }), fromBacklog, prelude);
          this._broadcast('ipc-message', {
            type: 'task', from: opener.name, to: seat.name, body: `ticket ${ticket.id} → ${seat.name} @ ${wt ? wt.path : shape.cwd}`,
          });
          log.info('intent', isSpawn
            ? `ticket ${ticket.id} spawned ${seat.name} (${roleKey}) in the shared checkout @ ${shape.cwd}`
            : `ticket ${ticket.id} ${reused ? 'respawned' : 'spawned'} ${seat.name} (${roleKey}) on branch ${wt.branch} @ ${wt.path}`);
          const envWarn = (shape.envDropped.length
            ? ` — template env keys [${shape.envDropped.join(', ')}] are outside the allowed set [${[...REVIEWER_ENV_ALLOWLIST].join(', ')}] — dropped (env is an authority surface; requires operator approval)`
            : '')
            + (shape.envBadType.length
              ? ` — template env keys [${shape.envBadType.join(', ')}] are allowed but their values are not strings — dropped (quote the value in the template)`
              : '')
            + ((shape.envClamped || []).length ? ` — template env ${shape.envClamped.join(', ')} is neither the opener's own value nor a registered account dir, dropped` : '')
            + this._grantDropNote('template grants', opener.name, shape.grantDropped);
          const promptWarn = (spawned && spawned.missingPrompt) ? ` — WARNING: ${spawned.missingPrompt}` : '';
          const cwdWarn = shape.cwdFallback ? ` — NOTE: ${shape.cwdFallback}` : '';
          const seatSuffix = this._ticketDeliverySuffix(d, seat.name, team, ticket);
          const seatWarn = isSpawn
            ? `${seatSuffix}${envWarn}${cwdWarn}${promptWarn}${clearWarn}`
            : `${seatSuffix}${envWarn}${cwdWarn}${promptWarn}${stampWarn}${linkWarn}${cwdDirWarn}`;
          (seatWarn ? reply : ack)(isSpawn
            ? `ticket ${ticket.id} → ${seat.name} in the shared checkout ${shape.cwd} (no branch, no worktree)${seatWarn}`
            : `ticket ${ticket.id} → ${seat.name} on ${reused ? 'its existing tree, branch' : 'branch'} ${wt.branch}${seatWarn}`);
        } catch (err) {
          const starting = err && err.code === 'ESESSIONEXISTS' && !this.sessions.has(seat.name) && this._creating.has(seat.name);
          const live = this.sessions.has(seat.name) || starting;
          if (!live && this._capInflight) this._capInflight.delete(seat.name);
          if (!live) { getPersistence().remove(seat.name); this.accountShadow().end(seat.name); }
          // create() can seat the session and then throw before claimTree ran; claim in full, not a bare setWorktree,
          // or the reuse path leaves two records on one tree.
          if (live) claimTree(wt);
          // `live` gates the tree removal like the record drop: a seat that exists is sitting in this tree.
          if (wt && !reused && !live) {
            const rm = await gitWorktree.removeWorktree(wt.path).catch(() => ({ ok: false }));
            log.info('worktree', `${rm && rm.ok ? 'removed' : 'ORPHANED'} ${wt.path} after failed ticket spawn of ${seat.name}`);
            treeGone = !!(rm && rm.ok);
            clearTicketTree();
            if (treeGone) delete ticket.worktree;
          }
          const releasing = !reused && !live && !(ticket.worktree && ticket.worktree.path);
          const unpinned = releasing && unpin();
          log.error('intent', `ticket ${ticket.id} seat ${seat.name} failed: ${err.message}`);
          // A spawn seat's pin is kept too but it has no tree; naming one would send the lead looking for a checkout that does not exist.
          const keptTree = !!(ticket.worktree && ticket.worktree.path);
          reply(starting
            ? `ticket ${ticket.id}: a start of seat ${seat.name} is already in progress — the ticket stays pinned to "${seat.name}"`
            : unpinned
            ? `ticket ${ticket.id}: seat ${seat.name} failed to spawn (${err.message}) — ticket left assigned to "${roleKey}"`
            : releasing
            ? `ticket ${ticket.id}: seat ${seat.name} failed to spawn (${err.message}) — ${notReleased}${treeGone ? '; its tree was removed' : ''}; re-assign it to retry`
            : `ticket ${ticket.id}: seat ${seat.name} failed to spawn (${err.message}) — the ticket stays pinned to "${seat.name}"${keptTree ? ', whose tree is kept' : ' (no worktree — it was working in the shared checkout)'}; re-assign it to retry`);
        }
      });
    },

    _reviewerTemplateNames() {
      try {
        return allTemplates()
          .filter((t) => t && typeof t.systemPromptFile === 'string'
            && t.systemPromptFile.startsWith(REVIEWER_PROMPT_PREFIX))
          .map((t) => t.name).filter(Boolean);
      } catch { return []; }
    },

    _taskAdd(session, team, intent, reply, ack = reply) {
      // Read before the permission check: a non-lead's spec is the longest payload of any ticket verb and this rejection has no re-send to fall back on.
      const spec = String(intent.body == null ? '' : intent.body).trim();
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can open a ticket${this._spillRejectedPayload(session, 'task add', spec)}`); return; }
      if (!spec) { reply('error: a ticket needs spec text — [agent:task add [role|name]] <what to do>'); return; }
      if (intent.park && intent.start) {
        reply('error: `park` and `start` are opposite modifiers — park files the ticket held, start dispatches it now; pick one'
          + this._spillRejectedPayload(session, 'task add', spec));
        return;
      }
      if (intent.done !== undefined) {
        const token = `\`done:${String(intent.done).slice(0, 40)}\``;
        const why = intent.doneRepeated ? `${token} is not the only \`done:\` token on the head line — give one`
          : !normalizeDone(intent.done) ? `${token} is not a way a ticket closes — use ${DONE_VALUES.map((v) => `\`done:${v}\``).join(' or ')}`
            : intent.staging ? `${token} and \`staging\` cannot be combined — give one`
              : team.solo ? `${token} needs a team — a solo board has no review to close through`
                : null;
        if (why) { reply(`error: ${why}${this._spillRejectedPayload(session, 'task add', spec)}`); return; }
      }
      if (intent.staging && !team.staging) {
        reply(`error: ${team.name} has no staging branch — set one with [agent:team staging <branch>] first${this._spillRejectedPayload(session, 'task add', spec)}`);
        return;
      }
      if (intent.staging && !team.solo && team.done === 'report') {
        reply(`error: a done: report ticket has no branch to stage — staging is for code tickets${this._spillRejectedPayload(session, 'task add', spec)}`);
        return;
      }
      let assignee = null;
      if (intent.who) {
        assignee = this._resolveAssignee(team, intent.who);
        if (!assignee) { reply(`error: ${this._assigneeMissText(team, intent.who)}${this._spillRejectedPayload(session, 'task add', spec)}`); return; }
      }
      const reviewerTemplate = intent.reviewer || null;
      if (reviewerTemplate) {
        const known = this._reviewerTemplateNames();
        if (!known.includes(reviewerTemplate)) {
          reply(`error: no template "${reviewerTemplate}" in the library — reviewer templates available: [${known.join(', ')}]${this._spillRejectedPayload(session, 'task add', spec)}`);
          return;
        }
      }
      const tickets = ticketsStore.loadForSave(team.root);
      const now = Date.now();
      const title = ticketTitle(spec);
      const twin = intent.dup === true ? null : tickets.find((t) => t.state === 'open' && t.title === title);
      if (twin) {
        reply(`error: an open ticket already carries this title — ${twin.id} (${humanizeAge(now - (twin.openedAt || now))} ago); cancel or respec it, or add \`dup\` to the head line to open a second one deliberately${this._spillRejectedPayload(session, 'task add', spec)}`);
        return;
      }
      // Written only when true: a stored `parked: false` would be a second spelling of the absent state.
      const parked = !!intent.park;
      const ticket = {
        id: nextTicketId(tickets, Math.max(ticketsStore.readMeta(team.root).maxId, ticketsStore.archiveMaxId(team.root))), title, spec,
        assignee, opener: session.name, state: 'open',
        openedAt: now, closedAt: null, lastActivityAt: now, nudgedAt: null,
        // Explicit null, unlike `parked`: `ticketStarted` reads an absent key as a pre-upgrade record that was dispatched,
        // so omitting it would file every new ticket as already started.
        startedAt: null,
        ...(team.solo ? {} : { team: team.name }),
        ...(parked ? { parked: true } : {}),
        ...(reviewerTemplate ? { reviewerTemplate } : {}),
        ...(team.solo || !(intent.done || team.done) ? {} : { done: intent.done || team.done }),
        ...(intent.staging ? { staging: team.staging } : {}),
      };
      recordEvent(ticket, { at: now, kind: 'add', by: session.name });
      const taskDir = extractTaskDir(spec);
      if (taskDir) ticket.taskDir = taskDir;
      tickets.push(ticket);
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: assignee || '(backlog)', body: `ticket ${ticket.id} opened${parked ? ' (parked)' : ''}` });
      log.info('intent', `task add by ${session.name} → ${ticket.id} (${assignee || 'backlog'}${parked ? ', parked' : ''})`);
      const rvNote = reviewerTemplate ? ` — reviewer template: ${reviewerTemplate}` : '';
      if (parked) {
        ack(`ticket ${ticket.id} parked${assignee ? ` for ${assignee}` : ' (backlog)'} — spec NOT delivered; [agent:task start ${ticket.id}] dispatches it${rvNote}${this._ownTicketLine(team, ticket, session.name)}`);
        return;
      }
      if (intent.start) {
        const startMsgs = [];
        let startWarned = false;
        let late = false;
        try {
          this._taskStart(session, team, { id: ticket.id, reviewer: null, inAdd: true },
            (m) => { if (late) { reply(m); return; } startWarned = true; startMsgs.push(String(m)); },
            (m) => { if (late) { ack(m); return; } startMsgs.push(String(m)); });
        } catch (e) {
          if (!e.boardUnread) throw e;
          startMsgs.push(`error: task start failed: ${e.message}`);
        }
        late = true;
        const after = (ticketsStore.read(team.root) || []).find((t) => t.id === ticket.id);
        const raw = startMsgs.join(' ').trim();
        if (after && (after.parkedBy === 'cap' || after.parkedBy === 'restart')) {
          ack(`ticket ${ticket.id} created and ${raw.replace(new RegExp(`^ticket ${ticket.id}\\s*`), '').trim()}${rvNote}`);
          return;
        }
        if (after && ticketStarted(after)) {
          const tail = raw
            ? raw.replace(new RegExp(`^ticket ${ticket.id}\\s*`), '').trim()
            : `→ ${after.assignee}: minting its worktree, the dispatch result follows`;
          (startWarned ? reply : ack)(`ticket ${ticket.id} created and started ${tail}${rvNote}${this._ownTicketLine(team, after, session.name)}`);
          return;
        }
        reply(`ticket ${ticket.id} created but NOT started — the ticket exists and is unstarted. Start leg: ${raw || 'no reply'}`);
        return;
      }
      ack((assignee
        ? `ticket ${ticket.id} → ${assignee} (not started) — [agent:task start ${ticket.id}] mints its tree and seat and delivers the spec`
        : `ticket ${ticket.id} (backlog)`) + rvNote + this._ownTicketLine(team, ticket, session.name));
    },

    // Not a second `assign`: start mints once, and re-sends are assign's job, which the refusals below name.
    _taskStart(session, team, intent, reply, ack = reply, toldReason = null) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can start a ticket`); return; }
      if (!intent.id) { reply('error: start needs a ticket id — [agent:task start <id>]'); return; }
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      if (ticket.state !== 'open') { reply(`error: ticket ${intent.id} is ${ticket.state}, not open — only an open ticket can be started`); return; }
      if (!ticket.assignee) { reply(`error: ticket ${intent.id} is backlog (no assignee) — [agent:task assign ${intent.id} <role|name>] files AND dispatches it`); return; }
      const noTaskDir = this._ticketTaskDirRefusal(team, ticket, 'start', ticketStarted(ticket));
      if (noTaskDir) { log.info('intent', `task start by ${session.name}: ${ticket.id} refused — no task dir`); reply(noTaskDir); return; }
      const startReviewer = intent.reviewer || null;
      const assignee = ticket.assignee;
      // The role the ticket was filed under mints the seat name; `role` is only written once a dispatch re-pins, so `assignee` still holds it here.
      const roleKey = ticket.role || assignee;
      const { mode: dispatchMode } = this._ticketDispatchMode(team, roleKey);
      // One mint serves both modes (only `worktree` uses the branch): splitting it would put a second name-derivation rule beside the one matchSeatRole depends on.
      const oneShot = dispatchMode !== 'standing';
      const minted = oneShot ? this._mintTicketSeat(team, roleKey, ticket) : null;
      const noWorkRoot = this._ticketWorkRootRefusal(ticket, assignee, 'start', ticketStarted(ticket))
        || (!ticketStarted(ticket) && minted && minted.ok ? this._ticketCwdRefusal(team, ticket, roleKey, 'start', dispatchMode, minted.branch) : null);
      if (noWorkRoot) {
        if (noWorkRoot.reason !== toldReason) log.info('intent', `task start by ${session.name}: ${ticket.id} refused — work folder: ${noWorkRoot.reason}`);
        reply(noWorkRoot.text, noWorkRoot.reason);
        return;
      }
      // The not-live diagnosis tests `!this.sessions.has` because `taken` is also true of a live seat and its reply advises Delete Session…;
      // respawning is no fix, since _spawnTicketSeat calls create() directly and would overwrite the record.
      if (minted && minted.taken && minted.name === assignee && !this.sessions.has(assignee)) {
        log.info('intent', `task start by ${session.name}: ${ticket.id} held — seat ${assignee} exists but is not live`);
        reply(`ticket ${ticket.id} is pinned to ${assignee}, whose session exists but is archived or dead — nothing was started. `
          + `Unarchive it from the sidebar (its spec replays on resume), or Delete Session… to release the name and start again — `
          + this._ticketDeleteCost(ticket));
        return;
      }
      if (ticket.worktree && ticket.worktree.path) {
        const dest = (minted && minted.ok) ? minted.name : this._ticketAssigneeSeat(team, ticket);
        const holder = this._ticketTreeHolder(ticket.worktree.path);
        if (holder && holder !== dest) {
          log.info('intent', `task start by ${session.name}: ${ticket.id} refused — tree held by ${holder}`);
          reply(`ticket ${ticket.id}: its worktree is held by ${holder}, which is still live — retire or delete that seat first, then start it. Nothing was changed.`);
          return;
        }
      }
      // Read off the recorded `startedAt`, not inferred from the re-pin: `role` is dispatch-only and wrong for shapes that do not re-pin.
      if (ticketStarted(ticket)) {
        const holder = this._ticketAssigneeSeat(team, ticket);
        if (!holder) {
          reply(`error: ticket ${intent.id} is already started — no live seat holds it now; `
            + `[agent:task assign ${intent.id} ${this._resolvableAssignTarget(team, ticket)}] sends the spec once one is up`);
          return;
        }
        // "holds it", not "is held by": the occupancy refusal owns that phrasing and the suite tells the replies apart by it.
        reply(`error: ticket ${intent.id} is already started — ${holder} holds it; [agent:task assign ${intent.id} ${this._resolvableAssignTarget(team, ticket)}] re-sends the spec to it`);
        return;
      }
      if (startReviewer) {
        const known = this._reviewerTemplateNames();
        if (!known.includes(startReviewer)) {
          reply(`error: no template "${startReviewer}" in the library — reviewer templates available: [${known.join(', ')}]`);
          return;
        }
      }
      if (oneShot && minted.ok && this._holdDispatch(session, team, tickets, ticket, ack, startReviewer)) return;
      if (oneShot && minted.ok) {
        const { cap } = this._handCap(team);
        const live = cap == null ? 0 : this._liveHandCount(team);
        if (cap != null && live >= cap) {
          if (ticket.parkedBy !== 'cap') recordEvent(ticket, { at: this._capClockNow(), kind: 'cap-park', by: session.name, cap: `${live}/${cap}` });
          ticket.parked = true;
          ticket.parkedBy = 'cap';
          ticket.parkedCap = `${live}/${cap}`;
          if (startReviewer) ticket.reviewerTemplate = startReviewer;
          ticket.lastActivityAt = Date.now();
          ticket.nudgedAt = null;
          ticketsStore.save(team.root, tickets);
          this._reconcileTickets(team);
          log.info('intent', `task start by ${session.name}: ${ticket.id} parked — hand cap ${live}/${cap}`);
          ack(`ticket ${ticket.id} parked: hand cap reached (${live}/${cap} live hands) — it starts when one retires`);
          return;
        }
      }
      // Start is the dispatch, so it unparks: a started ticket left flagged is exempt from the stall watchdog, the backstop for a dead loop step.
      const wasParked = !!ticket.parked;
      const wasCapParked = ticket.parkedBy === 'cap';
      delete ticket.parked;
      delete ticket.parkedBy;
      delete ticket.parkedCap;
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      delete ticket.undeliveredAt;
      // Stamped above both arms and every save, so no path dispatches unrecorded: an unstamped dispatched ticket is startable twice and collides on the tree.
      ticket.startedAt = ticket.lastActivityAt;
      recordEvent(ticket, { at: ticket.startedAt, kind: 'start', by: session.name, to: (minted && minted.ok) ? minted.name : assignee });
      if (wasCapParked) recordCapEnd(ticket, 'cap-start', session.name, this._capClockNow());
      this._armLoopWatch(team, ticket, 'started', (minted && minted.ok) ? minted.name : (this._ticketAssigneeSeat(team, ticket) || assignee));
      if (startReviewer) ticket.reviewerTemplate = startReviewer;
      const rvNote = startReviewer ? ` — reviewer template: ${startReviewer}` : '';
      const unparked = wasParked ? ' (unparked)' : '';
      if (oneShot && minted.ok) {
        // Re-pinned to the seat before the save: _ticketAssigneeSeat resolves a role to the first live seat holding it,
        // so a role pin would route the next ticket into this one's checkout.
        ticket.role = roleKey;
        ticket.assignee = minted.name;
        ticketsStore.save(team.root, tickets);
        (this._capInflight || (this._capInflight = new Set())).add(minted.name);
        this._spawnTicketSeat(session, team, ticket, roleKey, minted, dispatchMode);
        this._reconcileTickets(team);
        this._broadcast('ipc-message', { type: 'task', from: session.name, to: minted.name, body: `ticket ${ticket.id} started` });
        log.info('intent', dispatchMode === 'spawn'
          ? `task start by ${session.name}: ${ticket.id} → seat ${minted.name}, shared checkout`
          : `task start by ${session.name}: ${ticket.id} → seat ${minted.name}, branch ${minted.branch}`);
        ack((dispatchMode === 'spawn'
          ? `ticket ${ticket.id}${unparked} → spawning ${minted.name} in the shared checkout (no branch)`
          : `ticket ${ticket.id}${unparked} → spawning ${minted.name} in a worktree on branch ${minted.branch}`) + rvNote);
        return;
      }
      const dispatch = (all, rec) => {
        // A mint failure is not fatal: the ticket stays role-assigned and takes the ordinary delivery path.
        if (!this._repinTicketToSeat(team, rec)) delete rec.role;
        ticketsStore.save(team.root, all);
        const d = this._deliverTicketSpec(team, rec, rec.spec, session.name, true);
        this._recordUndeliveredDispatch(team, all, rec, d);
        const suffix = this._ticketDeliverySuffix(d, roleKey, team, rec);
        this._reconcileTickets(team);
        this._broadcast('ipc-message', { type: 'task', from: session.name, to: rec.assignee, body: `ticket ${rec.id} started` });
        log.info('intent', `task start by ${session.name}: ${rec.id} → ${rec.assignee}${wasParked ? ' (unparked)' : ''}`);
        (suffix ? reply : ack)(`ticket ${rec.id} → ${roleKey}${unparked}${suffix}${rvNote}${intent.inAdd ? '' : this._ownTicketLine(team, rec, session.name)}`);
      };
      if (this._isRemoteSeat(assignee) && !(ticket.worktree && ticket.worktree.path)) {
        ticketsStore.save(team.root, tickets);
        setImmediate(() => {
          this._mintRemoteTicketTree(team, ticket.id, this._ticketBranchName(ticket), reply, assignee)
            .then((all) => { if (all) dispatch(all, all.find((x) => x.id === ticket.id)); })
            .catch((e) => {
              log.error('intent', `ticket ${ticket.id} remote tree failed: ${e.message}`);
              if (e.boardUnread) reply(`error: ticket ${ticket.id} is started without its remote worktree and nothing was sent: ${e.message}`);
            });
        });
        return;
      }
      dispatch(tickets, ticket);
    },

    _treesInRoot(team) {
      if (team && team.worktrees === 'in-root') return true;
      if (team && team.worktrees === 'sibling') return false;
      return runningInSandboxBox(deps.env || process.env);
    },

    _inRootTreeTarget(team, branch) {
      const targetPath = path.join(team.root, '.clodex-wt', branch);
      try {
        const exclude = path.join(team.root, '.git', 'info', 'exclude');
        if (fs.statSync(path.join(team.root, '.git')).isDirectory()) {
          const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
          if (!cur.split(/\r?\n/).includes('.clodex-wt/')) {
            fs.mkdirSync(path.dirname(exclude), { recursive: true });
            fs.appendFileSync(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}.clodex-wt/\n`);
          }
        }
      } catch (e) { log.warn('worktree', `could not add .clodex-wt/ to ${team.root}/.git/info/exclude: ${e.message}`); }
      return { targetPath };
    },

    async _stagingTreeTarget(team, branch, mint = false) {
      const leaf = teamStaging.stagingLeaf(branch);
      if (this._treesInRoot(team)) return mint ? this._inRootTreeTarget(team, leaf).targetPath : path.join(team.root, '.clodex-wt', leaf);
      let realRoot = team.root;
      try { realRoot = fs.realpathSync(team.root); } catch {}
      const resolved = gitWorktree.defaultWorktreePath(realRoot, leaf);
      const legacy = gitWorktree.defaultWorktreePath(team.root, leaf);
      if (legacy === resolved) return resolved;
      const list = await gitWorktree.listWorktrees(team.root).catch(() => null);
      let legacyReal = legacy;
      try { legacyReal = fs.realpathSync(legacy); } catch {}
      const held = list && list.ok && list.worktrees.some((w) => {
        if (!w.path || w.prunable || w.branch !== branch) return false;
        try { return fs.realpathSync(w.path) === legacyReal; } catch { return path.resolve(w.path) === legacyReal; }
      });
      return held ? legacy : resolved;
    },

    async _stagingMergeDir(team, branch) {
      const r = await teamStaging.stagingCheckout({ gitWorktree, root: team.root, branch, targetPath: await this._stagingTreeTarget(team, branch, true) });
      if (r.ok && r.dir !== team.root && fs.existsSync(path.join(team.root, 'package.json'))) {
        const e = this._linkWorktreeNodeModules(team.root, r.dir);
        if (e) log.warn('worktree', `staging checkout ${r.dir}: ${e}`);
      }
      if (r.ok && r.dir !== team.root) {
        for (const w of this._linkSetupPaths(team, r.dir)) log.warn('worktree', `staging checkout ${r.dir}: ${w}`);
      }
      return r;
    },

    async _mintRemoteTicketTree(team, ticketId, branch, reply, assignee) {
      const oldGit = gitWorktree.relativePointersRefusal();
      if (oldGit) {
        const all = ticketsStore.loadForSave(team.root);
        const rec = all.find((x) => x.id === ticketId);
        if (rec) { rec.startedAt = null; ticketsStore.save(team.root, all); }
        reply(`ticket ${ticketId}: worktree "${branch}" could not be created (${oldGit}) — nothing sent, ticket left assigned to "${assignee}" and unstarted`);
        return null;
      }
      const { targetPath } = this._inRootTreeTarget(team, branch);
      const staged = (ticketsStore.loadForSave(team.root).find((x) => x.id === ticketId) || {}).staging || null;
      const base = staged ? { branch: staged } : await this._rootBaseBranch(team);
      if (base.error) {
        const all = ticketsStore.loadForSave(team.root);
        const rec = all.find((x) => x.id === ticketId);
        if (rec) { rec.startedAt = null; ticketsStore.save(team.root, all); }
        reply(base.error);
        return null;
      }
      const r = await gitWorktree.createWorktree(team.root, branch, { base: staged || 'HEAD', targetPath });
      const rel = (r && r.ok) ? gitWorktree.relativizeWorktreePointers(team.root, r.path) : null;
      let all = [];
      let unread = null;
      try { all = ticketsStore.loadForSave(team.root); } catch (e) { unread = e.message; }
      const rec = all.find((x) => x.id === ticketId);
      const moved = unread || (!rec ? 'ticket gone'
        : rec.state !== 'open' ? `ticket is ${rec.state}`
          : rec.assignee !== assignee ? `ticket was reassigned to ${rec.assignee}` : null);
      if (!r || !r.ok || !rel || !rel.ok || moved) {
        if (r && r.ok) {
          const rm = await gitWorktree.removeWorktree(r.path, { repo: team.root, ...(r.base ? { deleteBranch: r.branch } : {}) })
            .catch(() => ({ ok: false }));
          log.info('worktree', `${rm && rm.ok ? 'removed' : 'ORPHANED'} ${r.path} after failed remote ticket tree`);
        }
        if (rec && !moved) { rec.startedAt = null; ticketsStore.save(team.root, all); }
        const why = (r && !r.ok && r.error) || (rel && rel.error) || moved || 'unknown';
        reply(`ticket ${ticketId}: worktree "${branch}" could not be created (${why}) — nothing sent${moved ? '' : `, ticket left assigned to "${rec.assignee}" and unstarted`}`);
        return null;
      }
      rec.worktree = { path: r.path, branch: r.branch, ...(r.baseSha ? { baseSha: r.baseSha } : {}), ...(base.branch ? { baseBranch: base.branch } : {}) };
      ticketsStore.save(team.root, all);
      if (fs.existsSync(path.join(team.root, 'package.json'))) {
        const e = this._linkWorktreeNodeModules(team.root, r.path);
        if (e) log.warn('worktree', `ticket ${ticketId}: ${e}`);
      }
      return all;
    },

    _taskAssign(session, team, intent, reply, ack = reply) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can assign a ticket`); return; }
      if (!intent.id) { reply('error: assign needs a ticket id — [agent:task assign <id> <role|name>]'); return; }
      if (!intent.who) { reply('error: assign needs an assignee — [agent:task assign <id> <role|name>]'); return; }
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      if (ticket.state !== 'open') { reply(`error: ticket ${intent.id} is ${ticket.state}, not open — cannot assign`); return; }
      const assignee = this._resolveAssignee(team, intent.who);
      if (!assignee) { reply(`error: ${this._assigneeMissText(team, intent.who)}`); return; }
      const prev = ticket.assignee;
      const prevRole = ticket.role || null;
      // Assign mints like _taskStart: a parked ticket released for an opted-in role must still get its own branch,
      // or the hand works in the shared checkout on a spec written for an isolated tree.
      const { mode: dispatchMode } = this._ticketDispatchMode(team, assignee);
      const oneShot = dispatchMode !== 'standing';
      const minted = oneShot ? this._mintTicketSeat(team, assignee, ticket) : null;
      // `taken` by the ticket's current assignee means it already has a seat, but a record outlives an archive or exit,
      // so liveness (`ownSeat`) decides between re-send and the stuck reply, not `taken` alone.
      const own = !!(minted && minted.taken && minted.name === prev);
      const ownSeat = (own && this._ticketAssigneeSeat(team, { assignee: prev }) === prev) ? prev : null;
      // Same gate as start, below the mint only because the re-send test needs `ownSeat`; still above every write and the reassign notice.
      // A ticket that owns a tree is a re-send too, even with no live seat: the seat holding it can be respawned.
      const noTaskDir = this._ticketTaskDirRefusal(team, ticket, 'assign',
        !!ownSeat || !!(ticket.worktree && ticket.worktree.path));
      if (noTaskDir) { log.info('intent', `task assign by ${session.name}: ${ticket.id} refused — no task dir`); reply(noTaskDir); return; }
      const heldBy = ticketStarted(ticket) && !(minted && minted.ok) ? this._ticketAssigneeSeat(team, ticket) : null;
      const reSend = !!heldBy && heldBy === (ownSeat || this._ticketAssigneeSeat(team, { assignee }));
      const noWorkRoot = this._ticketWorkRootRefusal(ticket, assignee, 'assign', reSend)
        || (minted && minted.ok ? this._ticketCwdRefusal(team, ticket, assignee, 'assign', dispatchMode, minted.branch) : null);
      if (noWorkRoot) { log.info('intent', `task assign by ${session.name}: ${ticket.id} refused — work folder: ${noWorkRoot.reason}`); reply(noWorkRoot.text); return; }
      // Both refusals run above the reassign notice and every field written below: past them a refusal says "nothing was changed" after the holder was told to stand down and lastActivityAt moved.
      // Occupancy keys off the ticket's tree, not the destination's role; the holder itself is exempt, being a re-send.
      if (ticket.worktree && ticket.worktree.path) {
        const dest = ownSeat || (minted && minted.ok ? minted.name : this._ticketAssigneeSeat(team, { assignee }));
        const holder = this._ticketTreeHolder(ticket.worktree.path);
        if (holder && holder !== dest) {
          log.info('intent', `task assign by ${session.name}: ${ticket.id} refused — tree held by ${holder}`);
          reply(`ticket ${ticket.id}: its worktree is held by ${holder}, which is still live — retire or delete that seat first, then re-assign. Nothing was changed.`);
          return;
        }
      }
      // Taken but not live: respawning would overwrite the record, since _spawnTicketSeat calls create() directly past the nameConflict front door, and split one name across two sidebar rows.
      // The pin stays untouched, because a role-assigned one misroutes this ticket's tree.
      if (own && !ownSeat) {
        log.info('intent', `task assign by ${session.name}: ${ticket.id} held — seat ${prev} exists but is not live`);
        reply(`ticket ${ticket.id} is still pinned to ${prev}, whose session exists but is archived or dead — nothing was delivered. `
          + `Unarchive it from the sidebar (its spec replays on resume), or Delete Session… to release the name and re-assign — `
          + this._ticketDeleteCost(ticket));
        return;
      }
      // Resolved above the notice below, which would otherwise tell the hand its ticket moved when it is only being re-sent.
      const reassigning = !own && prev != null && prev !== assignee;
      if (reassigning) {
        const oldSeat = this._ticketAssigneeSeat(team, { assignee: prev });
        if (oldSeat && oldSeat !== team.lead) {
          this._gatedDeliver(oldSeat, session.name, `[ticket ${ticket.id} reassigned] this ticket moved to ${assignee}`, false, `[ticket ${ticket.id} reassigned]`, null, { ticketMessage: true });
        }
      }
      ticket.assignee = assignee;
      ticket.lastActivityAt = Date.now();
      recordEvent(ticket, { at: ticket.lastActivityAt, kind: 'assign', by: session.name, to: assignee });
      if (!ownSeat && oneShot && minted.ok && !ticketStarted(ticket) && this._holdDispatch(session, team, tickets, ticket, ack)) return;
      this._armLoopWatch(team, ticket, 'assigned', assignee);
      ticket.nudgedAt = null;
      // Assign is the dispatch, so it unparks: a delivered ticket left parked is invisible to advance, replay and the badge.
      const wasParked = !!ticket.parked;
      if (ticket.parkedBy === 'cap') recordCapEnd(ticket, reassigning ? 'cap-drop' : 'cap-start', session.name, this._capClockNow());
      delete ticket.parked;
      delete ticket.parkedBy;
      delete ticket.parkedCap;
      delete ticket.undeliveredAt;
      // Recorded for the same reason start does: an unstamped assigned ticket is still `start`able and would mint a second seat onto this tree.
      // Not re-stamped when already set: a re-send must not restate when work first started.
      if (!ticketStarted(ticket)) ticket.startedAt = ticket.lastActivityAt;
      // Stay pinned to the live seat: un-pinning routes the spec and the WORK IN: line to whichever seat answers the role first, mid-work on another branch.
      if (ownSeat) {
        ticket.assignee = ownSeat;
        ticketsStore.save(team.root, tickets);
        const d2 = this._deliverTicketSpec(team, ticket, ticket.spec, session.name, true);
        this._recordUndeliveredDispatch(team, tickets, ticket, d2);
        this._reconcileTickets(team);
        this._broadcast('ipc-message', { type: 'task', from: session.name, to: ownSeat, body: `ticket ${ticket.id} re-sent` });
        log.info('intent', `task assign by ${session.name}: ${ticket.id} re-sent to its own seat ${ownSeat}`);
        const ownSuffix = this._ticketDeliverySuffix(d2, ownSeat, team, ticket);
        (ownSuffix ? reply : ack)(`ticket ${ticket.id} → ${ownSeat}${wasParked ? ' (unparked)' : ''} (its own seat, spec re-sent)${ownSuffix}`);
        return;
      }
      if (oneShot) {
        if (minted.ok) {
          ticket.role = assignee;
          ticket.assignee = minted.name;
          ticketsStore.save(team.root, tickets);
          this._spawnTicketSeat(session, team, ticket, assignee, minted, dispatchMode, !prev);
          this._reconcileTickets(team);
          log.info('intent', dispatchMode === 'spawn'
            ? `task assign by ${session.name}: ${ticket.id} → seat ${minted.name}, shared checkout`
            : `task assign by ${session.name}: ${ticket.id} → seat ${minted.name}, branch ${minted.branch}`);
          ack(dispatchMode === 'spawn'
            ? `ticket ${ticket.id} → spawning ${minted.name} in the shared checkout (no branch)`
            : `ticket ${ticket.id} → spawning ${minted.name} in a worktree on branch ${minted.branch}`);
          return;
        }
      }
      // A stale `role` is cleared on paths that do not re-pin, or the board keeps rendering a role the ticket is no longer assigned under;
      // the own-seat re-send and the mint keep a pin whose role is still the filed one.
      if (!this._repinTicketToSeat(team, ticket)) delete ticket.role;
      ticketsStore.save(team.root, tickets);
      const d = this._deliverTicketSpec(team, ticket, ticket.spec, session.name, true, false, false, null, !prev);
      this._recordUndeliveredDispatch(team, tickets, ticket, d);
      const suffix = this._ticketDeliverySuffix(d, assignee, team, ticket);
      this._reconcileTickets(team);
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: assignee, body: `ticket ${ticket.id} assigned` });
      log.info('intent', `task assign by ${session.name}: ${ticket.id} ${prev || '(backlog)'}${wasParked ? ' (parked)' : ''} → ${assignee}`);
      const unparked = wasParked ? ' (unparked)' : '';
      // Shows the role the ticket was filed under, not the seat: a seat-to-role arrow would report a move the lead never made.
      const prevShown = prevRole || prev;
      (suffix ? reply : ack)((reassigning ? `ticket ${ticket.id}: ${prevShown} → ${assignee}${unparked}${suffix}` : `ticket ${ticket.id} → ${assignee}${unparked}${suffix}`) + this._ownTicketLine(team, ticket, session.name));
    },

    _taskDone(session, team, intent, reply) {
      // Read above the id check so a command with no resolvable id still preserves the report.
      const report = String(intent.body == null ? '' : intent.body).trim();
      if (!intent.id) { reply(`error: done needs a ticket id — [agent:task done <id>] <report>${this._spillRejectedPayload(session, 'task done', report)}`); return; }
      if (!report) { reply('error: done needs a report — [agent:task done <id>] <what you did>'); return; }
      const tickets = team.lead === session.name ? this._loadBoardForId(team, intent.id) : ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}${this._spillRejectedPayload(session, 'task done', report)}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(`${foreign}${this._spillRejectedPayload(session, 'task done', report)}`); return; }
      // Re-entry closes a ticket already `done` and held at verify; it is not a reopen, which via `reject` would bump reworkRound
      // and record a rejection that never happened.
      const reentry = ticket.state === 'done' && ticket.loopStep === 'verify' && !!ticket.verifyHold;
      // Read before the re-stamp below deletes `verifyHold`, or the reply prints "undefined" for the check.
      const heldAt = (ticket.verifyHold && ticket.verifyHold.step) || null;
      const boxHeld = reentry && this._boxHeld(ticket);
      if (ticket.state !== 'open' && !reentry) {
        // Reachable only from a record the current arms do not produce (a legacy stamp): every class stamped today satisfies the re-entry gate,
        // which tests the stamp's presence, not its class.
        const held = ticket.verifyHold && ticket.verifyHold.step
          ? ` — it is held at "${ticket.verifyHold.step}". ${holdRecoveryText(ticket.verifyHold.recovery, intent.id)}`
          // The other done-at-verify state has no stamp; refusing it stays, since a second loop races a reviewer, but the text is hedged:
          // a process that dies mid-re-verify leaves the same shape, so it must not claim a check is running.
          : (ticket.state === 'done' && ticket.loopStep === 'verify'
            ? ' — it is at the verify step with no hold recorded, so its checks have not reported yet;'
              + " wait for the result (or the watchdog's stall alarm) rather than rejecting it; if the host restarted since, the loop resumes it at boot."
            : mergeHeldVerbs(ticket));
        reply(`error: ticket ${intent.id} is ${ticket.state}, not open${held}${this._spillRejectedPayload(session, 'task done', report)}`); return;
      }
      const myRole = matchSeatRole(team, session.name);
      // The degraded pin resolves through `_ticketAssigneeSeat` so a replacement seat can close what it inherited; its `!worktree` gate keeps a
      // worktree ticket's closing with its own seat, since `_writeTicketCost` counts commits on a branch a sibling never saw.
      const isAssignee = ticket.assignee != null
        && (ticket.assignee === session.name || ticket.assignee === myRole
          || this._ticketAssigneeSeat(team, ticket) === session.name);
      const isLead = team.lead === session.name;
      // Names the role the ticket was filed under, not the delivery-time pin: a seat name sends the reader chasing a seat instead of the role they filed against.
      if (!isAssignee && !isLead) { reply(`error: only ticket ${intent.id}'s assignee (${ticket.role || ticket.assignee || 'unassigned'}) or the team lead (${team.lead}) can close it${this._spillRejectedPayload(session, 'task done', report)}`); return; }
      const lead = team.lead;
      let delivery;
      if (!isLead) {
        const tag = `[ticket ${ticket.id} ${reentry ? 're-verifying' : 'done'}]`;
        const r = doneReportRides({ team, ticket, session, intent, reentry })
          ? this._deliverRide(lead, session.name, `${tag} ${report}`, { tag, ticket: ticket.id, kind: 'done' })
          : this._gatedDeliver(lead, session.name, `${tag} ${report}`, false, tag);
        delivery = r && r.ride ? 'ride' : 'wake';
        const kept = reentry ? `ticket stays held at "${heldAt}" (${holdRecoveryText(ticket.verifyHold && ticket.verifyHold.recovery, ticket.id, ticket.verifyHold && ticket.verifyHold.holdWhy).trim()})` : 'ticket kept open';
        // Spilled like every other rejecting return, and more needed here: this one tells the sender to wait on an unreachable lead, an interval that can outlive its context.
        if (r && r.error) { reply(`error: ${r.error} — report NOT delivered, ${kept}; re-fire [agent:task done ${ticket.id}] once ${lead} is reachable${this._spillRejectedPayload(session, 'task done', report)}`); return; }
      }
      ticket.state = 'done';
      // First close only: a re-entry must not overwrite closedAt or closedBy, which `_writeTicketCost` and the board read,
      // or a twice-held ticket reports a close after work the hand did before it.
      if (!reentry) {
        ticket.closedAt = Date.now();
        ticket.closedBy = session.name;
      }
      // Persisted as well as delivered, never instead: this is what survives both agents dying.
      ticket.report = report;
      ticket.reportedBy = session.name;
      const reportedAt = reentry ? Date.now() : ticket.closedAt;
      const roundNo = (Number(ticket.reviewRound) || 0) + 1;
      if (!reentry) recordEvent(ticket, { at: ticket.closedAt, kind: 'done', by: session.name, round: roundNo, delivery });
      if (!reentry) this._dropLoopWatch(team, ticket.id);
      if (!Array.isArray(ticket.rounds)) ticket.rounds = [];
      const lastRound = ticket.rounds[ticket.rounds.length - 1];
      if (lastRound && Number(lastRound.round) === roundNo && lastRound.verdict === null) {
        lastRound.report = report;
        lastRound.reportedBy = session.name;
        lastRound.reportedAt = reportedAt;
      } else {
        ticket.rounds.push({
          round: roundNo,
          report,
          reportedBy: session.name,
          reportedAt,
          verdict: null,
          mustFix: null,
          reviewedAt: null,
          verdictFile: null,
          diffFile: null,
          deltaFile: null,
          headSha: null,
        });
      }
      // On re-entry lastActivityAt is re-timed, not left at `closedAt`, which may be hours old: a hold outlasts TICKET_STALL_MS,
      // so the next sweep would alarm "stuck at verify" about a loop that started seconds ago.
      ticket.lastActivityAt = reentry ? Date.now() : ticket.closedAt;
      // loopStep is stamped in the same write that closes it:
      // a process dying between close and a later stamp would leave a done ticket nothing ever nudges.
      if (!reentry) this._adoptSeatBranch(team, ticket, session, myRole);
      const loopEligible = ticket.done === 'report' ? true : !!(ticket.worktree && ticket.worktree.branch && ticket.worktree.baseSha);
      if (boxHeld) this._releaseBoxHold(ticket, session.name, 'task-done');
      delete ticket.homeBypass;
      if (loopEligible) {
        if (ticket.runnerPid && ticket.runnerOwner === RUNNER_OWNER) this._reapRunner(ticket.id, ticket.runnerPid, ticket.runnerRunId, 'the ticket was reported done again');
        delete ticket.runnerPid;
        delete ticket.runnerOwner;
        delete ticket.runnerRunId;
        ticket.loopStep = 'verify';
        ticket.suiteProvenance = { verify: null, postMerge: null };
        delete ticket.verifyPhase;
        // verifyHold is cleared here, in the same write that re-stamps the step: TICKET_SUITE_TIMEOUT_MS (20m lock wait + 21m = 41m) outlasts TICKET_STALL_MS (30m),
        // so a stale hold beside loopStep 'verify' fires the wrong alarm and lets a second reviewer spawn in ordinary operation.
        delete ticket.verifyHold; delete ticket.boxHoldReason;
        // Opening an in-flight phase is a new stall episode, so it spends a fresh nudge here: after `done` nothing else clears nudgedAt
        // (`_touchTicketActivity` skips any ticket that is not `open`).
        ticket.nudgedAt = null;
      }
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      const doneSeat = reentry ? null : this._ticketAssigneeSeat(team, ticket);
      const adv = {};
      const next = doneSeat ? this._advanceSeat(team, doneSeat, ticket, adv) : null;
      const nextSuffix = next ? ` — next: ${next.id} delivered to ${doneSeat}${this._ticketDeliverySuffix(adv.d || {}, doneSeat, team, next)}` : '';
      // A re-entry closes nothing, so it says `re-verifying` rather than a second `done` on this channel.
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: lead, body: `ticket ${ticket.id} ${reentry ? 're-verifying' : 'done'}` });
      this._writeTicketCost(team, ticket);
      log.info('intent', `task done ${ticket.id} by ${session.name} → ${lead}${reentry ? ' (re-entry after a verify hold)' : ''}`);
      const skipped = loopEligible ? '' : ' — closed WITHOUT review: the ticket records no branch, so the loop had nothing to verify';
      if (reentry) {
        // prescribes-nothing: a receipt naming the check that held the ticket, to the seat that just cleared it, so no recovery
        // routes through `holdRecoveryText`; the step name must stay, a test pins it.
        reply(`ticket ${ticket.id} re-verifying (was held at "${heldAt}")` + skipped + nextSuffix);
      } else if (!loopEligible) {
        const facts = this._acceptSeatFacts(ticket);
        const closeOut = !next && !facts.branch && facts.ephemeralSeat && facts.seatName && facts.seatName !== lead && this.sessions.has(facts.seatName);
        const head = (isLead ? `ticket ${ticket.id} closed (done)` : `ticket ${ticket.id} closed (done) — report delivered to ${lead}`) + skipped;
        if (!closeOut) { reply(head + nextSuffix); return; }
        const failed = (e) => {
          const why = String((e && e.message) || e).split('\n')[0];
          log.warn('intent', `task done ${ticket.id}: closing out ${facts.seatName} failed: ${why}`);
          const line = `closing out ${facts.seatName} failed (${why}) — [agent:task accept ${ticket.id}] retries`;
          if (!isLead) this._gatedDeliver(lead, 'ticket-loop', `[ticket ${ticket.id}] ${line}`, false, `[ticket ${ticket.id} close-out failed]`);
          reply(`${head}; ${line}${nextSuffix}`);
        };
        return this._closeOutBranchless(team, ticket, tickets, { by: 'ticket-loop', note: '' }).then((r) => {
          if (r.archiveError) return failed(r.archiveError);
          reply(head + (r.archived ? `; ${facts.seatName} was a one-shot seat and was ARCHIVED` : '') + (r.held ? `; ${facts.seatName} was left in place because it holds ${r.held}` : '') + nextSuffix);
        }, failed).catch((e) => log.warn('intent', `task done ${ticket.id}: close-out reply failed: ${String((e && e.message) || e).split('\n')[0]}`));
      }
      if (loopEligible) this._runTicketLoop(team, ticket.id);
    },

    _adoptSeatBranch(team, ticket, session, myRole) {
      const had = ticket.worktree || null;
      if (had && had.branch && had.baseSha) return;
      if (this._ticketDispatchMode(team, ticket.role || myRole).mode !== 'worktree') return;
      const tree = gitWorktree.linkedTreeSync(team.root, session && session.cwd);
      if (!tree) return;
      const id = String(ticket.id);
      if (tree.branch !== id && !tree.branch.startsWith(`${id}-`)) return;
      if (had && had.branch && had.branch !== tree.branch) return;
      const baseBranch = (had && had.baseBranch) || ticket.staging || gitWorktree.currentBranchSync(team.root);
      const baseSha = gitWorktree.mergeBaseSync(team.root, baseBranch || 'HEAD', tree.branch);
      if (!baseSha) return;
      ticket.worktree = { path: tree.path, branch: tree.branch, baseSha, ...(baseBranch ? { baseBranch } : {}) };
      log.info('intent', `task done ${ticket.id}: adopted branch ${tree.branch} @ ${tree.path} from ${session.name}, whose ticket record named none`);
    },

    _liveReviewerSeat(team, t) {
      const round = (Number(t.reviewRound) || 0) + 1;
      const num = /^t?(\d+)$/.exec(String(t.id));
      const scoped = num ? `${team.name}-reviewer-${num[1]}-r${round}` : null;
      const live = scoped ? this.sessions.get(scoped) : null;
      return (live && live.agentType && !live._dead) ? scoped : null;
    },

    _reportAcceptUnlanded(t) {
      if (t.state !== 'done' || t.loopStep || t.acceptedAt || !this._reportTreeOf(t)) return false;
      const last = Array.isArray(t.rounds) ? t.rounds[t.rounds.length - 1] : null;
      if (!last || last.verdict !== 'ACCEPT' || Number(last.round) !== Number(t.reviewRound)) return false;
      const rec = t.assignee ? getPersistence().get(t.assignee) : null;
      return !rec || !!rec.archivedAt || !!rec.exitedAt || this.sessions.has(t.assignee);
    },

    _resumeOrphanedVerify(team) {
      if (!team || team.solo) return;
      if (!this._verifyLooped) this._verifyLooped = new Set();
      let tickets; try { tickets = ticketsStore.loadForSave(team.root); } catch (e) { log.error('ticket', `verify resume left to the next sweep: ${e.message}`); return; }
      const resume = [];
      const landing = [];
      let cleared = false;
      const own = this._ownRowFilter(team);
      for (const t of tickets) {
        if (!own(t) || (mergeIsWaiting(t) && t.mergeCandidate)) continue;
        const key = `${team.root}\0${t.id}`;
        if (t.state === 'done' && t.loopStep === 'review' && t.verifyPhase
          && !this._verifyLooped.has(key) && !this._liveReviewerSeat(team, t)) {
          delete t.verifyPhase;
          cleared = true;
          continue;
        }
        if (this._reportAcceptUnlanded(t) && !this._verifyLooped.has(key)) { landing.push(t.id); continue; }
        if (t.state !== 'done' || t.loopStep !== 'verify' || t.verifyHold) continue;
        if (this._verifyLooped.has(key)) continue;
        this._verifyLooped.add(key);
        if (this._liveReviewerSeat(team, t)) continue;
        t.lastActivityAt = Date.now();
        t.nudgedAt = null;
        delete t.runnerPid;
        delete t.runnerOwner;
        delete t.runnerRunId;
        resume.push(t.id);
      }
      if (!resume.length && !cleared && !landing.length) return;
      try { ticketsStore.save(team.root, tickets); } catch (e) { log.error('ticket', `verify resume: save failed: ${e.message}`); return; }
      for (const id of landing) {
        log.info('intent', `close-out of the accepted artifacts of ${id} resumed after a host restart`);
        this._landReportAccept(team, id);
      }
      for (const id of resume) {
        log.info('intent', `verify resumed for ${id} after a host restart`);
        this._runTicketLoop(team, id);
      }
    },

    async _runTicketLoop(team, ticketId) {
      if (!this._verifyLooped) this._verifyLooped = new Set();
      const loopKey = `${team.root}\0${ticketId}`;
      const run = {};
      this._verifyLooped.add(loopKey);
      if (!(this._verifyRuns instanceof Map)) this._verifyRuns = new Map();
      this._verifyRuns.set(loopKey, run);
      let held = false;
      let superseded = false;
      let retryKept = false;
      let ownPid = null;
      let ownRunId = null;
      let reviewFirst = false;
      const fail = (step, evidence, tried, recovery, event = null) => {
        held = true;
        this._stampVerifyPhase(team, ticketId, null);
        // `cls` is the one predicate for the stamp, the recovery text and the hand notice, and they must agree.
        // `reopened` is not a hold: the reject already succeeded, so a stamp would mark an open ticket.
        const cls = (String(step).startsWith('verify') && recovery !== 'reopened')
          ? (recovery || 'hand')
          : null;
        if (cls) {
          this._stampVerifyHold(team, ticketId, {
            step, at: Date.now(), evidence: String(evidence), recovery: cls,
          }, event);
        }
        this._escalateTicket(team, ticketId, step, evidence, tried,
          { keepHold: true, recovery: cls ? holdRecoveryText(cls, ticketId) : null, retry: cls === 'infra' });
        // Only the `hand` class reaches the seat: `spec` needs a lead-only verb and `infra` is not fixable by a commit.
        // Gate on `cls`, not the raw `recovery`, so a throw never notices a seat for a hold that was not stamped.
        if (cls === 'hand') this._notifyHandOfHold(team, ticketId, step, evidence);
      };
      let atStep = 'verify';
      const row = () => this._ticketRow(team, ticketId);
      try {
        const ticket = this._ticketRow(team, ticketId, { boardOnly: true });
        if (!ticket || ticket.loopStep !== 'verify') return;
        if (heldUnchanged(ticket)) { held = true; return; }
        const round = Number(ticket.reworkRound) || 0;
        const current = (t) => {
          const ok = verifyIsCurrent(t, round);
          if (!ok) superseded = true;
          return ok;
        };
        const heldAsUnchanged = (evidence) => {
          const t = row();
          const now = t && { ...evidence, specSha: specShaOf(t) };
          const was = unchangedSinceRework(t, now);
          if (!was) return false;
          held = true;
          this._holdUnchangedRework(team, t, was, now);
          return true;
        };
        if (ticket.done === 'report') {
          atStep = ARTIFACT_STEP;
          this._stampVerifyPhase(team, ticketId, { phase: 'artifact', since: Date.now() });
          if (this._reportTreeOf(ticket)) {
            const tree = await this._reportTreeState(team, ticket);
            if (!current(row())) return;
            if (!tree.ok) {
              fail(REPORT_TREE_STEP, tree.error, REPORT_TREE_TRIED, 'infra');
              return;
            }
            if (tree.found.length) {
              const evidence = this._reportTreeText(ticket, tree.found);
              if (ticket.treeReturn) {
                fail(REPORT_TREE_STEP, evidence, REPORT_TREE_TRIED, 'hand');
                return;
              }
              const rejected = this._rejectTicketFromLoop(team, ticketId,
                `\`done\` refused: ${evidence}\n\nNothing was removed, reset or stashed. Move what is worth keeping into the task folder, clear the tree yourself, and send \`done\` once more; a second one over an unclean tree goes to the lead.`,
                { cause: 'work tree not clean', treeReturn: { at: Date.now(), round } });
              if (!rejected.ok) fail(REPORT_TREE_STEP, `${evidence}\n\nIt could not be sent back: ${rejected.error}`, REPORT_TREE_TRIED, rejected.reopened ? 'reopened' : 'hand');
              return;
            }
          }
          const unusable = this._workRootUnusable();
          if (unusable) {
            fail(ARTIFACT_STEP, unusable.line, 'checked the seat work folder; nothing snapshotted, no reviewer spawned', 'infra');
            return;
          }
          const old = this._oldSeatFiles(team, ticket);
          const mark = old && old.count !== 0 ? this._folderMark(ticket, old) : null;
          if (mark) {
            fail(ARTIFACT_STEP, oldFolderText(old), 'listed the folder seats used before; nothing snapshotted, no reviewer spawned', 'hand', mark);
            return;
          }
          const snap = this._snapshotArtifacts(team, ticket, { write: true });
          if (!snap.ok) {
            fail(ARTIFACT_STEP, snap.error, snap.tried, snap.recovery);
            return;
          }
          if (!current(row())) return;
          this._stampRoundEvidence(team, ticketId, snap.round, snap.evidence);
          if (heldAsUnchanged(snap.evidence)) return;
          this._stampVerifyPhase(team, ticketId, { phase: 'reviewer', since: Date.now() });
          this._setLoopStep(team, ticketId, 'review');
          atStep = 'review';
          if (this._spawnTicketReview(team, ticketId, null, null, { round }) === ARTIFACT_STEP) held = true;
          return;
        }
        reviewFirst = reviewsBeforeSuite(team) && !ticket.staging;
        this._stampSuiteAfterAccept(team, ticketId, reviewFirst);
        const wt = ticket.worktree || {};
        const branch = wt.branch;
        const baseSha = wt.baseSha;

        const commits = await gitWorktree.commitsOnBranch(team.root, branch, baseSha)
          .catch((e) => ({ ok: false, count: null, error: e.message }));
        if (!commits.ok) {
          fail('verify: commits-on-branch', `git could not count commits on ${branch} since ${baseSha}: ${commits.error}`,
            `ran commitsOnBranch(${branch}, ${baseSha})`, 'infra');
          return;
        }
        if (commits.count === 0) {
          fail('verify: commits-on-branch', `branch ${branch} has 0 commits beyond ${baseSha} — the ticket was closed with nothing committed`,
            `ran commitsOnBranch(${branch}, ${baseSha}); no reviewer spawned`, 'hand');
          return;
        }

        const anc = await gitWorktree.isMerged(team.root, baseSha, branch)
          .catch((e) => ({ ok: false, error: e.message }));
        if (!anc.ok) {
          fail('verify: base-is-ancestor', `git could not confirm ${baseSha} is an ancestor of ${branch}: ${anc.error}`,
            `ran isMerged(${baseSha}, ${branch})`, 'infra');
          return;
        }
        if (!anc.merged) {
          fail('verify: base-is-ancestor', `${baseSha} is NOT an ancestor of ${branch} — the branch was rebased or reset, so it is no longer the tree the spec was written against; or the trunk moved while the ticket started, so the recorded base is wrong, and merging the trunk into the branch and closing again clears it`,
            `ran isMerged(${baseSha}, ${branch}); no reviewer spawned`, 'hand');
          return;
        }

        const target = await gitWorktree.mergeTargetFor(this._teamNow(team).team, ticket).catch(() => null);
        const stagingMoved = () => fail(`verify: ${STAGING_MISMATCH}`, rowRefusedText(ticketId, STAGING_MISMATCH), 'compared the row with team.json and the trunk; no reviewer, nothing merged', 'infra');
        if (!target && ticket.staging) { stagingMoved(); return; }
        if (!target) {
          fail('verify: merge-check', `could not resolve the merge target branch for ${team.name}`,
            'ran mergeTargetFor; no suite, no reviewer', 'infra');
          return;
        }
        const returned = ticket.sentBackBy === SENT_BACK_BY_CONFLICT && ticket.conflictReturn && ticket.conflictReturn.where === 'merge' ? ticket.conflictReturn : null;
        if (returned) {
          const lost = [];
          for (const [what, sha] of [['the target commit', returned.target], ['the accepted tip', returned.tip]]) {
            const has = sha ? await gitWorktree.isMerged(team.root, sha, branch).catch((e) => ({ ok: false, error: e.message })) : { ok: false, error: 'not recorded' };
            if (!has.ok || !has.merged) lost.push(`${what} ${sha || '(unrecorded)'}${has.ok ? '' : ` (${has.error})`}`);
          }
          if (!current(row())) return;
          if (lost.length) {
            fail('verify: conflict-return', `this round was opened by the loop's conflict return, which asked for a merge of ${returned.target} on top of the accepted tip ${returned.tip}; `
              + `${branch} does not contain ${lost.join(' or ')} — the branch was rebased, reset or rewritten instead of merged`,
              `ran isMerged(${sha12(returned.target)}, ${branch}) and isMerged(${sha12(returned.tip)}, ${branch}); no suite, no reviewer`, 'hand');
            return;
          }
        }
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} verify: merge check against ${target}` });
        const targetSha = await gitWorktree.revParse(team.root, target).catch(() => null);
        const mc = await gitWorktree.mergeCheck(team.root, targetSha || target, branch, { unionPaths: team.unionPaths || [] })
          .catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
        if (!current(row())) return;
        if (!mc.ok) {
          fail('verify: merge-check', `git merge-tree --write-tree --name-only ${target} ${branch} failed: ${mc.error}`,
            'ran mergeCheck(target, branch); no suite, no reviewer', 'infra');
          return;
        }
        if (!mc.clean) {
          const paths = mc.conflicted.join(', ');
          const branchTip = await gitWorktree.revParse(team.root, branch).catch(() => null);
          const decision = await this._conflictReturnDecision(team, this._loadTicket(team, ticketId) || ticket, { where: 'verify', targetSha, branchTip });
          if (!current(row())) return;
          if (!decision.back && decision.why !== 'promotion') {
            const evidence = `${branch} does not merge cleanly into ${target} at ${targetSha || 'its tip'} — conflicting: ${quotedPaths(mc.conflicted)}.\n`
              + `${this._conflictEscalationLines(decision).join('\n') || `Not returned to the hand by itself (${defuseSenderLines(String(decision.why))}).`}`;
            const prior = ticket.conflictHeld;
            if (prior && prior.target === (targetSha || null) && prior.tip === (branchTip || null)) {
              held = true;
              this._stampVerifyPhase(team, ticketId, null);
              this._stampVerifyHold(team, ticketId, { step: 'verify: merge-check', at: Date.now(), evidence, recovery: 'lead' });
              this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} verify: same merge conflict as the hold escalated at ${isoTime(prior.at)} — held again, not escalated twice` });
              log.info('ticket', `ticket ${ticketId} verify: the conflict of ${sha12(branchTip)} against ${sha12(targetSha)} holds it again; its escalation at ${isoTime(prior.at)} stands`);
              if (this._hasParkedRide(team.lead, ticketId, 'done')) {
                try { this._flushDueRides(this.sessions.get(team.lead), Date.now(), { early: true, ticket: ticketId }); } catch (e) { log.error('ticket', `ride flush for ${team.lead} failed: ${e.message}`); }
              }
              return;
            }
            fail('verify: merge-check', evidence, 'ran mergeCheck(target, branch); no suite, no reviewer, no reject', 'lead');
            this._stampConflictHeld(team, ticketId, { target: targetSha || null, tip: branchTip || null, at: Date.now() });
            return;
          }
          this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} verify: merge conflict — rejected` });
          const rejected = this._rejectTicketFromLoop(team, ticketId,
            `your branch does not merge cleanly into ${target} at ${targetSha || 'its tip'} — conflicting: ${defuseSenderLines(paths)}\n\n`
            + `Rebase onto ${target} (or merge it in), resolve, run the suite, and close it again. `
            + 'No suite ran and no reviewer was spawned: a review of a branch that cannot merge is wasted.',
            { cause: 'merge conflict', stop: { what: `${branch} does not merge cleanly into ${target} at ${targetSha || 'its tip'}`, evidence: `CONFLICTING: ${defuseSenderLines(paths)}` }, conflictReturn: decision.mark });
          if (!rejected.ok) {
            fail('verify: merge-check', `${branch} does not merge cleanly into ${target} (conflicting: ${paths}) and the rework could not be sent back: ${rejected.error}`,
              'ran mergeCheck(target, branch); no suite, no reviewer', rejected.reopened ? 'reopened' : 'hand');
          }
          return;
        }

        const treeRefused = (s) => fail(`verify: ${s.refused}`, s.error, 'read `git worktree list` in the team root and the other rows of the board; nothing was linked, submitted or run in the folder, no reviewer spawned', 'infra');
        if (wt.path) {
          const treeKey = await this._ticketTreeRefusal(team, ticket);
          if (!current(row())) return;
          if (treeKey) { treeRefused({ refused: treeKey, error: rowRefusedText(ticketId, treeKey) }); return; }
        }

        // Resolve the destination before computing the diff: the check is a string match, the diff a git subprocess over the branch.
        // Missing and refused task dirs stay separate arms: one spec-formatting sentence for both is false for the refused path.
        const dest = this._hostTicketDir(team, ticket);
        if (!dest.ok) {
          // Name the defect only: the route belongs to the `spec` recovery arm, and a second route contradicts it.
          const fix = ticket.taskDir
            ? `The path is named but escapes the projects root.`
            : `Its spec names no \`tasks/…\` path on any line.`;
          fail('verify: task-dir', `ticket ${ticket.id} has no usable task dir to write the review diff into (taskDir: ${ticket.taskDir || 'none'}): ${dest.error}. ${fix}`,
            'checked the task dir BEFORE computing a diff; no diff computed, no reviewer spawned', 'spec');
          return;
        }

        // The failure messages below quote `gitWorktree.diffText`'s argv; change them with its flags.
        const reviewBase = await this._reviewBase(team, baseSha, target, branch);
        const diff = await gitWorktree.diffText(team.root, reviewBase, branch)
          .catch((e) => ({ ok: false, text: null, error: e.message }));
        if (!diff.ok) {
          fail('verify: diff', `git diff --text --no-ext-diff --ignore-submodules=none --submodule=short -U20 ${reviewBase}..${branch} failed: ${diff.error}`,
            `ran diffText(${reviewBase}, ${branch})`, 'infra');
          return;
        }
        const omitted = Array.isArray(diff.omitted) ? diff.omitted : [];
        if ((!diff.text || !diff.text.trim()) && !omitted.length) {
          fail('verify: diff', `git diff --text --no-ext-diff --ignore-submodules=none --submodule=short -U20 ${reviewBase}..${branch} is empty despite ${commits.count} commit(s) on the branch — there is nothing to review`,
            `ran commitsOnBranch (${commits.count}) then diffText, both succeeded`, 'hand');
          return;
        }

        const written = this._writeTicketDiff(team, ticket, diff.text, diff.headSha, reviewBase);
        if (!written.ok) {
          fail('verify: diff', `the diff could not be written for the reviewer to read: ${written.error}`,
            `ran diffText (${diff.text.length} bytes) then tried to write ${written.path || 'the task dir'}`, 'infra');
          return;
        }
        const delta = await this._writeTicketDelta(team, ticket, written.round, written.prevHeadSha, diff.headSha || branch);

        atStep = 'verify: suite';
        this._stampSuiteRemeasured(team, ticketId, null);
        this._stampSuiteSlow(team, ticketId, null);
        const runIds = new Map();
        const runOpts = { onSpawn: (pid, runId) => { ownPid = pid; ownRunId = runId; runIds.set(pid, runId); this._stampRunnerPid(team, ticketId, pid, null, runId); } };
        const reap = (s, why) => this._reapRunner(ticketId, s.runnerPid, runIds.get(s.runnerPid), why);
        const toReview = (body) => {
          if (heldAsUnchanged({ headSha: diff.headSha, reviewBase })) return;
          this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body });
          this._stampVerifyPhase(team, ticketId, { phase: 'reviewer', since: Date.now() });
          this._setLoopStep(team, ticketId, 'review');
          atStep = 'review';
          if (this._spawnTicketReview(team, ticketId, written.path, delta.path, { omitted, reviewBase, target, round }) === HEAD_MOVED_STEP) held = true;
        };
        if (reviewFirst) {
          if (!current(row())) return;
          toReview(`ticket ${ticketId}: review diff written — spawning reviewer; the full suite runs after an ACCEPT, on the would-be merge`);
          return;
        }
        const toMerge = (body, headSha) => {
          const landedOn = this._landUnreviewedAccept(team, ticketId, headSha);
          if (!landedOn || landedOn.refused) {
            if (!current(row())) return;
            if (landedOn) { stagingMoved(); return; }
            fail('verify: accept', `the unreviewed ACCEPT of staging ticket ${ticketId} could not be recorded: its board could not be read or written`,
              'verify passed; no reviewer was spawned and nothing was merged', 'infra');
            return;
          }
          this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body });
          this._queueAutoMerge(team, ticketId, landedOn, UNREVIEWED_VERDICT);
        };
        const unreviewedTail = ticket.staging ? ` — staging ticket, no review; merging into ${ticket.staging}` : '';
        let own = null;
        if (ticket.staging) {
          let sel;
          try {
            sel = deps.selectOwnTests({
              tree: wt.path,
              roots: hostTestRoots(Array.isArray(team.testRoots) ? JSON.stringify(team.testRoots) : ''),
              base: ticket.staging,
            });
          } catch (e) {
            sel = { ok: false, reason: 'threw', message: e && e.message ? e.message : String(e) };
          }
          const files = sel && sel.ok && Array.isArray(sel.files) ? sel.files : [];
          own = { base: (sel && sel.base) || null, files: files.length, counts: (sel && sel.ok && sel.counts) || null };
          if (!sel || (!sel.ok && sel.reason !== 'nothing-touched')) {
            this._stampOwnVerify(team, ticketId, { ...own, ran: false, at: Date.now() });
            fail('verify: suite', `the own-scope tests of ${branch} could not be selected against the staging branch ${ticket.staging}: ${(sel && sel.message) || 'the selector returned nothing'}`,
              `ran selectOwnTests(base ${ticket.staging}) in ${wt.path}; no suite, no reviewer`, 'infra');
            return;
          }
          if (!files.length) {
            this._stampOwnVerify(team, ticketId, { ...own, ran: false, at: Date.now() });
            this._stampSuiteProvenance(team, ticketId, 'verify', null);
            toMerge(`ticket ${ticketId} verify: no tests selected for this branch, nothing ran${unreviewedTail}`, diff.headSha);
            return;
          }
          runOpts.files = files;
          runOpts.locked = !!sel.locked;
        }
        this._stampVerifyPhase(team, ticketId, { phase: 'suite', since: Date.now(), run: 1 });
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} verify: suite running on ${branch}` });
        let suite = await this._runTicketSuite(team, ticket, null, runOpts);
        if (own) this._stampOwnVerify(team, ticketId, { ...own, ran: !suite.deferred && !suite.held && !suite.cancelled && !suite.refused, at: Date.now() });
        if (suite.cancelled) { superseded = true; return; }
        let still = row();
        if (!current(still)) { reap(suite, 'the ticket moved on during the verify run'); return; }
        if (suite.refused) { treeRefused(suite); return; }
        if (suite.deferred) { this._deferVerifyForHold(team, ticketId); return; }
        if (suite.held) {
          held = true;
          this._stampSuiteProvenance(team, ticketId, 'verify', suite);
          this._stampVerifyPhase(team, ticketId, null);
          this._stampVerifyHold(team, ticketId, {
            step: BOX_HOLD_STEP, at: Date.now(), evidence: `${suite.fallback}: ${suite.fallbackWhy || 'no reason given'}`,
            recovery: 'box', code: suite.fallbackCode || null, class: suite.fallbackClass || null, ...(suite.holdWhy ? { holdWhy: suite.holdWhy } : {}),
          });
          retryKept = true;
          const retry = this._boxRetryAfterHold(team, ticketId, suite);
          if (retry.outcome === 'exhausted') this._notifyBoxRetryExhausted(team, ticketId, { fallback: suite.fallback, ...retry });
          else if (retry.outcome !== 'quiet') this._notifyBoxHold(team, ticketId, suite, retry.outcome === 'scheduled');
          return;
        }
        let firstRed = null;
        let remeasureError = null;
        let boxStands = null;
        let slowOwned = [];
        if (suite.ran && !suite.slowOnly && !suite.green && !suite.bypass) {
          log.info('ticket', `ticket ${ticketId}: verify suite red (${suite.summary}) — re-measuring once`);
          this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: [`ticket ${ticketId} verify: suite red (${suite.summary})${this._suiteWhere(suite)} — re-measuring`, envDroppedLine(suite.envDropped)].filter(Boolean).join('\n') });
          this._stampVerifyPhase(team, ticketId, { phase: 'suite', since: Date.now(), run: 2 });
          const again = await this._runTicketSuite(team, ticket, null, { ...runOpts, remeasure: true, firstRedByBox: suite.decidedBy === 'box' });
          if (again.cancelled) { superseded = true; return; }
          still = row();
          if (!current(still)) { reap(again, 'the ticket moved on during the re-measure'); return; }
          if (again.refused) { treeRefused(again); return; }
          if (again.deferred) { this._deferVerifyForHold(team, ticketId); return; }
          if (suite.decidedBy === 'box' && again.decidedBy !== 'box' && !again.bypass) {
            reap(again, 'the first box result stands over the re-measure');
            if (!again.ran) remeasureError = again.error;
            const reason = (FALLBACK_CODES[again.fallbackCode] || {}).reason || again.fallback || 'no box result';
            boxStands = `re-measure did not decide on the box (${reason}); the first box result stands`
              + (again.ran && again.green ? ' — home run was green and was not used' : '');
            this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} verify: ${boxStands}` });
          } else if (again.ran) {
            firstRed = suite;
            suite = again;
            if (again.green || again.slowOnly) this._stampSuiteRemeasured(team, ticketId, firstRed);
          } else {
            reap(again, 'the re-measure did not run');
            remeasureError = again.error;
          }
        }
        this._stampSuiteProvenance(team, ticketId, 'verify', suite);
        if (suite.ran && suite.slowOnly) {
          slowOwned = await this._slowTestsOwned(team, still, suite.slow);
          still = row();
          if (!current(still)) { reap(suite, 'the ticket moved on during the slow-test check'); return; }
          if (!slowOwned.length) this._stampSuiteSlow(team, ticketId, suite.slow);
        }
        if (!suite.ran) {
          reap(suite, 'the suite could not be run');
          fail('verify: suite', `the test suite could not be run on ${branch}: ${suite.error}`,
            `ran the suite in ${suite.cwd || 'the ticket worktree'}; no reviewer spawned`
            + (envDroppedLine(suite.envDropped) ? `\n${envDroppedLine(suite.envDropped)}` : ''), 'infra');
          return;
        }
        const slowPass = suite.slowOnly && !slowOwned.length;
        if (!suite.green && !slowPass) {
          // Wrapped in try/catch because `.catch()` misses a synchronous throw, which would escalate a red suite instead of rejecting it.
          let kept;
          try {
            kept = await this._writeTicketSuiteFailure(team, still, suite);
          } catch (e) {
            kept = { ok: false, path: null, error: `the preservation threw: ${e && e.message ? e.message : String(e)}` };
            // Logged and swallowed, never rethrown: the lead never sees this text, so a systemic break shows only in the log.
            log.error('ticket', `ticket ${ticketId}: the failing suite output could not be preserved — ${kept.error}`);
          }
          const fresh = row();
          if (!current(fresh)) return;
          const evidence = kept.ok
            ? `FULL OUTPUT (assertion text, diff and stack): ${kept.path}\n`
              + 'Read it instead of re-running the suite.'
            : `The failing output could not be preserved (${kept.error}), so the names above are all there is.`;
          const names = (s) => defuseSenderLines(s.failing || '(the runner reported no test names)');
          const failingLines = firstRed
            ? `FAILING (run 2): ${names(suite)}\n`
              + `FAILING (run 1): ${names(firstRed)}\n\n`
              + 'Both runs were red. Same names both times means the failure is real; different names '
              + 'means the box was starved and you should say so in your report rather than hunt.'
            : `FAILING: ${names(suite)}`;
          const remeasureLine = remeasureError
            ? `\n\nA re-measure was attempted and could not run: ${defuseSenderLines(remeasureError)}`
            : '';
          const standsLine = boxStands ? `\n\nThe ${boxStands}.` : '';
          const rejected = slowOwned.length
            ? this._rejectTicketFromLoop(team, ticketId,
              `the suite's slow gate tripped on your branch — ${defuseSenderLines(suite.summary)}, 0 failing\n\n`
              + `SLOW GATE: ${defuseSenderLines(slowOwned.join('; '))}\n\n`
              + `${SLOW_GATE_FIX} `
              + 'No reviewer was spawned: the suite is the gate.',
              { stop: { what: `the suite's slow gate tripped on ${branch} — ${defuseSenderLines(suite.summary)}, 0 failing`, evidence: `SLOW GATE: ${defuseSenderLines(slowOwned.join('; '))}` } })
            : this._rejectTicketFromLoop(team, ticketId,
              `${own ? 'the branch\'s own tests FAIL' : 'the test suite FAILS'} on your branch — ${defuseSenderLines(suite.summary)}\n\n`
              + `${failingLines}${remeasureLine}${standsLine}\n\n`
              + `${evidence}\n\n`
              + 'Fix these and close the ticket again. No reviewer was spawned: a review of a '
              + 'red branch is wasted, and the suite is the gate.',
              { stop: { what: `the full suite FAILS on ${branch} — ${defuseSenderLines(suite.summary)}`, evidence: `${failingLines}${remeasureLine}${standsLine}\n\n${evidence}` } });
          if (!rejected.ok) {
            fail('verify: suite', slowOwned.length
              ? `the suite's slow gate tripped on ${branch} (${suite.summary}, 0 failing) over ${slowOwned.join('; ')} and the rework could not be sent back: ${rejected.error}`
              : `the suite fails on ${branch} (${suite.summary}) and the rework could not be sent back: ${rejected.error}`,
              `ran the suite (exit ${suite.code}); no reviewer spawned; failing: ${suite.failing || 'unnamed'}`
              + `${kept.ok ? ` Full output preserved at ${kept.path}.` : ` The failing output could not be preserved (${kept.error}).`}`
              + (envDroppedLine(suite.envDropped) ? `\n${envDroppedLine(suite.envDropped)}` : ''), rejected.reopened ? 'reopened' : 'hand');
          }
          return;
        }

        const green = own ? `own-scope suite green (${suite.summary}; ${own.counts})` : `suite green (${suite.summary})`;
        const verified = (tail) => [`ticket ${ticketId} verify: ${green}${this._suiteWhere(suite)}${tail}`, this._suiteLateRed(suite), envDroppedLine(suite.envDropped)].filter(Boolean).join('\n');
        const ran = firstRed || suite;
        if (own) toMerge(verified(unreviewedTail), (ran.head && ran.head.ok && ran.head.branch === branch && ran.head.head) || diff.headSha);
        else toReview(verified(' — spawning reviewer'));
      } catch (e) {
        if (e && e.boardUnread) {
          superseded = true;
          this._reapRunner(ticketId, ownPid, ownRunId, 'the board could not be read after the verify run');
          if (this._verifyRuns.get(loopKey) === run) this._verifyLooped.delete(loopKey);
          log.warn('ticket', `ticket ${ticketId}: ${atStep} left to the next sweep, ${boardUnreadText(e)}`);
          return;
        }
        fail(atStep, `the loop threw: ${e && e.message ? e.message : String(e)}`,
          atStep === 'review' ? `${reviewFirst ? 'the review diff was written, and no suite has run on the branch' : 'verify passed and the diff was written'}; the throw came at or after the review spawn` : 'no reviewer spawned', 'infra');
      } finally {
        if (this._verifyRuns.get(loopKey) === run) this._verifyRuns.delete(loopKey);
        if (!held && !superseded) this._stampVerifyHold(team, ticketId, null);
        if (!retryKept && !superseded) this._stampBoxRetry(team, ticketId, null);
        if (ownPid) this._stampRunnerPid(team, ticketId, null, ownPid);
      }
    },

    // The link stays in place: recreating it per run would race a concurrent read of it.
    _linkWorktreeNodeModules(rootDir, treeDir) {
      const link = path.join(treeDir, 'node_modules');
      // Existence is lstat and validity is existsSync, which follows the link: a dangling link would otherwise be
      // reported as a link that could not be made.
      const entry = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
      if (!entry(link)) {
        const src = path.join(rootDir, 'node_modules');
        if (!fs.existsSync(src)) {
          let manifest = null;
          try { manifest = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'); } catch { return null; }
          let declares = true;
          try {
            const pkg = JSON.parse(manifest);
            const any = (d) => !!d && typeof d === 'object' && Object.keys(d).length > 0;
            declares = any(pkg && pkg.dependencies) || any(pkg && pkg.devDependencies);
          } catch { declares = true; }
          if (!declares) return null;
          return `neither ${link} nor ${src} exists — the suite cannot resolve its dependencies`;
        }
        const inRoot = !path.relative(rootDir, treeDir).startsWith('..');
        try { fs.symlinkSync(inRoot ? path.relative(treeDir, src) : src, link); } catch (e) {
          if (!entry(link)) {   // a concurrent run winning the race is fine
            return `could not link node_modules into the worktree: ${e.message}`;
          }
        }
      } else if (!fs.existsSync(link)) {
        return `${link} exists but does not resolve — a dangling link, most likely to a `
          + `${path.join(rootDir, 'node_modules')} that was removed or is being reinstalled`;
      }
      return null;
    },

    _linkSetupPaths(team, treeDir) {
      const setup = team && team.testRunner && team.testRunner.setup;
      const paths = [...new Set([team && team.linkPaths, setup && setup.paths].flatMap((l) => (Array.isArray(l) ? l : [])))];
      if (!paths.length) return [];
      const entry = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
      const warns = [];
      let treeReal;
      try { treeReal = fs.realpathSync(treeDir); } catch (e) { return [`setup paths not linked: ${e.message}`]; }
      const inside = (p) => p === treeReal || p.startsWith(treeReal + path.sep);
      const inRoot = !path.relative(team.root, treeDir).startsWith('..');
      const exclude = path.join(team.root, '.git', 'info', 'exclude');
      const excludeLink = (norm) => {
        const pattern = `/${norm.split(path.sep).join('/')}`;
        try {
          if (!fs.statSync(path.join(team.root, '.git')).isDirectory()) {
            warns.push(`could not add ${pattern} to the info/exclude of ${team.root}: its .git is not a directory`);
            return;
          }
          const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
          if (cur.split(/\r?\n/).includes(pattern)) return;
          fs.mkdirSync(path.dirname(exclude), { recursive: true });
          fs.appendFileSync(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}${pattern}\n`);
        } catch (e) { warns.push(`could not add ${pattern} to ${exclude}: ${e.message}`); }
      };
      for (const rel of paths) {
        if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
          warns.push(`setup path ${JSON.stringify(rel)} refused: not a relative path inside the tree`);
          continue;
        }
        const norm = path.normalize(rel);
        if (norm === 'node_modules' || norm === '.') continue;
        const link = path.join(treeDir, norm);
        const have = entry(link);
        if (have) { if (have.isSymbolicLink()) excludeLink(norm); continue; }
        const src = path.join(team.root, norm);
        if (!fs.existsSync(src)) { warns.push(`setup path ${rel} not linked: ${src} does not exist — install it in the team root`); continue; }
        let parent = treeDir;
        let refused = null;
        for (const seg of path.dirname(norm).split(path.sep).filter((s) => s && s !== '.')) {
          parent = path.join(parent, seg);
          if (entry(parent)) {
            let real = null;
            try { real = fs.realpathSync(parent); } catch { real = null; }
            if (!real || !inside(real)) { refused = `${parent} resolves outside the tree`; break; }
          } else {
            try { fs.mkdirSync(parent); } catch (e) { refused = e.message; break; }
          }
        }
        if (refused) { warns.push(`setup path ${rel} refused: ${refused}`); continue; }
        try { fs.symlinkSync(inRoot ? path.relative(path.dirname(link), src) : src, link); } catch (e) {
          if (!entry(link)) warns.push(`could not link setup path ${rel} into the tree: ${e.message}`);
        }
        if (entry(link)) excludeLink(norm);
      }
      return warns;
    },

    _shadowBox(team) {
      const cur = teamBox.readBox(team.dir || path.join(teamsDir, team.name));
      if (cur.definition == null) return true;
      const rev = cur.meta && Number.isInteger(cur.meta.rev) ? cur.meta.rev : 1;
      return { definitionHash: teamBox.boxFingerprint(cur.definition), rev, definition: cur.definition };
    },

    async _shadowSubmit(team, ticket, cwd, opts, tested = null) {
      const tr = team && team.testRunner;
      if (!tr || !tr.peer || tr.gate !== 'shadow') return null;
      const kind = opts && opts.merge ? 'post-merge' : 'verify';
      try {
        const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
        if (!client || typeof client.shadow !== 'function') throw new Error('no suite client on this node');
        if (deps.hostHold && deps.hostHold.active()) {
          log.info('ticket', `ticket ${ticket.id}: ${kind} shadow run skipped — a restart is waiting on this host`);
          if (typeof client.shadowSkip === 'function') client.shadowSkip({ team: team.name, kind, ticket: String(ticket.id), runner: tr.peer, skipped: 'host-hold', wire: tr.wire === 'pull' ? 'pull' : WIRE_PUSH });
          return null;
        }
        const box = tr.box === true ? this._shadowBox(team) : false;
        const pooled = this._runnerMembers(tr).length > 1;
        const picked = pooled || tr.arch ? await this._pickPool(tr, box, [], { team }) : null;
        if (picked && picked.fallback) {
          log.warn('ticket', `ticket ${ticket.id}: ${kind} shadow run skipped — ${FALLBACK_CODES[picked.fallback].reason} ${picked.arch}`);
          if (typeof client.shadowSkip === 'function') client.shadowSkip({ team: team.name, kind, ticket: String(ticket.id), runner: tr.peer, skipped: picked.fallback, wire: tr.wire === 'pull' ? 'pull' : WIRE_PUSH });
          return null;
        }
        if (picked && picked.probing) {
          log.warn('ticket', `ticket ${ticket.id}: ${kind} shadow run skipped — box architecture of ${picked.probing.join(', ')} not known yet`);
          if (typeof client.shadowSkip === 'function') client.shadowSkip({ team: team.name, kind, ticket: String(ticket.id), runner: tr.peer, skipped: 'probing', wire: tr.wire === 'pull' ? 'pull' : WIRE_PUSH });
          return null;
        }
        const chosen = picked && picked.chosen;
        const member = chosen || (picked && picked.lead) || this._runnerMembers(tr)[0];
        let via;
        if (member.wire === 'pull') {
          const desk = this._runnerDesk();
          if (!desk || !desk.attached(member.peer)) {
            log.warn('ticket', `ticket ${ticket.id}: ${kind} shadow run skipped — runner ${member.peer} dials in and is not attached`);
            if (typeof client.shadowSkip === 'function') client.shadowSkip({ team: team.name, kind, ticket: String(ticket.id), runner: member.peer, skipped: 'detached' });
            return null;
          }
          via = { peer: member.peer, wire: 'pull' };
        } else {
          const peer = this._runnerPeerStatus(member.peer);
          if (!peer) throw new Error(`runner ${member.peer} is not a known peer`);
          via = { peer: peer.id };
        }
        return await client.shadow({
          ...via, name: member.peer, tree: cwd, kind, team: team.name, ticket: String(ticket.id),
          setup: tr.setup || null, env: { ...phaseEnv(tr, kind), ...mergeRunEnv(tested) }, route: 'gate:shadow', shadow: true, box, ...(tr.shares ? { shares: tr.shares } : {}), ...(tr.exclusive === true ? { exclusive: true } : {}),
          ...(tr.arch ? { arch: tr.arch } : {}),
          queueBudgetMs: TICKET_SUITE_LOCK_WAIT_MS + this._runnerQueueExtra(tr), budgetMs: TICKET_SUITE_TIMEOUT + this._runnerRunExtra(tr) + this._runnerQueueExtra(tr), ...this._runnerTimeout(tr),
          ...(pooled ? { pool: true } : {}),
          ...(picked && picked.runId ? { runId: picked.runId } : {}), ...(picked ? { pick: picked.pick } : {}),
          ...(chosen ? { repick: this._runnerRepick(tr, box) } : {}),
          reroute: this._runnerReroute(tr, box),
          ...(pooled && kind === 'verify' ? { requeue: this._runnerMove(tr, box) } : {}),
        });
      } catch (e) {
        log.warn('ticket', `ticket ${ticket.id}: ${kind} shadow run not submitted — ${e && e.message ? e.message : e}`);
        return null;
      }
    },

    async _boxDecide(team, ticket, cwd, opts, tested = null) {
      const tr = team.testRunner;
      const kind = opts && opts.merge ? 'post-merge' : 'verify';
      const ret = { decided: false, fallback: null, out: null, client: null, wire: tr.wire === 'pull' ? 'pull' : WIRE_PUSH, kind, jobId: null };
      const fall = (code, why) => {
        const stop = this._homeStop(team, tr, cwd, opts);
        const next = opts && opts.runnerRetry && opts.runnerRetry.again && opts.runnerRetry.again(code, why) ? 'the runner is asked again by itself' : stop ? `${kind === 'verify' ? 'the ticket is held' : opts && opts.kind === 'candidate' ? 'nothing is merged' : 'the merge stays unverified'} (${stop.why})` : 'running the suite here';
        const f = fallbackOf(code);
        log.warn('ticket', `ticket ${ticket.id}: ${kind} box run did not decide (${f.fallback}) — ${why}; ${next}`);
        return { ...ret, ...f, why };
      };
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client || typeof client.run !== 'function') return fall('runner-unreachable', 'no suite client on this node');
      ret.client = client;
      const def = this._shadowBox(team);
      if (def === true) return fall('no-box-definition', 'the team has no box definition');
      const pooled = this._runnerMembers(tr).length > 1;
      const picked = pooled || tr.arch ? await this._pickPool(tr, def, [], { team }) : null;
      if (picked && picked.fallback) {
        const skipped = (picked.pick.skipped || []).map((s) => `${s.member}: ${s.reason}`).join(', ');
        return fall(picked.fallback, `${FALLBACK_CODES[picked.fallback].reason} ${picked.arch}${skipped ? ` (${skipped})` : ''}`);
      }
      if (picked && picked.probing) return fall('runner-unreachable', `box architecture of ${picked.probing.join(', ')} not known yet: its box probe is still running`);
      const chosen = picked && picked.chosen;
      const member = chosen || (picked && picked.lead) || this._runnerMembers(tr)[0];
      ret.wire = member.wire === 'pull' ? 'pull' : WIRE_PUSH;
      if (pooled) ret.runner = member.peer;
      let via;
      if (ret.wire === 'pull') {
        const desk = this._runnerDesk();
        if (!desk || !desk.attached(member.peer)) return fall('runner-unreachable', `runner ${member.peer} dials in and is not attached`);
        via = { peer: member.peer, wire: 'pull' };
      } else {
        const peer = this._runnerPeerStatus(member.peer);
        if (!peer) return fall('runner-unreachable', `runner ${member.peer} is not a known peer`);
        via = { peer: peer.id };
      }
      const rec = kind === 'verify' ? this._loadTicket(team, ticket.id) : null;
      const retry = rec && rec.boxRetry && rec.boxRetry.inFlight ? rec.boxRetry : null;
      const left = retry && retry.run && retry.run.jobId ? retry.run : null;
      if (left) {
        const c = typeof client.cancel === 'function'
          ? await Promise.resolve().then(() => client.cancel(left.peer, left.jobId, left.wire)).catch(() => null) : null;
        if (!c || !c.ok) {
          ret.unconfirmed = { jobId: left.jobId, peer: left.peer, wire: left.wire };
          return fall('runner-unreachable', `box job ${left.jobId} of this retry, submitted before a restart, is not confirmed cancelled — ${(c && c.error) || 'no answer'}`);
        }
        this._stampBoxRetryRun(team, ticket.id, null);
      }
      let jobId = null;
      let phase = null;
      let stopCause = null;
      let stopNow = null;
      let submittedId = null;
      let cancelSent = false;
      const stopped = new Promise((resolve) => { stopNow = resolve; });
      const sendCancel = async () => {
        if (!stopCause || !submittedId || cancelSent || typeof client.cancel !== 'function') return;
        cancelSent = true;
        const id = submittedId;
        try {
          const c = await client.cancel(via.peer, id, ret.wire);
          if (!c || !c.ok) log.warn('ticket', `ticket ${ticket.id}: cancel of box job ${id} (${stopCause}) did not confirm — ${(c && c.error) || 'no answer'}`);
        } catch (e) {
          log.warn('ticket', `ticket ${ticket.id}: cancel of box job ${id} (${stopCause}) failed — ${e && e.message ? e.message : e}`);
        }
      };
      const teamQueueMs = this._gateQueueMs(tr);
      const budgetRetry = opts && opts.remeasure ? null : retry;
      const deadline = budgetRetry ? boxRetrySince(budgetRetry) + BOX_RETRY_WINDOW_MS : null;
      const startedAt = this._boxRetryNow();
      const gateQueueMs = budgetRetry
        ? Math.min(Math.max(teamQueueMs, deadline - startedAt), Math.max(0, deadline + teamQueueMs - startedAt)) : teamQueueMs;
      const gateQueueExtra = gateQueueMs - BOX_DECIDE_QUEUE_MS;
      let runStamped = null;
      const stampRun = (state, extra = {}) => {
        if (!retry || (runStamped === state && !extra.jobId)) return;
        runStamped = state;
        this._stampBoxRetryRun(team, ticket.id, { state, since: this._boxRetryNow(), runner: ret.runner || member.peer, ...extra });
      };
      const candidate = !!opts && opts.kind === 'candidate';
      const flightKey = kind === 'verify' || candidate ? `${team.root}\0${ticket.id}${candidate ? '\0candidate' : ''}` : null;
      const flight = flightKey ? {
        root: team.root, team: team.name, id: ticket.id, candidate, round: Number(ticket.reworkRound) || 0, runnerOf: () => ret.runner || member.peer,
        ...(opts && opts.mate ? { mate: opts.mate } : {}),
        stop: (cause) => { if (stopCause) return; stopCause = cause; stopNow(); },
      } : null;
      if (flight) {
        if (!this._boxFlights) this._boxFlights = new Map();
        const prior = this._boxFlights.get(flightKey);
        if (prior) prior.stop('superseded');
        this._boxFlights.set(flightKey, flight);
      }
      const job = Promise.resolve()
        .then(() => client.run({
          ...via, name: member.peer, tree: cwd, kind, team: team.name, ticket: String(ticket.id), scope: 'full',
          setup: tr.setup || null, env: { ...phaseEnv(tr, kind), ...mergeRunEnv(tested) }, route: 'gate:on', box: def, ...(tr.shares ? { shares: tr.shares } : {}), ...(tr.exclusive === true ? { exclusive: true } : {}),
          ...(tr.arch ? { arch: tr.arch } : {}),
          queueBudgetMs: gateQueueMs, budgetMs: TICKET_SUITE_TIMEOUT + this._runnerRunExtra(tr) + gateQueueExtra, ...this._runnerTimeout(tr),
          ...(picked && picked.runId ? { runId: picked.runId } : {}), ...(picked ? { pick: picked.pick } : {}),
          onJob: (j) => { if (j && j.jobId) jobId = j.jobId; },
          onSubmitted: (j) => {
            if (j && j.jobId) {
              submittedId = j.jobId;
              stampRun('queued', { jobId: j.jobId, peer: via.peer, wire: ret.wire, cancelAt: this._boxRetryNow() + gateQueueMs });
            }
            if (stopCause) sendCancel();
          },
          shouldStop: () => !!stopCause,
          onState: (s) => { phase = s; if (s === 'build' || s === 'setup' || s === 'running') stampRun('running'); },
          ...(chosen ? {
            repick: this._runnerRepick(tr, def),
            onRepick: (next) => {
              via = { peer: next.peer, ...(next.wire === 'pull' ? { wire: 'pull' } : {}) };
              ret.wire = next.wire === 'pull' ? 'pull' : WIRE_PUSH;
              ret.runner = next.name;
            },
          } : {}),
          reroute: this._runnerReroute(tr, def),
          onReroute: (next) => {
            via = { peer: next.peer, ...(next.wire === 'pull' ? { wire: 'pull' } : {}) };
            ret.wire = next.wire === 'pull' ? 'pull' : WIRE_PUSH;
            ret.runner = next.name;
            jobId = null;
            submittedId = null;
            cancelSent = false;
          },
          ...(pooled && kind === 'verify' ? {
            requeue: this._runnerMove(tr, def),
            onMove: (next) => {
              via = { peer: next.peer, ...(next.wire === 'pull' ? { wire: 'pull' } : {}) };
              ret.wire = next.wire === 'pull' ? 'pull' : WIRE_PUSH;
              ret.runner = next.name;
              jobId = null;
              submittedId = null;
              cancelSent = false;
            },
          } : {}),
        }))
        .catch((e) => ({ unknown: `client error: ${e && e.message ? e.message : e}`, res: null, record: null }));
      const buildable = def && typeof def.definition === 'string';
      const guardMs = Number.isFinite(deps.boxDecideGuardMs) ? deps.boxDecideGuardMs
        : TICKET_SUITE_TIMEOUT + this._runnerRunExtra(tr) + gateQueueExtra + BOX_DECIDE_GUARD_SLACK_MS + (buildable ? gateQueueMs + BUILD_BUDGET_MS : 0);
      const timers = deps.boxDecideTimers || { setTimeout, clearTimeout };
      let timer = null;
      const LATE = {};
      const STOPPED = {};
      const guard = new Promise((resolve) => { timer = timers.setTimeout(() => resolve(LATE), guardMs); });
      let out = await Promise.race([job, guard, stopped.then(() => STOPPED)]);
      timers.clearTimeout(timer);
      if (runStamped) this._stampBoxRetryRun(team, ticket.id, null);
      if (flight && this._boxFlights.get(flightKey) === flight) this._boxFlights.delete(flightKey);
      if (out === STOPPED) {
        log.info('ticket', `ticket ${ticket.id}: ${candidate ? 'merge candidate' : 'verify'} box job ${submittedId || jobId || '(not submitted)'} cancelled — ${stopCause}`);
        await sendCancel();
        return { ...ret, cancelled: stopCause, jobId: submittedId || jobId || null };
      }
      if (out && out.hostHeld) return { ...ret, hostHeld: true, jobId: submittedId || jobId || null };
      let code;
      if (out === LATE && phase === 'build') {
        out = { unknown: `the box build did not finish within ${guardMs}ms`, res: null, record: null };
        code = 'box-build-budget';
      } else if (out === LATE) {
        out = { unknown: `no box result within ${guardMs}ms`, res: null, record: null };
        code = 'run-budget';
      } else {
        code = boxVerdict(out, def, tr.shares || []).fallbackCode;
      }
      ret.out = out;
      ret.jobId = jobId || (out.record && out.record.jobId) || null;
      if (!code) return { ...ret, decided: true };
      const id = ret.jobId;
      let confirmed = !id;
      if (id && typeof client.cancel === 'function') {
        try {
          const c = await client.cancel(via.peer, id, ret.wire);
          confirmed = !!(c && c.ok);
          if (!confirmed) log.warn('ticket', `ticket ${ticket.id}: cancel of box job ${id} did not confirm — ${(c && c.error) || 'no answer'}`);
        } catch (e) {
          log.warn('ticket', `ticket ${ticket.id}: cancel of box job ${id} failed — ${e && e.message ? e.message : e}`);
        }
      }
      if (!confirmed) ret.unconfirmed = { jobId: id, peer: via.peer, wire: ret.wire };
      return fall(code, out.unknown || `box outcome ${(out.record && out.record.outcome) || 'unknown'}`);
    },

    async _boxDecideMerge(team, ticket, cwd, opts, tested, halt) {
      const rr = opts && opts.merge ? opts.runnerRetry : null;
      const silent = (code, why, more = {}) => ({ decided: false, out: null, client: null, wire: WIRE_PUSH, kind: 'post-merge', jobId: null, ...fallbackOf(code), why, ...more });
      const off = !!(opts && opts.merge) && !this._runnerGateNow(team);
      if (off && rr && rr.gateOff) return silent(rr.gateOff, 'the runner gate is off; an earlier run of this merge found it so');
      const unasked = () => silent('runner-unreachable', 'the runner gate was turned off before this run asked the runner', { fallback: 'runner gate off', fallbackCode: null, fallbackClass: null });
      const firstAsk = () => {
        const testRunner = this._mergeRunner(team);
        if (rr) {
          rr.runner = testRunner;
          rr.extend(0);
        }
        return { ...team, testRunner };
      };
      if ((!rr || rr.spent) && off) return unasked();
      if (!rr || rr.spent) return this._boxDecide(opts && opts.merge ? firstAsk() : team, ticket, cwd, opts, tested);
      let r = rr.resume ? (this._loadTicket(team, ticket.id) || {}).mergeRetry || null : null;
      rr.resume = false;
      const stamp = (next) => this._stampMergeRetry(team, ticket, next);
      if (r && r.asking) r = { ...r, asking: false };
      const { queue } = rr.seat || {};
      if (queue) {
        delete rr.seat.queue;
        if (r) r = { ...r, since: r.since + Math.max(0, queue.to - Math.max(queue.from, r.nextAt)) };
      }
      stamp(r);
      if (off && !r) return unasked();
      let delay = 0;
      const due = (now) => (r ? r.attempts + 1 : 0) < MERGE_ASK_MAX && now + delay - (r ? r.since : now) < MERGE_ASK_WINDOW_MS;
      rr.again = (code, why) => boxRetryAgain(code, why, r) && due(this._boxRetryNow());
      const spend = (last, asked, since = '') => {
        stamp(null);
        rr.spent = true;
        last.why = `${last.why} (asked again ${asked} time${asked === 1 ? '' : 's'} over ${Math.round((this._boxRetryNow() - r.since) / 60000)} min)${since}`;
        return last;
      };
      const queued = (ms) => {
        if (ms <= 0) return;
        r = { ...r, since: r.since + ms };
        stamp(r);
      };
      let box = null;
      for (;;) {
        let asks = null;
        delay = this._boxRetryDelayMs((r ? r.attempts + 1 : 0) + 1, MERGE_ASK_DELAY_MIN);
        if (r) {
          const ended = await this._waitRunnerRetry(team, rr, r.nextAt, halt, queued);
          if ((!ended || ended === 'gate-off') && rr.moved && await rr.moved()) {
            rr.rebuild = r.moved || rr.rebuilt ? 0 : 1;
            rr.rebuilt = true;
            rr.resume = true;
            stamp({ ...r, moved: true });
            return { decided: false, cancelled: 'trunk-moved' };
          }
          if (ended && ended !== 'gate-off') { stamp(null); return { decided: false, cancelled: ended }; }
          const gate = ended ? null : this._runnerGateNow(team);
          if (!gate) {
            stamp(null);
            rr.gateOff = r.code;
            return box ? { ...box, why: `${box.why}; the runner gate was then turned off, so it was not asked again` } : silent(r.code, 'the runner gate was turned off while the loop waited to ask the runner again');
          }
          if (this._boxRetryNow() - r.since >= MERGE_ASK_WINDOW_MS) {
            return spend(box || silent(r.code, `the ${MERGE_ASK_WINDOW_MS / 60000} min for asking the runner again passed during the wait`), r.attempts,
              `; the runner was last asked at ${isoTime(r.askedAt)} and was not asked since`);
          }
          stamp({ ...r, asking: true, askedAt: this._boxRetryNow() });
          rr.runner = gate;
          asks = { ...team, testRunner: gate };
        } else asks = firstAsk();
        const askedAt = this._boxRetryNow();
        const u = r && r.unconfirmed;
        const client = u && typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
        const c = client && typeof client.cancel === 'function'
          ? await Promise.resolve().then(() => client.cancel(u.peer, u.jobId, u.wire)).catch(() => null) : null;
        box = u && !(c && c.ok)
          ? silent('runner-unreachable', `box job ${u.jobId} of the last attempt is not confirmed cancelled — ${(c && c.error) || 'no answer'}`, { unconfirmed: u })
          : await this._boxDecide(asks, ticket, cwd, opts, tested);
        const now = this._boxRetryNow();
        if (r && box.hostHeld) {
          r = { ...r, nextAt: now + MERGE_RETRY_DELAY_MS };
          stamp(r);
          box = null;
          continue;
        }
        const again = !box.decided && !box.cancelled && boxRetryAgain(box.fallbackCode, box.why, r);
        if (!again) { stamp(null); return box; }
        if (!due(now)) return spend(box, r.attempts + 1);
        const attempts = r ? r.attempts + 1 : 0;
        const nextAt = now + delay;
        r = { attempts, of: MERGE_ASK_MAX, since: r ? r.since : now, askedAt, nextAt, code: box.fallbackCode, ...(r && r.moved ? { moved: true } : {}), ...(box.unconfirmed ? { unconfirmed: box.unconfirmed } : {}) };
        stamp(r);
        const said = `the runner did not decide the ${opts.kind === 'candidate' ? 'merge test' : 'post-merge suite'} (${box.fallback}); retry ${attempts + 1} of ${MERGE_ASK_MAX} at ${isoTime(nextAt)}`;
        log.info('ticket', `ticket ${ticket.id}: ${said}`);
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticket.id}: ${said}` });
      }
    },

    _runnerGateNow(team) {
      const now = this._teamByName(team.name);
      const tr = (now && now.root === team.root ? now : team).testRunner;
      return tr && tr.peer && tr.gate === 'on' ? tr : null;
    },

    async _waitRunnerRetry(team, rr, until, halt, queued) {
      const { seat } = rr;
      let turn = { mine: true };
      const endQueue = () => {
        if (!turn || turn.from === undefined) return;
        queued((turn.mine ? turn.to : this._boxRetryNow()) - turn.from);
        delete turn.from;
      };
      for (;;) {
        if (halt && halt.cause) { rr.turn = turn; return halt.cause; }
        if (rr.current && !rr.current()) { rr.turn = turn; return 'not-current'; }
        const off = !this._runnerGateNow(team);
        const restarting = !!(deps.hostHold && deps.hostHold.active());
        const left = off ? 0 : Math.max(until - this._boxRetryNow(), restarting ? MERGE_RETRY_DELAY_MS : 0);
        rr.extend(Math.max(0, left));
        if (left <= 0 && turn && turn.mine) {
          endQueue();
          return off ? 'gate-off' : null;
        }
        let slice = Math.min(left, MERGE_RETRY_DELAY_MS);
        if (left > 0 && seat) {
          endQueue();
          this._endMergeTurn(seat, true);
          turn = null;
        } else if (left <= 0) {
          if (!turn) {
            seat.again = true;
            const next = { mine: false, from: this._boxRetryNow() };
            next.came = this._takeMergeTurn(seat, `the next ask of the test runner for ${seat.ticketId}`).then(() => Object.assign(next, { mine: true, to: this._boxRetryNow() }));
            turn = next;
          }
          slice = this._mergePending > 1 ? MERGE_RETRY_DELAY_MS : null;
        }
        await new Promise((resolve) => {
          if (halt) halt.onStop = resolve;
          if (turn && turn.came) turn.came.then(resolve);
          if (slice !== null) this._scheduleMergeRetry(resolve, slice);
        });
        if (halt) halt.onStop = null;
      }
    },

    _stampMergeRetry(team, ticket, next) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticket.id);
        if (!rec) return;
        if (next) {
          if (rec.state !== 'done' || (Number(rec.reworkRound) || 0) !== (Number(ticket.reworkRound) || 0)) return;
          rec.mergeRetry = next;
        } else if ('mergeRetry' in rec) delete rec.mergeRetry;
        else return;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `merge retry stamp for ${ticket.id} failed: ${e.message}`);
      }
    },

    _boxRow(team, ticket, box, local) {
      if (!box.client || typeof box.client.decided !== 'function') return;
      try {
        box.client.decided({
          team: team.name, kind: box.kind, ticket: String(ticket.id), wire: box.wire, box: box.out, local,
          decidedBy: box.held ? null : box.decided ? 'box' : 'home', ...(box.held ? { held: true } : {}), fallback: box.decided ? null : box.fallback, fallbackCode: box.decided ? null : box.fallbackCode, ...(box.runner ? { runner: box.runner } : {}),
        });
      } catch (e) {
        log.warn('ticket', `ticket ${ticket.id}: box decision row dropped — ${e && e.message ? e.message : e}`);
      }
    },

    _suiteWhere(suite) {
      if (!suite || !suite.decidedBy) return '';
      if (suite.decidedBy === 'home' && suite.bypass) {
        const flat = (v) => defuseSenderLines(String(v == null ? '' : v).replace(/\s+/g, ' ').trim());
        return ` (home, by ${flat(suite.bypass.by)}: ${flat(suite.bypass.reason)})`;
      }
      const alone = suite.decidedBy === 'box' ? aloneNote(suite) : null;
      const custom = suite.decidedBy === 'box' && suite.box ? customName(cleanCustom(suite.box.custom)) : null;
      if (suite.decidedBy === 'box') return `${suite.rerouted ? ` (box, rerouted from ${suite.rerouted.from} to ${suite.rerouted.to})` : ' (box)'}${custom ? ` on an owner-customised box (${custom})` : ''}${alone ? ` ${alone}` : ''}${suite.box && suite.box.output === 'unavailable' ? ` — ${OUTPUT_UNREAD_NOTICE}` : ''}`;
      return ` (home, box unavailable: ${suite.fallback})`;
    },

    _suiteLateRed(suite) {
      if (!suite || suite.decidedBy !== 'box' || !suite.green || !suite.rerouted || !Array.isArray(suite.attempts)) return null;
      const late = suite.attempts.find((a) => a && a.outcome === 'late-fail');
      return late ? `runner ${late.runner} reported red late for the abandoned attempt; ${suite.rerouted.to} decided green` : null;
    },

    _takeHomeBypass(team, ticket) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticket.id);
        if (!rec || !('homeBypass' in rec)) return null;
        const hb = rec.homeBypass;
        const was = suiteProvenanceOf(rec).verify;
        delete rec.homeBypass;
        ticketsStore.save(team.root, tickets);
        if (!hb || typeof hb !== 'object' || typeof hb.sha !== 'string' || !hb.sha) return null;
        const held = was && was.outcome === 'held' ? was : {};
        return {
          bypass: { by: String(hb.by), reason: String(hb.reason), at: String(hb.at), sha: hb.sha },
          fallback: held.fallback ?? null, fallbackCode: held.fallbackCode ?? null, fallbackClass: held.fallbackClass ?? null,
        };
      } catch (e) {
        log.error('ticket', `home verify authorisation for ${ticket.id} could not be read: ${e.message}`);
        return null;
      }
    },

    _notifyHomeBypassUnused(team, ticketId, want, at) {
      const line = `ticket ${ticketId}: the home verify was authorised for ${String(want).slice(0, 7)} but the branch is at ${at ? String(at).slice(0, 7) : 'an unresolved head'}; not used`;
      log.info('ticket', line);
      try {
        this._gatedDeliver(team.lead, 'ticket-loop', line, false, `[ticket ${ticketId}]`);
      } catch (e) {
        log.error('ticket', `home verify notice for ${ticketId} did not reach the lead: ${e.message}`);
      }
    },

    _bypassRow(team, ticket, home, local) {
      const client = typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
      if (!client || typeof client.decided !== 'function') return;
      const tr = team.testRunner || {};
      try {
        client.decided({
          team: team.name, kind: 'verify', ticket: String(ticket.id), wire: tr.wire === 'pull' ? 'pull' : WIRE_PUSH, box: null, local,
          decidedBy: 'home', fallback: home.fallback, fallbackCode: home.fallbackCode, bypass: true,
        });
      } catch (e) {
        log.warn('ticket', `ticket ${ticket.id}: home verify row dropped — ${e && e.message ? e.message : e}`);
      }
    },

    // The test lock stays pinned to team.root through CLODEX_TEST_LOCK_DIR, also under `runIn`: the runner's own default roots it at the
    // tree it runs in, a different mutex from the lead's, and the port-binding tests would deadlock.
    async _runTicketSuite(team, ticket, runIn = null, opts = {}, tested = null) {
      const stopKey = opts && opts.merge && opts.kind !== 'candidate' ? null : `${team.root}\0${ticket.id}`;
      if (!stopKey) return this._runTicketSuiteOnce(team, ticket, runIn, opts, null, tested);
      const halt = { cause: null, shadow: null, onStop: null };
      const entry = {
        stop: (cause) => {
          if (halt.cause) return false;
          halt.cause = String(cause || 'stopped');
          if (halt.shadow && typeof halt.shadow.cancel === 'function') halt.shadow.cancel();
          if (halt.onStop) halt.onStop();
          return true;
        },
      };
      if (!this._suiteStops) this._suiteStops = new Map();
      const stopKeys = [stopKey, ...(opts && opts.mate ? [`${team.root}\0${opts.mate.id}`] : [])];
      for (const k of stopKeys) this._suiteStops.set(k, entry);
      try {
        return await this._runTicketSuiteOnce(team, ticket, runIn, opts, halt, tested);
      } finally {
        for (const k of stopKeys) if (this._suiteStops.get(k) === entry) this._suiteStops.delete(k);
      }
    },

    async _runTicketSuiteOnce(held, ticket, runIn, opts, halt, tested = null) {
      const { team } = this._teamNow(held);
      const wt = (ticket && ticket.worktree) || {};
      const cwd = runIn ? String(runIn) : (wt.path ? String(wt.path) : null);
      // `runnerPid` is carried out because a SIGKILLed runner is a zombie that still answers kill(pid, 0) while its pid sits in the
      // lock dir; callers need it to tell our runner from a foreign holder.
      const out = { ran: false, green: false, slowOnly: false, slow: [], code: null, summary: '', failing: '', output: '', cwd, error: null, runnerPid: null, head: null, startedAt: null, headEnd: null };
      const refusedNow = async () => {
        const key = runIn || !cwd ? null : await this._ticketTreeRefusal(team, ticket);
        return key ? Object.assign(out, { refused: key, decidedBy: null, error: rowRefusedText(ticket.id, key) }) : null;
      };
      if (await refusedNow()) return out;
      const bypass = opts && opts.merge ? null : this._takeHomeBypass(team, ticket);
      if (!cwd) { out.error = 'the ticket has no worktree path to run in'; return out; }

      const runner = path.join(cwd, 'scripts', 'run-tests.js');
      if (!fs.existsSync(runner)) {
        out.error = `no test runner at ${runner} — the branch has no scripts/run-tests.js`;
        return out;
      }

      const linkErr = this._linkWorktreeNodeModules(team.root, cwd);
      if (linkErr) { out.error = linkErr; return out; }
      const link = path.join(cwd, 'node_modules');

      // A removed or re-ranged dependency still resolves from the root's node_modules and goes green, so package.json is compared first.
      // Not named `deps`: that would shadow createSessionManager's injected dependency object.
      const parseDeps = (text) => {
        try {
          const j = JSON.parse(text);
          return { ...(j.dependencies || {}), ...(j.devDependencies || {}), ...(j.optionalDependencies || {}) };
        } catch { return null; }
      };
      const readDeps = (pkgPath) => {
        try { return parseDeps(fs.readFileSync(pkgPath, 'utf8')); } catch { return null; }
      };
      const wantDeps = readDeps(path.join(cwd, 'package.json'));
      const haveDeps = readDeps(path.join(team.root, 'package.json'));
      if (wantDeps && haveDeps) {
        const atBase = wt.baseSha
          ? await gitWorktree.fileAt(team.root, wt.baseSha, 'package.json').catch(() => null)
          : null;
        const baseDeps = atBase && atBase.ok ? parseDeps(atBase.text) : null;
        const branchChanged = (name) => !baseDeps || baseDeps[name] !== wantDeps[name];
        const diffs = [];
        for (const [name, range] of Object.entries(wantDeps)) {
          if (!branchChanged(name)) continue;
          if (!(name in haveDeps)) diffs.push(`+${name}@${range} (added by the branch)`);
          else if (haveDeps[name] !== range) diffs.push(`~${name}: root has ${haveDeps[name]}, branch wants ${range}`);
        }
        for (const name of Object.keys(haveDeps)) {
          if (!(name in wantDeps) && branchChanged(name)) diffs.push(`-${name} (dropped by the branch)`);
        }
        if (diffs.length) {
          out.error = 'the branch changes package.json dependencies, but the suite runs against the ROOT checkout\'s '
            + `installed node_modules (linked at ${link}), so it would verify the wrong dependency set: `
            + `${diffs.slice(0, 10).join('; ')}${diffs.length > 10 ? ` (+${diffs.length - 10} more)` : ''}`
            + ' — install them in the root checkout and re-run, rather than sending this back to the implementer';
          return out;
        }
      }

      let home = null;
      if (bypass) {
        const at = await gitWorktree.revParse(team.root, wt.branch).catch(() => null);
        if (at === bypass.bypass.sha) home = bypass;
        else this._notifyHomeBypassUnused(team, ticket.id, bypass.bypass.sha, at);
      }
      const gated = !home && !(opts && opts.merge) && team.testRunner && team.testRunner.peer && team.testRunner.gate === 'on';
      if (gated && deps.hostHold && deps.hostHold.held('verify', ticket.id)) return Object.assign(out, { deferred: true, error: VERIFY_HOST_HELD });
      const files = opts && Array.isArray(opts.files) && opts.files.length ? opts.files.map(String) : null;
      const ownHeld = files && gated ? homeArchHold(team.testRunner, deps.hostArch) : null;
      if (ownHeld) {
        const fallback = 'staging verify runs only at home';
        const why = `a staging verify is never sent to the box; run it here with [agent:task verify ${ticket.id} home] <reason>, or drop the architecture requirement with [agent:team runner arch:any]`;
        return Object.assign(out, {
          held: true, decidedBy: null, fallback, fallbackCode: 'arch-mismatch', fallbackClass: FALLBACK_CODES['arch-mismatch'].class, fallbackWhy: why, holdWhy: ownHeld,
          error: `no box result (${fallback}): ${why}; not run on the home suite (${ownHeld})`,
          box: { runner: null, jobId: null, treeHash: null, definitionHash: null, image: null, fallbackCode: 'arch-mismatch', fallbackClass: FALLBACK_CODES['arch-mismatch'].class },
        });
      }
      const here = !!(opts && opts.forceHome);
      if (!home && !files && !here && team.testRunner && team.testRunner.peer && await refusedNow()) return out;
      const shadow = home || files || here ? null : await this._shadowSubmit(team, ticket, cwd, opts, tested);
      if (halt) halt.shadow = shadow;
      const stoppedEarly = () => {
        if (shadow && typeof shadow.cancel === 'function') shadow.cancel();
        return Object.assign(out, { cancelled: halt.cause, decidedBy: null, error: `the verify suite was stopped (${halt.cause})` });
      };
      if (halt && halt.cause) return stoppedEarly();
      // Read before the run and never later: a sha newer than what ran sends a hand editing correct work. The lock wait (taken by the
      // child) stays uncovered; `headEnd` below reports whether HEAD moved.
      out.startedAt = new Date().toISOString();
      out.head = await gitWorktree.currentBranch(cwd).catch(() => null);
      const gateRunner = team.testRunner;
      const routed = !home && !files && !here && gateRunner && gateRunner.peer && gateRunner.gate === 'on';
      if (!routed && opts && opts.merge) this._stampMergeRetry(team, ticket, null);
      const box = routed ? await this._boxDecideMerge(team, ticket, cwd, opts, tested, halt) : null;
      if (box && box.cancelled) {
        return Object.assign(out, { cancelled: box.cancelled, decidedBy: null, error: `the box run was cancelled (${box.cancelled})` });
      }
      if (box && box.hostHeld && !(opts && opts.merge)) return Object.assign(out, { deferred: true, error: VERIFY_HOST_HELD });
      const { team: now } = box && !box.decided ? this._teamNow(team) : { team };
      const stop = box && !box.decided ? this._homeStop(now, now.testRunner, cwd, opts, !!box.hostHeld) : null;
      if (stop) {
        const rec = (box.out && box.out.record) || null;
        const stamped = (rec && rec.env && rec.env.box) || {};
        this._boxRow(team, ticket, { ...box, held: true }, null);
        return Object.assign(out, {
          held: true, decidedBy: null, fallback: box.fallback, fallbackCode: box.fallbackCode, fallbackClass: box.fallbackClass, fallbackWhy: box.why || null,
          ...(box.unconfirmed ? { boxUnconfirmed: box.unconfirmed } : {}), ...stop.facts,
          error: `no box result (${box.fallback}): ${box.why || 'no reason given'}; not run on the home suite (${stop.why})`,
          box: {
            runner: null, jobId: box.jobId || (rec && rec.jobId) || null, treeHash: (rec && rec.treeHash) || null,
            definitionHash: stamped.definitionHash || null, image: stamped.imageId || null,
            fallbackCode: box.fallbackCode ?? null, fallbackClass: box.fallbackClass ?? null,
          },
        });
      }
      const boxed = box && box.decided ? box.out.res : null;
      if (box && !boxed && await refusedNow()) return out;
      const ledgerFile = this._suiteLedgerFile();
      const ledgerId = require('crypto').randomUUID();
      const ledgerStart = Date.now();
      const envDropped = boxed ? null : localPhaseDropped(now.testRunner, opts && opts.merge ? 'post-merge' : 'verify');
      if (envDropped) out.envDropped = envDropped;

      if (!boxed && halt && halt.cause) return stoppedEarly();
      if (box && !boxed) this._announceHomeRun(team, ticket, box, { cwd, startedAt: out.startedAt, opts });
      const res = boxed ? { code: boxed.status, stdout: boxed.stdout, stderr: boxed.stderr } : await new Promise((resolve) => {
        let child;
        try {
          child = childProcess.spawn(process.execPath, [runner, '--reporter=dot', ...(files || [])], {
            cwd,
            env: {
              ...Object.fromEntries(Object.entries(withoutHostCredentials(process.env)).filter(([k]) => !k.startsWith('CLODEX_SUITE_') && !(files && (k === 'CLODEX_TEST_LOCK' || k === 'CLODEX_TEST_SLOW_ADVISORY')))),
              ...localPhaseEnv(now.testRunner, opts && opts.merge ? 'post-merge' : 'verify'),
              // `process.execPath` is the Electron binary under the desktop app; without ELECTRON_RUN_AS_NODE the spawn is an app
              // launch, no tap is written and every ticket escalates.
              ELECTRON_RUN_AS_NODE: '1',
              CLODEX_TEST_LOCK_DIR: path.join(team.root, '.test-digest.lock'),
              // Wait for the lock, never refuse: a refusal escalates a ticket whose only fault was closing at a busy moment.
              CLODEX_TEST_LOCK_WAIT_MS: String(TICKET_SUITE_LOCK_WAIT_MS),
              CLODEX_TEST_LOCK_MERGE: opts && opts.merge ? '1' : '0',
              ...(files ? (opts.locked ? { CLODEX_TEST_LOCK: '1' } : { CLODEX_TEST_SLOW_ADVISORY: '1' }) : {}),
              CLODEX_SUITE_LEDGER: ledgerFile,
              CLODEX_SUITE_KIND: (opts && opts.kind) || (opts && opts.merge ? 'post-merge' : 'verify'),
              CLODEX_SUITE_TICKET: String(ticket.id),
              CLODEX_SUITE_TEAM: team.name,
              CLODEX_SUITE_RUN_ID: ledgerId,
              CLODEX_MERGE_SHA: tested ? tested.sha : undefined, CLODEX_MERGE_BASE: tested ? tested.base : undefined,
              ...(envDropped ? { CLODEX_SUITE_ENV_DROPPED: JSON.stringify(envDroppedRow(envDropped)) } : {}),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            // Own process group so the timeout can kill the grandchildren: an orphaned sweep keeps binding the test ports
            // and deadlocks the next gate run.
            detached: true,
          });
        } catch (e) { resolve({ error: `spawn failed: ${e.message}` }); return; }
        // Set on `out`, not the resolved value: the timeout arm resolves an error-only shape and still needs the pid.
        out.runnerPid = child.pid > 0 ? child.pid : null;
        if (out.runnerPid && opts && typeof opts.onSpawn === 'function') {
          try { opts.onSpawn(out.runnerPid, ledgerId); } catch {}
        }

        // Drain the pipes but keep only the tail: a full pipe blocks the child forever, which the timeout would report as a wedge.
        let stdout = '';
        let stderr = '';
        let done = false;
        let grace = null;
        if (halt) {
          halt.onStop = () => {
            if (done) return;
            this._killRunner(child.pid, 'SIGTERM');
            grace = setTimeout(() => { if (!done) this._killRunner(child.pid); }, SUITE_STOP_GRACE_MS);
            if (grace && grace.unref) grace.unref();
          };
        }
        const releaseStoppedLock = () => {
          const lockDir = path.join(team.root, '.test-digest.lock');
          const mine = String(child.pid);
          let owner = null;
          try { owner = fs.readFileSync(path.join(lockDir, 'pid'), 'utf8').trim(); } catch {}
          if (owner !== mine) return;
          const gone = `${lockDir}.release-${child.pid}`;
          try { fs.renameSync(lockDir, gone); } catch { return; }
          let moved = null;
          try { moved = fs.readFileSync(path.join(gone, 'pid'), 'utf8').trim(); } catch {}
          if (moved !== mine) {
            try { fs.renameSync(gone, lockDir); } catch {}
            return;
          }
          try { fs.rmSync(gone, { recursive: true, force: true }); } catch {}
        };
        const cap = (s, add) => (s + add).slice(-SUITE_CAPTURE_CHARS);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (d) => { stdout = cap(stdout, d); });
        child.stderr.on('data', (d) => { stderr = cap(stderr, d); if (/^run-tests: /m.test(d)) this._pushTicketSteps(team.root); });
        const finish = (v) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearTimeout(grace);
          if (halt) halt.onStop = null;
          if (halt && halt.cause && !v.timedOut) {
            releaseStoppedLock();
            this._ledgerReapEnd(ledgerId, `the verify suite was stopped (${halt.cause})`);
            v = { stopped: halt.cause, stdout, stderr };
          }
          // Detach the drains and resume: a survivor of a missed group kill must not keep appending, or block on a full pipe holding the root lock.
          try { child.stdout.removeAllListeners('data'); child.stdout.resume(); } catch {}
          try { child.stderr.removeAllListeners('data'); child.stderr.resume(); } catch {}
          resolve(v);
        };
        const timer = setTimeout(() => {
          // Kill the group through the negative pid: `child.kill()` signals only the leader, the runner blocked in spawnSync,
          // not the sweep beneath it.
          if (!this._killRunner(child.pid)) {
            try { child.kill('SIGKILL'); } catch {}
          }
          const killed = `the suite did not finish within ${TICKET_SUITE_TIMEOUT}ms (killed)`;
          if (ledgerFile) {
            try {
              const ended = Date.now();
              fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
              fs.appendFileSync(ledgerFile, `${JSON.stringify({
                id: ledgerId, phase: 'end', outcome: 'timeout', reason: killed, pass: null, fail: null, tests: null,
                endedAt: new Date(ended).toISOString(), durationMs: ended - ledgerStart,
              })}\n`);
            } catch {}
          }
          finish({ error: killed, stdout, stderr, timedOut: true });
        }, TICKET_SUITE_TIMEOUT);
        child.on('error', (e) => finish({ error: `the runner could not start: ${e.message}`, stdout, stderr }));
        child.on('close', (code) => finish({ code, stdout, stderr }));
      });

      // Second HEAD read, kept apart from `head` (the header's pre-run capture): the writer only uses it to say HEAD moved.
      // It sits before the `res.error` return so the timeout and crash arms are covered too.
      out.headEnd = await gitWorktree.currentBranch(cwd).catch(() => null);
      if (halt && halt.cause) return stoppedEarly();
      if (shadow) {
        try {
          shadow.local(localHalf({ ...res, durationMs: Date.now() - ledgerStart }));
        } catch (e) {
          log.warn('ticket', `ticket ${ticket.id}: shadow comparison dropped — ${e && e.message ? e.message : e}`);
        }
      }
      if (box) {
        out.decidedBy = box.decided ? 'box' : 'home';
        out.fallback = box.decided ? null : box.fallback;
        if (!box.decided) Object.assign(out, { fallbackCode: box.fallbackCode, fallbackClass: box.fallbackClass });
        out.durationMs = boxed ? box.out.record.durationMs : Date.now() - ledgerStart;
        const rec = (box.out && box.out.record) || null;
        const stamped = (rec && rec.env && rec.env.box) || {};
        out.box = {
          runner: box.decided ? box.runner || (this._runnerMembers(gateRunner)[0] || {}).peer || null : null,
          jobId: box.jobId || (rec && rec.jobId) || null, treeHash: (rec && rec.treeHash) || null,
          definitionHash: stamped.definitionHash || null, image: stamped.imageId || null,
          fallbackCode: box.decided ? null : box.fallbackCode ?? null, fallbackClass: box.decided ? null : box.fallbackClass ?? null,
        };
        if (box.decided && cleanCustom(stamped.custom)) out.box.custom = cleanCustom(stamped.custom);
        if (box.out && box.out.rerouted) Object.assign(out, { rerouted: box.out.rerouted, attempts: box.out.attempts });
        if (box.decided && rec && rec.exclusive) out.exclusive = rec.exclusive;
        if (box.decided && rec && rec.exclusiveReason) out.exclusiveReason = rec.exclusiveReason;
        this._boxRow(team, ticket, box, boxed ? null : localHalf({ ...res, durationMs: out.durationMs }));
      } else if (home) {
        const after = await gitWorktree.revParse(team.root, wt.branch).catch(() => null);
        if (after !== home.bypass.sha) {
          this._notifyHomeBypassUnused(team, ticket.id, home.bypass.sha, after);
          return this._runTicketSuite(team, ticket, runIn, opts);
        }
        Object.assign(out, { decidedBy: 'home', fallback: home.fallback, fallbackCode: home.fallbackCode, fallbackClass: home.fallbackClass, bypass: home.bypass });
        out.durationMs = Date.now() - ledgerStart;
        out.box = { runner: null, jobId: null, treeHash: null, definitionHash: null, image: null, fallbackCode: home.fallbackCode, fallbackClass: home.fallbackClass };
        this._bypassRow(team, ticket, home, localHalf({ ...res, durationMs: out.durationMs }));
      }

      const text =`${res.stdout || ''}\n${res.stderr || ''}`;
      // Error and no-TOTALS arms carry the raw capture like the red arm: a crashed post-merge run is judged by hand from it.
      // Not hoisted above the green check: a passing ticket would hold a 64KB string for no reader.
      if (res.timedOut) out.timedOut = true;
      if (res.error) {
        if (!boxed && !out.runnerPid) out.neverRan = true;
        out.error = res.error;
        out.output = text;
        return out;
      }
      out.code = res.code;
      const unread = boxed && boxed.output === 'unavailable' ? box.out.record : null;
      if (unread) out.box.output = 'unavailable';

      // TOTALS is the only proof the run completed: exit 0 also comes from a refused lock and an empty tap.
      // Match stdout only, last hit: a TOTALS-shaped stderr line would otherwise shadow the real summary.
      const all = [...String(res.stdout || '').matchAll(/TOTALS: (\d+) pass, (\d+) fail, (\d+) tests/g)];
      const totals = unread ? [null, unread.pass, unread.fail, unread.tests] : all.length ? all[all.length - 1] : null;
      if (!totals) {
        const hung = String(res.stderr || '').split('\n').filter((l) => HUNG_RE.test(l)).pop();
        const last = String(res.stdout || '').trim().split('\n').filter((l) => l.trim()).pop() || '(no stdout)';
        const note = String(res.stderr || '').split('\n').map((l) => l.trim()).filter((l) => /^run-tests: /.test(l)).pop();
        out.error = hung
          ? `the runner printed no "TOTALS: <n> pass, <n> fail, <n> tests" line on stdout (exit ${res.code}) — ${hung.slice(0, 300)}`
          : `the runner printed no "TOTALS: <n> pass, <n> fail, <n> tests" line on stdout (exit ${res.code}) — last stdout line: ${last.slice(0, 300)}`
            + (note ? `; last runner note: ${note.slice(0, 300)}` : '');
        if (note && NEVER_RAN_RE.test(note)) out.neverRan = true;
        out.output = text;
        return out;
      }
      const [, pass, failed, tests] = totals;
      out.totals = { pass: Number(pass), fail: Number(failed), tests: Number(tests) };
      if (Number(tests) === 0) {
        out.error = `the runner executed ZERO tests (exit ${res.code}) — a run that verified nothing `
          + 'cannot stand in for a green suite';
        out.output = text;
        return out;
      }
      out.ran = true;
      out.summary = `${pass}/${tests} passing, ${failed} failing (exit ${res.code})`;
      // Green needs both: `fail 0` alone misses an async escape counted as a pass, and exit 0 alone trusts a reporter that never counted.
      out.green = res.code === 0 && Number(failed) === 0;
      if (!out.green) {
        const names = failingNames(text);
        out.failing = names.slice(0, 20).join('; ').slice(0, 1000);
        out.output = text;
        if (!out.failing) {
          const esc = /ESCAPES: (?!0)(.*)/.exec(text);
          if (esc) out.failing = `escaped errors — ${esc[1].trim().slice(0, 500)}`;
        }
        if (!out.failing && unread) out.failing = `none named — ${OUTPUT_UNREAD_NOTICE}; the output stays on runner ${out.box.runner || 'unknown'} for 24 h as job ${out.box.jobId || 'unknown'}`;
        const slowNames = [];
        let staleEntry = false;
        const stdoutText = String(res.stdout || '');
        const slowRe = /^SLOW: (?:(\d+)ms (.+)|stale allowlist entry (.+))$/gm;
        for (let m = slowRe.exec(stdoutText); m; m = slowRe.exec(stdoutText)) {
          if (m[3]) { staleEntry = true; slowNames.push(`stale allowlist entry ${m[3].trim()}`); } else slowNames.push(m[2].trim());
        }
        out.slow = slowNames;
        const reported = new Set(failingNames(stdoutText));
        const named = (titles) => new Set(titles.flatMap((n) => failingNames(`✖ ${n} (0ms)`)));
        const slowTitles = named(slowNames);
        const parentRows = [...stdoutText.matchAll(SUBTESTS_FAILED_RE)];
        const parents = named(parentRows.map((m) => m[1]));
        const redRows = names.filter((n) => reported.has(n) || !slowTitles.has(n));
        out.failingNames = redRows.filter((n) => !parents.has(n));
        const rows = stdoutText.split('\n').flatMap((l) => failingNames(l));
        out.namesComplete = names.length < 200 && redRows.length >= Number(failed) && rows.length - parentRows.length === out.failingNames.length
          && stdoutText.length < SUITE_CAPTURE_CHARS && !/^ESCAPES: [1-9]/m.test(text);
        out.slowOnly = Number(failed) === 0 && !staleEntry && slowNames.length > 0
          && !/^ESCAPES: [1-9]/m.test(text)
          && names.length > 0 && names.every((n) => slowNames.includes(n));
      }
      return out;
    },

    _reworkSeatName(team, roleKey, ticket) {
      const n = String(ticket.id).replace(/^t/, '');
      for (let k = 2; k <= 20; k += 1) {
        const name = `${team.name}-${roleKey}-${n}-r${k}`;
        if (!AGENT_NAME_RE.test(name)) return null;
        let taken = this.sessions.has(name);
        if (!taken) { try { taken = !!getPersistence().get(name); } catch { taken = true; } }
        if (!taken) return name;
      }
      return null;
    },

    _finishedHand(team, ticket) {
      const name = ticket && ticket.assignee;
      const wt = ticket && ticket.worktree;
      if (!name || ticket.state !== 'done' || ticket.closedBy === 'viewer' || ticket.promotion || name === team.lead) return null;
      if (!wt || !wt.path || !wt.branch) return null;
      const s = this.sessions.get(name);
      if (!s || !s.agentType || s._dead || s._archived) return null;
      const rec = getPersistence().get(name);
      if (!rec || rec.ephemeral !== true) return null;
      if (!rec.worktree || rec.worktree.branch !== wt.branch) return null;
      if (this._openTicketsFor(team, name, ticket.id).length) return null;
      return s;
    },

    _handMidTurn(s) {
      return !!s.streamBusy || (s.activityState || 'idle') !== 'idle';
    },

    _retireFinishedHand(team, ticketId, name, why) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const ticket = tickets.find((t) => t.id === ticketId);
        if (ticket) {
          recordEvent(ticket, { kind: 'seat-retired', by: 'ticket-loop', seat: name, why });
          ticketsStore.save(team.root, tickets);
        }
      } catch (e) {
        log.error('ticket', `ticket ${ticketId}: the retire of ${name} was not recorded: ${e.message}`);
      }
      log.info('ticket', `ticket ${ticketId}: hand ${name} retired (${why}); its worktree and branch are kept`);
      Promise.resolve(this.archive(name)).catch((e) => {
        log.error('ticket', `ticket ${ticketId}: retiring ${name} failed: ${e.message}`);
      });
    },

    _retireAcceptedHand(team, ticketId, { turnEnded = false } = {}) {
      try {
        const ticket = this._loadTicket(team, ticketId);
        if (!ticket || ticket.verdict !== 'ACCEPT' || ticket.loopStep || ticket.done === 'report') return;
        const s = this._finishedHand(team, ticket);
        if (!s) return;
        if (this._handMidTurn(s) || (!turnEnded && !s.lastMainStop)) { s._retireAtTurnEnd = { team, ticketId }; return; }
        this._retireFinishedHand(team, ticketId, s.name, 'accepted');
      } catch (e) {
        log.error('ticket', `ticket ${ticketId}: its hand was not retired on ACCEPT: ${e.message}`);
      }
    },

    _retireHandAtTurnEnd(s) {
      const due = s._retireAtTurnEnd;
      if (!due) return;
      s._retireAtTurnEnd = null;
      this._retireAcceptedHand(due.team, due.ticketId, { turnEnded: true });
    },

    _sweepFinishedHands(team, now) {
      try {
        const own = this._ownRowFilter(team);
        for (const t of ticketsStore.read(team.root)) {
          if (t.state !== 'done' || t.acceptedAt || !own(t)) continue;
          const accepted = t.verdict === 'ACCEPT' && !t.loopStep && t.done !== 'report';
          const checking = t.loopStep === 'verify' || t.loopStep === 'review';
          if (!accepted && !checking) continue;
          if (checking && t.verifyHold && t.verifyHold.recovery !== 'box') continue;
          const s = this._finishedHand(team, t);
          if (!s || this._handMidTurn(s) || (t.events || []).some((e) => e.kind === 'seat-retired' && e.seat === s.name)) continue;
          if (accepted) {
            if (now - (s.activityTs || 0) >= HAND_QUIET_MS) this._retireFinishedHand(team, t.id, s.name, 'accepted');
            continue;
          }
          if (s.agentType === 'codex' || !this._proxyPoller) continue;
          if (warmthNow(this._proxyPoller.snapshot(s.name), now) !== 'cold') continue;
          this._retireFinishedHand(team, t.id, s.name, `cold in ${t.loopStep}`);
        }
      } catch (e) {
        log.error('ticket', `finished-hand sweep failed for ${team.name}: ${e.message}`);
      }
    },

    _reworkHolder(team, ticket) {
      const seat = this._ticketAssigneeSeat(team, ticket);
      const s = seat ? this.sessions.get(seat) : null;
      return s && s._archived ? null : seat;
    },

    _goneHandOf(team, ticket) {
      const name = ticket && ticket.assignee;
      const wt = ticket && ticket.worktree;
      if (!name || ticket.promotion || name === team.lead) return null;
      if (!wt || !wt.path || !wt.branch || !fs.existsSync(wt.path)) return null;
      let rec = null;
      try { rec = getPersistence().get(name); } catch { rec = null; }
      if (!rec || rec.ephemeral !== true || !(rec.archivedAt || rec.exitedAt)) return null;
      const s = this.sessions.get(name);
      if (this._creating.has(name) || (s && !s._archived && !s._dead)) return null;
      const roleKey = ticket.role || matchSeatRole(team, name);
      if (!roleKey || !(team.roles && Object.prototype.hasOwnProperty.call(team.roles, roleKey))) return null;
      const opener = this.sessions.get(team.lead);
      if (!opener || !opener.agentType) return null;
      return this._reworkSeatName(team, roleKey, ticket) ? name : null;
    },

    _reworkSeatFor(team, ticket, holder, deliveryText) {
      const unchanged = { seat: holder, replaced: false };
      try {
        if (!team || !ticket || holder === team.lead) return unchanged;
        const gone = !holder;
        const seat = holder || this._goneHandOf(team, ticket);
        if (!seat) return unchanged;
        const s = this.sessions.get(seat);
        if (!gone && (!s || !s.agentType || s._dead)) return unchanged;
        if (!gone && (!s.ctxInfo || typeof s.ctxInfo.tok !== 'number')) return unchanged;
        let rec = null;
        try { rec = getPersistence().get(seat); } catch { rec = null; }
        if (!rec || rec.ephemeral !== true) return unchanged;
        const wt = ticket.worktree;
        if (!wt || !wt.path || !wt.branch) return unchanged;
        let nudge = null;
        if (!gone) {
          let overrides = null;
          try { overrides = getUiSettings().get().ctxReminderThresholds; } catch { overrides = null; }
          nudge = ctxThresholdsFor(s.ctxInfo.model || null, overrides).nudge;
          if (!(s.ctxInfo.tok >= nudge)) return unchanged;
        }
        const roleKey = ticket.role || matchSeatRole(team, seat);
        if (!roleKey || !(team.roles && Object.prototype.hasOwnProperty.call(team.roles, roleKey))) return unchanged;
        const opener = this.sessions.get(team.lead);
        if (!opener || !opener.agentType) {
          log.info('intent', `ticket ${ticket.id}: seat ${seat} is past the compact threshold but was KEPT — `
            + `no live lead (${team.lead}) to open a replacement seat`);
          return unchanged;
        }
        const fresh = this._reworkSeatName(team, roleKey, ticket);
        if (!fresh) {
          log.info('intent', `ticket ${ticket.id}: seat ${seat} is past the compact threshold but was KEPT — `
            + `every replacement name for role ${roleKey} is taken`);
          return unchanged;
        }
        const noWorkRoot = this._ticketWorkRootRefusal(ticket, fresh, 'rework')
          || this._ticketCwdRefusal(team, ticket, roleKey, 'rework', 'worktree', wt.branch);
        if (noWorkRoot) {
          log.info('intent', `ticket ${ticket.id}: no replacement for seat ${seat} — work folder: ${noWorkRoot.reason}`);
          return gone ? { ...unchanged, unsent: noWorkRoot.text } : unchanged;
        }
        const tokens = gone ? null : s.ctxInfo.tok;
        const head = gitWorktree.headShaSync(wt.path);
        const range = wt.baseSha ? `git log --oneline ${wt.baseSha}..HEAD` : 'git log --oneline -20';
        const taskDir = this._seatSideDir(team, ticket, seat);
        const prefix = `REWORK on a FRESH seat: the previous seat (${seat}) was `
          + `${gone ? 'retired' : `replaced at ~${Math.round(tokens / 1000)}k tokens`}. Your branch ${wt.branch}${head ? ` at ${head}` : ''} carries its commits; read \`${range}\`, `
          + `\`git status\` (the replaced seat may have left uncommitted edits), the diff, and JOURNAL.md in ${taskDir || 'your tree'}${taskDir ? this._oldJournalClause(team, ticket) : ''} `
          + `before touching anything. Then:\n${deliveryText || ''}\n`;
        try { getPersistence().setWorktree(seat, null); } catch { /* best-effort */ }
        if (gone) {
          if (!rec.archivedAt) getPersistence().setArchived(seat, true);
          (this._capInflight || (this._capInflight = new Set())).add(fresh);
        } else {
          Promise.resolve(this.archive(seat)).catch((e) => {
            log.error('intent', `rework seat replacement: archiving ${seat} failed: ${e.message}`);
          });
        }
        ticket.role = roleKey;
        ticket.assignee = fresh;
        const stamps = Array.isArray(ticket.seatReplacements) ? ticket.seatReplacements : [];
        ticket.seatReplacements = [...stamps, { at: Date.now(), prev: seat, next: fresh, tokens }];
        this._spawnTicketSeat(opener, team, ticket, roleKey,
          { name: fresh, branch: wt.branch }, 'worktree', false, prefix);
        return { seat: fresh, replaced: true, tokens, prevSeat: seat, threshold: nudge };
      } catch (e) {
        log.error('intent', `rework seat gate failed for ${ticket && ticket.id}: ${e.message}`);
        return unchanged;
      }
    },

    _seatReplacedClause(r) {
      if (!r || !r.replaced) return '';
      if (r.tokens == null) return ` — seat ${r.prevSeat} was already retired; ${r.seat} takes over on the same branch and tree`;
      return ` — seat ${r.prevSeat} replaced by ${r.seat} (context ~${Math.round(r.tokens / 1000)}k, `
        + `past the ${Math.round(r.threshold / 1000)}k compact threshold); same branch and tree`;
    },

    // The state transition must stay identical to `_taskReject`'s reopen: a ticket reopened by the loop and one reopened
    // by the lead must look the same downstream.
    _rejectTicketFromLoop(team, ticketId, reason, { notifyLead = true, cause = 'suite red', stop = null, sentBackBy = null, conflictReturn = null, treeReturn = null } = {}) {
      let reopened = false;
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const ticket = tickets.find((t) => t.id === ticketId);
        if (!ticket) return { ok: false, error: `ticket ${ticketId} is gone` };
        if (conflictReturn && ticket.conflictReturn) return { ok: false, error: `ticket ${ticketId} already used its one automatic conflict return` };
        if (ticket.promotion) return this._stopPromotion(team, ticketId, stop || { what: cause, evidence: reason });
        const seat = this._reworkHolder(team, ticket);
        if (seat && seat === team.lead) {
          return { ok: false, error: `${seat} is holding ${ticket.id} itself — the must-fixes are yours to act on` };
        }
        if (!seat && !this._goneHandOf(team, ticket)) {
          return { ok: false, error: `no live seat holds ${ticket.role || ticket.assignee || 'the ticket'} to send the rework to` };
        }
        ticket.state = 'open';
        recordEvent(ticket, { kind: 'reject', by: 'ticket-loop', cause });
        ticket.closedAt = null;
        ticket.closedBy = null;
        delete ticket.closedOut;
        delete ticket.loopClosedOut;   // left set, the next round cannot be accepted
        delete ticket.acceptedAt;
        delete ticket.acceptedBy;
        delete ticket.acceptNote;
        ticket.lastActivityAt = Date.now();
        ticket.nudgedAt = null;
        ticket.reworkRound = (Number(ticket.reworkRound) || 0) + 1;
        appendReworkReason(ticket, { round: ticket.reworkRound, by: 'ticket-loop', reason });
        if (sentBackBy) ticket.sentBackBy = sentBackBy;
        if (treeReturn) ticket.treeReturn = treeReturn;
        if (conflictReturn) {
          ticket.conflictReturn = conflictReturn;
          for (const k of Object.keys(ticket)) if (/^merge[A-Z]/.test(k)) delete ticket[k];
        }
        delete ticket.mergeCandidate;
        delete ticket.loopStep;
        delete ticket.verifyPhase;
        delete ticket.homeBypass;
        delete ticket.mergedNudgedAt;
        delete ticket.escalationUndelivered;
        delete ticket.mergeError; delete ticket.mergeHold;
        const rework = this._reworkSeatFor(team, ticket, seat,
          this._redirectDeliveryText(ticket.id, 'rejected', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat, inSpec: true }));
        ticketsStore.save(team.root, tickets);
        reopened = true;
        this._retireReviewSeatsFor(team, ticketId, 'rejected by the loop');
        const r = rework.replaced
          ? { queued: true }
          : rework.unsent ? { error: rework.unsent } : this._gatedDeliver(seat, 'ticket-loop', this._redirectDeliveryText(ticket.id, 'rejected', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat }), true,
            `[ticket ${ticket.id} rejected] close with ${ticketCloseVerb(ticket.id)}`,
            (disposition, why) => this._armSpecConfirm(seat, ticket.id, disposition,
              { label: 'rejected', reason, from: 'ticket-loop' }, why), { ticketMessage: true });
        const replaced = this._seatReplacedClause(rework);
        this._reconcileTickets(team);
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: ticket.assignee || rework.seat, body: `ticket ${ticket.id} rejected: ${cause}${replaced}` });
        log.info('intent', `ticket ${ticket.id} rejected by the loop (${cause}) → ${rework.seat || ticket.assignee}${replaced}`);
        if (!(r && (r.queued || r.parked))) {
          return { ok: false, reopened, error: `the ticket was reopened but the rework message did not reach ${rework.seat || ticket.assignee} (${(r && (r.error || r.held)) || 'unknown delivery failure'})` };
        }
        // Delivered arm only: the undelivered return above is escalated by the caller, and notifying here too would report one rejection twice.
        if (notifyLead) this._notifyLeadOfLoopRejection(team, ticket, rework.seat, reason, replaced);
        this._armLoopWatch(team, ticket, 'rework delivered', rework.seat);
        return {
          ok: true, error: null, seat: rework.seat, round: ticket.reworkRound,
          replaced: rework.replaced ? rework : null,
        };
      } catch (e) {
        return { ok: false, reopened, error: e.message };
      }
    },

    _notifyLeadOfLoopRejection(team, ticket, seat, reason, replacedClause = '') {
      try {
        if (!team.lead) return;
        const round = Number(ticket.reworkRound) || 1;
        const firstLine = String(reason || '').split('\n')[0].trim().slice(0, 300);
        const known = ticket.done === 'report' ? 'what was found is' : 'the failing test names are';
        const body = [
          `[ticket ${ticket.id} REJECTED by the loop] sent back to ${seat} for rework (round ${round})${replacedClause}.`,
          '',
          `WHY: ${firstLine || 'the test suite failed on the branch'}`,
          '',
          (replacedClause
            ? 'A replacement seat is being spawned with the rework as its first write, and the ticket is open again; '
              + `${known} on the record. If the spawn fails, a separate notice follows. `
            : `The rework reached the seat and the ticket is open again; ${known} on`
              + " the record and in the seat's copy. ") + NOTHING_TORN_DOWN,
        ].join('\n');
        const r = this._deliverRide(team.lead, 'ticket-loop', body,
          { tag: `[ticket ${ticket.id} REJECTED] round ${round} → ${seat}`, ticket: ticket.id, kind: 'REJECTED' });
        if (r && r.error) {
          log.warn('intent', `ticket ${ticket.id} rejected to ${seat} but lead ${team.lead} not notified — ${r.error}`);
        }
      } catch (e) {
        log.error('intent', `ticket ${ticket.id}: rejection landed but lead notification failed: ${e.message}`);
      }
    },

    // No reviewer teardown here: a review round exists only while the ticket is done, and this path never touches `loopStep`.
    _taskRejectFollowUp(session, team, tickets, ticket, reason, reply) {
      const seat = this._reworkHolder(team, ticket);
      // Own arm: on a solo board the lead is its own team lead, so folding this into the no-seat arm would claim no live seat holds the role.
      if (seat && seat === team.lead) {
        reply(`error: ${ticket.id} is already open for rework and ${seat} is holding it — `
          + 'a follow-up to yourself is not delivered; the must-fixes are yours to act on'
          + `${this._spillRejectedPayload(session, 'task reject', reason)}`);
        return;
      }
      if (!seat && !this._goneHandOf(team, ticket)) {
        reply(`error: ${ticket.id} is already open for rework, but no live seat holds `
          + `${ticket.role || ticket.assignee || 'the ticket'} to send the follow-up to`
          + `${this._spillRejectedPayload(session, 'task reject', reason)}`);
        return;
      }
      const rework = this._reworkSeatFor(team, ticket, seat,
        this._redirectDeliveryText(ticket.id, 'more must-fixes', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat, inSpec: true }));
      const redirect = { label: 'more must-fixes', reason, from: session.name };
      let armed = null;
      let parkCarry = null;
      const r = rework.replaced
        ? { queued: true }
        : rework.unsent ? { error: rework.unsent } : this._gatedDeliver(seat, session.name, this._redirectDeliveryText(ticket.id, 'more must-fixes', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat }), true,
          `[ticket ${ticket.id} more must-fixes] close with ${ticketCloseVerb(ticket.id)}`,
          (disposition, why) => {
            const carried = disposition === 'parked' && parkCarry ? { ...redirect, ...parkCarry } : redirect;
            parkCarry = null;
            armed = this._armSpecConfirm(seat, ticket.id, disposition, carried, why) || null;
          },
          { ticketMessage: true, rebody: (disposition) => {
            if (disposition === 'parked') {
              const live = this.sessions.get(seat);
              parkCarry = live ? this._redirectCarry(seat, ticket.id, live._specUnconfirmed, redirect) : null;
              return parkCarry ? this._redirectDeliveryText(ticket.id, 'more must-fixes', parkCarry.reason, false, null, { team, ticket, seat }) : null;
            }
            return armed && armed.carried && typeof armed.reason === 'string'
              ? this._redirectDeliveryText(ticket.id, 'more must-fixes', armed.reason, false, null, { team, ticket, seat })
              : null;
          } });
      if (!(r && (r.queued || r.parked))) {
        reply(`error: ${ticket.id} is already open for rework and the follow-up did NOT reach ${rework.seat || ticket.assignee} `
          + `(${(r && (r.error || r.held)) || 'unknown delivery failure'})`
          + `${this._spillRejectedPayload(session, 'task reject', reason)}`);
        return;
      }
      const replaced = this._seatReplacedClause(rework);
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      // Filed under the current round, not a bumped one: this path opens no round, and a new number would tell the next
      // reviewer it was sent back once more than it was.
      appendReworkReason(ticket, { round: Number(ticket.reworkRound) || 1, by: session.name, reason });
      recordEvent(ticket, { at: ticket.lastActivityAt, kind: 'reject', by: session.name, followUp: true });
      this._armLoopWatch(team, ticket, 'rework delivered', rework.seat);
      ticketsStore.save(team.root, tickets);
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: ticket.assignee || rework.seat, body: `ticket ${ticket.id} follow-up must-fixes${replaced}` });
      log.info('intent', `task reject ${ticket.id} by ${session.name} → follow-up to ${rework.seat} (already open for rework)${replaced}`);
      reply(`ticket ${ticket.id} was already open for rework (round ${Number(ticket.reworkRound) || 1}) — `
        + `your must-fixes were delivered to ${rework.seat} as a follow-up, not as a new reopen${replaced}`);
    },

    _ticketRow(team, ticketId, { boardOnly = false } = {}) {
      const tickets = ticketsStore.loadForSave(team.root);
      const row = tickets.find((t) => t.id === ticketId);
      if (row || boardOnly) return row || null;
      try { return ticketsStore.archivedOffBoard(team.root, tickets).get(ticketId) || null; } catch { return null; }
    },

    _loadTicket(team, ticketId, opts) {
      try { return this._ticketRow(team, ticketId, opts); } catch { return null; }
    },

    _boardOwedKey(team, ticketId, step) {
      return [team.root, team.name, ticketId || '', step].join('\n');
    },

    _oweToBoard(team, ticketId, step, e, run) {
      if (!e || !e.boardUnread) throw e;
      if (!(this._boardOwed instanceof Map)) this._boardOwed = new Map();
      this._boardOwed.set(this._boardOwedKey(team, ticketId, step), run);
      log.warn('ticket', `${ticketId ? `ticket ${ticketId}` : `team ${team.name}`}: ${step} left to the next sweep, ${boardUnreadText(e)}`);
    },

    _runBoardOwed() {
      if (!(this._boardOwed instanceof Map) || !this._boardOwed.size) return;
      const due = [...this._boardOwed.values()];
      this._boardOwed.clear();
      for (const run of due) {
        Promise.resolve().then(run).catch((e) => log.error('ticket', `a step owed since the board could not be read failed: ${e && e.message ? e.message : String(e)}`));
      }
    },

    _loadBoardForId(team, ticketId) {
      const tickets = ticketsStore.loadForSave(team.root);
      if (!ticketId || tickets.some((t) => t && t.id === ticketId)) return tickets;
      return ticketsStore.restore(team.root, ticketId) ? ticketsStore.loadForSave(team.root) : tickets;
    },

    _notifyHandOfHold(team, ticketId, step, evidence) {
      try {
        const ticket = this._loadTicket(team, ticketId);
        if (!ticket) return;
        const seat = this._ticketAssigneeSeat(team, ticket);
        if (!seat || seat === team.lead) return;
        const dirLine = this._seatSideLine(team, ticket, seat);
        // The trailing sentence carries only what the `hand` recovery text does not state; its rework-round fact must not be restated beside it.
        const body = `[ticket ${ticketId} HELD] the loop stopped at: ${step}\n\n`
          + `EVIDENCE: ${defuseSenderLines(evidence)}\n\n`
          + (dirLine ? `${dirLine}\n` : '')
          + `${holdRecoveryText('hand', ticketId)}\n\n`
          + 'Nothing was torn down — your worktree, your branch and this seat are exactly as they were. '
          + 'The ticket was NOT rejected.';
        this._gatedDeliver(seat, 'ticket-loop', body, true,
          `[ticket ${ticketId} HELD] close with ${ticketCloseVerb(ticketId)}`, null, { ticketMessage: true });
      } catch (e) {
        log.error('ticket', `hold notice for ${ticketId} did not reach the hand: ${e.message}`);
      }
    },

    _notifyBoxHold(team, ticketId, suite, retrying = false) {
      try {
        const tag = `[ticket ${ticketId} HELD]`;
        const next = retrying
          ? `It retries by itself, queueing on the runner in turn behind jobs already there, up to ${BOX_RETRY_MAX} times within ${BOX_RETRY_WINDOW_MS / 60000} min, then stays held and tells you; to retry now, [agent:task verify ${ticketId}].`
          : boxHoldNext(suite.fallbackClass, ticketId, suite.fallback);
        const body = `${tag} the box did not decide (${suite.fallback}): ${defuseSenderLines(suite.fallbackWhy || 'no reason given')}. Not run on the home suite (${suite.holdWhy || 'fallback:hold'}).\n`
          + next;
        this._gatedDeliver(team.lead, 'ticket-loop', body, true, tag);
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} held: box did not decide (${suite.fallback})` });
      } catch (e) {
        log.error('ticket', `box hold notice for ${ticketId} did not reach the lead: ${e.message}`);
      }
    },

    _gateFallback(team) {
      const now = this._teamByName(team.name);
      const tr = (now || team).testRunner;
      return tr && tr.fallback === 'hold' ? 'hold' : 'home';
    },

    _homeStop(team, tr, cwd, opts, hostHeld = false) {
      const merge = !!(opts && opts.merge);
      if (merge && opts.kind === 'staging-check') return null;
      const stop = (why, heldCode, facts = {}) => ({ why, facts: { ...(merge ? { heldCode } : {}), ...facts } });
      if (merge && (hostHeld || (deps.hostHold && deps.hostHold.active()))) return stop('a restart is waiting on this host', 'restart');
      if (this._gateFallback(team) === 'hold') return stop('fallback:hold', 'runner-undecided');
      const holdWhy = homeArchHold(tr, deps.hostArch);
      if (holdWhy) return stop(holdWhy, 'runner-undecided', { holdWhy });
      const homeSpent = merge ? this._homeShownUnable(opts.site || cwd) : null;
      return homeSpent ? stop(homeSpent, 'runner-undecided', { homeSpent }) : null;
    },

    _homeShownUnable(site) {
      const file = this._suiteLedgerFile();
      if (!file) return null;
      const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } };
      const tree = real(site);
      const started = new Map();
      let spent = null;
      for (const f of [`${file}.1`, file]) {
        let text = '';
        try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
        for (const line of text.split('\n')) {
          let row = null;
          try { row = JSON.parse(line); } catch { continue; }
          if (!row || !row.id) continue;
          if (row.phase === 'start') {
            if (row.where === 'local' && row.scope === 'full' && row.tree && real(row.tree) === tree) started.set(row.id, Date.parse(row.startedAt));
            continue;
          }
          if (row.phase !== 'end' || !started.has(row.id)) continue;
          if (row.outcome === 'pass' || row.outcome === 'fail') spent = null;
          const at = Date.parse(row.endedAt);
          const ranMs = at - started.get(row.id);
          if (row.outcome === 'timeout' && ranMs >= TICKET_SUITE_TIMEOUT - TICKET_SUITE_LOCK_WAIT_MS) spent = { at, ranMs };
        }
      }
      if (!spent || Date.now() - spent.at >= HOME_SPENT_MS) return null;
      return `the last full run on this host in ${site} was killed after ${Math.round(spent.ranMs / 60000)} min at ${isoTime(spent.at)}`;
    },

    _announceHomeRun(team, ticket, box, { cwd, startedAt, opts }) {
      const merge = !!(opts && opts.merge);
      const kind = opts && opts.kind === 'staging-check' ? 'staging check' : opts && opts.kind === 'candidate' ? 'merge candidate' : opts && opts.preMerge ? 'pre-merge' : merge ? 'post-merge' : 'verify';
      const still = (opts && opts.site) || cwd;
      const since = Date.now();
      const limitMin = Math.ceil(TICKET_SUITE_TIMEOUT / 60000);
      this._stampHomeSuite(team, ticket.id, merge, { since, limitMin });
      try {
        const reason = box.hostHeld ? 'restart waiting' : box.fallback;
        const why = box.hostHeld ? 'a restart is waiting on this host' : box.why || 'no reason given';
        const inRoot = merge && kind !== 'merge candidate' && path.resolve(still) === path.resolve(String(team.root));
        const body = `the runner did not decide the ${kind} suite (${reason}) at ${new Date(since).toISOString()}, ${Math.round((since - Date.parse(startedAt)) / 60000)} min after the attempt began: ${defuseSenderLines(why)}.\n`
          + `The full suite now runs on this host in ${cwd}, limit ${limitMin} min. ${homeRunNext(kind, limitMin, opts)}`
          + (inRoot ? `\nDo not commit or merge anything in ${still} until the result arrives.` : '');
        const to = [{ lead: team.lead, tag: kind === 'staging check' ? '[staging check]' : `[ticket ${ticket.id}]` }];
        if (opts && opts.asker) to.push({ lead: opts.asker.lead, tag: `[ticket ${opts.asker.ticketId} MERGE HOLD]` });
        for (const { lead, tag } of to) {
          const r = this._gatedDeliver(lead, 'ticket-loop', `${tag} ${body}`, true, tag);
          if (!(r && (r.queued || r.parked))) log.error('ticket', `home run notice for ${ticket.id} did not reach ${lead === team.lead ? 'the lead' : lead}: ${(r && (r.error || r.held)) || 'unknown delivery failure'}`);
        }
      } catch (e) {
        log.error('ticket', `home run notice for ${ticket.id} did not reach the lead: ${e.message}`);
      }
    },

    _releaseBoxHold(ticket, by, cause) {
      recordEvent(ticket, { kind: 'verify-release', by, cause });
      delete ticket.verifyHold; delete ticket.boxHoldReason;
      if (cause !== 'auto-retry') delete ticket.boxRetry;
      if (cause !== 'home-bypass') delete ticket.homeBypass;
      delete ticket.verifyPhase;
      if (cause !== 'home-bypass') ticket.suiteProvenance = { ...suiteProvenanceOf(ticket), verify: null };
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
    },

    _boxHeld(t) {
      return !!t && t.state === 'done' && t.loopStep === 'verify' && !!t.verifyHold && t.verifyHold.step === BOX_HOLD_STEP;
    },

    _reverifyBoxHeld(team, cause) {
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        throw new Error(`the runner setting is saved, but tickets held at "${BOX_HOLD_STEP}" were not re-verified: ${e.message}`);
      }
      const own = this._ownRowFilter(team);
      const ids = [];
      for (const t of tickets) {
        if (!own(t) || !this._boxHeld(t)) continue;
        this._releaseBoxHold(t, 'ticket-loop', cause);
        ids.push(t.id);
      }
      if (!ids.length) return 0;
      ticketsStore.save(team.root, tickets);
      for (const id of ids) {
        log.info('intent', `verify re-entered for ${id}: the team no longer holds on an undecided box`);
        this._runTicketLoop(team, id);
      }
      return ids.length;
    },

    _cancelBoxRuns(team, cause = null, next = null, runner = null, only = null) {
      if (!team || !this._boxFlights || !this._boxFlights.size) return 0;
      let tickets = null;
      const reenter = [];
      let n = 0;
      const flights = [...this._boxFlights.values()].filter((flight) => !only || only.includes(flight));
      for (const flight of flights) {
        if (flight.root !== team.root || flight.team !== team.name) continue;
        if (flight.candidate && cause) continue;
        if (runner && (typeof flight.runnerOf !== 'function' || flight.runnerOf() !== runner)) continue;
        if (!tickets) {
          try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
            if (cause) this._oweToBoard(team, null, `box-run cancel (${cause}${runner ? `, ${runner}` : ''})`, e, () => this._cancelBoxRuns(team, cause, next, runner, flights));
            else log.warn('ticket', `team ${team.name}: box-run cancel left to the next sweep, ${boardUnreadText(e)}`);
            return n;
          }
        }
        const rowOf = (id) => tickets.find((t) => t && t.id === id);
        const current = flight.candidate
          ? [flight, ...(flight.mate ? [flight.mate] : [])].every(({ id, round }) => candidateUnderTest(rowOf(id)) && (Number(rowOf(id).reworkRound) || 0) === round)
          : verifyIsCurrent(rowOf(flight.id), flight.round);
        if (!cause && current) continue;
        flight.stop(cause || 'not-current');
        n += 1;
        if (cause && current && next) reenter.push(flight.id);
      }
      for (const id of reenter) {
        log.info('intent', `verify re-entered for ${id}: its box run was cancelled (${cause})`);
        this._runTicketLoop(next, id);
      }
      return n;
    },

    _taskVerify(session, team, intent, reply, ack = reply) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can re-verify a ticket`); return; }
      if (!intent.id) { reply('error: verify needs a ticket id — [agent:task verify <id>]'); return; }
      const reason = intent.home ? String(intent.body == null ? '' : intent.body).trim() : '';
      if (intent.home && !reason) { reply(`error: a home verify needs a reason — [agent:task verify ${intent.id} home] <reason>`); return; }
      if (reason.length > HOME_BYPASS_REASON_MAX) {
        reply(`error: a home verify reason is capped at ${HOME_BYPASS_REASON_MAX} characters; this one has ${reason.length}`);
        return;
      }
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      const atVerify = ticket.state === 'done' && ticket.loopStep === 'verify';
      if (atVerify && ticket.verifyHold && !this._boxHeld(ticket)) {
        reply(`error: ticket ${intent.id} is held at "${ticket.verifyHold.step}", not "${BOX_HOLD_STEP}". ${holdRecoveryText(ticket.verifyHold.recovery, intent.id)}`);
        return;
      }
      if (!this._boxHeld(ticket)) {
        const auto = intent.home && atVerify && ticket.boxRetry && ticket.boxRetry.inFlight;
        const state = auto ? 'on an automatic box retry' : atVerify ? 'already verifying' : `${ticket.state}${ticket.loopStep ? ` at ${ticket.loopStep}` : ''}`;
        const refusal = this._hasNoBranchSuite(team, ticket)
          ? `error: ticket ${intent.id} has no branch suite to run: under merge-lane review-first its full suite runs once, on the would-be merge, after an ACCEPT. It is waiting for ${this._reviewFirstWait(team, ticket)}`
          : `error: ticket ${intent.id} is ${state} — only a ticket held at "${BOX_HOLD_STEP}" can be ${intent.home ? 'sent through the home suite' : 're-verified'}`;
        if (atVerify || !(Number(ticket.reviewRound) || ticket.unreviewed || ticket.mergeWaiting || ticket.mergeError)) { reply(refusal); return; }
        return this._taskVerifyLanded(session, team, ticket, { home: !!intent.home, reason, refusal }, reply, ack).catch((e) => {
          log.warn('intent', `task verify ${intent.id} by ${session.name} failed: ${e.message}`);
          reply(`error: verify ${intent.id} failed: ${e.message}`);
        });
      }
      const toReview = reviewsBeforeSuite(team) && !ticket.staging;
      if (intent.home && !toReview) { this._taskVerifyHome(session, team, tickets, ticket, reason, reply, ack); return; }
      this._releaseBoxHold(ticket, session.name, 'task-verify');
      ticketsStore.save(team.root, tickets);
      log.info('intent', `task verify ${ticket.id} by ${session.name}`);
      ack(toReview
        ? `ticket ${ticket.id} goes to review with no suite first: the team's merge lane is review-first now (was held at "${BOX_HOLD_STEP}")`
        : `ticket ${ticket.id} re-verifying (was held at "${BOX_HOLD_STEP}")`);
      this._runTicketLoop(team, ticket.id);
    },

    async _taskUnhold(session, team, intent, reply, ack = reply) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can end a merge hold`); return; }
      const { id } = intent;
      if (!id) { reply('error: unhold needs a ticket id — [agent:task unhold <id>] <reason>'); return; }
      const reason = String(intent.body == null ? '' : intent.body).trim();
      if (!reason) { reply(`error: unhold needs a reason — [agent:task unhold ${id}] <reason>`); return; }
      if (reason.length > HOME_BYPASS_REASON_MAX) {
        reply(`error: an unhold reason is capped at ${HOME_BYPASS_REASON_MAX} characters; this one has ${reason.length}`);
        return;
      }
      const ticket = this._loadTicket(team, id);
      if (!ticket) { reply(`error: no ticket ${id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      const { target, key, record: found, error } = await this._heldTrunkOf(team, ticket);
      if (error) { reply(`error: ${error}; nothing was changed`); return; }
      if (!found) { reply(`error: ${target} is not held — nothing to end`); return; }
      if (this._holdRunning(key, found)) {
        reply(mergeHold.elsewhere(found)
          ? `error: the merge hold on ${target} belongs to ${holdOwnerOf(found)}, and unhold can end it only after its deadline, ${isoTime(found.owner.deadline)}; nothing was changed`
          : `error: ${target} is being verified right now (${holdRunLine(found)}), and a hold is not ended under a running verify; nothing was changed`);
        return;
      }
      const { record } = await this._normaliseDeadHold(key, found, (r) => this._holdRunning(key, r));
      if (!record) { reply(`error: ${target} is not held — nothing to end`); return; }
      const tip = await gitWorktree.revParse(team.root, key.ref).catch(() => null);
      const waiting = this._heldWaiters(key.file);
      const r = mergeHold.release(key, {
        how: 'override', by: session.name, tip, reason, ...(record.unreadable ? { team: team.name, ticket: id } : {}),
        when: (now) => (record.unreadable ? !!now.unreadable : now.state === 'unverified' && now.since === record.since),
      });
      if (!r.ok) { reply(`error: ${target} is still held: ${r.error}; nothing was changed`); return; }
      const parked = this._takeHeldMerges(key.file);
      this._recordTicketEvent(team.root, id, { kind: 'merge-hold-release', by: session.name, how: 'override', sha: tip, reason });
      log.info('intent', `task unhold ${id} by ${session.name}: the merge hold on ${key.ref} ended at ${tip}: ${oneLineOf(reason)}`);
      let settled = [];
      try {
        settled = await this._settleHold({
          key, merges: record.unreadable ? [] : record.merges, target, near: [team], actor: session.name, ended: { how: 'override', by: session.name, tip, reason },
        }, { waiting });
      } finally {
        for (const w of parked) w.run();
      }
      const was = record.unreadable ? 'an unreadable record' : `${(record.cause && record.cause.code) || record.state}, ${humanizeAge(Date.now() - record.since)}`;
      ack(`${target} is no longer held (was: ${was}). Recorded: ${session.name} at ${tip ? sha12(tip) : 'an unknown tip'} — "${oneLineOf(reason)}". `
        + `Settled: ${settled.join('; ') || 'none'}. Requeued: ${waiting.map((w) => w.ticketId).join(', ') || 'none'}.`);
    },

    _taskVerifyHome(session, team, tickets, ticket, reason, reply, ack) {
      const branch = (ticket.worktree || {}).branch;
      const sha = branch ? gitWorktree.revParseSync(team.root, branch) : null;
      if (!sha) { reply(`error: ticket ${ticket.id}: the head of ${branch || 'its branch'} could not be resolved — no home verify authorised`); return; }
      this._releaseBoxHold(ticket, session.name, 'home-bypass');
      ticket.homeBypass = { by: session.name, reason, at: new Date().toISOString(), sha };
      recordEvent(ticket, { kind: 'home-bypass', by: session.name, reason, sha });
      ticketsStore.save(team.root, tickets);
      log.info('intent', `task verify ${ticket.id} home by ${session.name} for ${sha.slice(0, 7)}: ${reason.replace(/\s+/g, ' ')}`);
      ack(`ticket ${ticket.id} verifying on the home suite for ${sha.slice(0, 7)} (was held at "${BOX_HOLD_STEP}")`);
      this._runTicketLoop(team, ticket.id);
    },

    _taskRetry(session, team, intent, reply, ack = reply) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can re-run an escalated ticket's step`); return; }
      if (!intent.id) { reply('error: retry needs a ticket id — [agent:task retry <id>]'); return; }
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      const id = ticket.id;
      const reviewer = this._liveReviewerSeat(team, ticket)
        || ((getPersistence().list() || []).find((e) => e && e.reviewTicket === id && e.reviewFor === team.lead && this.sessions.has(e.name)) || {}).name
        || null;
      if (reviewer) { reply(`error: ticket ${id} already has a reviewer running (${reviewer}) — its verdict lands on the ticket; nothing was re-run`); return; }
      if (ticket.state === 'done' && ticket.loopStep === 'verify' && !ticket.verifyHold) {
        reply(`error: ticket ${id} is already verifying — the loop carries it on by itself; nothing was re-run`);
        return;
      }
      const esc = ticket.state === 'done' ? openEscalation(ticket) : null;
      if (!esc) {
        reply(`error: ticket ${id} is not escalated (${ticket.state}${ticket.loopStep ? ` at ${ticket.loopStep}` : ''}) — task retry re-runs only a step the loop escalated; nothing was re-run${mergeHeldVerbs(ticket)}`);
        return;
      }
      const step = String(esc.step || '');
      const hold = ticket.loopStep === 'verify' && ticket.verifyHold ? ticket.verifyHold : null;
      const forced = step === REWORK_UNCHANGED_STEP && heldUnchanged(ticket);
      const verifyStep = forced || (!!hold && hold.step === step && hold.recovery === 'infra');
      if (ticket.mergeError && step === `merge: ${ticket.mergeError}` && CANDIDATE_RETRY_STEPS.includes(ticket.mergeError)) {
        this._retryMerge(team, tickets, ticket, session.name, step, reply, ack);
        return;
      }
      if (step !== RETRY_REVIEW_STEP && !verifyStep) {
        reply(`error: ticket ${id} escalated at "${step}", a step task retry does not re-run — it covers "${RETRY_REVIEW_STEP}", "${REWORK_UNCHANGED_STEP}", a verify that could not start, a merge whose test did not decide or could not be published, a merge that gave up waiting for the test lock, and a merge refused because the row did not match git or the team settings. ${this._retryElsewhere(ticket, step, hold)}`);
        return;
      }
      const report = ticket.done === 'report';
      const wt = ticket.worktree || {};
      const rerun = reviewsBeforeSuite(team) && !ticket.staging ? 'its git checks and its review diff run again before the review' : 'verify must run again — re-running from verify, not review';
      const head = report ? null : this._retryHead(team, wt);
      if (!report && !head) {
        reply(`error: ticket ${id}: its branch ${wt.branch || '(none recorded)'} or its tree ${wt.path || '(none recorded)'} is gone — there is nothing to run the step on; nothing was re-run`);
        return;
      }
      if (verifyStep) {
        if (forced) recordEvent(ticket, { kind: 'review-forced', by: session.name, reworkRound: Number(ticket.reworkRound) || 0 });
        this._retryFromVerify(team, tickets, ticket, session.name, step);
        ack(`ticket ${id} re-verifying from the recorded state (was escalated at "${step}")${forced ? '; one review is forced, changed or not' : ''}`);
        return;
      }
      const round = (Number(ticket.reviewRound) || 0) + 1;
      const entry = (Array.isArray(ticket.rounds) ? ticket.rounds : []).find((r) => r && Number(r.round) === round) || {};
      let diffPath = null;
      let deltaPath = null;
      if (!report) {
        const dest = this._hostTicketDir(team, ticket);
        const inDir = (f) => (dest.ok && f ? path.join(dest.dir, f) : null);
        diffPath = inDir(entry.diffFile);
        if (!diffPath || !fs.existsSync(diffPath)) {
          this._retryFromVerify(team, tickets, ticket, session.name, step);
          ack(`ticket ${id}: no review diff is recorded for round ${round}, so ${rerun}`);
          return;
        }
        if (entry.headSha !== head) {
          this._retryFromVerify(team, tickets, ticket, session.name, step);
          ack(`ticket ${id}: the head of ${wt.branch} moved since the escalation (${sha8(entry.headSha)} → ${sha8(head)}), so ${rerun}`);
          return;
        }
        const delta = inDir(entry.deltaFile);
        deltaPath = delta && fs.existsSync(delta) ? delta : null;
      }
      const claim = (rows, row) => {
        const now = Date.now();
        row.loopStep = 'review';
        row.verifyPhase = { phase: 'reviewer', since: now };
        row.lastActivityAt = now;
        row.nudgedAt = null;
        recordEvent(row, { kind: 'retry', by: session.name, step });
        ticketsStore.save(team.root, rows);
        log.info('intent', `task retry ${id} by ${session.name}: reviewer spawn re-run${report ? '' : ` on ${wt.branch} at ${head}`}`);
        ack(`ticket ${id} spawning its reviewer again on ${report ? 'its artifact set' : `${wt.branch} at ${sha8(head)}`} (was escalated at "${step}")`);
      };
      const unusable = report ? this._workRootUnusable() : null;
      if (unusable) { reply(`error: ${unusable.line} Ticket ${id}: no reviewer was spawned and nothing was re-run`); return; }
      if (report) { claim(tickets, ticket); this._spawnTicketReview(team, id, null, null, { round: Number(ticket.reworkRound) || 0 }); return; }
      let claimed = false;
      (async () => {
        const treeKey = await this._ticketTreeRefusal(team, ticket);
        if (treeKey) { reply(`error: ${rowRefusedText(id, treeKey)}; no reviewer was spawned and nothing was re-run`); return; }
        const rows = ticketsStore.loadForSave(team.root);
        const row = rows.find((t) => t.id === id);
        const still = row && row.state === 'done' ? openEscalation(row) : null;
        if (!still || still.at !== esc.at || still.step !== esc.step || this._retryHead(team, row.worktree || {}) !== head || this._liveReviewerSeat(team, row)) {
          reply(`error: ticket ${id} or its branch changed while its folder was checked; nothing was re-run`);
          return;
        }
        claim(rows, row);
        claimed = true;
        const target = await gitWorktree.mergeTargetFor(team, row).catch(() => null);
        const reviewBase = target ? await this._reviewBase(team, wt.baseSha, target, wt.branch) : wt.baseSha;
        this._spawnTicketReview(team, id, diffPath, deltaPath, { reviewBase, target, round: Number(row.reworkRound) || 0 });
      })().catch((e) => {
        if (!claimed) { reply(`error: task retry failed: ${e.message}`); return; }
        this._stampVerifyPhase(team, id, null);
        this._escalateTicket(team, id, RETRY_REVIEW_STEP, e && e.message ? e.message : String(e),
          'task retry re-ran the reviewer spawn; it threw before a reviewer started', { retry: true });
      });
    },

    _retryHead(team, wt) {
      if (!wt.branch || !wt.path) return null;
      let tree = false;
      try { tree = fs.statSync(wt.path).isDirectory(); } catch { tree = false; }
      return tree ? gitWorktree.revParseSync(team.root, wt.branch) : null;
    },

    _retryMerge(team, tickets, ticket, by, step, reply, ack) {
      const { id } = ticket;
      const { branch } = ticket.worktree || {};
      if (ticket.verdict !== 'ACCEPT' || ticket.closedOut || !branch || !gitWorktree.revParseSync(team.root, branch)) {
        reply(`error: ticket ${id} has no accepted branch left to merge (verdict ${ticket.verdict || 'none'}, branch ${branch || 'none recorded'}${ticket.closedOut ? ', closed out' : ''}); nothing was re-run`);
        return;
      }
      delete ticket.mergeError;
      delete ticket.mergeCandidate;
      delete ticket.mergeWaitingHold;
      delete ticket.escalationUndelivered;
      ticket.mergeWaiting = 'queued';
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      recordEvent(ticket, { kind: 'retry', by, step });
      ticketsStore.save(team.root, tickets);
      log.info('intent', `task retry ${id} by ${by}: merge of ${branch} re-run (was escalated at "${step}")`);
      ack(`ticket ${id}: the merge of ${branch} is queued again${ticket.staging ? '' : ' and its suite runs from zero'}, on the ACCEPT of round ${Number(ticket.reviewRound) || 1} (was escalated at "${step}")`);
      this._requeueMergeAtBoot(team, ticket, { note: `${by} retried it after "${step}"` });
    },

    _retryFromVerify(team, tickets, ticket, by, step) {
      delete ticket.runnerPid;
      delete ticket.runnerOwner;
      delete ticket.runnerRunId;
      ticket.loopStep = 'verify';
      ticket.suiteProvenance = { verify: null, postMerge: null };
      delete ticket.verifyPhase;
      delete ticket.verifyHold; delete ticket.boxHoldReason;
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      recordEvent(ticket, { kind: 'retry', by, step, from: 'verify' });
      ticketsStore.save(team.root, tickets);
      log.info('intent', `task retry ${ticket.id} by ${by}: verify re-run (was escalated at "${step}")`);
      this._runTicketLoop(team, ticket.id);
    },

    _retryElsewhere(ticket, step, hold) {
      const id = ticket.id;
      if (step === 'merge: unverified') return `This step is re-run by [agent:task verify ${id}], not by retry; [agent:task unhold ${id}] <reason> ends the hold without a run.`;
      if (step.startsWith('merge:')) return `A merge failure is not re-run by this verb: merge the branch yourself and then [agent:task accept ${id}], or send it back with [agent:task reject ${id}] <must-fixes>.`;
      if (hold && hold.step === step) return holdRecoveryText(hold.recovery, id);
      if (step === 'spec-undelivered' || step === 'redirect-undelivered') return `[agent:task assign ${id} <who>] dispatches it to a live seat again.`;
      if (step === 'rework not sent') return `The REWORK verdict is on the ticket but no hand has it: [agent:task reject ${id}] <must-fixes> sends it to the ticket's hand, or to a fresh one on the same branch and tree when that hand is gone. If the reply names no seat, [agent:task assign ${id} <who>] delivers it.`;
      return 'The escalation notice names what is owed for that step.';
    },

    _boxRetryNow() { return Date.now(); },

    _boxRetryRandom() { return Math.random(); },

    _boxRetryDelayMs(attempt, delays = BOX_RETRY_DELAY_MIN) {
      const min = delays[Math.min(Math.max(attempt, 1), delays.length) - 1];
      const r = Number(this._boxRetryRandom());
      const jitter = 0.8 + 0.4 * (Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5);
      return Math.round(min * 60000 * jitter);
    },

    _stampBoxRetry(team, ticketId, next) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!next) { if (!('boxRetry' in rec)) return; delete rec.boxRetry; } else rec.boxRetry = next;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `box retry stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _boxRetryAfterHold(team, ticketId, suite) {
      const now = this._boxRetryNow();
      const out = { outcome: 'notice' };
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return out;
        const prior = rec.boxRetry && rec.boxRetry.inFlight ? rec.boxRetry : null;
        const attempts = prior ? prior.attempts + 1 : 0;
        const refused = !!prior && /^runner refused the job: /.test(String(suite.fallbackWhy || ''));
        const retry = boxRetryAgain(suite.fallbackCode, suite.fallbackWhy, prior);
        const since = prior ? boxRetrySince(prior) : now;
        const inWindow = now - since < BOX_RETRY_WINDOW_MS;
        if (retry && attempts < BOX_RETRY_MAX && inWindow) {
          const nextAt = now + this._boxRetryDelayMs(attempts + 1);
          rec.boxRetry = {
            attempts, nextAt, lastEndedAt: now, inFlight: false, since,
            ...(suite.boxUnconfirmed ? { unconfirmed: suite.boxUnconfirmed } : {}),
            ...(prior && Array.isArray(prior.told) && prior.told.length ? { told: prior.told } : {}),
            ...(refused ? { refused: String(suite.fallbackWhy).slice(0, 400) } : {}),
          };
          if (refused) log.info('ticket', `auto box retry ${attempts}/${BOX_RETRY_MAX} for ${ticketId} refused by the runner: ${suite.fallbackWhy}; next attempt at ${new Date(nextAt).toISOString()}`);
          out.outcome = prior ? 'quiet' : 'scheduled';
        } else {
          delete rec.boxRetry;
          if (prior && retry) {
            Object.assign(out, { outcome: 'exhausted', attempts, waitedMs: now - since, cause: inWindow ? 'attempts' : 'limit' });
            if (!inWindow && suite.fallbackCode === 'queue-budget') out.last = 'queued';
          }
        }
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `box retry stamp for ${ticketId} failed: ${e.message}`);
      }
      return out;
    },

    _notifyBoxRetryExhausted(team, ticketId, { fallback, attempts, waitedMs, cause, last = null, notAdmitted = null }) {
      try {
        const tag = `[ticket ${ticketId} HELD]`;
        const tries = `${attempts} automatic box ${attempts === 1 ? 'retry' : 'retries'}`;
        const tail = last === 'queued' ? '; the last one was still queued on the runner and was cancelled'
          : notAdmitted ? `; the retry was not admitted: ${notAdmitted}` : '';
        const why = cause === 'limit'
          ? `the box did not decide (${fallback}) and automatic retries stopped at the ${BOX_RETRY_WINDOW_MS / 60000} min limit (${attempts} of ${BOX_RETRY_MAX} tried${tail})`
          : `${tries} did not decide (${fallback})`;
        const waited = `${Math.round(waitedMs / 60000)} min`;
        const body = `${tag} ${why}; it waited ${waited} in total. Try again with [agent:task verify ${ticketId}].`;
        this._gatedDeliver(team.lead, 'ticket-loop', body, true, tag);
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} held: ${why}, after ${waited}` });
      } catch (e) {
        log.error('ticket', `box retry notice for ${ticketId} did not reach the lead: ${e.message}`);
      }
    },

    _boxRetryDue(tickets, own, now) {
      return tickets
        .filter((t) => own(t) && t.boxRetry && this._boxHeld(t) && !t.boxRetry.inFlight && now >= t.boxRetry.nextAt)
        .sort((a, b) => a.boxRetry.lastEndedAt - b.boxRetry.lastEndedAt);
    },

    _boxRetryExpire(team, tickets, own, now) {
      const expired = [];
      for (const t of tickets) {
        if (!own(t) || !t.boxRetry || t.boxRetry.inFlight || !this._boxHeld(t)) continue;
        const waitedMs = now - boxRetrySince(t.boxRetry);
        if (waitedMs < BOX_RETRY_WINDOW_MS) continue;
        const na = t.boxRetry.notAdmitted;
        expired.push([t.id, {
          fallback: t.boxHoldReason || 'no box result', attempts: t.boxRetry.attempts, waitedMs, cause: 'limit',
          ...(na && na.reason ? { notAdmitted: na.reason } : {}),
        }]);
        delete t.boxRetry;
      }
      if (!expired.length) return true;
      try { ticketsStore.save(team.root, tickets); } catch (e) {
        log.error('ticket', `box retry limit stamp for ${team.name} failed: ${e.message}`);
        return false;
      }
      for (const [id, info] of expired) this._notifyBoxRetryExhausted(team, id, info);
      return true;
    },

    _boxRetryNotReady(p) {
      if (!p) return 'no suite client or runner on this node';
      const skipped = (p.pick && p.pick.skipped) || [];
      return skipped.length ? skipped.map((s) => `runner ${s.member} ${s.reason}`).join(', ') : 'no runner could take the job';
    },

    _boxRetryNotAdmitted(team, ids, reasons, now) {
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        log.error('ticket', `box retry admission stamp for ${team.name} failed: ${e.message}`);
        return;
      }
      const said = [];
      let changed = false;
      for (const t of tickets) {
        if (!ids.includes(t.id) || !t.boxRetry || t.boxRetry.inFlight || !this._boxHeld(t)) continue;
        const { key, text } = reasons(t);
        const told = Array.isArray(t.boxRetry.told) ? t.boxRetry.told : [];
        const na = t.boxRetry.notAdmitted;
        if (na && na.reason === text && told.includes(key)) continue;
        t.boxRetry = { ...t.boxRetry, notAdmitted: { reason: text, at: na && na.reason === text ? na.at : now } };
        if (!told.includes(key)) {
          t.boxRetry.told = [...told, key];
          said.push(`auto box retry ${t.boxRetry.attempts + 1}/${BOX_RETRY_MAX} for ${t.id} not admitted: ${text}`);
        }
        changed = true;
      }
      if (!changed) return;
      try { ticketsStore.save(team.root, tickets); } catch (e) {
        log.error('ticket', `box retry admission stamp for ${team.name} failed: ${e.message}`);
        return;
      }
      for (const line of said) log.info('ticket', line);
    },

    async _boxRetrySweep(team, now = this._boxRetryNow()) {
      if (!team || team.solo) return null;
      const tr = team.testRunner;
      if (!tr || !tr.peer || tr.gate !== 'on' || (tr.fallback !== 'hold' && !homeArchHold(tr, deps.hostArch))) return null;
      if (deps.hostHold && deps.hostHold.active()) return null;
      const own = this._ownRowFilter(team);
      let tickets = ticketsStore.loadForSave(team.root);
      if (!this._boxRetryExpire(team, tickets, own, now)) return null;
      const due = this._boxRetryDue(tickets, own, now);
      if (!due.length) return null;
      if (!this._boxRetryProbing) this._boxRetryProbing = new Set();
      const key = `${team.root}\0${team.name}`;
      if (this._boxRetryProbing.has(key)) return null;
      this._boxRetryProbing.add(key);
      let runner = null;
      let notReady = null;
      const confirmed = new Set();
      const pending = new Map();
      try {
        const def = this._shadowBox(team);
        const p = def === true ? null : await this._pickPool(tr, def, [], { claim: false, record: false, team });
        if (p && p.chosen) runner = p.chosen;
        else notReady = def === true ? 'the team has no box definition' : this._boxRetryNotReady(p);
        const client = runner && typeof deps.getSuiteClient === 'function' ? deps.getSuiteClient() : null;
        for (const t of runner ? due : []) {
          const u = t.boxRetry.unconfirmed;
          if (!u) continue;
          const c = client && typeof client.cancel === 'function'
            ? await Promise.resolve().then(() => client.cancel(u.peer, u.jobId, u.wire)).catch(() => null) : null;
          if (c && c.ok) confirmed.add(u.jobId);
          else pending.set(t.id, { jobId: u.jobId, error: (c && c.error) || 'no answer' });
        }
      } catch (e) {
        log.warn('ticket', `box retry readiness for ${team.name} failed: ${e && e.message ? e.message : e}`);
        runner = null;
        notReady = `the readiness check failed: ${e && e.message ? e.message : e}`;
      } finally {
        this._boxRetryProbing.delete(key);
      }
      const ids = due.map((t) => t.id);
      if (!runner) {
        this._boxRetryNotAdmitted(team, ids, () => ({ key: notReady, text: notReady }), now);
        return null;
      }
      if (pending.size) {
        this._boxRetryNotAdmitted(team, [...pending.keys()], (t) => {
          const u = pending.get(t.id);
          return { key: `unconfirmed ${u.jobId}`, text: `box job ${u.jobId} is not confirmed cancelled — ${u.error}` };
        }, now);
      }
      tickets = ticketsStore.loadForSave(team.root);
      const claimed = [];
      for (const t of this._boxRetryDue(tickets, own, now)) {
        if (!ids.includes(t.id) || pending.has(t.id)) continue;
        if (t.boxRetry.unconfirmed && !confirmed.has(t.boxRetry.unconfirmed.jobId)) continue;
        this._releaseBoxHold(t, 'ticket-loop', 'auto-retry');
        const { unconfirmed: _u, notAdmitted: _n, refused: _r, run: _run, ...rest } = t.boxRetry;
        t.boxRetry = { ...rest, inFlight: true };
        claimed.push(t);
      }
      if (!claimed.length) return null;
      ticketsStore.save(team.root, tickets);
      for (const t of claimed) {
        log.info('ticket', `auto box retry ${t.boxRetry.attempts + 1}/${BOX_RETRY_MAX} for ${t.id} on runner ${runner.peer}`);
        this._runTicketLoop(team, t.id);
      }
      return claimed[0].id;
    },

    _stampBoxRetryRun(team, ticketId, run) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec || !rec.boxRetry || !rec.boxRetry.inFlight) return;
        if (!run) { if (!('run' in rec.boxRetry)) return; const { run: _run, ...rest } = rec.boxRetry; rec.boxRetry = rest; }
        else rec.boxRetry = { ...rec.boxRetry, run: { ...(rec.boxRetry.run || {}), ...run } };
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `box retry run stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampVerifyHold(team, ticketId, hold, event = null) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!hold) { if (!('verifyHold' in rec)) return; delete rec.verifyHold; delete rec.boxHoldReason; }
        else {
          // Evidence is truncated: tickets.json is rewritten on every ticket write and runner or git error text is unbounded;
          // the escalation message keeps the full text.
          const ev = String(hold.evidence == null ? '' : hold.evidence);
          rec.verifyHold = { ...hold, evidence: ev.length > 400 ? `${ev.slice(0, 400)}…` : ev };
          if (hold.step === BOX_HOLD_STEP) rec.boxHoldReason = (FALLBACK_CODES[hold.code] || { reason: 'unknown' }).reason;
          else delete rec.boxHoldReason;
          // A new escalation starts a new stall episode; a leftover `nudgedAt` would put its first alarm on a rung it never climbed.
          rec.lastActivityAt = Date.now();
          rec.nudgedAt = null;
          if (event) recordEvent(rec, event);
          recordEvent(rec, { at: rec.lastActivityAt, kind: 'verify-hold', by: 'ticket-loop', step: String(hold.step == null ? '' : hold.step) });
        }
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `verify hold stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampConflictHeld(team, ticketId, held) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        rec.conflictHeld = held;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `conflict hold stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    async _slowTestsOwned(team, ticket, names, preMergeBase) {
      const wanted = (names || []).map((n) => String(n)).filter(Boolean);
      if (!wanted.length) return [];
      const wt = (ticket && ticket.worktree) || {};
      const branch = wt.branch;
      if (!branch) return [];
      if (preMergeBase !== undefined) return this._slowTestsOwnedFrom(team, branch, wanted, preMergeBase || wt.baseSha || null);
      const target = await gitWorktree.mergeTargetFor(team, ticket).catch(() => null);
      const mb = target
        ? await gitWorktree.mergeBase(team.root, target, branch).catch((e) => ({ ok: false, error: e.message }))
        : { ok: false, error: 'no merge target resolved' };
      let base = mb && mb.ok ? mb.sha : null;
      if (!base) {
        base = wt.baseSha || null;
        log.info('ticket', `slow gate: no merge-base of ${target || '(no trunk)'} and ${branch} (${(mb && mb.error) || 'unknown'}) — scoping ${ticket && ticket.id} by recorded base ${base || '(none)'}`);
      }
      return this._slowTestsOwnedFrom(team, branch, wanted, base);
    },

    async _slowTestsOwnedFrom(team, branch, wanted, base) {
      if (!base) return [];
      const d = await gitWorktree.diffNames(team.root, base, branch, TEST_ROOTS.map((r) => `${r}/`))
        .catch(() => ({ ok: false, names: null }));
      if (!d || !d.ok || !Array.isArray(d.names) || !d.names.length) return [];
      const owned = new Set();
      for (const rel of d.names) {
        const f = await gitWorktree.fileAt(team.root, branch, rel).catch(() => ({ ok: false, text: null }));
        if (!f || !f.ok || typeof f.text !== 'string') continue;
        for (const n of wanted) if (f.text.includes(n)) owned.add(n);
      }
      return wanted.filter((n) => owned.has(n));
    },

    _killRunner(pid, sig = 'SIGKILL') {
      // `> 0` is load-bearing: kill(-0) signals our own process group, and a stubbed child's pid shape is not guaranteed.
      if (!(pid > 0)) return false;
      try { process.kill(-pid, sig); } catch {
        try { process.kill(pid, sig); } catch {}
      }
      return true;
    },

    _stopVerifySuite(team, ticketId, cause) {
      const run = this._suiteStops && this._suiteStops.get(`${team.root}\0${ticketId}`);
      return !!(run && run.stop(cause));
    },

    _reapRunner(ticketId, pid, runId = null, why = null) {
      if (!(pid > 0) || pid === process.pid) return false;
      try { process.kill(pid, 0); } catch { return false; }
      this._killRunner(pid);
      log.info('ticket', `ticket ${ticketId}: killed the abandoned suite runner ${pid}`);
      if (runId) this._ledgerReapEnd(runId, why);
      return true;
    },

    _suiteLedgerFile() {
      return typeof REGISTRY_DIR === 'string' && REGISTRY_DIR ? path.join(REGISTRY_DIR, 'logs', 'suite-runs.jsonl') : '';
    },

    _ledgerReapEnd(runId, why) {
      const file = this._suiteLedgerFile();
      if (!file) return false;
      try {
        let started = false;
        for (const f of [`${file}.1`, file]) {
          let text = '';
          try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
          for (const line of text.split('\n')) {
            if (!line.includes(runId)) continue;
            let rec = null;
            try { rec = JSON.parse(line); } catch { continue; }
            if (rec && rec.id === runId && rec.phase === 'end') return false;
            if (rec && rec.id === runId && rec.phase === 'start') started = true;
          }
        }
        if (!started) return false;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${JSON.stringify({
          id: runId, phase: 'end', outcome: 'killed', reason: `the ticket loop stopped an abandoned run: ${why || 'no reason given'}`,
          pass: null, fail: null, tests: null, endedAt: new Date().toISOString(), durationMs: null,
        })}\n`);
        return true;
      } catch (e) {
        log.error('ticket', `suite ledger end for run ${runId} failed: ${e.message}`);
        return false;
      }
    },

    _stampRunnerPid(team, ticketId, pid, only = null, runId = null) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (pid) { rec.runnerPid = pid; rec.runnerOwner = RUNNER_OWNER; if (runId) rec.runnerRunId = runId; else delete rec.runnerRunId; }
        else if (!('runnerPid' in rec) || (only != null && rec.runnerPid !== only)) return;
        else { delete rec.runnerPid; delete rec.runnerOwner; delete rec.runnerRunId; }
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `runner pid stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampSuiteAfterAccept(team, ticketId, on) {
      const tickets = ticketsStore.loadForSave(team.root);
      const rec = tickets.find((t) => t.id === ticketId);
      if (!rec || !!rec.suiteAfterAccept === on) return;
      if (on) rec.suiteAfterAccept = true;
      else delete rec.suiteAfterAccept;
      ticketsStore.save(team.root, tickets);
    },

    _hasNoBranchSuite(team, t) {
      if (t.staging || t.done === 'report' || t.closedOut) return false;
      return t.state === 'open' ? reviewsBeforeSuite(team) : t.state === 'done' && !!t.suiteAfterAccept;
    },

    _reviewFirstWait(team, t) {
      if (t.state === 'open') return 'its hand to close it';
      if (t.loopStep === 'verify') return 'its review diff, then its reviewer';
      if (t.loopStep === 'review') return `the verdict of review round ${(Number(t.reviewRound) || 0) + 1}`;
      const step = this._ticketStepReader(team)(t);
      if (step.code === 'stopped') return `you (${step.text})`;
      return `${mergeIsWaiting(t) ? 'its merge' : 'its next step'} (${step.text})`;
    },

    _stampSuiteSlow(team, ticketId, names) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!names || !names.length) { if (!('suiteSlow' in rec)) return; delete rec.suiteSlow; } else rec.suiteSlow = names.slice(0, 20).map((n) => String(n).slice(0, 200));
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `suite slow stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _suiteProvenance(suite) {
      const s = suite || {};
      const b = s.box || {};
      if (s.held) {
        return {
          at: new Date().toISOString(), decidedBy: null, outcome: 'held', totals: null, treeHash: b.treeHash || null, runner: null, jobId: b.jobId || null,
          definitionHash: b.definitionHash || null, image: b.image || null,
          fallback: s.fallback || null, fallbackCode: s.fallbackCode ?? null, fallbackClass: s.fallbackClass ?? null,
        };
      }
      const home = s.decidedBy !== 'box';
      return {
        at: new Date().toISOString(), decidedBy: home ? 'home' : 'box', outcome: s.ran ? (s.green ? 'pass' : 'fail') : 'error',
        totals: s.totals || null, treeHash: b.treeHash || null, runner: home ? null : b.runner || null, jobId: b.jobId || null,
        definitionHash: b.definitionHash || null, image: b.image || null,
        fallback: home ? s.fallback || null : null, fallbackCode: home ? b.fallbackCode ?? null : null, fallbackClass: home ? b.fallbackClass ?? null : null,
        ...(home && s.bypass ? { bypass: { ...s.bypass } } : {}),
      };
    },

    _stampSuiteProvenance(team, ticketId, which, suite) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        rec.suiteProvenance = { ...suiteProvenanceOf(rec), [which]: suite ? this._suiteProvenance(suite) : null };
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `suite provenance stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampOwnVerify(team, ticketId, row) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        rec.ownVerify = row;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `own-scope verify stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampSuiteRemeasured(team, ticketId, first) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!first) { if (!('suiteRemeasured' in rec)) return; delete rec.suiteRemeasured; }
        else {
          const names = String(first.failing || '');
          rec.suiteRemeasured = {
            first: String(first.summary || ''),
            firstFailing: names.length > 400 ? `${names.slice(0, 400)}…` : names,
            at: Date.now(),
          };
        }
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `suite re-measure stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampFlakyFirstRun(team, ticketId, first) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec || (!first && !('flakyFirstRun' in rec))) return;
        if (first) {
          const names = first.failingNames && first.failingNames.length ? first.failingNames : [failingOf(first)];
          rec.flakyFirstRun = { names: names.slice(0, 3).map((n) => oneLineOf(n).slice(0, 120)), count: names.length, at: Date.now() };
        } else delete rec.flakyFirstRun;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `flaky first run stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampVerifyPhase(team, ticketId, phase) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (!phase) { if (!('verifyPhase' in rec)) return; delete rec.verifyPhase; } else rec.verifyPhase = phase;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `verify phase stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampHomeSuite(team, ticketId, merge, home) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (merge) {
          if (rec.mergeWaiting !== 'merging' && rec.mergeWaiting !== 'testing-candidate') return;
          if (home) rec.mergeWaitingHome = home;
          else delete rec.mergeWaitingHome;
        } else {
          if (!rec.verifyPhase || rec.verifyPhase.phase !== 'suite') return;
          rec.verifyPhase = { ...rec.verifyPhase, home };
        }
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `home suite stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _stampMerged(team, ticketId, sha) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        rec.mergedAt = Date.now();
        recordEvent(rec, { at: rec.mergedAt, kind: 'merged', by: 'ticket-loop', sha: String(sha == null ? '' : sha) });
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `merged stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    async _standingMerge(team, tip, base) {
      if (!tip || !base || typeof gitWorktree.git !== 'function') return null;
      const r = await gitWorktree.git(team.root, ['log', '--first-parent', '--reverse', '--format=%H%x1f%P%x1f%ct%x1f%B%x1e', base, `^${tip}`], { maxBuffer: 64 * 1024 * 1024 })
        .catch(() => null);
      if (!r || !r.ok) return null;
      const commits = r.stdout.split('\x1e').map((s) => s.replace(/^\n/, '')).filter(Boolean).map((s) => {
        const [sha, parents, ct, ...body] = s.split('\x1f');
        return { sha, parents: String(parents || '').split(' ').filter(Boolean), at: Number(ct) * 1000, body: body.join('\x1f') };
      });
      const sha = standingMergeOf(commits, tip);
      const at = sha ? commits.find((c) => c.sha === sha).at : NaN;
      return sha ? { sha, at: Number.isFinite(at) && at > 0 ? at : null } : null;
    },

    _stampRoundFile(team, ticketId, round, field, value) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec || !Array.isArray(rec.rounds)) return;
        const entry = rec.rounds.find((r) => r && Number(r.round) === Number(round));
        if (!entry) return;
        entry[field] = value;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `${field} stamp for ${ticketId} r${round} failed: ${e.message}`);
      }
    },

    _stampRoundEvidence(team, ticketId, round, evidence) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        const entry = rec && Array.isArray(rec.rounds) ? rec.rounds.find((r) => r && Number(r.round) === Number(round)) : null;
        if (!entry) return;
        Object.assign(entry, evidence, { specSha: specShaOf(rec) });
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `evidence stamp for ${ticketId} r${round} failed: ${e.message}`);
      }
    },

    _stampMergeMsgFile(team, ticketId, basename) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        rec.mergeMsgFile = basename;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        log.error('ticket', `mergeMsgFile stamp for ${ticketId} failed: ${e.message}`);
      }
    },

    _setLoopStep(team, ticketId, step, { strict = false } = {}) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec) return;
        if (step) rec.loopStep = step; else delete rec.loopStep;
        rec.lastActivityAt = Date.now();
        rec.nudgedAt = null;
        ticketsStore.save(team.root, tickets);
      } catch (e) {
        if (strict && e.boardUnread) throw e;
        log.error('ticket', `loopStep ${step} for ${ticketId} failed: ${e.message}`);
      }
    },

    // Shared by the loop's pre-check and the write so they cannot disagree; taskDir is agent-written spec text, so it goes
    // through `teamCost.resolveTaskDir`'s confinement (`~` and `..` would escape the projects root).
    _hostTicketDir(team, ticket, { byId = false } = {}) {
      const own = projectDirFor(REGISTRY_DIR, team.root);
      if (byId && !ticket.taskDir) {
        const id = String(ticket.id || '');
        if (!/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(id)) return { ok: false, dir: null, error: `ticket id "${id}" cannot name a directory` };
        return { ok: true, dir: path.join(own, 'tasks', id), base: own, error: null };
      }
      const projectsRoot = path.join(REGISTRY_DIR, 'projects');
      let taskDir = null;
      try {
        taskDir = teamCost.resolveTaskDir({
          taskDir: ticket.taskDir,
          projectDir: own,
          projectsRoot,
          homedir: os.homedir(),
          workRoot: seatWorkRoot({ seatFolderSplit, getWorkRoot }),
        });
      } catch (e) {
        return { ok: false, dir: null, error: `task dir refused: ${e.message}` };
      }
      if (!taskDir) {
        return { ok: false, dir: null, error: `ticket ${ticket.id} has no resolvable task dir to write the diff into (taskDir: ${ticket.taskDir || 'none'})` };
      }
      const base = path.join(projectsRoot, path.relative(projectsRoot, taskDir).split(path.sep)[0]);
      return { ok: true, dir: taskDir, base, error: null };
    },

    _seatTicketDir(team, ticket, opts) {
      const host = this._hostTicketDir(team, ticket, opts);
      const base = host.ok ? seatWorkRoot({ seatFolderSplit, getWorkRoot }) : null;
      if (!base) return host;
      const work = host.base === projectDirFor(REGISTRY_DIR, team.root) ? workDirFor(base, team.root) : path.join(base, path.basename(host.base));
      return { ...host, dir: path.join(work, path.relative(host.base, host.dir)), base };
    },

    _seatDirApart(team, ticket, opts) {
      const seat = this._seatTicketDir(team, ticket, opts);
      if (!seat.ok || seat.dir === this._hostTicketDir(team, ticket, opts).dir) return null;
      return ticketFiles.openable(seat) ? seat.dir : null;
    },

    _recordedFolderIsNow(team, ticket) {
      const seat = this._seatTicketDir(team, ticket, { byId: true });
      const was = ticket.artifact && ticket.artifact.dir;
      return seat.ok && typeof was === 'string' && path.isAbsolute(was) && ticketFiles.sameFolder(was, seat.dir);
    },

    _recordMoved(team, ticket) {
      return !!seatWorkRoot({ seatFolderSplit, getWorkRoot }) && !!ticket.artifact
        && this._seatTicketDir(team, ticket, { byId: true }).ok && !this._recordedFolderIsNow(team, ticket);
    },

    _askOldFolder(team, ticket, ask) {
      const host = this._hostTicketDir(team, ticket, { byId: true });
      const seat = this._seatTicketDir(team, ticket, { byId: true });
      if (!host.ok || seat.dir === host.dir) return null;
      const folders = { from: host.dir, to: seat.dir };
      try { return { ...folders, answer: ask(host) }; } catch (e) {
        log.warn('ticket', `ticket ${ticket.id}: the folder seats used before could not be listed (${e.reason || e.refused || e.code || 'unread'})`);
        return { ...folders, answer: null };
      }
    },

    _oldSeatFiles(team, ticket) {
      const old = this._askOldFolder(team, ticket, (host) => {
        const { files, refused } = ticketFiles.list(host, { skip: OLD_FOLDER_LOOP_FILE_RE, max: ARTIFACT_MAX_FILES, quiet: true });
        return files.length + refused.length;
      });
      return old && { from: old.from, to: old.to, count: old.answer };
    },

    _oldFolderHasSeatFile(team, ticket) {
      return this._askOldFolder(team, ticket, (host) => ticketFiles.holdsAny(host, { skip: OLD_FOLDER_LOOP_FILE_RE }));
    },

    _folderMark(ticket, old) {
      const marked = (Array.isArray(ticket.events) ? ticket.events : []).some((e) => e && e.kind === FOLDER_MOVED);
      return marked ? null : { kind: FOLDER_MOVED, by: 'ticket-loop', files: old.count };
    },

    _oldFolderLine(team, ticket) {
      const old = this._oldFolderHasSeatFile(team, ticket);
      return old && old.answer !== false
        ? `Files written for this ticket before seats got their own work folder are in ${old.from}: read them there, write only in the new folder.\n` : '';
    },

    _oldJournalClause(team, ticket) {
      const host = this._hostTicketDir(team, ticket, { byId: true });
      try { return host.ok && fs.lstatSync(path.join(host.dir, 'JOURNAL.md')).isFile() ? ` (an older one is in ${host.dir}: read it there, write only in the new folder)` : ''; } catch { return ''; }
    },

    // The `rule ?` guard looks redundant with ticketTaskDirLine's own gate but must stay: without it a `~` or absolute pointer emits a bare TASK DIR line.
    _ticketTaskDirRender(team, ticket) {
      const raw = String((ticket && ticket.taskDir) || '').trim();
      const split = !!seatWorkRoot({ seatFolderSplit, getWorkRoot });
      if (!raw && !(split && ticket && ticket.done === 'report')) return { dir: null, rule: '', line: '' };
      let dest = null;
      try { dest = this._seatTicketDir(team, ticket, { byId: split }); } catch { dest = null; }
      if (!dest || !dest.ok) return { dir: null, rule: '', line: '' };
      if (split) {
        const oldLine = () => this._oldFolderLine(team, ticket);
        return { dir: dest.dir, rule: SEAT_DIR_RULE, get line() { return seatDirLine(dest.dir) + oldLine(); } };
      }
      const rule = taskDirRuleClause(raw);
      return {
        dir: dest.dir,
        rule,
        line: rule ? ticketTaskDirLine(dest.dir, raw) : '',
      };
    },

    _seatSideDir(team, ticket, seat) {
      return seatWorkRoot({ seatFolderSplit, getWorkRoot }) && !this._isRemoteSeat(seat) ? this._ticketTaskDirRender(team, ticket).dir : null;
    },

    _seatSideLine(team, ticket, seat) {
      return this._seatSideDir(team, ticket, seat) ? this._ticketTaskDirRender(team, ticket).line : '';
    },

    _ownTicketLine(team, ticket, sender) {
      const line = this._seatSideLine(team, ticket, sender);
      return line && this._ticketAssigneeSeat(team, ticket) === sender ? `\n${line.trimEnd()}` : '';
    },

    // One file per ticket and round, not the digest's shared last.txt: an unattended second writer would overwrite another
    // ticket's failure and a hand would read it as its own.
    async _writeTicketSuiteFailure(team, ticket, suite, round = (Number(ticket.reviewRound) || 0) + 1) {
      const dest = this._hostTicketDir(team, ticket);
      if (!dest.ok) return { ok: false, path: null, error: dest.error };
      const body = String((suite && suite.output) || '').trim();
      // An empty capture is reported, never written: an empty file reads as the runner having said nothing.
      if (!body) return { ok: false, path: null, error: 'the run produced no captured output to preserve' };
      // Millisecond resolution only discriminates; the existsSync loop below closes the name.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const stem = path.join(dest.dir, `suite-failure-${ticket.id}${round == null ? '' : `-r${round}`}-${stamp}`);
      let file = `${stem}.txt`;
      for (let n = 2; n < 100 && fs.existsSync(file); n++) file = `${stem}-${n}.txt`;
      // `head` comes from the run's pre-run capture, not a re-read: a report-time read names a commit that landed mid-run as the measured one.
      // The re-read is only the fallback for a suite carrying no `head`.
      const head = (suite && suite.head !== undefined && suite.head !== null)
        ? suite.head
        : await gitWorktree.currentBranch((suite && suite.cwd) || '').catch(() => null);
      // `ok:true` with a null head is reachable (`currentBranch` tolerates a failed rev-parse), so the missing sha is stated, not left blank.
      const headSha = head && head.ok ? String(head.head || '').slice(0, 12) : '';
      const headLine = head && head.ok && headSha
        ? `${head.branch} ${headSha}`
        : `${(head && head.branch) || (ticket.worktree && ticket.worktree.branch) || 'unknown'} (commit unresolved)`;
      // Its own line, not a suffix on `# head:`, which readers grep for the tree that ran; absent on an unmoved run so it is noticed.
      const endSha = suite && suite.headEnd && suite.headEnd.ok
        ? String(suite.headEnd.head || '').slice(0, 12) : '';
      const movedLine = suite && suite.head && headSha && endSha && endSha !== headSha
        ? [`# moved: HEAD was ${headSha} when this run was queued and ${endSha} when it finished — `
          + 'the lock wait sits between, so neither is proof of what the suite measured']
        : [];
      // `# start:` is the instant carried out of `_runTicketSuite`, not a fresh clock read: a value minted here would always read as zero elapsed.
      // Omitted when the suite object never ran.
      const startLine = suite && suite.startedAt ? [`# start: ${suite.startedAt}`] : [];
      const header = [
        `# clodex ticket loop — preserved output of the FAILING suite run for ${ticket.id}.`,
        `# tree:  ${(suite && suite.cwd) || 'unknown'}`,
        `# head:  ${headLine}`,
        ...movedLine,
        ...startLine,
        `# when:  ${new Date().toISOString()}`,
        `# count: ${(suite && suite.summary) || 'unknown'}`,
        '',
      ].join('\n');
      try {
        ticketFiles.put(dest, path.basename(file), `${header}${body}\n`, { aside: true });
      } catch (e) {
        return { ok: false, path: null, error: e.message };
      }
      return { ok: true, path: file, error: null };
    },

    _writeTicketDiff(team, ticket, text, headSha = null, reviewBase = null) {
      const dest = this._hostTicketDir(team, ticket);
      if (!dest.ok) return { ok: false, path: null, round: null, prevHeadSha: null, error: dest.error };
      const round = (Number(ticket.reviewRound) || 0) + 1;
      const rounds = Array.isArray(ticket.rounds) ? ticket.rounds : [];
      const prev = rounds.find((r) => r && Number(r.round) === round - 1);
      const prevHeadSha = (prev && typeof prev.headSha === 'string' && prev.headSha) || null;
      const file = path.join(dest.dir, `review-${ticket.id}-r${round}.diff`);
      try {
        ticketFiles.put(dest, path.basename(file), text);
      } catch (e) {
        return { ok: false, path: file, round, prevHeadSha, error: e.message };
      }
      this._stampRoundFile(team, ticket.id, round, 'diffFile', path.basename(file));
      this._stampRoundEvidence(team, ticket.id, round, headSha ? { headSha: String(headSha), reviewBase: reviewBase ? String(reviewBase) : null } : { reviewBase: null });
      this._noteHead('diff', team, ticket.id, round, headSha);
      return { ok: true, path: file, round, prevHeadSha, error: null };
    },

    async _writeTicketDelta(team, ticket, round, prevHeadSha, branch) {
      const none = { ok: false, path: null };
      if (!prevHeadSha || !branch || Number(round) < 2) return none;
      this._stampRoundFile(team, ticket.id, round, 'deltaFile', null);
      const dest = this._hostTicketDir(team, ticket);
      if (!dest.ok) return none;
      const file = path.join(dest.dir, `review-${ticket.id}-r${round}.delta.diff`);
      const dropStale = () => {
        try { ticketFiles.drop(dest, path.basename(file)); } catch (e) {
          if (e.code !== 'ENOENT') {
            log.error('ticket', `ticket ${ticket.id} r${round}: stale delta unlink failed: ${e.message}`);
          }
        }
        this._stampRoundFile(team, ticket.id, round, 'deltaFile', null);
        return none;
      };
      const d = await gitWorktree.diffText(team.root, prevHeadSha, branch)
        .catch((e) => ({ ok: false, text: null, error: e.message }));
      if (!d.ok || !d.text || !d.text.trim()) {
        log.info('ticket', `ticket ${ticket.id} r${round}: no delta diff written (${d.ok ? 'empty range' : d.error})`);
        return dropStale();
      }
      try {
        ticketFiles.put(dest, path.basename(file), d.text);
      } catch (e) {
        log.error('ticket', `ticket ${ticket.id} r${round}: delta diff write failed: ${e.message}`);
        return e.refused ? none : dropStale();
      }
      this._stampRoundFile(team, ticket.id, round, 'deltaFile', path.basename(file));
      return { ok: true, path: file };
    },

    _artifactFiles(where, split) {
      return ticketFiles.list(where, { skip: split ? null : ARTIFACT_LOOP_FILE_RE, max: ARTIFACT_MAX_FILES });
    },

    _snapshotArtifacts(team, ticket, { write = false, round = (Number(ticket.reviewRound) || 0) + 1 } = {}) {
      const where = this._seatTicketDir(team, ticket, { byId: true });
      if (!where.ok) {
        return { ok: false, recovery: 'spec', error: `ticket ${ticket.id} has no usable artifact dir (taskDir: ${ticket.taskDir || 'none'}): ${where.error}`,
          tried: 'resolved the artifact dir; nothing snapshotted, no reviewer spawned' };
      }
      const dir = where.dir;
      const report = String(ticket.report == null ? '' : ticket.report).trim();
      const host = this._hostTicketDir(team, ticket, { byId: true });
      const split = host.dir !== dir;
      const reportName = `REPORT-${ticket.id}-r${round}.md`;
      if (write && report) {
        try {
          ticketFiles.put(host, reportName, `${report}\n`);
        } catch (e) {
          return { ok: false, recovery: 'infra', error: `the report could not be written as the artifact ${path.join(host.dir, reportName)}: ${e.message}`,
            tried: 'tried to write the task done report into the artifact dir; no reviewer spawned' };
        }
      }
      let files;
      let refused;
      let copy = null;
      try {
        ({ files, refused } = this._artifactFiles(where, split));
        if (split && report) copy = ticketFiles.hashFile(host, reportName);
      } catch (e) {
        return { ok: false, recovery: e.hand ? 'hand' : 'infra', error: `the artifact set under ${dir} could not be read: ${e.message}`,
          tried: 'walked the artifact dir; no reviewer spawned' };
      }
      if (!files.length && !copy) {
        const named = refused.length ? `; refused: ${refused.slice(0, 20).map((f) => `${f.path} (${f.reason})`).join(', ')}` : '';
        return { ok: false, recovery: 'hand', error: `no artifact to review: ${dir} holds no file and the report text is blank${named}`,
          tried: 'snapshotted the artifact dir; nothing closed, no reviewer spawned' };
      }
      const lines = (set) => [...set.map((f) => `${f.path}\0${f.sha256}\n`), ...refused.map((f) => `${f.path}\0refused\0${f.reason}\n`)].join('');
      const digest = sha256Of(`${lines(files)}${copy ? `\0report\0${copy.sha256}\n` : ''}`);
      const handed = split ? files : files.filter((f) => !isReportCopy(ticket.id, f.path));
      const evidence = { artifactFiles: handed.length, artifactSha: sha256Of(lines(handed)), reportSha: sha256Of(report) };
      if (write) {
        const manifest = `.artifact-r${round}.json`;
        try {
          ticketFiles.put(host, manifest, JSON.stringify({ ticket: ticket.id, round, dir, digest, files,
            ...(refused.length ? { refused } : {}), ...(copy ? { report: copy } : {}) }, null, 2));
        } catch (e) {
          return { ok: false, recovery: 'infra', error: `the artifact snapshot ${path.join(host.dir, manifest)} could not be written: ${e.message}`,
            tried: 'hashed the artifact set; no reviewer spawned' };
        }
        const tickets = ticketsStore.loadForSave(team.root);
        const row = tickets.find((t) => t.id === ticket.id);
        if (row) {
          row.artifact = { dir, round, files: files.length, digest };
          ticketsStore.save(team.root, tickets);
        }
        ticket.artifact = { dir, round, files: files.length, digest };
      }
      return { ok: true, dir, round, files, refused, digest, evidence };
    },

    _artifactScope(team, ticket) {
      const a = ticket.artifact;
      if (!a || !a.dir) return null;
      const host = this._hostTicketDir(team, ticket, { byId: true });
      if (!host.ok) return null;
      const hostDir = host.dir;
      const dir = seatWorkRoot({ seatFolderSplit, getWorkRoot }) ? this._seatTicketDir(team, ticket, { byId: true }).dir : a.dir;
      const old = this._oldSeatFiles(team, ticket);
      const read = (round) => {
        try {
          const snap = JSON.parse(ticketFiles.readText(host, `.artifact-r${round}.json`));
          return snap && snap.ticket === ticket.id ? { files: snap.files || [], refused: snap.refused || [], report: snap.report || null } : null;
        } catch { return null; }
      };
      const { files, refused, report } = read(a.round) || { files: [], refused: [], report: null };
      let changed;
      if (Number(a.round) > 1) {
        const prev = read(Number(a.round) - 1);
        if (prev) {
          const before = new Map(prev.files.map((f) => [f.path, f.sha256]));
          const now = new Set(files.map((f) => f.path));
          const barred = new Set(refused.map((f) => f.path));
          changed = [
            ...files.filter((f) => before.get(f.path) !== f.sha256).map((f) => ({ path: f.path, kind: before.has(f.path) ? 'modified' : 'added' })),
            ...prev.files.filter((f) => !now.has(f.path)).map((f) => ({ path: f.path, kind: barred.has(f.path) ? 'refused' : 'removed' })),
          ];
        } else changed = null;
      }
      return { dir, round: a.round, digest: a.digest, count: a.files, files: files.slice(0, ARTIFACT_SCOPE_LIST_MAX), ...(changed !== undefined ? { changed } : {}),
        ...(refused.length ? { refused: refused.slice(0, ARTIFACT_SCOPE_LIST_MAX), refusedCount: refused.length } : {}),
        ...(hostDir !== dir ? { hostDir } : {}), ...(old && old.count !== 0 ? { old: { dir: old.from, count: old.count } } : {}), ...(report ? { report } : {}) };
    },

    _holdMovedRecord(team, ticket, opts) {
      const old = this._oldSeatFiles(team, ticket);
      this._holdArtifact(team, ticket.id, `the set under review was recorded for another folder than the one this ticket has now, so no review of it counts. ${oldFolderText(old)}`,
        { tried: 'the recorded folder was compared with the one derived now; nothing was closed', ...opts, event: this._folderMark(ticket, old) });
    },

    _holdArtifact(team, ticketId, evidence, { step = ARTIFACT_STEP, recovery = 'hand', after = 'the reviewer returned ACCEPT', event = null, tried = 'the artifact set was re-hashed before closing and nothing was closed' } = {}) {
      this._setLoopStep(team, ticketId, 'verify');
      this._stampVerifyHold(team, ticketId, { step, at: Date.now(), evidence: String(evidence), recovery }, event);
      this._escalateTicket(team, ticketId, step, evidence,
        `${after}; ${tried}`,
        { keepHold: true, recovery: holdRecoveryText(recovery, ticketId), retry: recovery === 'infra' });
      if (recovery === 'hand') this._notifyHandOfHold(team, ticketId, step, evidence);
    },

    _holdUnchangedRework(team, ticket, was, now) {
      const { id } = ticket;
      const told = openEscalation(ticket);
      const file = was.verdictFile ? path.basename(String(was.verdictFile)) : null;
      const compared = ticket.done === 'report'
        ? `the artifact set of ${now.artifactFiles} file(s), ${now.artifactSha}${now.artifactFiles ? '' : `, and the report text, ${now.reportSha}`}`
        : `the branch tip ${now.headSha} on the review base ${now.reviewBase}`;
      const evidence = `the REWORK verdict of review round ${was.round} still stands (${file || 'its verdict file was not saved'}): ${compared} and the spec are what that round reviewed`;
      this._stampVerifyPhase(team, id, null);
      this._stampVerifyHold(team, id, { step: REWORK_UNCHANGED_STEP, at: Date.now(), evidence, recovery: 'unchanged' });
      if (told && told.step === REWORK_UNCHANGED_STEP) {
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${id}: closed again with nothing changed — held again, not escalated twice` });
        log.info('ticket', `ticket ${id}: unchanged since the REWORK of round ${was.round} again; its escalation stands`);
        return;
      }
      this._escalateTicket(team, id, REWORK_UNCHANGED_STEP, evidence, 'compared this close with what that round reviewed; no reviewer spawned, no verdict landed', {
        keepHold: true,
        recovery: holdRecoveryText('unchanged', id),
        quoted: [
          `STANDING MUST-FIX (review round ${was.round}):\n${was.mustFix ? defuseSenderLines(was.mustFix) : '(none could be extracted; the verdict file has them)'}`,
          `REPORT OF THIS CLOSE:\n${defuseSenderLines(ticket.report)}`,
        ],
      });
    },

    _reportTreeOf(ticket) {
      const wt = ticket && ticket.done === 'report' ? ticket.worktree : null;
      return wt && wt.path ? wt : null;
    },

    async _reportTreeState(team, ticket) {
      const { path: dir, branch, baseSha } = ticket.worktree;
      const no = (error) => ({ ok: false, error: `the work tree ${dir} of ${ticket.id} could not be read, so whether it is clean is not known: ${error}` });
      const past = async (cwd, ref) => {
        const c = await gitWorktree.commitsOnBranch(cwd, ref, baseSha);
        if (!c.ok) throw new Error(c.error);
        if (c.base !== String(baseSha).trim()) throw new Error(`the fork point ${baseSha} no longer resolves`);
        return c.count;
      };
      const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
      const cut = (n) => (n.length > REPORT_TREE_NAME_MAX ? `${quotedPaths([n.slice(0, REPORT_TREE_NAME_MAX)])}…` : quotedPaths([n]));
      try {
        if (!branch || !baseSha) return no('the ticket records no branch or no fork point');
        const files = await gitWorktree.uncommittedIn(dir);
        if (!files.ok) return no(files.error);
        const onBranch = await past(team.root, branch);
        const onHead = await past(dir, 'HEAD');
        const found = [];
        if (onBranch) found.push({ what: `${many(onBranch, 'commit')} past the fork point`, detail: `git log --oneline ${sha12(baseSha)}..${branch}` });
        else if (onHead) found.push({ what: `${many(onHead, 'commit')} past the fork point on its checked-out HEAD`, detail: `git log --oneline ${sha12(baseSha)}..HEAD` });
        for (const [names, one] of [[files.staged, 'staged file'], [files.changed, 'changed tracked file'], [files.untracked, 'untracked path']]) {
          if (!names.length) continue;
          const more = names.length - REPORT_TREE_LIST_MAX;
          found.push({ what: many(names.length, one), detail: names.slice(0, REPORT_TREE_LIST_MAX).map(cut).join(', ') + (more > 0 ? ` and ${more} more` : '') });
        }
        return { ok: true, found };
      } catch (e) {
        return no(e && e.message ? e.message : String(e));
      }
    },

    _reportTreeText(ticket, found) {
      return [`the work tree ${ticket.worktree.path} of this report-only ticket is not clean: ${found.map((f) => f.what).join(', ')}`,
        ...found.map((f) => `- ${f.what}: ${f.detail}`)].join('\n');
    },

    async _closeOutReportTree(team, ticketId, digest) {
      const before = this._ticketRow(team, ticketId);
      if (!before) return null;
      const tree = await this._reportTreeState(team, before);
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === ticketId);
      const same = (k) => (Number(ticket[k]) || 0) === (Number(before[k]) || 0);
      if (!ticket || ticket.state !== 'done' || ticket.acceptedAt || !same('reviewRound') || !same('reworkRound')) {
        log.info('ticket', `ticket ${ticketId} moved while its tree was read before the close-out — left alone`);
        return null;
      }
      if (!tree.ok || tree.found.length) {
        this._holdArtifact(team, ticketId, tree.ok ? this._reportTreeText(ticket, tree.found) : tree.error,
          { step: REPORT_TREE_STEP, recovery: tree.ok ? 'hand' : 'infra', tried: `before the close-out the loop ${REPORT_TREE_TRIED}` });
        return null;
      }
      const r = await this._closeOutMergedTicket(team, ticket, tickets, { by: 'ticket-loop', note: `artifact ${digest.slice(0, 8)} reviewed` });
      if (!r.ok && !r.reopened) {
        this._gatedDeliver(team.lead, 'ticket-loop', `[ticket ${ticketId}] its artifacts were accepted; the cleanup of its work tree did not finish: ${r.text}`, false, `[ticket ${ticketId} close-out]`);
      }
      return r;
    },

    _landReportAccept(team, ticketId, landedOn = null) {
      return this._landArtifactAccept(team, ticketId, landedOn).catch((e) => {
        const why = e && e.message ? e.message : String(e);
        log.error('ticket', `ticket ${ticketId}: artifact accept failed: ${why}`);
        let treed = true;
        try { treed = !!this._reportTreeOf(this._ticketRow(team, ticketId)); } catch (err) { log.warn('ticket', `ticket ${ticketId}: ${boardUnreadText(err)}, so its lead is told`); }
        if (!treed && !(e && e.boardUnread)) return;
        this._escalateTicket(team, ticketId, 'accept: close-out', `the close-out of its accepted artifacts threw: ${why}`,
          'the reviewer returned ACCEPT; the close-out did not finish', { recovery: `[agent:task accept ${ticketId}] runs the close-out again.` });
      });
    },

    async _landArtifactAccept(team, ticketId, landedOn = null) {
      const key = `${team.root}\0${ticketId}`;
      (this._verifyLooped || (this._verifyLooped = new Set())).add(key);
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        this._oweToBoard(team, ticketId, 'landing of its accepted artifacts', e, () => {
          if (landedOn) return this._landReportAccept(team, ticketId, landedOn);
          this._verifyLooped.delete(key);
        });
        return null;
      }
      const ticket = tickets.find((t) => t.id === ticketId);
      if (!ticket || (landedOn && this._acceptAbandonedWhy(ticket, landedOn))) return null;
      const unusable = this._workRootUnusable();
      if (unusable) {
        this._holdArtifact(team, ticketId, unusable.line, { recovery: 'infra', tried: 'the seat work folder was checked, the artifact set was not read and nothing was closed' });
        return null;
      }
      if (this._recordMoved(team, ticket)) {
        this._holdMovedRecord(team, ticket);
        return null;
      }
      const was = ticket.artifact && ticket.artifact.digest ? ticket.artifact : null;
      const snap = this._snapshotArtifacts(team, ticket, was ? { round: Number(was.round) || 1 } : {});
      const now = snap.ok ? snap.digest : null;
      if (!was || now !== was.digest) {
        this._holdArtifact(team, ticketId, was
          ? `artifact changed during review (${was.digest.slice(0, 8)} → ${now ? now.slice(0, 8) : 'none'}) — task done again to re-review`
          : 'no artifact snapshot is recorded on this ticket, so the ACCEPT binds to nothing — task done again to re-review');
        return null;
      }
      if (this._reportTreeOf(ticket)) return this._closeOutReportTree(team, ticketId, now);
      return this._closeOutBranchless(team, ticket, tickets, { by: 'ticket-loop', note: `artifact ${now.slice(0, 8)} reviewed` });
    },

    // Spawn through `_handleTeamReview`, never hand-rolled: the reviewTicket seed that routes the verdict back lives there.
    async _reviewBase(team, baseSha, target, branch) {
      const mb = await gitWorktree.mergeBase(team.root, target, branch, { all: true }).catch(() => null);
      if (!mb || !mb.ok || !Array.isArray(mb.shas) || mb.shas.length !== 1 || mb.sha === baseSha) return baseSha;
      const anc = await gitWorktree.isMerged(team.root, baseSha, mb.sha).catch(() => null);
      return anc && anc.ok && anc.merged ? mb.sha : baseSha;
    },

    _spawnTicketReview(team, ticketId, diffPath, deltaPath = null, { omitted = [], reviewBase = null, target = null, round = null, owed = false } = {}) {
      let ticket;
      try {
        ticket = this._ticketRow(team, ticketId);
        const unmarked = verifyIsCurrent(ticket, round);
        if (!ticket || (owed && (ticket.state !== 'done' || (Number(ticket.reworkRound) || 0) !== round
          || !(unmarked || ticket.loopStep === 'review') || this._liveReviewerSeat(team, ticket)))) return;
        if (unmarked) this._setLoopStep(team, ticketId, 'review', { strict: true });
      } catch (e) {
        this._oweToBoard(team, ticketId, 'reviewer spawn', e, () => this._spawnTicketReview(team, ticketId, diffPath, deltaPath, { omitted, reviewBase, target, round, owed: true }));
        return;
      }
      const reviewing = (Number(ticket.reviewRound) || 0) + 1;
      const entry = (Array.isArray(ticket.rounds) ? ticket.rounds : []).find((r) => r && Number(r.round) === reviewing);
      const diffed = ticket.done === 'report' ? null : this._notedHead('diff', team, ticketId, reviewing);
      if (diffed && (!entry || entry.headSha !== diffed)) {
        const evidence = `${rowRefusedText(ticketId, 'head-moved')}. The diff ends at ${sha12(diffed)}${entry ? '' : ', and the row has no entry for this round'}`;
        this._stampVerifyPhase(team, ticketId, null);
        this._setLoopStep(team, ticketId, 'verify');
        this._stampVerifyHold(team, ticketId, { step: HEAD_MOVED_STEP, at: Date.now(), evidence, recovery: 'infra' });
        this._escalateTicket(team, ticketId, HEAD_MOVED_STEP, evidence, 'compared the commit git gave for the diff with the row; no reviewer spawned',
          { keepHold: true, recovery: holdRecoveryText('infra', ticketId), retry: true });
        return HEAD_MOVED_STEP;
      }
      const artifact = ticket.done === 'report' ? this._artifactScope(team, ticket) : null;
      if (ticket.done === 'report' && (!artifact || this._recordMoved(team, ticket))) {
        const after = 'no reviewer was spawned';
        this._stampVerifyPhase(team, ticketId, null);
        if (artifact) this._holdMovedRecord(team, ticket, { after });
        else {
          const host = this._hostTicketDir(team, ticket, { byId: true });
          this._holdArtifact(team, ticketId, host.ok ? 'no artifact snapshot is recorded on this ticket' : `ticket ${ticketId} has no usable artifact dir: ${host.error}`,
            { recovery: host.ok ? 'hand' : 'spec', after, tried: 'read the recorded artifact set; nothing was closed' });
        }
        return ARTIFACT_STEP;
      }
      const suiteLater = !!ticket.suiteAfterAccept && ticket.done !== 'report';
      const ready = suiteLater ? 'the review diff was written, and no suite has run on the branch' : 'verify passed and the diff was written';
      const leadSession = this.sessions.get(team.lead);
      if (!leadSession) {
        this._stampVerifyPhase(team, ticketId, null);
        this._escalateTicket(team, ticketId, 'review: spawn',
          `the team lead ${team.lead} has no live session to spawn a reviewer from`,
          `${ready}; no reviewer spawned`, { retry: true });
        return;
      }
      // Uses the hand's renderer: a raw relative taskDir lands in the stale `tasks/` decoy of the reviewer's checkout,
      // and `buildReviewScope` has no raw fallback by design.
      const taskDirRender = this._ticketTaskDirRender(team, ticket);
      const readDirs = artifact ? (artifact.hostDir ? [this._seatDirApart(team, ticket, { byId: true }), artifact.hostDir] : [artifact.dir]) : [path.dirname(diffPath), this._seatDirApart(team, ticket)];
      const scope = artifact
        ? buildReviewScope({ ticket, taskDir: artifact.dir, artifact })
        : buildReviewScope({ ticket, diffPath, deltaPath, taskDir: taskDirRender.dir, taskDirRule: taskDirRender.rule, omitted, reviewBase, target, sentBackBy: ticket.sentBackBy || null,
          suiteState: suiteLater ? SUITE_AFTER_ACCEPT : SUITE_GREEN, ownTotals: suiteLater ? ownRunTotals(ticket.report) : null });
      this._handleTeamReview(leadSession, scope, {
        ticketId,
        addDirs: readDirs.filter(Boolean),
        attach: artifact ? [] : [diffPath, ...(deltaPath ? [deltaPath] : [])],
        template: ticket.reviewerTemplate || null,
        onReply: (msg) => {
          const m = String(msg == null ? '' : msg);
          // An unbriefed reviewer arrives on the SUCCESS reply, so it needs its own test; the error branch never sees it.
          if (/boots UNBRIEFED/.test(m)) {
            this._stampVerifyPhase(team, ticketId, null);
            // keepHold: the seat spawned and carries reviewTicket, so a late verdict still lands on the ticket instead of reaching the lead as raw text.
            this._escalateTicket(team, ticketId, 'review: spawn', m,
              `${suiteLater ? ready : 'verify passed, the diff was written'} and a reviewer seat WAS spawned — but without its role prompt it may never emit a verdict`,
              { keepHold: true });
            return;
          }
          if (/^error:/i.test(m)) {
            this._stampVerifyPhase(team, ticketId, null);
            this._escalateTicket(team, ticketId, 'review: spawn', m,
              `${ready}; the reviewer spawn was refused`, { retry: true });
            return;
          }
          this._stampVerifyPhase(team, ticketId, null);
          log.info('intent', `ticket ${ticketId} review spawned: ${m}`);
        },
      });
    },

    // Deliver before clearing `loopStep`: clearing first drops the ticket from the sweep's in-flight test, so an undelivered escalation is never surfaced.
    // keepHold is for arms whose reviewer seat is live: releasing the hold there makes its later verdict fail `_landVerdictOnTicket`'s guard.
    _escalateTicket(team, ticketId, step, evidence, tried, { keepHold = false, recovery = null, retry = false, quoted = [] } = {}) {
      try {
        this._recordTicketEvent(team.root, ticketId, { kind: 'escalated', by: 'ticket-loop', step: String(step) });
        let goneHand = null;
        try { goneHand = this._goneHandOf(team, this._loadTicket(team, ticketId)); } catch (e) { log.warn('ticket', `ticket ${ticketId}: hand liveness not read: ${e.message}`); }
        const body = [
          `[ticket ${ticketId} ESCALATED] the loop stopped at: ${step}`,
          '',
          `EVIDENCE: ${defuseSenderLines(evidence)}`,
          `ALREADY TRIED: ${defuseSenderLines(tried)}`,
          ...quoted.flatMap((q) => ['', q]),
          '',
          NOTHING_TORN_DOWN,
          ...(goneHand ? [`Its hand ${goneHand} is no longer live: [agent:task reject ${ticketId}] <what to fix> starts a fresh one on the same branch and tree.`] : []),
          ...(recovery ? ['', `RECOVERY: ${recovery}`] : []),
          ...(retry ? ['', `To run this step again: [agent:task retry ${ticketId}]`] : []),
        ].join('\n');
        let disposition = null;
        let returned = false;
        let released = null;
        const onDisposition = (d) => {
          disposition = d || 'injected';
          if (!returned || disposition !== 'parked') return;
          log.info('ticket', `ticket ${ticketId} escalation at ${step} parked for ${team.lead} after the queue returned`);
          if (keepHold || !released) return;
          try {
            const tickets = ticketsStore.loadForSave(team.root);
            const rec = tickets.find((t) => t.id === ticketId);
            if (!rec || rec.state !== 'done' || rec.loopStep || rec.acceptedAt || rec.closedOut) return;
            rec.loopStep = released;
            ticketsStore.save(team.root, tickets);
            released = null;
            this._watchParkedEscalation(team, ticketId);
          } catch (e) {
            log.error('ticket', `ticket ${ticketId} late-parked escalation could not re-hold: ${e.message}`);
          }
        };
        const r = this._gatedDeliver(team.lead, 'ticket-loop', body, true, `[ticket ${ticketId} ESCALATED]`, onDisposition, { parkBehindQueue: true });
        returned = true;
        const parked = !!(r && (r.parked || (r.queued && disposition === 'parked')));
        const reached = !!(r && r.queued) && !parked;
        // Keep the undelivered-hold and keepHold reasons as separate branches: only an undelivered escalation is a failure to log.
        if (reached) {
          if (!keepHold) {
            released = (this._loadTicket(team, ticketId) || {}).loopStep || null;
            this._setLoopStep(team, ticketId, null);
          }
        } else if (parked) {
          if (!keepHold) this._watchParkedEscalation(team, ticketId);
          log.info('ticket', `ticket ${ticketId} escalation at ${step} parked for ${team.lead}`);
        } else {
          const why = (r && (r.error || r.held)) || 'unknown delivery failure';
          const parked = this._stampEscalationUndelivered(team, ticketId, step, body);
          log.error('ticket', parked
            ? `ticket ${ticketId} escalation at ${step} did NOT reach ${team.lead} (${why}) — stamped escalationUndelivered so the stall sweep re-surfaces it once ${team.lead} is reachable`
            : `ticket ${ticketId} escalation at ${step} did NOT reach ${team.lead} (${why}) — loopStep kept so the watchdog re-surfaces it`);
        }
        this._broadcast('ipc-message', { type: 'task', from: 'ticket-loop', to: team.lead, body: `ticket ${ticketId} escalated: ${step}` });
        log.info('intent', `ticket ${ticketId} escalated at ${step}: ${evidence}`);
      } catch (e) {
        log.error('ticket', `escalation for ${ticketId} failed: ${e.message}`);
      }
    },

    _watchParkedEscalation(team, ticketId) {
      const lead = this.sessions.get(team.lead);
      if (!lead && !(typeof this._ctxGapHold === 'function' && this._ctxGapHold(team.lead))) return;
      let rec = null;
      try { rec = ticketsStore.read(team.root).find((t) => t.id === ticketId) || null; } catch {}
      if (!rec || !rec.loopStep) return;
      let watches;
      if (lead) watches = lead._parkedEscalations || (lead._parkedEscalations = new Map());
      else {
        const gap = this._gapEscalations || (this._gapEscalations = new Map());
        if (!gap.has(team.lead)) gap.set(team.lead, new Map());
        watches = gap.get(team.lead);
      }
      watches.set(ticketId, { team, step: rec.loopStep });
    },

    _releaseDrainedEscalations(s) {
      if (typeof parkedTexts !== 'function') return;
      const texts = parkedTexts(PENDING_DIR, s.name);
      for (const [ticketId, { team, step }] of Array.from(s._parkedEscalations)) {
        const tag = `[ticket ${ticketId} ESCALATED]`;
        if (texts.some((t) => t.includes(tag))) continue;
        s._parkedEscalations.delete(ticketId);
        let rec = null;
        try { rec = ticketsStore.read(team.root).find((t) => t.id === ticketId) || null; } catch {}
        if (!rec || rec.loopStep !== step) continue;
        this._setLoopStep(team, ticketId, null);
        log.info('ticket', `ticket ${ticketId} parked escalation drained by ${s.name} — loopStep ${step} released`);
      }
    },

    // Never resolve through `_ticketAssigneeSeat` (first live seat in map order) and never bill the lead's whole-project ledger.
    // A declared unknown costs one row; a guessed seat publishes a foreign ledger that nothing downstream can tell from a measurement.
    _costSeatResolve(team, ticket) {
      const mintedFor = (entry) => mintedForTicket(entry, ticket);
      const at = (name, attribution) => {
        const entry = (name && getPersistence().get(name)) || null;
        // Keep the name when the record is gone: it is still the join key to the seat's other artifacts.
        if (!entry) return { seatName: name || null, entry: null, attribution: 'unknown' };
        return { seatName: name, entry, attribution: mintedFor(entry) ? attribution : 'seat-lifetime' };
      };
      const assignee = ticket && ticket.assignee;
      if (!assignee) return { seatName: null, entry: null, attribution: 'unknown' };
      const isRole = !!(team.roles && Object.prototype.hasOwnProperty.call(team.roles, assignee));
      if (!isRole) {
        // A delivery-time pin names the dead seat once a sibling holding the degraded role closes the ticket,
        // so billing it publishes the wrong seat's lifetime ledger; resolve to unknown instead.
        const closedBy = ticket.closedBy;
        if (ticket.role && closedBy && closedBy !== team.lead && closedBy !== assignee
            && matchSeatRole(team, closedBy) === ticket.role) {
          return { seatName: null, entry: null, attribution: 'unknown' };
        }
        // The lead closing a replay-inherited ticket skips the closer test above, and replay stamps deliveredTo without re-pinning,
        // so a deliveredTo that disagrees with the pin is the only sign another seat did the work.
        const deliveredSeat = ticket.deliveredTo && ticket.deliveredTo.seat;
        if (deliveredSeat && deliveredSeat !== assignee) {
          return { seatName: null, entry: null, attribution: 'unknown' };
        }
        return at(assignee, 'seat');
      }
      const closedBy = ticket.closedBy;
      // deliveredTo only falsifies: its absence is not disagreement, since most closed tickets lack it.
      const delivered = ticket.deliveredTo && ticket.deliveredTo.seat;
      if (closedBy && closedBy !== team.lead && matchSeatRole(team, closedBy) === assignee
          && !(delivered && delivered !== closedBy)) {
        return at(closedBy, 'role-closer');
      }
      return { seatName: null, entry: null, attribution: 'unknown' };
    },

    _costSeatFor(team, ticket) {
      const r = this._costSeatResolve(team, ticket);
      const stamps = (ticket && Array.isArray(ticket.seatReplacements)) ? ticket.seatReplacements : [];
      const ids = entrySessionIds(r.entry);
      if (!stamps.length || !r.entry) return { ...r, sessionIds: ids };
      const seen = new Set(ids);
      for (const stamp of stamps) {
        const prev = stamp && stamp.prev;
        if (!prev || prev === r.seatName) continue;
        let rec = null;
        try { rec = getPersistence().get(prev); } catch { rec = null; }
        if (!rec) return { seatName: r.seatName, entry: null, attribution: 'unknown', sessionIds: [] };
        for (const id of entrySessionIds(rec)) if (!seen.has(id)) { seen.add(id); ids.push(id); }
      }
      return { ...r, sessionIds: ids };
    },

    // Written even with an empty ledger: the waste counters must record a ticket that burned a worktree and produced nothing.
    _writeTicketCost(team, ticket) {
      if (!ticket || ticket.promotion) return;
      const dest = this._hostTicketDir(team, ticket, { byId: true });
      if (!dest.ok) { log.info('intent', `COST.json refused for ${ticket.id}: ${dest.error}`); return; }
      setImmediate(async () => {
        try {
          const { seatName, entry, attribution, sessionIds } = this._costSeatFor(team, ticket);
          const seatResolved = !!entry;
          let totals = null;
          try {
            totals = JSON.parse(fs.readFileSync(path.join(getUserDataPath(), 'wire-totals.json'), 'utf8'));
          } catch { /* no ledger yet — the rollup degrades to its waste half */ }
          const ledger = teamCost.sumSessions(totals, sessionIds);
          ledger.ids = sessionIds;

          // The record's tree counts only for attribution 'seat'; on any other resolution it is whatever the seat holds now
          // and would report another branch's commits.
          const wt = ticket.worktree || (attribution === 'seat' && entry && entry.worktree) || null;
          let commits = null;
          let commitsBase = null;
          if (wt && wt.branch) {
            try {
              const r = await gitWorktree.commitsOnBranch(team.root, wt.branch, wt.baseSha || null);
              if (r && typeof r.count === 'number') { commits = r.count; commitsBase = r.base || null; }
            } catch { /* a git failure costs the commit count, not the record */ }
          }

          let orphans = null;
          try {
            const listed = await gitWorktree.listWorktrees(team.root);
            if (listed && listed.ok) {
              orphans = teamCost.orphanedCheckouts({
                worktrees: listed.worktrees,
                records: getPersistence().list(),
                // git prints realpath'd paths while records keep the path as created (/tmp vs /private/tmp); a raw compare calls a live tree an orphan.
                real: (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } },
              });
            }
          } catch { /* sweep failure costs counter (b), not the record */ }

          const rec = teamCost.costRecord({
            // `seat` is the resolved name: a role-assigned ticket's assignee ('hand') names no seat and cannot join to the spend.
            ticket: { ...ticket, assignee: seatName || null, wireLabel: (entry && entry.wireLabel) || null },
            team: team.name, ledger, worktree: wt, commits, commitsBase,
            orphans, seatResolved, attribution,
          });
          ticketFiles.put(dest, teamCost.COST_FILE, JSON.stringify(rec, null, 2));
          this._appendTeamLedger(team, teamCost.ticketLedgerRow(rec));
        } catch (e) {
          log.info('intent', `COST.json not written for ${ticket && ticket.id}: ${e.message}`);
        }
      });
    },

    _taskReject(session, team, intent, reply, ack = reply) {
      const reason = String(intent.body == null ? '' : intent.body).trim();
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can reject a ticket${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      if (!intent.id) { reply(`error: reject needs a ticket id — [agent:task reject <id>] <reason>${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      if (!reason) { reply('error: reject needs a reason — [agent:task reject <id>] <what to fix>'); return; }
      const tickets = this._loadBoardForId(team, intent.id);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(`${foreign}${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      if (ticket.promotion) { reply(`${this._promotionReworkRefusal(ticket, 'reject')}${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      if (candidatePublishing(ticket)) { reply(`${publishingRefusal('reject', ticket.id)}${this._spillRejectedPayload(session, 'task reject', reason)}`); return; }
      if (ticket.state !== 'done') {
        if (ticket.state === 'open' && Number(ticket.reworkRound) > 0) {
          this._taskRejectFollowUp(session, team, tickets, ticket, reason, reply);
          return;
        }
        reply(`error: reject reopens a DONE ticket; ${intent.id} is ${ticket.state}${this._spillRejectedPayload(session, 'task reject', reason)}`);
        return;
      }
      const wasClosedOut = !!ticket.closedOut;
      const wasAccepted = !!ticket.acceptedAt;
      const underTest = candidateUnderTest(ticket);
      ticket.state = 'open';
      recordEvent(ticket, { kind: 'reject', by: session.name });
      ticket.closedAt = null;
      ticket.closedBy = null;
      // Drop closedOut on reopen: `ticketTerminalReason` reads it and would refuse a reminder binding on the rework round.
      delete ticket.closedOut;
      // Drop loopClosedOut and the accept stamp: `_finishAccept` writes both on tree-keeping arms, and left behind they make
      // `task accept` a no-op on the next round's tree.
      delete ticket.loopClosedOut;
      delete ticket.acceptedAt;
      delete ticket.acceptedBy;
      delete ticket.acceptNote;
      delete ticket.closeOutError;
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      ticket.reworkRound = (Number(ticket.reworkRound) || 0) + 1;
      // Append after the bump: the reason belongs to the round it opens, not the one that just ended.
      appendReworkReason(ticket, { round: ticket.reworkRound, by: session.name, reason });
      // Reopening ends the loop's hold as accept does: a stale step would let a late verdict land on a ticket the lead sent back.
      delete ticket.loopStep;
      // A reopened ticket owes no check to the verify stamp; a surviving stamp alarms about an escalation on a ticket being worked.
      delete ticket.verifyHold; delete ticket.boxHoldReason; delete ticket.boxRetry; delete ticket.homeBypass; delete ticket.conflictHeld;
      delete ticket.mergedNudgedAt;
      delete ticket.escalationUndelivered;
      delete ticket.mergeError; delete ticket.mergeHold;
      const cancelsMerge = ticket.verdict === 'ACCEPT';
      delete ticket.sentBackBy;
      delete ticket.mergeWaiting; delete ticket.mergeWaitingHold; delete ticket.mergeCandidate; delete ticket.mergeRetry; delete ticket.mergeUnsure;
      const seat = this._reworkHolder(team, ticket);
      const rework = seat !== team.lead
        ? this._reworkSeatFor(team, ticket, seat, this._redirectDeliveryText(ticket.id, 'rejected', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat, inSpec: true }))
        : { seat, replaced: false };
      ticketsStore.save(team.root, tickets);
      const stoppedRun = this._stopVerifySuite(team, ticket.id, 'rejected');
      const suiteStopped = underTest ? ` — ${candidateStoppedText}` : stoppedRun ? ' — its running verify suite was stopped' : '';
      this._retireReviewSeatsFor(team, ticket.id, 'rejected');
      if (seat && seat !== team.lead && !rework.replaced) {
        this._gatedDeliver(seat, session.name, this._redirectDeliveryText(ticket.id, 'rejected', reason, false, this._isRemoteSeat(seat) ? team.lead : null, { team, ticket, seat }), true,
          `[ticket ${ticket.id} rejected] close with ${ticketCloseVerb(ticket.id)}`,
          (disposition, why) => this._armSpecConfirm(seat, ticket.id, disposition,
            { label: 'rejected', reason, from: session.name }, why), { ticketMessage: true });
      }
      const replaced = this._seatReplacedClause(rework);
      if (rework.seat && rework.seat !== team.lead) this._armLoopWatch(team, ticket, 'rework delivered', rework.seat);
      this._reconcileTickets(team);
      if (cancelsMerge) this._restampMergesAhead();
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: ticket.assignee || '(unassigned)', body: `ticket ${ticket.id} rejected${replaced}` });
      log.info('intent', `task reject ${ticket.id} by ${session.name} → reopened${replaced}`);
      if (cancelsMerge) log.info('ticket', `task reject ${ticket.id}: the round ${ticket.reviewRound} ACCEPT is stale — its queued auto-merge will not run, and the rework's next task done is reviewed again`);
      const archivedSeat = !seat && wasClosedOut && wasAccepted && !ticket.worktree
        ? ` — NOTE: no live seat; its one-shot seat ${this._acceptSeatFacts(ticket).seatName || 'the seat'} was archived at close-out. Resume it from the sidebar, or [agent:task assign ${ticket.id} ${ticket.role || ticket.assignee || '<role>'}] to mint a fresh one.`
        : '';
      const unsent = rework.unsent ? ` — NOTE: the rework was sent to nobody. ${rework.unsent} After the repair, [agent:task reject ${ticket.id}] <reason> sends it.` : '';
      ack(`ticket ${ticket.id} reopened (rework) → ${this._ticketRoleLabel(team, ticket)}${replaced}${suiteStopped}${archivedSeat}${unsent}`);
    },

    _ticketRoleLabel(team, ticket) {
      return ticket.role || matchSeatRole(team, ticket.assignee) || ticket.assignee || 'unassigned';
    },

    // Gated to `open` because respec delivers: re-dispatching a done or accepted ticket restarts work without reopening it.
    // Not folded into reject, whose body only undoes a close and would make one verb mean two things.
    _taskRespec(session, team, intent, reply, ack = reply) {
      const spec = String(intent.body == null ? '' : intent.body).trim();
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can respec a ticket${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      if (!intent.id) { reply(`error: respec needs a ticket id — [agent:task respec <id>] <new spec>${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      if (!spec) { reply('error: respec needs a new spec — [agent:task respec <id>] <the corrected spec>'); return; }
      const tickets = this._loadBoardForId(team, intent.id);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(`${foreign}${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      if (ticket.promotion) { reply(`${this._promotionReworkRefusal(ticket, 'respec')}${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      if (candidatePublishing(ticket)) { reply(`${publishingRefusal('respec', ticket.id)}${this._spillRejectedPayload(session, 'task respec', spec)}`); return; }
      if (candidateUnderTest(ticket)) { this._respecUnderTest(session, team, tickets, ticket, spec, reply, ack); return; }
      if (ticket.state !== 'open') {
        // The advice reads the hold's recovery class, not its presence: reject-then-respec is the false rejection for a `hand` hold
        // and the only route for a `spec` one.
        const route = ticket.state === 'done'
          ? (ticket.verifyHold && ticket.verifyHold.recovery !== 'spec'
            ? ` — it is held at "${ticket.verifyHold.step}"; ${holdRecoveryText(ticket.verifyHold.recovery, intent.id, ticket.verifyHold.holdWhy)}`
            : ` — reject it first ([agent:task reject ${intent.id}]), then respec`)
          : '';
        reply(`error: respec replaces the spec of an OPEN ticket; ${intent.id} is ${ticket.state}${route}${this._spillRejectedPayload(session, 'task respec', spec)}`);
        return;
      }
      const hadTaskDir = !!ticket.taskDir;
      this._replaceSpec(ticket, spec, session.name);
      ticket.lastActivityAt = Date.now();
      ticket.nudgedAt = null;
      ticketsStore.save(team.root, tickets);
      // Deliver only when ticketStarted: an unstarted ticket's assignee is a role key that `_ticketAssigneeSeat` resolves to the
      // first live sibling, so a parked-only gate hands the spec to a hand mid-work elsewhere.
      const dispatched = ticketStarted(ticket) && !ticket.parked;
      const d = dispatched
        ? this._deliverTicketSpec(team, ticket, ticket.spec, session.name, true, false, true)
        : { undelivered: true };
      this._reconcileTickets(team);
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: ticket.assignee || '(unassigned)', body: `ticket ${ticket.id} respec'd` });
      log.info('intent', `task respec ${ticket.id} by ${session.name} → spec replaced${dispatched ? ', re-dispatched' : ', not dispatched'}`);
      const target = ticket.role || ticket.assignee || 'unassigned';
      // Name `assign`, not `start`, for a backlog or already-started ticket: `_taskStart` bounces both,
      // and an unusable recovery is the failure this reply exists to avoid.
      const sendVerb = (!ticket.assignee || ticketStarted(ticket))
        ? `[agent:task assign ${ticket.id} ${this._resolvableAssignTarget(team, ticket)}]`
        : `[agent:task start ${ticket.id}]`;
      const deliveryNote = (ticket.parked || !dispatched) ? '' : this._ticketDeliverySuffix(d, target, team, ticket);
      const note = ticket.parked
        ? ` (parked — spec replaced, NOT dispatched; ${sendVerb} sends it)`
        : !dispatched
          ? ` (not started — spec replaced, NOT dispatched; ${sendVerb} sends it)`
          : deliveryNote;
      const dirNote = (hadTaskDir && !ticket.taskDir)
        ? ` — NOTE: the previous spec named a tasks/… dir and this one does not, so the artifact link was dropped`
        : '';
      (deliveryNote || dirNote ? reply : ack)(`ticket ${ticket.id} respec'd → ${target}${note}${dirNote}${this._ownTicketLine(team, ticket, session.name)}`);
    },

    _replaceSpec(ticket, spec, by) {
      if (!Array.isArray(ticket.respecs)) ticket.respecs = [];
      const at = Date.now();
      ticket.respecs.push({ at, by, title: ticket.title, spec: ticket.spec });
      recordEvent(ticket, { at, kind: 'respec', by });
      ticket.spec = spec;
      ticket.title = ticketTitle(spec);
      const taskDir = extractTaskDir(spec);
      if (taskDir) ticket.taskDir = taskDir; else delete ticket.taskDir;
    },

    _respecUnderTest(session, team, tickets, ticket, spec, reply, ack) {
      this._replaceSpec(ticket, spec, session.name);
      ticketsStore.save(team.root, tickets);
      log.info('intent', `task respec ${ticket.id} by ${session.name} while its merge was tested → spec replaced, reopened`);
      const said = (say) => (text) => say(`ticket ${ticket.id} respec'd. ${text}${this._ownTicketLine(team, ticket, session.name)}`);
      try {
        this._taskReject(session, team, {
          type: 'task', sub: 'reject', id: ticket.id,
          body: `the lead replaced this ticket's spec while its merge was being tested. Your branch keeps its commits; carry out this spec on it:\n\n${spec}`,
        }, said(reply), said(ack));
      } catch (e) {
        if (!e.boardUnread) throw e;
        said(reply)(`error: task reject failed: ${e.message}`);
      }
    },

    _taskCancel(session, team, intent, reply, ack = reply) {
      const reason = String(intent.body == null ? '' : intent.body).trim();
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can cancel a ticket${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      if (!intent.id) { reply(`error: cancel needs a ticket id — [agent:task cancel <id>] [reason]${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      const tickets = this._loadBoardForId(team, intent.id);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(`${foreign}${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      if (candidatePublishing(ticket)) { reply(`${publishingRefusal('cancel', ticket.id)}${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      if (ticket.promotion) return this._cancelPromotion(session, team, tickets, ticket, reason, reply, ack);
      const underTest = candidateUnderTest(ticket);
      const unchanged = heldUnchanged(ticket);
      if (ticket.state !== 'open' && !underTest && !unchanged) { reply(`error: ticket ${intent.id} is ${ticket.state}, not open — cannot cancel${this._spillRejectedPayload(session, 'task cancel', reason)}`); return; }
      if (unchanged) { delete ticket.loopStep; delete ticket.verifyHold; }
      ticket.state = 'cancelled'; delete ticket.boxRetry; delete ticket.homeBypass;
      if (underTest) { delete ticket.mergeWaiting; delete ticket.mergeWaitingHold; delete ticket.mergeCandidate; delete ticket.mergeRetry; delete ticket.mergeUnsure; }
      ticket.closedAt = Date.now();
      ticket.closedBy = session.name;
      ticket.lastActivityAt = ticket.closedAt;
      recordEvent(ticket, { at: ticket.closedAt, kind: 'cancel', by: session.name, reason: reason.split('\n')[0] });
      if (ticket.parked && ticket.parkedBy === 'cap') recordCapEnd(ticket, 'cap-drop', session.name, this._capClockNow());
      ticketsStore.save(team.root, tickets);
      const stoppedRun = this._stopVerifySuite(team, ticket.id, 'cancelled');
      const suiteStopped = underTest ? ` — ${candidateStoppedText}` : stoppedRun ? ' — its running verify suite was stopped' : '';
      this._restampMergesAhead();
      const seat = ticketStarted(ticket) && !ticket.parked && !underTest ? this._ticketAssigneeSeat(team, ticket) : null;
      if (seat && seat !== team.lead) this._gatedDeliver(seat, session.name, `[ticket ${ticket.id} cancelled] ${reason || 'cancelled by the lead — stop work on it'}`, false, `[ticket ${ticket.id} cancelled]`, null, { ticketMessage: true });
      this._reconcileTickets(team);
      const adv = {};
      const next = seat && !unchanged ? this._advanceSeat(team, seat, ticket, adv) : null;
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: ticket.assignee || '(unassigned)', body: `ticket ${ticket.id} cancelled` });
      this._writeTicketCost(team, ticket);
      log.info('intent', `task cancel ${ticket.id} by ${session.name}`);
      const dropped = this._cancelTicketReminders(session.name, ticket.id);
      const nextSuffix = next ? this._ticketDeliverySuffix(adv.d || {}, seat, team, next) : '';
      const head = `ticket ${ticket.id} cancelled${suiteStopped}${next ? ` — next: ${next.id} delivered to ${seat}${nextSuffix}` : ''}`;
      const tail = dropped ? ` ${dropped}` : '';
      const facts = next ? null : this._cancelTeardownFacts(team, ticket);
      if (!facts) { (nextSuffix ? reply : ack)(`${head}${tail}`); return; }
      return this._cancelTeardown(team, ticket, facts)
        .then((r) => (r.failed ? reply : ack)(`${head} — ${r.text}${tail}`))
        .catch((e) => reply(`${head} — but its teardown failed (${e.message}); the seat, worktree and branch may still be there${tail}`));
    },

    _promotionReworkRefusal(ticket, verb) {
      return `error: ticket ${ticket.id} is a promotion of ${ticket.promotion.staging} — it has no hand, so nothing can be sent back to it (${verb} refused): `
        + `a promotion that fails stops, and the fix goes to ${ticket.promotion.staging} as staging tickets before [agent:team staging promote] again; [agent:task cancel ${ticket.id}] drops it`;
    },

    async _cancelPromotion(session, team, tickets, ticket, reason, reply, ack) {
      if (ticket.state === 'cancelled' || ticket.acceptedAt) {
        reply(`error: ticket ${ticket.id} is ${ticket.acceptedAt ? 'merged and accepted' : ticket.state}, not open — cannot cancel${this._spillRejectedPayload(session, 'task cancel', reason)}`);
        return;
      }
      const underTest = candidateUnderTest(ticket);
      if (!underTest && this._mergesInHand().some((h) => h.team === team.name && h.ticketId === ticket.id)) {
        reply(`error: promotion ${ticket.id} is on the merge chain now — wait for its MERGED notice or its escalation${this._spillRejectedPayload(session, 'task cancel', reason)}`);
        return;
      }
      const now = Date.now();
      if (ticket.runnerPid && ticket.runnerOwner === RUNNER_OWNER) this._reapRunner(ticket.id, ticket.runnerPid, ticket.runnerRunId, 'the promotion was cancelled');
      ticket.state = 'cancelled';
      ticket.closedAt = now;
      ticket.closedBy = session.name;
      ticket.lastActivityAt = now;
      recordEvent(ticket, { at: now, kind: 'cancel', by: session.name, reason: reason.split('\n')[0] });
      for (const k of ['loopStep', 'verifyPhase', 'verifyHold', 'mergeWaiting', 'mergeWaitingHold', 'mergeCandidate', 'mergeRetry', 'mergeUnsure', 'runnerPid', 'runnerOwner', 'runnerRunId', 'boxRetry', 'homeBypass']) delete ticket[k];
      ticketsStore.save(team.root, tickets);
      if (underTest) this._stopVerifySuite(team, ticket.id, 'cancelled');
      this._restampMergesAhead();
      this._reconcileTickets(team);
      this._retireReviewSeatsFor(team, ticket.id, 'promotion cancelled');
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: team.lead, body: `promotion ${ticket.id} cancelled` });
      log.info('intent', `task cancel ${ticket.id} (promotion) by ${session.name}`);
      const dropped = this._cancelTicketReminders(session.name, ticket.id);
      const text = await this._removePromotionTree(team, ticket).catch((e) => `its teardown failed (${e.message}); the worktree and branch may still be there`);
      ack(`ticket ${ticket.id} cancelled — ${underTest ? `${candidateStoppedText}; ` : ''}${text}${dropped ? ` ${dropped}` : ''}`);
    },

    _cancelTeardownFacts(team, ticket) {
      if (!ticketStarted(ticket)) return null;
      const facts = this._acceptSeatFacts(ticket);
      if (!facts.seatName || facts.remoteTree || facts.seatName === team.lead || !mintedForTicket(facts.rec, ticket)) return null;
      return facts;
    },

    async _cancelTeardown(team, ticket, { seatName, rec, branch }) {
      const busy = this._openTicketsFor(team, seatName, ticket.id).filter((t) => this._ticketAssigneeSeat(team, t) === seatName);
      if (busy.length > 0) return { text: `${seatName} was left in place because it holds ${busy[0].id}` };
      if (!(rec.worktree && rec.worktree.path)) {
        if (!this.sessions.has(seatName)) return { text: `${seatName} is not running, so nothing was archived` };
        await this.archive(seatName);
        return { text: `${seatName} was a one-shot seat and was ARCHIVED (resumable; anything it left uncommitted is still in the checkout)` };
      }
      const baseSha = (rec.worktree && rec.worktree.baseSha) || (ticket.worktree && ticket.worktree.baseSha) || null;
      const branchName = branch || 'its branch';
      let kept = null;
      let tip = null;
      const beforeRemove = async (treePath) => {
        const d = await gitWorktree.isDirty(treePath).catch((e) => ({ ok: false, error: e.message }));
        if (!d.ok) kept = `kept ${treePath} and ${branchName} (the tree could not be read: ${d.error || 'git could not read the tree'})`;
        else if (d.dirty) kept = `kept ${treePath} and ${branchName} (uncommitted work)`;
        else if (!branch) kept = `kept ${treePath} (no branch recorded)`;
        else {
          tip = await gitWorktree.revParse(team.root, branch).catch(() => null);
          const c = await gitWorktree.commitsOnBranch(team.root, branch, baseSha).catch((e) => ({ ok: false, error: e.message }));
          if (!c.ok || !tip) kept = `kept ${treePath} (the commits on ${branch} could not be counted: ${(c && c.error) || 'no tip'})`;
          else if (!baseSha || c.base !== String(baseSha).trim()) kept = `kept ${treePath} (no recorded fork point to count ${branch} against)`;
          else if (c.count > 0) kept = `kept ${treePath} (${c.count} commit${c.count === 1 ? '' : 's'} on ${branch})`;
        }
        return kept ? { keep: true, why: 'cancel keeps work' } : null;
      };
      const r = await this.destroy(seatName, { beforeRemove }).catch((e) => ({ ok: false, error: e.message }));
      if (kept) return { text: `${seatName} retired; ${kept}` };
      if (!r || !r.ok) return { failed: true, text: `${seatName} could NOT be retired (${(r && r.error) || 'unknown error'}); its worktree and branch were kept` };
      if (r.error) return { failed: true, text: `${seatName} retired but its worktree could NOT be removed (${r.error})${r.path ? ` — remove ${r.path} by hand` : ''}` };
      if (!r.worktreeRemoved) return { text: `${seatName} retired` };
      const del = await gitWorktree.deleteBranchIfAt(team.root, branch, tip).catch((e) => ({ ok: false, error: e.message }));
      return del.ok
        ? { text: `${seatName} retired, its empty worktree removed and branch ${branch} deleted` }
        : { failed: true, text: `${seatName} retired and its empty worktree removed, but branch ${branch} could NOT be deleted (${del.error})` };
    },

    // Called from accept and cancel only: a reject reopens a done ticket and its reminder is wanted through the rework round.
    // Never throws into a close path.
    _cancelTicketReminders(agent, ticketId) {
      let sched = null;
      try { sched = getRemindScheduler && getRemindScheduler(); } catch { sched = null; }
      if (!sched || typeof sched.cancelForTicket !== 'function') return '';
      let ids = [];
      try { ids = sched.cancelForTicket(agent, ticketId) || []; } catch { return ''; }
      if (!ids.length) return '';
      log.info('intent', `ticket ${ticketId} closed — cancelled ${ids.length} bound reminder(s): ${ids.join(', ')}`);
      return `— ${ids.length} bound reminder(s) cancelled (${ids.join(', ')}).`;
    },

    _armLoopWatch(team, ticket, verb, seat) {
      if (!team || !team.lead || !ticket || !ticket.id || !seat || seat === team.lead) return null;
      let sched = null;
      try { sched = getRemindScheduler && getRemindScheduler(); } catch { sched = null; }
      if (!sched || typeof sched.add !== 'function') return null;
      try {
        if (typeof sched.cancelLoopWatch === 'function') sched.cancelLoopWatch(team.lead, ticket.id);
        const ms = (typeof team.watchMs === 'number' && team.watchMs > 0) ? team.watchMs : TICKET_WATCH_MS;
        const mins = Math.max(1, Math.round(ms / 60000));
        const at = `${new Date().toISOString().slice(11, 16)}Z`;
        const round = (Number(ticket.reworkRound) || 0) + 1;
        const body = `ticket ${ticket.id} ${verb} ${at} to ${seat} (round ${round}); no report after ${mins}m — check the seat (clodex-team roster), `
          + 'then respawn from its artifact or reassign. Cancelled by the loop when the ticket closes.';
        const res = sched.add(team.lead, `for ${ticket.id} in ${mins}m`, body, { by: 'ticket-loop', born: this._bornFor(team.lead) });
        if (!(res && res.ok)) {
          log.warn('intent', `ticket ${ticket.id} watch not armed for ${team.lead}: ${(res && res.error) || 'unknown error'}`);
          return null;
        }
        return res.record;
      } catch (e) {
        log.warn('intent', `ticket ${ticket.id} watch not armed for ${team.lead}: ${e.message}`);
        return null;
      }
    },

    _dropLoopWatch(team, ticketId) {
      if (!team || !team.lead || !ticketId) return [];
      let sched = null;
      try { sched = getRemindScheduler && getRemindScheduler(); } catch { sched = null; }
      if (!sched || typeof sched.cancelLoopWatch !== 'function') return [];
      try { return sched.cancelLoopWatch(team.lead, ticketId) || []; } catch { return []; }
    },

    _stampTicketRevival(team, seatName, extra = null, ticketId = null) {
      if (!team || !team.root || !seatName) return null;
      let rec = null;
      try { rec = getPersistence().get(seatName); } catch { rec = null; }
      let tickets;
      let seatId = null;
      try {
        if (ticketId == null) {
          const archived = [...ticketsStore.archivedOffBoard(team.root, ticketsStore.loadForSave(team.root)).values()].find((t) => t.assignee === seatName && !t.revival);
          if (archived && ticketsStore.restore(team.root, archived.id)) seatId = archived.id;
        }
        tickets = ticketsStore.loadForSave(team.root);
      } catch (e) {
        log.error('ticket', `revival stamp for ${seatName} failed: ${e.message}`);
        return null;
      }
      // `ticketId != null`, not truthiness: a falsy id is a caller bug and must fail closed (match nothing)
      // rather than fall back to the ambiguous seat-name lookup.
      const ticket = ticketId != null
        ? tickets.find((t) => t.id === ticketId && !t.revival)
        : tickets.find((t) => (seatId ? t.id === seatId : t.assignee === seatName) && !t.revival);
      if (!ticket) return null;
      const wt = rec && rec.worktree ? rec.worktree : null;
      ticket.revival = {
        seat: seatName,
        sessionId: (rec && rec.sessionId) || null,
        branch: (wt && wt.branch) || null,
        worktree: (wt && wt.path) || null,
        baseSha: (wt && wt.baseSha) || null,
        at: Date.now(),
        ...(extra || {}),
      };
      ticket.lastActivityAt = Date.now();
      try { ticketsStore.save(team.root, tickets); } catch { return null; }
      return ticket;
    },

    // The branch comes from the seat's record, not the ticket id, whose title slug a guess cannot rebuild;
    // ephemeralSeat reads the record, never the agent-writable role def.
    _acceptSeatFacts(ticket) {
      if (ticket.promotion) {
        const wt = ticket.worktree || {};
        return { seatName: null, rec: null, branch: wt.branch || null, ephemeralSeat: false, promotionTree: wt.path || null };
      }
      const seatName = ticket.assignee || null;
      if (this._isRemoteSeat(seatName)) {
        const wt = ticket.worktree || null;
        return { seatName, rec: null, branch: (wt && wt.branch) || null, ephemeralSeat: false, remoteTree: (wt && wt.path) || null };
      }
      let rec = null;
      try { rec = seatName ? getPersistence().get(seatName) : null; } catch { rec = null; }
      const branch = (rec && rec.worktree && rec.worktree.branch) || (ticket.worktree && ticket.worktree.branch) || null;
      return { seatName, rec, branch, ephemeralSeat: !!(rec && rec.ephemeral) };
    },

    _finishAccept(team, ticket, tickets, { by, note, seatName, msg, closedOut, complete, actedStamp, landed = null }) {
      ticket.acceptedAt = Date.now();
      ticket.acceptedBy = by;
      const mergedEvent = landed ? recordEvent(ticket, { at: landed.at == null ? ticket.acceptedAt : landed.at, kind: 'merged', by: 'lead', sha: landed.sha }) : null;
      const acceptEvent = recordEvent(ticket, { at: ticket.acceptedAt, kind: 'accept', by: String(by || 'ticket-loop'), closedOut: !!closedOut });
      if (closedOut) ticket.closedOut = true;
      // Stamped only where the loop left nothing to finish; it carries the text because the tree is gone by then.
      const loopClosed = complete && by === 'ticket-loop'
        ? { at: ticket.acceptedAt, text: msg } : null;
      if (loopClosed) ticket.loopClosedOut = loopClosed;
      if (note) ticket.acceptNote = note;
      ticket.lastActivityAt = ticket.acceptedAt;
      // Accept ends the loop's hold on both copies: a surviving loopStep lets a late verdict through `_landVerdictOnTicket`'s
      // done+loopStep arm and stamps a rework on merged, deleted work.
      delete ticket.loopStep;
      // The verify hold goes too: accepting overrules the check, and a surviving stamp keeps alarming on accepted work.
      delete ticket.verifyHold; delete ticket.boxHoldReason; delete ticket.boxRetry; delete ticket.homeBypass;
      // Clear mergeError only when closedOut and only if it still equals actedStamp: the gate is closedOut, not "invites another accept",
      // and a stamp that landed mid-accept is still true and must survive.
      if (closedOut && ticket.mergeError && String(ticket.mergeError) === actedStamp) { delete ticket.mergeError; delete ticket.mergeHold; }
      // mergeWaiting is cleared here too because `_autoMergeTicket`'s finally declines to on a deferring pass, and a crash then freezes it onto an accepted row.
      // Unconditional, unlike mergeError: it has one writer and one value, so a compare cannot tell a stamp this accept never saw.
      if (closedOut) { delete ticket.mergeWaiting; delete ticket.mergeWaitingHold; delete ticket.mergeUnsure; }
      // Re-read: the teardown stamped revival onto its own copy.
      const fresh = ticketsStore.loadForSave(team.root);
      const row = fresh.find((t) => t.id === ticket.id);
      if (row) {
        row.acceptedAt = ticket.acceptedAt;
        row.acceptedBy = ticket.acceptedBy;
        if (mergedEvent) recordEvent(row, mergedEvent);
        recordEvent(row, acceptEvent);
        if (closedOut) row.closedOut = true;
        if (loopClosed) row.loopClosedOut = loopClosed;
        if (note) row.acceptNote = note;
        row.lastActivityAt = ticket.lastActivityAt;
        delete row.loopStep;
        delete row.verifyHold; delete row.boxHoldReason; delete row.boxRetry; delete row.homeBypass;
        if (closedOut && row.mergeError && String(row.mergeError) === actedStamp) { delete row.mergeError; delete row.mergeHold; }
        // Clear on both copies: `fresh` saves on this path, the `ticket` snapshot on the else branch.
        if (closedOut) { delete row.mergeWaiting; delete row.mergeWaitingHold; delete row.mergeUnsure; }
        ticketsStore.save(team.root, fresh);
      } else {
        ticketsStore.save(team.root, tickets);
      }
      if (closedOut) this._restampMergesAhead();
      // Retire reviewers here, not per arm: `!m.ok` and `!m.merged` end the review round as terminally as the closing arms,
      // and the arms' teardowns target the assignee, never a reviewer seat.
      this._retireReviewSeatsFor(team, ticket.id, 'accepted');
      this._broadcast('ipc-message', { type: 'task', from: by, to: seatName || '(unassigned)', body: `ticket ${ticket.id} accepted` });
      if (msg != null) log.info('intent', `task accept ${ticket.id} by ${by}: ${msg}`);
      // Gated on closedOut: cancelling on the arms that invite another accept drops "check the branch landed" from the message saying it is not shown.
      const dropped = closedOut ? this._cancelTicketReminders(team.lead, ticket.id) : '';
      if (msg == null) return dropped;
      return dropped ? `${msg} ${dropped}` : msg;
    },

    async _closeOutBranchless(team, ticket, tickets, { by, note }) {
      if (!this._closingOut) this._closingOut = new Set();
      const key = `${team.root}\0${ticket.id}`;
      if (this._closingOut.has(key)) {
        return { archived: false, already: true,
          text: `ticket ${ticket.id} was already accepted at ${new Date(ticket.acceptedAt || Date.now()).toLocaleTimeString()} — nothing was changed` };
      }
      this._closingOut.add(key);
      try {
        const { seatName, ephemeralSeat } = this._acceptSeatFacts(ticket);
        if (seatName) this._stampTicketRevival(team, seatName, { accepted: true }, ticket.id);
        const dropped = this._finishAccept(team, ticket, tickets, {
          by, note, seatName, closedOut: true, complete: false,
          actedStamp: (ticket.mergeError && String(ticket.mergeError)) || null,
          msg: null,
        });
        let archived = false;
        let archiveError = null;
        let busy = [];
        try { if (seatName) busy = this._openTicketsFor(team, seatName, ticket.id).filter((t) => this._ticketAssigneeSeat(team, t) === seatName); } catch (e) { archiveError = new Error(boardUnreadText(e)); }
        const held = busy.length > 0 ? busy[0].id : null;
        if (!held && !archiveError && ephemeralSeat && seatName && this.sessions.has(seatName)) {
          try { await this.archive(seatName); archived = true; } catch (e) { archiveError = e; }
        }
        this._stampCloseOutError(team, ticket, archiveError);
        const msg = held
          ? `ticket ${ticket.id} accepted — no ticket branch recorded, so nothing was removed; ${seatName} was left in place because it holds ${held}`
          : archived
          ? `ticket ${ticket.id} accepted — no ticket branch recorded (it worked in the shared checkout), so nothing was removed; ${seatName} was a one-shot seat and was ARCHIVED (resumable from the sidebar; anything it left uncommitted is still in the checkout)`
          : archiveError
            ? `ticket ${ticket.id} accepted — no ticket branch recorded, so nothing was removed; archiving the one-shot seat ${seatName} failed (${String(archiveError.message || archiveError).split('\n')[0]}) — [agent:task accept ${ticket.id}] retries`
            : `ticket ${ticket.id} accepted — no ticket branch recorded, so nothing was torn down${seatName ? ` (${seatName} left as it is)` : ''}`;
        log.info('intent', `task accept ${ticket.id} by ${by}: ${msg}`);
        return { archived, archiveError, held, text: dropped ? `${msg} ${dropped}` : msg };
      } finally {
        this._closingOut.delete(key);
      }
    },

    _stampCloseOutError(team, ticket, err) {
      const why = err ? String(err.message || err).split('\n')[0] : null;
      if (!why && !ticket.closeOutError) return;
      if (why) ticket.closeOutError = why; else delete ticket.closeOutError;
      let fresh;
      try { fresh = ticketsStore.loadForSave(team.root); } catch (e) {
        log.error('ticket', `close-out error stamp for ${ticket.id} failed: ${e.message}`);
        return;
      }
      const row = fresh.find((t) => t.id === ticket.id);
      if (!row) return;
      if (why) row.closeOutError = why; else delete row.closeOutError;
      ticketsStore.save(team.root, fresh);
    },

    async _taskAccept(session, team, intent, reply, ack = reply) {
      const note = String(intent.body == null ? '' : intent.body).trim();
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can accept a ticket${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      if (!intent.id) { reply(`error: accept needs a ticket id — [agent:task accept <id>] [note]${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      const tickets = this._loadBoardForId(team, intent.id);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(`${foreign}${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      if (ticket.state !== 'done') { reply(`error: accept closes out a DONE ticket; ${intent.id} is ${ticket.state} — it has not been reported yet${this._spillRejectedPayload(session, 'task accept', note)}`); return; }

      // Gated on `loopClosedOut`, not `closedOut && acceptedBy`, which also hold for the dirty-tree downgrade whose reply asks for a second accept.
      if (ticket.loopClosedOut) {
        const at = new Date(ticket.loopClosedOut.at).toLocaleTimeString();
        reply(`ticket ${ticket.id} was already closed out by the loop at ${at}: ${closeOutDetail(ticket.id, ticket.loopClosedOut.text)}`
          + ` Nothing was changed.${this._spillRejectedPayload(session, 'task accept', note)}`);
        return;
      }

      {
        const veto = this._suiteVeto(ticket, ticket, session.name, await this._acceptHold(team, ticket));
        if (veto) { reply(`${veto.text}${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      }

      const { branch } = this._acceptSeatFacts(ticket);

      // No branch means the main checkout: acceptance is the stamp alone, and a standing seat is never retired there.
      // A one-shot spawn seat is archived, never destroyed, since its work may be uncommitted in the shared checkout.
      if (!branch) {
        if (ticket.closedOut && ticket.acceptedAt && !ticket.closeOutError) {
          reply(`ticket ${ticket.id} was already accepted at ${new Date(ticket.acceptedAt).toLocaleTimeString()} — nothing was changed${this._spillRejectedPayload(session, 'task accept', note)}`);
          return;
        }
        ack((await this._closeOutBranchless(team, ticket, tickets, { by: session.name, note })).text);
        return;
      }

      const r = await this._closeOutMergedTicket(team, ticket, tickets, { by: session.name, note });
      if (r.vetoed) { reply(`${r.text}${this._spillRejectedPayload(session, 'task accept', note)}`); return; }
      (r.merged ? ack : reply)(r.text);
    },

    async _acceptHold(team, ticket) {
      return Number(ticket.reviewRound) || ticket.unreviewed || ticket.mergeError || ticket.mergeWaiting ? this._heldTrunkOf(team, ticket) : null;
    },

    _suiteVeto(ticket, row, by, hold = null) {
      const sha = (hold && hold.entry && hold.entry.sha) || null;
      const unknown = !!row && row.mergeError === 'unverified' && !!hold && (!hold.key || !!(hold.record && hold.record.unreadable));
      if (by !== 'ticket-loop' && row && row.mergeWaiting !== 'merging' && (sha || unknown)) {
        const { id } = ticket;
        const at = sha || (row.mergeHold && row.mergeHold.sha);
        return { ok: false, closedOut: false, merged: false, vetoed: 'held',
          text: `ticket ${id} NOT accepted — its merge${at ? ` ${sha12(at)}` : ''} is on ${hold.target || 'its target'} and unverified, and ${hold.key ? `${hold.target} is held` : `whether that branch is still held is not known (${hold.error})`}. `
            + `[agent:task verify ${id}] re-runs the suite; [agent:task unhold ${id}] <reason> overrides. The seat, worktree and branch were left alone.` };
      }
      if (by !== 'ticket-loop' && row && row.mergeWaiting === 'testing-candidate') {
        return { ok: false, closedOut: false, merged: false, vetoed: 'testing-candidate',
          text: `ticket ${ticket.id} NOT accepted — its merge is being tested: the full suite runs on the would-be merge, and the loop merges it and closes the ticket out when that passes. `
            + `[agent:task reject ${ticket.id}] <what to fix> or [agent:task cancel ${ticket.id}] stops the test; otherwise wait for the MERGED notice or an escalation. The seat, worktree and branch were left alone.` };
      }
      return by !== 'ticket-loop' && row && row.mergeWaiting === 'merging'
        ? { ok: false, closedOut: false, merged: false, vetoed: 'merging',
          text: `ticket ${ticket.id} NOT accepted — the post-merge suite has not answered yet${row.mergeWaitingSha ? ` (merge ${row.mergeWaitingSha} is on the trunk, unverified)` : ''}; accept again after the MERGED or MERGE FAILED notice. The seat, worktree and branch were left alone.` }
        : null;
    },

    async _closeOutMergedTicket(team, ticket, tickets, { by, note = '' }) {
      // Checked here as well as at the call site: the loop never enters `_taskAccept`, so its state refusal is no gate.
      // One-sided, since a lead accept over a loop close-out is the dirty-row recovery.
      if (by === 'ticket-loop' && ticket.state !== 'done') {
        return { ok: false, closedOut: false, reopened: true, state: ticket.state,
          text: `the ticket was reopened (${ticket.state}) before the loop could close it out, so the seat, worktree and branch were left alone` };
      }
      if (by === 'ticket-loop' && (ticket.acceptedAt || ticket.closedOut)) {
        return { ok: true, closedOut: true, already: true,
          text: `ticket ${ticket.id} accepted — ${ticket.acceptedBy || 'the lead'} accepted it first; the loop changed nothing` };
      }
      const { seatName, rec, branch, ephemeralSeat, remoteTree, promotionTree } = this._acceptSeatFacts(ticket);
      // What this accept acted on, for the compare-and-clear in `_finishAccept`; a plain let because `mergeStamp` below
      // is in its temporal dead zone on the two arms that finish before it.
      let actedStamp = (ticket.mergeError && String(ticket.mergeError)) || null;
      let landed = null;
      const finish = (msg, closedOut = false, complete = false, merged = false) => ({
        ok: !!complete,
        merged: !!merged,
        remote: !!remoteTree,
        closedOut: !!closedOut,
        text: this._finishAccept(team, ticket, tickets, { by, note, seatName, msg, closedOut, complete, actedStamp, landed }),
      });

      const target = await gitWorktree.mergeTargetFor(team, ticket).catch(() => null);
      const judgedTip = branch ? await gitWorktree.revParse(team.root, branch).catch(() => null) : null;
      const reportTree = this._reportTreeOf(ticket);
      const atFork = reportTree && reportTree.baseSha && judgedTip
        ? await gitWorktree.isMerged(team.root, judgedTip, reportTree.baseSha).catch(() => null) : null;
      const m = atFork && atFork.ok && atFork.merged ? atFork : target
        ? await gitWorktree.isMerged(team.root, judgedTip || branch, target).catch((e) => ({ ok: false, error: e.message }))
        : { ok: false, error: 'no merge target for this team' };
      const hold = by === 'ticket-loop' ? null : await this._acceptHold(team, ticket);

      // Re-check in both directions: whichever side passed its entry gate first, the other can still enter this await and both tear down.
      {
        const now = this._ticketRow(team, ticket.id);
        if (now && by === 'ticket-loop' && now.state !== 'done') {
          return { ok: false, closedOut: false, reopened: true, state: now.state,
            text: `the ticket was reopened (${now.state}) while this close-out was running, so the seat, worktree and branch were left alone` };
        }
        if (now && by === 'ticket-loop' && now.acceptedAt && now.acceptedBy !== 'ticket-loop') {
          return { ok: true, closedOut: true, already: true,
            text: `ticket ${ticket.id} accepted — ${now.acceptedBy} accepted it while this close-out was running; the loop changed nothing` };
        }
        const veto = this._suiteVeto(ticket, now, by, hold);
        if (veto) return veto;
        if (now && by !== 'ticket-loop' && now.loopClosedOut) {
          return { ok: true, closedOut: true, already: true,
            text: `ticket ${ticket.id} accepted — the loop closed it out while this accept was running; nothing was changed` };
        }
      }

      let archivedSeat = false;
      const seatClause = (archivedWord) => {
        if (!seatName) return 'its ';
        if (remoteTree) return `the remote seat ${seatName} is not retired by accept, and its `;
        if (archivedSeat) return `${seatName} was ${archivedWord}, and its `;
        // Not "already archived": a gone ephemeral seat may have exited on its own, and this sentence must not assert a teardown nobody can point at.
        if (ephemeralSeat) return `${seatName} is not running, so nothing was archived, and its `;
        // Liveness is separate from whose seat it is: a standing seat that exited keeps its record and a bare role key has none,
        // so an unconditional "left running" may describe a seat that does not exist.
        if (!this.sessions.has(seatName)) return `${seatName} is not running, and its `;
        // Split on `rec`: a live seat with no record is `ephemeralSeat === false` by absence of evidence,
        // and only a record can carry "not a one-shot ticket seat".
        if (!rec) return `${seatName} was left running, and its `;
        return `${seatName} was left running (not a one-shot ticket seat), and its `;
      };
      const archiveIfEphemeral = async () => {
        if (ephemeralSeat && seatName && this.sessions.has(seatName)) {
          await this.archive(seatName);
          archivedSeat = true;
        }
      };

      if (!m.ok) {
        if (seatName) this._stampTicketRevival(team, seatName, { accepted: true }, ticket.id);
        await archiveIfEphemeral();
        // Not terminal (no `closedOut`): the reply invites another accept, so a reminder bound to the ticket is still wanted.
        return finish(`ticket ${ticket.id} accepted, but the merge check could NOT run for branch ${branch} (${m.error || 'unknown error'}) — treated as NOT merged: `
          + `${seatClause('archived')}worktree and branch were KEPT. Nothing was removed.`);
      }

      if (!m.merged) {
        if (seatName) this._stampTicketRevival(team, seatName, { accepted: true }, ticket.id);
        await archiveIfEphemeral();
        // Not terminal, same reasoning: cancelling a bound reminder in the message reporting that the branch did not land is the worst moment for it.
        return finish(`ticket ${ticket.id} accepted, but branch ${branch} is NOT merged into ${m.base} — `
          + `${seatClause('archived (resumable)')}worktree and branch were KEPT. `
          + (reportTree
            ? `This ticket merges nothing: move the commit to a code ticket or drop it, then [agent:task accept ${ticket.id}] again to clean up.`
            : `Merge it, then [agent:task accept ${ticket.id}] again to clean up.`));
      }

      // Counted before the teardown, and gating it only in the veto below: `isMerged` alone calls a branch still at its base merged,
      // so the count is what separates landed from never committed.
      const baseSha = (rec && rec.worktree && rec.worktree.baseSha)
        || (ticket.worktree && ticket.worktree.baseSha) || null;
      const c = await gitWorktree.commitsOnBranch(team.root, branch, baseSha)
        .catch((e) => ({ ok: false, count: null, error: e.message }));

      // A zero count means empty only when measured against the recorded fork point: with no baseSha commitsOnBranch falls back to a merge-base,
      // which for an already-merged branch is its tip, so that case is undecidable and gets its own sentence.
      const measured = c.ok && baseSha && c.base === String(baseSha).trim();

      // A function, not a binding: on the `!c.ok` arm `c.base` is undefined and an eager string would report "counted against undefined".
      // Defined here because the veto arm below needs the same sentence.
      const why = () => (baseSha
        ? `its recorded fork point ${baseSha} no longer resolves, so its commits could only be counted against ${c.base}`
        : `no fork point was recorded, so its commits could only be counted against ${c.base}`);

      const freshTicket = this._ticketRow(team, ticket.id) || ticket;
      let mergeStamp = (freshTicket.mergeError && String(freshTicket.mergeError)) || null;
      actedStamp = mergeStamp;
      if (mergeStamp === 'unverified') mergeStamp = await this._standingMerge(team, judgedTip, m.base) ? null : 'reverted';
      if (mergeStamp && !(c.ok && measured && c.count === 0)) {
        // No `mergedInto`: this arm exists because the merge cannot be shown. `mergeVetoed` on the revival stamp is the only durable trace
        // that a check is still owed once this terminal arm clears the mark.
        if (seatName) this._stampTicketRevival(team, seatName, { accepted: true, mergeVetoed: mergeStamp }, ticket.id);
        try {
          const board = ticketsStore.loadForSave(team.root);
          const row = board.find((t) => t.id === ticket.id);
          if (row && row.revival && row.revival.mergeVetoed !== mergeStamp) {
            row.revival.mergeVetoed = mergeStamp;
            row.lastActivityAt = Date.now();
            ticketsStore.save(team.root, board);
          }
        } catch (e) {
          log.error('ticket', `stamping the merge veto trace on ${ticket.id} failed: ${e.message}`);
        }
        await archiveIfEphemeral();
        // Split on `measured`: on this arm an unmeasured count is deterministically 0 (the branch is an ancestor, so the fallback
        // merge-base is its tip), and a lead reads 0 as nothing at stake.
        const carries = !c.ok
          ? `Its commit count could NOT be obtained (${c.error || 'unknown error'}), so how much is at stake is UNKNOWN.`
          : measured
            ? `Its ${c.count} commit${c.count === 1 ? '' : 's'} beyond ${c.base} may be off ${m.base} entirely.`
            : `How much it carries is UNKNOWN: ${why()}, where an empty branch and one already merged both count 0.`;
        // The veto stays broad on purpose: an allowlist would default a later step to not vetoing. Only the sentences narrow,
        // and on revert-blocked the ancestor answer is yes by construction, so it is never offered as evidence of landing.
        const mergeStandsByDesign = mergeStamp === 'revert-blocked';
        const mergeWasReverted = mergeStamp === 'suite' || mergeStamp === 'reverted';
        const mergeFateUnknown = mergeStamp === 'unexpected';
        const explain = mergeStandsByDesign
          ? `and that step means the loop MERGED and deliberately did not revert — ${m.base} was left carrying it because a suite was running, so it is red or unverified and an undo is still owed.`
          : mergeWasReverted
            ? 'and an ancestor test cannot tell a merge that still stands from one that was reverted: `git revert -m 1` ADDS a commit, so the merge stays an ancestor either way.'
            : mergeFateUnknown
              ? 'and that step is the loop\'s catch-all, which fires whether or not a merge was ever made — so whether one exists at all is unknown, and the ancestor answer does not settle it.'
              : 'and no merge commit came out of that step — either it failed before the merge ran, or the merge left none behind — so the ancestor answer is not evidence from it.';
        const confirm = mergeStandsByDesign
          ? `Do NOT read the ancestor answer as a landing — it is yes by construction here. Decide the revert first: if you still intend to undo it, revert and re-review instead of accepting again`
          : mergeWasReverted
            ? `Confirm by hand that ${m.base} still carries that merge — a revert of it lands as a later \`Revert "Merge …"\` commit`
            : mergeFateUnknown
              ? `Read the escalation for this ticket first — it says whether a merge was made, and names its sha where there is one. Confirm against ${m.base} accordingly`
              : `The loop never merged this branch, so if ${branch} is an ancestor of ${m.base} now, someone merged it by hand — confirm that`;
        const found = await this._standingMerge(team, judgedTip, m.base);
        const standing = found ? found.sha : null;
        const recorded = (Array.isArray(freshTicket.events) ? freshTicket.events : []).some((e) => e && e.kind === 'merged' && e.sha === standing);
        landed = standing && !recorded ? found : null;
        const stands = standing
          ? ` ${m.base} carries it at ${sha8(standing)} with no later revert of it standing, so the ticket is recorded as merged there by the lead.`
          : '';
        // Terminal: nothing the lead does to the repository clears a mergeError, so a non-terminal refusal would re-refuse for ever.
        // The second accept is the way on, and dropping the bound reminders is the cost paid knowingly, as on the dirty-tree arm.
        return finish(`ticket ${ticket.id} accepted — branch ${branch} is an ancestor of ${m.base}, but the merge loop stamped this ticket MERGE FAILED at "${mergeStamp}", `
          + `${explain} `
          + `${carries} Nothing was removed: ${seatClause('archived (resumable)')}worktree and branch were KEPT. `
          + `${confirm} — because this reply ANSWERS the mark, and a second `
          + `[agent:task accept ${ticket.id}] takes the ordinary merged path.${stands}`, true);
      }

      // Stamp before the teardown: destroy() drops the record holding the session id. mergedInto is null only for a measured-empty branch;
      // an unmeasured count keeps m.base, since nulling it would assert not-merged from ignorance.
      if (seatName) {
        this._stampTicketRevival(team, seatName,
          { accepted: true, mergedInto: (measured && c.count === 0) ? null : m.base }, ticket.id);
        // Supersede a mergeVetoed left by an earlier accept: the write-once stamp above no-ops on a second accept,
        // and a stale veto trace would outlive the check it asked for.
        try {
          const fresh = ticketsStore.loadForSave(team.root);
          const row = fresh.find((t) => t.id === ticket.id);
          if (row && row.revival && (row.revival.mergeVetoed || row.revival.mergedInto === undefined)) {
            if (row.revival.mergeVetoed) row.revival.mergeVetoedClearedAt = Date.now();
            row.revival.accepted = true;
            row.revival.mergedInto = (measured && c.count === 0) ? null : m.base;
            delete row.revival.mergeVetoed;
            row.lastActivityAt = Date.now();
            ticketsStore.save(team.root, fresh);
          }
        } catch (e) {
          log.error('ticket', `clearing the merge veto trace on ${ticket.id} failed: ${e.message}`);
        }
      }

      let removed = null;
      let downgrade = null;
      const keepReason = async (treePath) => {
        const d = await (reportTree ? gitWorktree.uncommittedIn(treePath) : gitWorktree.isDirty(treePath)).catch((e) => ({ ok: false, error: e.message }));
        if (!d.ok) return { kind: 'unreadable', path: treePath, why: d.error || 'git could not read the tree' };
        if (reportTree ? d.staged.length + d.changed.length + d.untracked.length > 0 : d.dirty) return { kind: 'dirty', path: treePath };
        const run = (args) => gitWorktree.git(treePath, args, { timeout: 30000 });
        const unreadable = (r) => ({ kind: 'unreadable', path: treePath, why: String(r.stderr || 'git could not read HEAD').trim() });
        const head = await run(['rev-parse', '--verify', 'HEAD']);
        if (!head.ok) return unreadable(head);
        const sha = head.stdout.trim();
        const on = await run(['for-each-ref', '--count=1', '--contains', sha, 'refs/heads']);
        if (!on.ok) return unreadable(on);
        if (on.stdout.trim()) return null;
        for (const merged of [judgedTip, m.base].filter(Boolean)) {
          if ((await run(['merge-base', '--is-ancestor', sha, merged])).ok) return null;
        }
        return { kind: 'unreached', path: treePath, sha };
      };
      // No liveness term: `ephemeralSeat` implies a record, and a seat that is merely not running still has a tree to reclaim.
      if (seatName && ephemeralSeat) {
        const wt = rec && rec.worktree && rec.worktree.path ? rec.worktree.path : null;
        const busy = this._openTicketsFor(team, seatName, ticket.id).filter((t) => this._ticketAssigneeSeat(team, t) === seatName);
        if (busy.length > 0) downgrade = { kind: 'held', path: wt, held: busy[0].id };
        else {
          const beforeRemove = async (treePath) => {
            downgrade = await keepReason(treePath);
            return downgrade ? { keep: true, why: downgrade.kind } : null;
          };
          const r = await this.destroy(seatName, { beforeRemove }).catch((e) => ({ ok: false, error: e.message }));
          if (downgrade) downgrade.archived = !!(r && r.live) || !!rec.archivedAt;
          else removed = r || null;
        }
      } else if (seatName && remoteTree) {
        downgrade = await keepReason(remoteTree);
        if (!downgrade) {
          const r = await gitWorktree.removeWorktree(remoteTree).catch((e) => ({ ok: false, error: e.message }));
          removed = r && r.ok ? { ok: true, worktreeRemoved: true } : { ok: false, worktreeRemoved: false, error: (r && r.error) || 'unknown error', path: remoteTree };
        }
      } else if (promotionTree) {
        downgrade = fs.existsSync(promotionTree) ? await keepReason(promotionTree) : null;
        if (!downgrade) {
          const r = await gitWorktree.removeWorktree(promotionTree, { repo: team.root }).catch((e) => ({ ok: false, error: e.message }));
          removed = r && r.ok ? { ok: true, worktreeRemoved: true } : { ok: false, worktreeRemoved: false, error: (r && r.error) || 'unknown error', path: promotionTree };
        }
      }
      const del = downgrade && (downgrade.kind === 'dirty' || downgrade.kind === 'unreached' || downgrade.kind === 'held' || remoteTree)
        ? { ok: true, skipped: true }
        : m.merged === true && judgedTip
          ? await gitWorktree.deleteBranchIfAt(team.root, branch, judgedTip).catch((e) => ({ ok: false, error: e.message }))
          : await gitWorktree.deleteBranch(team.root, branch).catch((e) => ({ ok: false, error: e.message }));
      const parts = [];
      const unreachedWhy = downgrade && downgrade.kind === 'unreached'
        ? `its checked-out commit ${sha8(downgrade.sha)} is on no branch, and a removal would have left it with no ref. `
          + `Put that commit on a branch, then [agent:task accept ${ticket.id}] again to finish the cleanup`
        : '';
      if (seatName && remoteTree) {
        const kept = `the remote seat ${seatName} is not retired by accept; its tree ${remoteTree} was KEPT`;
        if (downgrade && downgrade.kind === 'dirty') {
          parts.push(`${kept} — it has uncommitted work that a removal would have deleted. ${reportTree ? 'Clear' : 'Commit or clear'} that tree, then `
            + `[agent:task accept ${ticket.id}] again to finish the cleanup`);
        } else if (unreachedWhy) {
          parts.push(`${kept} — ${unreachedWhy}`);
        } else if (downgrade) {
          parts.push(`${kept} — it could not be inspected (${downgrade.why}), and an unreadable tree is not evidence of a clean one`);
        } else {
          parts.push(removed && removed.worktreeRemoved
            ? `the remote seat ${seatName} is standing and was not retired; its tree ${remoteTree} was removed`
            : `the remote seat ${seatName} is standing and was not retired; its tree ${remoteTree} could NOT be removed (${removed && removed.error}) — remove it by hand`);
        }
      } else if (seatName) {
        const kept = downgrade && downgrade.archived
          ? `${seatName} was ARCHIVED, not retired, and its worktree was KEPT`
          : `${seatName} was NOT retired and its worktree was KEPT`;
        if (downgrade && downgrade.kind === 'held') {
          parts.push(`${seatName} was left in place because it holds ${downgrade.held}; its worktree and branch were KEPT — `
            + `accept again once ${downgrade.held} closes`);
        } else if (downgrade && downgrade.kind === 'dirty') {
          // A second accept is not refused here (state stays `done`, a downgrade never stamps `loopClosedOut`), so the recovery is the same verb again.
          parts.push(`${kept} — ${downgrade.path} has uncommitted work `
            + `that a removal would have deleted. ${reportTree ? 'Clear' : 'Commit or clear'} that tree, then `
            + `[agent:task accept ${ticket.id}] again to finish the cleanup`);
        } else if (unreachedWhy) {
          parts.push(`${kept} — ${downgrade.path}: ${unreachedWhy}`);
        } else if (downgrade) {
          parts.push(`${kept} — ${downgrade.path} could not be inspected `
            + `(${downgrade.why}), and an unreadable tree is not evidence of a clean one. That is usually a tree already removed; `
            + 'if so, delete the session from the sidebar');
        } else if (!ephemeralSeat) {
          // Split on liveness and on `rec` as `seatClause` does: `!ephemeralSeat` alone carries no claim about a seat that exited or has no record.
          parts.push(`${seatName} was ${this.sessions.has(seatName) ? 'LEFT RUNNING' : 'left alone (its session is not running)'} `
            + `and its worktree KEPT — ${rec ? 'it is not a one-shot ticket seat' : 'no record marks it a one-shot ticket seat'}, `
            + 'so acceptance does not retire it or touch its checkout');
        } else {
          parts.push(removed && removed.worktreeRemoved ? `${seatName} retired and its worktree removed`
            : removed && removed.error ? `${seatName} retired but its worktree could NOT be removed (${removed.error})`
              + `${removed.path ? ` — remove ${removed.path} by hand` : ' — remove it by hand'}`
              : `${seatName} retired`);
        }
      } else if (promotionTree) {
        parts.push(downgrade && downgrade.kind === 'dirty'
          ? `the promotion worktree ${promotionTree} was KEPT — it has uncommitted changes; clear them, then [agent:task accept ${ticket.id}] again to finish the cleanup`
          : unreachedWhy ? `the promotion worktree ${promotionTree} was KEPT — ${unreachedWhy}`
          : downgrade ? `the promotion worktree ${promotionTree} was KEPT — it could not be inspected (${downgrade.why})`
            : removed && removed.worktreeRemoved ? `the promotion worktree ${promotionTree} removed`
              : `the promotion worktree ${promotionTree} could NOT be removed (${removed && removed.error}) — remove it by hand`);
      }
      // Test `skipped` before `ok`: the skip returns ok:true, and reporting it as deleted sends the lead looking for a ref that is still there.
      parts.push(del.skipped ? `branch ${branch} was KEPT (the accept above is unfinished)`
        : del.ok ? `branch ${branch} deleted`
          : del.moved ? `branch ${branch} was KEPT — it moved past ${String(judgedTip).slice(0, 12)}, the commit judged merged, so it could NOT be deleted (${del.error})`
            : `branch ${branch} could NOT be deleted (${del.error})`);
      // Zero against a fallback is undecidable: empty and already-fast-forwarded count the same, so neither sentence is safe.
      // Name `c.base`, not `baseSha`, which may not be what the count measured against.
      const outcome = !c.ok
        ? `accepted — branch ${branch} is an ancestor of ${m.base}, but its commit count could NOT be obtained (${c.error || 'unknown error'}), so whether it carried any work is UNKNOWN`
        : c.count === 0 && measured
          // Say "torn down as empty" only where the tree was removed: a kept seat or a failed destroy() would make this clause contradict `parts`.
          ? `accepted — branch ${branch} has 0 commits beyond ${c.base}, so NOTHING was merged${removed && removed.worktreeRemoved ? '; it was torn down as empty' : ''}`
          : c.count === 0
            ? `accepted — branch ${branch} is an ancestor of ${m.base}, but ${why()}, where an empty branch and one already merged both count 0 — so whether it carried any work is UNKNOWN`
            : `accepted — merged into ${m.base}`;
      const complete = ((!!seatName && (ephemeralSeat || !!remoteTree)) || !!promotionTree) && !downgrade
        && !!removed && removed.ok !== false && removed.worktreeRemoved !== false
        && del.ok === true && !del.skipped;
      try {
        return finish(`ticket ${ticket.id} ${outcome}; ${parts.join('; ')}.`, !(downgrade && downgrade.kind === 'held'), complete, complete && c.ok && c.count > 0);
      } catch (e) {
        log.error('ticket', `accept ${ticket.id} by ${by}: the board save after the teardown failed: ${e.message}`);
        return { ok: false, closedOut: false,
          tornDown: true,
          text: `error: ticket ${ticket.id}: ${parts.join('; ')} — but the board could NOT be updated (${e.message}) — the ticket still reads done and unaccepted` };
      }
    },

    // Deliberately does not deliver on unpark: that is `assign`'s job, and a second delivery path would let the two disagree
    // about what a seat was told.
    _taskPark(session, team, intent, reply, ack = reply) {
      if (team.lead !== session.name) { reply(`error: only the team lead (${team.lead}) can park a ticket`); return; }
      if (!intent.id) { reply('error: park needs a ticket id — [agent:task park <id>]'); return; }
      const tickets = ticketsStore.loadForSave(team.root);
      const ticket = tickets.find((t) => t.id === intent.id);
      if (!ticket) { reply(`error: no ticket ${intent.id} on ${team.name}`); return; }
      const foreign = this._foreignRowRefusal(team, ticket);
      if (foreign) { reply(foreign); return; }
      if (ticket.state !== 'open') { reply(`error: ticket ${intent.id} is ${ticket.state}, not open — only an open ticket can be parked`); return; }
      const parking = !ticket.parked;
      if (parking) ticket.parked = true;
      else delete ticket.parked;
      if (ticket.parkedBy === 'cap') recordCapEnd(ticket, 'cap-drop', session.name, this._capClockNow());
      delete ticket.parkedBy;
      delete ticket.parkedCap;
      ticket.lastActivityAt = Date.now();
      // A parked ticket is exempt from the watchdog, so a stamp left behind
      // would spend the one nudge of the episode that starts when it unparks.
      ticket.nudgedAt = null;
      ticketsStore.save(team.root, tickets);
      this._reconcileTickets(team);
      this._broadcast('ipc-message', { type: 'task', from: session.name, to: ticket.assignee || '(backlog)', body: `ticket ${ticket.id} ${parking ? 'parked' : 'unparked'}` });
      log.info('intent', `task ${parking ? 'park' : 'unpark'} ${ticket.id} by ${session.name}`);
      ack(parking
        ? `ticket ${ticket.id} parked — held out of dispatch; [agent:task assign ${ticket.id} ${this._resolvableAssignTarget(team, ticket)}] releases it`
        : `ticket ${ticket.id} unparked → ${ticket.role || ticket.assignee || 'backlog'} — the spec was NOT re-sent; use [agent:task assign ${ticket.id} <role|name>] to deliver it`);
    },

    // scripts/clodex-team.js doTickets is a second implementation of this listing and must stay identical: that script is copied flat
    // into run/bin/ and may require node builtins only, so it cannot share this code.
    _taskList(session, team, intent, reply) {
      const filter = intent.filter || 'open';
      if (!TICKET_FILTERS.includes(filter)) {
        reply(`error: unknown filter "${filter}" — use one of: ${TICKET_FILTERS.join(', ')}`);
        return;
      }
      reply(this._taskListText(team, filter, Date.now(), team.solo ? null : team.name));
    },

    _sharedTaskList(session, names, intent, reply) {
      const filter = intent.filter || 'open';
      if (!TICKET_FILTERS.includes(filter)) {
        reply(`error: unknown filter "${filter}" — use one of: ${TICKET_FILTERS.join(', ')}`);
        return;
      }
      let team;
      try { team = loadManifest(names[0]); } catch (e) { reply(`error: ${e.message}`); return; }
      reply(`[teams ${names.join(', ')} share this board — read-only: ${session.name} is on neither roster]\n${this._taskListText(team, filter, Date.now())}`);
    },

    _taskListText(team, filter, now, own = null) {
      const board = ticketsStore.withArchive(team.root, ticketsStore.read(team.root)).slice().sort((a, b) => {
        const na = Number(String(a.id).replace(/^t/, '')) || 0;
        const nb = Number(String(b.id).replace(/^t/, '')) || 0;
        return na - nb;
      });
      const mine = own ? this._ownRowFilter({ ...team, name: own }) : () => true;
      const tickets = board.filter(mine);
      const holds = mergeHold ? mergeHold.held(team.root, now) : [];
      const heldBlock = filter === 'open' ? heldLines(holds, { root: team.root, team: team.name, rows: tickets, now, age: humanizeAge }) : '';
      const others = new Map();
      if (own) {
        for (const t of board) {
          if (mine(t) || (filter !== 'all' && t.state !== filter)) continue;
          others.set(t.team, (others.get(t.team) || 0) + 1);
        }
      }
      const othersLine = [...others].map(([name, n]) => `\n(+${n} rows of team ${name})`).join('');
      if (!tickets.length) return `no tickets on ${team.name}${heldBlock}${othersLine}`;
      const shown = filter === 'all' ? tickets : tickets.filter((t) => t.state === filter);
      // The board shows the role the lead filed the ticket under; `assignee` is a delivery-time pin to a concrete seat,
      // not the name the lead is looking for.
      const shownFor = (t) => t.role || t.assignee || '—';
      const respecMark = (t) => (Array.isArray(t.respecs) && t.respecs.length ? ` (respec'd ×${t.respecs.length})` : '');
      const holdMark = (t) => {
        const mark = mergeMark(t, holds, team.root);
        return mark ? ` ${mark.text}` : '';
      };
      const flakyMark = (t) => {
        const text = filter === 'open' ? '' : flakeMark(t);
        return text ? ` (${text})` : '';
      };
      const mergeWaitingMark = (t) => {
        if (!t.mergeWaiting || t.mergeWaiting === 'trunk-held') return '';
        const { ticket: ahead, team: aheadTeam } = t.mergeWaitingHold || {};
        const [withId] = mergeBatchTicketsOf(t) || [];
        if (t.mergeWaiting === 'testing-candidate' && t.mergeRetry) return ` (accepted: ${mergeRetryText(t.mergeRetry)})`;
        if (t.mergeWaiting === 'testing-candidate' && withId && withId !== t.id) return ` (accepted: tested together with ${withId})`;
        if (t.mergeWaiting === 'testing-candidate') return ` (accepted: testing its merge${homeSuiteMark(t.mergeWaitingHome, now)})`;
        const behind = ahead ? ` behind ${ahead}${aheadTeam && t.team && aheadTeam !== t.team ? ` of team ${aheadTeam}` : ''}` : '';
        return ` (merge waiting: ${t.mergeWaiting}${behind}${t.mergeWaiting === 'merging' ? homeSuiteMark(t.mergeWaitingHome, now) : ''})`;
      };
      // Shaped unlike the parenthetical marks beside it on purpose: "needs me" must be told apart from "waiting its turn" without reading words.
      const mergeErrorMark = (t) => (t.mergeError && t.mergeError !== 'unverified' ? ` !! MERGE FAILED: ${t.mergeError}` : '');
      const stepOf = this._ticketStepReader(team, now);
      const stoppedMark = (t) => {
        if (t.state !== 'done' || mergeErrorMark(t)) return '';
        const step = stepOf(t);
        return step && step.code === 'stopped' ? ` !! STOPPED: ${step.text.slice('stopped: '.length)}` : '';
      };
      const capMark = (t) => (t.parked && t.parkedBy === 'cap' ? ` (parked: cap ${t.parkedCap || '?'})` : '');
      const retryMark = (t) => {
        const s = boxRetryState(t, now);
        if (!s || s.kind === 'armed' || (s.kind === 'due' && !s.reason)) return '';
        if (s.kind === 'due') return `, due, not admitted: ${s.reason}`;
        return ` (auto retry ${s.n}/${BOX_RETRY_MAX} ${s.kind} on ${s.runner} for ${humanizeAge(now - s.since)})`;
      };
      const boxHoldMark = (t) => (t.boxHoldReason ? ` held: box — ${t.boxHoldReason}${t.boxRetry ? ` (auto retry ${t.boxRetry.attempts + 1}/${BOX_RETRY_MAX}${t.boxRetry.unconfirmed ? `, waiting: box job ${t.boxRetry.unconfirmed.jobId} not confirmed cancelled` : retryMark(t)})` : ''}` : retryMark(t));
      const row = (t) =>
        `${t.id} [${t.state}${t.parked ? ' parked' : ''}]${holdMark(t)}${reportMark(t)}${stagingMark(t)}${unreviewedMark(t)}${boxHoldMark(t)} ${shownFor(t)} ${humanizeAge(now - (t.openedAt || now))} — ${t.title || '(untitled)'}${capMark(t)}${respecMark(t)}${mergeWaitingMark(t)}${mergeErrorMark(t)}${stoppedMark(t)}${flakyMark(t)}`;
      const reportMark = (t) => (t.done === 'report' ? ' [report]' : '');
      const stagingMark = (t) => (t.staging ? ' [staging]' : t.promotion ? ' [promotion]' : '');
      const unreviewedMark = (t) => (t.state === 'done' && t.unreviewed ? ' [unreviewed]' : '');
      const verifyMark = (t) => {
        if (t.state !== 'done' || t.verifyHold || (t.loopStep !== 'verify' && t.loopStep !== 'review') || stoppedMark(t)) return '';
        const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
        const age = vp && typeof vp.since === 'number' ? ` (${humanizeAge(now - vp.since)})` : '';
        if (vp && vp.phase === 'suite') return `${Number(vp.run) === 2 ? ` in verify: re-measuring${age}` : ` in verify: suite run 1${age}`}${homeSuiteMark(vp.home, now)}`;
        if (vp && vp.phase === 'reviewer') return ' in verify: spawning reviewer';
        if (vp && vp.phase === 'artifact') return ' in verify: artifact review';
        return ` in verify: review round ${(Number(t.reviewRound) || 0) + 1}`;
      };
      const closedRow = (t) =>
        `${t.id} [${t.state}]${holdMark(t)}${reportMark(t)}${stagingMark(t)}${unreviewedMark(t)}${verifyMark(t)}${boxHoldMark(t)} ${shownFor(t)} closed ${humanizeAge(now - t.closedAt)} ago — ${t.title || '(untitled)'}${respecMark(t)}${mergeWaitingMark(t)}${mergeErrorMark(t)}${stoppedMark(t)}`;
      const lines = shown.map(row);
      const head = filter === 'open' ? `tickets on ${team.name}` : `tickets on ${team.name} [${filter}]`;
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
          + ' — [agent:task list done], [agent:task list cancelled] or [agent:task list all])'
        : '';
      if (!shown.length) {
        return closed.length
          ? `no open tickets on ${team.name}${recentBlock}${heldBlock}${tail}${othersLine}`
          : `no ${filter} tickets on ${team.name}${othersLine}`;
      }
      return `${head}:\n${lines.join('\n')}${recentBlock}${heldBlock}${tail}${othersLine}`;
    },

    _ticketStepReader(team, now = Date.now()) {
      let facts = null;
      return (t) => {
        if (t.state === 'done' && !facts) facts = { holds: mergeHold ? mergeHold.held(team.root, now) : [], lock: readSuiteLock(team.root, { fs, isAlive }) };
        const { holds, lock } = facts || { holds: [], lock: null };
        return ticketStep(t, stepHold(t, holds, team.root, mergeMark(t, holds, team.root)), lock, now);
      };
    },

    _seatTicketStep(tickets, name, open, stepOf) {
      const t = open || tickets.filter((x) => x && x.state === 'done' && x.assignee === name && !x.closedOut)
        .sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0))[0];
      const step = t ? stepOf(t) : null;
      return step && step.code !== 'done' ? step : null;
    },

    _seatOpenTicket(team, tickets, name, live, own) {
      const role = matchSeatRole(team, name);
      return tickets.find((t) => own(t) && t.state === 'open' && t.assignee != null && !t.parked
        && (t.assignee === name || t.assignee === role
          || this._ticketAssigneeSeat(team, t, live) === name)) || null;
    },

    _broadcastTicketStep(name, open, step, always) {
      if (!(this._ticketStepSent instanceof Map)) this._ticketStepSent = new Map();
      const key = JSON.stringify([open ? open.id : null, step && [step.code, step.since, stepText(step, step.since)]]);
      if (!always && this._ticketStepSent.get(name) === key) return;
      this._ticketStepSent.set(name, key);
      this._broadcast('session-ticket', { name, ticket: open ? open.id : null, ticketStep: step });
    },

    _pushTicketSteps(root, saved = null) {
      try {
        const tickets = saved || ticketsStore.read(root);
        for (const teamName of this._teamsOnRoot(root)) {
          const team = loadManifest(teamName);
          if (team.solo) continue;
          const live = this._teamLiveSeatNames(team);
          const own = this._ownRowFilter(team);
          const mine = tickets.filter((t) => t && own(t));
          const stepOf = this._ticketStepReader(team);
          for (const name of live) {
            const open = this._seatOpenTicket(team, mine, name, live, own);
            this._broadcastTicketStep(name, open, this._seatTicketStep(mine, name, open, stepOf), false);
          }
        }
      } catch (e) {
        log.warn('ticket', `ticket steps of ${root} were not pushed: ${e.message}`);
      }
    },

    // Solo boards no-op: their live seats are every agent session in the repo, none
    // enrolled, so reconciling would hand specs to sessions that never opted in.
    _reconcileTickets(team) {
      this._cancelBoxRuns(team);
      if (team && team.solo) return;
      let tickets;
      try { tickets = ticketsStore.loadForSave(team.root); } catch (e) {
        log.error('ticket', `reconcile of ${team.name}'s board left to the next sweep: ${e.message}`);
        return;
      }
      const unstamped = tickets.filter((t) => t && typeof t === 'object' && !t.team);
      if (unstamped.length && this._teamsOnRoot(team.root).length === 1) {
        for (const t of unstamped) t.team = team.name;
        try { ticketsStore.save(team.root, tickets); } catch (e) { log.error('ticket', `team stamp on ${team.name}'s board failed: ${e.message}`); }
      }
      if (!this._ticketStepsFollowed) this._ticketStepsFollowed = ticketsStore.onSave((root, saved) => this._pushTicketSteps(root, saved));
      const live = this._teamLiveSeatNames(team);
      const own = this._ownRowFilter(team);
      const mine = tickets.filter((t) => t && own(t));
      const stepOf = this._ticketStepReader(team);
      for (const name of live) {
        const open = this._seatOpenTicket(team, mine, name, live, own);
        if (open) this._ticketWatch.set(name, { root: team.root, team: team.name, role: matchSeatRole(team, name) });
        else this._ticketWatch.delete(name);
        this._broadcastTicketStep(name, open, this._seatTicketStep(mine, name, open, stepOf), true);
      }
    },

    _touchTicketActivity(name) {
      const w = this._ticketWatch.get(name);
      if (!w) return;
      let tickets;
      try { tickets = ticketsStore.loadForSave(w.root); } catch (e) {
        log.error('ticket', `activity of ${name} not stamped: ${e.message}`);
        return;
      }
      let changed = false;
      const now = Date.now();
      let team = null;
      try { team = (w.team && typeof loadManifest === 'function') ? loadManifest(w.team) : resolveTeam(w.root || ''); } catch { team = null; }
      // Walk live seats once outside the loop: this runs on every non-idle edge and
      // the team resolve and seat walk are filesystem work.
      const live = team ? this._teamLiveSeatNames(team) : null;
      const own = this._ownRowFilter(team);
      for (const t of tickets) {
        if (t.state !== 'open' || !own(t)) continue;
        if (t.assignee === name || (w.role && t.assignee === w.role)
          || (team && this._ticketAssigneeSeat(team, t, live) === name)) {
          t.lastActivityAt = now;
          if (t.nudgedAt) t.nudgedAt = null;
          if (t.earlyWake && !t.earlyWake.answeredAt) t.earlyWake.answeredAt = now;
          changed = true;
        }
      }
      if (changed) ticketsStore.save(w.root, tickets);
    },

    startTicketWatchdog(intervalMs = 60000) {
      if (this._ticketWatchdogTimer) return;
      this._ticketWatchdogTimer = setInterval(() => { try { loopWork.run('ticket watchdog', () => this._sweepTickets()); } catch (e) { log.error('ticket', `watchdog sweep failed: ${e.message}`); } }, intervalMs);
      if (this._ticketWatchdogTimer.unref) this._ticketWatchdogTimer.unref();
      this._bootRequeue = this._requeueWaitingMerges().catch((e) => log.error('ticket', `boot requeue of waiting merges failed: ${e && e.message ? e.message : String(e)}`));
    },

    _sweepTickets(now = Date.now()) {
      try { if (typeof this._sweepParkWake === 'function') this._sweepParkWake(now); } catch (e) { log.error('inject', `park-wake sweep failed: ${e.message}`); }
      if (typeof pruneStaleRows === 'function') pruneStaleRows().catch((e) => log.error('team', `roster prune failed: ${e.message}`));
      if (typeof this._flushSuiteHoldNotices === 'function') this._flushSuiteHoldNotices();
      this._runBoardOwed();
      const sweptBoards = new Set();
      const sweptTeams = new Set();
      const reconciledTeams = new Set();
      const sweeps = [];
      for (const s of this.sessions.values()) {
        if (!s.agentType || s._dead) continue;
        let team; try { team = this._teamOf(s); } catch { team = null; }
        if (!team) continue;
        if (!sweptTeams.has(team.file)) {
          sweptTeams.add(team.file);
          const unstamped = !sweptBoards.has(team.root);
          if (unstamped) this._archivePassFor(team.root, now);
          sweptBoards.add(team.root);
          // Not awaited: a slow git probe must not hold up the badge reconcile;
          // overlap is handled by _stallProbing.
          sweeps.push(this._sweepTeamTickets(team, now, { unstamped }).catch((e) => log.error('ticket', `stall sweep failed: ${e.message}`)));
        }
        if (!reconciledTeams.has(team.file)) {
          reconciledTeams.add(team.file);
          this._reconcileTickets(team);
          this._resumeOrphanedVerify(team);
          sweeps.push(this._boxRetrySweep(team, now).catch((e) => log.error('ticket', `box retry sweep failed: ${e.message}`)));
          this._sweepFinishedHands(team, now);
          this._startCapParked(team, this.sessions.get(team.lead));
          try { this._flushDueRides(this.sessions.get(team.lead), now); } catch (e) { log.error('ticket', `ride backstop for ${team.lead} failed: ${e.message}`); }
        }
      }
      return Promise.all(sweeps);
    },

    _archivePassFor(root, now = Date.now()) {
      if (!this._lastArchiveAt) this._lastArchiveAt = new Map();
      const last = this._lastArchiveAt.get(root);
      const draining = !!(last && last.remaining > 0 && last.moved > 0 && last.passes < ARCHIVE_DRAIN_MAX_PASSES);
      if (last && !draining && now - last.at < ARCHIVE_PASS_INTERVAL_MS) return null;
      const passes = draining ? last.passes + 1 : 1;
      this._lastArchiveAt.set(root, { at: now, remaining: 0, moved: 0, passes });
      let res;
      try {
        res = ticketsStore.archiveOldTickets(root, { now });
      } catch (e) {
        log.error('ticket', `archive: ${root} failed: ${e && e.message ? e.message : String(e)}`);
        return null;
      }
      this._lastArchiveAt.set(root, { at: now, remaining: res.remaining, moved: res.moved, passes });
      if (res.moved) log.info('ticket', `archive: ${root} moved ${res.moved}, ${res.remaining} remain, ${res.ms}ms`);
      return res;
    },

    async _stallEvidence(team, ticket) {
      const out = { tool: null, commits: null, dirty: null, apiError: null };
      const seat = this._ticketAssigneeSeat(team, ticket);
      if (seat && !this._isRemoteSeat(seat)) {
        try {
          const link = pathFor(REGISTRY_DIR, seat, 'transcript');
          // The wide re-read runs only when the tail named no tool: a later moment
          // for that field beats no field at all.
          const file = fs.realpathSync(link);
          const tail = readTail(fs, file);
          out.tool = lastToolFromFile(fs, file, tail);
          // Measured: the error record sits at most 2957 bytes from EOF (p90 1985),
          // so the 64KB window is not widened for it.
          out.apiError = lastApiErrorFrom(tail);
        } catch { /* no transcript, codex, or unreadable — omit the field */ }
      }
      const wt = ticket.worktree || null;
      if (wt && wt.branch) {
        const r = await gitWorktree.commitsOnBranch(team.root, wt.branch, wt.baseSha || null)
          .catch(() => ({ ok: false }));
        if (r && r.ok && typeof r.count === 'number') out.commits = r.count;
      }
      if (wt && wt.path) {
        const d = await gitWorktree.isDirty(wt.path).catch(() => ({ ok: false }));
        if (d && d.ok) out.dirty = d.dirty === true;
      }
      return out;
    },

    // Matches on ephemeral + reviewTicket, the fields review-done routes a verdict on,
    // and returns every match: keepHold leaves a round-1 seat live under the same ticket id.
    _liveReviewSeatsFor(team, ticketId) {
      const out = [];
      for (const s of this.sessions.values()) {
        if (!s.agentType || s._dead) continue;
        let root; try { root = this._projectRootFor(s); } catch { root = null; }
        if (!root || root !== team.root) continue;
        let rec = null;
        try { rec = getPersistence().get(s.name); } catch { rec = null; }
        if (rec && rec.ephemeral && rec.reviewTicket === ticketId) out.push(s);
      }
      return out;
    },

    _retireReviewSeatsFor(team, ticketId, why) {
      const retired = [];
      try {
        for (const s of this._liveReviewSeatsFor(team, ticketId)) {
          try {
            this._sendToSession(s.name, 'session:context-action', {
              action: 'retired', name: s.name, disposition: 'discard',
            });
            let rec = null;
            try { rec = getPersistence().get(s.name); } catch { rec = null; }
            const ticket = this._loadTicket(team, ticketId);
            if (rec && ticket) {
              const round = (Number(ticket.reviewRound) || 0) + 1;
              const w = this._writeReviewCost(s.name, team, ticket, rec, round, null, null);
              if (!w.ok) {
                log.warn('ticket', `ticket ${ticketId}: review cost for the ${why} round not captured for ${s.name} (${w.error}) — the seat is about to be reaped, so this round's spend is unrecoverable`);
              }
            } else {
              log.warn('ticket', `ticket ${ticketId}: review cost not captured for ${s.name} (no ${rec ? 'ticket' : 'record'}) — the seat is about to be reaped, so this round's spend is unrecoverable`);
            }
            const r = this.kill(s.name);
            if (r && typeof r.catch === 'function') {
              r.catch((e) => log.error('ticket',
                `reviewer ${s.name} did NOT retire after all for ${ticketId} — it is STILL LIVE: ${e.message}`));
            }
            retired.push(s.name);
          } catch (e) {
            log.error('ticket', `retiring reviewer ${s.name} for ${ticketId} failed: ${e.message}`);
          }
        }
        if (retired.length) {
          // Log says retiring, not retired, and the push stays synchronous: kill() is async,
          // so deferring the push would leave the list and the message empty.
          log.info('intent', `ticket ${ticketId} ${why} — retiring ${retired.length} live reviewer seat(s) (discard): ${retired.join(', ')}`);
        }
      } catch (e) {
        log.error('ticket', `reviewer teardown for ${ticketId} failed: ${e.message}`);
      }
      return retired;
    },

    // One ps call for the whole table, tree discovered from the snapshot. Null on failure:
    // the classifier reads null as no CPU signal and zero as the wedge verdict.
    _samplePtyTreeCpuMs(pid) {
      return new Promise((resolve) => {
        if (!Number.isInteger(pid) || pid <= 0) { resolve(null); return; }
        try {
          childProcess.execFile('ps', ['-axo', 'pid=,ppid=,time='], { timeout: 5000 }, (err, stdout) => {
            if (err) { resolve(null); return; }
            resolve(sumTreeCpuMs(parsePsRows(stdout), pid));
          });
        } catch { resolve(null); }
      });
    },

    // Review and stall probes keep separate session field pairs so one probe's
    // baseline cannot corrupt the other's clock.
    _sampleSeatLiveness(s, now, stallMs, kind) {
      const sampleField = kind === 'stall' ? '_stallLiveSample' : kind === 'early' ? '_earlyLiveSample' : '_reviewLiveSample';
      const onceField = kind === 'stall' ? '_stallWedgedOnce' : kind === 'early' ? '_earlyWedgedOnce' : '_reviewWedgedOnce';
      return (async () => {
        const size = this._seatTranscriptSize(s.name);
        // Sample the whole pty tree: a seat inside a long tool call has its CPU in the
        // child, so a root-only sample calls a working seat wedged.
        const cpuMs = await this._samplePtyTreeCpuMs(s.pty && s.pty.pid);
        const prev = s[sampleField] || null;
        const cur = {
          at: now,
          size,
          cpuMs,
          // Seed lastGrowthAt at the first sample rather than null: a flat stretch we
          // never measured is a confidently wrong field.
          lastGrowthAt: (!prev || didGrow(prev.size, size)) ? now : (prev.lastGrowthAt || prev.at),
        };
        const r = classifyReviewSeat(prev, cur, { stallMs });
        // A gap too short to read is not a sample: overwriting the baseline resets the clock
        // every sweep, and below MIN_GAP_MS the probe would answer unknown forever.
        if (r.verdict !== 'unknown' || !prev) s[sampleField] = cur;
        // Two consecutive wedged verdicts: Linux procps reports CPU in whole seconds, so a
        // short composing turn reads exactly 0 there, identical to a wedge.
        let verdict = r.verdict;
        if (verdict === 'wedged') {
          const confirmed = s[onceField] === true;
          s[onceField] = true;
          if (!confirmed) verdict = 'unknown';
        } else if (r.verdict !== 'unknown') {
          s[onceField] = false;
        }
        return { ...r, verdict };
      })();
    },

    _wakeSeatEligible(team, seat, now, stallMs) {
      if (!seat || seat._dead) return false;
      if (seat.name === team.lead) return false;
      // One wake per seat per stall window across all its tickets: the composer is per
      // seat and a second Ctrl-U destroys what the first produced.
      if (seat._stallWakeAt && (now - seat._stallWakeAt) < stallMs) return false;
      if (!(adapterFor(seat.agentType) || {}).caps?.transcript) return false;
      // An unreadable size leaves the wedge verdict on CPU alone, so refuse.
      if (this._seatTranscriptSize(seat.name) < 0) return false;
      if (seat.activityState !== 'idle') return false;
      // Injection ends with Enter, which would answer the permission dialog.
      if (seat.needsAttention && seat.needsAttention.kind === 'permission') return false;
      // The spec latch redelivers the actual content; a wake's induced turn would clear
      // it as consumed while Ctrl-U destroyed the draft it was about.
      if (seat._specUnconfirmed) return false;
      // Same for unconfirmed dms: the induced turn would clear the fifo before its report
      // told the senders. `_dmUnconfirmedLast` does not block, those senders were told.
      if (seat._dmUnconfirmed && seat._dmUnconfirmed.length) return false;
      try { if (isDraftOpen(seat)) return false; } catch { return false; }
      return true;
    },

    // The wake line carries a no-spec exit: the eaten draft may have been the spec with
    // its latch retry spent, and a seat knowing only a ticket id could not say so.
    _wakeText(ticket, now, lead, last = ticket.lastActivityAt || ticket.openedAt || now) {
      return `[ticket ${ticket.id} wake] this ticket has had no activity for ${humanizeAge(now - last)} `
        + `and this seat has taken no turn in that time, so this is an automated wake — nothing new is being asked. `
        + `If your last turn was interrupted (an API error, a lost delivery), resume the ticket and close with `
        + `${ticketCloseVerb(ticket.id)} as before. If you are already working or have already closed it, ignore this. `
        + `If you never received the ticket's spec, say so: [agent:dm ${lead}] ticket ${ticket.id} reached me with no spec.`;
    },

    // No `parkable`: a parked wake drains on the seat's next turn, which never comes.
    // produce aborts inside the queue's critical section so null cancels the Ctrl-U.
    _wakeStalledSeat(team, ticket, seat, now, stallMs, last) {
      const tid = ticket.id;
      const seenAt = ticket.lastActivityAt || null;
      const finalText = this._buildDeliveryText(seat, 'ticket-watchdog',
        this._wakeText(ticket, now, team.lead, last), 'dm', `[ticket ${tid} wake]`);
      this._injectText(seat, '', {
        produce: () => {
          try {
            if (!this._wakeSeatEligible(team, seat, now, stallMs)) return null;
            const fresh = ticketsStore.loadForSave(team.root);
            const rec = fresh.find((x) => x.id === tid);
            if (!rec) return null;
            if (!ticketInFlight(rec)) return null;
            // Bound the wake to the episode it was decided for: activity since ends the stall,
            // and waking then spends the next episode's one wake.
            if ((rec.lastActivityAt || null) !== seenAt) return null;
            // The real double-wake dedup: the decision sits outside the `_stallProbing`
            // window, so whichever producer runs first stamps.
            const recLast = rec.lastActivityAt || rec.openedAt || 0;
            if (rec.wakeAt && rec.wakeAt - recLast > 0) return null;
            rec.wakeAt = now;
            ticketsStore.save(team.root, fresh);
            // Seat-side half of the budget, stamped in the same critical section as the record's;
            // on the session so it dies with the seat rather than denying a reused name a wake.
            seat._stallWakeAt = now;
            return finalText;
          } catch (e) {
            log.error('ticket', `wake stamp for ${tid} failed: ${e.message}`);
            return null;
          }
        },
      });
    },

    _earlyWakeText(ticket, idleMs) {
      return `[ticket ${ticket.id} idle] This seat has been idle for ${Math.floor(idleMs / 60000)} minutes with ticket ${ticket.id} open. `
        + 'If you are already waiting on a command or a reply, keep waiting; do not restart it. Otherwise resume the ticket.';
    },

    _earlyWakeOpen(team, ticket, seat, now, earlyMs, stallMs, queued = 0) {
      if (!ticket || ticket.state !== 'open' || ticket.parked || ticket.loopStep || ticket.verifyHold) return false;
      if (ticket.assignee == null || !ticketStarted(ticket)) return false;
      if (!seat || this.sessions.get(seat.name) !== seat) return false;
      const idleMs = now - Math.max(ticket.lastActivityAt || ticket.openedAt || now, seat.activityTs || 0);
      if (idleMs < earlyMs || idleMs >= stallMs) return false;
      if (this._ticketAssigneeSeat(team, ticket) !== seat.name) return false;
      const sent = ticket.earlyWake;
      if (sent && sent.round === (Number(ticket.reworkRound) || 0) && sent.born === this._bornFor(seat.name)) return false;
      if (!this._wakeSeatEligible(team, seat, now, stallMs) || !this._seatAwaitsNothing(seat, queued)) return false;
      const born = this._bornFor(seat.name);
      return !ticketsStore.load(team.root).some((o) => o.id !== ticket.id && o.state === 'open'
        && o.earlyWake && o.earlyWake.born === born && o.earlyWake.at > (seat.activityTs || 0)
        && this._ticketAssigneeSeat(team, o) === seat.name);
    },

    async _maybeEarlyWake(team, ticket, seat, now, earlyMs, stallMs) {
      if (!this._earlyWakeOpen(team, ticket, seat, now, earlyMs, stallMs)) return;
      const decidedAt = Date.now();
      const tid = ticket.id;
      const seenAt = ticket.lastActivityAt || null;
      const seenSeatAt = seat.activityTs || 0;
      const round = Number(ticket.reworkRound) || 0;
      const born = this._bornFor(seat.name);
      if ((await this._sampleSeatLiveness(seat, now, stallMs, 'early')).verdict !== 'wedged') return;
      const idleMs = now - Math.max(ticket.lastActivityAt || ticket.openedAt || now, seenSeatAt);
      const finalText = this._buildDeliveryText(seat, 'ticket-watchdog', this._earlyWakeText(ticket, idleMs), 'dm', `[ticket ${tid} idle]`);
      this._injectText(seat, '', {
        produce: () => {
          try {
            const fresh = ticketsStore.loadForSave(team.root);
            const rec = fresh.find((x) => x.id === tid);
            if (!rec || (rec.lastActivityAt || null) !== seenAt || (seat.activityTs || 0) !== seenSeatAt) return null;
            if ((Number(rec.reworkRound) || 0) !== round || this._bornFor(seat.name) !== born) return null;
            const writeAt = now + Math.max(0, Date.now() - decidedAt);
            if (!this._earlyWakeOpen(team, rec, seat, writeAt, earlyMs, stallMs, 1)) return null;
            rec.earlyWake = { at: now, round, born };
            recordEvent(rec, { at: now, kind: 'early-wake', by: 'ticket-loop', idleMs, round });
            ticketsStore.save(team.root, fresh);
            log.info('ticket', `early wake ${tid} ${seat.name} idleMs=${idleMs} round=${round}`);
            return finalText;
          } catch (e) {
            log.error('ticket', `early wake stamp for ${tid} failed: ${e.message}`);
            return null;
          }
        },
      });
    },

    // Samples come from consecutive sweeps, not from sleeping inside the pass; the sample
    // lives on the session so it dies with the seat, not in a name-keyed map.
    async _probeReviewSeat(team, ticket, now, stallMs) {
      const seats = this._liveReviewSeatsFor(team, ticket.id);
      if (!seats.length) return null;
      let worst = null;
      for (const s of seats) {
        const r = await this._sampleSeatLiveness(s, now, stallMs, 'review');
        // Any moving or unknown seat suppresses: a stranded round-1 seat must not raise an
        // alarm about a round 2 that is working.
        if (r.verdict === 'moving' || r.verdict === 'unknown') {
          return { seat: s.name, ...r };
        }
        if (!worst) worst = { seat: s.name, ...r };
      }
      return worst;
    },

    _stampEscalationUndelivered(team, ticketId, step, body) {
      try {
        const tickets = ticketsStore.loadForSave(team.root);
        const rec = tickets.find((t) => t.id === ticketId);
        if (!rec || !rec.mergeError) return false;
        rec.escalationUndelivered = { step, body };
        ticketsStore.save(team.root, tickets);
        return true;
      } catch (e) {
        log.error('ticket', `undelivered escalation stamp for ${ticketId} failed: ${e.message}`);
        return false;
      }
    },

    _sweepUndeliveredMergeErrors(team, tickets) {
      for (const t of tickets) {
        const u = t.escalationUndelivered;
        if (!t.mergeError || !u || typeof u.body !== 'string') continue;
        if (t.state !== 'done' || t.closedOut) continue;
        const tid = t.id;
        const step = u.step;
        const body = `${u.body}\n\n(re-sent by the stall sweep: this escalation did not reach ${team.lead} when it fired)`;
        const r = this._gatedDeliver(team.lead, 'ticket-watchdog', body, true, `[ticket ${tid} ESCALATED]`);
        if (!(r && (r.queued || r.parked))) continue;
        try {
          const fresh = ticketsStore.loadForSave(team.root);
          const rec = fresh.find((x) => x.id === tid);
          if (rec && rec.escalationUndelivered) { delete rec.escalationUndelivered; ticketsStore.save(team.root, fresh); }
        } catch (e) { log.error('ticket', `undelivered escalation clear for ${tid} failed: ${e.message}`); }
        log.info('ticket', `ticket ${tid}: re-surfaced the undelivered merge escalation (${step}) to ${team.lead}`);
      }
    },

    _sweepMergedUnaccepted(team, tickets, now) {
      for (const t of tickets) {
        if (typeof t.mergedAt !== 'number' || t.mergedNudgedAt) continue;
        if (t.state !== 'done') continue;
        // An accept that did not close the ticket out still owes a step, whoever ran it. The
        // loop's half asks `loopClosedOut` because its tree-keeping arms set `closedOut`.
        const owes = t.acceptedBy === 'ticket-loop' ? !t.loopClosedOut : !t.closedOut;
        if (!owes && (t.acceptedAt || t.closedOut)) continue;
        if (t.mergeError) continue;
        if (now - t.mergedAt < MERGED_ACCEPT_NUDGE_MS) continue;
        const tid = t.id;
        const body = `[ticket ${tid} merged ${humanizeAge(now - t.mergedAt)} ago, not accepted] Step owed: \`[agent:task accept ${tid}]\`.`;
        this._gatedDeliver(team.lead, 'ticket-watchdog', body, false,
          `[ticket ${tid} merged, not accepted]`,
          () => {
            try {
              const fresh = ticketsStore.loadForSave(team.root);
              const rec = fresh.find((x) => x.id === tid);
              if (!rec) return;
              if (rec.mergedNudgedAt) return;
              rec.mergedNudgedAt = now;
              ticketsStore.save(team.root, fresh);
            } catch (e) { log.error('ticket', `merged nudge stamp for ${tid} failed: ${e.message}`); }
          });
      }
    },

    _alarmCapParked(team, ticket, now, stallMs) {
      const tid = ticket.id;
      const t = ticketsStore.read(team.root).find((x) => x.id === tid);
      if (!t || t.state !== 'open' || !t.parked || t.parkedBy !== 'cap') return;
      const last = t.lastActivityAt || t.openedAt || now;
      if (now - last < stallMs) return;
      if (t.nudgedAt && t.nudgedAt >= last) return;
      const { cap } = this._handCap(team);
      if (cap == null || this._liveHandCount(team) < cap) return;
      const seenAt = t.lastActivityAt || null;
      const body = `[ticket ${tid}] parked by the hand cap for ${humanizeAge(now - last)} (${t.parkedCap || 'cap'}): no hand has retired since. `
        + `Retire a finished hand, raise the cap ([agent:team hands ${cap + 1}]), or park it on purpose ([agent:task park ${tid}]).`;
      this._gatedDeliver(team.lead, 'ticket-watchdog', body, false, '', () => {
        try {
          const fresh = ticketsStore.loadForSave(team.root);
          const rec = fresh.find((x) => x.id === tid);
          if (!rec || !rec.parked || rec.parkedBy !== 'cap') return;
          if ((rec.lastActivityAt || null) !== seenAt) return;
          rec.nudgedAt = now;
          recordEvent(rec, { at: now, kind: 'nudge', by: 'ticket-loop' });
          ticketsStore.save(team.root, fresh);
        } catch (e) { log.error('ticket', `cap-parked nudge stamp for ${tid} failed: ${e.message}`); }
      });
    },

    _stallDialog(seat, now) {
      const attn = seat && seat.needsAttention;
      if (!attn || attn.kind !== 'permission') return null;
      const source = attn.source || null;
      const pending = source !== 'screen' && seat.streamPermissions ? [...seat.streamPermissions.values()] : [];
      const own = pending.filter((p) => p.ts === attn.ts).pop() || null;
      const request = own || pending[pending.length - 1] || null;
      const shown = request && !own
        ? { message: `${request.displayName || request.toolName || 'a tool'}${request.preview ? `: ${request.preview}` : ''}`, ts: request.ts }
        : attn;
      return {
        message: shown.message, age: humanizeAge(now - shown.ts), source, stream: !!request,
        permit: request && seat._permRelayed && seat._permRelayed.has(request.id) ? { seat: seat.name, id: request.id } : null,
      };
    },

    async _sweepTeamTickets(team, now, { unstamped = true } = {}) {
      const stallMs = (typeof team.watchdogMs === 'number' && team.watchdogMs > 0) ? team.watchdogMs : TICKET_STALL_MS;
      const earlyMs = typeof team.earlyWakeMs === 'number' ? team.earlyWakeMs : EARLY_WAKE_MS;
      const early = [];
      const own = this._ownRowFilter(team);
      const tickets = ticketsStore.loadForSave(team.root).filter((t) => (t && t.team === team.name) || (unstamped && own(t)));
      try { this._sweepMergedUnaccepted(team, tickets, now); } catch (e) {
        log.error('ticket', `merged-unaccepted sweep failed: ${e.message}`);
      }
      try { this._sweepUndeliveredMergeErrors(team, tickets); } catch (e) {
        log.error('ticket', `undelivered merge escalation sweep failed: ${e.message}`);
      }
      // Walk live seats once per board: each `_ticketAssigneeSeat` resolution would
      // otherwise re-walk the run directory.
      const live = this._teamLiveSeatNames(team);
      for (const t of tickets) {
        if (t.state === 'open' && t.parked && t.parkedBy === 'cap') {
          try { this._alarmCapParked(team, t, now, stallMs); } catch (e) {
            log.error('ticket', `cap-parked alarm for ${t.id} failed: ${e.message}`);
          }
          continue;
        }
        if (!ticketInFlight(t) || t.assignee == null || !ticketStarted(t) || t.parked) continue;
        // A loop-held ticket is never orphan-tested: the hand is gone by construction, and an
        // orphan verdict would replace the alarm that names the stuck step.
        const loopHeld = t.state === 'done' && !!t.loopStep;
        if (loopHeld && this._verifyHostHeld instanceof Map && this._verifyHostHeld.has(`${team.root}\0${t.id}`)) continue;
        const foreignRole = !!(t.role && !(team.roles
          && Object.prototype.hasOwnProperty.call(team.roles, t.role)));
        const assigneeSeat = loopHeld ? null : this._ticketAssigneeSeat(team, t, live);
        const orphan = !loopHeld && !assigneeSeat;
        const assigneeSession = assigneeSeat ? this.sessions.get(assigneeSeat) : null;
        const seatActivityTs = assigneeSession && typeof assigneeSession.activityTs === 'number' ? assigneeSession.activityTs : 0;
        const last = Math.max(t.lastActivityAt || t.openedAt || now, seatActivityTs);
        if (now - last < stallMs) {
          if (earlyMs > 0 && now - last >= earlyMs) early.push([t, assigneeSession]);
          continue;
        }
        // Gate on both nudgedAt and orphanNudgedAt: nudgedAt alone silences the orphan alarm
        // forever for a ticket that first alarmed as a live but quiet stall.
        if (orphan && t.nudgedAt && t.orphanNudgedAt) continue;
        // Geometric re-alarm once the quiet has doubled since the last alarm: a once-per-episode
        // nudge is cleared only by activity, which never comes during a stall.
        const prevAge = t.nudgedAt ? t.nudgedAt - last : 0;
        if (prevAge > 0 && (now - last) < prevAge * 2) continue;
        // Derive repeat from prevAge, not raw nudgedAt (a revival stamp can predate the episode),
        // and as a log2 rung so the 60m, 120m and 240m alarms stay distinguishable.
        const repeat = prevAge > 0 ? Math.max(1, Math.round(Math.log2(prevAge / stallMs)) + 1) : 0;
        if (this._stallProbing.has(t.id)) continue;
        const tid = t.id;
        const seenAt = t.lastActivityAt || null;
        const seenNudge = t.nudgedAt || null;
        // A loop-held ticket names the step, not the seat: 'hand quiet' would point the lead
        // at the wrong actor, so it gets no seat evidence.
        let body;
        // The stamp records orphanNow, re-resolved after the awaited probe; declared here
        // because the onWrite closure reads it and the loop-held arm never re-resolves.
        let orphanNow = orphan;
        if (loopHeld) {
          // Probe only at review: other steps have no seat to ask, and a null from the probe
          // there must not be read as a verdict.
          let seatInfo = null;
          if (t.loopStep === 'review') {
            this._stallProbing.add(tid);
            try { seatInfo = await this._probeReviewSeat(team, t, now, stallMs); }
            catch { /* a failed probe alarms unqualified — never silences */ }
            finally { this._stallProbing.delete(tid); }
            const after = ticketsStore.loadForSave(team.root).find((x) => x.id === tid);
            if (!after || !ticketInFlight(after) || after.loopStep !== 'review') continue;
            if ((after.lastActivityAt || null) !== seenAt) continue;
            // Moving or unknown defers a sweep: unknown is a live reviewer with no baseline yet,
            // and alarming then is a blind alarm at a seat nobody asked about.
            if (seatInfo && (seatInfo.verdict === 'moving' || seatInfo.verdict === 'unknown')) continue;
          }
          const head = repeat > 0 ? `[ticket ${tid}] STILL stalled (repeat ${repeat}): ` : `[ticket ${tid}] stalled: `;
          const rs = boxRetryState(t, now);
          const until = rs ? new Date(rs.deadline).toISOString() : null;
          // Name a held ticket off the verifyHold stamp, not loopStep, which reads verify for a
          // running and a held check alike; the loop is waiting on a human, not stuck.
          if (rs && rs.kind === 'due') {
            body = `${head}automatic box retry ${rs.n}/${BOX_RETRY_MAX} is due but not admitted: ${rs.reason || 'the runner has not been checked yet'} — held ${humanizeAge(now - last)}. `
              + `It keeps trying until ${until}, then stops and tells you.`
              + `\n\nEVIDENCE: ${t.verifyHold.evidence}`
              + `\n\nRECOVERY: ${holdRecoveryText(t.verifyHold.recovery, tid, t.verifyHold.holdWhy)}`;
          } else if (rs && rs.kind === 'queued') {
            body = `${head}automatic box retry ${rs.n}/${BOX_RETRY_MAX} is queued on ${rs.runner} for ${humanizeAge(now - rs.since)}, waiting its turn behind jobs already there; `
              + `if it has not started by ${new Date(Number.isFinite(rs.cancelAt) ? rs.cancelAt : rs.deadline).toISOString()} it is cancelled, which ends the automatic retries.`;
          } else if (rs && rs.kind === 'running') {
            body = `${head}automatic box retry ${rs.n}/${BOX_RETRY_MAX} is running on ${rs.runner} for ${humanizeAge(now - rs.since)}; the ticket decides when the job ends.`;
          } else if (t.verifyHold) {
            // Recovery text comes from the stamp's renderer: one inline sentence was wrong for arms
            // like task-dir, where re-closing re-reads the same taskDir and fails identically.
            body = `${head}the loop ESCALATED at "${t.verifyHold.step}" and is waiting for someone to act — ${humanizeAge(now - last)} ago, and nothing has moved since.`
              + `\n\nEVIDENCE: ${t.verifyHold.evidence}`
              + `\n\nThis is NOT a stalled step — the tree and the branch are as they were.`
              + `\n\nRECOVERY: ${holdRecoveryText(t.verifyHold.recovery, tid, t.verifyHold.holdWhy)}`;
          } else {
            body = `${head}the ticket loop is stuck at "${t.loopStep}" — no progress for ${humanizeAge(now - last)} (the hand already reported; nothing was torn down)`
              + formatReviewSeatClause({
                seat: seatInfo && seatInfo.seat, verdict: seatInfo && seatInfo.verdict,
                cpuRead: !!(seatInfo && seatInfo.cpuRead),
                flatFor: seatInfo && seatInfo.flatFor,
                // The measured flat stretch, not the ticket's quiet age: they are different durations
                // and the formatter, handed a self-consistent pair, cannot catch the mismatch.
                age: seatInfo && seatInfo.flatFor != null ? humanizeAge(seatInfo.flatFor) : null,
              });
          }
        } else {
          this._stallProbing.add(tid);
          let ev = { tool: null, commits: null, dirty: null, apiError: null };
          try { ev = await this._stallEvidence(team, t); } catch { /* alarm without evidence beats no alarm */ }
          finally { this._stallProbing.delete(tid); }
          // Re-read after the await: a seat that woke while git ran would otherwise get a false alarm.
          const after = ticketsStore.loadForSave(team.root).find((x) => x.id === tid);
          if (!after || !ticketInFlight(after) || (after.lastActivityAt || null) !== seenAt) continue;
          if (assigneeSession && typeof assigneeSession.activityTs === 'number' && assigneeSession.activityTs > seatActivityTs) continue;
          // Re-resolve the seat after the await instead of reusing `live`: a seat spawned during the
          // git probe touches no record, so only a fresh walk flips the orphan classification.
          const seatNow = this._ticketAssigneeSeat(team, after);
          orphanNow = !foreignRole && !seatNow;
          // Rung 2 reads seatNow, never the pre-await snapshot; wakeAge is episode-relative like
          // prevAge, so a stamp from an earlier episode needs no clearing site.
          const wakeSeat = orphanNow ? null : this.sessions.get(seatNow);
          const wakeAge = after.wakeAt ? after.wakeAt - (after.lastActivityAt || after.openedAt || 0) : 0;
          if (wakeSeat && prevAge <= 0 && wakeAge <= 0) {
            // Enforce the grace bound before the probe: with rung 3 held nudgedAt stays null, so an
            // ungated wake could fire hours in, after the lead already owns the recovery.
            const graceLeft = (now - last) < (stallMs + WAKE_GRACE_MS);
            // Any refusal from `_wakeSeatEligible` falls through to the alarm: permanent refusals
            // never become eligible by waiting and transient ones match the pre-rung-2 behaviour.
            if (graceLeft && this._wakeSeatEligible(team, wakeSeat, now, stallMs)) {
              let verdict = null;
              try { verdict = (await this._sampleSeatLiveness(wakeSeat, now, stallMs, 'stall')).verdict; }
              catch { verdict = null; }
              if (verdict === 'wedged') {
                this._wakeStalledSeat(team, after, wakeSeat, now, stallMs, last);
                continue;
              }
              continue;
            }
          } else if (wakeAge > 0 && (now - after.wakeAt) < WAKE_CONFIRM_MS) {
            continue;
          }
          // Read from the seat resolved now, not the pre-await snapshot, or one seat's silence
          // is attributed to another seat's latch.
          const dmEv = seatNow ? this._dmLatchEvidence(seatNow) : null;
          body = orphanNow
            ? formatOrphanBody({
              ticketId: tid, who: t.assignee, age: humanizeAge(now - last),
              commits: ev.commits, dirty: ev.dirty,
            })
            : formatStallBody({
              ticketId: tid, who: t.role || t.assignee, age: humanizeAge(now - last),
              repeat, tool: ev.tool, commits: ev.commits, dirty: ev.dirty,
              dmLatch: dmEv && { count: dmEv.count, age: humanizeAge(now - dmEv.at) },
              // wakeAge, not the raw field, so an earlier episode's wake is not reported as evidence.
              wake: wakeAge > 0 ? { age: humanizeAge(now - after.wakeAt) } : null,
              apiError: ev.apiError,
              dialog: this._stallDialog(wakeSeat, now),
              compacting: wakeSeat && wakeSeat.compacting ? { age: humanizeAge(now - wakeSeat.compacting.since) } : null,
              parkedDms: seatNow ? this.pendingCountFor(seatNow) : null,
              seat: seatNow || null,
            });
        }
        this._gatedDeliver(team.lead, 'ticket-watchdog',
          body, false, '',
          () => {
            try {
              const fresh = ticketsStore.loadForSave(team.root);
              const rec = fresh.find((x) => x.id === tid);
              if (!rec) return;
              if ((rec.nudgedAt || null) !== seenNudge) return;
              // Stamp only for the episode it was decided for (activity clears nudgedAt), and with the same
              // `ticketInFlight` as the eligibility gate, or the nudge repeats on every sweep.
              if (!ticketInFlight(rec)) return;
              if ((rec.lastActivityAt || null) !== seenAt) return;
              rec.nudgedAt = now;
              // orphanNudgedAt records which message was sent (nudgedAt is one field for two); it is deleted
              // on the stall arm so orphan, live, orphan again is not suppressed by the first stamp.
              if (orphanNow) rec.orphanNudgedAt = now;
              else delete rec.orphanNudgedAt;
              recordEvent(rec, { at: now, kind: 'nudge', by: 'ticket-loop' });
              ticketsStore.save(team.root, fresh);
            } catch (e) { log.error('ticket', `nudge stamp for ${tid} failed: ${e.message}`); }
          }, { supersede: `ticket-stall.${tid}` });
      }
      for (const [t, seat] of early) {
        try { await this._maybeEarlyWake(team, t, seat, now, earlyMs, stallMs); } catch (e) {
          log.error('ticket', `early wake check for ${t.id} failed: ${e.message}`);
        }
      }
    },

    async _handleTeamRetire(targetName, requesterName) {
      const fail = (why) => {
        log.warn('intent', `team-retire ${requesterName} → ${targetName} refused: ${why}`);
        this._deliverMessage(requesterName, 'clodex-team', `retire ${targetName} refused: ${why}`, 'dm');
      };
      const target = this.sessions.get(targetName);
      const requester = this.sessions.get(requesterName);
      if (!target) return;
      if (!requester) { fail(`requester "${requesterName}" is not a running session`); return; }
      if (targetName === requesterName) { fail('self-retire is not allowed'); return; }
      let targetTeam = null;
      let requesterTeam = null;
      try { targetTeam = this._teamOf(target); } catch { targetTeam = null; }
      try { requesterTeam = this._teamOf(requester); } catch { requesterTeam = null; }
      if (requesterTeam && targetTeam && requesterTeam.name !== targetTeam.name) {
        fail(`${targetName} is on team ${targetTeam.name}, not yours`);
        return;
      }
      if (!requesterTeam || !targetTeam) {
        fail(`"${requesterName}" and "${targetName}" are not in the same project (not on one team's roster)`);
        return;
      }
      const targetRoot = targetTeam.root;
      let discard = false;
      try {
        const team = targetTeam;
        if (team) {
          const role = matchSeatRole(team, targetName);
          const roleMatch = role ? team.roles[role] : null;
          let rec = null;
          try { rec = getPersistence().get(targetName); } catch { rec = null; }
          discard = !roleMatch || (rec != null && rec.ephemeral === true);
        }
      } catch { discard = false; }
      // Keep dirtyPath and uncheckedPath apart: only a dirty tree is something the operator can
      // commit, and after merge, remove tree, retire the tree is usually already gone.
      let dirtyPath = null;
      let uncheckedPath = null;
      let uncheckedWhy = null;
      // Captured before teardown drops the persistence record.
      let discardPath = null;
      if (discard) {
        const rec = (() => { try { return getPersistence().get(targetName); } catch { return null; } })();
        const wt = rec && rec.worktree && rec.worktree.path ? rec.worktree.path : null;
        if (wt) {
          discardPath = wt;
          const d = await gitWorktree.isDirty(wt).catch((e) => ({ ok: false, error: e.message }));
          if (!d.ok) { discard = false; uncheckedPath = wt; uncheckedWhy = d.error || 'git could not read the tree'; }
          else if (d.dirty) { discard = false; dirtyPath = wt; }
        }
      }
      const disposition = discard ? 'discard' : 'archive';
      // Book a hand-retired reviewer only after the discard decision is final and only on discard:
      // an archive keeps the record, and the round may still be running.
      if (discard) {
        try {
          const rec = getPersistence().get(targetName);
          if (rec && rec.ephemeral && rec.reviewTicket) {
            const t = targetTeam;
            const ticket = t ? this._loadTicket(t, rec.reviewTicket) : null;
            if (t && ticket) {
              const round = (Number(ticket.reviewRound) || 0) + 1;
              const w = this._writeReviewCost(targetName, t, ticket, rec, round, null, null);
              if (!w.ok) {
                log.warn('intent', `ticket ${rec.reviewTicket}: review cost for the retired round not captured for ${targetName} (${w.error}) — the seat is about to be reaped, so this round's spend is unrecoverable`);
              }
            } else {
              log.warn('intent', `ticket ${rec.reviewTicket}: review cost not captured for retired reviewer ${targetName} (no ${t ? 'ticket' : 'team'}) — this round's spend is unrecoverable`);
            }
          }
        } catch (e) {
          log.warn('intent', `review cost not captured for retired reviewer ${targetName}: ${e.message}`);
        }
      }
      // Before teardown: destroy() drops the record that links the ticket to the session.
      try {
        const t = targetTeam;
        if (t) this._stampTicketRevival(t, targetName, { disposition });
      } catch { /* the stamp is a convenience; a retire must not fail on it */ }
      this._sendToSession(targetName, 'session:context-action', { action: 'retired', name: targetName, disposition });
      this._broadcast('ipc-message', {
        ts: Date.now(), from: requesterName, to: targetName, kind: 'retire',
        body: `retire → ${targetName} (${disposition}, project ${targetRoot})`,
      });
      log.info('intent', `team-retire ${requesterName} → ${targetName} (${disposition}, project ${targetRoot})`);
      // destroy, not kill, so a discarded seat's ticket worktree goes with it.
      const teardown = discard ? this.destroy(targetName) : this.archive(targetName);
      teardown.then((r) => {
        let confirm;
        if (dirtyPath) {
          // Route through Resume: the archived seat left this.sessions, so a second team-retire
          // returns at the missing-target check and looks ignored.
          confirm = `retired ${targetName} (ARCHIVED, not discarded — ${dirtyPath} has uncommitted work). `
            + 'A discard would have deleted that tree. Resume it from the sidebar, commit or clear that tree, '
            + 'then retire again to discard.';
        } else if (uncheckedPath) {
          confirm = `retired ${targetName} (ARCHIVED, not discarded — ${uncheckedPath} could not be inspected: ${uncheckedWhy}). `
            + 'That is usually a tree already removed. Archiving was the safe choice: an unreadable tree is not evidence of a clean one, '
            + `and the seat stays resumable. If ${uncheckedPath} is gone and you want the record dropped, delete the session from the sidebar.`;
        } else if (!discard) {
          confirm = `retired ${targetName} (resumable from the sidebar or on next project open)`;
        } else if (r && r.worktreeRemoved) {
          confirm = `retired ${targetName} (discarded — its worktree was removed; committed work survives on the branch)`;
        } else if (r && r.error) {
          // Path from the record: removeWorktree failure strings carry none.
          confirm = `retired ${targetName} (discarded, but its worktree could NOT be removed: ${r.error}`
            + `${discardPath ? ` — remove ${discardPath} by hand` : ' — remove it by hand'})`;
        } else {
          confirm = `retired ${targetName} (discarded — state lives in its task artifact)`;
        }
        log.info('intent', `team-retire ${requesterName} → ${targetName} done: ${confirm}`);
        this._deliverPassive(requesterName, 'clodex-team', confirm, 'dm');
      }).catch((err) => fail(err.message));
    },
  };
}

module.exports = { createTicketMethods, unchangedSinceRework, ticketCloseLine, ticketCloseVerb, ticketTaskDirLine, ignoreCwdDir, REVIEWER_PROMPT_PREFIX, filterTemplateEnv, templateEnvNotes };
