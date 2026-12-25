# scripts/host-lock-probe.js

## startHost

`close` waits for every process holding the child's stdout and stderr, so an Electron helper that outlives its main process would hang `kill`; the pipes are destroyed `EXIT_GRACE_MS` after `exit`.
