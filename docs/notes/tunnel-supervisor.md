# tunnel-supervisor.js

## gatesUp

`readiness.gatesUp` holds `up` back until the probe succeeds, on every spawn. An
attempt whose probe never succeeds is killed and goes through `_scheduleRestart`
like a child that died, so the backoff and the give-up cap apply to a far end where
ssh lives and nothing listens. Without it (the wire tunnel, the wirescope companion)
`up` follows the spawn.

## args

A hyphen-leading ssh destination is refused here, where the host builds the argv, and in `sshRun`; not in `sshTunnelArgv`, whose whole argv is pinned, and not in the peer store, which keeps the row so the dialog can show it.

## _setState

A status is handed over when the state or the error differs from the one last handed over, not once per attempt: each call can make the host re-resolve its peers and send to every window.
