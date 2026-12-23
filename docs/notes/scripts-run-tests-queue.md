# scripts/run-tests.js: the lock queue

## createSuiteLock

The queue only orders the attempts; the rename onto the lock dir still decides who holds it, so a wrong or lost place can cost a turn but never lets two suites run.
`seq` is read before the place is renamed in, so two runs that join in the same instant can share a number; the pid breaks the tie the same way for every reader.
A merge's own run must rank ahead of the others: the head waiter yields to the fresh merge marker, which outlives the spawn of that run, so behind it both would wait until the marker goes stale.
The merge-yield cap counts from the first yield, not from the start of the wait: a waiter more than ten minutes in the queue would otherwise ignore every merge.
The wait is synchronous on purpose: it runs before the suite spawns, and `fail` must not return.
A waiter killed by a signal leaves its place behind; the next waiter's liveness check drops it.

## LOCK_HOLDER_WAIT_MS

22 minutes: above `RUN_TIMEOUT_MS` (20), at which a holder kills its own run, so a holder that outlasts it is not a slow suite.
