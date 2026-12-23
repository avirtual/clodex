# docs/notes/ticket-step.md

## stepText

`since` is non-null only for a text that ends in its age; the trailing
parenthesis is replaced on that promise, so `stopped: … (verify: suite)` must keep
`since: null`.

## readSuiteLock

The names in `.test-digest.lock.queue` are written by `createSuiteLock` in
`scripts/run-tests.js`. A pid file is written just before the rename that takes the
lock, so its mtime is when that run started.

## suiteStep

`runnerPid` is the runner this host spawned, and the runner takes the lock under
its own pid. A ticket without one is measured on a box; only a retry records that it is
queued, so a first box run reads as running while it waits on the runner. A staging ticket's own-scope
run takes no lock. A branch older than the queue waits without a place.

## stoppedAt

A delivered escalation clears `loopStep` and leaves only its event. Closing a held
ticket again records no event, hence the comparison with `verifyPhase.since`.

## mergeStep

`mergeWaiting: 'merging'` is stamped after the merge commit exists and before the
hold record says `verifying`.

## lastEscalation

An escalation of an open ticket (`spec-undelivered`, `redirect-undelivered`) ends with
a board event, not with seat activity: `_escalateTicket` itself stamps
`lastActivityAt` just after the event. A seat that starts late keeps reading stopped
until its `done` or a lead verb, as in `openEscalation`.
