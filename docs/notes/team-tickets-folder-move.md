# team-tickets.js: a report ticket whose folder moved

## _recordedFolderIsNow

`ticket.artifact.dir` says where a snapshot was taken, on a row a restart or a
change of the folder layout outlives. It is compared with the folder derived now
and never used as a place to read. A record that differs ends the review it
belongs to; the next close takes a fresh snapshot.

The answer is asked for only with the switch on (`_recordMoved`). With it off a
respec that moves the folder during a review stays a matter of the digest.

## _folderMark

The hold is a notice, not a gate: Clodex cannot tell a hand that copied what it
needs from one that needs nothing, so a second hold would have no end. The
`folder-moved` event is written in the save that stamps the hold
(`_stampVerifyHold`), so a crash leaves both or neither.

## _oldSeatFiles

The two folders are never read into one snapshot: the same name can be in both
with different content, and a reviewer has to be able to say which file was
accepted. The listing only counts; the reviewer's scope repeats the count.

A folder that cannot be listed counts as an unknown number, never as none.

The question of the `TASK DIR:` line (`_oldFolderHasSeatFile`) opens no file: it
is asked at every dispatch, replay, redirect and hold, for code tickets too.

## oldFolderText

The instruction and the new folder come first because `_stampVerifyHold` cuts the
stored evidence at 400 characters, and the stall alarm repeats the stored text.

## _ticketTaskDirRender

`line` is a getter because it walks the names in the old folder, and half of the
callers read only `dir`.
