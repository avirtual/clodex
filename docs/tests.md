# Test doctrine

The test rules this repo follows, with the cases that produced them. Read this
before arguing with one of them.

A test can fail to reach the state it names and still pass every assertion.
Seven instances so far; what made most of them silent was the assertion shape,
not the mistake. The first three rules follow from that; the next two are about
the pins themselves.

## Assert the whole built object

Where a fixture builds a dependency set, assert the whole object. A partial
match reads around a missing seam: an unwired dep arrives as `undefined`, and
`undefined / 60` is legal arithmetic yielding `NaN` that a regex happily matches
around. `deepStrictEqual` on the built object catches it on the first run — that
is the only reason two of the seven failed loudly.

## Assert the interesting row survived a reduction

Where a test reduces before asserting, assert the interesting row survived the
reduction — the `ENTER: …` idiom, used widely across the suite. A reducer sits
between the code and every assertion downstream, so one pattern that drops the
row under test vacuums out an unbounded number of assertions at once, and the
suite stays green over a case nothing exercised. The risk is concentrated where
the downstream assertions are absences or universals (`deepEqual(x, [])`,
`length === 0`, `.every(…)`): all of those are true of an empty set.

## Table rows carry literal values

Where a table drives one assertion across many cases, each row must carry the
value that distinguishes it as a literal. An expectation whose per-row value the
test computes by the rule the code under test uses asserts only that the code
agrees with itself — one expression true of every case, the way a loose regex is
true of every arm of a branch. That leaves the table structurally incapable of
expressing an exception, which is the whole reason to write one.

There was a real exception — `bun test` is a reserved subcommand that shadows
`scripts.test` — and the computed table matched the buggy output on every row:
the suite stayed green and only a reader caught it. Interpolating a shared
sentence around a hardcoded per-row value is fine; re-applying the code's rule
to produce that value is not.

## A comment claiming coverage is not coverage

A comment that says a path is pinned — naming the file that pins it — reads as
verification to the next agent deciding whether that path is safe to change,
and unlike a stale comment about behaviour it cannot be checked by reading the
code it sits next to.

One in `session-manager.test.js` claimed the dirty and unreadable downgrade
directions were "pinned against REAL trees" in a named file; the dirty one was,
the unreadable one was pinned nowhere in 6,433 tests, and the branch it left
unguarded flips the common "tree already removed by hand" case from
retire-and-drop-the-record to archive-and-keep-it. Grep for the claim before
trusting it, and when writing one, grep first: the claim and the test must land
in the same commit or the comment is asserting the author's intention.

## Grep for the pins on a file before adding behaviour

The rule above runs in the other direction too, and the other direction is the
one that bites an author rather than a reader. A source-shape pin asserts a
property of the source that no runtime fixture can prove — "no raw unlink
survives outside the guard", "every process.kill takes a bare identifier" — so
it is invisible from the code you are editing and from the test names you would
think to run. Discovering it by running the suite means discovering it after you
have reasoned your way to a change it forbids.

An unlink was once added to `wirescope-supervisor.js` on the reasoning that a
successor could never own a corrupt record; `wirescope-env-gate.test.js` pinned
that exact shape, and it was right — the record is a snapshot, and a successor
can write between the read and the unlink. The pin caught a flaw in the
reasoning, not a typo.

## Requirements: python3, nothing else

The tests that run the vendored wirescope proxy code (`hint-arm-turn-owned.test.js`) need `python3` on PATH and fail, never skip, without it. They run it as `python3 -I -S` with site-packages entries dropped and a stand-in `httpx` in `sys.modules`, so no installed Python package is needed or used.

## Not a quota

None of these is a blanket requirement, and there is no `ENTER:` count to
satisfy — a ratchet on a count measures compliance, not coverage.

## A spawned child always carries a timeout

A test that spawns node, bash or claude and waits on its exit passes a
`timeout` (with `killSignal: 'SIGKILL'`) or arms a kill timer. A wedged child
otherwise hangs the whole suite, not the one test. t1470 gave every hook spawn
in `cli-hooks.test.js` a 30s SIGKILL timeout, so its ARG_MAX drain case now
fails as one ETIMEDOUT test instead of stalling the run.

`test/test-child-guard.test.js` requires a `timeout` on every `spawnSync`,
`execFileSync` and `execSync` in `test/**/*.js`; its `NO_TIMEOUT_ALLOWED`
counts only go down. It also requires a `process.execPath` child with its own
`env` to spread `process.env` or use `scratchNodeEnv` from
`test/lib/node-env.js`. The merge suite runs under Electron, where
`process.execPath` is the app unless `ELECTRON_RUN_AS_NODE` is set: two
`node-secrets.test.js` children built without it never exited, and an untimed
`spawnSync` held the whole suite for 20 minutes.
`test/execpath-env-as-node.test.js` goes further for an `env` object written in
the call itself, in `test/` or `cli/test/`: it must name `ELECTRON_RUN_AS_NODE`,
whatever else it spreads. A seat's own `clodex-run-tests` run starts
`scripts/run-tests.js` on the same binary the merge test uses (`CLODEX_NODE`,
the host app's own executable, with the flag; plain `node` under a headless
host) and the digest names that runtime after the wall time, as in
`3/3 green (0m 04s, Clodex as node)`, so a test cannot pass for the hand under
PATH node and hang the merge under Electron
(`test/ticket-loop-verify-suite-runner.test.js` compares the two spawns,
`test/clodex-run-tests-bin.test.js` the binary chosen). Electron reads
`ELECTRON_RUN_AS_NODE` by presence, not value, so those fixtures hand the
wrapper `ELECTRON_RUN_AS_NODE=true` and tell the `1` the wrapper sets from the
value it inherited. The wrapper's own `process.execPath` is never the runtime:
under `/usr/bin/env node` it is PATH node.

The wrapper spawns the runner `detached`, into its own process group, and ends
that group on SIGTERM, SIGINT or SIGHUP (SIGKILL after `GROUP_KILL_GRACE_MS`,
3 s in the outer wrapper and 1.5 s in a re-exec'd one, so the outer wait
outlasts the inner escalation), when the child exits, and at its own exit;
both of its spawns are asynchronous because a `spawnSync` would hold the
signal handlers until the child returned. The handlers arm on the first
`spawnGrouped`, never at load: `team-tickets.js` and `own-test-selection.js`
require the file for its exports, and a load-time SIGTERM handler would exit
the host before `terminate()` ran. A re-exec'd wrapper
(`CLODEX_RUN_TESTS_REEXEC=1`) also polls its parent pid every
`PARENT_POLL_MS` and ends its group when the outer wrapper is gone. The
runner's supervisor (`superviseRun`) ends `node --test` and the file children
on the same signals, re-raising the signal on itself afterwards so the runner
reads a signalled child as before, and when its parent pid changes; when the
wrapper named by `CLODEX_TEST_WRAPPER_PID` no longer answers `kill(pid, 0)`,
polled every 500 ms (`SUPERVISE_PARENT_POLL_MS`), it SIGKILLs its own process
group instead, the one `clodex-run-tests` made with `detached: true`: the
tree sweep walks `ps`, which cannot run under a seat's `sandbox-exec` profile
(`docs/notes/exec-seat-wrap.md`), so a swept list there is empty and would
leave the file children alive. The supervisor takes the variable out of its
env before `node --test` starts, so no test inherits it. A SIGKILLed wrapper or
runner forwards nothing, and `node --test` under pid 1 keeps no time limit
(five such parents, 7 to 22 hours old, were counted on one host). For the same
reason `createSuiteLock` reads `orphaned` at the top of every `step`
(`acquireLock` passes `process.ppid !== <ppid at start>`) and a waiter whose
wrapper is gone leaves the queue and exits 1; without it the orphan takes the
lock when its turn comes (`test/run-tests-process-groups.test.js`).

A seat's run that takes no suite lock, started while `.test-digest.lock` in the
team root records a live pid, passes `--test-concurrency=N`, N being a third of
the cores (at least 2, never above the default of cores minus 1), and its result
line says `N workers: suite lock held`. The holder is checked once, before the
runner starts: a run already going keeps its count, and a holder that exits
afterwards leaves this run slow, nothing else.

## A slow test is timed on its own before it fails

A test over six seconds fails the run unless `test/slow-tests.json` lists it; a slow
test is re-timed alone before it fails the run, so a loaded box does not fail a
green branch. A name holding `>`, `<`, `&`, quotes or their XML escapes is re-timed like any other.
A re-run that gives no time prints `SLOW (re-run gave no time): <n>ms <name> — <reason>` and the test stays failed.

## A file of slow independent tests runs them a few at a time

`aheadTests(n)` in `test/lib/run-ahead.js` wraps a test's callback: `test('name', ahead(async (t) => {…}))` starts the next bodies of the file while the first is awaited. The `test(` call stays in the test file, because node records the file that calls it and the slow gate re-runs that file. Node charges a body started ahead only for what is left when its turn comes, so a body over the slow bar and not in `test/slow-tests.json` is held until node's figure reaches its own time; `--durations` still reads low for the rest. Under a name filter only the selected body runs. A test that changes process globals takes `ahead.alone`.

## A hand's own run includes the tests that scan a changed folder

`OWN_TREE_READERS` in `scripts/clodex-run-tests.js` maps each folder a test scans (`test/`, `renderer/`, `plugins/`, `docs/`, `test/fixtures/`, the library kits, root `*.js` and others) to those tests, and an `own` run adds every one listed for a folder holding a changed, added or deleted file. `test/own-tree-readers.test.js` fails, naming the file, when a test that scans a repo folder is in neither that table nor `OWN_SCANNERS`. One row is not a scan: the `ticket-loop-verify-*` files reach their modules through `test/helpers/ticket-loop-verify-fixture.js`, which `selectOwnTests` does not follow, so the row lists those modules and the same test fails when the helper requires one that is missing.

## Scratch directories live under one root

The suite mints its scratch directories under `$TMPDIR/clodex-suite`, through
`mkTmpRoot` in `test/lib/tmp-roots.js`. `scripts/tmp-sweep.sh` removes that
root's stale children by age. A new test needs no registration.

## A test process skips fsync

Loading `test/lib/tmp-roots.js` makes `fs.fsync`, `fs.fdatasync`, their `Sync` forms and a `fs.promises.open` handle's `sync`/`datasync` do nothing in that process: a synced write costs about 8 ms, a plain one 0.2 ms, and a scratch directory has nothing to lose in a power cut. A child process is not affected unless it loads the helper itself. A test that counts syncs wraps `fs.fsyncSync` as before and still sees every call. A test that needs the real calls runs `t.after(restoreFsync())`, whose return value puts the skip back (`test/tmp-roots-fsync.test.js`).

## A test file ends on its own

A test file does not call `process.exit`: results still queued on its stdout are lost, and the exit code stays 0. `scripts/run-tests.js` fails a run in which a `.test.js` file's end-of-file summary never arrived: it prints `CUT SHORT: <file> …` and counts the file as one failed test. `test/test-child-guard.test.js` refuses the call itself; its `EXIT_ALLOWED` counts only go down. `--test-force-exit` is not a way out: node 25.8.1 then exits every file without waiting for its stdout, and three runs of 60 files lost 23 to 58 results each and exited 0.

A file that leaves a handle open holds the run until the run timeout. If product timers are what is left, call `unrefTimersAtEnd()` from `test/lib/unref-timers.js` at the top of the file: it unrefs them once the tests are done and clears none.

## Do not build scratch on the ambient temp when the code gates on its shape

`tmp-sweep-behavior.test.js` mints under `getconf DARWIN_USER_TEMP_DIR` (`mkTmpRoot(prefix, base)`), because the script refuses a `TMPDIR` outside `/var/folders/…/T` and a runner job's `TMPDIR` is not one.

## Name the branch in a fixture repo

A fixture that later says `master` or `main` runs `git init -b <name>`: Apple's packaged git config sets `init.defaultBranch=main`, so a bare `git init` names a different branch on another machine.

A fixture that asserts a split index's main-part count sets `splitIndex.maxPercentChange=100`: at git's default 20% an add can rewrite the shared index and the count depends on whether a file is racily clean.

## Never read the developer's home or login

A test that needs a login or config file builds a fixture home and passes it through the seam the code takes (the muse seats in `session-manager.test.js` take `XDG_CONFIG_HOME` from `getEnvScopes`); a runner job's `HOME` is empty.

## Wait on a condition, not a fixed time

A test waiting for async work polls for the state it asserts, with a generous deadline; a fixed window that git fits in here misses on a slower disk. A test asserting something did NOT happen keeps a fixed window, started after the last thing that did. A wait for a reply is on the event itself with a real-time bound, never a count of event-loop turns: the turns run out while a subprocess is still working on a loaded machine (`sendOf` in test/suite-hand-routing.test.js).

## The live box test

`test/suite-box-live.test.js` runs the suite runner's box adapter against the
real Docker daemon. Without `CLODEX_TEST_BOX_IMAGE` it is one skipped test. Set
it to a local image (name or id) that holds `node` and `git` for the daemon's
own platform, for example `node:22-bookworm`; the test never pulls or builds.
Run it alone, outside the suite's six-second gate:
`CLODEX_TEST_BOX_IMAGE=node:22-bookworm node --test test/suite-box-live.test.js`.
Its engines run on temporary state roots, so their containers carry a runner
label no live runner shares; teardown removes them by that label.

## The pty leak probe

`scripts/pty-leak-probe.js` starts and ends 40 shells through node-pty in one
process and exits 1 when the process holds more `/dev/ptmx` or kqueue handles
afterwards than before (counted with `lsof -p`; one warm-up shell precedes the
baseline). With no argument it runs the repo's `node_modules/node-pty` under
`node_modules/electron` as node, so it measures the binary `npm start` loads;
`--dmg <path>` mounts the DMG and runs the packaged `app.asar/node_modules/node-pty`
under the bundle's own Electron, the way `scripts/dmg-pty-probe.sh` does, and
`scripts/release.sh` runs it on the dev tree in its preflight and there beside the DMG pty probe. node-pty 1.1.0
fails it (/dev/ptmx 1 → 41, kqueue 6 → 46); 1.2.0-beta.19 passes.
It needs the rebuilt binary, so the suite does not run it:
`test/pty-leak-pin.test.js` pins the node-pty version in package.json and the
lock, the probe's counting and both release.sh calls instead. The same bump gave
node-pty Linux prebuilds, so `docker/web/Dockerfile` and the deploy script rebuild it
with `npm_config_build_from_source=true`, or the `rm -rf` of the prebuilds leaves no binary.

## The renderer smoke test

`scripts/renderer-smoke.js` loads the real renderer in a hidden window on stubbed IPC and opens each surface; the release preflight runs it and the suite does not. After the surfaces it checks five rows that show a time from 4 and from 400 days ago, each at its default and its narrowest width: a Requests inbox row and an Assistant activity row through the real surfaces, and a transcript head, a transcript intent card and a ticket row that does not open (its title the 120 characters such a row can hold) through the real `createTranscriptRows` mounted in the terminal area. The transcript pane has no minimum of its own, so its narrow width is the 600 px window minimum less the default sidebar. Two more cases hold the last control of a head row whose name is 64 characters: the close button of the side pane on another seat's file (narrow is the dock's 320 px minimum) and the time left of a hint in the selection popover, through the real `initSelectionPopover`. A control fails when it leaves its row to the left or right or its pane on any side, or when its row does not cut the name. A time fails when it lacks its date, leaves its row or its pane, is cut off by more than 1 px inside its own box, wraps, or overlaps its neighbour; `scripts/renderer-smoke-fit.js` holds the rules. `--shots DIR` also writes one PNG per surface and per row and width into DIR.

`scripts/web-smoke.js` does the same for the page a node serves: it starts a throwaway `headless-main.js` on temp folders and a free loopback port, loads the page in a hidden window without Node integration, and opens and closes each dialog through the page's own menu bar, then creates a shell session, types a command, reads its output from the terminal, ticks "Speak replies on this device" and has one silent utterance run with an on-device voice, loads the page again and has its first reply spoken the same way, loads the node's phone page at phone size while that session is alive and reads its title, connection dot and session list, sending nothing from it, and last deletes the session; the release preflight runs it after the renderer smoke and the suite does not.

## Suite lock

A sweep of `scripts/run-tests.js` takes `.test-digest.lock` (or `CLODEX_TEST_LOCK_DIR`), a directory holding `pid`, `tree` and `identity`, the holder's process identity (boot id and start time on Linux, `utc:` plus `ps` lstart read with `TZ=UTC` elsewhere; absent when it cannot be read). A lock whose pid is dead is stale and reclaimed. A lock whose pid is alive is reclaimed only when its `identity` differs from that pid's current identity; with no `identity` file (written by an older runner), an unprefixed one off Linux (read in local time), or no readable current identity it is waited on. A waiter reads the holder's current identity once per (pid, identity), not on every poll.

Runs that wait for the lock (`CLODEX_TEST_LOCK_WAIT_MS` above 0) queue in `<lock>.queue`, one directory per waiter with the same `pid`, `tree` and `identity` files, and take the lock in the order they joined. A merge's own run (`CLODEX_TEST_LOCK_MERGE=1`) goes ahead of the others, and they keep their places while they yield to a waiting merge. A place whose process is gone, by the same check as the lock's holder, is dropped. A run that finds the lock free while others wait joins behind them, or refuses at once when it has no wait. A waiter prints `queued behind pid …` once, then `now place <n> in the queue, …` each time its place changes.

`CLODEX_TEST_LOCK_WAIT_MS` is the ceiling on the whole wait. Time behind one run is limited separately, to 22 minutes (`LOCK_HOLDER_WAIT_MS`) or the whole wait when that is shorter, and starts again when the holder changes. The refusal says `looks wedged (same pid, over its expected time)` when one holder outlasted its limit and the last recorded suite length, `same pid all that time` when it is not over that length, and `limit reached in a moving queue (<n> runs served ahead)` at the ceiling. A refused run gives up its place. The refusal names the holder and the minutes waited (seconds under one minute). The ticket loop and `scripts/clodex-run-tests.js` both set 90 minutes; the exec ceiling of the second is above that wait plus one full run. `scripts/test-digest.sh`, and a tree whose `scripts/run-tests.js` predates the queue, take a free lock without looking at the queue.

## Per-file durations of the last full run

A full `scripts/run-tests.js` run writes `.test-durations.last.json` beside `.test-digest.last` (the repo root, or `CLODEX_TEST_LOCK_DIR`'s parent). `node scripts/run-tests.js --durations` prints the 25 slowest files from it without running tests.

## Process time per test file

Every `scripts/run-tests.js` run that reaches its totals writes one JSON record: `{at, commit, scope, shard?, wallMs, concurrency, files: [{file, ms, pass, fail, tests, slowListed}]}`, slowest file first. `ms` is the wall time of the file's own process, start-up and exit included; the durations above only add up the time inside its tests. A file whose process crashed keeps its row, and the counts add up to the `TOTALS:` line. `slowListed` says the file ran a test that `test/slow-tests.json` names. A run stopped at its time limit, or one with no summary, leaves the previous record.

A full run writes `.test-times.full.json` beside `.test-digest.last`. A run of named files, a filtered run and a shard write `.test-times.part.json` in the measured tree, so a hand's own run does not replace the record of the full suite. `node scripts/run-tests.js --times [n]` prints the n slowest files (10 by default) of the newer of the two, each with its share of the summed process time, then one line about the run; it runs no test.

## One part of the suite

`node scripts/run-tests.js --shard <i>/<n>` runs part i of n, to split a full run over several machines or containers. Each test file is in exactly one part. The repo-wide shape checks (`OWN_SCANNERS` in `scripts/clodex-run-tests.js`) are all in part 1. Files are dealt out by count, or by recorded process time with `--shard-times <path>`, which takes a copy of `.test-times.full.json`. Every machine must have the same commit and pass the same times file, or a file can run twice or not at all; for that reason a recorded file is never read unless it is named, and a named one that cannot be read stops the run.

A shard prints `SHARD: <i>/<n>, <count> files` and then its own `TOTALS:` line. A green shard is not a green suite: only n green shards of one commit are, and a stale `test/slow-tests.json` entry is reported by a full run only. The merge gate and the ticket loop do not use it. A shard takes the suite lock, so two shards on one checkout run one after the other.

## Screenshots from a runner

A `clodex-run-tests` run with `shots` and `files` that goes to a test runner gives the tests env `CLODEX_SUITE_SHOTS`, an empty directory; png and jpg files the tests write there come back into the `shots` directory on the hand's node (docs/exec-tools.md). A run with `shots` that stays local gives the tests the `shots` directory itself as `CLODEX_SUITE_SHOTS`, and the digest counts the png and jpg files the run wrote there. The variable is absent when the run did not ask for shots, so a test checks for it before writing.

A `clodex-run-tests` run with `output`, a file path inside the measured tree, writes the last 256 KiB of the run's test stdout to that file, whether the run passes or fails and whether it ran locally or on a runner, so a hand can read what a passing test printed. The digest names the file and its size (docs/exec-tools.md).

## Suite-run ledger

`scripts/run-tests.js` appends two JSONL lines per run to `CLODEX_SUITE_LEDGER` when it is set (nothing when unset or empty), written once the lock is held: `{id, phase:"start", kind, scope, team, ticket, seat, tree, sha, dirty, pid, where:"local", route, override, queuedAt, startedAt}` and `{id, phase:"end", outcome, pass, fail, tests, endedAt, durationMs}`. `scope` is `full` for a whole sweep, `files` for a named run (a payload `files` run), and `own` for any other partial run. `kind`/`team`/`ticket`/`seat` come from `CLODEX_SUITE_KIND` (default `manual`), `CLODEX_SUITE_TEAM`, `CLODEX_SUITE_TICKET`, `CLODEX_SUITE_SEAT`; `id` from `CLODEX_SUITE_RUN_ID` or a fresh UUID; `outcome` is `pass`, `fail`, `no-summary`, or `killed` (with `reason: "stopped by <signal>"` and null totals) when its `node --test` child died by a signal; the runner is synchronous, so a signal to it alone is deferred until the run finishes, and `node --test` exits 1 on SIGTERM, recorded as an ordinary end. A run the ticket loop SIGKILLs through `_reapRunner` gets its end from the loop instead: `outcome:"killed"`, `reason:"the ticket loop stopped an abandoned run: <why>"` (one phrase per call site), `durationMs: null`, under the run id `_runTicketSuite` handed the runner and reported through `onSpawn`; the loop writes it only when no end row for that id exists in the ledger or its `.1`. Any other SIGKILL leaves a start with no end. Over 5 MB at start the file is renamed to `<name>.1`. `clodex-run-tests.js` sets kind `hand` and the seat from `CLODEX_SEAT`, and `CLODEX_SUITE_NAMED=<file count>` for a payload `files` run, whose start then carries `named: <file count>` and `files`, the positional paths as given, in order (at most 20, each cut to 300 JSON-encoded bytes, with `filesCut: true` when anything was cut; a non-named run has no `files` key); a routed named run carries `named` on its source-side start and end rows and the same bounded `files` on its start row; `_runTicketSuite` sets `verify` or `post-merge`, the team, the ticket id and the run id, and writes the `outcome:"timeout"` end (with its `reason`) itself when it kills the run. `_runTicketSuite` and an unwrapped `clodex-run-tests` write `<clodex home>/logs/suite-runs.jsonl`; a wrapped one writes the seat ledger (next paragraph). The runner scrubs every `CLODEX_SUITE_*` key and `CLODEX_SEAT_WORK` from the `node --test` env, so fixtures never write the real ledger. `queuedAt` is taken before the lock wait, `startedAt` once the lock is held; `route` and `override` come from `CLODEX_SUITE_ROUTE` / `CLODEX_SUITE_OVERRIDE`, which `clodex-run-tests.js` sets from the host's routing answer (`override:"call"` for `{"local": true}`). A start may also carry `envDropped` (`[{name, why}]`, the team env names the source machine left out) and `envDroppedCut: true`, from `CLODEX_SUITE_ENV_DROPPED`, which `clodex-run-tests.js` and `_runTicketSuite` set only when something was dropped (at most 20 names, each cut to 64 bytes, `envDroppedCut` when either bound bit). A hand run routed to the team's test runner is recorded by `suite-client.js` in the same file: `where` is the runner's peer name (for a pull run, `where` and `runner` are the origin name), the start carries `wire`, `queuedAt` (that attempt's submit), `startedAt`, `jobId`, `attempt`, `treeHash`, `dirty`, `env` and `route`, and the end repeats the identifying fields and `wire` with `outcome` (`pass`, `fail`, `no-summary`, `timeout`, `unknown`, or `lost` on a row a later boot wrote with `recovered: true` for a start the previous process left open), `reason` and the runner's `queueMs`/`setupMs`/`runMs`.

A local hand run for a seat whose record carries `protectCredentials` executes the runner under the seat's file rules (`runsSeatCode`, docs/exec-tools.md), where `<clodex home>/logs` is write-denied, and `<clodex home>/projects` too where the seat work folder is apart. `suiteLedger` in `scripts/clodex-run-tests.js` therefore sends the rows of a wrapped run (`CLODEX_SEAT_WRAP` on the outer process, `CLODEX_SEAT_SANDBOXED=1` inside the wrapper) to `suite-runs-seat.jsonl` in the seat's work folder (`seatWorkDir`: `CLODEX_SEAT_WORK` when it is an absolute path, else `<clodex home>/projects`), the `named: 0` rows of an empty selection included, and every such row carries `sandboxed: true`. The same 5 MB rotation applies, with `suite-runs-seat.jsonl.1` beside it. Seat code writes that file and could write anything into it: it is evidence for look-backs only, never input to the ticket loop, and no root module names it (`test/suite-seat-ledger.test.js`). A look-back that counts hand runs reads both files. A wrapped run the host routed to a runner is still recorded by `suite-client.js` in the home ledger. The outer process, which is not sandboxed, refuses to append through a symbolic link at that path.

A failing run keeps its full log in `<clodex home>/test-failures/<seat folder>/`. That includes the unsandboxed outer process of a wrapped run. Only a run whose writer is itself sandboxed (the re-executed run of a tree whose own copy of the script differs) keeps it in `test-failures-seat/<seat folder>/` of the seat's work folder, because the sandbox denies the first folder; the digest names the file it wrote.

`dirty` differs between the arms and is left that way: locally it is `git status --porcelain --untracked-files=no` (tracked changes only); remotely it is `treeHash !== headTree`, and the snapshot adds untracked, non-ignored files, so a tree whose only change is an untracked file is `dirty:true` on the remote record and `dirty:false` on the local one.

Under `gate:shadow` (docs/teams.md) `suite-client.js` appends one line per verify or post-merge pair to `<clodex home>/logs/suite-compare.jsonl`: `{at, team, kind, ticket, treeHash, sha, envKey, wire, local:{outcome, pass, fail, tests, failing[], slow[], durationMs}, remote:{outcome, reason, pass, fail, tests, failing[], slow[], jobId, queueMs, runMs}, agree, outcomeAgree, countsAgree, failingAgree}`. Both halves are parsed by the same rules: the last stdout `TOTALS` line, the outcome `pass` on exit 0 and `fail` otherwise (`no-summary` without TOTALS; `timeout`, or `unknown` with `reason` on the remote side), `failing` from per-test failure lines on stdout only (the slow gate prints the `✖` shape to stderr for tests that passed) — `✖ name (Nms)`, TAP `not ok N - name`, and `FAIL <name>`, `FAILED <name>` or `✗ name` at line start, optionally indented, the name being the rest of the line with a trailing `(Nms)`/`(N s)` duration cut; summary lines (`FAILED (11):`, `# fail 3`, `ℹ fail 3`, `failing tests:`) and TAP `# TODO` rows name nothing (the shapes are `FAIL_LINE_SHAPES` in suite-client.js, at most 200 names, each once) — `slow` from the slow gate's stdout `SLOW: <n>ms <name>` rows. `agree` is true when both outcomes, the three counts and the failing-name sets match, whatever `slow` holds. The three split fields read one part each, so a runner that deliberately runs more tests than home shows `outcomeAgree: true, countsAgree: false` beside `agree: false`: `outcomeAgree` compares the outcomes and is null unless both are `pass` or `fail`; `countsAgree` compares pass, fail and tests and is null when either half lacks a total; `failingAgree` compares the failing-name sets (two empty sets agree) and is null when either outcome is not `pass` or `fail` or a half has `fail > 0` with no names read. Every row that writes `agree: null` writes null for all three, and a row written before them carries none, which the tally reads by deriving them from its halves; when a half has `fail > 0` and no name could be read from it, the name sets are not compared: `agree` then rests on outcome and counts alone, the row carries `names: 'unknown'`, and the tally takes no one-sided names from it; a remote `unknown` is `agree:false`, except one whose `reason` starts `client error: `, `snapshot failed: ` or `pack of N bytes exceeds ` (the lead could not build or send the tree): that pair is written with both halves plus `skipped: 'not-sent'` and `agree: null`, and the tally counts it as skipped under its `envKey`, never as a disagreement. A pair whose remote job was superseded writes nothing; a write failure is logged and changes nothing else. A pull runner not attached at submit writes a skip row instead, `{at, team, kind, ticket, wire: 'pull', runner, skipped: 'detached', agree: null}` with no halves and no `envKey`, which the tally does not count; a pull run that the desk answered 503 "not attached" during and that ends `unknown` (a detach mid-job, including a `lease-expired` after the runner came back) writes the same row plus `midJob: true` and the submitted `jobId` (null if no submit landed); a 503 relayed from an attached runner (offer closed, isolation unavailable) is not a detach (pinned in test/suite-shadow.test.js). Under `gate:on` each verify or post-merge run writes one row with the same fields plus `decidedBy` (`box` or `home`), `fallback` (null when the box decided) and, on a fallback only, `fallbackCode`, `agree: null`, and `null` for the half (and its env) that did not run; the shadow tally skips these rows and `decideTally` counts them (test/ticket-loop-verify-box-gate.test.js t2338). An append that would take the file past 5 MB first renames it to `suite-compare.jsonl.1`, replacing any previous one; `tally` and `decideTally` read `.1` then the live file (test/suite-shadow.test.js t2413). A run rerouted after its runner was lost (docs/teams.md) adds `attempts: [{runner, jobId, outcome}]` to its row, shadow or gate, the abandoned job first (`lost`, `late-pass` or `late-fail`) and the deciding one last (test/team-runner-pool.test.js t2412).

## A sandboxed seat's own run names what it could not run

`/bin/ps` cannot start under any `sandbox-exec` profile, so a test that reads the real process tree cannot pass in a sandboxed seat's `clodex-run-tests` (docs/exec-tools.md `runsSeatCode`). Such a test calls `skipWithoutPs(t)` from `test/lib/seat-sandbox.js` and returns when it answers true; it answers true only when the runner set `CLODEX_SEAT_SANDBOXED=1` on the test's environment (`seatWrapped` in `scripts/clodex-run-tests.js` sets it on the child it wraps, nothing else does) AND a bounded `/bin/ps -o pid= -p <own pid>` fails with `Operation not permitted`. The variable alone skips nothing; `ps` failing without it fails the test as before. Each skip carries the one reason `seat sandbox: ps cannot start` (`SANDBOX_SKIP_REASON` in `exec-seat-wrap.js`, the same literal in `scripts/run-tests.js`), and only the assertions that need the real `ps` skip, never a file.

`scripts/run-tests.js` reports those skips apart from the rest: `OMITTED: <n> (seat sandbox: ps cannot start)` and one `OMIT: <file> <name>` line each, before `TOTALS`, and the `clodex-run-tests` digest reads them into `, <n> omitted in the seat sandbox (ps cannot start): <names>` on a green line (the names give way first when an output, HEAD-moved or slow note competes for the 200-character reply; past 900 characters of names the rest are `+N more`; the count alone, after the kept path, on a red one), with `skipped` counting only the other skips. A selection whose every test was omitted prints `NO RUNNABLE TESTS: …`, exits non-zero and digests as `no runnable tests`, never green. A full run (a sweep with no filter flag) removes `CLODEX_SEAT_SANDBOXED` from its children's environment and counts any sandbox-reason skip as unlisted (+1 fail, `SANDBOX SKIP — …`) whatever `test/skipped-tests.json` says; a list entry carrying that reason refuses the run, and `test/seat-sandbox-skips.test.js` pins that the checked-in list never carries it. The ticket loop's merge run (`_runTicketSuiteOnce` in team-tickets.js) is such a sweep, so an omitted test there is a plain failure; its own-scope verify runs named files, where only the absence of the signal on the host, and a working `ps`, keep a skip from happening.
