# docs/notes/team-tickets-merge.md

The merge-hold half of team-tickets.js, split out of
`docs/notes/team-tickets.md`, which is at its 120-line cap. Same module.

## _escalateUnrecordedMerge

It creates no merge hold. A stop between the green release and the row's
settlement leaves the same row as a merge that was never tested, and so does a
staging merge, which owes no suite: a hold made here could block a verified branch.

## _checkHeldTrunk

It never marks a dead record itself, it only requeues: normalising happens on the
merge chain or at boot, where this process has no run in flight. A laptop asleep
past the deadline would otherwise mark its own live run dead from the timer.

## _holdRunning

This process's own run is judged by `_holdBusy`, not by the owner deadline: the
deadline is wall clock, so a sleeping laptop would let `unhold` end a hold under a
live suite. The other way round, a record this process failed to release keeps a
live-looking owner until its deadline, and must still be endable.

## _taskUnhold

It settles before it wakes the waiting merges. A row left at `merging` that wakes
first finds no record and is escalated as `merge: unexpected` while the settlement
closes the same ticket out.

## _leftUnverified

A row that waits may be a later round of the ticket the record names, parked behind
its own first merge; closing that row out would drop the rework.

## _normaliseDeadHold

`cause.untold` marks a notice still owed. It is cleared on delivery, so a failed
delivery or a second relaunch does not lose it.
