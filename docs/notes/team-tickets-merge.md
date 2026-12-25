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
closes the same ticket out. The waiters are taken in the same step as the release,
or `_checkHeldTrunk` could start them from its timer during the settlement.

## _leftUnverified

A row that waits may be a later round of the ticket the record names, parked behind
its own first merge; closing that row out would drop the rework.

## _normaliseDeadHold

`cause.untold` marks a notice still owed. It is cleared on delivery, so a failed
delivery or a second relaunch does not lose it. A row already `unverified` is no
sign that the notice was sent: a re-verify cut short finds it so. `cause.asker` is the
same mark for the lead who asked for that re-verify. A later run replaces the cause, so
`holdAskerKept` carries a mark that is still owed into the new one.

## _landMergeCandidate

Everything it needs comes from the row's `mergeCandidate`, so a restart between the
green run and the publish, or before the close-out, can call it with the ids alone.
A refused publish is still checked for the tested sha on the target: a commit made
right after the fast-forward answers `head-mismatch` with the merge landed.

## _requeueOneWaiting

A `testing-candidate` row never reaches the arms below it: they read "the branch is
on the target" as a merge with no result, and offer a revert of one that passed.

## _sweepMergeCandidates

The suite lock is no sign of life here: a candidate suite is its own process group
and outlives the Clodex that started it. The owner file names the Clodex process.

## _mergeAway

`inFlightMerges` does not list these: a run that waits for its runner asks nothing
while a restart waits, so listing it would make each wait for the other. The guards
that ask whether a team still has a merge going read `_mergesInHand` instead.

## _mergeBatch

While a pair is tested both rows carry only `mergeCandidate.batch.tickets`, which
`testedMergeOf` does not count as a tested merge: reject, respec and cancel then act on
either ticket as on one under test. The first ticket can leave the merge chain to wait
for its runner, so the second one's turn may come up in the middle of the run;
waiting there would deadlock the first one's return.
A stop of the second ticket ends that wait with the turn given up or only queued for, and
the first ticket still has a merge to make: `_retakeMergeTurn` runs before it goes on.

## _settleCandidateAtBoot

A pair's rows are settled one by one. `batch.sha`, the tested commit, decides whether
the pair landed; the row's own `sha` is only its merge, whose tree no suite ran on alone.

## _teamNow

Deletion is positive evidence: `loadManifest` threw AND `teamsDir` exists without the
team's folder. A throw alone is also an EMFILE or a folder briefly unreadable, and the
abandoned merge is never requeued, so a manifest with bad JSON or a transient read error
merges with the object the turn was queued with. A manifest that reads but names another
root is the same name on another board, where ticket ids mean other tickets: nothing merges.
On either the merge is abandoned with a log line only — its lead is gone — and the `finally`
of `_autoMergeTicket` clears the row's waiting stamps on the shared board.

## _checkoutNames

`BOX_TREE` is where `suite-box.js` mounts the tree in a runner box, so a failing
name a box run printed holds that prefix where a home run holds the checkout path;
run 1 against run 2 and either against the trunk record must compare through here.

## _requeueLockWaits

Measured 2026-12-24 with `merge-batch 2` on: every merge test takes the root's
suite lock, so each merge end found the whole queue off the chain on 30 s timers
and the first one back ran alone (five merges, no pair; t3097 lost its turn 13
times). The flush must run inside the turn that found the lock free, before
`_mergeThroughCandidate`, or the requeued merges are not in the chain when
`_batchMate` reads it. The timer-fired ticket stays the primary: the oldest
deferral becomes its mate, not the other way round.

## _requeueLockWait

`heldMs` grows by deferral-to-requeue time only. The hour was once wall clock
from the first deferral, and with the lock taken after every merge a queue of
six reached it while mostly waiting its turn, escalated as `suite-in-flight`
and could not be retried.

## _conflictReturnDecision

Classifies the tip against the trunk sha the merge was tried on (`base` in the candidate lane, `headBefore` in the root checkout, the sha resolved before `mergeCheck` at verify), never the trunk's current tip: a trunk that moved meanwhile would make the classifier describe a conflict nobody built.
The mark check reads a fresh row and the caller's `abandonedWhy` runs inside `_returnByConflict`, right before the reject, so a lead reject or cancel between the failed build and the return wins; `_rejectTicketFromLoop` refuses a second mark as well, which covers two merge turns racing on one ticket.

## _returnByConflict

The mark and the reject share one `ticketsStore.save` in `_rejectTicketFromLoop`: a restart between them would leave a reopened ticket with a second return still owed, or a mark on a ticket never sent back.
