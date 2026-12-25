# scripts/clodex-run-tests.js

## wallShow

The duration on the digest line is THIS wrapper's own spawn time, not a figure
read back from `.test-digest.last`: the two agree on a sweep and diverge on
every refusal, and a duration it did not measure is a number the reader cannot
act on.

On the failing arm it sits BEFORE the names, for the same reason the preserved
path does in `scripts/test-digest.sh`: the line is cut at 180 chars, and it is
precisely the run with the most failing names that overruns the cap, so a
trailing duration would be lost on the runs most worth timing.

## preserve

Each failing run writes its own file,
`${CLODEX_HOME:-~/.clodex}/test-failures/<seat>/<runId>.txt`, and the reply
names that exact path. `<runId>` is the ledger id of the run
(`logs/suite-runs.jsonl`): this bin mints it and hands it to the runner as
`CLODEX_SUITE_RUN_ID` on a local run, and takes the host's `runId` on a remote
one (`suite-client.js` sends the ledger record's id). A seat name failing the
session name check goes to the `@none` folder, as does a run with no seat.

A fixed shared path was what let another seat's failing run replace a log
before its seat read it, and any seat's green run remove it.
`scripts/test-digest.sh` keys its log the same way, with `<utc stamp>-<pid>`
for the run, since it writes no ledger row.

The staging name carries the writer's pid, so each `rename` publishes one
run's whole body.

The failing arm names the path BEFORE the failing names, even though the names
are the more valuable half: the line is cut at 180 and the file holds every
failing row, so a truncated name is recoverable from it and a truncated path
from nothing. The no-TOTALS arm needs the dump most and has no `Failed tests:`
block, hence the raw tail.

## pruneSeatKeep

Keeps the newest `KEEP_PER_SEAT` (5) `.txt` logs of the writing seat's folder,
by mtime, and never the file just written, even when its mtime is older. It
never reads another seat's folder. A green run writes and removes nothing: a
seat's earlier red log stays until pruning ages it out, since the ticket loop
re-measures a red on the same commit and that log is the only account of why.

## reexecInMeasured

`${CLODEX_BIN}/clodex-run-tests.js` is a copy stamped at app launch by
`bin-materialize.js`, so a branch changing THIS file would be measured by the
copy it replaced; the runner it spawns was always the measured tree's. Bytes are
compared, never spawned — the identical case is every ticket that does not touch
the wrapper and must cost no extra process. Stdin is read once and handed on;
`CLODEX_RUN_TESTS_REEXEC=1` on the child keeps the chain one hop. A measured
tree with no copy runs here, unchanged.

## lockRefusal

A refusal is answered before any log is written: it measured nothing, so a log
of it would only push a real failure out of the seat's pruning window.

## OWN_SCANNERS

Every entry was opened and confirmed to enumerate the REAL working tree — `git
ls-files`, a `readdirSync` rooted at the repo, or a hardcoded list of live repo
modules it then reads — so any one can go red because of a change ANYWHERE,
including in a file the selection rules below would never reach. A test that
only globs inside a `mkdtemp` fixture belongs nowhere near this list: it cannot
be broken by another file. `test/preserve-across-restart.test.js` and
`test/ssh-keepalive.test.js` read as ordinary behaviour tests and are listed
anyway, each also sweeping `git ls-files '*.js'`; `test/release-script.test.js`
likewise reads the real `CHANGELOG.md`.

## OWN_TREE_READERS

`test/own-tree-readers.test.js` finds a reader only when the test file itself
scans. A test that hands a repo folder to product code which scans it is listed
by hand, and no gate notices one left out: the `assistant-feed`, `assistant-records`,
`task-ledger` and `transcript-stats` fixture rows, and
`test/plugin-loader.test.js` and `test/plugin-kill-switch.test.js` under `plugins/`.

## AUTO_MERGE_FIXTURE_SOURCES

Selection reads only a test's own text, so a module required by the shared
`test/lib/ticket-auto-merge-fixture.js` alone selects no part without this list.

## LOCK_BOUND

The FIXED-port binders only. `cli/test/attach.test.js` is the file the lock
rationale in `scripts/run-tests.js` names; `cli/test/transport.test.js` re-binds
a port it picked moments earlier, colliding with a concurrent run that picked
the same one; `test/wirescope-env-gate.test.js` walks a hardcoded 47800+ range.
The many files that bind port 0 are deliberately NOT here: the kernel hands each
run a different port, so they are not the collision the mutex prevents, and
listing them would put nearly every scoped run back behind the box-wide lock.

## subjectMatchers

A test is selected for a changed source by any quoted relative `./`/`../` path
it contains — not just a `require()` target, since a `spawnSync` argv names its
subject too — or by the changed file's repo-relative path appearing literally
(how the source-shape tests name `renderer/renderer.js`). Subjects are every
live non-test path, not only `.js`; a non-`.js` one carries no stem, so both
rules match its full `rel` — except a ROOT-LEVEL non-`.js` name, withheld from
the literal rule because every ticket edits `CHANGELOG.md` and that bare name
made five tests a subject of every branch.

That path is resolved against the TEST's own directory, not anchored as a stem
after `(\.\.?/)+`: that holds only one level below the root, and every one of
the 36 files in `cli/test/` reaches its subject as `require('../src/x')` —
`cli/src/x`, containing no `cli/` at all. Under the stem rule a branch touching
any `cli/src` module selected ZERO cli tests, `cli/test/attach.test.js`, the
file `LOCK_BOUND` exists for, among them.

Both rules are textual, so a subject reached only through a path the reader
assembles — `path.join(__dirname, '..', 'scripts', 'x.js')`, a name built from a
variable — is matched by neither, and no pattern work closes that without
executing the test. Hence `OWN_SCANNERS` unconditionally: the repo-wide checks
are the floor under a selection rule that cannot be complete.

## runtimeFor

The runner is started on `CLODEX_NODE` (the exec dispatcher passes the host's `process.execPath`, the same binary `_runTicketSuite` in team-tickets.js spawns) with `ELECTRON_RUN_AS_NODE: '1'`, never on this wrapper's own `process.execPath`: the wrapper runs under `/usr/bin/env node`, so a test that passed for the hand on PATH node started a real Electron app in the merge test (t3096, 17 minutes of a stuck merge queue). Electron reads the flag by presence, not value, which is why a fixture can hand the wrapper `ELECTRON_RUN_AS_NODE=true` and still tell the wrapper's own `'1'` apart from the inherited one. The label is the binary's basename: `node`, or `<name> as node` for anything else.

## spawnGrouped

The runner is `detached` into its own process group so `killGroups` can end runner, supervisor and every `node --test` child without the wrapper signalling itself; the cost is that a SIGKILL to the wrapper reaches nothing below it, which the runner's parent-pid checks (`createSuiteLock` `orphaned`, `superviseRun`) cover for a queued run and for the supervisor, but not for a runner mid-`spawnSync`. `spawnSync` would hold the signal handlers until the child returned, so both spawns are asynchronous and the top-level flow returns when `reexecInMeasured` hands over.
