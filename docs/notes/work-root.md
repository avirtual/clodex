# work-root.js

## checkWorkRoot

`home-or-root` is asked first, so the home folder answers with that key and not
with `above-data`, which is true of it as well.

`isUnder` and `realish` come from `seat-import.js`. `canonicalFolder`
(`headless-control.js`) does not fit: it takes no `fsImpl`, and its
`realpathSync.native` returns the on-disk letter case, which would hide what the
`platform` option decides.

A protected glob is compared by its whole segments before the first glob
segment, so a `name*` entry protects the folder that holds it. Pattern characters
count only after the longest of the entry's `literalHeads`: `*`, `?` and `[` are
legal in the name of the operator's own folder.

A link that `realpath` cannot resolve is refused as `link`, at the root or above
it: `realish` steps over such a link, so the overlap answers would be about the
wrong place, and the target can be made later inside the data folder.

The walk for host lock files stops at the home folder. A data folder below the
candidate is not found this way.

## prepareWorkRoot

It makes the last path part only, mode 0700. A missing parent is refused, never
created: for an override it is the operator's folder, and its absence can be a
disk that is not mounted. This is the host's one write at the root.

What is there is then validated, also when the host did not make it: a real
folder and no link, owned by the host's user, no write bit for group or others,
and `checkWorkRoot` again, since the answer before the `mkdir` was about a path
that did not exist. That check also runs first, so nothing is made in a refused place.

The host never repairs the folder: no chmod, chown, rename or removal, and no
other folder in its place. A folder with the wrong owner or mode may already hold
what somebody else wrote, and a fallback would spread one ticket over two places.
The operator repairs it and `recheckWorkRoot` sees that without a restart.

## resolveWorkRoot

An override that is changed later is another move: the root is a new folder, and
Clodex does not move the files of the old one.

The two failures differ on purpose. An override that overlaps refuses the start;
one that `prepareWorkRoot` refuses starts with `usable: false`, because the
operator can repair that while the host runs.

`noteWorkRoot` marks a reason as noted only after the note was written.

The layout line at start names what is in use: `apart` for a split root, since
engine.js has `seatFolderSplit` on, and `one folder` in a box without an override.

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

It never passes `workRoot` either: with it the list holds a name inside the
root, and `checkWorkRoot` would refuse every root as `protected-path`.
