# operator-assistant-tools notes

## createTools

`handle(proc, request, ctl)`: the job comes from `jobOf(proc)`, and the call's generation is `proc.generation`, compared with the job's. The mandate is copied before the binding runs and the binding only sees typed arguments, so nothing it returns reaches the mandate.

A refusal is `{ ok: false, status, error }` with `status` one of the literals the tests pin; a refusal after the job checks is also recorded on `job.calls` with `ok: false`.

## ALL_TEAMS

A mandate whose `team` is `'*'` may name any team; any other value binds the job to that team, and seats are matched through `ports.local.seatTeam`, record scopes by name.

## EXTEND_MS

clodent gives up on an unanswered call after 500 s, and the socket's own timeout is 10 s, so the verbs that read the disk or the records index extend it before the binding runs.

## boardClass

"In verify" is a `done` ticket not closed out that `ticketInFlight` (tickets-store.js) holds, or whose `mergeWaiting` is one of the waits `mergeIsWaiting` in team-tickets.js counts; every other non-open row is closed. On the real store (2708 rows, 2026-12-13) 250 done rows carry no verdict field at all, from non-loop roles and old tickets: a missing acceptance stamp does not mean in verify.

## TITLE_MAX

On the real project board (367 tickets, 2026-12-16) the first spec line runs p50 117, p90 166, max 318 characters: 160 shows 317 of 367 titles whole, where `ticketTitle`'s 80 showed 57, and a row stays under about 215 bytes, so more than 50 rows fit `BOARD_BUDGET`.

## BRIEF_CAP
56 KB, above the largest reply `brief` can make: a body of 24576 bytes that is all `>` doubles in `fence`. A cut there would remove the closing mark.

## NOTES_BUDGET
`TEXT_CAP` less the read-at line. `notes` drops whole notes until its reply fits, because `cutBytes` would remove a closing mark: a text that is all `>` doubles in `fence`.

## refusalText
`NOTES_READ_REASON` arrives as `detail` and picks the wording; the status `note read` is one for both reads.
