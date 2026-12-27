# ticket-activity.js

## COMPACT_TITLE_CHARS

190, measured on team clodex's 7 days to 2026-12-19T02:30Z (197 tickets): the 90th percentile of whole titles is 187 characters. At 60, 2 titles were whole.

## COMPACT_MAX_BYTES

32 KB, so that team clodex's 7 days to 2026-12-19T02:30Z (197 tickets, titles at 190) are one page: that reply is 27 869 bytes. The lighter model did not read a second page in two real runs. 3 days: 1 page, 79 rows, 11 726 bytes; 31 days: 2 pages, 493 rows, 34 505 + 31 883 bytes. `ACTIVITY_CAP` in operator-assistant-tools.js sits 4 KB above it for the head lines.

## NOTES_SHOWN
The most notes one call gives. `FORMAT.notes` in operator-assistant-tools.js shows fewer when they do not fit the reply cap of 12 288 bytes: a full note (body `NOTES_BODY_BYTES`, scope and tags `NOTES_LABEL_BYTES` each, an id of 64) takes about 2 150 bytes with its marks and host line and the fixed lines about 1 100, so 5 such notes with the "more matched" line fit and 6 do not.

## savedNote
The scrub runs on the whole value before `headBytes`, so a cut cannot leave the head of a key unmasked, and before the `words` filter, so a search cannot confirm a masked value. An id that holds the word "operator" is left out: the host line would put it beside the pin mark.
