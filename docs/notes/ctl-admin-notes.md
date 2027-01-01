# ctl-admin-notes.js

## LIMITS

- `NO_RECORD_MS` 10 min: the host that started the launcher learns its end from
  the child process, and a new host process cannot. By then the launcher is over:
  its 15 s limit is the host's own timer and dies with the host, but what it does
  before it writes the record is bounded (3 s for stdin, then a sweep of at most
  70 sends of 2 s each, about 140 s).
- `RUNNING_MS` 50 min: the 40-minute ceiling of a `deploy` or `upgrade` run plus
  10 for the kill grace, the last dm and the launcher's sweep.
- `WATCHED_PASSES` 100, at `PERIOD_MS` 30 s: 50 minutes of this process's own
  timer, which stops while the machine sleeps. A machine asleep in the middle of
  a run passes `RUNNING_MS` by the clock with the run still alive, and a row
  closed then would lose an enrollment fact recorded later. A pass the host asks
  for outside the timer says nothing about elapsed time, so it does not count.

## writeNote

`sourceId` alone does not prevent a second note: the store compares it only with
the notes it still holds, so a note the operator deleted would be written again.
The removed row prevents that. `ended` covers a removal that failed: later passes
only retry the removal. What is left is a host that stops between the add and the
removal while the operator deletes the note before the next start.

The OS notification comes last, so a host that stops earlier sends none for a
note the next start finds as `dup`.

## noteBody

Seat and ctx come from the row, which the host wrote before the run. The run
record is a file the run's own process writes; only its number, its outcome and
the enrollment fact are taken from it.

The `--` before the name keeps every allowed name a name for the clodexctl
parser.

## destKeyOf

A reader of the rows file can test a guess of a destination, no more.
`cloudKeysOf` hashes a release or a stack the same way.
The port goes into the hash as the text of `Number(remotePort || 7900)`, the
rule clodexctl uses to match a saved context to a node, so a port written out as
the default and no port are one destination.

## cloudKeysOf

The first key is the one `open` stores. A helm run writes the kube context it
used, and a fargate run the region, into a record that named none. The second
key, with that one field empty, therefore matches a row opened on such a record;
`isForRelease` in `cli/src/deploy.js` allows the same for a kube context. A record
that did name one is matched only by that one. The gap: a record that named none
and that the owner has since pointed at another cluster or region still matches.

## check

An ssh run never saves a token, so a token on an ssh context means the owner
enrolled. A helm or fargate context may hold a token from before the run that the
node refuses, so there only "none at open, one now" means enrolled. A token at
both times cannot be told from the refused one without storing something derived
from it, which this module does not do. The accepted gap: after a long host
downtime an owner who enrolled in the meantime, on a context that held a token
before, gets one note he does not need.

## createRecordLookup

A record that does not parse may be the one looked for, so "no record" is a
finding only when all of them parsed. Records are read newest number first,
because the run of an open row is a recent one.

## decide

`undetermined` ends a row whose record could not be looked for: a run file that
does not parse, or a folder that cannot be listed. Without it one empty run file
keeps each later row without a record open, and at `MAX_ROWS` such rows `open`
answers null from then on. It needs both the age and the timer passes, as
`expired` does, because a file that parses later can still hold the match.

## isRow

A `startedAt` that is no number gives an age of NaN, which passes no limit, so
the row could stay for ever. Any value that is not a finite number is dropped on
read. A seat or a context name that `open` would refuse is dropped too, because
both go into the note. `flavor` and `hadToken` come together or not at all: a row
without them is an ssh row, as v5.327.0 wrote every row.

## open

The host calls it before the spawn: the run id goes into the launcher's env, and
a host that stops after the spawn must already have the row. The caller gives the
launcher the empty string when the answer is null.

The launcher's `recordFlavor` decides helm and fargate. A row opened for a run the
launcher then refuses (each fargate `deploy`, for one) closes as `no-record`.

## start

`engine.js` calls it inside `createEngine`, which is synchronous, so the first
pass runs before a host can restore a seat.
