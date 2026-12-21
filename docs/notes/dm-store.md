# dm-store.js

## SCHEMA
`dm` has no INTEGER PRIMARY KEY, so `dm_fts` follows its implicit rowid. A `VACUUM` may renumber those rowids and leave the index pointing at the wrong rows: run `INSERT INTO dm_fts(dm_fts) VALUES('rebuild')` after one.

## createDmStore
The database opens with `timeout: 0`: a locked file fails the write at once (counted in `stats().failures`) instead of stalling the delivery that called `record`.
