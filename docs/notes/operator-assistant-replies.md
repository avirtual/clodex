# operator-assistant-replies notes

## createReplies

A reply is complete only on a turn-end idle (`session-manager.js` `_emitActivity` with `notify` true, handed out through the `onActivity` dep) seen after the message was written (`deliverAsOperator`'s `onWrite('injected')`), and only once assistant text exists after the cursor. A turn end with no text yet sets `idleSeen` and the tick retries while `seatState` reads `idle`; any non-idle edge clears it, so text written mid-turn is never taken. The `onAttention` dep carries permission and other dialogs, never idle, so it cannot mark a turn end.

The cursor is the transcript's realpath and byte size at the write; `seatOutput` rows whose `seq` (byte offset) is at or past it are the reply. A different realpath at read time (the transcript was repointed) reads every row of the new file. A watch loaded from disk whose send was never written has no cursor and takes the last assistant message at the next turn end.

## register

One watch per seat: a second send to the same seat closes the older (Activity `superseded`, its in-turn wait resolved with `supersededText`) and the newer takes the next reply.
