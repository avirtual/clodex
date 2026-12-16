# Operator protocol v1

An operator client (first user: the Assistant running outside the node) talks
to a node's remote server with its own credential. The node, not the client,
decides what that client may read: per client, per team, per verb.

## Credential

- Store: `operator-clients.js` `createOperatorClients`, file
  `<registry>/operator-clients.json`, mode 0600, written atomically. A row is
  `{ id, label, hash, created, revoked, grants: [{ team, verbs }] }`.
- A token is `opc_` + 32 random bytes in hex. It is returned once, in the reply
  of the desktop IPC call `opClients:create`; the file keeps only its sha256.
  No other reply, log, broadcast or error carries it.
- Clients and grants are written only through the desktop renderer IPC
  channels `opClients:list`, `opClients:create`, `opClients:revoke`,
  `opClients:setGrants`. A non-desktop caller (the web frontend) is refused.
  No remote route, clodexctl verb, agent intent or Assistant tool writes them.
- A headless node builds the store but has no way to write it yet: it has no
  desktop renderer, so no client can be created there until the local owner
  command lands.

## Scope model

- Grants are client x team x verb. Read verbs: `board`, `ticket`, `team`,
  `seats`, `seat_output`. Act verbs (`message_lead`, `request_status`) are
  stored now and served by a later protocol step.
- No wildcard team: `*` and empty team names are refused. A team with no grant
  row is refused, including a team created after the grant was written.
- Every request reads the store as it is at that moment: a grant removed or a
  client revoked takes effect on the next request, with no restart.

## Routes

All `GET`, under `/api/op/v1/`. A client lacking the grant gets
`403 { ok:false, error:'not granted', team, verb }`.

| Route | Verb | Answer |
|---|---|---|
| `hello` | none | `{ protocol: 1, node, bootId, version, client: { id, label }, grants }` |
| `teams/:team/board` | `board` | the team's tickets |
| `teams/:team/tickets/:id` | `ticket` | one ticket of that team, else 404 |
| `teams/:team` | `team` | the team manifest view |
| `teams/:team/seats` | `seats` | live seats of that team only |
| `teams/:team/seats/:seat/output?limit=` | `seat_output` | the seat transcript page; 404 for a seat of another team or of none |

The operator token reads these routes at full scope (`client` and `grants` are
`null` in its `hello`), so one client library serves both. The suite token is
refused here as on every non-suite route.

## What a client token cannot do

- It is accepted from the `Authorization: Bearer` header only. In `?token=` or
  the `clodex_remote_token` cookie it is 401, and it never seeds that cookie.
- A revoked or unknown `opc_` token is 401, even on a loopback node with no
  operator token.
- A non-loopback node with no operator token and no insecure override answers
  503 to a client token too: that fail-closed refusal runs before any client
  is identified.
- Every route outside `/api/op/v1/*` answers
  `403 { ok:false, error:'this token is scoped to the operator protocol' }`:
  it cannot dm, type into, control or restart a seat, restart the node, open
  the events stream, load the viewer page or reach `/api/assistant/*`.
- It cannot be widened by anything in a request: the token alone names the
  client.
