# operator-assistant-supervisor.js

## reapOrphan

A row is killed only when its pid is alive and `kernelStartTime` equals the
recorded `startTime`; a row whose `startTime` is null (ps failed at spawn) is
dropped, never killed, since a reused pid would match any null.

## abortWith

An interrupted clodent turn reports `subtype: "success"`, `is_error: false`,
`stop_reason: null`, so `aborted` comes from the supervisor's own flag, never
from the result. The group is killed after the interrupt wait whether or not
the result arrived, so the next turn always starts a fresh process.
