# credential-sandbox

Notes for `credential-sandbox.js`: facts the code cannot state. Provable ones are tests instead.

## seatTmpDir

Measured on CLI 2.1.358, macOS: neither `TMPDIR` nor `CLAUDE_CODE_TMPDIR` on the `claude` process reaches a sandboxed
shell; an `export TMPDIR=` line in `$CLAUDE_ENV_FILE` written by a SessionStart hook does. The base is `/tmp`, not
`os.tmpdir()`, to keep unix socket paths made under it short.

## dataWriteDeny

Measured on CLI 2.1.301, macOS: a `denyWrite` entry wins over a narrower `allowWrite` inside it, so the data dir is
listed child by child minus `projects`, where the seats' task files are there, rather than denied whole with `projects` re-allowed.

With a work root apart nothing below the data dir has to stay writable, so `buildCredentialSandbox` lists the dir itself.
The rows of its entries stay beside it: a row also reaches the target of an entry that is a link out of the dir, which
the dir's own rule does not, and `projects` gets such a row unless its target holds the work root.

## closesDataFolder

macOS only: the CLI's Linux sandbox was never measured with the data folder listed ahead of absent rows below it.

## realSocketPath

Measured on CLI 2.1.301, macOS: `allowUnixSockets` matches the socket's real path only; `/tmp/...` was refused with
EPERM where `/private/tmp/...` connected.

## buildCredentialSandbox

`allowWrite: ['/']` is there because the sandbox's default confines writes to the cwd and temp dir, which would
break worktree commits (they write the main checkout's `.git`).

## WORK_ROOT_HOLD

Measured on CLI 2.1.358, macOS: a `denyWrite` name that does not exist is still refused and holds its ancestors against
rename and removal. Nothing creates this file; its row is what keeps a seat from moving the work root away.

## nodeSecretDirs

The node installers write under `$HOME/.config` whatever `CLODEX_DATA_DIR` or `XDG_CONFIG_HOME` say, so these paths
are built from the home dir, not the data dir. The drop-in folder holds the token itself on a checkout without
`node-secrets.js`.

## repoGitDirs

The last row, `clodex` below the common git folder, protects Clodex's own records there: merge holds with their history
and merge candidate owners. Only host code writes them (`merge-hold.js`, and `team-tickets.js` at the path
`candidateOwnerFile` in `git-worktree.js` names), so nothing a seat runs needs the folder writable. It is listed while
absent because a host makes it at the first merge. A linked tree's own git folder has no such row: nothing lives there.
The refs, index and objects stay writable, or a commit in a worktree fails.
