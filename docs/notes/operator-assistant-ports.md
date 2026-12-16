# operator-assistant-ports notes

## createLocalPorts

The deps the service injects, each an existing function:

- `ticketsStore`: a `tickets-store.js` `createTicketsStore` instance; `board` and `ticket` call its `read` then `withArchive`.
- `loadManifest`: `team-manifest.js` `loadManifest` (throws on a missing team; caught here as `null`). `team` returns only name, root, lead, role template/dispatch and roster seat/role, so a manifest's suite `env` never leaves.
- `teamOfSeat`: a seat name to its team name (a string, or `null`). `team-manifest.js` `teamOfSeat` returns the manifest object, so `engine.js` `createOpAssistant` passes its `.name`; the session row's `team` is the fallback.
- `sessions`: `session-manager.js` `list()` rows, joined with each session's `activityTs` (the rows lack it, and `seats` shows `-` without it). Only name, role, activity, attention and ticket are copied out, never env or args.
- `transcriptPath` + `tailMessages`: `transcript.js` `tailMessages` over the path `session-manager.js` reads as `fs.realpathSync(pathFor(REGISTRY_DIR, name, 'transcript'))`.
- `execFile`: `child_process.execFile`. No existing runner does `git status --porcelain` + `git diff --stat` for a seat cwd (`engine.js` `fetchFileDiff` does one file), so the two calls are written here.
- `notifications`: the `stores.js` `notifications` store; only `list()` is called.
- `recordsLib`: `scripts/clodex-records.js` `loadScope`, `buildIndex`, `formatShow`; `recordsRoot` is its `defaultRoot()`. The text match over record files is written here.

## seatOutput

`team` is optional and `createTools` does not pass it: its own `seatTeam` check is the refusal there. With `team` given, a seat of another team returns `null`.

## inbox

With `team` given, a note is kept only when `teamOfSeat(note.from)` is that team, so a team-bound job sees no operator notes from other teams' seats or from non-seat senders.

## NO_SOURCE

A port returns `NO_SOURCE` when this host has no binding for the source at all (`seats` without `sessions`, `inbox` without `notifications`, the `--tools` stubs in `scripts/assistant-chat.js`); `createTools` refuses it as `unavailable`. `null` stays for a lookup that ran and found no such team, seat, ticket or scope (`not found`).

## host

`hostInfo` is the only source: `engine.js` `createEngine` passes the app version, its own start time, `SELF_LABEL` and `isPackaged()`; `scripts/assistant-chat.js` `--tools` passes the checkout's package.json version with a note saying so. Only the six fields are copied out, so a dep that carries a path or env never reaches the model. The latest published release is not read here: it needs the network.

## createRemotePorts

`seatOutput` asks the node's transcript route with `since` = `after` + 1 (the route's `since` is inclusive, `after` is exclusive) and does not filter by seq again. Refusal reasons are fixed words per client code; the node's own error text is never passed on, since it is peer-written. `seatFiles` serves `files` and `filePeek` only: op/v1 has no file diff route. `inbox` with `team` keeps only notes from that team's roster seats or lead, read from the node's team route; the node's `inbox` grant covers the whole Assistant, not one member's teams, so this filter is the only member-scope guard. A team route that is refused or unreadable refuses the inbox rather than returning it unfiltered.

## choosePeerPorts

The token store is read on every call (`connected`), so a token removed at the desktop takes effect on the next read with no rebuild; a node with no token goes to `createPeerPorts` unchanged.
