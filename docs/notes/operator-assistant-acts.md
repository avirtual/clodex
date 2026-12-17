# operator-assistant-acts notes

## createActs

`run` checks job, generation, mandate verb, node and switch, then awaits the host's target resolution (`resolveLead`, `ticketOf`), then repeats the checks inside `serial`, the same queue `setMode` goes through. The claim append, the `deliverAsOperator` call and the outcome patch happen in that one serialized step, so an off that is queued while a target resolves wins and nothing is sent.

The resolved team is the mandate's (or `message_lead`'s `team` argument checked against it); nothing a binding returns names the team or the seat.

A claim found `pending` in the log at start is held as `unknown` and blocks the equal operation; no entry is ever replayed. A claim refused with a code in `NOT_SENT_CODES` (`deliverAsOperator` returned before writing anything) does not block, so a later request writes a new claim; `delivery` or an unlisted code blocks as `unknown`, until `clearUnknown` patches it `abandoned`. A `would` entry (dry) and a gate refusal (an `act` entry carrying `gate`) are not claims, and the loader skips the latter.

## operationId

`request_status`: sha256 of `[verb, node, team, seat, ticket, ticketVersion]`, first 32 hex. `message_lead`: the same over `[verb, node, team, seat, job id, sha256(text)]`. A peer act uses `['peer', node, team, ticket, job id]` and `['peer', node, team, job id, sha256(text)]`, so on a peer it is once per job.

## ticketVersion

`<state>#<events.length>`: tickets carry no version field, so a chase is new only once the ticket's state or event count moves.

## fileMode

The stop file forces `off`; an `acting` value other than `on`, `dry` or `off`, unset included, reads as `off`.

## peerRun
A peer act's node and team come from the member's assigned sources, rechecked inside `serial` before the claim and again after it; the args only select among them. `peer-*` codes in `NOT_SENT_CODES` are outcomes where the node sent nothing, so an equal request may claim again; any other peer failure blocks it as unknown. A 403 or `refused: not granted` counts as the turn's one send. A 401 calls the link's `revoked`, which marks the node as no longer accepting the Assistant, as a 401 on hello does.

## peerOutcome
The node's `accepted` state (still dispatching) is stored as `unknown`, like `unknown` and a lost reply whose lookup failed.
