# tunnel-supervisor.js

## gatesUp

`readiness.gatesUp` holds `up` back until the probe succeeds, on every spawn. An
attempt whose probe never succeeds is killed and goes through `_scheduleRestart`
like a child that died, so the backoff and the give-up cap apply to a far end where
ssh lives and nothing listens. Without it (the wire tunnel, the wirescope companion)
`up` follows the spawn.
