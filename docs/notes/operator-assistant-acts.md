# operator-assistant-acts notes

## createActs

`run` checks job, generation, mandate verb, node and switch, then awaits the host's target resolution (`resolveLead`, `ticketOf`), then repeats the checks inside `serial`, the same queue `setMode` goes through. The claim append, the `deliverAsOperator` call and the outcome patch happen in that one serialized step, so an off that is queued while a target resolves wins and nothing is sent.

For the lead verbs the resolved team is the mandate's (or `message_lead`'s `team` argument checked against it). For `message_seat` see `seatRun`.

A claim found `pending` in the log at start is held as `unknown` and blocks the equal operation; no entry is ever replayed. A claim refused with a code in `NOT_SENT_CODES` (`deliverAsOperator` returned before writing anything) does not block, so a later request writes a new claim; `delivery` or an unlisted code blocks as `unknown`, until `clearUnknown` patches it `abandoned`. A `would` entry (dry) and a gate refusal (an `act` entry carrying `gate`) are not claims, and the loader skips the latter.

## operationId

`request_status`: sha256 of `[verb, node, team, seat, ticket, ticketVersion]`, first 32 hex. `message_lead`: the same over `[verb, node, team, seat, job id, sha256(text)]`. A peer act uses `['peer', node, team, ticket, job id]` and `['peer', node, team, job id, sha256(text)]`, so on a peer it is once per job. `message_seat`: `[verb, source, seat, born, job id, sha256(text)]`, with `'peer', node` after the verb on a peer.

## seatRun

`job.address`, computed by the host from the operator's sentence before the turn, is the only source of the destination; the `seat` argument can only confirm it, and `team` or `peer` arguments are not read. A refusal never falls back to `message_lead`, `deliverAsOperator`, another machine or a seat of the same name.

A local send is refused while any of `deliverAssistant`, `seatOf`, `sourceOf` or `revalidate` is missing. On a peer the gate can recheck only the team source and the link; the seat's creation stamp travels as `born` and the receiving node checks it.

## NO_SEAT_VERB_RE

A machine from before the verb refuses the `seat` key before it looks at the verb, so its 400 reads "the destination is chosen by the node" and not "unknown verb".

## SEND_VERBS

One set of asked turns serves both verbs. `waitingFor` gets the seat name and the whole destination and may return one row or several; a row counts only when its `node` (absent for local) is the destination's.

## ticketVersion

`<state>#<events.length>`: tickets carry no version field, so a chase is new only once the ticket's state or event count moves.

## fileMode

The stop file forces `off`; an `acting` value other than `on`, `dry` or `off`, unset included, reads as `off`.

## peerRun
A peer act's node and team come from the member's assigned sources, rechecked inside `serial` before the claim and again after it; the args only select among them. `peer-*` codes in `NOT_SENT_CODES` are outcomes where the node sent nothing, so an equal request may claim again; any other peer failure blocks it as unknown. A 403 or `refused: not granted` counts as the turn's one send. A 401 calls the link's `revoked`, which marks the node as no longer accepting the Assistant, as a 401 on hello does.

## peerOutcome
The node's `accepted` state (still dispatching) is stored as `unknown`, like `unknown` and a lost reply whose lookup failed.

## withOwnWords
The copy comes from `job.sentence`, which `laneTurn` sets for an `operator` job only; after a hand-over it is still the line the operator typed, not front's wording. The composed text goes only to the lead (the delivery's own DM record and spill file included). `payload`, the operation id, the same-question comparison and the reply watch's `question` stay the model's text, so the watch is given the composed size as `bytes`.

With no room under a peer's limit even for the "too long" line, the model's text goes out alone with `source` `long`; with no room for the withheld line, alone with `withheld`.

`sendAsked` is `asksForSend` of his words: it picks the heading. Whether a send to a lead goes after a `brief` or `notes` read is `asksToSendTo`, which is stricter. The plain heading claims nothing about whether he asked, because the reader misses ordinary requests: "please pass this on" and "I want blue, tell the lead" read as no request, while an imperative wish ("notify riders when the car arrives") reads as one. The record keeps the name `asked` free: a row of the views holds his text there (`withAsked`).

## PEER_TEXT_MAX
The receiving node answers 413 for a `text` over 16384 bytes (`_opAct` in remote.js); a local delivery has no such limit.

## HEAD_IN_TEXT
A model text with the host's own heading at the start of a line is refused: anything after it would read as the operator's words. The text is tested with every line end made `\n`, because `^` under the `m` flag does not match after `\v`, `\f` or `\x85`.

## readNote
Whether a note was read is taken at the start of a `run`, before its first await; the sentence is compared once the destination is known, before the link is probed or anything is queued. A `brief` or `notes` that finishes while an earlier `message_lead` still resolves its target cannot have shaped that message, and refusing it would drop the operator's wish the prompt says to pass on first. `earlierCalls` holds the calls of the first try when `laneTurn` runs a declined message a second time. When a local target does not resolve, `asksForSend` only picks which refusal is given; nothing is sent either way. A read that found nothing is recorded with `NO_NOTE`.

## questionRun
Refusals for the subject, the ticket or a team elsewhere return without a gate row: a replay counts gate rows of `ask_lead` as needless questions. A `same` call is the exception: every refusal given here leaves one row marked `same: true`, so a replay can count and set it apart. One that breaks the tool's schema never gets here and leaves none.
`midTurn` is kept apart from `idleMs`: the activity tracker reports idle during a long tool call, and a turn interrupted there never reports its end, so `idleMs` has to go on counting or that lead would never be refused as cold.
A refused `same` does not mark the turn's allowance, so one call with a ticket can follow it. `ask_lead` is outside `SEND_VERBS` and `ACT_VERBS`, which stay the lists of what the product offers, so it reads and marks the turn's allowance itself.
An answer given again under the send form spends the allowance in `reusedIn`, apart from `asked`: a send to a peer that left before it and then fails deletes its own mark in `asked`, and must not reopen the turn to what the answer says.

## pilotFloor
The time of an answer is its row's `at`, not `ms`. An answer captured before a crash and logged at the next start carries the later `at`; start judges the generation before that row is written, so with `ms` a question already judged as missed could turn timely.

## knownLeads
The lead's name comes from the team manifest (`leadOf`) and not from `resolveLead`, which knows only a lead that is running: a ban on a stopped lead still counts.

## keepAsk
`tries` counts the puts since the last answer and stops at `TRIES_MAX`; `puts` counts all puts of the key and goes into `op`. Every put makes a new entry, so an answer that arrives after the question was put again lands on the old entry and is dropped.

## bind
Two turns are kept per conversation: once a turn has left its own row, a second `same` call in it still needs the rows of the turn before. The row is written before it is bound, so a restart never knows less than the running process.

## cannotAsk
Runs only under `on`, after the checks a dry question goes through too. The lead is read once, in the step that sends: `questionRun` decides about the wait from the same reading. `lead idle` is written with `wait`, not `denied`: that row binds the subject to the turn, so "ask anyway" with `same` finds it, also after a restart.

## keepSent
Sent questions have a book of their own (`sentAsks`), not evicted: `puts` goes into the claim's `op`, and an evicted key would start again at an `op` already claimed. A key whose claim surely did not reach the seat, or was abandoned by the operator, falls back to the put before it (`reachedPut`), or counts as not put when there is none; one with an unknown outcome is held back at any age. `spent` counts claims, whatever became of them.

## reachedPut

A put that surely was not sent stays in the chain for `puts`, so that no operation id comes twice; the repeat rule reads the newest put whose claim is not surely unsent.
