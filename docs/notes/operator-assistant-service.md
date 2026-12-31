# operator-assistant-service notes

## createService

The supervisor is constructed when the service takes the lock, so `reapOrphan` runs before any send; constructing it spawns nothing. Channel, tools, acts and conversation are built at the first `send`, the channel before the first spawn, since the supervisor reads `channelEnv` only when it spawns.

The lock is `headless-lock.js` `acquireLock` on `service.lock` under the home: a holder whose pid is dead, or alive with a different process identity, is taken over. A live holder with no recorded identity is kept: `cmdline` defaults to `() => null`, so `headless-lock`'s command-line fallback refuses.

## viewOf

The mandate is set on a prototype view of the conversation's job, not on the job: state, generation and `calls` are read through to the live job, so a call recorded by the tools lands on the job the conversation reports in the answer's `tools`.

## mandateFor

Only an `operator` job of a member that covers at least one live local team gets `request_status` and `message_lead`; a `challenge` gets the reads, `front` gets the reads over `'*'`, and a scope with no local team gets an empty verb list, so every call is `not in mandate`.

## secretIn

`secretIn` is true when `redact` changes the value. `redact` re-reads the key file on every use (`loadSecret`: one small file read, so a key replaced while the app runs is matched from the next call) and keeps every key seen since the service started, so text produced under the old key stays masked and the acts gate and the entry redaction match on the same set.

## answerCall

Every tool reply passes `redact` here, the one place all replies to the CLI pass; `operator-assistant-tools.js` `handle` returns the reply raw.

## chanDir

A member's tool socket is `chan/<6 hex of sha256(encoded member)>/tools.sock`, not under `members/`: the socket path limit (`SOCK_PATH_MAX`, 103 bytes) is measured, and in the suite's tmpdir `chan/m-b8237cf3/tools.sock` was already 107 bytes. The fixed-length name keeps a 64-byte scope plus slug from failing to start with `needs: socket-path`; hex never collides with `worker`.

## channelEnv

A member's channel is made per process start and bound to that start's incarnation, so a call still in flight from a stopped process carries the old incarnation and is refused `job ended`. The worker's channel is made once at build and carries no incarnation.

## teamStamp

engine.js passes the birth time of the team's folder, not of `team.json`: every manifest edit rewrites `team.json` by temp file and rename, which gives it a new birth time, and the manifest carries no id or creation stamp. With no birth time the stamp is 0 and a team is known by its name only.

## send

`send` reads `firstId` right after calling `conv.handle` and before awaiting it: with several sends running at once this is correct only while `handle` emits its first entry before its first `await`.

## trackMemberChannel

A member's socket is closed on `exit` or `idle-stop` only when the event's pid is the one recorded at that channel's `spawn`: an old process's exit can land after the next spawn has opened a fresh channel.

## phoneSnapshot

`rev` is conversation rows × 1000 plus a counter of state changes (available, read-only, acting, busy) since the last row, capped at 999. A row's revision is its 1-based position among the conversation rows × 1000, so `after` stays valid across a restart; the counter is in memory, so `rev` can drop after a restart while no row was added. An `after` above the current `rev` is read as absent.

## submit

The request id is written to `PHONE_FILE` before the turn starts, so an id is never run twice even after a crash mid-turn. The desktop `send` has no text cap; `SUBMIT_MAX` is the remote server's `MAX_BODY` in characters.

## nodeConnect

`hello` runs with the pasted token before `setToken`, so a token the node refuses is never written. The reply and the Members rows carry the node's grants, never the token; `allows` comes only from the last `hello` the node answered (`refreshHellos`), not from any local setting. A peer row with an `http:` url is marked `unencrypted` only when `destinationOf` finds no ssh host or complete cloud block, the same verdict peer-wiring.js uses for `direct`.

## peerAnswer
The lead's output cursor is read after the node answered `delivered`, not before the send: a lead's answer takes a model turn, so nothing is missed in practice. It stops at `PEER_REPLY_DEADLINE_MS` after it started, so with one read of up to 8 s past it the wait stays inside the 300 s the act verbs extend the call by, and when acting reads off.

## refreshHellos
A hello result is kept only if `linkGen` for that node is unchanged since the request started; connect and disconnect bump it.

## helloRefresh
`membersRefresh` does not wait for it: a dead node's hello would hold the view for the client timeout. It signals `membersChanged` only when `helloSig` changed, because the console reloads the view on that signal and the reload calls `membersRefresh` again.

## openStream
One stream per node, for the teams whose hello grants `events`; other teams stay on the board poll, which skips streamed teams while their stream is heard (see `coverageOf`). The cursor is written after the event is queued: a crash in between replays the event, and the event id built from the cursor drops the replay. With no stored cursor, `resync` writes the cursor the node's first ping gave only if that ping landed before the board reads finished; otherwise a restart before the first event re-reads the boards again.

## peerEvent
The node sends a permission hold twice, as `ticket-blocked` from the ticket store and as `seat-attention`; the per-stream `blocked` set queues the first only. A release is queued only for a hold this stream queued.

## runReviews
Waits for any running gap re-read first, so a check never reports from a board that a gap left out of date.

## coverageOf
A node with an entry in `streams` is read only while its stream was heard within `STREAM_FRESH_MS`; a hello or a board read never makes it read, since the hello and board routes can answer while the events route fails. Until then `pollOnce` reads its boards, and an event the poll queued is not queued again when the reopened stream replays it (`polledDown`, cleared by a re-read).

## troubleOf
The ticket store's event `at` is the `at` the node streams for the same escalation (ticket-events.js `shape`), so an escalation heard on the stream is matched on the re-read by `at`. A permission hold is found from the board's `permission-hold` events, which only a stream-io seat with a ticket records, and from the seats route's `attention`, which a terminal seat's dialog sets. Trouble is queued at the re-read's time, not the board event's, so it sorts after the re-read's open line for the same ticket and is the state the prompt shows; the board event's `at` lives only in the ref.

## streamClosed
On `malformed` the stored cursor is dropped and the stream reopened at once only if the failed request carried a cursor, so a node that refuses even a cursorless open is retried by the next poll, not in a loop.
On `gone` the stream reopens at once from the stored cursor: the new handle is made for the current address, so only another address change can close it as `gone` again.

## confirmPeer
An act calls it at entry and again just before the node's act route, each time with a hello of its own (`helloNow` unshared), so the identity compared is never older than the act. Reads (`guardPeer`) and stream events share one in-flight hello per node. A hello that names no `teamId` for the team refuses nothing: the node's own grant decides. A failed hello refuses an act as unreachable and lets a read go on to the node.

## switchBackend

A turn stopped by the switch can still be inside `build`; `epoch` moves at every `teardown`, so the parts it built for the old supervisor are thrown away although the service holds the lock again.

## rebuildStepped
It calls `restart` and not `switchBackend`: with no turn running there is nothing to stop, and an `await` there would let the operator's next message start on the processes that are about to go. While a turn runs it waits, or the step would kill the turn that is reading the 20th answer; `steppedDown` keeps the old act gate from sending until then.

## floorRows
`readDurable` skips a month it cannot read. Here that would lose answers and look like missed ones, so a failed read throws. Rows from before `since` are left out because `n` starts at 1 again after `config.json` was reset.

## tellFloor
`told` is written after the inbox entry: a crash between the two gives the entry a second time rather than never.

## stillOwns
An `ask_lead` that continues the turn before goes to the team of that turn's question, unless the sentence of this turn names another (`namedTeams`). The team in `anchors` is only where the last send went, so it does not count against it; `ask_lead` without `same` is held to the mandate's team earlier, in the act gate.

## priorTurn
Counts every `operator` entry, a bare topic switch or a message to another conversation included; either one means there is nothing to continue.

## makeActs
The question sender goes to `createActs` as `ownQuestion.send` and not as `deliverAssistant`: `seatRun` arms `message_seat` once `deliverAssistant` and `seatOf` are there. An own question leaves `anchors` alone, or it would move where the operator's next message goes by default.

## runFollowUp

The answer to an own question is passed as a context part, not as the turn's text: `topics.commit` writes the turn's text to `topics/<member>.json`, and that answer may be stored only in `replies.json` and the act log.

## questionCounts

The page asks for `state` often and the log keeps every month. Outcome rows of a claim carry no `verb`, so `durable` finds it by the claim; one whose claim is older than this process shows within `COUNTS_KEPT_MS`.

## askedTeams

Reads the config at each call and names no team unless asking is `on`: between the write of the switch and the teardown a running answer still holds the act gate built before, and that one must send nothing.
