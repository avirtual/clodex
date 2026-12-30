# exec-seat-wrap

Notes for `exec-seat-wrap.js`: facts the code cannot state. Provable ones are tests instead.

## seatProfile

Measured on macOS 27.3: a `sandbox-exec` path filter matches the resolved path only (`/tmp/x` never matches a file
reached as `/private/tmp/x`), so every rule is emitted at the given spelling and at the realpath of its deepest existing
ancestor. A `(regex #"...")` literal gets no escape processing — `\\.` is a backslash then any char — while
`(literal "...")` reads `\\` and `\"` as Scheme does; the two quoting paths differ for that reason.

The last matching rule wins, so the line order is the behaviour (measured on macOS 27.3). The `projects` allow follows
the data folder's deny or nothing below `projects` is writable. The deny on the `projects` entry follows that allow, or
`projects` can be renamed. The listed write denies follow it too, or a cwd inside `projects` loses the protection of its
`.git/config` and `.claude`. The per-child data entries stay in the listed denies because they also name the target of a
child that is a link out of the data folder.

Where the seat work folder is apart from the data folder, the listed denies name the data folder itself and come after
the `projects` allow, so nothing below `projects` is writable and that allow opens nothing. A `projects` that is a link
is listed by name there as well, because the data folder's rule does not reach a target outside it.

Ancestors take `file-write-unlink` plus `file-write-create`: unlink alone lets a folder or a link be put where an absent
ancestor belongs, create alone lets the ancestor be renamed away, and `file-write*` would refuse chmod and utimes too. A
`literal` rule holds one level only, so every level up to `/` is named; `subpath` would close the siblings. A rule on
`/var/...` or on a path through a link matches nothing, so each ancestor is named at its resolved parent, and each link on
the way gets its own entry, because the resolved path alone leaves the link free to be pointed elsewhere.

Two costs. The wrapped code cannot create a missing folder above a protected path (`~/.config`, `~/.config/clodex`,
`~/Library/Application Support`, a worktree's `.git/worktrees/<name>/info`). `projects` must exist before a wrapped child
starts where the work folder is not apart, or the runner's ledger and failure logs have nowhere to go.

Measured on macOS 27.3.1: without `(deny file-mount)` a disk image attaches over any existing folder that is not itself
read-denied, the data folder included; with it every attach is refused. The operation has no wildcard form: with
`file-mount*` `sandbox-exec` exits 65 and runs nothing.

Measured on macOS 27.3.1: a path with a read rule and no write rule can be renamed, or its file moved out, and is then
readable, so the read-denied filters are repeated under `file-write-unlink`. With that line for two folders, a write
below `projects` (without the data folder on the list) and `git add` plus `git commit` in a linked worktree stay allowed.

Not held: a hard link to a protected file made before the build (measured: the write through it succeeds); a link or
ancestor the host makes or changes after the build, since the profile is a snapshot of one exec; a case-only rename of a
folder on a case-insensitive volume (measured on macOS 27.3.1: allowed, and the fixed-path rules tested after it still
held under the new spelling; wildcard rules were not tested). Not measured: a mount made on the seat's behalf by a
system service.

## splitGlob

Measured on macOS 27.3.1: written as a pattern, a folder really named `[x]` is the letter `x`, and every rule below it
names another folder. `literalHeads` of `buildCredentialSandbox` says which leading part of a path is a real name. A list
entry that begins with a host folder gets both readings, since either may be what its author meant.

## ancestorFilters

From the first wildcard on, every prefix short of the whole glob is a regex anchored at both ends, the literal folders
after the wildcard included: `sandbox*/tokens/*` needs `sandbox*/tokens` held as well as `sandbox*`. No new name that
matches such a prefix can be made; with `**` before further segments that is every name below the glob's fixed part.

## dataRules

A `projects` link whose target is the data folder or a folder above it does not get that target in the allow line: the
allow follows the data folder's deny and would reopen all of it.

## seatWrapFor

Measured on macOS 27.3: `sandbox-exec` inside a `sandbox-exec` whose profile holds any deny rule fails with
`sandbox_apply: Operation not permitted`; only a pure `(allow default)` outer profile nests. The scripts that apply the
wrapper strip `CLODEX_SEAT_WRAP` from the wrapped child so nothing downstream tries to wrap again.

Measured on macOS 27.3: under any `sandbox-exec` profile, `(allow default)` alone included, `execvp` of `/bin/ps` (setuid
root) fails with `Operation not permitted` (spawnSync reports EPERM, a shell exit 126) while `pgrep`, `lsof`, `sample`,
`launchctl`, `git` and `node` run. No profile rule is added for it: a test that walks the process tree with `ps` skips
under the wrapper through `test/lib/seat-sandbox.js`, which needs both `SEAT_SANDBOX_ENV` (set by the wrapping runner
on its child) and a failed probe; `SANDBOX_SKIP_REASON` is the one reason string such a skip carries, and a full run
never accepts it (docs/tests.md).

The wrap command must exec its argument in place and keep the pid namespace: the suite lock's `orphaned`, the re-exec'd
`clodex-run-tests` parent poll and the supervisor's `kill(CLODEX_TEST_WRAPPER_PID, 0)` all take the wrapped child's
parent to be the wrapper and its pids to be the wrapper's. A forking or pid-unsharing wrap either hides a SIGKILLed
wrapper or ends every run at the first poll.
