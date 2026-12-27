# docs/notes/session-manager-wake.md

## _seatAwaitsNothing

A plain passive entry never starts a turn; a ride does (`_deliverRide` → `_flushDueRides`).
Every production ride targets a lead.

## _armRebootNoticeRetry

The restore pass runs only after the whole workspace is up, so a seat can drain and write its offline copy before it.
`parkedAt` may predate the call only when no turn was seen since that park (`_turnSinceRebootPark`).
