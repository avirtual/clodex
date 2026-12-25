# scripts/clodex-monitor.js

## runWatcher

The seat-folder poll arms only when `CMON_SEAT_BOUND` is `1`, which `runLauncher` sets from whether `sessions/<agent>` exists when `start` runs: a root without the seat layout has no such folder, and every monitor there would exit at its first poll. The launcher decides, not the watcher: the watcher boots tens of milliseconds after `start` returns, and a seat removed in that window (measured in t3180, 2-13 ms after the removal) read as "never had a seat" and leaked the monitor.
