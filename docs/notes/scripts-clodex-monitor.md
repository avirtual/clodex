# scripts/clodex-monitor.js

## runWatcher

The seat-folder check arms only when `sessions/<agent>` exists at watcher start: a root without the seat layout has no such folder, and every monitor there would exit at its first poll.
