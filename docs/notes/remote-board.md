# remote.js — board answer

## boardAnswer

The bound `BOARD_MAX_BYTES` (768 KiB) is sized for the smaller of the two readers: peer-client.js `REPLY_MAX_BYTES` (1 MiB, the `tickets()` read behind the Assistant's peer board) and operator-client.js `MAX_BODY_BYTES` (4 MiB). `BOARD_RESERVE_BYTES` keeps the envelope (`ok`, `team`, `total`, `truncated`) inside it. Measured on team clodex, 3,114 rows: the whole history is 35.4 MB; the board answer is 280 KB (15 open + 40 closed rows). `/api/tickets` without `view=board` stays whole because clodexctl `get tickets` reads it with no byte cap.

## boardClosed

Mirrors `boardClass` in operator-assistant-tools.js and `ticketInFlight` in tickets-store.js: a `done` row with a `loopStep` or a waiting `mergeWaiting` is in verify and is sent with the open rows, since its `closedAt` is stamped at the first `task done` and would rank it below 40 later closes. The merge-wait list has two copies, `MERGE_WAITS` in team-tickets.js and `BOARD_MERGE_WAITS` in remote.js. `boardClass` counts any non-empty `mergeWaiting` as in verify, while `boardClosed` judges only its own version's states, by ruling: do not re-sync them.
