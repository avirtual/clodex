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

## proxyBase

Routing through wirescope adds no place the key is written: the proxy stores
every request and response header through `_safe_headers`
(vendor/wirescope/proxylab/core.py), which writes `authorization` and
`x-api-key` as `<redacted>`.

clodent 0.11.0 reports a refused or reset connection, after its own retries, as
a result with `is_error: true` and `api_error.type: "network_error"` (message such as
`fetch failed` from undici); that is the only shape `turn` restarts on.
`CLAUDE_CODE_GATEWAY_HINT_HEADERS` is not read by clodent, so it is not set.

## dropRow

A backend switch starts the next supervisor on the same `proc.json` while the old one's processes are still closing, so a supervisor that is `over` removes its own row by pid and never writes the whole file.
