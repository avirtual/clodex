# team-tickets.js — the one automatic conflict return

## _conflictReturnDecision

Classifies the tip against the trunk sha the merge was tried on (`base` in the candidate lane, `headBefore` in the root checkout, the sha resolved before `mergeCheck` at verify), never the trunk's current tip: a trunk that moved meanwhile would make the classifier describe a conflict nobody built.
The mark check reads a fresh row and the caller's `abandonedWhy` runs inside `_returnByConflict`, right before the reject, so a lead reject or cancel between the failed build and the return wins; `_rejectTicketFromLoop` refuses a second mark as well, which covers two merge turns racing on one ticket.

## _returnByConflict

The mark and the reject share one `ticketsStore.save` in `_rejectTicketFromLoop`: a restart between them would leave a reopened ticket with a second return still owed, or a mark on a ticket never sent back.
