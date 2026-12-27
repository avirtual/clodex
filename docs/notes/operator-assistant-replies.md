# operator-assistant-replies notes

## createReplies

A reply is complete only on a turn-end idle (`session-manager.js` `_emitActivity` with `notify` true, handed out through the `onActivity` dep) seen after the message was written (`deliverAsOperator`'s `onWrite('injected')`), and only once assistant text exists after the cursor. A turn end with no text yet sets `idleSeen` and the tick retries while `seatState` reads `idle`, at most `RETRIES` times per turn end; any non-idle edge clears it, so text written mid-turn is never taken. The `onAttention` dep carries permission and other dialogs, never idle, so it cannot mark a turn end.

The cursor is the transcript's realpath and byte size at the write; `seatOutput` rows whose `seq` (byte offset) is at or past it are the reply. A different realpath at read time (the transcript was repointed) reads only the last assistant message.

A lead watch loaded from disk with neither a write nor a park ends `not delivered` on the first tick: stream operator items are dropped on quit, so its question may never arrive. A `message_seat` or `ask_lead` watch is kept as parked instead: its delivery is a system item, re-parked when the process dies.

## takenAt

A `message_seat` or `ask_lead` reply is read only from the transcript line that carries the delivery's ref, for written sends too. Claude writes a `queue-operation` line with the same text when a message is queued mid-turn, before the agent takes it; that line does not count. A seat row has no cursor until the line is found: the seat can write it before `register` runs, so a transcript size taken there could lie past it. The search covers the last `FIND_BYTES`; the ref is minted per operation, so no older line matches.

## end

A `message_seat` or `ask_lead` watch that ends with its line never seen calls `withdraw(seat, ref)`; only a `true` answer lets the text say the message was withdrawn. A seat whose `bornOf` differs from the bound stamp ends `replaced`; while `bornOf` answers null nothing is collected.

## findWrite

A parked send (`onWrite('parked')`: busy, typing or ctx-held Claude seat) is drained from the park file with no closure, so no `injected` ever comes. The park cursor is taken at park time and each turn end scans the transcript bytes after it for the JSON-escaped delivery text (`needlesOf`). Both drain paths carry it verbatim: the hook drain as a `hook_additional_context` attachment line, the idle-edge drain as a typed user row; a spilled body carries `Message (N bytes)`, where N is `bytes` when the act gate added the operator's words below the question. The matching line's offset becomes the cursor.

## register

`message_seat` and `ask_lead` watches (`toSeat`) are kept per operation, any number per seat, local seats only; they neither supersede nor are superseded by a lead verb. For the lead verbs, one watch per seat: a second send to the same seat closes the older (Activity `superseded`, its in-turn wait resolved with `supersededText`) and the newer takes the next reply.

## release

The service calls it on Stop and after every operator turn: a waiter left from a dead turn would take the reply into a tool call nobody reads. A released watch answers late through a follow-up.

## answer

A late reply stays in `answered` on disk until its follow-up turn answers; `resume` re-queues those on start. A follow-up that fails leaves one note carrying the reply (`failedText`).
