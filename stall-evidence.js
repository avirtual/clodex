// stall-evidence.js — the evidence a stall alarm carries, so the lead can tell a
// seat that is WRITING from a seat that is WEDGED without probing by hand.
//
// Measured failure this exists to prevent (t312, 2026-08-12): the watchdog fired
// on time with "hand quiet 30m" and the lead dismissed it as benign after
// checking that the worktree was dirty with real work. It was dirty because the
// seat had been SIGKILLed mid-write — a tool exited 137, that killed the whole
// turn, and the harness's contentless "Continue" nudge produced a no-op turn.
// A dirty tree is IDENTICAL in both cases, so it is not evidence and this module
// never presents it as such: `dirty` is only ever reported next to the outcome of
// the last tool call, which is what actually separates them.
//
// Every field is best-effort and OMITTED when unavailable. A confidently wrong
// field in an alarm is worse than a missing one — it re-creates the dismissal
// this module exists to prevent, with the alarm's own authority behind it.
//
// Pure: fs is injected, no electron, no clock of its own.

// Read the last `bytes` of a file. Transcripts run to megabytes and this is
// called from a 60s sweep timer, so the whole file is never read; the last tool
// call is at the END by construction.
function readTail(fs, file, bytes = 64 * 1024) {
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - bytes);
    const len = size - start;
    if (len <= 0) return '';
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf-8');
  } catch {
    return '';
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch { /* best-effort */ } }
  }
}

// The last tool call in a transcript tail, and how it ended.
//
//   { tool: 'Bash', outcome: 'error'   }  the call returned an error result
//   { tool: 'Bash', outcome: 'pending' }  NO result ever arrived
//   { tool: 'Bash', outcome: 'ok'      }  the call returned cleanly
//   { tool: 'Bash', outcome: 'interrupted' }  a resume answered a call the session died holding
//   null                                  nothing readable — say nothing
//
// `pending` is the strongest wedge signal available anywhere in this repo. A
// tool_use with no matching tool_result means the call never returned inside the
// transcript — the turn died holding it, which is exactly the t312 shape (the
// SIGKILL ended the turn, not just the call). It is NOT the same as "a slow call
// is still running": both look identical here, and that ambiguity is deliberate
// and stated in the alarm's own wording rather than hidden behind a guess.
//
// A truncated first line is normal (the tail starts mid-file) and is skipped by
// the JSON.parse guard, not specially handled.
//
// KNOWN BLIND SPOT, not a bug to patch by reinstating sidechain entries: a seat
// blocked on a long `Task` subagent writes sidechain lines continuously, so the
// 64KB tail can hold nothing BUT sidechain volume and the seat's own
// `tool_use Task` falls outside the window. This returns null there. It is
// the fail-safe direction — omitting beats misattributing a subagent's call to
// the seat — and consistent with the module's stated policy above.
// `lastToolFromFile` re-reads a wider window when the tail names no tool; what
// counts as the seat's own call is never widened.
function lastToolFrom(text) {
  if (!text) return null;
  let use = null;          // { name, id } — the most recent tool_use seen
  const results = new Map();
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s || s[0] !== '{') continue;
    let d = null;
    try { d = JSON.parse(s); } catch { continue; }
    // Subagent turns are a DIFFERENT actor's tool calls. Counting them names the
    // subagent's tool as the seat's own — matching transcript.js, which skips
    // them for the same reason.
    if (d && d.isSidechain) continue;
    const content = d && d.message && d.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'tool_use' && b.name) use = { name: String(b.name), id: b.id || null };
      else if (b.type === 'tool_result' && b.tool_use_id) {
        const resumed = d.toolDenialKind === 'interrupted' && String(d.toolUseResult || '').startsWith('[Tool call interrupted:');
        results.set(b.tool_use_id, resumed ? 'interrupted' : b.is_error === true ? 'error' : 'ok');
      }
    }
  }
  if (!use) return null;
  if (use.id == null || !results.has(use.id)) return { tool: use.name, outcome: 'pending' };
  return { tool: use.name, outcome: results.get(use.id) };
}

function lastToolFromFile(fs, file, tail, wideBytes = 1024 * 1024) {
  const hit = lastToolFrom(tail);
  if (hit) return hit;
  return lastToolFrom(readTail(fs, file, wideBytes));
}

// The API error a transcript ENDS on, or null.
//
//   { text: 'API Error: 529 Overloaded. ...' }   the seat's last turn was an error
//   null                                          it ended on anything else
//
// The alarm otherwise infers a wedge from SILENCE — flat transcript, flat tree
// CPU — and so reports only the step. When the seat stopped on an API error the
// transcript says so outright, in the file the probe already opened, and naming
// the cause is the difference between "no progress for 31m" and a line the lead
// can act on without a hand probe.
//
// KEYED ON `isApiErrorMessage`, NEVER on `message.model === '<synthetic>'`.
// Measured over 400 transcripts (t389 precheck): `<synthetic>` matched 95
// non-errors against 32 errors, and almost all the non-errors are the
// `"No response requested."` sidechain records of perfectly healthy seats.
// `isApiErrorMessage` under-matched zero times in the same sample. A
// `<synthetic>` test would fire about 3x too often, mostly on seats that are
// fine, which is the confidently-wrong field this module's header forbids.
//
// "ENDS on" is defined over CONVERSATIONAL records only — `assistant` and
// `user`. Measured over ~97k transcripts: of 1088 non-sidechain error records,
// 753 are the last conversational record, but the file almost always continues
// with `last-prompt` (685), `system` (254) and `file-history-snapshot` (103)
// entries. A "must be the last LINE" test would therefore report almost
// nothing; those record types are bookkeeping, not the seat producing output.
//
// Sidechain records are skipped for the same reason `lastToolFrom` skips them:
// a subagent's API error is the subagent's, and the seat's own turn may have
// continued past it.
//
// Unlike `lastToolFrom` this filters on `d.type`, so a record WITHOUT one is
// invisible here (fail-safe: omission). The consequence is for test authors — a
// fixture built only from tool_use/tool_result helpers that omit `type` is
// vacuously error-free, and would pass an absence assertion for a reason
// unrelated to what it claims to pin.
//
// The text is returned RAW — unwrapped, uncapped, newlines intact. Rendering it
// onto one line belongs to the formatter, which owns every other one-line rule
// in this module.
function lastApiErrorFrom(text) {
  if (!text) return null;
  let last = null;
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s || s[0] !== '{') continue;
    let d = null;
    try { d = JSON.parse(s); } catch { continue; }
    if (!d || d.isSidechain) continue;
    if (d.type !== 'assistant' && d.type !== 'user') continue;
    last = d;
  }
  if (!last || last.isApiErrorMessage !== true) return null;
  // Same extraction as transcript.js `extractText`, which is what already
  // surfaces these records to the watcher: an error record is an ordinary
  // assistant record whose content is an array of text blocks. Measured: 0 of
  // 753 ending-error records carried a string `content`, so array-only is exact
  // rather than a gap.
  const content = (last.message || {}).content;
  if (!Array.isArray(content)) return null;
  const body = content
    .filter((b) => b && b.type === 'text' && b.text)
    .map((b) => String(b.text))
    .join('\n')
    .trim();
  // An error record with no readable text is OMITTED, not reported as an empty
  // quote: `— its transcript ends on an API error: ""` claims a reading it does
  // not have.
  return body ? { text: body } : null;
}

// The error text as ONE line of alarm. Collapsed and capped, because the
// measured texts run to 567 chars and 85 of 263 contain newlines, and the alarm
// fires into the lead's prompt stream.
//
// Truncation is from the TAIL, never the head: every measured error text
// classifies itself in its first few words ("API Error: 529 Overloaded",
// "API Error: Fable 5's safeguards flagged"), and that classification is the
// whole value of the field. The p90 is 421 chars, so this keeps most of them
// whole while bounding the worst case.
//
// This bounds the CLAUSE, not the body. `formatStallBody`'s own one-line test
// pins a ~220-char body for the shapes that carry no error, and a full-length
// clause plus head and bits exceeds that — deliberately: a truncated cause is
// worth less than a slightly longer alarm, and the glanceable contract that
// actually matters is the single LINE, which the collapse above guarantees.
const API_ERROR_MAX = 220;
function oneLineError(text) {
  // Double quotes are neutralised, not escaped: the formatter renders this
  // inside "…", so an embedded quote closes it early and the rest of the
  // message reads as alarm prose rather than as the seat's text. No measured
  // error text contains one today, which is exactly why the render must not
  // depend on that continuing to hold.
  const flat = String(text).replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  return flat.length > API_ERROR_MAX ? `${flat.slice(0, API_ERROR_MAX - 1)}…` : flat;
}

// One glanceable line. This fires into the lead's prompt stream, so it stays on
// one line and leads with the ticket id.
//
// `age` is pre-humanized by the caller (the sweep owns the clock and its own
// formatter). `repeat` marks a re-escalation: an unmarked repeat reads as a new
// stall and invites the lead to re-answer a question it already answered.
// `dmLatch` is `{count, age}` when the seat has a live or recently-expired
// unconfirmed-dm latch — a dm was written into its terminal and no turn ever
// followed. It gets its own SENTENCE rather than a bit in the parenthesised
// evidence list because it is the one input that changes the reading of the
// whole alarm: the lead's default reading of a silent seat is "stalled on the
// work", and every exit that follows from that (ask it, nudge it, kill it) is
// wrong if the seat was never told anything. The evidence bits answer "what has
// it done"; this answers "is it even the actor".
// `wake` is `{age}` when rung 2 already injected an automated wake this episode
// and no turn followed. It states the MEASUREMENT only — no verdict clause. "A
// write cannot recover this seat" would be an inference, and it is wrong under
// the I/O-blocked-child case the tree-CPU probe cannot see: a wake fired there
// queues behind a running tool and produces a turn later.
// `apiError` is `{text}` when the seat's transcript ENDS on an API error. It is
// the only input here that names a CAUSE the seat itself reported, rather than
// something this process inferred from silence or did to the seat, so it leads
// the trailing sentences: the swallowed-dm and unanswered-wake readings are both
// about delivery, and neither explains anything when the seat's own last turn
// already says why it stopped.
//
// REPORTED, NEVER ACTED ON, and that is not a layering nicety. Measured over
// this repo's 77 API errors: 54 are Fable safeguard refusals, terminal 53/54
// and NOT retryable; the transient class is 11 of 77. Anything that resumed a
// seat on "an API error was seen" would mostly burn a turn re-hitting the same
// guard. The error text classifies itself in its own first words, so the lead
// reads which class it is; nothing here decides.
function formatStallBody({ ticketId, who, age, repeat = 0, tool = null, commits = null, dirty = null, dmLatch = null, wake = null, apiError = null, dialog = null, compacting = null, parkedDms = null, seat = null }) {
  if (dialog) {
    const flat = String(dialog.message || '').replace(/\s+/g, ' ').trim();
    const msg = flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
    const lead = repeat > 0
      ? `[ticket ${ticketId}] STILL stalled (repeat ${repeat}): ${who}`
      : `[ticket ${ticketId}] stalled: ${who}`;
    if (dialog.source === 'screen') {
      return `${lead} held at a Claude Code boot dialog since ${dialog.age} — ${msg}. `
        + 'Only the operator can answer it, in the seat terminal; it is in their inbox, and nothing is typed into it until then.';
    }
    const permit = dialog.permit ? `[agent:permit ${dialog.permit.seat} ${String(dialog.permit.id).replace(/\s+/g, ' ')}` : null;
    let answer = 'Only the operator can answer it, in the seat terminal.';
    if (permit) answer = `Answer: ${permit} allow] or ${permit} deny]; the Requests list in the attention view still works.`;
    else if (dialog.stream) answer = 'Only the operator can answer it (Requests list in the attention view).';
    return `${lead} waiting on a permission dialog since ${dialog.age} — ${msg}. `
      + `${answer} Deny leaves the hand to report the refusal; a respec is yours if the command was wrong.`;
  }
  const head = repeat > 0
    ? `[ticket ${ticketId}] STILL stalled (repeat ${repeat}): ${who} quiet ${age}`
    : `[ticket ${ticketId}] stalled: ${who} quiet ${age}`;
  const bits = [];
  if (tool && tool.tool) {
    if (tool.outcome === 'pending') bits.push(`last tool ${tool.tool} never returned`);
    else if (tool.outcome === 'error') bits.push(`last tool ${tool.tool} errored`);
    else if (tool.outcome === 'interrupted') bits.push(`${tool.tool} call was interrupted by a crash and resumed with an unknown outcome`);
    else bits.push(`last tool ${tool.tool} ok`);
  }
  if (commits != null) bits.push(commits === 0 ? 'no commits' : `${commits} commit${commits === 1 ? '' : 's'}`);
  if (dirty != null) bits.push(dirty ? 'tree dirty' : 'tree clean');
  // Appended to whichever shape the body takes, so the bare-head case carries it
  // too: a swallowed dm is most likely on a seat with no evidence to show.
  const cause = dmLatch
    ? ` — ${dmLatch.count === 1 ? 'a dm' : `${dmLatch.count} dms`} written to it ${dmLatch.age} ago never `
      + 'produced a turn: this may be a swallowed delivery rather than a stalled seat'
    : '';
  // Rides beside `cause` so the bare-head case carries it too, and AFTER it: the
  // swallowed-dm reading is about whether the seat was ever told anything, which
  // changes what an unanswered wake means.
  const woke = wake ? ` — an automated wake was injected ${wake.age} ago and produced no turn` : '';
  const parked = parkedDms > 0
    ? ` — ${parkedDms} dm${parkedDms === 1 ? '' : 's'} parked for it, undelivered until its next turn: deliver one urgent ([agent:dm ${seat || who} urgent]) before reading this as a wedge`
    : '';
  const stopped = apiError && apiError.text
    ? ` — its transcript ends on an API error: "${oneLineError(apiError.text)}"`
    : '';
  if (!bits.length) return `${head}${stopped}${cause}${woke}${parked}`;
  // The reading, not just the facts. The lead dismissed t312 by reasoning from a
  // dirty tree alone; naming which way the evidence points is what makes the
  // alarm cheaper to act on than a hand probe.
  let verdict = '';
  if (tool && tool.outcome === 'pending') {
    if (compacting) verdict = ` — compacting for ${compacting.age}; the call resumes when the summary lands. Wait one more interval before acting.`;
    else if (tool.tool === 'Agent' || tool.tool === 'Task') verdict = ' — a harness subagent is still running; this is not a wedge unless it outlives the task.';
    else verdict = ' — wedged mid-call, or a legitimately slow one';
  }
  else if (tool && tool.outcome === 'error') verdict = ' — the last call failed; a killed turn looks like this';
  return `${head} (${bits.join(', ')})${verdict}${stopped}${cause}${woke}${parked}`;
}

// A ticket whose assignee resolves to NO live seat. Not a stall — nothing is
// quiet, because nothing exists to be quiet — so it must not borrow the stall
// wording. Measured on t376: "hand quiet 31m (no commits)" and then "STILL
// stalled (repeat 1): hand quiet 1h" about a seat retired an hour earlier. The
// lead's first move on a stall (look at what the seat is doing) has no referent
// here, and an alarm that sends the lead looking for a seat that does not exist
// is the noise that teaches it to dismiss the alarm that matters.
//
// So the wording names the ONE fact — no seat holds this — and the three exits.
// `who` is the role or the dead seat's name; it is what the ticket still claims,
// which is precisely the thing to disbelieve, so it is quoted as a claim rather
// than stated as an actor.
//
// The git evidence rides along because it is what decides between the exits: a
// branch with commits on it is worth reassigning, an untouched one is worth
// cancelling. The transcript field never appears — there is no seat to read one
// from, and `_stallEvidence` returns `tool: null` for exactly that reason.
function formatOrphanBody({ ticketId, who, age, commits = null, dirty = null }) {
  const head = `[ticket ${ticketId}] assigned to "${who}", which is not a live seat — not stalled, UNASSIGNED (quiet ${age})`;
  const bits = [];
  if (commits != null) bits.push(commits === 0 ? 'no commits' : `${commits} commit${commits === 1 ? '' : 's'}`);
  if (dirty != null) bits.push(dirty ? 'tree dirty' : 'tree clean');
  const ev = bits.length ? ` (${bits.join(', ')})` : '';
  return `${head}${ev} — reassign it, cancel it, or park it; nothing is working on it and nothing will`;
}

// `ps -o time=` output -> milliseconds of accumulated CPU, or null.
//
// Two formats, both real: `MM:SS.cc` and `HH:MM:SS.cc` (ps switches at an hour).
// The CENTISECONDS are the whole reason this is parsed rather than compared as a
// string — a composing turn accrues ~0.57s over 40s, which is invisible at
// second resolution and is exactly the signal that separates it from a wedge.
//
// Null on anything unrecognized rather than a guessed 0: 0 reads as "no CPU
// accrued", which is the WEDGE verdict, so a parse failure would alarm about a
// healthy seat with a confidently wrong number behind it.
//
// The match is unanchored, so procps' `DD-HH:MM:SS` (Linux, past 24h of CPU)
// loses its day field and reads as `HH:MM:SS`. Deliberate to leave: the result
// is one negative delta per day rollover on a child that has burned a day of
// CPU, absorbed by the same two-consecutive-wedged confirm that absorbs a
// child exiting mid-gap. Anchoring instead would return null there, which is
// "no CPU signal" — the direction that alarms about a live seat.
function parseCpuTime(text) {
  if (!text) return null;
  const m = /(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/.exec(String(text).trim());
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  return Math.round(((h * 3600) + (min * 60) + sec) * 1000);
}

// `ps -axo pid=,ppid=,time=` stdout to rows. No command column is requested, so
// every row is exactly three fields and anything else is dropped.
function parsePsRows(stdout) {
  const rows = [];
  for (const line of String(stdout || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length !== 3) continue;
    const p = Number(f[0]);
    const pp = Number(f[1]);
    if (!Number.isInteger(p) || !Number.isInteger(pp)) continue;
    rows.push({ pid: p, ppid: pp, timeText: f[2] });
  }
  return rows;
}

// A pty's process tree from ONE `ps` snapshot, or null when the root is absent.
//
// Descendants come from the parent->children map, so a child reparented to init
// (ppid 1) is NOT in the result: counting strangers under init would let any
// unrelated process suppress a real wedge, and would let a reaper signal a
// process that was never this seat's. Test-pinned, because the obvious "why
// doesn't the tree see my background build" fix is to widen this walk. The
// visited set is what makes a malformed snapshot (a pid appearing as its own
// ancestor across a racy read) terminate instead of hanging the sweep.
function walkPtyTree(psRows, rootPid) {
  if (!Array.isArray(psRows) || !Number.isInteger(rootPid) || rootPid <= 0) return null;
  const byParent = new Map();
  let rootRow = null;
  for (const r of psRows) {
    if (!r || !Number.isInteger(r.pid)) continue;
    if (r.pid === rootPid) rootRow = r;
    if (!Number.isInteger(r.ppid)) continue;
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, []);
    byParent.get(r.ppid).push(r);
  }
  if (!rootRow) return null;
  const descendants = [];
  const seen = new Set([rootPid]);
  const stack = [rootRow];
  while (stack.length) {
    const row = stack.pop();
    for (const kid of (byParent.get(row.pid) || [])) {
      if (seen.has(kid.pid)) continue;
      seen.add(kid.pid);
      descendants.push(kid);
      stack.push(kid);
    }
  }
  return { rootRow, descendants };
}

// Accumulated CPU over a pid AND all its descendants, in ms, or null.
//
// The CLI pid alone is the wrong thing to measure: a seat whose turn is inside a
// long tool call has its CPU in the CHILD, its transcript flat, and its activity
// state idle. All three signals lie in the same direction, so a healthy seat
// classifies `wedged`. Measured twice on 2026-08-15 — 16 busy-loop children at
// ~88% each while the CLI pid accrued almost nothing. Summing the subtree is what
// separates that from a real wedge, whose tree is as flat as its root.
//
// Null when the root pid is ABSENT — the process died, and null is "no CPU
// signal" everywhere in this module. A guessed 0 is the wedge verdict.
function sumTreeCpuMs(psRows, rootPid) {
  const tree = walkPtyTree(psRows, rootPid);
  if (!tree) return null;
  let total = 0;
  for (const row of [tree.rootRow, ...tree.descendants]) {
    // An unparseable TIME contributes nothing rather than poisoning the sum to
    // null, which would read as "no CPU signal" for a live tree.
    const ms = parseCpuTime(row.timeText);
    if (ms != null) total += ms;
  }
  return total;
}

// Every pid BENEATH a pty, root excluded (it has its own kill path). Empty, never
// null: the caller signals each element, so "nothing found" must reap nothing.
function descendantPids(psRows, rootPid) {
  const tree = walkPtyTree(psRows, rootPid);
  if (!tree) return [];
  return tree.descendants.map((r) => r.pid);
}

// Is a reviewer seat alive? Two signals, and it takes BOTH being flat to call a
// wedge.
//
// Measured live on clodex-reviewer-377-r1, 2026-08-14, and every branch here is
// one of those observations:
//   03:08Z  transcript +135KB/8min, CPU rising   -> HEALTHY, working
//   03:11Z  transcript FLAT 3 minutes, CPU 0:52.00->0:53.13 in 40s (~2.5%)
//                                                -> HEALTHY, composing a long turn
// The second is why transcript growth alone is not the test: a big assistant
// message burns CPU and writes NOTHING to the transcript until it flushes, so a
// growth-only probe calls a healthy seat wedged — the false alarm this exists to
// remove, arrived at from the other side.
//
// `prev` is the previous sweep's sample; samples come from consecutive sweeps
// rather than a sleep inside one, because the sweep is already periodic and a
// 60s timer must not block on a second reading.
//
// Verdicts: 'moving' (suppress the alarm), 'wedged', 'idle-alive' (CPU moving,
// transcript flat for longer than the stall window — alive but producing
// nothing, which the spec keeps reportable), 'unknown' (no baseline yet, or the
// gap is too short to read).
//
// CPU_RATE_MS_PER_MIN defends against both measured numbers at once: 200ms/min
// is 0.33% CPU, 7.5x below the composing seat's 2.5%, and far above what a
// process blocked in a syscall accrues. Rate-normalized, so a sweep that runs
// late does not silently tighten the threshold.
//
// PLATFORM: the margin above assumes macOS `ps`, which reports CPU to
// CENTISECONDS. Linux procps reports whole seconds, and this repo runs there —
// headless-main.js and the container sandbox are both real targets. At 1s
// resolution a composing turn accruing 0.35s over a 16s gap reads as 0, i.e. as
// wedged, which is precisely the false alarm this module exists to remove. The
// caller's answer is not a bigger threshold (that would blind it to real
// wedges) but requiring the verdict to REPEAT — see `_probeReviewSeat`.
// Did the transcript grow between two samples? THE ONLY copy of this predicate:
// a second one drifted from this within a single ticket, missing the `>= 0`
// guards below and reintroducing the bug they exist to fix.
//
// A NEGATIVE size is the probe's "could not read", not a byte count, and both
// ends must be real for a comparison to mean anything. Without the `>= 0` terms
// an unreadable baseline (-1) followed by a readable but EMPTY transcript (0)
// satisfies `0 > -1` and reads as growth — phantom evidence that a seat wrote
// something, suppressing the alarm on a seat that has produced nothing at all.
function didGrow(prevSize, curSize) {
  return typeof prevSize === 'number' && typeof curSize === 'number'
    && prevSize >= 0 && curSize >= 0 && curSize > prevSize;
}

const CPU_RATE_MS_PER_MIN = 200;
// MUST stay BELOW the ticket watchdog's sweep interval (`startTicketWatchdog`,
// 60s by default and parameterized). Samples come from consecutive sweeps, so a
// sweep interval under this returns 'unknown' for every probe forever — and the
// caller defers the alarm on 'unknown', so the review-step alarm disappears
// silently, with no error and no log line.
const MIN_GAP_MS = 30 * 1000;

function classifyReviewSeat(prev, cur, { stallMs = 30 * 60 * 1000 } = {}) {
  if (!prev || !cur) return { verdict: 'unknown', cpuRead: !!(cur && cur.cpuMs != null) };
  const gap = cur.at - prev.at;
  if (!(gap >= MIN_GAP_MS)) return { verdict: 'unknown', cpuRead: cur.cpuMs != null };
  const grew = didGrow(prev.size, cur.size);
  const cpuRead = cur.cpuMs != null && prev.cpuMs != null;
  // This delta is NOT monotonic once the caller samples a process TREE. A single
  // pid's TIME only ever rises, but a child that EXITS between two samples takes
  // its accumulated CPU out of the sum, so the delta can go negative or mask real
  // root accrual for one gap — and this `>=` then falls straight through to
  // `wedged`. What keeps that from being a wrong verdict is the caller's
  // two-consecutive-wedged confirm, which absorbs a single drop; do not remove
  // that confirmation on the grounds that CPU "can only go up".
  const cpuAccrued = cpuRead
    && (cur.cpuMs - prev.cpuMs) >= ((gap / 60000) * CPU_RATE_MS_PER_MIN);
  if (grew) return { verdict: 'moving', cpuRead };
  if (cpuAccrued) {
    // Alive, but the transcript has not moved in longer than the whole stall
    // window. Composing does not reach here: the measured composing stretch was
    // 3 minutes against a 30m window. Reported with its own wording because the
    // lead's next move differs — a wedged seat gets poked, a seat that has burned
    // CPU for half an hour without writing gets read.
    const flatFor = cur.lastGrowthAt != null ? (cur.at - cur.lastGrowthAt) : 0;
    if (flatFor >= stallMs) return { verdict: 'idle-alive', cpuRead, flatFor };
    return { verdict: 'moving', cpuRead };
  }
  return { verdict: 'wedged', cpuRead };
}

// The seat clause appended to a loop-held review alarm. Returns '' when there is
// nothing true to say, so the caller can concatenate unconditionally.
//
// `cpuRead: false` is stated rather than swallowed. Without CPU the test is
// growth-only, which is the probe that misfires on composing — so the alarm says
// which of its two signals it actually had, instead of presenting a one-signal
// reading with a two-signal alarm's authority.
function formatReviewSeatClause({ seat, verdict, cpuRead = true, flatFor = null, age = null } = {}) {
  if (!seat) return '';
  if (verdict === 'wedged') {
    return cpuRead
      ? ` — reviewer ${seat} is WEDGED: no transcript growth and no CPU since the last sweep`
      : ` — reviewer ${seat} has written nothing since the last sweep, and its CPU could not be sampled, so a long composing turn cannot be ruled out`;
  }
  if (verdict === 'idle-alive') {
    const how = flatFor != null && age ? ` for ${age}` : '';
    return ` — reviewer ${seat} is running (CPU is accruing) but has written nothing${how}`;
  }
  return '';
}

module.exports = {
  readTail, lastToolFrom, lastToolFromFile, lastApiErrorFrom, formatStallBody, formatOrphanBody,
  parseCpuTime, sumTreeCpuMs, parsePsRows, descendantPids, classifyReviewSeat,
  formatReviewSeatClause, didGrow,
  CPU_RATE_MS_PER_MIN, MIN_GAP_MS, API_ERROR_MAX,
};
