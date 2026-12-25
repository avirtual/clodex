# Operator protocol v1

An operator client (first user: the Assistant running outside the node) talks
to a node's remote server with its own credential. The node, not the client,
decides what that client may read: per client, per team, per verb.

## Credential

- Store: `operator-clients.js` `createOperatorClients`, file
  `<registry>/operator-clients.json`, mode 0600, written atomically. A row is
  `{ id, label, hash, created, revoked, grants: [{ team, verbs, teamId }], records: [scope], inbox }`;
  a row stored without `records` or `inbox` reads as no scope and no inbox.
- A token is `opc_` + 32 random bytes in hex. It is returned once, in the reply
  of the desktop IPC call `opClients:create` or on stdout of the owner command
  `create` (below); the file keeps only its sha256. No other reply, log,
  broadcast or error carries it.
- Clients and grants are written only through the desktop renderer IPC
  channels `opClients:list`, `opClients:create`, `opClients:revoke`,
  `opClients:remove`, `opClients:setGrants`, or the local owner command (below). A non-desktop caller (the web frontend) is refused.
  No remote route, clodexctl verb, agent intent or Assistant tool writes them.
- `opClients:remove` deletes a revoked client's row and its grants; a client
  that is not revoked is refused. The owner command has no verb for it.
- A headless node is managed by its owner with a local command on that box,
  which writes the store file directly (no network, no socket):
  `node scripts/operator-client.js --registry <dir> list | create <label> |
  grant <id> <team> <verb,verb> | ungrant <id> <team> | records <id> <scope,scope> |
  inbox <id> on|off | revoke <id>`. `create` prints the new token once on stdout; no other verb
  prints a token or hash. `grant` sets one team's verbs, binds them to the team
  now carrying that name, and keeps the others; `ungrant` removes one team's grant.
  `list` marks a grant whose team was replaced `(team no longer exists)`.
  Unknown verbs, and malformed or `*` team and scope names, are refused. The
  store reads its file on every call, so a running node honours a grant or
  revoke written by this command on its next request.

## Scope model

- Grants are client x team x verb. Read verbs: `board`, `ticket`, `team`,
  `seats`, `seat_output`, `seat_files`, `events`, `holds`. Act verbs:
  `message_lead`, `request_status`, `answer_permission` (see Acts below).
- No wildcard team: `*` and empty team names are refused. A team with no grant
  row is refused, including a team created after the grant was written.
- A grant belongs to the team it was given for, not to the name. Each team has
  an identity, `id` in its `team.json` (`tm-` and 32 hex digits, made at
  creation; a manifest without one gets it on first read,
  team-manifest.js `teamIdentity`). A grant stores the identity of the team
  carrying the name when it is written. Every check (reads, acts at entry and
  at dispatch, each event) passes only while the team now carrying that name
  has that identity; a team deleted and recreated under the same name is
  refused as `not granted`, and the grant shows as `gone: true` in
  `opClients:list`, in the desktop dialog and in `hello`, until the owner
  removes it or grants the new team. The identity is not a credential.
- A save keeps each grant's stored identity; only a grant for a team not
  granted before, or an entry with `rebind: true` (the dialog sends it when
  the new team of a replaced name is ticked; the owner command's `grant`
  always does), takes the identity of the team now carrying the name. An
  identity in a request is ignored.
- A grant written before identities existed, or for a name with no team when
  it was written, binds to the team carrying that name at its first use (or
  `hello`, or the next save), once; it is never re-bound after that.
- Every request reads the store as it is at that moment: a grant removed or a
  client revoked takes effect on the next request, with no restart.
- Two grants are not per team. `records: [scope]` lists project-record scopes
  (a record scope is not a team; `*` and empty names are refused), and
  `inbox: true` is one node-level flag for the node's inbox. A scope not
  listed is refused, including one created later.
- `setGrants(id, grants, { records, inbox })` over IPC `opClients:setGrants`:
  a key left out of the third argument keeps its stored value.

## Routes

All `GET`, under `/api/op/v1/`. A client lacking the grant gets
`403 { ok:false, error:'not granted', team, verb }` (`scope, verb:'records'` or `verb:'inbox'`
for the two node-level grants).

| Route | Verb | Answer |
|---|---|---|
| `hello` | none | `{ protocol: 1, node, bootId, version, startedAt, packaged, client: { id, label }, grants, records, inbox }`; each grant is `{ team, verbs, teamId, gone }`, `teamId` the team's identity (`null` when `gone` or not yet bound) |
| `teams/:team/board` | `board` | `{ team, tickets, total, truncated }`: the board, not the history. Open rows first: every ticket that is not cancelled and not closed — a `done` row is still open while it is `closedOut: false` and carries a `loopStep` or a waiting `mergeWaiting` (in verify) — then the most recently closed ones (newest `closedAt` first, at most 40), each cut to the board fields (`id`, `team`, `state`, `assignee`, `role`, `spec`, `report`, `events`, `reworkReasons`, the timestamps, `verdict`, `parked`…). The whole answer is bounded at 768 KiB so a long history fits every reader; `total` counts the team's rows and `truncated` the rows not sent. Open rows always arrive, shrunk in steps only when they alone exceed the bound: `spec`, `report` and rework reasons cut to a head sized from the budget (ending `… [cut]`) with the last 3 `events` and `reworkReasons`; then stubs (`id`, `team`, `state`, `assignee`, `parked` and the spec's first line); only past that are open rows dropped from the tail into `truncated`. A closed row that does not fit is cut the same way or skipped for an older one. On a root two teams share (`share-root:yes`) only the rows stamped with that team. remote.js `boardAnswer` |
| `teams/:team/tickets/:id` | `ticket` | one ticket of that team, else 404 — another team's ticket on a shared root is the same 404 as a ticket that does not exist |
| `teams/:team/activity?since=&until=&kind=&after=` | `board` | `{ activity }`: ticket-loop counts over the window (filed, merged, done without merge, cancelled, escalated, merge-failed, held, parked, spawn-failed, rejected, open now, and the failure event counts) from the ticket store and its archive, then one row per ticket that changed in it, its times as ISO UTC under named keys (`filed_at`, `done_at`, `closed_at`, `merged_at`, `cancelled_at`, `verdict_at` per review round; no `merged_at` without a merge), each REWORK round's first must-fix or `reason not kept`, escalated, failed, held and parked first, then cancelled, then multi-round, capped by bytes with `total`, `truncated` and `next` (the `after` that continues) (when the full rows exceed 11 KB they come in a compact form, `mode: "compact"`, without the named times). Default window the last 24 h; over 31 days, an inverted window or a bad time is 400. ticket-activity.js `activityOf` |
| `teams/:team/cost?since=&until=` | `board` | `{ cost }`: the team's `cost.jsonl` summed over the window: `usd` tickets, reviews, seats and total, `counts`, the five costliest tickets (`top`), `malformed` lines. ticket-activity.js `costOf` |
| `teams/:team/releases?since=&until=` | `board` | `{ releases }`: the `vX.Y.Z` tags created in the window in the team root's git repository, read from git on each request, newest first, each `tag`, `tagged_at` and commit `subject`, at most 40, with `total` and `capped`; `none` says why there are none when the root is not a git repository or has no version tags. ticket-activity.js `releasesOf` |
| `teams/:team` | `team` | the team manifest view for a client token: names, roles, roster and state, no filesystem paths, and `teamId`, the team's identity |
| `teams/:team/seats` | `seats` | live seats of that team only, each with `attention`: the kind of attention the seat is waiting on (`permission` and the like), `null` when none |
| `teams/:team/seats/:seat/output?limit=` | `seat_output` | the seat transcript page; 404 for a seat of another team or of none |
| `teams/:team/seats/:seat/files` | `seat_files` | the seat's changed files; with `?path=<absolute>` a peek of that file, confined by remote-wiring.js `confineRemotePath` as the phone's `filePeek` query is (403 `outside` past it, and `outside` for a node credential file — credential-sandbox.js `nodeSecretReadDeny` — by name, by resolved path and through a link, whatever the seat's folder); 404 for a seat of another team |
| `records/:scope?q=&limit=&match=` | `records` grant on `scope` | `{ total, records }`, newest first, metadata only; `q` keeps records holding every word; 404 for a scope with no records. `match=most`: `{ match: 'most', total, records }` ranked by the number of distinct words of `q` a record holds, with the Assistant's local search (`rank` in operator-assistant-retrieve.js) splitting the words and breaking ties (its score, then newest first); records holding none are dropped, `limit` applies after ranking, and each row adds `hits` (that number) and `status` (`open`, `closed` or `superseded by <ids>`, as the local metadata line shows it). Any other `match` is 400 `bad match`; an older node ignores `match` |
| `records/:scope/:id` | `records` grant on `scope` | one record with its `text`; 404 for an id of another scope |
| `inbox?limit=&before=` | `inbox` flag | `{ notes, unread }`, read only; the Assistant reads a page of 200 and states the total beside the notes shown, as a lower bound when the page was full and the total is not `unread` |
| `holds?team=<team>` | `holds` | `{ team, holds }`: every pending permission request on a seat of that team, the lead's own included. A seat is the team's when it holds one of the team's roles (the membership rule of `seats`, `via: "role"`) or when the team's lead spawned it outside a role or is the lead of its ticket (the seats whose permission requests are sent to that lead, `via: "lead"`); every row carries that `via`. A `via: "lead"` seat drops out while its lead is not live (restarting, say): its Assistant number closes as `gone` and the same request gets a new number once the lead is back. A stream request row is `{ seat, incarnation, id, tool, title, detail, truncated, choices: [{ id, label }], ts, fingerprint, answerable[, reason] }`: `incarnation` is the seat record's `incarnation`, minted per spawn, so a replaced process has a new one; `detail` is the request's input as JSON text cut to 4000 bytes, `truncated` saying whether it was cut; `fingerprint` is sha256 hex over the canonical JSON (keys sorted) of `{ seat, incarnation, id, toolName, input }` with the full input. A seat held on a Codex prompt or a screen dialog is listed as `{ seat, incarnation, id: null, ts, answerable: false, reason }`. A request without a single-use allow and deny is `answerable: false` with its reason |
| `events?after=<cursor>` | `events`, per event | an SSE stream; see Event stream |

The suite token is refused here as on every non-suite route.

## Peer principal

- A request that authenticates with the node's ordinary peer credential (the
  remote token in the `Authorization: Bearer` header, or no credential at all on
  a node configured with none) is served as the principal `peer`
  (remote.js `peerForm`). A peer link is unscoped by design: it can already
  type into any seat on that node, so it gets every team, every read verb, all
  three act verbs (including `answer_permission`) and the events of every team.
- Its `hello` answers `client: { id: 'peer', label: 'peer link' }`,
  `unscoped: true`, `grants` listing every team with all verbs and its
  `teamId`, `records` listing every record scope on the node and `inbox: true`.
  It reads every record scope, as the unscoped operator path did before; the
  inbox is served, as `/api/inbox` already is.
- The same token from the `?token=` query, or the phone session cookie it seeds
  (the viewer and phone forms) is not the peer principal: its `hello` keeps
  `client`, `grants`, `records` and `inbox` `null` and carries no `unscoped`,
  as before. A web-frontend token or any other secret is 401.
- In this mode the receiving machine cannot tell the Assistant from any other
  holder of its peer credential. A client token is how an owner limits one
  client.
- The Assistant (operator-client.js `probe`) asks `hello` once per peer
  connection when no client token is stored for that node: `unscoped: true`
  selects these routes with the connection's own credential; anything else
  keeps the read-only peer wire, and an act there is refused. A stored client
  token always wins, and every failure on it (401, 403, a token that does not
  fit the destination) is final: nothing falls back to the peer credential.
  The credential and destination are resolved from the peer connection at each
  request; a connection removed or changed after the act was claimed ends it
  `refused` with nothing sent, and a lost reply is looked up on the same
  connection only. The peer credential is never written to the Assistant's
  token store.

## Event stream

`GET /api/op/v1/events?after=<cursor>` is a server-sent event stream fed by
`operator-events.js` (`createOperatorEvents`), which engine.js fills from the
ticket store's events and from each seat's attention changes.

- Event names: `ticket-opened`, `ticket-done`, `review-verdict`,
  `ticket-merged`, `ticket-escalated`, `ticket-held`, `ticket-blocked`,
  `ticket-unblocked`, `ticket-cancelled`, `seat-attention`, `hold`,
  `hold_resolved`, plus `gap` and `ping`. Each event frame carries `id: <cursor>`.
- Data holds host-made fields only: `cursor`, `kind`, `team`, `at`, and
  `ticket` (with `verdict` ACCEPT|REWORK and an integer `round` where they
  apply) or `seat` and `attention` (the attention kind, `null` when cleared).
  No title, spec, message or other free text.
- `hold` (a stream permission request appeared) and `hold_resolved` (it was
  answered or disappeared) carry `team`, `seat`, `incarnation`, `id` and
  `fingerprint`; `hold_resolved` adds `outcome` (`allowed`, `denied` or
  `gone`) and `by` (`lead` for a permit intent, `desktop` for the Requests
  list, `operator` for `answer_permission`, `exit` when the seat's process
  ended, `null` when the host does not know, as for a request the CLI
  withdrew or a turn end).
  A request is pushed once for each team whose `holds` lists the seat, so a
  seat its lead spawned outside a role raises it on that lead's team too.

An event names a request but never quotes it: no tool name, title, detail or
other text the seat wrote rides an event. A client that wants to show the
request fetches it through `holds` and matches it by `id` and `fingerprint`.
- Each event is checked against the client's `events` grant on its team when
  it is sent. A grant removed mid-stream stops that team's events on the open
  stream; revoking the client closes the stream. A grant change or revoke made with the owner command (another process) is noticed within about a second.
- A cursor is opaque: store it and send it back unchanged, never parse it or compare it to hello's `bootId`. It is made of the event stream's own boot id (not hello's `bootId`, which names the node process) and a sequence number. The node keeps the last 500 events in
  memory. An `after` from another boot, ahead of the node or older than that
  ring answers a first `gap` event: re-read the boards, then continue from the
  `gap`'s cursor. A malformed `after` is 400. Without `after` the stream starts
  at now.
- `ping` carries the current cursor, once on open (after any replay) and every
  25 s. Silence is never evidence that nothing happened.
- The Assistant (operator-assistant-service.js `openStream`) keeps one stream
  per node that grants `events` on an assigned team, stores the cursor in
  `<assistant home>/op-cursors.json` (0600) after it queues each event, and on
  a `gap` or a first connect re-reads that node's assigned boards before it
  reports. Teams without the grant stay on the 5-minute board poll.
- The Assistant reads `holds` for every assigned team whose grant carries it
  (operator-assistant-service.js `refreshHolds`): when the app starts, each
  time a node's event stream opens (operator-client.js `events` `onOpen`),
  and before each operator turn of the member that holds the team. A `hold`
  or `hold_resolved` event only triggers that read, or closes the request it
  names; nothing from an event is shown. A local team is read through the
  same function the route uses, without the wire. The Assistant sends
  `answer_permission` with the seat, id and fingerprint it bound to the
  number it gave the request (operator-assistant-holds.js `createHolds`),
  never with values the model passed.

## What a client token cannot do

- It is accepted from the `Authorization: Bearer` header only. In `?token=`
  it is 401; a cookie is never read as a token, and it never seeds the phone session cookie.
- A revoked or unknown `opc_` token is 401, even on a loopback node with no
  operator token.
- A non-loopback node with no operator token and no insecure override answers
  503 to a client token too: that fail-closed refusal runs before any client
  is identified.
- Every route outside `/api/op/v1/*` answers
  `403 { ok:false, error:'this token is scoped to the operator protocol' }`:
  it cannot dm, type into, control or restart a seat, restart the node, open
  the `/api/events` stream, load the viewer page or reach `/api/assistant/*`.
- It cannot be widened by anything in a request: the token alone names the
  client.

## Acts

`POST /api/op/v1/teams/:team/acts`, JSON body, served by remote.js
`_handleOpV1Act` with the store `operator-ops.js` `createOperatorOps`.

| Verb | Body | Delivered text |
|---|---|---|
| `message_lead` | `{ op, verb, text }`, text at most 16 KB (413 above) | `text` |
| `request_status` | `{ op, verb, ticket }`, the ticket must be on `:team` | the fixed status request the local Assistant sends for that ticket |
| `answer_permission` | `{ op, verb, team, seat, id, fingerprint, answer }`, `team` equal to `:team`, `answer` exactly `allow` or `deny` | the single-use allow or the deny of that request, written to the seat; no text |

- The node picks the recipient: the team manifest's lead, delivered through
  `manager.deliverAsOperator`, so the lead sees `[agent:from user]`. A body
  with `to`, `lead`, or `seat` on any verb but `answer_permission`, is 400;
  any other unknown key is 400.
- `op` is client-chosen, `[A-Za-z0-9_-]{8,64}`, and keyed per client (the
  peer principal acts as client `peer`, and the remote token from a cookie or
  `?token=` as client `operator`; `client` is never taken from the request). A grant miss at entry is
  `403 not granted` and writes nothing.
- Order: grant check, append `accepted` (fsync), resolve the lead, recheck
  that the client is not revoked and still holds the grant, deliver, append
  the outcome. A grant removed or a client revoked in between gives
  `refused` with reason `not granted` or `client revoked`.
- Outcome reply: `200 { ok, op, team, verb, state, reason[, ticket] }`,
  `state` is one of:
  - `accepted`: taken by the running node and still being dispatched.
  - `delivered`: the lead took it.
  - `refused`: not sent. No lead, a lead not running or a delivery refusal
    is `refused` with the reason; nothing is queued for later.
  - `unknown`: accepted before the node last started, with no recorded
    outcome. Delivery is not confirmed and it will never be sent; the client
    uses a new `op` if it still wants it. The ops file is not rewritten: the
    load marks such an op as `unknown` in memory.
- The same client and `op` again: no second delivery, the stored outcome is
  answered, also after a restart. Same `op` with another team, verb or text:
  `409 operation id reused`.
- `answer_permission` goes to the seat, not the lead, so `seat` is allowed in
  its body. At dispatch the node refuses, each with its own reason: a seat not
  on `:team` by the `holds` rule (`seat <seat> is not on team <team>`), no such request on that
  seat (`no such request`, also once it was answered), a fingerprint unlike
  the request now held under that id (`request changed`), a seat on a Codex
  prompt or not a stream seat, and a request with no single-use choice for
  the answer (`no allow choice — available: …`; `allow` is never a
  session-wide or persistent choice). Otherwise it answers through
  `seatPermission` only (no terminal input, no dm to the seat), releases the
  ticket's permission hold as a lead's permit does, and tells the ticket's
  lead once on the permission channel that the operator answered it.
  `delivered` means the answer was written to the seat. Of two answers to
  one request under different `op`s, the first is delivered and the second
  is `no such request`.
- `GET /api/op/v1/ops/:op` returns the caller's own outcome, else 404.
- Store: `<registry>/operator-ops.jsonl`, append-only, mode 0600, one row per
  state: `{ client, op, team, verb, hash, len, state, reason, time[, ticket] }`.
  It keeps the sha256 and byte length of the text, never the text or a token.
  Rows older than 30 days are dropped on load, so an `op` is deduped for 30
  days.
