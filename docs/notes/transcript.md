# transcript.js

## sliceSince

`after` is filtered before `.slice(-limit)`, so the page is the newest `limit`
rows that pass the window rather than a pre-cut tail re-filtered afterwards.
The two orderings are observationally identical whenever timestamps ascend with
`seq` — the survivors are then a suffix, and slicing either side of the filter
gives the same page. They differ only under clock skew, where a later-`seq` row
carries an earlier `ts`: filtering first keeps an older-seq survivor that
slicing first would have discarded unseen. The pin in `test/transcript.test.js`
uses a skewed fixture for exactly that reason; an ascending one passes against
both orderings.

## keepAfter

A row with no `ts`, or one whose `ts` does not parse, is KEPT. A merged bubble
carries no timestamp, and a time window that swallowed it would silently drop
turns the operator asked to see.

## FETCH_TAIL_BYTES

16 MiB, twice `RECORD_CAP_BYTES`, so a record over the per-record cap can sit whole inside the window and be counted as skipped rather than dropped as the cut head of the window. The remote API returns at most 500 messages a page; on a transcript heavy with tool traffic those can span more than the window, and the reply then carries fewer messages with `olderOmitted: true`.

## tailMessages

`seq` is the byte offset of a message's first record (plus the sizes of the earlier files for a sleeper), not its ordinal: the window start moves as the file grows, and an ordinal counted from it would shift under a client following with `since`. When the window starts after byte 0 the first folded message is dropped: it may be a merged run whose first record lies before the window, and its `seq` would grow as the window moves, so `logs -f` and the phone page would show it again. Every message served then starts inside the window and keeps its offset. A client of a server before this change resets when the last `seq` it sees moves, as it does after a re-merge.

`until` ends the read at that byte offset, so the last turn folds as it stood when the file was that long.

## countTurns

Counts the assistant messages `foldMessages` would produce without holding them: per closed turn one final message plus one for a merged interim run, and one message for an unfinished last turn. The cache resumes an appended file at the start of its last record when that record has no newline yet, so a record caught mid-append is counted once.
`TURN_CACHE_MAX` (64) is a chosen bound, not a measured one: one entry per live seat a peer describes, or per file of a sleeping one; a sleeper with more files than the bound cycles them through the LRU and misses on every describe, costing time, not correctness. A resume also needs the fingerprint `appendedSince` checks.
