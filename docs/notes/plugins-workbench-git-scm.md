# plugins/workbench/git-scm.js

## fetchEachRemote
`git fetch <name>` expands a `remotes.<name>` group before it looks up a remote of that name, and a multi-remote fetch's child processes do not get `--upload-pack`, so a remote that shares a group's name is skipped.
The group keys are re-read before each fetch, but a seat that can write the repo's config can still add a same-named group between that lookup and the fetch; the window is milliseconds, not closed.

## pushPlan
A push to a local path runs the receiving repository's hooks and `core.alternateRefsCommand` (and `hook.<n>.command` on git 2.54); no `-c` or `core.hooksPath` reaches the receiving side (measured git 2.52 and 2.54), so the push asks first.
Every push names the remote that was checked, and one with only network destinations carries `protocol.file.allow=never`, so a config rewritten between the check and the push cannot turn it into a local one. A confirmed local push has no such pin: a seat that can write the repo's config can swap the path in that window, which is milliseconds.

## pushUrls
`git remote get-url --push` answers "No such remote" for a remote defined in the global config, a path used as the branch's remote and `.`, all of which `git push` accepts; `git remote show -n` resolves every one, legacy `.git/remotes` files included, without contacting the remote.

## pushRemoteName
`%(push:remotename)` is empty when no setting names a remote; `git push` then takes the sole remote, else `origin` (measured git 2.52 and 2.54).

## receivingRepo
The suffix order is `git-receive-pack`'s own (`enter_repo`), so the path shown is the repository git opens.

## nestedRepos
`git add` on a tracked gitlink runs `git status` inside the nested repository: its clean/process filter runs, and on git 2.54 its `hook.<n>.command`. The first add of an untracked nested repository runs nothing; it is asked about anyway, because it is a tracked gitlink from then on.
