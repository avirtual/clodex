# scripts/run-tests.js

## LAST

`.test-digest.last` holds the last COMPLETED sweep's wall time as one decimal
line of milliseconds, and `scripts/test-digest.sh` reads and writes the same
file in the same format — the two entry points share one mutex, so they share
one answer to how long a run here takes. Derived from `LOCK`, not from `ROOT`,
so the `CLODEX_TEST_LOCK_DIR` override moves both together.

Absent, zero or unparsable all mean UNKNOWN. A recorded 0 would be
indistinguishable from no recording, which is why `recordRunMs` floors at 1.

## suiteOf

With no recording the suite length is left out of the line entirely rather than
guessed — a stated estimate is acted on exactly as if it were measured.

## recordRunMs

Called only for a SWEEP that reached a summary. A named-file run is a fraction
of the suite and this repo's own tests spawn dozens of them, so recording those
would collapse the estimate to seconds within one suite run.

## acquireLock

The refusal's `running <M:SS>` comes from the pid file's mtime: every entry point writes that file at acquisition, so it dates a holder this process never launched just as well as one it did.
`scripts/test-digest.sh` takes the same lock the same way — pid staged in `LOCK.tmp-<pid>` and renamed in, released only when the pid inside is its own — but decides the win by reading the pid back, because BSD mv moves into an existing dir instead of failing.

The refusal is NOT delivered whole: the exec dispatcher hands back only the LAST stderr line sliced to 200 (`session-manager.js`, `_handleExecIntent`). The re-emit instruction must stay inside that, and the `kill … && rm -rf` remediation — for a human at a terminal, not a seat — after it.

## readLockHolder

A live pid is stale only on positive evidence: an `identity` file that differs from the pid's current identity; off Linux only a `utc:` one counts (`usableIdentity`), an unprefixed one was read in local time. A missing or unusable `identity` (an older runner, or `scripts/test-digest.sh`) or an unreadable current identity keeps the lock held, since a team's worktrees share one lock dir across script versions. `acquireLock` reads the current identity once per (pid, identity) while it waits.
`processIdentity` and `usableIdentity` are copies of headless-lock.js's: the lock tests copy only `scripts/run-tests.js` and `scripts/test-escapes.js` into a bare root. `test/run-tests-lock.test.js` pins them equal.

## lockNote

`CLODEX_TEST_LOCK_NOTE_FD` names an fd `scripts/clodex-run-tests.js` maps to its
own stderr, so the queued line reaches the dispatcher's pipe while the wrapper
is still blocked in `spawnSync`; the exec status ping carries the latest stderr
line.

## sweeping

`CLODEX_TEST_LOCK=1` forces the same acquisition a sweep takes, for a run that
NAMES files and still reaches the port-binding tests — the scoped path in
`scripts/clodex-run-tests.js` sets it when its selected set intersects that
wrapper's `LOCK_BOUND`. It is scrubbed from `childEnv` beside the other two lock
variables: a nested runner is by contract a different run, and one that
inherited the declaration would block on the lock its parent already holds.

## SLOW_MS

A test point over `SLOW_MS` (6000; `CLODEX_TEST_SLOW_MS` overrides it, for the
gate's own pins) fails the run unless `test/slow-tests.json` names it, and an
allowlist entry matching no point in the run is stale and fails too — the stale
check runs only on an UNFILTERED sweeping run, because a named-file or
filtered run cannot see every test, and every unlisted entry would then read as
stale on a run where nothing failed. `sweeping` alone is not that question: it
means only that no positional argument was given, which a `--test-name-pattern`
run satisfies while executing a handful of tests. The threshold still applies to
a narrowed run: a test that is slow is slow however the run reached it.

The gate also applies to every NESTED runner the suite spawns. Those throwaway roots carry no `slow-tests.json`, so `allow` is empty there and any stub that blocks past the threshold fails its own inner run — `test/test-digest-lock.test.js`'s stub sleeps 3s today, half of it.

FILE-level TAP points are discounted before the threshold, by the same
`fs.existsSync(path.resolve(ROOT, name))` rule the filter block uses: node
flattens a test file away and reports it as a point of its own only when it
contributed no executed test, and then it is named by its path. Without that
discount every file whose tests sum past six seconds reads as one slow test.

ENFORCED offenders print twice, and both spellings are load-bearing: the `SLOW:`
block on stdout is what a human reads, and the ` ✖ <name> (<ms>ms)` lines on
stderr are what `scripts/clodex-run-tests.js` parses with its `NAME_RE` to put
the offender into its one-line digest. On the ADVISORY path they print once,
stdout only: a ✖ there would feed that same failing-name parser and report a
green run as failing, so the wrapper instead scans stdout for the advisory
prefix and appends the offender to its GREEN digest line.

`CLODEX_TEST_SLOW_ADVISORY=1` is what softens the bar, and only on a run that took no lock; `scripts/clodex-run-tests.js` sets it for its unlocked own-scope runs. It is scrubbed from `childEnv` beside the three lock variables, for the same reason: it is a decision about THIS run's timings, and a nested runner is by contract a different run whose own timings are its own to judge.

Files that spawn sweeping runners of their own against throwaway roots, and so
must not inherit this process's lock variables: `test/test-digest-lock.test.js`,
`test/run-tests-args.test.js`, `test/run-tests-slow-gate.test.js`. The comment
above `childEnv` in the source names the first two; the list lives here because
the suite's comment ratchet refuses new comment lines.

## RETIME_CAP

Past 12 offenders (`CLODEX_TEST_RETIME_CAP` overrides) only the slowest 12 are
re-timed (`retimeAlone`), each enforced on its own result; the faster rest are
never enforced (three green loaded full runs each tripped more than 12). The
phase shares the main run's `runTimeoutMs` deadline, each re-run capped at
`slowLimit + 30000`: TOTALS prints after it, so outrunning the exec ceiling
leaves a green run untotalled.

## junitFiles

Node's TAP reporter names no file for a test that ran: a file appears as a point
only when it executed nothing (measured on node 25.8.1), so the offender's file
comes from the junit reporter's `file` attribute, matched on name and duration.
That reporter writes both `"` and a literal `&quot;` as `&amp;quot;`: `quotAsJunit` folds them alike.

## RUN_TIMEOUT_MS

20 minutes. The `clodex-run-tests` exec ceiling (111 minutes) exceeds the
wrapper's 90-minute lock wait plus these 20, pinned in
test/test-digest-lock.test.js, so a wedged run ends in this runner's own
`TIMEOUT after <m>m in <file>` line rather than be killed from outside with no
file named. The file is from node's SIGTERM `# Interrupted while running:` tap
line, or the given one for a one-file run killed before node wrote it.
`CLODEX_TEST_RUN_TIMEOUT_MS` overrides it for the runner's own tests. `superviseRun` enforces it because `spawnSync` sends one signal and cannot escalate, and a `node --test` parent that lost part of a child's output can spin without running its SIGTERM handler. The test tree stays in the runner's process group (walked through `ps`, not detached), so an outer `kill(-pgid)` still takes it.

## fileTimesReporter

This module is also the `node --test` reporter that times each file's process, so a root holding only `run-tests.js` and `test-escapes.js` still has it. A file's process is the point whose name resolves to its own path: its `test:complete` arrives when the process exits, crash included.
A fourth reporter puts node 25.8.1 over ten listeners on its stream and prints three warnings per run, hence `defaultMaxListeners`, set only where `require.main` is undefined (the reporter load).
Node sends a file's `test:summary` as its last event, so a file without one may have lost results before it (`cutShort`). A file that exits non-zero or dies on a signal has no summary either, but node already counts that as a failed file, so it is not counted again.

## superviseRun

The supervisor ends its tree itself on SIGTERM, SIGINT and SIGHUP (`sweep` then `signalTree`, SIGKILL after `graceMs`) and when `process.ppid` changes, polled every `SUPERVISE_PARENT_POLL_MS`: a SIGKILLed runner cannot forward anything, and `node --test` under pid 1 keeps no time limit (five such parents, 7 to 22 hours old, were counted on one host). The runner's own SIGTERM handler is deferred while it blocks in `spawnSync`, so the supervisor, not the runner, is where a signal takes effect. After ending the tree on a signal it re-raises that signal on itself, so the runner reads a signalled child as before.

## createSuiteLock

`orphaned` is read at the top of every `step`; `acquireLock` passes `process.ppid !== <ppid at start>`. A waiter blocked in `Atomics.wait` cannot be signalled, so the parent check is what frees the queue place of a run whose wrapper was killed; without it the orphan takes the lock when its turn comes.
