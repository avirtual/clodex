# docs/notes/merge-hold.md

## createMergeHold

One record per (repository, target ref), and the record is also the exclusive
claim: a file in any state, readable or not, blocks every other merge onto that
ref. Nothing calls the store yet except its test; the engine passes it to the
ticket methods as `deps.mergeHold`.

No function throws on a filesystem error except `owner`; each returns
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

A pid means nothing outside its pid namespace: a process in a container and one
on the host that share the repository through a mount read each other's live
owner as dead.

## update

`fn` gets a copy and returns the whole next record; a falsy return declines. It
is atomic within one process because it never awaits. Between two processes the
rename is not a compare-and-swap: the last writer wins.

## release

The history line is written before the unlink, and a line that cannot be written
stops the release, because that line is the record of an override. A failed
unlink therefore can leave a line for a hold that still stands.

## postMergeVerdict

The sha comparison comes before green: a green from another commit clears
nothing. A run that never started (`held`, or ended before HEAD was read on
either side) has no before/after sha to compare, so only `now` is checked and
its own cause is reported; otherwise every held run would read as `head-moved`.

A non-zero exit with zero failing tests is `red-unattributed`, never a revert.
