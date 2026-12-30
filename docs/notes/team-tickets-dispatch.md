# team-tickets.js: dispatch checks

## _ticketWorkRootRefusal

It refuses only when all four hold: `seatFolderSplit()` is exactly true, the
assignee is local, the state is split, and `workRootRefusal` gives a sentence.

The switch is asked before the re-check, and must stay: with it off `recheckWorkRoot` gives the
state as it is, and that can be `usable: false` (a default root that is a dangling
link), so without it such a host would refuse every dispatch.

One dispatch makes one `recheckWorkRoot` call, and no read makes one: the check
writes (it makes the root) and can add an inbox note. The answer is the state at
one moment and no lock; the folder can change before the seat writes in it.

`reSend` is narrower than the one of `_ticketTaskDirRefusal`: a ticket that owns
a tree and has no live seat gets a new seat from `_taskAssign`, so it is checked.

## _startCapParked

`_capWorkRootTold` holds the reason last told per row, so a work folder that stays
unusable is told once and not at every retired hand. The row keeps its cap park,
and the first pass after the repair starts it.

An entry must not outlive a repair, or a second break with the same reason is never
told: `_workRootUnusable` empties the map whenever it finds the root usable.

## _workRootUnusable

The one `recheckWorkRoot` call of the module, shared by the dispatch check, the
close of a report ticket, the retry of its reviewer and the landing of its ACCEPT.
It runs right before the snapshot, or the claim of the row on a retry, with no
await between, because the answer is good for one moment.
