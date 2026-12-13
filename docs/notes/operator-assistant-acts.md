# operator-assistant-acts notes

## createActs

`run` checks job, generation, mandate verb, node and switch, then awaits the host's target resolution (`resolveLead`, `ticketOf`), then repeats the checks inside `serial`, the same queue `setMode` goes through. The claim append, the `deliverAsOperator` call and the outcome patch happen in that one serialized step, so an off that is queued while a target resolves wins and nothing is sent.

The resolved team is the mandate's (or `message_lead`'s `team` argument checked against it); nothing a binding returns names the team or the seat.

A claim found `pending` in the log at start is held as `unknown` and blocks the equal operation; no entry is ever replayed. Every claimed operation blocks its equal forever, including one whose delivery was refused: the promise is at-most-once dispatch. A `would` entry (dry) is not a claim.

## operationId

`request_status`: sha256 of `[verb, node, team, seat, ticket, ticketVersion]`, first 32 hex. `message_lead`: the same over `[verb, node, team, seat, job id, sha256(text)]`.

## ticketVersion

`<state>#<events.length>`: tickets carry no version field, so a chase is new only once the ticket's state or event count moves.

## fileMode

The stop file forces `off`; an `acting` value other than `on`, `dry` or `off`, unset included, reads as `off`.
