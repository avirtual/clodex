# docs/notes/session-manager-wake.md

## _seatAwaitsNothing

A plain passive entry never starts a turn; a ride does (`_deliverRide` → `_flushDueRides`).
Every production ride targets a lead.
