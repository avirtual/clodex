# credential-sandbox

Notes for `credential-sandbox.js`: facts the code cannot state. Provable ones are tests instead.

## seatTmpDir

Measured on CLI 2.1.358, macOS: neither `TMPDIR` nor `CLAUDE_CODE_TMPDIR` on the `claude` process reaches a sandboxed
shell; an `export TMPDIR=` line in `$CLAUDE_ENV_FILE` written by a SessionStart hook does. The base is `/tmp`, not
`os.tmpdir()`, to keep unix socket paths made under it short.

## dataWriteDeny

Measured on CLI 2.1.301, macOS: a `denyWrite` entry wins over a narrower `allowWrite` inside it, so the data dir is
listed child by child minus `projects` rather than denied whole with `projects` re-allowed.

## realSocketPath

Measured on CLI 2.1.301, macOS: `allowUnixSockets` matches the socket's real path only; `/tmp/...` was refused with
EPERM where `/private/tmp/...` connected.

## buildCredentialSandbox

`allowWrite: ['/']` is there because the sandbox's default confines writes to the cwd and temp dir, which would
break worktree commits (they write the main checkout's `.git`).

## nodeSecretDirs

The node installers write under `$HOME/.config` whatever `CLODEX_DATA_DIR` or `XDG_CONFIG_HOME` say, so these paths
are built from the home dir, not the data dir. The drop-in folder holds the token itself on a checkout without
`node-secrets.js`.
