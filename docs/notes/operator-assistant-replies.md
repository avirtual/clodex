# operator-assistant-replies notes

## createReplies

A reply is complete only on a turn-end idle (`session-manager.js` `_emitActivity` with `notify` true, handed out through the `onActivity` dep) seen after the message was written (`deliverAsOperator`'s `onWrite('injected')`), and only once assistant text exists after the cursor. A turn end with no text yet sets `idleSeen` and the tick retries while `seatState` reads `idle`, at most `RETRIES` times per turn end; any non-idle edge clears it, so text written mid-turn is never taken. The `onAttention` dep carries permission and other dialogs, never idle, so it cannot mark a turn end.

The cursor is the transcript's realpath and byte size at the write; `seatOutput` rows whose `seq` (byte offset) is at or past it are the reply. A different realpath at read time (the transcript was repointed) reads only the last assistant message.

A lead watch loaded from disk with neither a write nor a park ends `not delivered` on the first tick: stream operator items are dropped on quit, so its question may never arrive. A `message_seat` or `ask_lead` watch is kept as parked instead: its delivery is a system item, re-parked when the process dies.

## takenAt

A `message_seat` reply is read only from the transcript line that carries the delivery's ref, for written sends too. Claude writes a `queue-operation` line with the same text when a message is queued mid-turn, before the agent takes it; that line does not count. A seat row has no cursor until the line is found: the seat can write it before `register` runs, so a transcript size taken there could lie past it. The search covers the last `FIND_BYTES`; the ref is minted per operation, so no older line matches.

## ownTakenAt

An `ask_lead` delivery is a user prompt record holding the ref at a line start. The same line in an attachment (`hook_additional_context` from the park drain, `queued_command` for one typed mid-turn) is the lead having it beside something else, so that question ends `mixed`. Tool results, prose, compact summaries and `queue-operation` lines are none.

## turnOf

The turn ends at the first `end_turn` record after the delivery. A Muse `terminal` record is a turn end whatever its word; the reader marks each word but `completed` as `interrupted`. Claude writes one record per content block and repeats `end_turn` on each, thinking before text, so the end moves on over records of the same `message.id`. `readTurn` reads the rows only up to that byte: `tailMessages` shows neither a background task's prompt nor a stop hook's, and without the bound the prose of the turn they start would fold into this one. Sender `team` is left out of the ride-along rule because its notices (a seat joined or left) came with 46 of 117 prompts of one real lead and ask for nothing.

## capture

The answer goes to `replies.json` first, then the log row, then the waiter or `onLate`: a crash at any step leaves it in `answered`, and `again` compares with `settledBefore` so that neither the row nor the follow-up comes twice.

## finishWithdrawn

A withdrawn question is settled one tick after `withdraw` said true, so that a delivery that shows up in between is reported as `withdrawn-late`. On `dispose` there is no later tick and it is settled at once.

## end

A `message_seat` watch that ends with its line never seen calls `withdraw(seat, ref)`; only a `true` answer lets the text say the message was withdrawn. A seat whose `bornOf` differs from the bound stamp ends `replaced`; while `bornOf` answers null nothing is collected.

## findWrite

A parked send (`onWrite('parked')`: busy, typing or ctx-held Claude seat) is drained from the park file with no closure, so no `injected` ever comes. The park cursor is taken at park time and each turn end scans the transcript bytes after it for the JSON-escaped delivery text (`needlesOf`). Both drain paths carry it verbatim: the hook drain as a `hook_additional_context` attachment line, the idle-edge drain as a typed user row; a spilled body carries `Message (N bytes)`, where N is `bytes` when the act gate added the operator's words below the question. The matching line's offset becomes the cursor.

## register

`message_seat` and `ask_lead` watches (`toSeat`) are kept per operation, any number per seat, local seats only; they neither supersede nor are superseded by a lead verb. For the lead verbs, one watch per seat: a second send to the same seat closes the older (Activity `superseded`, its in-turn wait resolved with `supersededText`) and the newer takes the next reply.

## release

The service calls it on Stop and after every operator turn: a waiter left from a dead turn would take the reply into a tool call nobody reads. A released watch answers late through a follow-up.

## answer

A late reply stays in `answered` on disk until its follow-up turn answers; `resume` re-queues those on start. A follow-up that fails leaves one note carrying the reply (`failedText`).

## waitNoMore

An own question ends the wait of its call but keeps its row. The terminal queue reports `injected` before its divert check, so a set-aside write reaches `written` first and `parked` after it: `parked` takes the delivered stamp back. The mark in `answersLate` holds for a report that comes between `register` and `wait`.

## splitHooks

Clodent writes hook output as `<hook-context>` text blocks of the prompt record, and of the last tool result record of a round for `PostToolUse`; it escapes the tag inside them (0.12.0). A message drained from the park lies in such a block. An element that starts inside a line is left in place: the question can quote an opening tag, and removing up to the next close would hide the words between.

## ownedReply

A tool result record that holds hook context reads as a user message without words, so it does not end the turn. The prose before it folds as final, so only prose after the last such record can be the answer.

## isContinuation

After a reply with no visible output Claude Code adds an `isMeta` user record with this text and asks again. With the proxy on, the vendored wirescope answers that request itself with an `end_turn` message that has no content block (id `msg_nudgeswallow_…`). The wire reports the turn end of the textless reply before that record need be in the file, so such an end stays open for the tick retries.
