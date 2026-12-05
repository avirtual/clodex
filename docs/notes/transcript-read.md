# transcript-read.js

## RECORD_CAP_BYTES

8 MiB, the same bound as `TAIL_BYTES` in transcript-spike.js. Claude transcripts on long-lived seats were measured at 430 to 652 MB (2026-12); a whole-file `readFileSync(p, 'utf8')` throws past 536,870,888 bytes. `recordsIn` holds at most this much of one record plus one `CHUNK_BYTES` read, whatever the file size.

## recordsIn

Splits on the newline byte before decoding, so a multi-byte UTF-8 character cut by a chunk edge is decoded whole. With `partial`, the bytes before the first newline belong to an older record cut by the window and are dropped without being reported as skipped.

## CHUNK_BYTES

1 MiB per positional read: the export of a 600 MB transcript takes about 600 reads, and `recordsIn` holds one chunk beside the record it is assembling.

## FINGERPRINT_BYTES

64 bytes, chosen, not measured. `appendedSince` trusts a same-inode file that grew only when the bytes just before the cached offset still match; an in-place rewrite to longer content changes them and forces a full pass. The only in-place rewriter found in this repo is the file editor's save (`writeFilePeek` in engine.js truncates and writes the same inode); seat import renames a copy over the transcript, which changes the inode.
