# plugins/workbench/git-scm.js

## fetchEachRemote
`git fetch <name>` expands a `remotes.<name>` group before it looks up a remote of that name, and a multi-remote fetch's child processes do not get `--upload-pack`, so a remote that shares a group's name is skipped.
The group keys are re-read before each fetch, but a seat that can write the repo's config can still add a same-named group between that lookup and the fetch; the window is milliseconds, not closed.

## pushPlan
A push to a local path runs the receiving repository's hooks and `core.alternateRefsCommand` (and `hook.<n>.command` on git 2.54); no `-c` or `core.hooksPath` reaches the receiving side (measured git 2.52 and 2.54), so the push asks first.
Every push names the remote that was checked, and one with only network destinations carries `protocol.file.allow=never`, so a config rewritten between the check and the push cannot turn it into a local one. A confirmed push has no such pin, and none covers a swap to another helper: a seat that can write the repo's config can change the destination in that window, which is milliseconds.
A remote sharing a `remotes.<name>` group's name is refused, in case a later git expands groups on push as fetch does.

## helperTarget
For `<name>::<address>`, an unknown `<name>://` and `remote.<n>.vcs`, git runs `git remote-<name>`; the push asks, naming that program. `ext` and `fd` are refused: their address is itself a command or a descriptor.
A `remote.<n>.vcs` with a slash (`q/evil`) runs the file `git-remote-q/evil` from the repository, and a repo-local `alias.remote-<name>` (on git 2.54 also `alias.remote-<name>.command`) runs when no such program is installed (measured git 2.52 and 2.54), so both are refused: the name in the question would not be what runs.

## pushUrls
`git remote get-url --push` answers "No such remote" for a remote defined in the global config, a path used as the branch's remote and `.`, all of which `git push` accepts; `git remote show -n` resolves every one, legacy `.git/remotes` files included, without contacting the remote.
Its output is unescaped and a config value may hold a line break, so the remote name or fetch URL can print forged `  Push  URL: ` and `  HEAD branch` lines ahead of the real ones; git's own HEAD line comes after every real push line, so the slice ends at the last one and anything else inside it refuses the push.

## NETWORK_URL_RE
Git compares its built-in schemes case-sensitively: `SSH://` runs `git remote-SSH`, which a repo-local `alias.remote-ssh` answers when that program is missing.

## pushRemoteName
`%(push:remotename)` is empty when no setting names a remote; `git push` then takes the sole remote, else `origin` (measured git 2.52 and 2.54).

## receivingRepo
The suffix order is `git-receive-pack`'s own (`enter_repo`), and `rev-parse --resolve-git-dir` applies its validity check, so the path shown is the repository git opens.

## nestedRepos
`git add` on a tracked gitlink runs `git status` inside the nested repository: its clean/process filter runs, and on git 2.54 its `hook.<n>.command`. The first add of an untracked nested repository runs nothing; it is asked about anyway, because it is a tracked gitlink from then on.
