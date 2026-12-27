# docs/notes/plugin-loader.md

## readBundle

`unreadable` separates a read that FAILED from content that is absent — only
the first means a permission error, not a deletion. Set for the directory
listing AND each per-entry read, so one bad `SKILL.md` gives a SHORT list, not
a blanked record. `ENOENT` never sets it — a real absence.

## rescan

The bundle refresh is gated on neither-moved, readable, AND not already
`restartRequired` — the last covers a same-dir same-version `applyUpdate`,
which sets it itself since a commit-pinned update need not bump the version.
All three keep a require-cached OLD engine, so refreshing content would pair
fresh skills with it; refreshing an unreadable listing would blank a record.

## namespaceTemplateRefs

An already-namespaced ref is left alone: a plugin may name ANOTHER plugin's
prompt, so rewriting is conditional on the absent colon. It also merges the
plugin's own id into `plugins`, making picking a template GRANT it.

## writeBundleFile

Three independent refusals: a `.clodex-source.json` sidecar refuses a fetched
plugin by repo; `editable` refuses a plugin outside the user root
even for a legal stem; `insideDir` re-checks the assembled path, so a stem
that slipped the name regex still cannot land outside the plugin's own
directory.

## mkFetchDir / fetchAndValidate / renameOrCopy / applyUpdate

Fetch temp dirs sit under `os.tmpdir()`: `discoverRoot` filters only `.old-*`
dot-entries (verified by probe), so one under the plugins root would scan as
broken. `fetchAndValidate` renames the extracted dir to the manifest's own id
— GitHub's top dir is `owner-repo-<sha>`, not what `validateCandidate` wants.
`renameOrCopy` falls back to `cpSync` only on `EXDEV`. `applyUpdate` moves the
old copy aside before the rename-in; on a later failure the possibly-partial
target is removed before the old copy is renamed back, claiming "restored"
only if that rename succeeds.

## discoverRoot

An unmet `requires` goes to `status().skipped`, not `problems`: the plugin is listed in the dialog on purpose, and the web Plugins menu counts `problems` and lists each as not loaded. `validateCandidate` refuses the same case by name because an install that then vanishes is worse than a refusal.

## watchLateFailures

`uncaughtExceptionMonitor` is the one process event a listener can join without changing what happens next: the hosts' own `uncaughtException` handlers and the default crash still run. The `WeakSet` is there because main.js's handler rethrows, and a second sighting of the same error must not be a second strike.

## pluginOfStack

Frames carry the realpath of the module (`require` resolves symlinks), so the match is against `resolveDir(rec.dir, true)`, not `rec.dir`; under macOS's `/var` → `/private/var` link the plain dir never matched.

## loadOne

The `_loading` mark is written before the require and removed in `finally`; a mark still present at the next `loadAll` is the only trace a hang, a `process.exit` or a crash leaves, so `countUnfinishedLoad` must run before any plugin is loaded. A late throw restores the strikes the successful load had just cleared (`loadedAt[id].cleared`), or the count could never pass one.
