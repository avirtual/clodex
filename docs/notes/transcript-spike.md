# transcript-spike.js

## TAIL_BYTES

`fs.readFileSync(p, 'utf8')` throws `ERR_STRING_TOO_LONG` past `buffer.constants.MAX_STRING_LENGTH`, 536,870,888 bytes on Electron 43 (node 24.17) and node 25.8, measured 2026-12. 8 MiB holds far more than the 400 records `RECORD_CAP` keeps from a normal transcript. A pull reads at most the bound plus one lookback byte, because more than that appended since the last pull restarts from the tail, so it holds about three times the bound (the read chunk, the kept window and its joined string).

## advance

A record longer than the bound is skipped with a WARN. When its start lies before the tail window, the size given is a lower bound ("at least").

## repoint

Called on every session id report, even an unchanged one: the wire path can store the new id before the link watcher reports it. A move always announces a change, because `drop` cancels an announcement the old file still had pending.
