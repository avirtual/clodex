# remind-scheduler.js

## renameAgent

No `_rearm` after the rewrite, unlike every other mutator here. Only the `agent`
field changes: every record's `nextFireAt` is untouched, so the single timer
armed for the nearest of them is still correct. Re-arming would be harmless but
would claim, to the next reader, that a fire time can move here.

## fireContextFor

`onctx` records are standing and latched by `armed` (absent reads as true): a
read at or past the threshold delivers only while armed and then sets
`armed:false` (`markArmed`, which also stamps `lastFiredAt`); a read below the
threshold sets it back to true. The latch, not deletion, stops a re-fire on every
ctx read above the threshold. `fireNow` delivers without touching `armed`. Only a
`'gone'` deliver result removes the record.

`_mark` reads the record back after writing, because the store's `markArmed`
returns true even when its save fails. An unsaved mark is held in `_unmarked`,
overrides the record, and is retried on each ctx read. It does not survive a
restart, so a crossed reminder may be delivered once more after one.

## _persist

A fire whose save fails is held in memory (`_unsaved`) and the save retried every
`RETRY_MS`. The mark does not survive a restart: with the file still unwritable a
one-shot may be delivered once more at launch. That is accepted.
