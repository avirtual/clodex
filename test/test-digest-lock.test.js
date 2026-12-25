// The suite runner's mutual exclusion.
//
// WHY THIS EXISTS. Parts of this suite bind real ports and spawn real children
// (cli/test/attach.test.js). Two concurrent `node --test` runs deadlock: both
// processes sit at 0% CPU and neither ever finishes. That was observed for real
// on 2026-08-01, and the damage was not the lost run — it was the diagnosis. A
// wedge is indistinguishable from a slow suite, so it was read as "the suite
// outgrew its timeout" and the exec timeout was raised 60s -> 300s. The suite
// ran in ~24s at the time. Raising the cap made the next collision LONGER
// instead of impossible.
//
// THAT IS NOT AN ARGUMENT AGAINST EVERY RAISE, and this file now contains a
// subject REQUIRING a cap of at least 312000ms — read it (`the exec ceiling
// clears a WHOLE run plus a whole lock wait`) before concluding the two
// disagree. The 2026-08-01 raise was a cap covering for a MISSING mutex, so it
// bought longer deadlocks. The lock now makes concurrent runs impossible, so
// the cap no longer decides whether runs collide — only whether a run that
// legitimately took its turn lives long enough to REPORT.
//
// These tests run the lock protocol against a stub command rather than the real
// suite: a test that shells out to the whole suite would be the slowest thing in
// the suite, and would recurse.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until } = require('./lib/poll');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'test-digest.sh');
delete process.env.CLODEX_SEAT;

// A spawn that never returned an ANSWER, told apart from one that answered
// wrongly — and the distinction is the whole point.
//
// `spawnSync` reports a child it killed at `timeout` as `error.code ===
// 'ETIMEDOUT'` with status null, signal SIGTERM and EMPTY stderr. A fixture
// that reads only stderr and status launders that into "the script wrote
// nothing", which is a statement about the code under test — so a starved
// harness accuses the script. That happened for real (t396, 2026-08-14): the
// gate went red at 5522/5523 on a run reported at 61690ms, the hand had to
// prove by hand that its diff could not reach the test, and a re-run was green
// with no code change. One rework round lost to a message pointing the wrong
// way.
//
// The script itself cannot produce this shape: its only wait arm ALWAYS prints
// "another suite run is already going" before exiting, so a silent death at the
// cap is the harness, never the protocol. The cap has ~100x headroom over the
// measured script budget and is NOT the mechanism (measured 2026-08-14 under
// load, numbers and method in tasks/digest-lock-fixture-starves/journal.md).
// That is why nothing here raises it: a bigger number would only make an
// unexplained failure rarer and harder to catch.
function spawnFailure(res) {
  if (res.error) return `${res.error.code || res.error.message}`;
  // Killed by a signal with no status: a cap or an external kill, not an exit.
  if (res.status === null && res.signal) return `killed by ${res.signal}`;
  return null;
}

// Runs `attempt` and returns its result, retrying ONCE if the spawn produced no
// answer at all.
//
// RETRIED ON `spawnFailure` ALONE, WHICH IS WHY THIS DOES NOT WEAKEN ANYTHING.
// The retry key is "the harness got nothing", never "the script said something
// wrong": a run that completes and emits a bad digest is returned on the first
// attempt and fails its assertions at full strength, exactly as before. The
// tests here exist because two concurrent suites deadlock at 0% CPU, and a
// genuine deadlock times out on BOTH attempts and still goes red — an
// inconclusive spawn is never converted into a pass or a skip, because a
// fixture made robust by dropping what it detects is worse than the flake.
//
// The retry is LOUD on purpose. A silent one hides the very thing that has now
// cost a rework round twice.
function withRetry(what, attempt) {
  const first = attempt();
  const failed = spawnFailure(first);
  if (!failed) return first;
  console.error(`# ${what}: the spawn returned no answer (${failed}) — retrying once`);
  const second = attempt();
  const failedAgain = spawnFailure(second);
  if (failedAgain) {
    // Both attempts died without an answer. NAMED as the harness's own failure,
    // because the alternative is the ENTER guard below reporting "the script
    // wrote nothing to stderr" — which blames the script for the harness not
    // getting a reply, and sends the reader to diff a file that is not at fault.
    assert.fail(
      `${what}: the fixture never got an answer from the script — ${failed}, then ${failedAgain}. `
      + 'This is the HARNESS failing, not the digest script: a real lock wait always prints its '
      + 'refusal before giving up, so a silent death at the cap is not the protocol under test. '
      + 'Do not raise the timeout on this evidence (measured budget is ~0.5s against a 60s cap); '
      + 'look for what blocked the spawn.',
    );
  }
  return second;
}

// The lock block, lifted out of the script and pointed at a stub `node`, so the
// protocol under test is the SHIPPED text rather than a paraphrase of it. If the
// script's lock changes shape, this extraction fails loudly instead of silently
// testing nothing.
const holdFor = (dir, release) => `: > "${release}.held"\nwhile [ -z "$CLX_NO_HOLD" ] && [ -d "${dir}" ] && [ ! -e "${release}" ]; do /bin/sleep 0.05; done`;
const holding = (release) => until(() => fs.existsSync(`${release}.held`), 30000);

function quickPolls(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexec /bin/sleep 0.3\n', { mode: 0o755 });
  return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

function lockHarness(dir, release) {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const start = src.indexOf('LOCK="$root/.test-digest.lock"');
  const end = src.indexOf('out=$(node --test');
  assert.ok(start > 0 && end > start,
    'the lock block was not found in test-digest.sh — this test is extracting it by anchor and '
    + 'those anchors have moved');
  const block = src.slice(start, end);
  // `root` and `measure` are set by the script ABOVE this block and the block
  // reads both (the lock is rooted, the measurement cd's). Supplying them here
  // is what keeps the extraction faithful to the SHIPPED text: without them the
  // lock would resolve to `/.test-digest.lock` and the cd would fail, so the
  // harness would exercise nothing. Both point at the fixture dir, i.e. the
  // default no-parameter case.
  return `#!/bin/sh\ncd "${dir}" || exit 1\nroot="${dir}"\nmeasure="${dir}"\n${block}\n`
    + `${release ? holdFor(dir, release) : ':'}\necho held >&2\nexit 0\n`;
}

function mkHarness({ hold = false } = {}) {
  const dir = mkTmpRoot('clx-lock-');
  const sh = path.join(dir, 'run.sh');
  const release = path.join(dir, 'release');
  fs.writeFileSync(sh, lockHarness(dir, hold ? release : null), { mode: 0o755 });
  return { dir, sh, lock: path.join(dir, '.test-digest.lock'), held: () => holding(release), release: () => fs.writeFileSync(release, '') };
}

test('lock: a second run does not start while the first holds the lock', async () => {
  const { dir, sh, lock, held, release } = mkHarness({ hold: true });
  const first = spawn('/bin/sh', [sh], { stdio: 'ignore' });
  assert.ok(await held(), 'ENTER: the first run reached its hold');
  assert.ok(fs.existsSync(lock), 'precondition: the first run holds the lock');
  const holder = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim());
  assert.ok(holder > 0, 'the lock records its holder pid, which is what makes staleness detectable');

  // The second must WAIT, not run concurrently and not fail instantly.
  const t0 = Date.now();
  const second = spawn('/bin/sh', [sh], { stdio: 'ignore', env: { ...quickPolls(dir), CLX_NO_HOLD: '1' } });
  setTimeout(release, 1200);
  const code = await new Promise((r) => second.on('exit', r));
  const waited = Date.now() - t0;
  assert.strictEqual(code, 0, 'the second run eventually succeeds');
  assert.ok(waited > 1000,
    `the second run returned after ${waited}ms — it must have WAITED for the first, and anything `
    + 'this fast means both suites ran at once, which is the deadlock this prevents');
  first.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: a lock left by a dead process is reclaimed, not waited on', () => {
  const { dir, sh, lock } = mkHarness();
  // Exactly what a SIGKILLed runner leaves behind: the directory with a pid that
  // no longer exists. Without staleness detection this wedges every future run
  // forever — strictly worse than the problem the lock solves.
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), '999999');

  const t0 = Date.now();
  execFileSync('/bin/sh', [sh], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const waited = Date.now() - t0;
  assert.ok(waited < 2000,
    `waited ${waited}ms on a lock held by a dead pid — a crashed run must not poison the next one`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: the lock is released when the run finishes', () => {
  const { dir, sh, lock } = mkHarness();
  execFileSync('/bin/sh', [sh], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  assert.ok(!fs.existsSync(lock), 'a completed run leaves no lock behind');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: an interrupted run releases the lock via its trap', async () => {
  // Short holds: sh runs a trap only once its foreground child returns.
  const { dir, sh, lock, held, release } = mkHarness({ hold: true });
  const child = spawn('/bin/sh', [sh], { stdio: 'ignore' });
  assert.ok(await held(), 'ENTER: the first run reached its hold');
  assert.ok(fs.existsSync(lock), 'precondition: the lock is held');
  // SIGTERM, i.e. Ctrl-C or a timeout killing the runner. The trap covers this;
  // SIGKILL cannot be trapped and is what the staleness check above is for.
  const exited = new Promise((r) => child.on('exit', r));
  child.kill('SIGTERM');
  const cleaned = await until(() => !fs.existsSync(lock), 10000);
  release();
  await exited;
  assert.ok(cleaned && !fs.existsSync(lock),
    'the EXIT/INT/TERM trap must clean up, or a Ctrl-C leaves a lock whose pid is briefly alive');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: a lock naming a LIVE foreign pid is waited on, never removed or written into', async () => {
  const { dir, sh, lock } = mkHarness();
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  const child = spawn('/bin/sh', [sh], { stdio: 'ignore', env: quickPolls(dir) });
  let exited = false;
  const done = new Promise((r) => child.on('exit', (code) => { exited = true; r(code); }));
  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual(exited, false, 'the run must wait on a live holder, not take the lock');
  assert.strictEqual(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim(), String(process.pid),
    'the live holder\'s lock is left intact');
  assert.deepStrictEqual(fs.readdirSync(lock), ['pid'], 'no staged dir is left inside the holder\'s lock');
  fs.rmSync(lock, { recursive: true, force: true });
  assert.strictEqual(await done, 0, 'once released, the waiter takes the lock and runs');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: a staged lock dir left by a dead pid is swept before contending', () => {
  const { dir, sh, lock } = mkHarness();
  const left = `${lock}.tmp-999999`;
  fs.mkdirSync(left);
  fs.writeFileSync(path.join(left, 'pid'), '999999');
  execFileSync('/bin/sh', [sh], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  assert.ok(!fs.existsSync(left), 'a dead pid\'s staged dir must not accumulate');
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.test-digest.lock')), [],
    'and the run leaves neither its own staged dir nor the lock');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock: the exit trap does not remove a lock another pid now owns', async () => {
  const { dir, sh, lock, held, release } = mkHarness({ hold: true });
  const child = spawn('/bin/sh', [sh], { stdio: 'ignore' });
  assert.ok(await held(), 'ENTER: the first run reached its hold');
  assert.strictEqual(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim(), String(child.pid),
    'precondition: the run holds the lock under its own pid');
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  release();
  assert.strictEqual(await new Promise((r) => child.on('exit', r)), 0);
  assert.strictEqual(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim(), String(process.pid),
    'a lock reclaimed by another pid survives the old holder\'s exit');
  fs.rmSync(dir, { recursive: true, force: true });
});

const execTimeoutMs = () => JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-run-tests.json'), 'utf-8')).timeoutMs;

test('lock: the exec ceiling outlasts the wrapper lock wait plus the runner ceiling', () => {
  const wrapperSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'clodex-run-tests.js'), 'utf-8');
  const runnerSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'run-tests.js'), 'utf-8');
  const wait = /const LOCK_WAIT_MS = ([^;]+);/.exec(wrapperSrc);
  const run = /const RUN_TIMEOUT_MS = ([^;]+);/.exec(runnerSrc);
  assert.ok(wait, 'ENTER: scripts/clodex-run-tests.js still declares LOCK_WAIT_MS with a literal expression');
  assert.ok(run, 'ENTER: scripts/run-tests.js still declares RUN_TIMEOUT_MS with a literal expression');
  // eslint-disable-next-line no-new-func
  const waitMs = Function(`"use strict";return ${wait[1]};`)();
  // eslint-disable-next-line no-new-func
  const runMs = Function(`"use strict";return ${run[1]};`)();
  assert.ok(Number.isFinite(waitMs) && waitMs > 0, `ENTER: LOCK_WAIT_MS did not evaluate to a duration (${waitMs})`);
  assert.ok(Number.isFinite(runMs) && runMs > 0, `ENTER: RUN_TIMEOUT_MS did not evaluate to a duration (${runMs})`);
  const execMs = execTimeoutMs();
  assert.ok(typeof execMs === 'number' && execMs > 0,
    `ENTER: the def must carry a real timeoutMs, got ${JSON.stringify(execMs)}`);
  assert.ok(execMs > waitMs + runMs,
    `the run-tests exec kills its wrapper at ${execMs}ms, but a queued run may wait ${waitMs}ms for the lock `
    + `and then run up to ${runMs}ms — the exec fires first, the suite keeps holding the lock, and the digest is lost`);
});

test('lock: the refusal names the holder and how long it has been running', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  // "already running" is only actionable if it says WHICH run and SINCE WHEN —
  // otherwise the caller cannot tell a healthy in-flight suite from a wedge, and
  // the lesson taken is "raise the timeout", which makes the next one longer.
  assert.match(src, /another suite run is already going \(pid %s, running %s\)/,
    'the refusal reports the holder pid and its elapsed run time');
  assert.match(src, /ps -o etime= -p/,
    'elapsed time comes from the process table: the holder may be an `npm test` this script never launched');
});

// ── the refusal's EVIDENCE (t440 / B2) ──────────────────────────────────────
// The refusal was observed naming pid 37692 as the holder when that pid was
// already dead — it was the PREVIOUS wrapper, and a different, genuinely live
// run held the lock. The refusal was CORRECT and its evidence was not, which is
// the worse of the two failures: a dead pid in this message is exactly the
// reasoning that ends in `rm -rf`-ing a valid lock and deadlocking two runs.
//
// Driven by calling the shipped `lock_refusal` function directly rather than by
// waiting out the real 30s loop: a subject that spent 30 real seconds per state
// would add two minutes to the suite to exercise four printf branches. The
// function is EXTRACTED FROM THE SHIPPED FILE by anchor, the same discipline
// lockHarness uses, so a rename fails loudly instead of testing a paraphrase.
function shellFunction(src, name) {
  const start = src.indexOf(`${name}() {`);
  const end = src.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start,
    `${name}() was not found in test-digest.sh — this test extracts it by anchor and that anchor has moved`);
  return src.slice(start, end + 3);
}

// `lastMs`, when given, is what a previous run recorded — the whole input to
// the nap the refusal hands over. Omit it for the case where nothing has been
// recorded yet.
function refusalFor(state, lastMs) {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  // The refusal reads the recorded duration through these two, so the harness
  // carries them too. Extracted, not stubbed: a hand-written last_run_ms would
  // make every assertion below a statement about the fixture's arithmetic.
  const fn = ['last_run_ms', 'holder_etime', 'etime_seconds', 'lock_refusal']
    .map((name) => shellFunction(src, name)).join('\n');

  const dir = mkTmpRoot('clx-refusal-');
  const lock = path.join(dir, '.test-digest.lock');
  const last = path.join(dir, '.test-digest.last');
  if (lastMs !== undefined) fs.writeFileSync(last, `${lastMs}\n`);
  if (state !== 'released') {
    fs.mkdirSync(lock);
    // OUR OWN pid for the live case: alive by construction, and no process is
    // harmed. 999999 for the dead case — a pid that cannot exist.
    if (state === 'live') fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    if (state === 'dead') fs.writeFileSync(path.join(lock, 'pid'), '999999');
    // state 'nopid' writes nothing: the window between mkdir and the pid write.
  }
  const sh = path.join(dir, 'drive.sh');
  fs.writeFileSync(sh,
    `#!/bin/sh\n${fn}\nLOCK="${lock}"\nLAST="${last}"\nwaited=30\nlock_refusal\n`, { mode: 0o755 });
  const res = spawnSync('/bin/sh', [sh], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return (res.stderr || '').trim();
}

test('lock: a refusal against a LIVE holder names that pid and its elapsed time', () => {
  const out = refusalFor('live');
  // ENTER: the live branch is the one that may name a pid, and every assertion
  // in the sibling subjects is about NOT naming one — so pin that this branch
  // is reachable, or those could all be passing over a function that says
  // nothing at all.
  assert.match(out, /another suite run is already going/,
    `the live branch must still produce the plain refusal; got ${JSON.stringify(out)}`);
  assert.match(out, new RegExp(`pid ${process.pid}\\b`), 'and it names the live holder');
  assert.match(out, /waited 30s/, 'and how long it waited');
});

test('lock: a HELD lock whose pid is DEAD does not present that pid as the holder', () => {
  // The observed defect. The pid file lags the real holder — a run that just
  // took the lock has not written its pid yet, and the file may still name the
  // previous wrapper. Reporting it as "the holder" invites clearing a valid lock.
  const out = refusalFor('dead');
  assert.match(out, /HELD but its pid file names no live process/,
    `a dead pid must be reported as evidence that does not match, not as the holder; got ${JSON.stringify(out)}`);
  assert.ok(!/another suite run is already going \(pid 999999/.test(out),
    'the dead pid must NOT be presented in the holder sentence');
  assert.match(out, /Do NOT clear it/, 'and the reader is warned off the rm -rf conclusion outright');
  assert.match(out, /999999/, 'the pid is still SHOWN — as the pid FILE\'s content, which is the actual evidence');
});

test('lock: a lock dir with no pid file yet is the same case, not an unknown holder', () => {
  // The window between `mkdir` and `echo $$ > pid`. The old message printed
  // "pid unknown" inside the holder sentence, which reads as a wedge.
  const out = refusalFor('nopid');
  assert.match(out, /HELD but its pid file names no live process/, 'reported as the lagging-evidence case');
  assert.match(out, /pid: absent/, 'and says the file is not there rather than inventing a holder');
  assert.ok(!/another suite run is already going/.test(out),
    'not the holder sentence, which would claim evidence this branch does not have');
});

test('lock: a lock RELEASED in the instant we gave up says nothing is wedged', () => {
  // The benign race, and the only one of the four where re-running is certain to
  // work. Telling it apart from a wedge is the difference between one re-run and
  // an investigation.
  const out = refusalFor('released');
  assert.match(out, /nothing is wedged, re-run to take it/,
    `a released lock must not read as a wedge; got ${JSON.stringify(out)}`);
  assert.ok(!/Do NOT clear it/.test(out), 'and carries no warning about a lock that is already gone');
});

test('lock: every refusal line fits the 200-char slice the exec dispatcher delivers', () => {
  // The dispatcher replies with the LAST stderr line sliced to 200 chars. The
  // dead-pid line is the longest and the one whose tail is load-bearing — a cut
  // that dropped "Do NOT clear it" would leave a reader holding a dead pid, no
  // warning, and the obvious wrong conclusion. It shipped at 204 chars while
  // being written, which is how this subject came to exist.
  //
  // The live branch is measured BOTH ways. It is the only one that grows with
  // its inputs — a recorded duration adds the suite estimate and a longer nap —
  // so a subject that only ever drove the unrecorded case would pass over the
  // longest line the dispatcher can be handed. 99 hours is past anything real
  // and still has to fit.
  for (const state of ['live', 'dead', 'nopid', 'released']) {
    for (const lastMs of [undefined, 359999000]) {
      const out = refusalFor(state, lastMs);
      assert.ok(out.length > 0, `ENTER: the ${state} branch printed nothing — nothing is being measured`);
      assert.ok(out.length <= 200,
        `the ${state} refusal is ${out.length} chars and the dispatcher delivers 200 — the tail, `
        + `which is where the actionable half lives, would be cut: ${JSON.stringify(out)}`);
    }
  }
});

// ── the refusal's NAP (t829) ────────────────────────────────────────────────
// "Already going" told a caller nothing about how long to wait, so a refused
// hand re-emitted its exec every minute or two — three refusals across an hour,
// each re-billing a 230k context — against a suite it could not know took five
// minutes. The refusal now derives the wait from the last completed run and
// hands over the literal reminder line to emit.

// A holder whose elapsed time is KNOWN and near zero, so the nap is arithmetic
// rather than a race against however long this suite has been running. The
// child is reaped before the assertions read its refusal.
function refusalAgainstFreshHolder(lastMs, etime) {
  const holder = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' });
  try {
    const src = fs.readFileSync(SCRIPT, 'utf-8');
    const fn = ['last_run_ms', 'holder_etime', 'etime_seconds', 'lock_refusal']
      .map((name) => shellFunction(src, name)).join('\n')
      + (etime === undefined ? '' : `\nholder_etime() { printf '%s' '${etime}'; }\n`);
    const dir = mkTmpRoot('clx-nap-');
    try {
      const lock = path.join(dir, '.test-digest.lock');
      const last = path.join(dir, '.test-digest.last');
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(holder.pid));
      if (lastMs !== undefined) fs.writeFileSync(last, `${lastMs}\n`);
      const sh = path.join(dir, 'drive.sh');
      fs.writeFileSync(sh,
        `#!/bin/sh\n${fn}\nLOCK="${lock}"\nLAST="${last}"\nwaited=30\nlock_refusal\n`, { mode: 0o755 });
      return (spawnSync('/bin/sh', [sh], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' }).stderr || '').trim();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  } finally { holder.kill('SIGKILL'); }
}

test('nap: a recorded run makes the refusal name the suite length and the exact wait', () => {
  // 300000ms recorded against a holder ~0s in: five minutes left, rounded up to
  // 5 and given a spare minute, so the caller is told to sleep 6.
  const out = refusalAgainstFreshHolder(300000);
  assert.match(out, /another suite run is already going/,
    `ENTER: the live branch did not run, so nothing below is about a refusal; got ${JSON.stringify(out)}`);
  assert.match(out, /of a ~5 min suite/,
    `the refusal must say how long a run here takes, or the caller cannot size its own wait; got ${JSON.stringify(out)}`);
  assert.match(out, /\[agent:remind in 6m\]/,
    `the refusal must hand over the LITERAL reminder line to emit — a caller told to "wait a bit" `
    + `re-emits the exec instead, which is the whole cost this replaces; got ${JSON.stringify(out)}`);
  assert.match(out, /END YOUR TURN/,
    'and it must say to end the turn: a hand that naps without ending its turn is still billed for it');
});

test('nap: an impossible process age reads as a holder that just started', () => {
  const out = refusalAgainstFreshHolder(300000, '441077234-00:18:40');
  assert.match(out, /another suite run is already going/,
    `ENTER: the live branch did not run; got ${JSON.stringify(out)}`);
  assert.match(out, /\[agent:remind in 6m\]/, `got ${JSON.stringify(out)}`);
  assert.match(out, /\(pid \d+, running unknown of a ~5 min suite\)/, `got ${JSON.stringify(out)}`);
  assert.ok(!out.includes('441077234'), `got ${JSON.stringify(out)}`);
});

test('nap: a sane injected process age still shortens the wait', () => {
  const out = refusalAgainstFreshHolder(300000, '04:00');
  assert.match(out, /\(pid \d+, running 04:00 of a ~5 min suite\)/, `got ${JSON.stringify(out)}`);
  assert.match(out, /\[agent:remind in 2m\]/, `got ${JSON.stringify(out)}`);
});

test('etime_seconds: sane ages count, an age past 365 days is unknown', () => {
  const fn = shellFunction(fs.readFileSync(SCRIPT, 'utf-8'), 'etime_seconds');
  const secs = (v) => spawnSync('/bin/sh', ['-c', `${fn}\netime_seconds '${v}'`],
    { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' }).stdout;
  assert.strictEqual(secs('1-00:00:00'), '86400\n');
  assert.strictEqual(secs('365-00:00:00'), '31536000\n');
  assert.strictEqual(secs('00:05'), '5\n');
  assert.strictEqual(secs('01:00:05'), '3605\n');
  assert.strictEqual(secs('366-00:00:00'), '');
  assert.strictEqual(secs('441077234-00:18:40'), '');
});

test('nap: with NOTHING recorded the refusal guesses no suite length and falls back to 5m', () => {
  // A fresh box, or a lock taken before any run completed. An invented suite
  // length would be worse than none: the caller acts on it exactly as if it
  // were measured.
  const out = refusalAgainstFreshHolder(undefined);
  assert.match(out, /another suite run is already going/,
    `ENTER: the live branch did not run; got ${JSON.stringify(out)}`);
  assert.match(out, /\[agent:remind in 5m\]/,
    `with no recording the nap must fall back to a stated 5m; got ${JSON.stringify(out)}`);
  assert.ok(!/min suite/.test(out),
    `nothing was recorded, so the line must not claim a suite length; got ${JSON.stringify(out)}`);
});

test('nap: an unparsable recording is treated as no recording, never as zero', () => {
  // A truncated or garbage file must not read as "0ms", which would render a
  // ~0 min suite and a 2-minute nap — a confident number derived from junk.
  const out = refusalAgainstFreshHolder('not-a-number');
  assert.match(out, /\[agent:remind in 5m\]/,
    `an unparsable recording must take the unknown path; got ${JSON.stringify(out)}`);
  assert.ok(!/min suite/.test(out), `and must claim no suite length; got ${JSON.stringify(out)}`);
});

test('nap: a holder already past the recorded duration still gets a real wait, never 0', () => {
  // The overrun case: the suite is slower than last time, or the holder is
  // wedged. `[agent:remind in 0m]` is not a schedulable interval and reads as
  // "re-emit now", which is the retry loop this whole message replaces.
  //
  // 1ms, not 1000ms: it is the only recording that drives the unfloored
  // arithmetic BELOW 2. At 1000ms `int((1 + 59) / 60) + 1` is already 2, so the
  // subject would hold with the floor deleted and pin nothing.
  const out = refusalAgainstFreshHolder(1);
  const m = /\[agent:remind in (\d+)m\]/.exec(out);
  assert.ok(m, `ENTER: the refusal named no nap at all, so there is no floor to check; got ${JSON.stringify(out)}`);
  assert.ok(Number(m[1]) >= 2,
    `a nap under 2m re-bills the caller's whole context for a refusal it was told to expect; got ${m[1]}m`);
});

// ── the OTHER entry point ───────────────────────────────────────────────────
// The lock is only a mutex if every path to the suite takes it. `npm test` ->
// scripts/run-tests.js did NOT, so the most obvious command in the repo walked
// straight past the guard the digest path respects. Measured 2026-08-03: four
// concurrent runs, two permanently wedged on cli/test/attach.test.js, the older
// for 13h47m — and the digest that WAS holding the lock then died at its exec
// cap while queued behind the wreckage, reporting a timeout for a suite that
// runs in ~23s.
const RUNNER = path.join(__dirname, '..', 'scripts', 'run-tests.js');
const ROOT = path.join(__dirname, '..');
// The runner's lock lives at ITS ROOT, and this test file usually runs INSIDE a
// suite run that already holds the real one. So the child gets a throwaway root
// (a copy of the runner + its one require) and the assertions never touch the
// lock of the run they are part of.
function withFakeLock(holderPid, check, { lastMs } = {}) {
  const root = mkTmpRoot('runner-root-');
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  const lockDir = path.join(root, '.test-digest.lock');
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, 'pid'), holderPid);
  if (lastMs !== undefined) fs.writeFileSync(path.join(root, '.test-digest.last'), `${lastMs}\n`);
  const stub = path.join(root, 'stub.test.js');
  fs.writeFileSync(stub, "require('node:test').test('stub', () => {});\n");
  try {
    // NODE_TEST_CONTEXT must not reach the child: node --test sees it, decides it
    // is already inside a test run, and skips every file — the run then produces
    // no tap and reads as a lock failure that never happened.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // NO file argument: the lock guards a SWEEP (the only mode that reaches the
    // port-binding tests), so a named-file run deliberately does not take it.
    // The sweep finds stub.test.js in this throwaway root.
    const res = withRetry('the fake-lock sweep', () => require('node:child_process').spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js')],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    check(`${res.stdout || ''}${res.stderr || ''}`, lockDir, root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// The estimate file, as the runner leaves it. Returns null for absent, and the
// RAW text for present — the format is the pin, so a reader that parsed it
// would hide a file the other entry point cannot read.
function lastRecording(root) {
  const p = path.join(root, '.test-digest.last');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

test('lock: npm test and the digest share ONE lock dir, or the mutex is not a mutex', () => {
  const shell = fs.readFileSync(SCRIPT, 'utf-8');
  const js = fs.readFileSync(RUNNER, 'utf-8');
  // `$root` is the script's OWN checkout, i.e. the team root, and the lock is
  // pinned there absolutely even when a `tree` payload sends the measurement to
  // a worktree. A lock relative to the measured tree would be a per-worktree
  // mutex, which excludes nothing.
  assert.match(shell, /LOCK="\$root\/\.test-digest\.lock"/,
    'the shell path names the lock dir, rooted at its own checkout');
  assert.match(js, /: path\.join\(ROOT, '\.test-digest\.lock'\);/,
    'run-tests.js must use the SAME dir — a second lock name excludes nothing');
  // Staleness and the sweep-only rule are driven by
  // 'lock: npm test reclaims a lock whose holder is dead, and releases on exit'
  // and 'lock: a named-file run ignores a held lock — the suite spawns this runner'.
});

test('lock: npm test REFUSES while another run holds it, and says how to clear it', () => {
  withFakeLock(String(process.pid), (out) => {   // alive by construction
    assert.match(out, /another suite run is already going/,
      'a second run must be refused, not started — two runs deadlock on the port-binding tests');
    assert.match(out, new RegExp(`kill ${process.pid}`),
      'and the message must name the holder and how to clear it, or the next reflex is to raise a timeout');
    assert.ok(!/TOTALS:/.test(out), 'the refused run must not have executed the suite');
  });
});

test('nap: a completed sweep records its wall time for the next refusal to read', () => {
  const root = mkTmpRoot('runner-root-');
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    for (const f of ['run-tests.js', 'test-escapes.js']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
    }
    fs.writeFileSync(path.join(root, 'stub.test.js'),
      "require('node:test').test('stub', () => {});\n");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const res = withRetry('the recording sweep', () => spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js')],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    assert.match(`${res.stdout || ''}`, /TOTALS:/,
      'ENTER: the sweep never completed, so a missing recording below would say nothing about the writer');
    const raw = lastRecording(root);
    assert.ok(raw !== null, 'a completed sweep must leave .test-digest.last, or no refusal can size a wait');
    assert.match(raw, /^\d+\n?$/,
      `the recording is read by a sh script with no JSON: one decimal line, nothing else; got ${JSON.stringify(raw)}`);
    assert.ok(Number(raw.trim()) > 0,
      'a recorded 0 is indistinguishable from no recording at all, and renders as a ~0 min suite');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('lock: npm test\'s refusal names the suite length and tells the caller to re-emit, never to set a reminder', () => {
  withFakeLock(String(process.pid), (out) => {
    assert.match(out, /another suite run is already going/,
      'ENTER: the run was not refused, so the refusal text below is about nothing');
    assert.match(out, new RegExp(`\\(pid ${process.pid}, running \\d+:\\d{2} of a ~5 min suite\\) - waited 0s; `
      + 're-emit the command, it queues behind the holder\\.'),
      `the refusal must name the holder, the suite length and the re-emit; got ${JSON.stringify(out)}`);
    assert.ok(!/remind in|END YOUR TURN/.test(out),
      `the caller is never asked to track the holder by hand; got ${JSON.stringify(out)}`);
  }, { lastMs: 300000 });
});

test('lock: with no recording npm test still refuses, guessing no suite length', () => {
  withFakeLock(String(process.pid), (out) => {
    assert.match(out, /running \d+:\d{2}\) - waited 0s; re-emit the command, it queues behind the holder\./,
      `ENTER: the live branch did not run; got ${JSON.stringify(out)}`);
    assert.ok(!/min suite/.test(out),
      `nothing was recorded, so the line must not claim a suite length; got ${JSON.stringify(out)}`);
  });
});

test('lock: a waiting runner says it is queued once, then when it acquires, then runs', async () => {
  const root = mkTmpRoot('runner-root-');
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  const lockDir = path.join(root, '.test-digest.lock');
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, 'pid'), String(process.pid));
  fs.writeFileSync(path.join(lockDir, 'tree'), '/work/wt-holder');
  fs.writeFileSync(path.join(root, '.test-digest.last'), '300000\n');
  fs.writeFileSync(path.join(root, 'stub.test.js'), "const fs = require('fs'); require('node:test').test('stub', () => {"
    + " fs.writeFileSync('held-tree.txt', fs.readFileSync('.test-digest.lock/tree', 'utf8')); });\n");
  const env = { ...process.env, CLODEX_TEST_LOCK_WAIT_MS: '100000' };
  delete env.NODE_TEST_CONTEXT;
  delete env.CLODEX_TEST_LOCK_DIR;
  delete env.CLODEX_TEST_LOCK_NOTE_FD;
  try {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'run-tests.js')], { cwd: root, env });
    let out = '';
    let err = '';
    let released = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => {
      err += d;
      if (!released && /queued behind pid/.test(err)) {
        released = true;
        fs.rmSync(lockDir, { recursive: true, force: true });
      }
    });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.ok(released, `ENTER: the runner never reported the live holder pid ${process.pid}; stderr ${JSON.stringify(err)}`);
    const notes = err.split('\n').filter((l) => /queued behind|lock acquired/.test(l));
    assert.strictEqual(notes.length, 2, `one queued line and one acquired line; got ${JSON.stringify(notes)}`);
    assert.match(notes[0], new RegExp(`^run-tests: queued behind pid ${process.pid} in /work/wt-holder \\(running \\d+:\\d{2} of a ~5 min suite\\)$`));
    assert.match(notes[1], /^run-tests: lock acquired after \d+:\d{2}$/);
    assert.match(out, /TOTALS:/, 'and the suite then runs');
    assert.strictEqual(code, 0);
    assert.strictEqual(fs.readFileSync(path.join(root, 'held-tree.txt'), 'utf8'), fs.realpathSync(root),
      'the runner records its own checkout in the lock it holds');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('nap: a named-file run records nothing — it never measured the suite', () => {
  // The suite spawns this runner against explicit files (test-escapes.test.js,
  // and these subjects), and those runs are a fraction of it. Recording them
  // would drive the estimate to a couple of seconds every single sweep.
  const root = mkTmpRoot('runner-root-');
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    for (const f of ['run-tests.js', 'test-escapes.js']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
    }
    const stub = path.join(root, 'stub.test.js');
    fs.writeFileSync(stub, "require('node:test').test('stub', () => {});\n");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const res = withRetry('the named-file run', () => spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js'), stub],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    assert.match(`${res.stdout || ''}`, /TOTALS:/,
      'ENTER: the named-file run never completed, so an absent recording proves nothing');
    assert.strictEqual(lastRecording(root), null,
      'a named-file run wrote an estimate: the next refusal would size a whole suite from a stub');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// The regression this file could NOT catch until now: these tests and
// test-escapes.test.js spawn the runner, and both pass in ISOLATION. Locking a
// named-file run only fails inside a full sweep, where the parent already holds
// the lock — exactly how it shipped and how the suite went red at 6 failures.
// Reproduced here by holding the lock and running a NAMED FILE, which must still
// run.
test('lock: a named-file run ignores a held lock — the suite spawns this runner', () => {
  const root = mkTmpRoot('runner-root-');
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  const lockDir = path.join(root, '.test-digest.lock');
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, 'pid'), String(process.pid));  // alive: a sweep in flight
  const stub = path.join(root, 'stub.test.js');
  fs.writeFileSync(stub, "require('node:test').test('stub', () => {});\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    const res = withRetry('the named-file run past a held lock', () => require('node:child_process').spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js'), stub],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.match(out, /TOTALS:/,
      'a named-file run must proceed while a sweep holds the lock, or the suite blocks on its own children');
    assert.ok(!/another suite run is already going/.test(out), 'and must not be refused');
    assert.ok(fs.existsSync(lockDir), "and must not steal or release the sweep's lock");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── the override must not be inherited ─────────────────────────────────────
// CLODEX_TEST_LOCK_DIR / CLODEX_TEST_LOCK_WAIT_MS are a decision about THIS
// process's lock. Every nested runner is by contract a DIFFERENT run, and this
// file and run-tests-args.test.js both spawn sweeping runners against throwaway
// roots — which take the lock. Inheriting the override points them at the outer
// run's lock, held by a live pid, where they block for the whole inherited wait
// instead of exercising their own fixture. Measured against the unfixed runner:
// 6 tests red and ~12 minutes of spawnSync timeouts, i.e. the ticket loop
// rejecting every ticket for a defect in its own harness.
test('lock: the lock override does NOT leak into the test children', () => {
  const root = mkTmpRoot('runner-root-');
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  // The probe is a TEST FILE: it runs as a grandchild (runner -> node --test ->
  // this file), which is exactly the hop the leak travelled.
  const probe = path.join(root, 'probe.json');
  const stub = path.join(root, 'stub.test.js');
  fs.writeFileSync(stub,
    'require("node:fs").writeFileSync(' + JSON.stringify(probe) + ', JSON.stringify({\n'
    + '  dir: process.env.CLODEX_TEST_LOCK_DIR || null,\n'
    + '  wait: process.env.CLODEX_TEST_LOCK_WAIT_MS || null,\n'
    + '}));\n'
    + "require('node:test').test('stub', () => {});\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // A directory that does not exist and a wait long enough to hang the run for
  // minutes if either one reached a child that took a lock.
  env.CLODEX_TEST_LOCK_DIR = path.join(root, 'elsewhere', '.test-digest.lock');
  env.CLODEX_TEST_LOCK_WAIT_MS = '1200000';
  try {
    // A NAMED FILE, so the outer runner does not take a lock either: the claim
    // under test is about env propagation, and a lock wait would only add
    // minutes of noise to it.
    const res = withRetry('the nested-runner env probe', () => spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js'), stub],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.match(out, /TOTALS:/,
      'ENTER: the runner produced no totals, so the probe below describes a run that never happened');
    assert.ok(fs.existsSync(probe), 'ENTER: the probe test file executed and recorded its environment');
    const got = JSON.parse(fs.readFileSync(probe, 'utf8'));
    assert.deepStrictEqual(got, { dir: null, wait: null },
      'a nested runner must see the DEFAULT lock: inheriting the override makes it block on a lock '
      + 'the outer run holds, and a sweeping child then wedges until its own spawn timeout kills it');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// The override can name a directory that cannot be created, and on the ticket
// loop's escalate arm this line IS the whole report — a lead sees it and nothing
// else. Without the named-parent die the same case surfaces one step later as
// `could not take the suite lock: <errno message>`, which blames the acquire
// rather than the configured path; measured, that fallback still embeds a path
// only because node's own ENOTDIR text does, and it points at the lock dir, not
// at the parent that could not be made. Triggered portably with a FILE as a path
// component — ENOTDIR comes from any non-directory parent, so this needs no
// root-owned or /dev path.
test('lock: a lock dir that cannot be created is refused BY NAME', () => {
  const root = mkTmpRoot('runner-root-');
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  const stub = path.join(root, 'stub.test.js');
  fs.writeFileSync(stub, "require('node:test').test('stub', () => {});\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // stub.test.js is a FILE, so creating anything under it is ENOTDIR.
  const bad = path.join(stub, 'x', '.test-digest.lock');
  env.CLODEX_TEST_LOCK_DIR = bad;
  try {
    // NO file argument: only a SWEEP takes the lock, so only a sweep reaches
    // the failure this pins.
    // Wrapped even though the expected outcome here is a FAILED run: the
    // refusal is an ordinary exit that `spawnFailure` returns null for, so the
    // retry cannot mask it. A timed-out spawn, by contrast, satisfies the
    // no-TOTALS guard vacuously and then fails the match below — pointing the
    // reader at the lock code for a spawn that never answered.
    const res = withRetry('the unwritable-lock-dir refusal', () => spawnSync(
      process.execPath, [path.join(root, 'scripts', 'run-tests.js')],
      { encoding: 'utf-8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env },
    ));
    const out = `${res.stdout || ''}${res.stderr || ''}`;
    assert.ok(!/TOTALS:/.test(out),
      'ENTER: the run must have died on the lock, not gone on to execute the suite');
    assert.match(out, new RegExp(`could not create the lock directory ${path.dirname(bad).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      'the refusal must name the directory it could not create, or the loop escalates with a message '
      + 'that points at the lock code instead of at the misconfigured path');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('lock: npm test reclaims a lock whose holder is dead, and releases on exit', () => {
  // A pid that cannot exist: a killed runner never cleans up, and without
  // reclamation the first crash wedges every later run forever.
  withFakeLock('999999', (out, lockDir) => {
    assert.match(out, /TOTALS:/, 'a stale lock must be reclaimed, not treated as a live holder');
    assert.ok(!fs.existsSync(lockDir), 'and the lock is released when the run finishes');
  });
});

// ── the tree the digest measured ────────────────────────────────────────────
// A wrong-tree run does not look like an error, it looks like a PASS: the
// script cds to its own checkout, so a caller in another worktree gets a real,
// current, green number for code that was never run. A branch that merely
// modifies files leaves no tell at all.
//
// So the fixture has to BE a second tree: the SHIPPED script is copied into a
// scratch checkout whose basename cannot occur anywhere else, with a stub
// `node` on PATH standing in for the suite. Asserting the digest line WHOLE is
// what separates "the script emitted the marker" from "the path happens to
// contain that string" — a spawn error naming the fixture path satisfies any
// substring grep, and does it in the case where the script emitted nothing.
function runDigest({
  tap, exit, cwd, seed, holdLock, then, home: homeIn, seat,
}) {
  const root = mkTmpRoot('d-');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'test-digest.sh'));
  fs.mkdirSync(path.join(root, 'bin'));
  const stubNode = (t, x) => fs.writeFileSync(path.join(root, 'bin', 'node'),
    `#!/bin/sh\ncat <<'CLX_TAP'\n${t}\nCLX_TAP\nexit ${x}\n`, { mode: 0o755 });
  stubNode(tap, exit);
  if (holdLock) {
    // The lock is rooted at the script's own checkout, which here is the
    // fixture. OUR pid, so the holder is alive by construction and no process
    // is harmed; the wait loop then spins to its 30s cap and refuses. The cap
    // is real time, so `sleep` is stubbed out on the same PATH the node stub
    // rides — 15 iterations of the SHIPPED loop, none of them waited on.
    const lock = path.join(root, '.test-digest.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    fs.writeFileSync(path.join(root, 'bin', 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  // CLODEX_HOME into the fixture, or a failing case here writes the preserved
  // output into the developer's REAL ~/.clodex and destroys the dump they are
  // most likely reading — the suite must not clobber the artifact it ships.
  const home = homeIn || path.join(root, 'home');
  const env = {
    ...process.env,
    PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
    CLODEX_HOME: home,
    HOME: path.dirname(home),
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.CLODEX_SEAT;
  if (seat !== undefined) env.CLODEX_SEAT = seat;
  const seatDir = path.join(home, 'test-failures', seatDirOf(seat));
  const lastFile = path.join(root, '.test-digest.last');
  const seedFile = path.join(seatDir, 'seed.txt');
  if (seed !== undefined) {
    fs.mkdirSync(seatDir, { recursive: true });
    fs.writeFileSync(seedFile, seed);
    const past = Date.now() / 1000 - 60;
    fs.utimesSync(seedFile, past, past);
  }
  const spawnOne = () => {
    const before = new Set(seatLogs(seatDir));
    const res = withRetry('runDigest', () => spawnSync(
      '/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
      { encoding: 'utf-8', cwd: cwd || root, timeout: 60000, killSignal: 'SIGKILL', env },
    ));
    const fresh = seatLogs(seatDir).filter((n) => !before.has(n));
    return { res, keep: path.join(seatDir, fresh.length === 1 ? fresh[0] : '<no new log>') };
  };
  const readIf = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null);
  const showOf = (p) => `~${p.slice(path.dirname(home).length)}`;
  try {
    let { res, keep } = spawnOne();
    let firstDigest;
    let firstKeep = null;
    if (then) {
      firstDigest = (res.stderr || '').split('\n').filter((l) => l.trim() !== '').pop();
      firstKeep = keep;
      stubNode(then.tap, then.exit);
      ({ res, keep } = spawnOne());
    }
    const lines = (res.stderr || '').split('\n').filter((l) => l.trim() !== '');
    return {
      tree: path.basename(root),
      lines,
      firstDigest,
      digest: lines[lines.length - 1],
      code: res.status,
      keep,
      shown: showOf(keep),
      firstShown: firstKeep && showOf(firstKeep),
      kept: readIf(keep),
      firstKept: firstKeep && readIf(firstKeep),
      seedKept: readIf(seedFile),
      logs: seatLogs(seatDir),
      last: readIf(lastFile),
    };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function seatDirOf(seat) {
  return seat === undefined ? '@none' : seat;
}

function seatLogs(dir) {
  try { return fs.readdirSync(dir).filter((n) => n.endsWith('.txt')).sort(); } catch { return []; }
}

// The digest carries the run's own wall time, which is elapsed real time and so
// cannot be a literal in a fixture. WALL stands in for it and expands to a
// SHAPE — everything else in the line is still matched byte for byte, anchored
// at both ends. Relaxing these subjects to a substring check instead would give
// up exactly what they exist to pin: a line that lost its counts, its tree
// marker or its failing names would still pass.
const WALL = '<WALL>';
const WALL_RE = '\\d+m \\d{2}s';

function assertDigest(actual, expected, message) {
  const pattern = expected
    .split(WALL)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join(WALL_RE);
  assert.match(String(actual), new RegExp(`^${pattern}$`), message);
}

const PASS_CASE = {
  what: 'pass',
  tap: ['TAP version 13', 'ok 1 - a case', '1..1', '# tests 3', '# pass 3', '# fail 0'].join('\n'),
  exit: 0,
  code: 0,
  digest: (t) => `[${t}] 3/3 green (${WALL})`,
};

const DIGEST_CASES = [
  PASS_CASE,
  {
    what: 'fail',
    tap: ['TAP version 13', 'not ok 1 - a failing case', '1..3',
      '# tests 3', '# pass 2', '# fail 1'].join('\n'),
    exit: 1,
    code: 1,
    digest: (t, k) => `[${t}] 2/3 green, 1 failing (${k}) (${WALL}): a failing case`,
  },
  {
    // No summary at all — the runner died before producing one. The path that
    // carries the LEAST information is the one most likely to be read as noise
    // from the wrong place, so it names its tree too.
    what: 'suite did not run',
    tap: ['node: bad option: --test-reporter=tap'].join('\n'),
    exit: 9,
    code: 9,
    digest: (t, k) => `[${t}] suite did not run (${k}): node: bad option: --test-reporter=tap`,
  },
];

test('digest: every line the digest can emit names the tree it measured', () => {
  for (const c of DIGEST_CASES) {
    const r = runDigest(c);
    // The digest is the LAST stderr line by contract (the exec dispatcher
    // returns only that one). Reducing to it can yield undefined from a script
    // that never ran, which every assertion below would then be about nothing.
    assert.ok(r.lines.length > 0,
      `ENTER: ${c.what}: the script wrote nothing to stderr, so there is no digest to check`);
    assertDigest(r.digest, c.digest(r.tree, r.shown),
      `${c.what}: the whole digest line, tree marker included — a number with no statement of `
      + 'what it measured is the false-green this marker exists to prevent');
    assert.strictEqual(r.code, c.code,
      `${c.what}: the script still exits with node's code; the marker must not change the verdict`);
  }
});

test('nap: the digest line CARRIES the run\'s wall time, on both verdicts', () => {
  // The recording sizes the next caller's nap; this number tells the CURRENT
  // caller what it just paid, which is what makes "10k tests is not the same
  // wait as 1k" checkable rather than folklore. Pinned as its own subject
  // because the whole-line assertions elsewhere match it through a shape and
  // would pass over a duration that had quietly become part of the path.
  for (const c of DIGEST_CASES.filter((x) => x.what !== 'suite did not run')) {
    const r = runDigest(c);
    assert.ok(r.lines.length > 0, `ENTER: ${c.what}: the script wrote nothing, so it did not run`);
    assert.match(r.digest, new RegExp(`\\(${WALL_RE}\\)`),
      `${c.what}: the digest names no wall time; got ${JSON.stringify(r.digest)}`);
  }
});

test('nap: a digest run records its wall time iff it actually measured the suite', () => {
  // BOTH completed arms. A recording written only on green leaves the estimate
  // stale for exactly the branch being re-run most — the red one — and the
  // refusal a queued hand reads would then be sized from whenever the tree last
  // passed.
  //
  // And NOT the third. A sweep that dies before any test runs — a bad node
  // flag, a module-level throw — takes a couple of seconds, and recording that
  // would tell every later refusal from either runner that the suite is a
  // minute long and a 2m nap is enough. That is the retry storm this ticket
  // exists to kill, rebuilt out of a number nobody measured.
  for (const c of DIGEST_CASES) {
    const r = runDigest(c);
    assert.ok(r.lines.length > 0, `ENTER: ${c.what}: the script wrote nothing, so it did not run`);
    if (c.what === 'suite did not run') {
      assert.strictEqual(r.last, null,
        `${c.what}: a run that produced no summary measured nothing and must record nothing; `
        + `got ${JSON.stringify(r.last)}`);
      continue;
    }
    assert.ok(r.last !== null,
      `${c.what}: no .test-digest.last after a completed run — every later refusal then guesses`);
    assert.match(r.last, /^\d+\n?$/,
      `${c.what}: the recording is read by both runners as one decimal line; got ${JSON.stringify(r.last)}`);
    assert.ok(Number(r.last.trim()) > 0,
      `${c.what}: a recorded 0 reads as "nothing recorded" and renders as a ~0 min suite`);
  }
});

test("digest: the tree named is the script's own checkout, not the caller's cwd", () => {
  // The exact shape of the observed bug: caller in one tree, run in another.
  // The marker is only worth anything if it tracks the tree that RAN.
  const caller = mkTmpRoot('clx-t88-CALLER-');
  try {
    const r = runDigest({ ...PASS_CASE, cwd: caller });
    assert.ok(r.lines.length > 0, 'ENTER: the script wrote nothing to stderr');
    assertDigest(r.digest, `[${r.tree}] 3/3 green (${WALL})`);
    assert.ok(!r.digest.includes(path.basename(caller)),
      'the digest must name the tree that ran, never the one that asked — the caller reading its '
      + 'own basename back would confirm exactly the run it cannot distinguish');
  } finally { fs.rmSync(caller, { recursive: true, force: true }); }
});

// ── the failing run's OUTPUT, not just its verdict ──────────────────────────
// The digest reduced `$out` to counts and names and dropped the rest on exit,
// so the assertion text, diff, stack and anything the test printed died with
// the process. Two agents were each blocked on evidence the run had already
// produced. These tests are about what SURVIVES a failing run.

// REAL runner output, captured by running node against a scratch test file,
// for the reason test/test-escapes.test.js gives about its own fixtures: a
// hand-written approximation cannot tell you what node actually emits, and this
// reducer is a parser of node's TAP. Two shapes below were mis-guessed by hand
// and only the real capture settled them — the bare `...` elision node's assert
// puts INSIDE a big diff, and the fact that a nested test's stdout arrives
// UNINDENTED at top level (so `/^# /` does see it).
//
// Captured rather than pasted: pasting 200+ lines of volatile absolute paths and
// durations dates instantly, and regenerating means a wording change in node
// fails these tests rather than silently passing against a frozen copy.
function captureRealTap({ fillers = 0, bigDiff = false, escape = false } = {}) {
  const dir = mkTmpRoot('clx-t363-cap-');
  try {
    const half = Math.floor(fillers / 2);
    const open = [
      "const { test } = require('node:test');",
      "const assert = require('node:assert');",
    ];
    // Each filler is one more `# Subtest:` diagnostic line, which is how the
    // real suite drowns the diagnostics buffer.
    const fill = (from, to) => `for (let i = ${from}; i <= ${to}; i++) test('filler ' + i, () => {});`;
    // The mid-stream marker needs half the fillers before it and half after, so
    // that it lands in the window a middle-drop discards: a marker at the head
    // of the stream survives that drop and would demonstrate nothing about
    // eviction.
    //
    // Two files, because inside one file the place of a print is a race: the
    // child writes `console.log` straight to its stdout, while its test events
    // wait upstream of that stream whenever the parent is slow to read it, so a
    // print overtakes them (measured — with the parent stopped for 300ms the
    // marker of filler 300 came after 29 `# Subtest:` lines). Between files node
    // holds everything the second one prints until the first has reported, in
    // name order, and a print at module load precedes every test of its file.
    const files = {
      'b-tail.test.js': [
        ...open,
        fillers ? "console.log('MID STREAM STDOUT MARKER');" : "console.log('TOP LEVEL STDOUT MARKER');",
        fill(half + 1, fillers),
        escape ? "test('an escaping test', () => { setTimeout(() => { throw new Error('BOOM ESCAPED'); }, 5); });" : '',
        "test('outer suite', async (t) => {",
        "  await t.test('the failing subtest', () => {",
        "    console.log('NESTED STDOUT MARKER');",
        bigDiff
          ? "    const a = {}, b = {}; for (let i = 0; i < 60; i++) { a['k'+i] = i; b['k'+i] = i; } a.zz = 1; b.zz = 2;"
            + '    assert.deepStrictEqual(a, b);'
          : "    assert.deepStrictEqual({ a: 1, b: 2 }, { a: 1, b: 3 });",
        '  });',
        "  await t.test('a passing sibling', () => {});",
        '});',
      ],
    };
    if (fillers) files['a-head.test.js'] = [...open, "console.log('TOP LEVEL STDOUT MARKER');", fill(1, half)];
    for (const [name, src] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), src.join('\n'));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const res = withRetry('the real-TAP capture', () => spawnSync(
      process.execPath, ['--test', '--test-reporter=tap'],
      { cwd: dir, encoding: 'utf-8', timeout: 60000, killSignal: 'SIGKILL', env },
    ));
    return `${res.stdout || ''}${res.stderr || ''}`;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// A failing TAP fixture with the shape node actually emits: a `not ok` row at
// depth, then the YAML block carrying the evidence, and a passing sibling that
// must NOT be what we keep.
const RICH_FAIL_TAP = [
  'TAP version 13',
  '# STDOUT THE TEST PRINTED',
  '# Subtest: outer suite',
  '    # Subtest: the failing subtest',
  '    not ok 1 - the failing subtest',
  '      ---',
  '      duration_ms: 2.14',
  '      failureType: \'testCodeFailure\'',
  '      error: |-',
  '        Expected values to be strictly deep-equal:',
  '        +   b: 2',
  '        -   b: 3',
  '      code: \'ERR_ASSERTION\'',
  '      stack: |-',
  '        TestContext.<anonymous> (/tmp/a.test.js:6:12)',
  '      ...',
  '    # Subtest: a passing sibling',
  '    ok 2 - a passing sibling',
  '      ---',
  '      duration_ms: 0.07',
  '      ...',
  '    1..2',
  // The parent wrapper node emits for a suite whose subtest failed. It rides
  // along in both the names and the dump; keeping it in the fixture is what
  // makes this TAP the shape node actually produces rather than a tidied one.
  'not ok 1 - outer suite',
  '  ---',
  '  error: \'1 subtest failed\'',
  '  ...',
  '1..2',
  '# tests 4',
  '# pass 2',
  '# fail 2',
].join('\n');

const RICH_FAIL_CASE = { what: 'rich fail', tap: RICH_FAIL_TAP, exit: 1 };

const ALT_FAIL_CASE = {
  what: 'alt fail',
  tap: ['TAP version 13', 'not ok 1 - a different failing subtest', '1..1',
    '# tests 1', '# pass 0', '# fail 1'].join('\n'),
  exit: 1,
};

test('keep: a failing run preserves the assertion text, diff and stack it produced', () => {
  const r = runDigest(RICH_FAIL_CASE);
  // ENTER: everything below is about the contents of a file, and a missing file
  // reads as an empty string that no `includes` would match — the whole point of
  // this ticket is that the evidence silently was not there.
  assert.ok(r.kept !== null,
    `ENTER: no file at ${r.keep} after a failing run — the output was discarded, which is the `
    + 'defect this ticket exists to fix');

  // ENTER for the reduction: the file is TRIMMED, and a trimmer that drops the
  // row under test yields a confidently empty dump that every assertion below
  // would be vacuously true of if they were absences. Assert the interesting row
  // survived before asserting anything about what rides with it.
  assert.match(r.kept, /^ *not ok 1 - the failing subtest$/m,
    'the failing subtest\'s own row did not survive the reduction — a reducer that drops the row '
    + 'under test vacuums out every assertion downstream');

  for (const evidence of [
    'Expected values to be strictly deep-equal:',   // the assertion text
    '+   b: 2',                                     // the diff
    'TestContext.<anonymous> (/tmp/a.test.js:6:12)', // the stack
    'STDOUT THE TEST PRINTED',                      // what the test printed
  ]) {
    assert.ok(r.kept.includes(evidence),
      `the preserved file is missing ${JSON.stringify(evidence)} — this is exactly the evidence `
      + 'two agents were blocked on, and keeping the row without it preserves nothing');
  }
});

test('keep: the digest NAMES the preserved file, or nobody can find it', () => {
  const r = runDigest(RICH_FAIL_CASE);
  assert.ok(r.lines.length > 0, 'ENTER: the script wrote nothing to stderr');
  // The WHOLE line. A substring check for the path would also pass on a line
  // that lost the failing NAMES to it — and the names are the half worth more.
  assertDigest(r.digest,
    `[${r.tree}] 2/4 green, 2 failing (${r.shown}) (${WALL}): the failing subtest; outer suite`,
    'the digest must name the file AND keep the failing names — a file nothing points at is '
    + 'as good as discarded, and a path that evicts the names makes the line worse');
  assert.strictEqual(r.code, 1, 'preserving the output must not change the verdict');
});

test('keep: a GREEN run writes nothing at all', () => {
  const r = runDigest(PASS_CASE);
  assertDigest(r.digest, `[${r.tree}] 3/3 green (${WALL})`,
    'the green line must carry its counts and its wall time and nothing else — no path, nothing to point at');
  assert.strictEqual(r.kept, null,
    'a green run wrote a failure dump: the file would then be a LIE the next reader trusts, '
    + 'showing a failure that is not current');
});

const SENTINEL = 'not ok 1 - A FAILURE FROM AN EARLIER RUN\n';

test('keep: a green run leaves the seat\'s earlier failure log in place', () => {
  const r = runDigest({ ...PASS_CASE, seed: SENTINEL });
  assertDigest(r.digest, `[${r.tree}] 3/3 green (${WALL})`,
    'ENTER: the green arm did not run, so nothing below is about a green run');
  assert.strictEqual(r.kept, null, 'the green run wrote a failure log');
  assert.strictEqual(r.seedKept, SENTINEL, 'the green run moved or rewrote the earlier log');
});

test('keep: the red run a green re-measure follows keeps its evidence at the path its digest named', () => {
  const r = runDigest({ ...RICH_FAIL_CASE, then: PASS_CASE });
  assert.ok(r.firstKept !== null, 'ENTER: the first run preserved nothing');
  assert.ok(r.firstShown && (r.firstDigest || '').includes(`(${r.firstShown})`),
    `ENTER: the first digest does not name the first run's log: ${r.firstDigest}`);
  assertDigest(r.digest, `[${r.tree}] 3/3 green (${WALL})`,
    'ENTER: the second run was not green, so this is not the re-measure case');
  assert.match(r.firstKept, /^ *not ok 1 - the failing subtest$/m,
    'the green re-measure destroyed the red run it followed');
  assert.match(r.firstKept, /Expected values to be strictly deep-equal/,
    'the failing ROW survived but the assertion text did not — that is the half worth keeping');
});

test('keep: the green digest names only its own run, never the red it just preserved', () => {
  const r = runDigest({ ...RICH_FAIL_CASE, then: PASS_CASE });
  assertDigest(r.digest, `[${r.tree}] 3/3 green (${WALL})`,
    'the green line gained a path: it points at evidence that is not about this run');
  assert.strictEqual(r.kept, null, 'the green run wrote a failure log');
});

test('keep: two seats\' failing runs each keep their own log, at the path each digest names', () => {
  const home = mkTmpRoot('clx-t2797-home-');
  try {
    const a = runDigest({ ...RICH_FAIL_CASE, home, seat: 'seat-a' });
    const b = runDigest({ ...ALT_FAIL_CASE, home, seat: 'seat-b' });
    assert.ok(a.digest.includes(`(${a.shown})`) && b.digest.includes(`(${b.shown})`),
      `ENTER: a digest does not name its run's log: ${a.digest} / ${b.digest}`);
    assert.match(a.keep, /\/test-failures\/seat-a\/\d{8}T\d{6}Z-\d+\.txt$/);
    const aNow = fs.readFileSync(a.keep, 'utf-8');
    assert.match(aNow, /^ *not ok 1 - the failing subtest$/m, 'seat A\'s log lost its own failure');
    assert.ok(!aNow.includes('a different failing subtest'), 'seat B\'s run replaced seat A\'s log');
    assert.match(aNow, /^# seat: {2}seat-a$/m);
    assert.match(fs.readFileSync(b.keep, 'utf-8'), /not ok 1 - a different failing subtest/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('keep: a green run by seat B leaves seat A\'s log in place', () => {
  const home = mkTmpRoot('clx-t2797-home-');
  try {
    const a = runDigest({ ...RICH_FAIL_CASE, home, seat: 'seat-a' });
    assert.ok(a.kept !== null, 'ENTER: seat A preserved nothing');
    const b = runDigest({ ...PASS_CASE, home, seat: 'seat-b' });
    assertDigest(b.digest, `[${b.tree}] 3/3 green (${WALL})`, 'ENTER: seat B was not green');
    assert.strictEqual(fs.existsSync(a.keep) ? fs.readFileSync(a.keep, 'utf-8') : null, a.kept,
      'seat B\'s green run moved or rewrote seat A\'s log');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

for (const seat of ['../escape', '..', '.', 'a/b', 'x'.repeat(65), 'sp ace']) {
  test(`keep: an unsafe seat name ${JSON.stringify(seat.slice(0, 12))} lands in the @none folder`, () => {
    const home = mkTmpRoot('clx-t2797-home-');
    try {
      const r = runDigest({ ...RICH_FAIL_CASE, home, seat });
      assert.match(r.digest, /test-failures\/@none\/\d{8}T\d{6}Z-\d+\.txt\)/, r.digest);
      assert.deepStrictEqual(fs.readdirSync(home), ['test-failures'], 'a file landed outside test-failures');
      assert.deepStrictEqual(fs.readdirSync(path.join(home, 'test-failures')), ['@none']);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
}

test('keep: a failing run prunes its own seat folder to the newest 5, keeping the file it wrote', () => {
  const home = mkTmpRoot('clx-t2797-home-');
  try {
    const fails = path.join(home, 'test-failures');
    const future = Date.now() / 1000 + 3600;
    for (const s of ['seat-a', 'seat-b']) {
      fs.mkdirSync(path.join(fails, s), { recursive: true });
      for (let i = 0; i < 6; i += 1) {
        const p = path.join(fails, s, `old-${i}.txt`);
        fs.writeFileSync(p, `old ${i}\n`);
        fs.utimesSync(p, future + i, future + i);
      }
    }
    fs.writeFileSync(path.join(fails, 'seat-a', 'notes.md'), 'not a log\n');
    const r = runDigest({ ...RICH_FAIL_CASE, home, seat: 'seat-a' });
    assert.ok(r.kept !== null, `ENTER: nothing preserved: ${r.digest}`);
    assert.deepStrictEqual(fs.readdirSync(path.join(fails, 'seat-a')).sort(),
      [path.basename(r.keep), 'notes.md', 'old-2.txt', 'old-3.txt', 'old-4.txt', 'old-5.txt'].sort(),
      'seat A\'s folder is not its newest four plus the file just written, older by mtime than all of them');
    assert.strictEqual(fs.readdirSync(path.join(fails, 'seat-b')).length, 6, 'the prune reached another seat\'s folder');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('keep: a failing run writes its own file and leaves the seat\'s earlier one', () => {
  const r = runDigest({ ...RICH_FAIL_CASE, seed: SENTINEL });
  assert.ok(r.kept !== null, 'ENTER: the failing run preserved nothing, so there is nothing to judge');
  assert.match(r.kept, /^ *not ok 1 - the failing subtest$/m, 'the current failure is not in its file');
  assert.ok(!r.kept.includes('A FAILURE FROM AN EARLIER RUN'), 'the earlier log leaked into this run\'s file');
  assert.strictEqual(r.seedKept, SENTINEL, 'the failing run rewrote the earlier log');
  assert.deepStrictEqual(r.logs, [path.basename(r.keep), 'seed.txt'].sort(), 'a staging file was left behind');
});

test('keep: a lock refusal leaves the older dump untouched', () => {
  // CONTROL for the green clear in the other direction: a refusal MEASURED
  // NOTHING, so it has no standing to destroy the last real failure. Only a
  // verdict may invalidate the dump.
  const r = runDigest({ ...PASS_CASE, seed: SENTINEL, holdLock: true });
  assert.match(r.digest || '', /not starting a second/,
    'ENTER: the run was not refused, so this is not exercising the refusal arm at all');
  assert.strictEqual(r.seedKept, SENTINEL,
    'a refused run changed the dump: it ran no tests, so anything it does to the file replaces '
    + 'real evidence with none');
  assert.deepStrictEqual(r.logs, ['seed.txt'], 'a refused run wrote a log');
});

test('keep: the dump lands outside the measured tree, even when that is a worktree', () => {
  // Not in the user's repo: the measured tree may be a worktree that gets
  // REMOVED (with the evidence in it), and their checkout is not ours to dirty.
  const { base, root, wt } = mkRepo();
  const home = path.join(base, 'h');
  const env = { ...stubNode(base, { tap: RICH_FAIL_TAP, exit: 1 }), CLODEX_HOME: home, HOME: base };
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: wt }), env);
    const logs = seatLogs(path.join(home, 'test-failures', '@none'));
    const keep = path.join(home, 'test-failures', '@none', logs.length === 1 ? logs[0] : '<no log>');
    assert.ok(fs.existsSync(keep),
      'ENTER: nothing was preserved when measuring a worktree, so the assertions below are vacuous');
    assertDigest(r.digest,
      `[${path.basename(wt)}] 2/4 green, 2 failing (~${keep.slice(base.length)}) (${WALL}): the failing subtest; outer suite`);
    const kept = fs.readFileSync(keep, 'utf-8');
    assert.match(kept, /^ *not ok 1 - the failing subtest$/m,
      'ENTER: the failing row did not survive, so the header check below proves nothing');
    // The dump must say WHICH tree produced it: one fixed path shared by every
    // tree on the box means a reader can otherwise attribute a worktree's
    // failure to the root, which is the same class of error as an unmarked
    // digest line.
    assert.ok(kept.includes(wt),
      'the preserved file does not name the tree it came from — with one file per box, a dump '
      + 'that cannot be attributed is a dump that can be misread as another tree\'s');
    for (const stray of [root, wt]) {
      assert.ok(!fs.existsSync(path.join(stray, 'test-failures')),
        `the dump was written into ${stray} — artifacts must not land in a checkout, which may be `
        + 'removed with the evidence still in it');
    }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('keep: an unwritable destination costs the dump, never the digest', () => {
  // The digest line is the thing the caller actually receives. If preserving the
  // output can break it, this change made the harness worse than the defect.
  // A regular FILE where the directory must go is the cheapest real mkdir -p
  // failure, and needs no permission games that a root-run suite would skip.
  const root = mkTmpRoot('clx-t363-');
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'test-digest.sh'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'node'),
      `#!/bin/sh\ncat <<'CLX_TAP'\n${RICH_FAIL_TAP}\nCLX_TAP\nexit 1\n`, { mode: 0o755 });
    const home = path.join(root, 'home');
    fs.writeFileSync(home, 'not a directory');
    const env = {
      ...process.env,
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
      CLODEX_HOME: home,
    };
    delete env.NODE_TEST_CONTEXT;
    const res = withRetry('unwritable-destination run', () => spawnSync(
      '/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
      { encoding: 'utf-8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env },
    ));
    const lines = (res.stderr || '').split('\n').filter((l) => l.trim() !== '');
    assert.ok(lines.length > 0, 'ENTER: the script wrote no stderr at all');
    assertDigest(lines[lines.length - 1],
      `[${path.basename(root)}] 2/4 green, 2 failing (${WALL}): the failing subtest; outer suite`,
      'when the dump cannot be written the digest must be exactly the old line — and must NOT '
      + 'name a file that is not there, which sends the reader looking for evidence that does '
      + 'not exist');
    assert.strictEqual(res.status, 1, 'and the verdict still stands');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('keep: TAP the trimmer does not recognise falls back to raw, never to empty', () => {
  // A parser that matches nothing must not produce a confidently EMPTY file:
  // that reads as "the runner said nothing", which is the false-negative this
  // whole ticket is about, dressed up as a fix.
  const r = runDigest({
    what: 'unparseable',
    tap: ['TAP version 13', 'something the reducer does not match',
      '# tests 3', '# pass 2', '# fail 1'].join('\n'),
    exit: 1,
  });
  assert.ok(r.kept !== null, 'ENTER: nothing was preserved at all');
  assert.ok(r.kept.includes('something the reducer does not match'),
    'the reduction matched nothing and kept nothing — an empty dump is indistinguishable from a '
    + 'run that produced no output, and hides that the TAP grammar moved');
});

// Runs the SHIPPED script over arbitrary TAP and returns the preserved file.
// Separate from runDigest so a fixture can be built from a real capture.
function keepFor(tap, exit = 1) {
  const root = mkTmpRoot('clx-t363-');
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'test-digest.sh'));
    fs.mkdirSync(path.join(root, 'bin'));
    // The TAP goes through a FILE, not a heredoc: a capture containing the
    // heredoc terminator or a `$` would otherwise be mangled by the stub.
    fs.writeFileSync(path.join(root, 'tap.txt'), tap);
    fs.writeFileSync(path.join(root, 'bin', 'node'),
      `#!/bin/sh\ncat ${path.join(root, 'tap.txt')}\nexit ${exit}\n`, { mode: 0o755 });
    const home = path.join(root, 'home');
    const env = {
      ...process.env,
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
      CLODEX_HOME: home,
    };
    delete env.NODE_TEST_CONTEXT;
    withRetry('keepFor', () => spawnSync(
      '/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
      { encoding: 'utf-8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env },
    ));
    const logs = seatLogs(path.join(home, 'test-failures', '@none'));
    const keep = path.join(home, 'test-failures', '@none', logs.length === 1 ? logs[0] : '<no log>');
    return fs.existsSync(keep) ? fs.readFileSync(keep, 'utf-8') : null;
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('keep: at real suite scale the diagnostics are stdout, not a wall of test names', () => {
  // THE FIXTURE MUST BE BIG, and that is the whole subject. The reducer caps the
  // diagnostics buffer; node emits one `# Subtest:` per test, so on the real
  // ~5300-test suite those names alone are an order of magnitude over the cap
  // and evict the stdout this section advertises. A small fixture certifies the
  // claim while measuring nothing — the failure mode is the cap never binding.
  const FILLERS = 600;
  const tap = captureRealTap({ fillers: FILLERS, escape: true });
  const subtestLines = tap.split('\n').filter((l) => /^# Subtest: /.test(l)).length;
  assert.ok(subtestLines > 400,
    `ENTER: the capture has only ${subtestLines} '# Subtest:' lines, which is under the script's `
    + 'diagnostics cap — this fixture is too small to exercise the eviction it is about');

  const kept = keepFor(tap);
  assert.ok(kept !== null, 'ENTER: nothing was preserved');
  const diag = kept.slice(kept.indexOf('## top-level diagnostics'));
  assert.ok(diag.length > 0, 'ENTER: there is no diagnostics section to judge');

  // The marker printed between the two halves of the fillers, i.e. the window a
  // middle-drop discards. A head-of-stream marker survives that drop and would certify the
  // stdout claim without measuring it.
  // ENTER, and the position is the point: the marker must sit AFTER a large
  // number of `# Subtest:` lines, i.e. inside the window the middle-drop
  // discards. At the head of the stream it would survive that drop, and satisfy
  // a mere presence check while measuring nothing about eviction.
  const tapLines = tap.split('\n');
  const mid = tapLines.indexOf('# MID STREAM STDOUT MARKER');
  assert.ok(mid > 0, 'ENTER: the mid-stream marker is not in the capture at all');
  const before = tapLines.slice(0, mid).filter((l) => /^# Subtest: /.test(l)).length;
  assert.ok(before > 200 && before < FILLERS - 200,
    `ENTER: the marker sits after only ${before} of ${FILLERS} '# Subtest:' lines, so it is near `
    + 'an end of the stream that the middle-drop KEEPS — it would survive whether or not the '
    + 'eviction is fixed');
  assert.ok(diag.includes('MID STREAM STDOUT MARKER'),
    'test stdout from the middle of the run was evicted from the diagnostics section at scale — '
    + 'the section header promises stdout and this is the case where it stops delivering it');
  assert.ok(diag.includes('TOP LEVEL STDOUT MARKER'),
    'stdout printed at module load was evicted too');
  // The finding that makes dropping `# Subtest:` SAFE: a nested test's stdout
  // arrives unindented at top level, so the `/^# /` rule still collects it. If
  // node ever indents it, it becomes invisible to that rule and skipping
  // `# Subtest:` would start costing real output.
  assert.ok(diag.includes('NESTED STDOUT MARKER'),
    'a nested test\'s stdout no longer reaches the diagnostics section — it arrives unindented '
    + 'today, which is what makes skipping `# Subtest:` safe; indented, `/^# /` cannot see it');
  assert.match(diag, /# Error: .*asynchronous activity after the test ended/,
    'the escape diagnostic did not survive: that line is the one test/test-escapes.test.js exists '
    + 'to catch, and losing it hides a suite that went green while broken');
  assert.ok(!/^# Subtest: /m.test(diag),
    'per-test `# Subtest:` names are still in the diagnostics buffer — they are already in the '
    + 'failure rows above and at scale they are what starves this section');
  // And the summary tail, at the far end of the same buffer.
  assert.match(diag, /^# fail \d+$/m, 'the summary tail must survive alongside the stdout');
});

test('keep: a bare `...` inside a big diff does not truncate the block early', () => {
  // Node's assert elides the middle of a large deep-equal diff with a bare
  // `...`, indented DEEPER than the YAML block it sits inside. An unanchored
  // terminator ends the block there and drops the rest of the diff, `code:` and
  // the whole `stack:` — on exactly the big-diff failures worth preserving.
  const tap = captureRealTap({ bigDiff: true });
  // AN ELISION IS A `...` WITH NO MATCHING `---`, and the distinction is the
  // whole guard. Every YAML block ends with an indented `...`, so counting
  // indented dots alone is satisfied by any failing TAP, elision or not — it
  // would keep this subject green while node quietly stopped eliding, at which
  // point the assertions below pass against the unanchored terminator too and
  // certify a fix nothing exercises.
  const lines = tap.split('\n');
  const dots = lines.filter((l) => /^[ \t]*\.\.\.[ \t]*$/.test(l));
  const opens = lines.filter((l) => /^[ \t]*---[ \t]*$/.test(l));
  assert.ok(dots.length > opens.length,
    `ENTER: ${dots.length} \`...\` lines against ${opens.length} \`---\` openers, so every one of `
    + 'them is an ordinary block terminator and this capture contains no elision at all — it '
    + 'cannot exercise the early termination it is about, and node may have changed how it '
    + 'elides large deep-equal diffs');

  const kept = keepFor(tap);
  assert.ok(kept !== null, 'ENTER: nothing was preserved');
  assert.match(kept, /^ *not ok 1 - the failing subtest$/m,
    'ENTER: the failing row itself is missing, so everything below is about nothing');
  for (const tail of ['zz: 1', "code: 'ERR_ASSERTION'", 'stack: |-']) {
    assert.ok(kept.includes(tail),
      `the block was cut short before ${JSON.stringify(tail)} — an elision inside the diff ended `
      + 'it early, which silently discards the evidence on the biggest failures');
  }
});

test('keep: the digest shows the home-relative path a reader can actually type', () => {
  // The only form a user ever sees, and no other subject reaches it: every other
  // fixture puts CLODEX_HOME outside $HOME, so the tilde branch never runs.
  const root = mkTmpRoot('clx-t363-');
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'test-digest.sh'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'node'),
      `#!/bin/sh\ncat <<'CLX_TAP'\n${RICH_FAIL_TAP}\nCLX_TAP\nexit 1\n`, { mode: 0o755 });
    const home = path.join(root, 'fakehome');
    fs.mkdirSync(home);
    const env = {
      ...process.env,
      PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
      HOME: home,
      CLODEX_HOME: path.join(home, '.clodex'),
    };
    delete env.NODE_TEST_CONTEXT;
    const res = withRetry('run-dir teardown run', () => spawnSync(
      '/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
      { encoding: 'utf-8', cwd: root, timeout: 60000, killSignal: 'SIGKILL', env },
    ));
    const lines = (res.stderr || '').split('\n').filter((l) => l.trim() !== '');
    assert.ok(lines.length > 0, 'ENTER: the script wrote nothing to stderr');
    const logs = seatLogs(path.join(home, '.clodex', 'test-failures', '@none'));
    assert.strictEqual(logs.length, 1, `ENTER: one log expected, got ${logs.join(', ')}`);
    assertDigest(lines[lines.length - 1],
      `[${path.basename(root)}] 2/4 green, 2 failing (~/.clodex/test-failures/@none/${logs[0]}) (${WALL}): `
      + 'the failing subtest; outer suite',
      'under $HOME the digest must abbreviate to ~ — it is the only form users see, and the raw '
      + 'form spends ~20 more chars of a 180-char line that the failing names are competing for');
    assert.ok(fs.existsSync(path.join(home, '.clodex', 'test-failures', '@none', logs[0])),
      'and the abbreviated path must be where the file actually is, not a cosmetic string');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('keep: the preserved path lives outside the run dir that teardown deletes', () => {
  // clodex-paths.js's header is the authority: ~/.clodex/run/<name>/ is rm -rf'd
  // on EVERY exit path, and putting data that must outlive a restart there is
  // the recurring bug it documents. This dump is read by an agent after the run
  // that produced it — quite possibly after that agent's session ended.
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = /keep_dir=(\S+)/.exec(src);
  assert.ok(m, 'ENTER: the script no longer sets keep_dir, so this test measures nothing');
  assert.ok(!/\/run\//.test(m[1]),
    `the dump is written under ${m[1]}, inside the per-agent run dir that is rm -rf'd on every `
    + 'exit path — the evidence would be gone before it is read');
  assert.match(m[1], /CLODEX_HOME/,
    'the destination must honour CLODEX_HOME like clodex-paths.js does, or the suite cannot '
    + 'redirect it and every failing test run clobbers the developer\'s own dump');
});

test('digest: a digest path cannot be added without the tree marker', () => {
  // The three cases above pin today's three lines. This pins the PROPERTY, so a
  // fourth digest path added later cannot ship unmarked with the suite green.
  // Scoped to below the runner invocation on purpose: the two printfs above it
  // (the lock refusal, the not-a-worktree refusal) both report that NOTHING was
  // measured, so a tree marker on them would name a tree no suite ran in.
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const from = src.indexOf('out=$(node --test');
  assert.ok(from > 0,
    'the digest section is extracted by anchor and that anchor has moved');
  const emits = src.slice(from).split('\n').filter((l) => /printf/.test(l) && /1>&2/.test(l));
  assert.ok(emits.length >= 3,
    `ENTER: found ${emits.length} digest emit lines, expected at least the pass, fail and `
    + 'did-not-run paths — the filter is no longer matching what it names');
  for (const line of emits) {
    assert.ok(/\[\$tree\]|\[%s\]/.test(line),
      `a digest line that does not name its tree: ${line.trim()}`);
  }
});

// ── the tree the digest was ASKED to measure ────────────────────────────────
// The tree became a parameter because the `cd` above made it unaskable: every
// seat's exec resolves ${TEAM_ROOT} to the shared checkout, so a worktree hand
// self-verifying its branch measured master and got a real, current, green
// number for code that was never run.
//
// The fixture has to be a REAL git repo with a REAL worktree, because the
// authorization is `git worktree list` — a fake directory tree would let a test
// pass against an allowlist that never ran.
function mkRepo() {
  const base = fs.realpathSync(mkTmpRoot('w-'));
  const root = path.join(base, 'root');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'test-digest.sh'));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  execFileSync('git', ['init', '-q', '-b', 'main', root], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-qm', 'x');
  const wt = path.join(base, 'wt');
  git('worktree', 'add', '-q', '-b', 'feature', wt);
  return { base, root, wt };
}

// A stub `node` standing in for the suite, as above. With `release` the
// measurement lasts until that file exists, which the serialization test needs.
function stubNode(dir, { tap, exit, release = null }) {
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'node'),
    `#!/bin/sh\n${release ? holdFor(dir, release) : ':'}\ncat <<'CLX_TAP'\n${tap}\nCLX_TAP\nexit ${exit}\n`,
    { mode: 0o755 });
  return { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` };
}

const GREEN_TAP = ['TAP version 13', 'ok 1 - a case', '1..1',
  '# tests 3', '# pass 3', '# fail 0'].join('\n');

function runWithPayload(root, payload, env, opts = {}) {
  const res = withRetry('runWithPayload', () => spawnSync(
    '/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')], {
      encoding: 'utf-8', cwd: opts.cwd || root, timeout: 60000, killSignal: 'SIGKILL', env, input: payload,
    },
  ));
  const lines = (res.stderr || '').split('\n').filter((l) => l.trim() !== '');
  return { lines, digest: lines[lines.length - 1], code: res.status };
}

test('tree: a `tree` payload measures THAT worktree, and the digest names it', () => {
  const { base, root, wt } = mkRepo();
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: wt }), env);
    assert.ok(r.lines.length > 0,
      'ENTER: the script wrote nothing to stderr, so there is no digest to check');
    // The WHOLE line: a substring check for the worktree basename would also
    // match a spawn error naming the fixture path, i.e. pass in the case where
    // nothing was measured at all.
    assertDigest(r.digest, `[${path.basename(wt)}] 3/3 green (${WALL})`,
      'the digest must name the requested worktree — naming the root here is the original bug, '
      + 'and it is indistinguishable from a real pass');
    assert.strictEqual(r.code, 0);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('tree: no `tree` field still measures the team root, unchanged', () => {
  // The lead's usage. A parameter that silently changed the default would break
  // every existing caller while looking like it worked.
  const { base, root } = mkRepo();
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, '{}', env);
    assert.ok(r.lines.length > 0, 'ENTER: the script wrote nothing to stderr');
    assertDigest(r.digest, `[${path.basename(root)}] 3/3 green (${WALL})`);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('tree: a path that is not a worktree of this repo is REFUSED, never fallen back', () => {
  // The whole point of the allowlist. A silent fallback to the root rebuilds
  // this ticket's bug exactly: the caller asked about its branch and would read
  // master's green as its own. So the refusal must be loud AND must not measure.
  const { base, root } = mkRepo();
  const outsider = mkTmpRoot('clx-t358-OUTSIDER-');
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: outsider }), env);
    assert.ok(r.lines.length > 0, 'ENTER: the script wrote nothing to stderr');
    assert.notStrictEqual(r.code, 0, 'a refused tree must fail, not return a green');
    assert.match(r.digest, /refused, nothing measured: not a worktree of this repo/);
    assert.ok(!/green/.test(r.digest),
      'the refusal must not carry a suite result: a number here would be about the root, which is '
      + 'the silent fallback this exists to prevent');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outsider, { recursive: true, force: true });
  }
});

test('tree: a nonexistent path is refused the same way, not resolved to the root', () => {
  const { base, root } = mkRepo();
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: '/no/such/tree/anywhere' }), env);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.digest, /refused, nothing measured/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// THE INVARIANT THE PARAMETER MUST NOT BREAK. The measured tree moved; the lock
// must not have followed it. If it did, each worktree gets its own mutex, which
// excludes nothing — two suites reach the port-binding tests together and
// deadlock at 0% CPU, indistinguishable from a slow suite.
test('tree: two runs naming DIFFERENT trees still serialize on the root lock', async () => {
  const { base, root, wt } = mkRepo();
  // The first run holds inside the suite, i.e. while holding the lock, until the
  // release file. The second does not hold, so its elapsed time is the lock wait
  // alone.
  const release = path.join(base, 'release');
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0, release });
  quickPolls(base);
  const lock = path.join(root, '.test-digest.lock');
  try {
    const first = spawn('/bin/sh', [path.join(root, 'scripts', 'test-digest.sh')],
      { cwd: root, env, stdio: ['pipe', 'ignore', 'ignore'] });
    first.stdin.end(JSON.stringify({ tree: wt }));   // measures the WORKTREE
    assert.ok(await holding(release), 'ENTER: the first run reached its hold');
    assert.ok(fs.existsSync(lock),
      'ENTER: the worktree run must hold the ROOT checkout\'s lock — if this dir does not exist the '
      + 'lock followed the measured tree, which is the failure under test');

    const t0 = Date.now();
    // The second measures the ROOT: a different tree, and it must still wait.
    spawn('/bin/sh', ['-c', '/bin/sleep 1.7; : > "$0"', release], { stdio: 'ignore' });
    const second = runWithPayload(root, '{}', { ...env, CLX_NO_HOLD: '1' });
    const waited = Date.now() - t0;
    assert.strictEqual(second.code, 0, 'the second run eventually succeeds');
    assert.ok(waited > 1500,
      `the second run returned after ${waited}ms — naming a different tree must NOT buy it a `
      + 'separate mutex, or both suites reach the port-binding tests together and deadlock');
    first.kill('SIGKILL');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('tree: the lock is the ROOT\'s even when a worktree is measured', () => {
  // Stated as a property of the shipped text as well as the behaviour above: the
  // lock path must be anchored to $root, and absolutely — a relative path would
  // resolve against the measured tree once the script cds, so the EXIT trap
  // would delete nothing and leave the real lock held forever.
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  assert.match(src, /LOCK="\$root\/\.test-digest\.lock"/,
    'the lock is pinned to the script\'s own checkout, not to the measured tree');
  const lockAt = src.indexOf('LOCK="$root/.test-digest.lock"');
  const cdAt = src.indexOf('cd "$measure"');
  assert.ok(lockAt > 0 && cdAt > 0,
    'ENTER: both the lock assignment and the measurement cd must be present, or the ordering '
    + 'assertion below is comparing against something that is not there');
  assert.ok(lockAt < cdAt,
    'the lock must be ACQUIRED before the cd to the measured tree: acquiring afterwards would '
    + 'resolve a relative reclaim against the worktree');
});

// ── the def that carries the parameter ──────────────────────────────────────
// The SHIPPED def, not a copy (same discipline as clodex-monitor.test.js): a
// copy is correct the day it is made and stale after, while the artifact that
// actually gates live payloads drifts away.
const EXEC_DEF_PATH = path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-run-tests.json');

test('def: these tests read the SHIPPED run-tests def, not a copy of it', () => {
  const rel = path.relative(path.join(__dirname, '..'), EXEC_DEF_PATH);
  assert.strictEqual(rel, path.join('resources', 'library', 'exec', 'clodex-run-tests.json'),
    'the def under test IS the seeded artifact — no copy, under any name, can satisfy this');
  // Path identity alone is satisfied by a path that does not exist, which is
  // how this def lived for its whole life: live-only in the operator's library,
  // with nothing in the repo to review or seed from. Existence is the half that
  // catches that.
  assert.ok(fs.existsSync(EXEC_DEF_PATH),
    'the def must EXIST in the repo: a live-only def is unreviewable and unseedable, and a fresh '
    + 'install would grant a command with no definition behind it');
});

test('def: the schema admits `tree` and still admits the empty payload', () => {
  const { parseAndValidate, validateExecDef } = require('../exec-schema');
  const def = JSON.parse(fs.readFileSync(EXEC_DEF_PATH, 'utf-8'));
  assert.deepStrictEqual(validateExecDef(def, 'clodex-run-tests'), { ok: true },
    'ENTER: a def the dispatcher would refuse makes every payload assertion below meaningless');
  assert.strictEqual(parseAndValidate(def, '{}').ok, true,
    'the lead calls this with {} and that must keep working');
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ tree: '/some/worktree' })).ok, true);
  // additionalProperties:false is what turns a typo into a loud bounce instead
  // of a silent measurement of the wrong tree — the bug this ticket is about.
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ treee: '/some/worktree' })).ok, false,
    'a misspelled field must be REFUSED, not ignored into a root measurement');
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ tree: 7 })).ok, false);
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ scope: 'own' })).ok, true,
    'the scoped run is what a working hand calls; a def that refuses it sends the hand to the full suite');
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ scope: 'full' })).ok, true);
  assert.strictEqual(parseAndValidate(def, JSON.stringify({ scope: 'half' })).ok, false,
    'an unknown scope must bounce at the dispatcher, not reach the bin as a silent full run');
  assert.deepStrictEqual([
    { files: ['test/a.test.js'] },
    { files: [] },
    { files: Array.from({ length: 21 }, (_, i) => `test/${i}.test.js`) },
    { files: [7] },
    { files: ['x'.repeat(301)] },
    { files: 'test/a.test.js' },
  ].map((p) => parseAndValidate(def, JSON.stringify(p)).ok), [true, false, false, false, false, false]);
});

test('def: the description states which tree the grant measures', () => {
  // A hand reads this line in its prompt before deciding whether to trust the
  // number. A grant that does not say what it measured is how a green about
  // master got read as a green about a branch.
  const def = JSON.parse(fs.readFileSync(EXEC_DEF_PATH, 'utf-8'));
  assert.strictEqual(typeof def.description, 'string');
  assert.match(def.description, /TEAM ROOT/,
    'the default must be stated: with no `tree` this measures the root, not the caller\'s worktree');
  assert.match(def.description, /tree/,
    'and the parameter must be named, or the reader cannot act on the warning');
});

// PRESENCE vs VALUE. `{"tree":""}` is the shape a caller produces by templating
// an unset variable (`{"tree":"$WT"}`), and it is the ticket's own bug wearing
// the fix: the extraction regex matches an empty value, so keying the branch off
// a non-empty VALUE falls through to the root and hands a caller who explicitly
// asked about a worktree a green number about master.
test('tree: an EMPTY `tree` is refused, not silently measured as the root', () => {
  const { base, root } = mkRepo();
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: '' }), env);
    assert.ok(r.lines.length > 0, 'ENTER: the script wrote nothing to stderr');
    assert.notStrictEqual(r.code, 0,
      'an empty tree must fail: exit 0 here is the silent fallback this ticket exists to kill');
    assert.match(r.digest, /refused, nothing measured/,
      'asking for a tree and getting a root measurement back is indistinguishable from a real pass');
    assert.ok(!/green/.test(r.digest),
      'and it must carry no suite number at all — a number here would be about the root');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('tree: a whitespace-only `tree` is refused too', () => {
  // Same class, and the one a shell templating `"$WT "` produces. cd " " fails,
  // so it cannot reach the allowlist — but it must refuse, not fall back.
  const { base, root } = mkRepo();
  const env = stubNode(base, { tap: GREEN_TAP, exit: 0 });
  try {
    const r = runWithPayload(root, JSON.stringify({ tree: '   ' }), env);
    assert.notStrictEqual(r.code, 0);
    assert.match(r.digest, /refused, nothing measured/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('def: the schema refuses an empty `tree` before the script ever runs', () => {
  // Belt to the script's braces: the dispatcher bounces this loudly so the
  // script is never spawned. It cannot be the ONLY guard, because until the app
  // restarts the live def is the old one and only the script is in play.
  const def = JSON.parse(fs.readFileSync(EXEC_DEF_PATH, 'utf-8'));
  const { parseAndValidate } = require('../exec-schema');
  const r = parseAndValidate(def, JSON.stringify({ tree: '' }));
  assert.strictEqual(r.ok, false, 'an empty tree must not validate');
  assert.match(r.error, /minLength/,
    'and the bounce must name the reason, or the caller retries the same empty value');
});

// ── the harness's own failure, told apart from the script's ─────────────────
// The guard tests above all reduce to "the script wrote nothing to stderr". A
// spawn the harness KILLED produces exactly that shape while saying nothing
// about the script, so without the classifier below every one of them can
// accuse the code under test of a fault that is the fixture's. That is not
// hypothetical: it cost a rework round on t396.

test('harness: a spawn killed at its cap is classified as a harness failure', () => {
  // The real thing, not a hand-made object: `spawnSync` populating `error` on a
  // timeout is the vendor behaviour the classifier is built on, and a mocked
  // result would pin the mock instead. Cheap because the cap is 200ms.
  const res = spawnSync('/bin/sh', ['-c', 'sleep 10'], { encoding: 'utf-8', timeout: 200, killSignal: 'SIGKILL' });
  assert.strictEqual(res.stderr, '',
    'ENTER: a timed-out spawn must present as EMPTY stderr, which is the whole reason it is '
    + 'indistinguishable from a silent script — if node started reporting here, this guard is moot');
  assert.strictEqual(spawnFailure(res), 'ETIMEDOUT',
    'a spawn killed at its cap must be NAMED, not laundered into "the script wrote nothing"');
});

test('harness: a script that ran and answered is NOT a harness failure', () => {
  // The other side of the classifier, and the one that keeps it from swallowing
  // real failures: a script that exits NONZERO with a message has answered, so
  // it must pass straight through to the assertions rather than being retried.
  const res = spawnSync('/bin/sh', ['-c', 'echo refused 1>&2; exit 1'],
    { encoding: 'utf-8', timeout: 60000, killSignal: 'SIGKILL' });
  assert.strictEqual(res.status, 1, 'ENTER: the fixture must have produced a real nonzero exit');
  assert.strictEqual(spawnFailure(res), null,
    'a real answer — even a failing one — must never be treated as a harness fault, or a genuinely '
    + 'broken lock would be retried into silence');
});

test('harness: withRetry retries ONLY a no-answer spawn, and returns a real answer once', () => {
  // The property that makes the retry safe to have at all. A wrong answer must
  // be delivered on the FIRST attempt: retrying one would re-run a genuinely
  // broken lock until it happened to look fine, which is the blind spot the
  // ticket forbids.
  let calls = 0;
  const answered = withRetry('fixture', () => {
    calls += 1;
    return spawnSync('/bin/sh', ['-c', 'echo nope 1>&2; exit 3'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' });
  });
  assert.strictEqual(calls, 1, 'a script that answered must be run ONCE, never retried');
  assert.strictEqual(answered.status, 3, 'and its real verdict must survive the wrapper');

  // A no-answer spawn that recovers: retried, and the second answer is used.
  let n = 0;
  const recovered = withRetry('fixture', () => {
    n += 1;
    return n === 1
      ? spawnSync('/bin/sh', ['-c', 'sleep 10'], { encoding: 'utf-8', timeout: 200, killSignal: 'SIGKILL' })
      : spawnSync('/bin/sh', ['-c', 'echo ok 1>&2; exit 0'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' });
  });
  assert.strictEqual(n, 2, 'a spawn that returned no answer must be retried exactly once');
  assert.strictEqual(recovered.status, 0, 'and the answer that did arrive is the one used');
});

test('harness: two no-answer spawns FAIL, naming the harness — never a pass or a skip', () => {
  // THE CONSTRAINT THAT MATTERS. A genuine deadlock — the 0% CPU wedge these
  // tests exist to catch — times out on both attempts, so it must still go RED.
  // A fixture made robust by converting an inconclusive run into a pass or a
  // skip would cost a wedged box, which is far worse than the flake it fixes.
  assert.throws(
    () => withRetry('fixture', () => spawnSync('/bin/sh', ['-c', 'sleep 10'],
      { encoding: 'utf-8', timeout: 200, killSignal: 'SIGKILL' })),
    (err) => {
      assert.match(err.message, /never got an answer/,
        'the failure must say the harness got no answer');
      assert.match(err.message, /HARNESS failing, not the digest script/,
        'and it must point at the harness, or the reader diffs a script that is not at fault');
      assert.match(err.message, /Do not raise the timeout/,
        'and it must head off the retime, which is the wrong lesson this whole ticket is about');
      return true;
    },
  );
});
