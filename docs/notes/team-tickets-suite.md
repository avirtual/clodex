# team-tickets.js: suite limits

## TICKET_SUITE_LOCK_WAIT_MS

The ceiling on a ticket suite's whole wait in the lock queue (the limit behind one holder is `LOCK_HOLDER_WAIT_MS` in scripts/run-tests.js). The last run of a five-deep queue of 14 minute suites waits 70 minutes; 90 leaves room for one post-merge suite, which goes first (84).
