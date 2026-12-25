# headless-startup-report.js

## peerWireAsked

Must be called in the same tick as `createEngine`: a peer wire that fails to
listen is dropped from the engine a tick later, and a missing server with an
error then reads as an unreadable token. `start()` joins the start in flight.

## LISTEN_WAIT_MS

One bound per listener. The report is not amended afterwards: a listener that
comes up later is only visible in its own log line.
