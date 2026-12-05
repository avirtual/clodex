# transcript-spike.js

## TAIL_BYTES

`fs.readFileSync(p, 'utf8')` throws `ERR_STRING_TOO_LONG` past `buffer.constants.MAX_STRING_LENGTH`, 536,870,888 bytes on Electron 43 (node 24.17) and node 25.8, measured 2026-12. 8 MiB holds far more than the 400 records `RECORD_CAP` keeps from a normal transcript, while a pull holds at most about three times it (one read chunk, the retained window and its joined string).

## advance

A record longer than the bound is skipped with a WARN; one met only on a first pull from the tail is reported with an "at least" size, since its start lies before the window.
