# team-tickets.js: suite limits

## TICKET_SUITE_LOCK_WAIT_MS

The ceiling on a ticket suite's whole wait in the lock queue (the limit behind one holder is `LOCK_HOLDER_WAIT_MS` in scripts/run-tests.js). The last run of a five-deep queue of 14 minute suites waits 70 minutes; 90 leaves room for one post-merge suite, which goes first (84).

## MERGE_ASK_WINDOW_MS

Counted from `mergeRetry.since`, which moves on by the time a due ask spent queued for the merge turn. Measured 2026-12-27: a fourth ask due at 07:26 queued behind another ticket's two runs until 08:34; counted, that wait passed the limit and the loop gave up without asking a runner that had been back for an hour. A waiting restart and a stopped app still use the window up: neither is a queue, and only this process's clock measures one, so a queue cut by a crash is counted.

## _mergeRunner

A merge turn can hold its team object for hours, and `run:` is raised just when a run hit the old limit: the second run of 2026-12-27 went out with 50 minutes, 100 minutes after the lead had set 75. The deadline of the hold or checkout must come from the same read as the limit, or another process may take a live run for a dead one.
