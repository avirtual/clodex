# operator-client.js

## act

A reply lost after the socket connected may still have been delivered, so the
act is resolved by `GET ops/:op` on the same op and never re-posted; a connect
that never happened returns `sent: 'no'` without a lookup.

## scrub

Transport errors can echo request headers; every error text passes through it
so neither the stored token nor any `opc_` string reaches a caller.

## IDLE_MS

The node pings every 25 s (`_handleOpEvents`); 90 s of silence is read as a
half-open socket and the stream is reopened from the cursor.
