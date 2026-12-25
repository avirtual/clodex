# scripts/inspector-probe.js

## CHILD

Boots through the real `main.js` with `--clodex-electron-child=`, so the guard
under test is the shipped line and no second Clodex opens. It adds its own
`SIGUSR1` listener only when one exists already: a first listener is what stops
Node's inspector, so adding one unconditionally would make the probe pass with
the guard gone.

## probeOnce

`close` waits for every process holding the child's stdout and stderr, so an Electron helper that outlives its main process would hang the release; the pipes are destroyed `EXIT_GRACE_MS` after `exit`.

## CASES

For the packaged app the `--inspect` case also requires that no `Debugger
listening` line was printed: the guard alone refuses only after Node has opened the
port, so that line is what tells the `EnableNodeCliInspectArguments` fuse is on.

A packaged Electron 43 drops inspect flags from `NODE_OPTIONS` before `main.js` runs, so
the guard has nothing to refuse there and the app starts with no port open.
