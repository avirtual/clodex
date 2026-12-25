# exec-seat-wrap

Notes for `exec-seat-wrap.js`: facts the code cannot state. Provable ones are tests instead.

## seatProfile

Measured on macOS 27.3: a `sandbox-exec` path filter matches the resolved path only (`/tmp/x` never matches a file
reached as `/private/tmp/x`), so every rule is emitted at the given spelling and at the realpath of its deepest existing
ancestor. A `(regex #"...")` literal gets no escape processing — `\\.` is a backslash then any char — while
`(literal "...")` reads `\\` and `\"` as Scheme does; the two quoting paths differ for that reason.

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
