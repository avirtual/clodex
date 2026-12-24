# remote.js — board answer

## boardAnswer

The bound `BOARD_MAX_BYTES` (768 KiB) is sized for the smaller of the two readers: peer-client.js `REPLY_MAX_BYTES` (1 MiB, the `tickets()` read behind the Assistant's peer board) and operator-client.js `MAX_BODY_BYTES` (4 MiB). Measured on team clodex, 3,114 rows: the whole history is 35.4 MB; the board answer is 280 KB (15 open + 40 closed rows). `/api/tickets` without `view=board` stays whole because clodexctl `get tickets` reads it with no byte cap.
