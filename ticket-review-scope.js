'use strict';

const { defuseSenderLines } = require('./review-gate');

const SOURCE_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'ts', 'json', 'md', 'html', 'css', 'sh', 'py', 'yml', 'yaml', 'txt']);

function hasSourceExtension(p) {
  const m = /\.([^./]+)$/.exec(String(p || ''));
  return !!m && SOURCE_EXTENSIONS.has(m[1].toLowerCase());
}

// The reviewer's scope, built from the ticket record, git, and a
// caller-resolved `taskDir`/`taskDirRule`.
//
// ZERO lead prose is the whole point: the measured defect this closes is that
// every verdict made two round trips through a lead whose own verification had
// a hit rate of zero. A scope a lead has to write by hand is a scope the lead
// is back in the loop for.
//
// Pure by construction — a string in, a string out, no manager, no fs, no git.
// That is what makes the contents assertable without spawning a session, and
// every item below is pinned by test/ticket-review-scope.test.js.

// Taken from resources/library/prompts/system/clodex-team-reviewer.md, which is
// the PRODUCER of this grammar, and kept in the shape _landVerdictOnTicket's
// parser accepts: that parser is line-anchored on VERDICT and reads MUST-FIX as
// a section, so a scope that asked for a different shape here would produce
// verdicts the loop silently fails to land.
// The emit line is PART OF THE GRAMMAR, not decoration around it: this block
// claims to be the authority on how to answer, and a reviewer that writes four
// perfect sections without emitting the intent reports to nobody and retires
// nothing. It works today only because the role prompt happens to carry the
// verb — but the scope survives a prompt edit, and an unbriefed reviewer
// (a missing role prompt is a warned, reachable state) has nothing else.
const VERDICT_GRAMMAR = [
  'Emit your verdict as the LAST thing you do, with the four sections below as its body:',
  '',
  '    [agent:review-done] <your full verdict, in the format below>',
  '    [agent:end]',
  '',
  'That single intent delivers the verdict and retires you. A pass that never emits',
  'it reports to nobody.',
  '',
  'Start VERDICT, MUST-FIX and NITS each on its own line.',
  '',
  '- **VERDICT**: ACCEPT | REWORK — one line, unambiguous.',
  '  The word, then a full stop; put the reasoning in CHECKED. An ACCEPT with a',
  '  condition attached (if, once, when, pending …) is not read as an ACCEPT.',
  '- **MUST-FIX**: each blocking defect as its own item, with a `file:line` anchor',
  '  and why it is wrong (the failing interleaving / the unmet case / the broken',
  '  invariant). Empty section if none; write "(none)" when there are none.',
  '- **NITS**: non-blocking improvements, `file:line` where it helps. Empty if none.',
  '- **CHECKED**: what you actually verified (files read, tests traced, cases',
  '  reasoned through) — so the pass\'s real coverage is visible.',
].join('\n');

const SUITE_GREEN = 'green';
const SUITE_AFTER_ACCEPT = 'after-accept';
const SENT_BACK_BY_SUITE = 'suite';
const SENT_BACK_BY_CONFLICT = 'conflict';
const CONFLICT_QUESTIONS = [
  'What behaviour from the target could this resolution undo?',
  'What accepted ticket behaviour could it silently discard?',
];
const CONFLICT_LOOK = 'Look at definitions and callers outside the conflict hunk. A green suite does not answer either question.';

const OWN_TOTALS_CAP = 400;

function quotedPaths(paths) {
  const list = Array.isArray(paths) ? paths : [];
  return defuseSenderLines(list.map((p) => JSON.stringify(String(p))).join(', ') || '(none recorded)');
}

function conflictReturnBlock(mark) {
  if (!mark || typeof mark !== 'object') return [];
  const sha = (v) => text(v) || '(not recorded)';
  const where = mark.where === 'merge' ? 'after review ACCEPTED it, when its merge could not be built' : 'before review, at the verify step';
  return [
    `MERGE CONFLICT ON RECORD: the loop sent this ticket back once, ${where}, because the trunk had changed the same files. `
      + `${mark.tip ? `Accepted tip: ${sha(mark.tip)}. ` : ''}Target: ${sha(mark.target)}. Merge base: ${sha(mark.base)}. `
      + `Conflicted files: ${quotedPaths(mark.paths)}.`,
    'The resolution is now part of what you review. For EACH conflicted file your verdict must answer, in these words:',
    ...CONFLICT_QUESTIONS.map((q) => `  "${q}"`),
    CONFLICT_LOOK,
    '',
  ];
}

function text(v) {
  return String(v == null ? '' : v).trim();
}

function ownRunTotals(report) {
  const found = text(report).match(/\bown: (?:\d+\/\d+ green\b|0 test files selected\b|runner executed ZERO tests\b|no "TOTALS)[^\r\n]*/g);
  return found ? found[found.length - 1].trim().slice(0, OWN_TOTALS_CAP) : null;
}

function ownRunGreen(totals) {
  const m = /(\d+)\/(\d+)/.exec(totals);
  return !!m && Number(m[1]) > 0 && m[1] === m[2] && !/\b[1-9]\d* failing\b/.test(totals);
}

// Applied HERE and not where the reason is stored: the record keeps what the
// lead actually said, and only this rendering is bounded — the scope rides a
// system prompt and a reason is unbounded lead prose. A cut is rendered as a
// visible marker rather than silently, so a reviewer never mistakes a truncated
// demand for the whole of one.
const REWORK_REASON_CAP = 2000;

function capReason(v) {
  const t = text(v);
  if (t.length <= REWORK_REASON_CAP) return t;
  return `${t.slice(0, REWORK_REASON_CAP)}\n… [truncated for the review scope — ${t.length - REWORK_REASON_CAP} more characters are on the ticket record]`;
}

// The per-entry cap bounds ONE reason; this bounds the block. They are not the
// same limit reached twice: the realistic producer is the loop, whose composed
// reject reason runs ~1-1.5 KB and stays comfortably under the per-entry cap, so
// a hand re-closing a red branch N times files N entries that are each legal and
// together unbounded.
const REWORK_BLOCK_BUDGET = 8000;

// Keeps the MOST RECENT entries: those are the demands the reviewer is being
// asked to check, while an earlier round's is either already fixed or restated by
// a later one. Measured over the rendered chunks, so the budget bounds what the
// scope actually carries rather than what the record holds.
//
// One entry always survives a budget of any size — a block that were only a drop
// notice would tell the reviewer reasons exist and then show it none. Exported
// so that guard can be exercised directly: every chunk reaching it has been
// through `capReason` first, and while the per-entry cap is below the budget no
// single chunk can cross it, so the branch is unreachable through
// `buildReviewScope` and a test routed that way pins nothing.
function budgetEntries(chunks) {
  const kept = [];
  let total = 0;
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    total += chunks[i].length;
    if (kept.length && total > REWORK_BLOCK_BUDGET) break;
    kept.unshift(chunks[i]);
  }
  return kept;
}

// `ticket` is the record; `diffPath` is where the materialized diff was written.
// Callers pass the diff path rather than the diff itself: the diff is unbounded
// and the scope rides a system prompt, so the reviewer is pointed at the file.
// `taskDir` is the RESOLVED directory and `taskDirRule` the clause explaining a
// relative pointer, both rendered by team-tickets `_ticketTaskDirRender` — the
// one renderer the hand's dispatch also goes through, so the two cannot state
// the same fact differently.
//
// There is deliberately NO fallback to `ticket.taskDir`. That field is the raw
// spec string, and the reviewer's cwd is the repo — which carries a stale
// `tasks/` whose names collide with the artifact dir's, so a relative pointer
// rendered verbatim sends the reviewer into a real but wrong tree, silently.
// A fallback also reintroduces it on exactly the path that must not have it:
// when resolution is REFUSED, the raw escaping string is what would be shown.
// Naming no task dir is the correct degradation; the caller resolves or the
// scope says nothing.
function buildReviewScope({ ticket, diffPath = null, deltaPath = null, taskDir = null, taskDirRule = '', artifact = null, omitted = [], reviewBase = null, target = null, suiteState = SUITE_GREEN, ownTotals = null, sentBackBy = null } = {}) {
  const t = ticket || {};
  const suiteGreen = !artifact && suiteState === SUITE_GREEN;
  const id = text(t.id) || '(unknown)';
  const wt = t.worktree || {};
  const branch = text(wt.branch);
  const wtPath = artifact ? '' : text(wt.path);
  const baseSha = artifact ? '' : text(wt.baseSha);
  const dir = text(taskDir);
  const out = [];

  out.push(`You are reviewing ticket ${id}.`);
  out.push('');

  // The same `WORK IN: <path> (git worktree, branch <b>) —` head as
  // _deliverTicketSpec: other words for the same fact leave the reviewer working out
  // it is the same tree. The tail differs because the hand BOOTS there and this seat cds in.
  if (wtPath) {
    out.push(`WORK IN: ${wtPath} (git worktree, branch ${branch || '(unknown)'}) — cd there first. `
      + 'Read only; do not commit, merge, push or edit anything in that tree.');
    out.push('');
  }

  const mergedBase = baseSha && text(reviewBase) && text(reviewBase) !== baseSha ? text(reviewBase) : '';
  if (mergedBase) {
    out.push(`REVIEW RANGE: ${mergedBase}..HEAD on branch ${branch || '(unknown)'}. `
      + `The spec was written against ${baseSha}; the branch has since merged ${text(target) || 'the trunk'} in, so the range starts at their merge base ${mergedBase} — anything already in it is NOT yours to review.`);
    out.push('');
  } else if (baseSha) {
    out.push(`REVIEW RANGE: ${baseSha}..HEAD on branch ${branch || '(unknown)'}. `
      + `The base ${baseSha} is what the spec was written against — anything already in it is NOT yours to review.`);
    out.push('');
  }

  if (diffPath) {
    out.push(`DIFF: the full diff of that range is attached to your first turn (and materialized at ${diffPath} — the same bytes; a Read of it repeats what you already have). `
      + 'It is the authoritative statement of what changed. '
      + 'Each hunk carries 20 lines of context on both sides; a re-read to see the code immediately around a hunk is already answered by the diff.');
    out.push('');
    const delta = text(deltaPath);
    if (delta) {
      const prior = Number(t.reviewRound) || 0;
      out.push(`DELTA: what changed since round ${prior}'s review is attached to your first turn as well (and at ${delta} — the same bytes). `
        + 'Read the delta first for the fixes; the cumulative diff above stays authoritative for everything else.');
      out.push('');
    }
    const binaries = Array.isArray(omitted) ? omitted : [];
    if (binaries.length) {
      out.push(`NOT SHOWN IN THE DIFF: ${binaries.length} file(s) binary by content (a NUL byte in the first 8000 bytes) and at least 256 KiB were left out of the diff text. `
        + 'Each is listed with its size and blob id; `git cat-file -p <blob>` in the worktree reads it.');
      for (const f of binaries) {
        const from = f && f.from ? ` (from ${defuseSenderLines(text(f.from))})` : '';
        const gone = f && f.status === 'D' ? ' deleted, was' : '';
        const read = hasSourceExtension(f && f.path) || hasSourceExtension(f && f.from) ? '  SOURCE EXTENSION, READ IT' : '';
        out.push(`  ${text(f && f.status) || '?'} ${defuseSenderLines(text(f && f.path))}${from}${gone}  ${Number(f && f.bytes) || 0} bytes  blob ${text(f && f.blob)}${read}`);
      }
      out.push('');
    }
  }

  if (dir) {
    out.push(`TASK DIR: ${dir}${text(taskDirRule) ? taskDirRule : ''}`);
    out.push('');
  }

  if (artifact) {
    const files = Array.isArray(artifact.files) ? artifact.files : [];
    const count = Number(artifact.count) || files.length;
    out.push(`ARTIFACT: this ticket closes on its artifacts, not a branch — there is no diff, no suite run and no merge. `
      + `Review the ${count} file(s) below under ${text(artifact.dir)}; read only, edit nothing. `
      + `Your verdict binds to snapshot ${text(artifact.digest)} (round ${Number(artifact.round) || 1}): an ACCEPT closes the ticket only if the set still hashes to it, `
      + 'so a file changed after this snapshot sends the ticket back to the implementer instead.');
    out.push('');
    for (const f of files) out.push(`  ${defuseSenderLines(text(f && f.path))}  ${Number(f && f.bytes) || 0} bytes  sha256 ${text(f && f.sha256)}`);
    const hostDir = text(artifact.hostDir);
    const manifest = `${hostDir || text(artifact.dir)}/.artifact-r${Number(artifact.round) || 1}.json`;
    if (count > files.length) out.push(`  … ${count - files.length} more, listed in ${manifest}`);
    if (artifact.report) out.push(`  ${hostDir}/${text(artifact.report.path)}  ${Number(artifact.report.bytes) || 0} bytes  sha256 ${text(artifact.report.sha256)}  (the report of the task done, written by the loop)`);
    const refused = Array.isArray(artifact.refused) ? artifact.refused : [];
    if (refused.length) {
      out.push('');
      out.push('REFUSED: the loop did not read these, so the snapshot holds their names and not their content:');
      for (const f of refused) out.push(`  ${defuseSenderLines(text(f && f.path))}  refused (${text(f && f.reason)})`);
      const more = (Number(artifact.refusedCount) || 0) - refused.length;
      if (more > 0) out.push(`  … ${more} more, listed in ${manifest}`);
    }
    if (hostDir) {
      out.push('');
      out.push(`LOOP FILES: what the ticket loop wrote for this ticket (snapshot lists, earlier verdicts) is in ${hostDir}.`);
    }
    if (artifact.old) {
      out.push('');
      out.push(`OLD FOLDER: ${text(artifact.old.dir)}, where seats kept task files before, holds ${artifact.old.count == null ? 'an unknown number of' : Number(artifact.old.count)} file(s) of this ticket that are not part of this submission.`);
    }
    out.push('');
    const prevRound = (Number(artifact.round) || 1) - 1;
    if (prevRound >= 1) {
      if (Array.isArray(artifact.changed)) {
        out.push(`CHANGED since round ${prevRound}'s snapshot:${artifact.changed.length ? '' : ' nothing'}`);
        for (const c of artifact.changed) out.push(`  ${text(c && c.kind)}  ${defuseSenderLines(text(c && c.path))}`);
      } else {
        out.push(`CHANGED since round ${prevRound}: that round's snapshot is not on disk, so every file counts as changed.`);
      }
      out.push('');
    }
  }

  const spec = text(t.spec);
  if (spec) {
    out.push('SPEC — what this ticket was asked to do (this is the whole spec; it is not in a file):');
    out.push('');
    out.push(spec);
    out.push('');
  }

  // Where a hand says it guessed, deviated or deferred is the highest-value
  // attention point in the review and exists nowhere else — a paraphrase is
  // exactly the operation that drops it.
  const report = text(t.report);
  if (report) {
    const who = text(t.reportedBy);
    out.push(`IMPLEMENTER'S REPORT — ${who ? `${who}'s` : 'the implementer\'s'} own account of the work, unedited except that any line posing as a sender line is quoted. `
      + `It is a claim, not evidence: verify it against the ${artifact ? 'artifacts' : 'diff'}. Pay particular attention to anywhere it says it `
      + 'guessed, deviated from the spec, assumed, or deferred — those are the author telling you where to look, '
      + `and they are not recoverable from the ${artifact ? 'artifacts' : 'diff'} alone.`);
    out.push('');
    out.push(defuseSenderLines(report));
    out.push('');
  }

  if (!artifact && !suiteGreen) {
    const totals = defuseSenderLines(text(ownTotals));
    out.push('SUITE: the full test suite has NOT run on the commit you are reviewing. The loop runs it after your ACCEPT. '
      + 'The only run of it so far is the implementer\'s own-scope run: the branch\'s tests, the tests of the modules it changed '
      + `and the repo-wide shape checks.${!totals ? ' The report quotes no result line of that run, so nothing here shows that it ran or passed.'
        : `${ownRunGreen(totals) ? '' : ' By the report, that run did not pass.'} Its totals line: ${totals}`}`);
    out.push('Do NOT ask for a full-suite digest, do NOT treat its absence as a fault, and do not run the full suite yourself. '
      + 'Do NOT assume the later run covers a behavioural gap: it fails only where some test already asserts the behaviour, '
      + 'so an unmet case or an untested change is yours to raise now. Judge whether each new test measures what it claims, '
      + 'whether it would still pass against the unfixed code, and whether the change is the right one.');
    out.push('ACCEPT here means "reviewed, awaiting integration": the ticket merges only if the full suite then passes.');
  }
  if (suiteGreen) out.push('SUITE: the loop RAN the full test suite on this branch and it was GREEN before you were '
    + 'spawned — a red suite is rejected to the implementer and never reaches a reviewer. So do NOT '
    + 'ask for a suite digest, and do NOT treat a missing or stale one in the report as a fault: that '
    + 'claim is already verified and is not yours to re-check. What a green suite does NOT prove is '
    + 'yours: whether each new test measures what it claims, whether it would still pass against the '
    + 'unfixed code, and whether the change is the right one. A test that passes while asserting '
    + 'nothing is green and worthless, and the run cannot tell you which it was.');
  const remeasured = suiteGreen ? t.suiteRemeasured : null;
  if (remeasured) {
    out.push(`SUITE RE-MEASURED: the first run was ${text(remeasured.first) || '(unrecorded)'} `
      + `(${defuseSenderLines(text(remeasured.firstFailing)) || 'no names recorded'}); the second run, on the same commit, `
      + 'was green. Treat that as a box-contention flake unless the diff touches those tests.');
  }
  const slow = suiteGreen && Array.isArray(t.suiteSlow) ? t.suiteSlow.map((n) => text(n)).filter(Boolean).map(defuseSenderLines) : [];
  if (slow.length) {
    out.push(`SLOW GATE (not a failure, outside this diff): ${slow.join('; ')}. `
      + 'Those tests crossed the suite\'s six-second duration bar on a loaded box, which exits the runner '
      + 'non-zero with ZERO failing tests. No test file this branch changed contains them, so they are not '
      + 'this ticket\'s work and not a must-fix: do not hunt for a broken assertion behind them.');
  }
  out.push('');

  const round = Number(t.reviewRound) || 0;
  if (round >= 1 && artifact) {
    const unchanged = Array.isArray(artifact.changed) && !artifact.changed.length;
    out.push(unchanged
      ? `THIS IS ROUND ${round + 1}. Nothing changed since round ${round}'s snapshot.`
      : `THIS IS ROUND ${round + 1}. The artifact set changed after round ${round}'s snapshot; review every changed file in full — nothing in a changed file is settled ground.`);
    out.push('');
    if (text(t.verdict).toUpperCase() === 'REWORK') {
      out.push(`The MUST-FIX items on record from round ${round} were, verbatim — check each is fixed:`);
      out.push('');
      out.push(text(t.mustFix) || `(round ${round} recorded no MUST-FIX text)`);
      out.push('');
    }
  } else if (round >= 1) {
    // Round 2+: the settled ground is stated so the reviewer does not re-open it.
    // An unbounded re-review is how a two-round loop turns into a lead escalation
    // over work round 1 already accepted.
    const mustFix = text(t.mustFix);
    // Derived, never assumed: a round 2 can follow an ACCEPT the lead rejected
    // anyway. Stating "returned REWORK" unconditionally opens the scope with a
    // falsehood the reviewer cannot check, and contradicts the settled-ground
    // sentence below it.
    const prior = text(t.verdict).toUpperCase();
    const suiteSentBack = prior === 'ACCEPT' && sentBackBy === SENT_BACK_BY_SUITE;
    const conflictSentBack = prior === 'ACCEPT' && sentBackBy === SENT_BACK_BY_CONFLICT;
    const priorClause = prior === 'REWORK' ? ` Round ${round} returned REWORK.`
      : suiteSentBack ? ` Round ${round} returned ACCEPT, and it was then sent back by the suite: the full run after that ACCEPT was red. `
        + 'Review the fix for that failure first.'
      : conflictSentBack ? ` Round ${round} returned ACCEPT, and it was then sent back by the loop because its merge could not be built: `
        + 'the trunk had changed the same files. Review the conflict resolution first.'
      : prior === 'ACCEPT' ? ` Round ${round} returned ACCEPT, and the lead sent it back anyway.`
        : '';
    out.push(`THIS IS ROUND ${round + 1}.${priorClause} The MUST-FIX items on record from round ${round} were, verbatim:`);
    out.push('');
    out.push(mustFix || `(round ${round} recorded no MUST-FIX text)`);
    out.push('');
    out.push(`Round ${round} raised nothing else against this change. Review whether those MUST-FIX items are now `
      + 'genuinely fixed, plus any NEW defect the fixes introduced. Do not re-open settled ground: raising a fresh '
      + `MUST-FIX against code round ${round} already passed, and which this round did not touch, is out of scope.`);
    out.push('');
  }

  out.push(...conflictReturnBlock(t.conflictReturn));

  // Kept SEPARATE from the MUST-FIX block above, which is the load-bearing part:
  // that block is what the previous REVIEWER found, this is what the lead or the
  // loop said when it sent the ticket back afterwards. Merging them would
  // attribute one party's words to the other — the confusion this block exists
  // to remove.
  //
  // Gated on the field being present and non-empty so a record without it renders
  // byte for byte as it did before: every ticket minted before this field existed
  // is such a record, and a scope that changed shape for them would be a
  // migration.
  const reasons = Array.isArray(t.reworkReasons) ? t.reworkReasons.filter((r) => r && text(r.reason)) : [];
  if (reasons.length) {
    out.push('REWORK REASONS ON RECORD — what the lead or the loop said when this ticket was sent back, '
      + 'verbatim. These are NOT the previous round\'s MUST-FIX items: those are what a reviewer found, '
      + 'these are what whoever reopened the ticket asked for afterwards, and they are the only record of '
      + 'why the ticket came back at all. Each is labelled with the rework round it was sent during; more '
      + 'than one under the same round means further must-fixes went to a seat already holding that round.');
    out.push('');
    const chunks = reasons.map((r) => {
      const who = text(r.by) || '(unattributed)';
      return `Rework round ${Number(r.round) || 1} — from ${who}:\n\n${capReason(r.reason)}`;
    });
    const kept = budgetEntries(chunks);
    const dropped = chunks.length - kept.length;
    // The same rule the per-entry cap follows: a truncation must be visible as
    // one. Stated ABOVE the entries, because a reviewer that reads them first has
    // already taken the block for the whole history.
    if (dropped) {
      out.push(`[${dropped} EARLIER rework reason${dropped === 1 ? '' : 's'} on this ticket ${dropped === 1 ? 'is' : 'are'} not shown here — this block is `
        + `bounded and carries the ${kept.length} most recent. The full record is on the ticket.]`);
      out.push('');
    }
    for (const chunk of kept) {
      out.push(chunk);
      out.push('');
    }
  }

  out.push('Report your verdict in exactly this shape:');
  out.push('');
  out.push(VERDICT_GRAMMAR);

  return out.join('\n');
}

function reviewBeginLine(agentType, attach = []) {
  const paths = Array.isArray(attach) ? attach.filter((p) => typeof p === 'string' && p) : [];
  const head = 'Your review scope is in your system prompt. ';
  if (agentType !== 'claude' || !paths.length) return `${head}Begin.`;
  return `${head}Attached: ${paths.map((p) => `@${p} `).join('')}Begin.`;
}

module.exports = {
  buildReviewScope, ownRunTotals, reviewBeginLine, VERDICT_GRAMMAR, budgetEntries, REWORK_BLOCK_BUDGET,
  SUITE_GREEN, SUITE_AFTER_ACCEPT, SENT_BACK_BY_SUITE, SENT_BACK_BY_CONFLICT, CONFLICT_QUESTIONS, quotedPaths,
};
