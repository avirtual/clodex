# test/lib/prompt-regen-fixture.js

## mkManager

`fs.watch` is stubbed: closing a real watcher on macOS blocks the event loop on
FSEvents, measured at 2.5 to 4.2 s per close on a host at load 42. No test
built on this fixture reads a ctx event.

## settle

The timer at zero is an ordering barrier, not a wait: the manager's
continuation timer is also zero, was armed earlier, and so fires first.
