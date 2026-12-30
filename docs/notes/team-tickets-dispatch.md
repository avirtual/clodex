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

## _ticketCwdRefusal

It is asked only where the loop is about to make a seat, so a ticket that goes to a seat
already running is not refused by it. It must stay a refusal: a rule of the sandbox opened
for one working folder would open the data folder to that seat. The seat of a review
is not asked about: `_handleTeamReview` picks its folder, and only the launch warning tells.

## _ticketSeatCwd

It names the folder `_spawnTicketSeat` and `createWorktree` will choose, from the disk
alone, because the verbs cannot await git. One choice is not seen: a tree git lists for
the branch while the ticket records none (`_orphanTicketTree`). It must not call
`_inRootTreeTarget`, which writes the exclude file, before the refusal.

## _startCapParked

`_capWorkRootTold` holds the reason last told per row, so a work folder that stays
unusable is told once and not at every retired hand. The row keeps its cap park,
and the first pass after the repair starts it.

An entry must not outlive a repair, or a second break with the same reason is never
told: `_workRootUnusable` drops every entry with a work folder reason whenever it finds
the root usable. It leaves the entries with a key of `CWD_REFUSALS`: that check answers
for one row, and dropping the others' entries there tells every held row again at each
pass. `_ticketCwdRefusal` drops the entry of the row that gets past it.

## _workRootUnusable

The one `recheckWorkRoot` call of the module, shared by the dispatch check, the
close of a report ticket, the retry of its reviewer and the landing of its ACCEPT.
It runs right before the snapshot, or the claim of the row on a retry, with no
await between, because the answer is good for one moment.
