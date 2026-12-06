# bash-live

Notes for `bash-live.js`: facts the code cannot state. Provable ones are tests instead.

## `tasksDirFromScratchpad` / `tasksDirFor`

The tasks dir comes from the payload's `scratchpad_dir` (its sibling), never `os.tmpdir()`:
on macOS `TMPDIR` is `/var/folders/<hash>/T` while the CLI writes under `/private/tmp`.
Realpath'd too: `lsof` reports the resolved form, `/tmp` is a symlink.

## `psArgvEncode` / `argvNeedle`

`ps` does not print argv raw. Measured byte-exactly with xxd on macOS 15: `\n` prints as
the four characters `\012`, `\t` as `\011`, other bytes below 0x20 as caret notation, 0x7f
as `^?`. Backslash is NOT escaped, so the encoding is not injective -- `a\012b` and a real
newline print identically. Encoding the known command forward is exact, hence that round.

Ownership is fd 1: the child shell's stdout IS the `.output` file, verified with `exec
9>&1; lsof -a -p $$ -d 9 -Fn`. Through a PTY a bare `ps -ax` truncated a 3000-char argv to
72 characters, hence `-axww`.

## `defaultResolveOwners`

`lsof -p <list>` exits 1 when ANY pid in the list has already gone -- the normal case on an
~800-process box -- and the pids that did resolve are on stdout regardless. Narrowing on the
`ps` output first took 786 pids to 1.

## `assign`

Dedupes on the FILE, not the pid: a subshell that forks without exec'ing keeps its parent's
argv, and both pids then hold fd 1 on the same `.output`. Calls with identical command text
share one needle and pair by start order instead. Creation time is `birthtimeMs` (200
back-to-back pairs here were strictly ordered; macOS 15 APFS, sub-ms). Measured live, a call's
own `.output` was born 9.8ms AFTER its PreToolUse `startedAt` while other calls' files sat tens
of seconds before it -- that gap is what rejects a file older than the caller. Where birthtime
is absent `mtimeMs` substitutes and orders by LAST WRITE, so a stale same-text call still
writing looks freshly born and that membership test weakens to nothing.

Each probe is ~26ms of SYNCHRONOUS work on the Electron main thread, so `PROBE_BACKOFF_MS` stops
a never-resolving call paying that twice a second (5.2% -> 0.30% duty cycle over 5 minutes).

## `BIRTH_SKEW_MS`

Linux file times come from the coarse kernel clock and can trail `Date.now()` by one tick (1, 4
or 10ms by HZ); in a Docker Desktop VM 12 of 2000 files were born before the preceding
`Date.now()`, worst 0.44ms. A refused birthtime never changes, so without the slack the call
stays unresolved for its whole window. 20ms is twice the coarsest tick and still far below the
tens of seconds a stale file sits before a new call.

## `isGone`

`fs.watch` can drop an unlink notification ENTIRELY, not merely deliver it late: with four
write+unlink loops running alongside, 0 events arrived in 15s, at a 200ms poll as well as a
10ms one, while raw `fs.watch` in isolation lost 0 of 10. `retire` is reachable only from that
event, so before this probe a vanished file left the row `finished: false` forever -- and since
`FINALIZED_GRACE_MS` counts from `finishedAt`, the grace never started and the row leaked
rather than expiring. Reconciling in `read` puts finalize latency at 0-1ms idle and under churn
alike. Only ENOENT/ENOTDIR count as gone: EACCES and EIO mean unreadable, not finished.
