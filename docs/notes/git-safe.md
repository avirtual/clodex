# git-safe.js

## safeGitArgs
Neutralised on every call: `core.fsmonitor`, `core.hooksPath`, `diff.external`, `core.sshCommand`, `core.pager`, `log.showSignature`, `commit.gpgSign`, `tag.gpgSign`, `gpg.program`, `gpg.ssh.program`, `gpg.x509.program`, `gpg.openpgp.program`, `merge.verifySignatures`, `core.alternateRefsCommand`, submodule recursion (`diff.ignoreSubmodules`, `status.submoduleSummary`, `submodule.recurse`, `fetch.recurseSubmodules`, `push.recurseSubmodules`), the `ext` and `git` protocols, `credential.helper` (reset, then the operator's system/global helpers re-added) and `core.askPass`; `--no-ext-diff --no-textconv` on diff/show/log, `--ignore-submodules=all` on status/diff, `--upload-pack=git-upload-pack` on fetch/pull/ls-remote and `--receive-pack=git-receive-pack` on push.
`-c remote.<n>.uploadpack=` does not override a repo-local value (git 2.52 keeps the first and warns "more than one uploadpack given"), so the pack programs are pinned by the subcommand flags instead.
In a partial clone, `diff`/`log`/`status` lazily fetch missing blobs through a child fetch that gets the `-c` prefix but not `--upload-pack`, so a repo-local `remote.<n>.uploadpack` runs; `-c remote.<n>.promisor=false`, `-c remote.<n>.partialclonefilter=` and `-c extensions.partialClone=` (empty or `none`) do NOT stop it, `--no-lazy-fetch` does (measured git 2.52), so the prefix leads with it. It needs git 2.45+; older git exits 129 on the unknown option.

`git status`/`git diff` recurse into a populated gitlink and the child git runs the nested repo's own clean filter, which `driverOverrides` never sees (it reads only the top repo's config); `--ignore-submodules=all` also hides a gitlink whose commit moved.
`git add` ignores `diff.ignoreSubmodules` and `submodule.recurse`: `add -- <gitlink>`, update-mode add and a glob pathspec matching the gitlink (with or without `--literal-pathspecs`) still run the nested repo's clean filter; restore, reset, checkout and `commit -m` do not (measured, git 2.52).
`fetch --all` (and `fetch.all=true`, git 2.44+) spawns one child `git fetch <remote>` per remote without forwarding `--upload-pack`, so `fetch.all=false` is pinned and Workbench's `remoteOp` fetches each remote by name.
With no operator `core.askPass`, the pinned empty value also stops git falling back to `SSH_ASKPASS` for an https password prompt.
`core.sshCommand=` (empty) breaks every ssh fetch/push with "fatal: unable to fork" (git 2.52), so the fallback is `ssh`; `GIT_SSH_COMMAND` in the env still wins over it.
`-c core.gitProxy=` (or `=none`) does not override a repo-local `core.gitProxy`: git keeps the first value it reads and `-c` is read last (measured git 2.52), so `protocol.git.allow=never` blocks git:// instead.
`protocol.ext.allow=never` also blocks a repo-local `url.<x>.insteadOf` that rewrites a normal remote to `ext::` (measured git 2.52), so `protocol.allow=user` is not needed.
`-c diff.external=` alone did not stop a planted `diff.external` on `git diff HEAD` (git 2.52); `--no-ext-diff` is what stops it.
`core.alternateRefsCommand=` (empty) makes git print "cannot run" and drop the alternate's haves, and a plain `for-each-ref` value gets the alternate path appended as a ref pattern and lists nothing; the trailing `#` swallows that argument, so the pinned value lists what the default does (measured git 2.52).

## lazyFetchPrefix
Runs `git --version` on the first `safeGitArgs` call, not at require time: the hosts require git-safe before `fixPathFromLoginShell`, and the launchd PATH would find a different git than the one later spawns run.
A failed probe (timeout, ENOENT) is not cached: the next call probes again, so one slow first spawn cannot turn the option off for the process.
git < 2.45: lazy fetch is not blocked, since no argv option stops it there; both Dockerfiles fail their build below 2.45.

## driverOverrides
Blanks repo-local `merge.<n>.driver` as well as filters; an empty driver makes `git merge` report "cannot run" and leave a conflict instead of running it.
A driver, hook or (next to an include) branch name containing `=` cannot be blanked: git splits a `-c` argument at the first `=`, so `-c filter.a=b.clean=` sets the key `filter.a` instead; a call that makes the lookup is refused. So is a name with bytes that are not UTF-8: node decodes them to U+FFFD, and the override would name another key.
An empty name (`[filter ""]` with the attribute `filter=`) is a driver git runs, and a name may hold a carriage return or U+2028 (measured on 2.52 and 2.54), so the key patterns take both.
An empty `filter.<name>.clean`/`smudge`/`process` makes git skip the driver instead of running it.

## operatorGitConfigFor
Measured on Apple Git 2.54 (Apple Git-157): the Xcode-shipped gitconfig that sets `credential.helper=osxkeychain` reports scope `unknown`, so `OPERATOR_SCOPES` includes it.
Cached per cwd for the process lifetime and never invalidated: a change to the operator's `core.hooksPath` or `core.sshCommand` takes effect after an app restart, and a value from an `includeIf "onbranch:…"` file stays the one resolved at the first lookup.
Measured on git 2.52: `git config --show-scope` reports a file pulled in by an `includeIf` in the global config as `global`, and one included from `.git/config` as `local`.

## repoFilterNames
`git config --local --get-regexp` skips `include.path` files unless `--includes` is given, and `--local` fails outside a repository (which would break `initRepo`'s `git init`), so the lookup reads every scope with `--show-scope` and keeps the names not in system or global scope.
One process reads drivers, hooks, include keys and `branch.*` together; `conditionalFiles` adds processes only in a repo whose own config has an `includeIf`.

## HOOK_KEY_RE
Git 2.54 also runs hooks from config (`hook.<name>.command` with `hook.<name>.event`), whatever `core.hooksPath` says. Measured on Apple git 2.54.0: a repo-local one ran through this module on ref writes, commit, checkout, merge, fetch, push, revert and worktree add, and `post-index-change` also on add, status and diff. Git 2.52 has no such feature and ignores the keys.
2.54 has no switch for all config hooks and no environment variable; `hook.<name>.enabled=false` is the documented off switch and a `-c` value wins over the file, so `driverOverrides` passes one per name with a repo-local `command` or `event`.
A `[hook]` section with no name, and `[hook ""]`, are both hooks with an empty name; `hook..enabled=false` disables either (measured).
The operator's system and global hooks keep running, except one whose name the repo reuses: git keeps the last `command` it reads, so that name would run the repo's command.
Not covered (measured on 2.54): a push to a remote that is a local path runs the receiving repo's hooks, from config and from its hooks directory, because git clears the `-c` overrides for `receive-pack`, and a repo's own config can name itself as that remote; `git add -- <gitlink>` runs the nested repo's `post-index-change` hook.

## conditionalFiles
`git worktree add` starts child gits inside the new tree, where an `includeIf` (`gitdir:`, `onbranch:`) that did not match at lookup time can match, so the files behind every repo-local `includeIf` are read whether or not it matches (measured on 2.52 with a filter, on 2.54 with a hook).
Origins are printed relative to the worktree top, not to `-C`, so the read passes `--git-dir` as an absolute path. Paths are joined without normalising: `link/../x` must resolve as git's own open does.
`--type=path` is not used: it strips an `:(optional)` prefix that an include takes literally.

## INCLUDE_KEY_RE
A merge can write a file that the repo's config includes, and a git that starts after the write reads it as new config: a hook in it ran on 2.54, a filter in it on 2.52 and 2.54. In a repo with a local include, `NO_CHILD_GIT_AFTER_MERGE` and one blank `branch.<name>.mergeoptions=` per name stop the ones the repo's config can ask for (measured on both):
- `git maintenance run --auto`: `maintenance.auto`. Such a repo gets no automatic gc from Clodex's calls.
- `git merge-resolve` and the other script strategies: `pull.twohead`, or `-s` in `branch.<name>.mergeOptions`. A `-s ort` at the call site adds to that `-s` instead of replacing it.
- `git stash apply`: `merge.autoStash`, `pull.autoStash`, `rebase.autoStash` (read by `pull` when `pull.rebase` or `branch.<name>.rebase` is on), or `--autostash` in `mergeOptions`. `pull.autoStash=false` alone wins over the other two on a pull (measured on 2.54); `rebase.autoStash` is pinned for a git that has no `pull.autoStash`. With autostash off, `pull --ff-only` on a dirty tree is refused when rebase is configured, and a merge over a dirty file is refused as git does by default. The operator's own autostash is off in such a repo too.

`git revert` ran its built-in strategy with `pull.twohead = resolve` and started no child git, so it needs no pin; nor do `checkout`, `worktree add` and the workers of a parallel checkout, which ran neither hook nor filter from a file they had written.

## DRIVER_FREE_OPTIONS
The commands and options for which `safeGitArgsFor` skips the `repoFilterNames` process; every other override still applies. An option not listed keeps the lookup, so an option a later git adds does too.
Checked on git 2.52 with planted filter, textconv, merge driver, gpg and alternate-refs commands under `GIT_TRACE`: the listed forms start no child process.

| command | kept out | why |
|---|---|---|
| `rev-parse` | `--show-superproject-working-tree` | starts `git ls-files` in the parent repo |
| `merge-base` | `--fork-point`, `--octopus`, `--independent` | no caller; none started a child when tried |
| `for-each-ref` | `--sort`, any `--format` atom but `%(refname)` and `%(refname:short)` | `%(describe)` starts `git describe`, `%(signature)` starts gpg, as a format or as a sort key |
| `symbolic-ref` | writes: two operands, `-d`, `-m` | a write runs the `reference-transaction` hook, see `update-ref` |
| `rev-list` | `--pretty`/`--format`, `--alternate-refs`, `--show-signature`, `--stdin`, `--filter`, diff options | `%G?` starts gpg, `%(describe)` starts `git describe`, `--alternate-refs` runs `core.alternateRefsCommand`, `--show-signature` starts gpg, `--stdin` feeds in arguments the argv check never sees, `--filter` has no caller; `-p`, `-G` and `--remerge-diff` are refused by git today |
| `commit-tree` | `-S`/`--gpg-sign` and its abbreviations, `-F` | `-S` starts gpg; `-F` has no caller |
| `ls-tree` | `--format` and the rest | no caller |

`update-ref` is not listed: the operator's own `core.hooksPath` stays in force, so its `reference-transaction` hook runs, and a git that hook starts inherits the `-c` overrides; without the lookup that git runs the repo's clean filter (measured git 2.52 and 2.54). A null `core.hooksPath` is no proof of no hook, see HOOK_KEY_RE.
Raw git 2.54 with a config hook planted for every event fires none of them for the listed forms, nor for the `rev-parse`, `symbolic-ref`, `merge-base` and `log -1` reads that call `safeGitArgs` directly without a lookup.
`cat-file` is not listed: `--textconv` and `--filters` run drivers.
A leading `-c` or `-C` from the caller keeps the lookup, except the whole `RUNNER_PREFIX`: the literals of `RUNNER_CONFIG` in `suite-snapshot.js`, in that order, which name no command. Change the two together, or the snapshot's reads go back to a lookup each.

## neverRunsDriver
An option's value that starts with `-` (a commit message, say) is read as an unknown option and keeps the lookup.
