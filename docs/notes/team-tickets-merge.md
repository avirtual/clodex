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
