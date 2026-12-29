# docs/notes/desktop-host-lock.md

## createDesktopHostLock

The dialog is the synchronous `showMessageBoxSync` so that nothing else in the
`whenReady` callback can run before the folders are held.

`app.exit` does not stop JavaScript at once: it closes the windows, and their
`closed` handlers run. `beforeExit` lets `main.js` set `appQuitting` first;
without it each closing window would drop its workspace from the restore set, a
store write by a host that has just lost the folder.

`main.js` returns when `take()` is false, before `initLog`: a refused copy must
not rotate the running host's log.

## consumeOverride

The relaunch after a restart starts from `process.env`, so an override lasts
for one start: the relaunched app takes the lock again.

## refuseStart

No Try Again: the refused value comes from this process's environment, so a
second try would read the same one.
