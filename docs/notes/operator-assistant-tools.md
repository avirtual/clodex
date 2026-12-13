# operator-assistant-tools notes

## createTools

`handle(proc, request, ctl)`: the job comes from `jobOf(proc)`, and the call's generation is `proc.generation`, compared with the job's. The mandate is copied before the binding runs and the binding only sees typed arguments, so nothing it returns reaches the mandate.

A refusal is `{ ok: false, status, error }` with `status` one of the literals the tests pin; a refusal after the job checks is also recorded on `job.calls` with `ok: false`.

## ALL_TEAMS

A mandate whose `team` is `'*'` may name any team; any other value binds the job to that team, and seats are matched through `ports.local.seatTeam`, record scopes by name.

## EXTEND_MS

clodent gives up on an unanswered call after 500 s, and the socket's own timeout is 10 s, so the verbs that read the disk or the records index extend it before the binding runs.

## boardClass

A `done` ticket counts as closed only once accepted (`acceptedAt`, `closedOut` or `loopClosedOut`) and with no `loopStep`, `verifyPhase` or `mergeWaiting`, as `archivable` in tickets-store.js tests; the hold stamp is left unread here because hold-recovery-single-source.test.js pins its readers. Anything else that is done is "in verify".
