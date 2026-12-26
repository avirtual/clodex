# docs/notes/ticket-step.md

## stepText

`since` is non-null only for a text that ends in its age; the trailing
parenthesis is replaced on that promise. `ticketStep` appends the age itself, so
`stopped: … (verify: suite) (5m)` keeps the step name, and a step whose start is
missing or unreadable must keep `since: null`.

## readSuiteLock

The names in `.test-digest.lock.queue` are written by `createSuiteLock` in
`scripts/run-tests.js`. A pid file is written just before the rename that takes the
lock, so its mtime is when that run started; in a queue entry it is when that run
began to wait. Only the merge lane queues at rank 0, one run at a time, so the
first rank 0 entry is the run of the merge in hand.

## suiteStep

`runnerPid` is the runner this host spawned, and the runner takes the lock under
its own pid. A ticket without one is measured on a box; only a retry records that it is
queued, so a first box run reads as running while it waits on the runner. A staging ticket's own-scope
run takes no lock. A branch older than the queue waits without a place.

## stoppedAt

A delivered escalation clears `loopStep` and leaves only its event. Closing a held
ticket again records no event, hence the comparison with `verifyPhase.since`.

## queuedSince

`lastActivityAt` is rewritten every 30 s while a merge waits for the suite lock, so
it is not a start.

## mergeStep

`mergeWaiting: 'merging'` is stamped after the merge commit exists and before the
hold record says `verifying`. A merge test on a runner reads as running while its
first ask waits for a slot: nothing on the row says so.

## lastEscalation

An escalation of an open ticket (`spec-undelivered`, `redirect-undelivered`) ends with
a board event, not with seat activity: `_escalateTicket` itself stamps
`lastActivityAt` just after the event. A seat that starts late keeps reading stopped
until its `done` or a lead verb, as in `openEscalation`.

## ticketStep

A merge that lands after its ticket was rejected still stamps `mergedAt`, which can be
later than the next `closedAt`; `loopStep` is what says that a new round is running.
