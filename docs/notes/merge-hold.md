# docs/notes/merge-hold.md

## createMergeHold

One record per (repository, target ref), and the record is also the exclusive
claim: a file in any state, readable or not, blocks every other merge onto its ref.

Only `owner` throws, on a missing ceiling. A failed read or write comes back as
`{ ok: false, error }`, and the caller must treat every `ok: false` from `claim`
as "do not merge". `held` tells a taken ref from a claim that could not be
written (`held: null`).

`isAlive` is the agent transport's, injected.

## holdsDir

The git common directory, not the Clodex home: linked worktrees, a staging
checkout, two teams and two `CLODEX_HOME`s on one repository must meet at one
file, and a release script must find it with `git rev-parse --git-common-dir`.
This function is the only place that names the location.

## keyFor

The ref is percent-encoded whole, so its slashes cannot make path segments and
the fixed `refs%2Fheads%2F` prefix keeps `..` a plain file name. On a
case-insensitive volume two refs that differ only in case share a file, which
errs toward held.

## read

`null` means no file and nothing else. Every other failure (torn, empty,
another version, permission) is `unreadable` and a caller treats it as held: a
claim killed between its create and its write leaves exactly an empty file.
`release` works on an unreadable record, or a torn file could never be cleared.

## owner

`claim` takes the step's ceiling in ms as its third argument and refuses to run
without it: a deadline that is missing compares as expired, so another process
would take a live claim for a dead one. A caller that moves the record to
`verifying` sets `owner: hold.owner(ceilingMs)` itself.

## ownerLive

The deadline exists because a reused pid would otherwise look live for ever. An
unreadable record has no live owner, so check `unreadable` first.

A pid means nothing outside its host: a process in a container and one on the
Mac that share the repository through a mount cannot see each other's pids. An
owner with another `host` or `hostId`, without either, or with no usable pid is
therefore live until its deadline, and only the deadline ends it.

## elsewhere

True past the deadline too, unlike `ownerLive`: a verify here never ends a hold
another host owns, whatever the clock says.

## ensureHostId

`os.hostname()` is the same in two containers started with one `--hostname`, so
the host is that name plus a random id kept in the Clodex home (`host-id`). A
sandbox box and a container node each have their own home, so they differ; the
home outlives a relaunch, so an app reads its own earlier claims as this host.
Seats, `npm start` and the packaged app on one Mac share the home and can see
each other's pids. The Linux pid namespace was rejected: it changes when a
container restarts, so a node would never recognise what it left behind.

Two containers that mount one home are not told apart, and neither is a machine
cloned with its home and hostname. When the file cannot be kept, or a container is
recreated without its home, the next start is another host and a hold left behind
waits for its deadline.

## mine

A caller that ran for minutes passes `when: hold.mine` to `release` and checks
it inside `update`: the deadline is wall clock, so a laptop asleep during a
suite is enough for another process to take the ref in the meantime.

## update

`fn` gets a copy and returns the whole next record; a falsy return declines. A
`claimed` or `verifying` record without an owner deadline is refused: it would
read as dead at once. The temporary file is not named after the ref, because a
long ref would then pass `claim` and fail every `update` after its merge landed.
It is atomic within one process because it never awaits. Between two processes the
rename is not a compare-and-swap: the last writer wins.

## release

The history line is written before the unlink, and a line that cannot be written
stops the release, because that line is the record of an override. A failed
unlink therefore can leave a line for a hold that still stands.

The line also keeps `result`, the last finished run (`sha`, `at`, `failing`):
given by the caller on a green, and on a revert when the tip it returns to had
one, else taken from the record's `runs`, so what a merge failed on outlives a
hold ended by hand.

## recordResult

Written while the hold stands: a stop before the decision must not cost a second run.

## lastResult

The newest `result` of that ref at exactly that sha. A list cut by `keptNames`
is safe to compare with: a name missing from it reads as new, which reverts.
A line whose `failing` is null marks a run that decided nothing; only `unusable` reads it.

## postMergeVerdict

The sha comparison comes before green: a green from another commit clears
nothing. A run that never started (`held`, or ended before HEAD was read on
either side) has no before/after sha to compare, so only `now` is checked and
its own cause is reported; otherwise every held run would read as `head-moved`.

A non-zero exit with zero failing tests is `red-unattributed`, never a revert. A
run with no exit code was killed, so its `TOTALS` line decides nothing.

`dirty` must be the boolean `false`: `gitWorktree.isDirty` returns `{ ok, dirty }`,
so the caller passes `r.ok ? r.dirty : true`.
