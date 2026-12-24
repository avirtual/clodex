# docs/notes/node-secrets.md

## takeNodeSecrets

Deleting a name from `process.env` does not change `/proc/<pid>/environ`, which shows the memory the process was started with; it only keeps the name from children. Measured in a Linux container: with the `_FILE` form the node's environ holds paths only and no child of it holds a token.

It must run before `fixPathFromLoginShell` in headless-main.js, which starts the login shell and is the node's first child.

## readSecretFile

The mode is read from the open descriptor, so the file checked is the file read. `O_NONBLOCK` keeps a fifo at that path from hanging the start.

## withSeatLogin

`CLAUDE_CODE_OAUTH_TOKEN` is the seats' login, not a gate: a claude seat without it asks to log in. It goes to seats, terminal tabs and the voice engine and to no other child.
