# operator-assistant-events notes

## STORE_KINDS

The store's event kinds are those `team-tickets.js` passes to `recordEvent`. `merge-failed` and `verify-hold` are the only escalations that leave a board event; the other `_escalateTicket` call sites (redelivery and confirmation failures, unverified merges at boot) record none and are not queued. `accept`, `reject`, `respec`, `assign`, `start` and the park kinds are left out.

## createEvents

The `inspected` cursor is a queue sequence number per member, not a set of ids: a batch is every undelivered event of its member up to `upTo` at dispatch, so an event appended during the turn has a higher sequence and stays undelivered.

`trim` is the only rewrite of the queue file. Its `mark` line carries the last sequence and the highest permission request number, which the dropped lines held. A queue that could not be read at the start is not trimmed: the rewrite would come from memory and lose both.

## createPool

Subscribes to `ticket-events.js` only while the service holds the lock, so nothing is written while the Assistant is off. Writers that bypass `tickets-store.js` `save` (the tickets-viewer plugin's `mutateBoard`, and `tickets-migrate.js`, which saves through its own store instance) reach no listener at write time.
