# operator-assistant-routing.js

## submit
The 2500 ms limit runs from submission, not from when the router process takes the call: a message queued behind a slow call is routed by the host rule rather than waiting, and its call is then skipped.

## ROUTER_MODEL
`claude-haiku-5-5` is the cheapest model in `wire/billing.js`; the router answers one short JSON object per message.

## startRouter
The router process is spawned at service start and has no idle stop, because the 2500 ms limit in `submit` would otherwise include a process start for the first message.

## byRouter
Member ids handed to `submit` are plain scopes, so the scope `namedWithTeam` returns is the member id. `named` still holds short names and projects without a team: the check of the router's choice and the recency rule read it, so "go on" in a home with a project `go` goes to `front`, not to the last member.
