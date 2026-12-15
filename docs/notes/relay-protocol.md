# relay-protocol.js

## computeRosterFor

The hub's OWN sessions are a roster source alongside its peers', gated by the
target row's sharing tick (`peerSharesAgents`), not by relay: a node that dials
a peer directly shares nothing relayed, so it must not need relay to be listed.
A row without `shareAgents` follows its `relayAllowed`, which keeps every row
written before the tick existed exactly as it was. The only per-session
exclusion is `isLoopMadeSeat`.

Two of the five gates do not reach the local rows, and neither is an oversight.
Split-horizon cannot suppress them: it drops the target's own agents from what
is pushed back to the target, and the hub is never the target of its own push.
The both-endpoints gate genuinely does not apply — it exists so a third party Y
is advertised only when the operator marked Y too, and the hub is not a third
party but the operator's own instance doing the pushing; applying it would
require the hub to appear in its own allow-list, which nothing sets.

A peer's roster origin is its label, else its host, else its id — the first
that passes the name rule — which is the same `peerOriginSuffix` rule `_relayDm`
stamps on a relayed sender. The destination resolves that sender's suffix
through `findPeerByOrigin`, so a roster entry under any other origin would not
match it and the dm would arrive with no reply path.

The type filter is the one gate whose failure would be a privacy leak rather
than a routing bug. Bash sessions are private by design — no registry, no
socket, invisible to `[agent:who]`, not DM-able — so a bash session reaching a
spoke's roster would publish a session the operator believes is private. The
liveness gate has no local analogue because local sessions are live by
construction, but `selfLabel` must still pass `RELAY_NAME_RE` or the rows carry
an unroutable origin and are omitted entirely.

`localSessions` and `selfLabel` are parameters, not lookups: the function is
pure and its caller (`peer-wiring.js`) owns the manager read. That read is
`manager.list()`, the unscoped in-process listing the tray uses. The rule it
looks like it might trip — no IPC channel exposes a cross-workspace listing —
is about the IPC registration surface, where web-host dispatches any channel by
name for a connection bound to ONE workspace. The peer wire is bound to no
workspace, and a hub whose roster were workspace-scoped would advertise a
different set of its own agents depending on which window happened to be
focused. Cross-workspace is the correct scope here.

## isLoopMadeSeat

Reads the `ephemeral` field of a `manager.list()` row, which is the persisted
record's `ephemeral: true`, stamped only by `_spawnTicketSeat` (any ticket seat,
dispatch spawn or worktree) and `_handleTeamReview` (the cold reviewer and an
`[agent:team-review]` seat). It filters only the hub's own rows in
`computeRosterFor`; delivery never consults the roster, so a peer's reply to an
unlisted seat still lands (`_deliverClaimedDms` resolves `m.to` by name).
