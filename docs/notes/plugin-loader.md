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
plugin's own id into `plugins`, making picking a template GRANT it. It lives in
plugin-prompt-refs.js because the template editor qualifies the file it opens the
same way, and a page cannot load the loader.

## writeBundleFile

Independent refusals, in this order: an unknown kind (looked up as an own key,
since `constructor` and its like are found on any object literal); a stem that
fails the name rule; a `.clodex-source.json` sidecar, which refuses a fetched
plugin by repo; `editable`, which refuses a plugin outside the user root;
`insideDir` on the assembled path; then containment of what the path leads to on
disk. The parent folder is resolved to its real path and must be the plugin
folder or below it, and an existing target must be a regular file, so a link in
the target's own place is refused even when it points inside the plugin. A
registered plugin is itself a link: its root is resolved the same way, so it
stays editable.

The write replaces the file by a rename, so a second hard link to it keeps the
old bytes and the file always ends with mode 0600.

A `templates` file that is there and does not parse to an object is refused: the
fields the form does not own could not be read from it and would be lost.
A new `templates` text that is not a JSON object is refused as well: it would
replace a good file and then lock it, by the rule above.

For a path `isTemplateFile` knows, the engine's `fetchFilePeek` and `fetchFileDiff`
remove the credentials of the proxy address (`createPluginTemplateView`), so the local
`file:peek` and `file:diff` and the peer `filePeek` and `fileDiff` all answer without
them. The library and team template file views and plugins' own file readers do not.
The peer wire has no write; its viewer's `file:write` refuses a peer seat.
A save sends that shown address back, so the merge over the
prior file restores the credentials, from the present file first and from the row
read at load second (`overPriorPluginTemplate`). The file tab's `file:write` restores
them from the present file (`keptTemplateFile`). Neither looks further, as a library
or team save does: the operator's own credentials from the settings, a session or
another template would land in a folder that is often a shared git checkout. A restored
value is used only when it holds credentials, so a bare address stays as typed.

The desktop and a node's web page use the same call with the same limits; a page
needs the right to write to terminals (`viaOperator` in ipc-handlers.js).

When an edit takes effect, on the desktop and on the web page alike: the write
re-reads nothing. The bodies a seat gets are the ones `discover` read when the
plugin was loaded; a Re-scan (desktop only, and not for a plugin marked as needing
a restart) re-reads them, and so do switching the plugin off and on and a restart
of the app or node. After that a seat gets them at its next start, and a Claude
seat gets a changed append prompt already at its next clear or compact. One
exception: a Claude or Clodent seat is given its system prompt as a path into the
plugin folder, so an edit of a system prompt already listed at that load reaches
it at its next start with no Re-scan. The editors, the template editor included,
open on the file as it is on disk, so a second edit before a Re-scan keeps the
first.

## isPluginCode

A manifest may name any file in the plugin folder as its engine, renderer or seat
binary, a bundle file included, and a link inside the plugin can put a bundle
folder over the plugin root. Containment allows both, so the write also refuses a
target that is one of those files, `manifest.json`, `package.json` or
`.clodex-source.json`, which would mark the plugin as fetched. The compare ignores
case because the macOS file system does. A code path that is a link leading nowhere
has no place to compare with, and a save could create the file it points at, so
every save into that plugin is refused until the link is repaired. A code file that
is only absent has a place and does not do this.

## isTemplateFile

Reads folder names only, not `discover`, which would read every bundle and log its
problems on each look at a `.json` file. A plugin that is off, broken or shadowed
counts too.

## realPathOf

Answers `null`, never a guess, when a component exists and cannot be resolved (a
link that leads nowhere, a loop): treating it as missing would let the later
`mkdir` or write follow it.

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
