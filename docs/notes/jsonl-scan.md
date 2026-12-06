# jsonl-scan.js

## createSessionMetaReader

Measured on a 234 MB transcript: the whole-file read took 482 ms and about 1 GB RSS; the chunked scan takes about 210 ms at 76 MB RSS cold, and a cache hit (same size and mtime) about 0.06 ms.
