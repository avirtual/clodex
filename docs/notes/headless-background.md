# headless-background.js

## launchBackground

`exit` of a child can be emitted before the messages it sent are read; only
`disconnect` says the channel is drained. An exit with the channel still open
therefore waits `DRAIN_WAIT_MS` for it, or a refusal note would be lost.

Success is printed on the node's `running` message, not when the ack is sent: a
node whose ack wait ran out while the launcher was suspended stops itself, and
its launcher must not report a pid that is going away.

A signal that arrives while the node writes its record is handled only when the
event loop polls again. `announce` therefore sends `running` two `setImmediate`
turns later: one would run before that poll.

## takeLaunchNonce

Node itself removes `NODE_CHANNEL_FD` from the environment at startup and marks
the descriptor close-on-exec, so the nonce is the only trace of the launch a
child of the node could inherit.

## joinLaunch

The refusals of a start (token, folder lock, pid file) end in `process.exit` in
the same tick. On POSIX a small `process.send` is written synchronously, so the
note reaches the launcher; the text is in `clodex.log` in any case.

The key of the record is never sent to the launcher and is not the launch nonce:
the nonce is spent when the node is up, the key lives as long as the node.

## trimOutput

Runs only after the pid file is taken: a refused second launch shares the file
with the running node and must not empty it. The folder lock comes earlier but
holds nothing in a degraded start (`CLODEX_HOST_LOCK=off`, no `node:sqlite`).

## capOutput

Counts what goes through `process.stdout` and `process.stderr` only. A fatal
trace is written by the runtime to the descriptor and lands past the cap.
