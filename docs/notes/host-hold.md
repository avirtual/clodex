# docs/notes/host-hold.md

## createHostHold

The hold is process memory only: a booted process is OPEN, and boot is a
release, because every held item stays in the store its source already writes
(a restart-held ticket is `parked: true, parkedBy: 'restart'` in tickets.json,
which the 60 s ticket sweep starts through `_startCapParked`). `hostHoldFreeAt`
in uiSettings is the only persisted field.

The bound: a hold that ends without a relaunch writes
`hostHoldFreeAt = end + (end - since)`, so over any window held time is at most
free time plus one cap. A request inside the cooldown is not refused; it waits
UNHELD with the 30-minute cap and its reply names the free time.

An auto-merge reaching the head of the chain while the hold is active is not started: the row stays `mergeWaiting: 'queued'` (or `'trunk-held'`, when it already waited behind a merge hold) and `_releaseHostHold` restarts it, or the boot requeue does after a relaunch.

## FIRE_GRACE_MS

60 s after `fired` a process still alive releases as `relaunch-failed`: a
relaunch that did not exit must not leave every team's new tickets held.

## HELD_CAP_MS

45 minutes, the cap a HOLDING wait gets through `createIdleWaiter`'s `held` and
`heldCapMs` options. Under the hold the blocker set only shrinks, so the longer
wait converges; measured on one board, 1 hand leg in flight fires inside 45 min
89% of the time against 80% at 30 min.
