# work-root.js

## checkWorkRoot

`home-or-root` is asked first, so the home folder answers with that key and not
with `above-data`, which is true of it as well.

`isUnder` and `realish` come from `seat-import.js`. `canonicalFolder`
(`headless-control.js`) does not fit: it takes no `fsImpl`, and its
`realpathSync.native` returns the on-disk letter case, which would hide what the
`platform` option decides.

A protected glob is compared by its whole segments before the first glob
segment, so a `name*` entry protects the folder that holds it.

The walk for host lock files stops at the home folder. A data folder below the
candidate is not found this way.

## resolveWorkRoot

`CLODEX_WORK_ROOT` is deleted from the env it was read from, whatever its value:
a seat's tests start hosts on temp folders, and an inherited override would put
their work roots inside the operator's folder. An env scope can name it too, so
`_createReserved` also deletes it after the scope merge.

Unlike `CLODEX_HOST_LOCK`, which lasts for one start, it is a lasting setting.
Electron's relaunch starts from `process.env`, so both desktop relaunches call
`restoreWorkRootEnv` first; without it a restart would move to the default
without a word. A headless restart exits for a supervisor, whose env still has it.

`seatProtectedPaths` never passes `inBox`: in a box `buildCredentialSandbox`
returns no path lists, and an override there is checked like any other.
