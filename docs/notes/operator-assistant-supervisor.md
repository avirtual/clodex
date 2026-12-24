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

## createTurnClock

The stop is `TURN_TIMEOUT_MS` after the last progress line, and a call the host is still answering counts as progress until the limit it was granted (`ctl.extend`; before that, the socket's own `INTENT_SOCKET_TIMEOUT_MS`). The margin after a granted limit is therefore the same 180 s, and it must stay above the CLI's own retry period: Claude Code 2.1.355 was measured at 176.0 s (529) and 177.3 s (plain 429) for its 10 retries.

`hostCall` keeps the clock of the turn it began in, so a call that ends after that turn was stopped cannot move the next turn's stop.

## TURN_CEILING_MS

The longest wait the host grants plus one `TURN_TIMEOUT_MS` before it and one after it: 840 s. The process's own `turnTimeoutMs` is set above it, or a turn would end there without a reason the operator can read.

## proxyBase

Routing through wirescope adds no place the key is written: the proxy stores
every request and response header through `_safe_headers`
(vendor/wirescope/proxylab/core.py), which writes `authorization` and
`x-api-key` as `<redacted>`.

clodent (0.11.0, 0.12.0) reports a refused or reset connection, after its own retries, as
a result with `is_error: true` and `api_error.type: "network_error"` (message such as
`fetch failed` from undici); behind Clodex's port it is the port's own 502 (`RELAY_LOST_RE` in operator-assistant-proc.js). `turn` restarts on these two shapes only.
`CLAUDE_CODE_GATEWAY_HINT_HEADERS` is not read by clodent, so it is not set.

## dropRow

A backend switch starts the next supervisor on the same `proc.json` while the old one's processes are still closing, so a supervisor that is `over` removes its own row by pid and never writes the whole file.

## openRelay

The route written to the log is the wirescope one, never the relay's `url`: that holds the port's token. A backend asks for the relay with `relayed`, and says with `quota: false` that its answers belong to no plan.

## routeFailed

A failed connection alone does not stop a turn: the CLI's first retries ride out a restart of wirescope, and the port also reports a connection broken in the middle of an answer. The turn is stopped only if the proxy check fails too, `ROUTE_LOST_MS` later. Clodex's port lives in the same process as the supervisor and is closed by nothing while it runs, so the loss of wirescope is the only one to look for.
