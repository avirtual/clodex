# operator-assistant-routing.js

## submit
The 2500 ms limit runs from submission, not from when the router process takes the call: a message queued behind a slow call is routed by the host rule rather than waiting, and its call is then skipped.

## ROUTER_MODEL
`claude-haiku-5-5` is the cheapest model in `wire/billing.js`; the router answers one short JSON object per message.
