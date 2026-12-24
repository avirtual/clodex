# remote.js

## RESOURCES

A literal, not a table generated from the router: a generated table cannot fail,
so it would describe a router that had drifted just as confidently as one that
had not. test/remote-resources.test.js walks the constant against the live
router in both directions — every advertised `(resource, verb)` must answer
something other than 404 on a fully-injected node, and every `name` must appear
as a literal `/api/<name>` path in this file.

`docs` is served read-only from the help corpus and is the one resource whose
route can fail on a healthy node: the corpus reads files off disk on first
touch, so a packaged install missing `docs/` throws out of the callback rather
than returning null. Every docs callback call is therefore wrapped, and the
answer is a 500 `docs unavailable` that names nothing about the filesystem. Its
gate is `_listDocs` like every other list resource, but the section and search
routes check their own callback too, because a partially-injected node (a peer
built by hand, a test) would otherwise 500 where it means 501.

`RESOURCE_CALLBACK` names ONE callback per resource, and that callback is the
single gate for both the 501 and the absence from the document: every route
branch of that resource reads the same one, so a node cannot advertise a
resource whose routes refuse. For the ones that list it is the LIST callback,
never the single-get — a node with a list and no get would otherwise advertise
nothing while serving the list; `catalogs` has no list, so its gate is its get
callback. `sessions` names no callback at all and is therefore never absent.

## TICKET_ID_RE

A ticket id is unique per team ROOT, not per node, so `GET /api/tickets/:id`
with no `?team=` has a real ambiguity to resolve rather than a lookup to
perform. Two boards carrying the same id answer 400 with `candidates` naming
every team that has it, because picking one would silently return a different
team's ticket to a caller who cannot tell. The single get filters the SAME rows
the list builds, so the two can never disagree about which board a ticket is on.

`state` is the four STORED values (`open`, `done`, `cancelled`, `all`), which is
what `resources/library/exec/clodex-team.json` filters on. A ticket in review is
stored `open` — review is a loop step, not a state — so `?state=review` is a 400
rather than an empty list that would read as "no tickets are in review".

## notifyInbox

The `/api/inbox` handlers deliberately broadcast NOTHING. The `inbox` SSE frame
is emitted from the notifications store's `onChange` (remote-wiring subscribes
`notifyInbox` to it), which is what makes a desktop-side mutation reach the
phone at all. A route that also broadcast would double every frame a phone-side
mutation produces.

The `POST /api/inbox/read/:id` handler re-reads the note after `markRead`
because `markRead` returns only whether the id exists: an already-read note must
answer with its ORIGINAL `readAt`, which is what makes the route idempotent in
the sense the app relies on.

The same holds for `POST /api/inbox/reply/:id`: its `replied` frame comes from
the store's `markReplied` emit.

## notifyAttention

The payload is stripped to `{ name, workspaceId, kind, ts }`: `attn.message` is
the tool preview (e.g. `Bash: rm -rf …`) and the events feed is box-wide, so
forwarding it would cross workspaces. The phone reads previews from `/api/inbox`.

## notifyActivity

The `activity` frame is `{ name, state, turnEnd, ts }`; `ts` is the seat's `activityTs` (epoch ms), null when unstamped.

## _handleSessionGet

Session rows (here and in the `/api/sessions` list) carry top-level `activityTs` (epoch ms), null when never stamped.

## resolveRemoteBasePath

`DEFAULT_REMOTE_BASE_PATH` is the EMPTY STRING, not `'/'`. `'/'` would make
`p === base` true for the root and 301 `/` to itself, and `p.startsWith('/')`
is true of every path, so the strip would eat the leading slash off all of them.
The empty string makes `if (base)` in `_route` the whole off-switch.

A refused value falls back rather than being sanitised: `/c/../etc` must not
become `/etc`, because an operator reading the env would then believe the mount
is somewhere it is not. The fallback is the caller's `fallback` argument, which
is how `resolveRemoteBasePathSetting` makes a garbage env keep the PERSISTED
prefix rather than dropping to no prefix.

## _route

`before` is parsed with `parseInt`, not `Number()`: an absent query param is
`null` and `Number(null)` is `0`, a finite cutoff that pages every note away.
`GET /api/inbox` with no `before` in test/remote-inbox.test.js is what holds it.

A roster row whose `origin` equals `via` is one of the pushing hub's OWN agents.
Those rows are kept, and the relay path is closed to them at two points:
`receiveRoster` marks `via` as a dm origin, which puts `_routeFederatedDm`'s
OUTBOX branch ahead of its relay branch for that origin, and
`_relayViaForOrigin` skips a roster whose `via` is the origin being resolved.
The outbox is the route that already works — it is how a reply reaches the hub
today: the hub sees its own `selfLabel` in the spoke's `dmOrigins` on the next
hello, claims, and `_deliverClaimedDms` hands the message to a live local agent.
A relay envelope instead would have the hub resolve `findPeerByOrigin` for a peer
that is itself, find none, and drop the dm — a row that resolves to a dropped
message is worse than no row.

The dm-origin mark is not a new exposure: `deliverDm` sets the same mark the
first time the hub dms the spoke, which is the only way these agents were
reachable at all before this change.

## bootId

Process-level on purpose: a settings write rebuilds the `RemoteServer` without
restarting the process, and that must not read as a restart to `bootId` consumers.
Computed once at module load so a hello does not fork `ps` per request.

## _handleTranscript

A role `user` message carries `images: [{ n, mediaType, data }]` (base64) or `{ n, mediaType, bytes }` (original over 1 MiB, or a thumbnail that failed), present only when the prompt had at least one image. `n` keys the message's `[Image #n]` mark and is unique within a message: folded prompts are renumbered. An image block without a mark still ships, numbered after the highest marked `n`. The `transcript-images` hello cap is pushed unconditionally: it announces the field, not the host-side 256px downscale, since originals are a valid value.

A role `user` message also carries `client` (e.g. `ios`) when its delivery was tagged `[agent:from user] (via <client>)` — the `client` a POST `/api/sessions/:name/dm` body named; absent otherwise. A folded message keeps its first prompt's `client`.


## _phoneSessionList

The session file is re-read whenever its mtime or size changed, never cached
past that: two instances serving one home (same `clodexHome`, different ports)
each write the whole record, so a cache keyed on the process would deny a
session the other instance just issued. The record's `token` is a SHA-256 of
the wire token, compared on load: a session issued under a previous token is
dropped, which is the lifetime the token-valued cookie had (it stopped matching
when the token changed).

## _maybeSetSessionCookie

The cookie's name carries the node's listening port (`this._port` after
`listen`), not the Host header's: a browser sends every cookie of a host name
to every port of it, so the name is what keeps two nodes on one host apart, and
the Host header is the browser's view, which a tunnel can renumber.
