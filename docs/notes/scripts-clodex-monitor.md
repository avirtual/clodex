# scripts/clodex-monitor.js

## runWatcher

The seat-folder poll arms only when `CMON_SEAT_BOUND` is `1`, which `runLauncher` sets from whether `sessions/<agent>` exists when `start` runs: a root without the seat layout has no such folder, and every monitor there would exit at its first poll. The launcher decides, not the watcher: the watcher boots tens of milliseconds after `start` returns, and a seat removed in that window (measured in t3180, 2-13 ms after the removal) read as "never had a seat" and leaked the monitor.

At the command's own exit the group is signalled inside the exit handler, never from a pid read back later: once the group is empty its number can be given to another process. An empty group answers `ESRCH`, which is swallowed.

A job that takes its own session after being put in the background (`perl -MPOSIX -e 'setsid(); exec @ARGV' … &`) loses to that signal when the command exits at once: 0 of 8 survived on macOS, against 8 of 8 when the launcher waits for the `setsid` first. `own_session` in `scripts/cloud-review.sh` waits through its command substitution, which ends only when the job lets go of its stdout: the job must do that after `setsid`, not before. bash `set -m` also survives, but a job that then reads the terminal is stopped.

## sendDm

Frame order rests on the host: `Transport.start` in `agent-transport.js` handles a frame on `end` and Node then closes the connection (`allowHalfOpen` is off). A host that stops closing makes every frame wait `CLOSE_WAIT_MS`.
