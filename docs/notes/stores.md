# docs/notes/stores.md

## seedEnvDefaults

The `seeded` list on env-scopes.json is what makes an operator's DELETION stick.
A key absent from the global scope is written only while it is also absent from
that list, so seed-if-absent alone would restore a deleted default on the next
launch. `envScopes._load` normalizes the whole file, so it must carry `seeded`
through or every save drops it and re-arms the seeder.

The NODE_TEST_CONTEXT refusal (`refuseEnvWriteUnderTest`) keys on the userData
path — the directory holding env-scopes.json against `platformAppDataDir()/clodex`
— not on `registryDir`, so a temp userData is seeded even beside the home
`~/.clodex`. The `registryDir` rule is `seedLibraryDefaults`'s.

## envDefaults

`restore` clears the shipped keys off `seeded` and calls the seeder rather than
writing values itself, so "absent keys come back, edited ones are left alone"
has one implementation.

## refuseEnvWriteUnderTest

Shared between `seedEnvDefaults` and `envDefaults.restore` (t681): `restore`
used to clear `seeded` and save BEFORE this same refusal ran, only inside
`seedEnvDefaults`, so a refused restore still stripped the shipped keys off
the list and left the seeder re-armed for the next real launch.

## getDefaultSkillDeny

Deliberately NOT filtered against a skill catalog, unlike `getDefaultDeny` and
`getDefaultBuiltinDeny`. Skill names are cwd-dependent — a project skill exists
only under its own tree — so a name absent from the global catalog is still a
real default, and filtering would silently drop it the first time Preferences
was opened anywhere else.

A stored NON-EMPTY explicit list (no `*`) is upgraded to
`deferredSkillDeny(known − stored)` and written back once, using the
`knownSkillNames` dep `initStores` takes (the store never reaches into the
engine). Such a list was written before t918 and is a snapshot of what was known
that day, so every skill the CLI syncs afterwards arrived enabled. A stored
deferred list is returned byte-identical with no write; an explicit `[]` stays
`[]`, because it is the only shape the UI has for "deny nothing" and expanding
it would deny every later-synced skill. Without the dep — a store built by a
test or a host that has no catalog — the stored list is returned unchanged.

The upgrade is on READ, but because `defaults:setSkillDeny` returns
`getDefaultSkillDeny()` after writing, a caller storing an explicit non-empty
list gets it converted on the spot: two writes, and explicit-non-empty is an
unstorable state rather than merely an unmigrated one. That is intended —
nothing should be able to re-create the shape the upgrade exists to remove.

Blast radius on peers: `skillDenyForPeer` sends `[]` for any directive-bearing
list, so an operator whose explicit list is upgraded here stops sending that
denial verbatim to a remote peer and sends nothing. The tradeoff is t918's (an
old peer reads `!x` as a skill name); t950 is what moves this operator into it.

## safeScope

The `__proto__` / `constructor` / `prototype` denylist stays beside the
`Object.hasOwn` guards in `envScopes`. `data.workspaces['__proto__'] = {}`
sets that object's prototype instead of creating an own key, so `set` would
persist nothing and still report ok; hasOwn cannot turn that into a real write.

## persistence

sessions.json saves skip with one warning rather than throw when the file could not be read, because
kill()/the exit path/destroy() and keepwarm callbacks write it outside any IPC handler.

## copyMovedAsideAfter

The time comes from the kept file's name: a rename keeps the mtime of the damaged file's last save.

## persistStamp

Taken before the read, never after: a write landing between the two then leaves an old stamp over newer
records and costs one extra parse, where the other order would pin stale records under a current stamp.
A stat costs about 2 µs on APFS. An unreadable or absent file is never cached, so every lookup retries it.

## seedRoot

A `.seed-state.json` value of `adopted:<sha256>` marks a file that was already present, unstamped, when a ship first carried its path: the bytes are the operator's, so it is never overwritten and is reported as stranded whenever the shipped bytes differ, while a plain-hash stamp still means bytes Clodex wrote and still permits the upgrade overwrite.
An adopted file whose bytes equal the ship is re-stamped with the plain hash (no content write), which puts it on the upgrade path; a build from before `adopted:` reads such a value as a diverged stamp, which also never overwrites.
A destination `fs.accessSync` cannot write (EROFS/EACCES) is skipped with an info line and no stranded report, its seed-state left untouched: the sandbox box mounts the host library `:ro` and runs its own seed-state, so the host reconciles those files.

## clearSessionId

`setSessionId(name, null)` would push `null` into the `sessionIds` history.

## copyMovedAsideAfter and isSessionList are repeated

`restoredSessions` in headless-startable.js repeats both rules for the read-only `--startable` listing; change them together.
