# Peering

One Clodex (the **consumer**) attaches to sessions on another Clodex (the
**owner** / "box") over loopback HTTP+SSE carried through an SSH tunnel or
tailnet. The same server also serves the phone web UI. Companion to
[architecture.md](architecture.md); DM federation semantics live in
[messaging.md](messaging.md) §4.

Reading guide for a change: **owner endpoints** → remote.js + the callbacks
built in remote-wiring.js · **consumer protocol** → peer-client.js ·
**tunnels** → tunnel-supervisor.js (one forward) + peer-tunnel.js (the set) ·
**settings reconciliation** → peer-wiring.js ·
**all UI** → renderer/peers-ui.js · **deploy** → peer-deploy.js + ssh-run.js.

## 1. Trust model (SETTLED)

- The server binds **127.0.0.1** unless `CLODEX_REMOTE_HOST` says otherwise;
  with no token, loopback trust is limited to requests whose Host, and Origin
  when one is sent, are loopback (`originRefusal` in auth-token.js, 403
  otherwise), so a web page in the operator's browser cannot drive the host,
  unless `CLODEX_REMOTE_INSECURE=1`, which lifts the token and the loopback-only Host
  requirement but still requires a loopback or IP-literal Host, so a DNS-rebound
  hostname is refused (a LAN hostname needs the token);
  a browser Origin, when sent, must match the Host with or without a token
  (`originMismatch`), so a page on another loopback port cannot ride the
  `SameSite=Strict` cookie; a forwarded port (ssh tunnel, tailnet share) still
  needs the token. A reverse proxy in front must pass the browser's Host
  through (`proxy_set_header Host $http_host;` in nginx), or every browser request
  fails `originMismatch` with 403.
  `_authGate` fronts the whole peer surface with the shared secret
  `CLODEX_REMOTE_TOKEN` (401 when one is set and the caller lacks it) and
  refuses a non-loopback bind with no token (503) unless
  `CLODEX_REMOTE_INSECURE=1`. Every endpoint that reads a JSON body answers
  415 unless the body is `application/json`.
  The phone page has no sign-in form: it signs in once by its address,
  `http://<host>:<port>/?token=<token>`, whose `token` is the wire token
  above; the node then issues a random
  32-byte session id as the cookie `clodex_remote_session_<port>` (HttpOnly,
  SameSite=Strict, Secure behind https), never the token, and keeps only an
  HMAC-SHA256 of each id keyed by the token in `~/.clodex/phone-sessions.json`
  (0600, the last 50), so a session survives a node restart and ends when the
  token changes; a `/?token=` hit from a phone whose session is live issues
  nothing. A browser sends cookies to every port of a host name, so the port in
  the name keeps two nodes listening on different ports from signing each other
  out (two nodes both on the default port, tunnelled to one host name, still
  do), and the value is a credential for this node only. A cookie is never read
  as the token itself: the pre-upgrade `clodex_remote_token` cookie is refused,
  the phone gets a 401 until it opens `/?token=<token>` once, and that hit expires the old
  cookie (`Max-Age=0`) so the browser stops sending the token to other ports.
- **A headless node should read its tokens from files.** On Linux
  `/proc/<pid>/environ` keeps the environment a process was started with for its
  whole life, readable by every process of the same user, seats included.
  `CLODEX_REMOTE_TOKEN_FILE`, `CLODEX_WEB_TOKEN_FILE`, `CLODEX_SUITE_TOKEN_FILE` and
  `CLAUDE_CODE_OAUTH_TOKEN_FILE` each name a file holding the one value. The file
  wins over the plain variable and is refused when its mode lets group or others
  in (use `0600`). For the first three a refused or missing file stops the node
  with exit 1, because running on would mean running with no token; for the
  Claude login the node starts without it. The plain variables still work, with
  one warning per variable at start-up. Either way `node-secrets.js` removes them
  from `process.env` before the first child starts: the three gate tokens reach
  no child, the Claude login reaches seats, terminal tabs and the voice engine
  only. A seat running as the node's user can still read a `0600` file of that
  user; the file keeps the token out of the environment, not out of its reach.
  The sandbox and `deploy node --docker` mount token files at
  `/run/clodex-tokens` and set only the `_FILE` names, so no process in the
  container, `docker-init` included, has a token in its environment. A container
  started with plain variables still starts: the entrypoint moves them into
  memory files the node deletes once read, but `/proc/1/environ` keeps them until
  the container is recreated. A sandbox with an image override, or on Linux with
  no host uid remap, still gets plain variables.
- **On a containerised node the trust boundary is the container.** This covers the
  sandbox, `deploy node --docker`, the compose file, the Helm chart and Fargate.
  A seat inside the node's container runs as the node's own user. That user owns
  the data directory, the session store and the token files, and has passwordless
  `sudo` in the image. It also owns the app code; a sandbox that remaps the user id
  does not, and `sudo` reaches it anyway. So an agent running in that container can
  do anything the node can, including reading the web and wire tokens and changing
  the code the node runs. Token files (since 5.283.0) keep tokens out of process
  environments and logs; they do not hide them from seats. When you deploy one:
  - Treat the node's tokens as known to every agent on it. Give each node its own,
    and do not reuse one that opens anything else.
  - Mount only what every agent on the node may read, and mount read-write only
    what every agent may change.
  - Do not mount the Docker socket, your home directory, ssh or cloud credential
    folders, or another node's data or token volume.
  - Count what the container reaches without a mount: a pod's service account or
    cloud role, a Fargate task role, an instance metadata endpoint, and every host
    the network lets it dial. Every agent on the node has those too.
- **A web address is shown without its credentials.** A proxy or peer url saved as
  `http://user:pass@host` is stored and dialled as saved; pages, other nodes and
  the log get it without the `user:pass@` part, plus a boolean
  (`urlHasCredentials`, `proxyUrlHasCredentials`, `proxyHasCredentials`). Saving the
  shown address back keeps what that seat, template or peer has stored, with or
  without credentials; save `http://@host` to remove them (`url-credentials.js`). A
  peer label is shown the same way when it is itself a web url; `user@host` is not
  touched. Move to Peer sends the seat's stored proxy, credentials included.
- **Only input and resize are token-gated** (single-holder control token) —
  that stops a read-only viewer typing by accident, not an attacker.
  Control *acquisition* is un-gated, last-wins ("both laptops are the same
  operator"); a token gate on restart/create would be theater since acquire
  itself is open.
- Identity comes from response content (`app:'clodex'` + host in hello),
  never from the port.

## 2. Owner side (remote.js `RemoteServer`)

Plain Node http+SSE, zero deps. Clodex behavior is injected as callbacks
(built in remote-wiring.js `syncRemoteServer`); an absent callback 501s its
endpoint and drops the matching capability from hello. The transcript on
disk is the source of truth — SSE signals "changed", clients refetch.

Endpoints: phone page (`/`), `GET /api/sessions|events`
(global SSE), `GET /api/resources` (the node's resource/verb document —
`{ok, version, resources}`, now `version: 9`, filtered to what this node's
injected callbacks actually serve; advertised as the `resources` cap, which is
unconditional),
`GET /api/sessions/:name` (one session, `{ok, session}`; 404 unknown or dead; every
session row carries `io: 'stream'|'pty'`),
`GET /api/sessions/:name/transcript?limit&since&after` — `limit` 1..500 (default 100, clamped), `since` a `seq` floor (int ≥ 0), `after` an ISO-8601 instant (rows with a `ts` before it drop, rows without `ts` stay; a malformed value is `400 {ok:false, error:'bad after (expected an ISO-8601 instant)'}`); answers `{ok, messages, cursor, complete, olderOmitted, fileBytes, bytesReturned, skipped}` where `messages` are `{role, text, ts, seq, interim?, images?, client?}` (the last `limit` after the filters, taken from the newest 16 MiB of the transcript aligned to a record boundary), `seq` the byte offset of the message's first record (plus the sizes of the earlier files for a sleeper) — only a filter floor, not an index or a count — and `cursor` the `seq` of the last user message; `olderOmitted` is true when records before the window were left out (the first message of a window that starts after byte 0 is left out too, being possibly cut), `fileBytes` the transcript's size, `bytesReturned` the bytes from the first served message to the end (`fileBytes` when nothing was left out), `skipped` the records over the 8 MiB per-record cap; a transcript that is `missing`, `replaced`, `truncated` or `unreadable` during the read answers `404 {ok:false, error, reason}` (a sleeper skips a period whose file is gone, so it never answers `missing`); a live seat serves its current CLI transcript; a sleeping assistant serves the concatenation of every recorded awake period's transcript (its `retiredSessionIds` then its `sessionIds`, oldest first, read as one file — the record keeps the last 20 ids in `sessionIds` and retires older ones to `retiredSessionIds`; a non-Claude assistant has no transcript handling yet and serves an empty history), so a `202 {queued}` reply is fetchable after the seat sleeps without holding SSE; `seq` restarts when a seat wakes (one CLI file per awake period) — `after=<iso>` is the cursor that spans sleeps (a user message with attached images carries `images: [{n, mediaType, data}|{n, mediaType, bytes}]`, thumbnailed to 256px on a desktop host, advertised as the unconditional `transcript-images` cap),
and `GET /api/sessions?workspace=<name or id>` (the list narrowed to one
workspace; an unknown value is an empty list), `GET /api/workspaces` (this
node's workspaces — `{id, name, open, lastFocusedAt}`, no window geometry),
`GET /api/peers` + `/api/peers/:id` (this node's peers, composed with their
tunnel and webTunnel status as the GUI's own list is — the list rows drop the
per-peer `sessions` array and the single get keeps it), `GET /api/teams` +
`/api/teams/:name` (this node's teams — the list is `{name}` rows, the single
get is the manifest plus live `activity`), `GET /api/sessions/:name/describe`
(docs/sessions.md; its `activity` may carry `turnsPartial`/`turnsSkipped` or
`turnsError`, which a peer on an earlier release ignores), `GET /api/tickets` +
`/api/tickets/:id` (every board read once, each row tagged with the team that
filed it — a root two teams share is one board whose rows carry their own
`team` stamp, so remote-wiring.js `ticketRows` keeps that stamp and labels an
unstamped row with the root's sole team, and `null` on a shared root or when the stamp names a team rooted elsewhere;
`?team=NAME` and `?state=open|done|cancelled|all` narrow it, default `all`, any
other state is a 400; `&view=board` answers the board cut of the op protocol — open rows, the newest closed ones, `total` and `truncated`, bounded by bytes (remote.js `boardAnswer`) — a ticket id is unique per team, so a bare id that exists
on two boards answers 400 `{error:'ambiguous ticket id', candidates}` and
`?team=` picks one), `GET /api/sandboxes` + `/api/sandboxes/:id` (this node's
containers — the list is `{id, label}`, the single get adds `state`, `ref`,
`sha` and `ports`; a node running inside a sandbox box has no sandbox manager,
so both 501 and the resource is absent from `/api/resources`), `GET /api/agents` +
`/api/agents/:name` (the subagent library — the list is the per-agent metadata,
the single get is `{name, content}`), `GET /api/worktrees?repo=` (the git
worktrees of the repo containing an ABSOLUTE `repo` path — 200
`{ok:true, repo, worktrees:[{path, branch, head, isMain, detached, locked,
prunable}]}`; a missing or relative `repo` is a 400
`{error:'repo must be an absolute path'}`, a path in no git repo a 404, and a
node wiring no worktree callback 501s with the resource absent from
`/api/resources`; the returned `repo` is git's TOPLEVEL for the path asked
about, not the path itself, so a request naming a subdirectory answers with the
anchor its worktree paths share),
`GET /api/peer/hello` (identity + caps + `dmOrigins` +
`srcDir` + `webHost` + `wirescope`), `GET /api/sessions/:name/attach` (per-session SSE: b64 scrollback replay
+ telemetry seed), `POST /api/sessions/:name/control|input|resize` (input+resize
token-gated; out-of-range resize is a 400), `POST /api/sessions/:name/query` (pull-on-demand
popover data; kind whitelist lives in the injected callback — `files` answers
`{ok, cwd, files, filed}` where `filed[]` is the seat's spilled intent bodies,
handoffs and inbound message spills, newest first, capped at 50 independently of
`files`, each `{path, kind, head, bytes, ts}` with `path` byte-identical to the
transcript literal (entries seeded from disk after a restart carry kind
`intent` for every spill-dir file, a handoff being indistinguishable there); `filePeek` takes `{path, offset?, length?}` in bytes,
clamps `length` to `PEEK_MAX_BYTES`, echoes the range it returned with the cut
pulled back to a UTF-8 boundary, and fails with `{ok:false, code, error}` —
`outside` 403, `not-found` 404, `gone` 410 (listed in `filed` but since
removed), `not-a-file` 400 (dir, device, or a symlink — refused over this
server only), `unreadable` 500 — confinement decides `outside` before
existence is consulted, so a missing path outside the roots is `outside`, never
`not-found`; `filePeek` and `fileDiff` over
this server read only the seat's resolved cwd, `<REGISTRY_DIR>/spill/<seat>/`,
`<REGISTRY_DIR>/messages/<seat>/` and the project's
`<REGISTRY_DIR>/projects/<leaf>-<hash>/tasks/` (and, where the seats' work folder is apart, `<leaf>-<hash>/tasks/` in it), checked on the real path so a
symlink inside cwd cannot escape, and never a node credential file — the
read-deny list credential-sandbox.js `nodeSecretReadDeny` builds for seats
(`remote.env`, the sandbox token files, client tokens, the assistant's `op-tokens.json`, account credentials), matched without regard to case
is `outside` by requested and by resolved path whatever the seat's cwd, so a
seat whose cwd is the home folder does not expose them; the `filed` cap
string advertises all of this),
`POST /api/sessions/:name/dm` (operator message — the session is named by the
PATH; a `name` key in the body is ignored; body `{text, images?}` with
`images: [{mediaType, data}]`, at most 5, `image/png|jpeg|gif|webp`, base64
`data` of at most 5 MB decoded each, checked by `validateSeatImages` in
seat-images.js — a bad array is a 400 with its error string, and an empty `text`
is allowed when images are present; this route's body cap is `DM_MAX_BODY`
(five 5 MB images in base64 plus 64 KB; 413 above it, delivered as a connection
reset once the body is cut off, so encode without escaping `/` — Swift's
`.withoutEscapingSlashes` — or five near-5 MB images overrun it) where every other
route stays at 64 KB; a stream seat gets the images inline, a pty seat gets each one
written to `<REGISTRY_DIR>/messages/<seat>/img-<ms>-<n>.<ext>` (the messages
spelling is a link into `sessions/<seat>/messages/`, so a client that resolves
the path sees the latter) and one `Image: <path>` line per file appended to
the delivered text — the claude CLI folds that line into an `[Image #n]`
attachment marker in front of the text in the transcript it writes, so a
client confirming delivery by transcript must match the text, not the path
line; advertised as
the unconditional `images` cap; a delivery that fails on the box is a 500
`{ok:false, error}`, and only a missing seat is a 404; optional `ref` (≤128 chars of `[A-Za-z0-9._:-]`, else `400 {ok:false, error:'bad ref'}`) echoed top-level on the answer and returned in `turn.refs`; every `ok` answer carries a top-level `ts` (ISO, the node's clock, stamped before delivery), which `clodexctl exec` on a sleeper uses as its `after=` floor (a node older than 5.157.0 sends no `ts`, so the CLI falls back to its own clock and a skewed node may still drop the reply — loudly, as a non-zero exit); body `await: <ms>`
(capped at 60000) holds the reply for the turn: `200 {ok, turn}` with the turn
below, or `202 {ok, queued: true}` on timeout or seat death, or at once for a pty seat, whose turns the box cannot observe; a dm to a sleeping
assistant wakes it first, a refused wake forwards its `code`, 503 by default),
assistant-class seats under the `assistant` hello cap (sleep + wake wired):
`GET /api/sessions?state=asleep|all` (asleep lists only sleepers, all appends
them to the live rows, anything else is a 400) and `GET /api/sessions/:name`
answer a sleeper row from its record (`class: 'assistant', state: 'asleep',
activity: 'asleep', asleepAt, sleepReason, template, sleep, cost, wakes, memory`, a
null `activityTs` and null stats); a live assistant row adds `class: 'assistant',
state: 'awake'|'sleeping'` (sleeping = still closing after sleep), `template, sleep, cost, wakes, memory` (`memory: {profile: <bytes|0>, profileUpdatedAt}`); `POST /api/sessions/:name/sleep`
(200 asleep, 202 sleeping when mid-turn, 409 not an assistant / not awake),
`POST /api/sessions/:name/wake` (200 awake, 409, `code` forwarded; at the template's `sleep.maxAwake` with no idle sibling to evict, `503 {ok:false, code:503, error:'at capacity', retryAfterMs:30000}`),
`GET /api/sessions/:name/memory` (`{ok, name, units, brief}`; 404 unknown, 409
not an assistant); `GET|PUT|PATCH|DELETE /api/sessions/:name/memory/profile` (the seat's
profile document, docs/messaging.md §5 Profile: GET `{ok, name, profile, yaml, bytes, updatedAt}`,
`Accept: text/yaml` → the YAML or 204; PUT/PATCH JSON `{game?, notes?}` or `text/yaml`, `?merge=0|1` (default 1, merge by key, for PUT and PATCH alike; the seat's own notes are capped at 2048 bytes so `game:` can always grow);
DELETE `{ok, existed}`; 404 unknown, 400 not an assistant / invalid / over 4096 bytes); `PUT /api/sessions/:name/client-token` with `{token: string|null}`
sets the seat's game client token (`[\x21-\x7e]{16,512}`, written 0600 to
`sessions/<name>/client-token`; 200 `{ok, set:true}`), clears it on null or `''`
(200 `{ok, set:false}`), 404 for an unknown seat, 400 `bad client token`; a create
body's `client.token` sets it the same way after the spawn, answering `clientToken: true` (a bad one is a 400 and
nothing spawns; a team-lead create refuses any token with a 400; a write that fails after
the spawn answers ok with `clientToken: false` and `warnings: ['client token not stored']`, so set it again with this
PUT); the token file is read-denied inside the credential sandbox and is injected only into exec children's env, as `CLODEX_CLIENT_TOKEN`, never
an answer, the record or the CLI env; a seat without protectCredentials can read any seat's token file; SSE `proposal` `{name, cmd, id, payload}` when
the seat runs an exec def marked `proposal` (the player confirms it in the game;
nothing runs on the box; the event is best-effort, dropped when no client is connected, and
`turn.proposals` is the durable record); SSE `turn` `{name, text, intents, refs, proposals, costUsd, durationMs,
isError, ts}` after each assistant turn (`text` is the prose of the CLI's final
result, `intents` the `{type, sub?, cmd?}` heads, never bodies, `refs` every dm `ref` written since the previous turn, always a list, `proposals` every `{cmd, id, payload}` proposed since the previous turn, always a list); a dm to a sleeper whose `sleep.wakeOn` is a list without `'message'` is a `409` and wakes nothing; a reminder firing on a sleeper whose `sleep.wakeOn` lists `'reminder'` wakes it and the reply arrives as an unsolicited `turn`; create
`{name, template, cwd?}` spawns from a library template name only; DELETE on
an assistant destroys it (record, seat dir with memory and brief, the CLI
transcripts for both its live `sessionIds` and its `retiredSessionIds`, `pending/<name>`; answers
`{destroyed, transcripts}` with the count actually unlinked, plus `untracked: <n>` for the ids of a
non-Claude assistant, whose transcripts are not handled yet), `POST /api/restart` (app relaunch —
response written before the restart fires), `POST /api/sessions`,
`DELETE /api/sessions/:name`, `POST /api/sessions/:name/restart` (remote
create, destroy (same as Delete Session…; a worktree that cannot be removed answers `worktreeRemoved: false, kept: true, path, error`) and restart — all under the `create` cap, shipped together),
`GET /api/sessions/:name/args` + `PATCH /api/sessions/:name/args` (Edit Session
over the wire: read editable args + the box's dialog catalogs, apply an edited
patch with kill+respawn on `restart:true`; a sleeping seat is never started, the patch is stored and the answer carries `asleep:true`) and `GET /api/sessions/:name/skills` +
`PATCH /api/sessions/:name/skills` (Edit Skills over the wire: read the box's skill
catalog, persist the disabled/inject sets — a separate `POST /api/sessions/:name/restart`
applies) — all four under the `args` cap, shipped together — and `POST /api/dm` (optional `ref`, echoed in the response, deduped 10 min per origin+from; a malformed one is a 400; optional `task` envelope `{kind:'done', id:'tN'}` closes that ticket on the board and is answered in the response's `task.reply`, anything else is a 400; a delivery that fails is a 404) +
`/api/dm/claim` (federation, `dm` cap; a claimed record carries `ref` and `task` when the enqueued one did) and `POST /api/peer/roster` (hub-relay
federation, `relay` cap — the hub pushes this spoke the roster of agents on its
OTHER relay-enabled peers; see messaging.md §4a) and the operator inbox —
`GET /api/inbox?limit=&before=` (newest-first page + `unread`; limit clamped
1..200, default 50), `GET /api/inbox/unread`, `POST /api/inbox/read/:id`
(idempotent, 404 unknown), `POST /api/inbox/read-all` (`marked`),
`POST /api/inbox/remove/:id` (404 unknown) — all five under the `inbox` cap,
which is present only when the notifications store is injected.
The desktop Assistant, for the phone page: `GET /api/assistant/snapshot?after=<rev>`
(`{ok, available, readOnly, acting, rev, busy, entries}`) and `POST /api/assistant/message`
body `{id, text, seenRev}` (`{ok, requestId, status: 'accepted'|'known'}`; 400 bad id,
413 text over 65536 characters or body over 256 KiB). Both answer 404 unless the
Assistant's "Reachable from the phone" setting is on; no hello cap. Any holder of
the remote token reaches them, a peer included; a suite-scoped token gets 403.
The SSE stream then carries `assistant` with `{rev}` only. See
[operator-assistant.md](operator-assistant.md).
Under the `requests` cap (present only when the store, `openRequests` and
`replyNote` are all wired) the inbox gains three additive pieces: `GET
/api/inbox` adds `requests` (open permission dialogs `{name, workspaceId, ts,
message, pending}`, oldest first), `open`, `at` and `blindSeats`, and each note
gains `kind` (`'shout'|'other'`) and `replyable`; `GET /api/inbox/unread` adds
`open`; `POST /api/inbox/reply/:id` body `{text, client?}` answers a shout via
`manager.replyToNote` with the same client-tag spoof check as the dm route —
200 `{ok, id, repliedAt}`, 400 `empty`/`too-long`/`not-replyable`, 404
`unknown`, 409 `gone`/`unavailable`/`delivery`. A named `attention` SSE event
`{name, workspaceId, kind, ts}` fires on every dialog set and clear (`kind`
and `ts` null on clear); it is a trigger to re-read `/api/inbox/unread`.

Inbox changes push an `inbox` SSE event on `/api/events`:
`{kind:'added'|'read'|'read-all'|'removed'|'replied', id?, unread, note?}` (`added`
carries the full note). It is emitted from the STORE's `onChange`, not from the
routes, so a desktop-side mark-read moves the phone's badge and vice versa.
A peer entry marked `inbox: 'claim'` (set by the sandbox on its OWN box, and on
nothing else — a laptop peer's inbox belongs to its own operator) has its notes
COPIED onto the local inbox as `<seat>@<origin>` on that `added` event and on
every hello, then marked READ on the box — the note stays where the seat raised
it, so the box UI still shows the operator what they were told, while the badge
that nags is the desktop's alone. The read-mark is also what makes the claim
idempotent: only notes with `readAt == null` are claimed, so the next doorbell
or hello over the same page re-delivers nothing. Only a note the desktop stored
(`note.stored`, set by `_deliverClaimedInbox`) is read-marked; one whose store
threw stays unread and is retried, and a note re-delivered after a crash between
store and read-mark is deduped by its `<origin>:<id>` `sourceId`.

**The node itself** is a target with no resource row to advertise it.
`POST /api/restart` relaunches the ENGINE — the whole Clodex app on that
box, not a session — and is what `clodexctl restart node` spells; the response
is written before the restart fires, so a caller gets its 200 and then the
socket dies, which is success, not a transport fault. It is destructive to
every live seat on the box, so the CLI gates it behind `--force` in
`-o json|yaml`/non-interactive mode. A node running suite jobs
refuses a bodyless (or `{}`) restart: it raises the runner's admission
fence, counts the jobs, and if any are live lifts the fence again and answers
409 `{ ok:false, code:'runner-busy', jobs, error }`. The JSON body takes one of
two booleans: `wait:true` arms the idle waiter (the one `[agent:reboot]` uses)
and answers 202 `{ ok:true, waiting:true, jobs }`; `cutJobs:true` restarts now
and logs the cut count. Both together is a 400. `clodexctl restart node`
spells them `--wait` / `--cut-jobs`; `clodexctl upgrade` reads
`GET /api/testjobs` first and refuses a busy node unless `--cut-jobs` (no
fence on that path). The per-session cousin,
`POST /api/sessions/:name/restart`, restarts one seat and rides the `create`
cap instead; it wakes a sleeping assistant, and an assistant at its awake cap
answers 503 with `retryAfterMs`.

`version` in the resources document is a DOCUMENT revision, bumped when routes
move under existing rows — it went to `2` for the route moves that
shipped under `1`. It is deliberately NOT a compatibility gate: clodexctl asks
whether the resource and verb it wants are present in `resources`, never what
the number says, so an older node's `version: 1` document is accepted as long
as it carries the row.

Fan-out from the session manager (cheap no-ops when unattached):
`pushOutput` (4MB backpressure → destroy the stream — a half-open tunnel
renders stale-as-live), `pushTelemetry` (partial `{proxy}`/`{ctx}`/`{files}`
frames, client merges), `pushUiEvent` (small `{kind,args}` trigger, never
content — the viewer pulls via query; `file open` is never mirrored),
`notifyResize` (80ms trailing debounce + dedup), `notifyExit`,
`notifyActivity`/`notifyProgress` (bodyless `{name}` nudge per main-line request,
so the phone refetches interim text mid-turn)/`notifySessions`/`notifyDmMail`.

Notable callback semantics (remote-wiring.js): `createSession` routes the
live `manager.create()` (persists like `[agent:spawn]`); `restartSession`
routes the shared engine.js helper; `deliverDm` runs the same `_gatedDeliver`
cost-gate as local mail; `resizePty` tags `manager.resize(..,'peer-control')`
so the ops log can arbitrate perturbation reports; `onControlChange` chips
the owner's tab — control is never silent. Bash sessions are IPC-private
but **peer-visible** (attach/control/create work; DM and query don't).

- A `POST /api/sessions` body of `{ name, team }` takes a different arm: the
  receiving host looks `team` up in its OWN team manifest and spawns that team's
  lead through the local spawn handler, so template, prompts, exec grants and
  intents all come from the host's disk. Nothing else in the body is read (no
  `cwd`, `extraArgs`, `env`, `intents`, `execCommands`), and a `name` other than
  the manifest's lead is refused.
- A body of `{ name, template }` spawns from a library template through the same
  handler. The shipped one for game assistants is `clodex-assistant`; an
  assistant template with `sleep.maxAwake` first makes room like a wake does,
  else answers `503 {ok:false, code:503, error:'at capacity', retryAfterMs:30000}`.
- A program that creates or drives a seat this way holds the node's token, when
  one is set, and that token opens every seat on this node. An operator client token is refused
  on every route outside `/api/op/v1`.
- `CLODEX_REMOTE_CREATE=template` on the host refuses every create that names no
  template: `403 {ok:false, code:403, error:'create: this host accepts template creates only'}`.
  It also accepts only templates of `class: 'assistant'`, else
  `403 {ok:false, code:403, error:'create: this host accepts assistant templates only'}`,
  ignores the caller's `cwd` (the template's wins), and refuses seat import at
  begin and at commit with `403 {ok:false, code:403, error:'import: this host accepts template creates only'}`.
  Unset, or any other value, keeps bare and team creates.

## 3. Consumer side (peer-client.js)

**Unreachable is normal** (laptops sleep) — offline is calm, never an error.

`PeerConnection`: hello loop every 15s (`HELLO_INTERVAL_MS`). On wake:
refresh sessions, open the events feed, re-establish wanted attachments.
`identityChanged` (version/platform/srcDir/caps compare) forces a
`peer-state` emit even without an offline dip — an in-place update restarts
the box faster than the 15s cadence can observe, and the renderer would
otherwise keep a stale version forever. DM claims ride every hello tick
plus the `dm-mail` doorbell. `/api/events` also carries `filed {name}`, fired by
every writer that files a spill for that seat (wire-tee intent spill, context
handoff, inbound message spill): a payload-free refetch signal for `files`.

`needsUpgrade` is the dialect flag on `status()`: true when the far side is
online but too old to serve the sessions subresource wire. It is computed by
one `GET /api/resources` per hello IDENTITY, not per tick — `identityChanged`
already re-fires on every version or caps move, which is every way the far
side's dialect can change under a live connection. A hello with no `resources`
cap is classified true without the round trip. While it is true `_openAttach`
refuses to open the SSE at all: every attach on such a node 404s, and the
backoff would hammer it forever — so clearing the flag is what re-opens every
wanted attachment, since the probe is async and the hello's own re-open loop
runs while the flag is still true. The renderer shows `needs upgrade` in the
peer header and offers the existing Update Clodex button.

**Split HTTP agent pools are load-bearing** (SETTLED, fixed a live bug):
short requests use a keepAlive pool (8 sockets); SSE streams use an
un-pooled agent. One shared pool let a few attaches pin every socket and
starve control/input — dropped keystrokes and minutes-late stale acquires.

Attach streams reconnect with 1s→20s doubling backoff; **replay is
best-effort scrollback, not terminal state** — clients reset before
applying and re-replay (never resume) on reconnect.

**A wterm want is owned by a WINDOW and dies with it.** Each `_wterms` entry
carries an `owners` set of workspace ids (recorded from the IPC sender, strict —
an unresolvable sender is refused on BOTH doors, never defaulted: an open filed
under a placeholder could never be dropped, and an anonymous close can neither
be swallowed nor honoured without harming one case or the other); the stream is
torn down only when that set empties, so one window hiding a seat cannot detach
another window watching it. Both edges where a renderer stops existing drop the
window's wants — `did-start-navigation` (reload) and the window's `closed`
handler — because the renderer's own release edge runs off renderer state and
cannot survive either. Those drops tear down locally and send no close POST:
the owner sheds on the socket close, and a POST in flight would drop every
watcher of the seat, including a re-opened one.

`PeerManager.sync` reconciles from settings: a URL, label, token, inbox or
destination change = stop+restart that connection; removal emits
`peer-removed`. **`peer-removed` fires even on these edits** (attachments died
with the old connection — the UI must shed its tabs; the new connection
re-announces). The one exception is a managed (ssh/cloud) peer whose tunnel
respawns: only its local tunnel url moves while its destination key
(`resolvePeerUrls`' `dest`: sshHost or cloud block, plus remotePort) is
unchanged, so the connection is re-pointed and keeps its tabs, wterms and
control claims. Editing the target box changes `dest` and restarts.

`TunnelManager` (peer-tunnel.js) holds one `SupervisedTunnel`
(tunnel-supervisor.js) per ssh-configured peer — the supervisor carries the
forward, the manager decides which forwards should exist. While a tunnel is
down the peer has no address (`url: null`): nothing is sent for it, and the
connection object and sidebar presence stay alive-but-offline.

**Suite claims (the runner side of §2e).** peer-wiring.js gives every
`PeerConnection` a `suite-claimer.js` claimer (`suiteClaimerFor`). It rings on
every hello tick and on a `suite-mail` doorbell naming this node's label (its
own arm in `_openEvents`, not tied to dm claims or `identityChanged`). A ring
claims only when the peer row's label has a run grant (`runGrant(...).serve`),
the hello carries `suite-pull` and this node's engine exists; the engine is
reached through remote-wiring's lazy `getSuiteEngine`, so runner mode works
with remote access off. Each claim sends the claimer's `session`, minted once
per connection. It also rings when the events stream opens. A failed claim
(any answer without a calls list) is retried while the claimer runs and
`ready()` holds: 1 s doubling to 15 s, each delay times a random factor in
[0.5, 1], back to 1 s after a successful claim; a ring claims at once and
drops the pending retry, and `stop()` clears it. Only the claim fetch is
serialised: claimed calls run concurrently in two pools. A status poll
(`GET /api/suite/jobs` with an `ids` parameter and a `wait` of decimal digits)
runs in its own pool of 8 (`POLL_CONCURRENCY`); every other call runs in the
general pool of 4 (`CLAIMER_CONCURRENCY`), and a `DELETE` (cancel) bypasses
both, so it never waits behind a long poll. A call's deadline is its receipt
time on the claimer's monotonic clock plus `ttlMs`. A queued call is dropped,
with the `is past its deadline; not executed` line, the moment that deadline
passes. When a status poll starts, its `wait` is rewritten to the remaining
lifetime less `REPLY_RESERVE_MS` (10 s, kept for the reply's transport), at
most the requested wait and at least 0. A call with a blob fetches it first
(`suiteDeskBlob`, a raw GET capped at 4 MiB plus 64 KiB). A call whose
deadline has passed is not executed. Everything else goes through
`suiteDispatch` against the current engine, so a call outside the suite verb
table is answered 404, and the answer is posted with `suiteDeskReply`. Each
reply request times out at the call's remaining lifetime (at least 1 s, at
most the 120 s default). A reply the desk refuses is logged and dropped; the
lead's own retry reissues the request. A 410 `call expired` logs `reply arrived
after the call expired (<ms since receipt> ms)`, a 410 `call already settled`
logs `reply not needed, call already settled`, and any other refusal (404,
409, 400, any other 4xx) `reply not accepted (<why>)`.

- **Resend.** A reply that fails in transport (status 0: hang-up, timeout,
  refused) or answers 502, 503 or 504 is kept in memory and the same answer is
  sent again; the call is never executed twice. Delays are 500 ms, 1 s, then
  2 s, each times the claim retry's random factor in [0.5, 1]. It stops after
  6 attempts in all, when a resend would leave under 1 s of the call's
  lifetime, or at `stop()`, which clears every resend timer. A waiting resend
  holds no pool slot. At most 64 replies (8 MiB of bodies) are held; past
  either bound the oldest is dropped. `status().resending` counts them.
- Log lines: `call <id>: reply failed (<why>), resending` on the first
  failure; `reply delivered on attempt <n>`; `reply delivered (confirmed on
  resend)` when a resend answers 410 `call already settled`; `reply not
  accepted (<why>) after <n> attempts` on giving up; `reply not accepted
  (<why>) (resend dropped: too many pending)` past a bound.

- While the schedule is closed (`admit` false) a `POST /api/suite/jobs` is
  answered 503 `offer closed`; poll, output and cancel for existing jobs are
  still served.
- When the grant is withdrawn (offer off, scope back to discovery, or the
  peer unticked), the next ring cancels every job this claimer submitted and
  claims stop.
- The announce to a peer says scope `run` only while the hello carries
  `suite-pull` and the engine exists.
- `offer:get` carries `claims`, one row per ticked peer under a run offer:
  `claiming` with `lastClaim`, `not-connected` or `runner-off`. Preferences ▸ Test boxes ▸
  Offer test boxes shows them as status lines.

**Connections and the request-failure line.** The claim, blob and reply
requests go through their own agent (`_deskAgent`: `keepAlive: false`,
`maxSockets: 16`), so each opens a new connection and none is written to a
socket that sat idle in a pool. On a machine under load the client's idle
timer can fire late, and a request written to a socket the lead has already
closed fails with `socket hang up`; replaying it is unsafe, because a reset
before any response byte does not prove the lead did not act on it. Every
other route keeps its keep-alive pool. Any request to a peer that fails in
transport or times out (not an HTTP status) logs, at warn under `peer`,
`<label>: request failed: <METHOD> <route class> <code or message>
reused=<true|false> idle=<ms|-> after=<ms> timeout=<ms>`. The route class is
the path matched against a fixed table with ids and the query removed
(`other` when unlisted). `reused=true` means the request went out on a pooled
socket; `idle` is how long that socket sat free before the request took it,
and `-` when the socket was new. A `reused=true` failure with an `idle` near
the lead's keep-alive timeout points at a stale socket; `reused=false` does
not. At most one line per peer per route class per 10 s; the next one ends
` +<n> more`. A request cut off by `stop()` or `repoint()` logs nothing.
A response that started and then closed before its end (a FIN or a destroy
after the headers, which Node reports with no request `error`) fails the
request at once with `ERESPONSECUT` (`response cut short`); a reset still
reports `ECONNRESET` and an oversized body `response too large`, each once.

The request and suite pools close a socket that sits free for
`IDLE_SOCKET_MS` (4000 ms), below the 6000 ms after which a Node server closes
an idle keep-alive socket, so the client normally closes first; the retry
below is the backstop for a socket the peer closed anyway (an event loop
blocked past both, a tunnel passing the close late).

One case is retried: a GET, or a request sent with `_request`'s `retrySafe`
flag, through `_request` on the request or suite pool that fails with `ECONNRESET` or `EPIPE` (`socket hang up` included) on a
`reused=true` socket before any response header arrived. It is sent once more
through `_retryAgent` (`keepAlive: false`), so on a new connection; the caller
sees only that second attempt, which gets its own timeout, so the call may take
up to twice the request timeout. The first failure logs with the suffix
`, retrying on a new connection` (still subject to the 10 s limit); a retry that
succeeds logs nothing more, and one that fails logs the normal line whatever the
limit. Two POSTs set `retrySafe`: `POST /api/peer/roster` (the handler
replaces the sender's via table, so a repeat is harmless) and `POST /api/dm`
when the dm carries a `ref` and the peer's hello version is 5.126.0 or later
(`DM_REF_DEDUP_SINCE`, the first receiver that de-duplicates on `ref`); a dm
with no ref (a relay leg) or to an older or unknown version is not resent. A
`duplicate: true` answer to the resent dm is the first attempt's result: it is
returned without `duplicate` and raises no "already had ref" notice. Any other
non-GET, a fresh socket, a timeout, a failure after the headers (a cut
response included), and a
second failure are not retried, and a failed hello still marks the peer offline.

### 2a. Web view + the wirescope forward (t30b, t443)

Two hello fields advertise loopback services a consumer may FORWARD to, both
validate-or-null and both refusing rather than guessing (t30a): `webHost`
(`{port, tokenGated}`, or `{socket, tokenGated}` for a page that listens on a
socket file — the browser frontend; `tokenGated` says a token is required and
never what it is; a hello with both keys, or with a path `validSocketPath`
refuses, counts as no web page) and `wirescope` (`{port}` — the box's own wire
dashboard, gated on `WirescopeSupervisor.localReach()` so a box with the proxy
off or `CLODEX_WIRESCOPE=off` advertises nothing). A peer too old to send
either degrades to "no forward" — never to a default port.

`openPeerWeb` (peer-wiring.js) raises **two** forwards through the same
`web-tunnel.js` policy (pinned local port, readiness probe, give-up cap):
the web view, and a companion one to the box's wirescope. The web view's
forward ends at the port or at the socket file the peer reported:
`ssh -N -L 127.0.0.1:<local>:127.0.0.1:<port>` or
`-L 127.0.0.1:<local>:<socket path>`. The local end is bound to 127.0.0.1 by
name, so ssh's own defaults do not decide it. There is no fallback from a socket
to a port, and a socket page of a peer without an ssh host is not opened: only
ssh forwards to a socket file. The web view is `up` only after one request
through the forward got an HTTP status line, whatever the status. ssh stays
alive when nothing listens on the far end, so a live child proves nothing. An
attempt with no answer in 20 seconds is ended and retried on the backoff
schedule until the give-up cap. After `up` the forward is not asked again: when
the node restarts, requests fail until its listener is back and then the same
forward works. While the tunnel exists, every process on the desktop machine
that can reach the forwarded port has the page, under any account, even when the
node keeps its socket file for one user.

The web view opens in its own sandboxed Clodex window (`openRemoteWindow`, key `peer:<id>`), and
closing that window closes the tunnel. An open window is recorded in
ui-settings `peerWebOpen` with its last bounds, and reopens once per boot on
the peer's first online `peer-state`; a quit does not count as closing it.
Pressed on a node's web page, the same control sends the address to that page
alone, which opens a tab. The tunnel ends on the node's loopback, so a page that
is not on the node is refused and no forward starts.

The companion exists because the page is served BY the box, so its dashboard
links are built against the box's loopback wirescope. Unforwarded, the
operator's browser resolves them against ITSELF — where a local wirescope is
usually listening on the same default 7800 — and shows them their own dashboard
under a foreign session id. Confidently wrong, not visibly broken.

Rules, in order of what breaks if they go:

- **Subordinate.** It is raised with the web view and torn down with it, and it
  may never be the reason the web view fails: no wirescope on the box is a
  normal quiet case (the frontend opens with no dashboard link), and every call
  into it is wrapped.
- **Torn down on the web view's TERMINAL states too**, not only on
  `closePeerWeb`. A web tunnel that reaches `gave-up` has no caller behind it and
  the affordance renders `action: 'open'` at that state — so there is no close
  button left, and a companion that ignored it would keep republishing the box's
  unauthenticated wirescope on this machine's loopback for the life of the
  process. `down` is deliberately not terminal: it is one respawn from `up`, both
  ports are pinned, and only a fresh ↗ click re-raises the companion, so tearing
  it down on a blip would cost the link permanently.
- **Separate supervisor** from the web view's. The web manager's state is
  broadcast on `peer-web-tunnel`, which the renderer reads as the ↗ button's
  phase; a second tunnel emitting there under the same peer id would drive the
  button from the wrong forward.
- **Raised first**, because the browser pop reads its pinned local port when it
  composes the page URL, and a port picked after the pop is one the tab never
  learns.
- **Not raised for a token-gated box.** No pop means no URL is composed, so the
  forward would have no consumer — and t30b's decision stays where it is rather
  than being re-derived.

The local port reaches the page as `?wirescope=<port>`, the only channel into a
tab the box served. A PORT, not a base: `api-shim.js` composes `127.0.0.1:<port>`
from it, so a crafted value cannot re-point dashboard links at another origin.
That local base **wins over** the welcome frame's `wirescopePublicBase` — the
box's own idea of where it is publicly reachable is by construction not
reachable from a viewer on the far side of a tunnel.

`wirescopeBase()` is the SINGLE reader of that welcome field, and the base it
returns feeds BOTH t442's reachability gate (`unreachableProxyUrl`, which
suppresses a dashboard link with no base to rewrite to) and the rewrite itself.
That is not tidiness: if the gate read the raw welcome field while the rewrite
read the forward, a live forward would still be judged unreachable and
suppressed — the two tickets would cancel out, silently, in the one state they
were both built for. A source-level test in `test/api-shim.test.js` pins the
single-reader rule.

### 2b. Seat import (owner side, M-A2)

Move-to-peer's destination half. The moving box is the CLIENT; this box stages
what arrives under `<REGISTRY_DIR>/import/<id>/` (seat-import.js, M-A1) and then
spawns the shipped record as the SAME seat. Cap `import`, advertised only when
remote-wiring injected BOTH a `seatImport` and an `importCreate`; without either
every route below answers 501 `{ok:false,error:'import not supported'}`, so a
half-wired box never stages bytes it could not then commit. All four sit behind
`_authGate` like every other route — the file route included, which is the one a
wiring mistake would most plausibly leave open.

- `POST /api/import/begin` `{name, record}` → `{ok, id, dropped}`. Refuses
  before any staging dir exists when the name is live or persisted here
  (`importCreate.check`), as well as on seat-import's own dir collisions, and
  when `record.cwd` cannot be a folder on THIS box: its parent must exist and be
  a directory (the leaf may be absent — `importCreate`'s `ensureDir` makes it),
  the path itself must not be a file, and it must not fall inside this box's
  `REGISTRY_DIR`, `~/.claude` or userData (`refuseUnder`, passed in by
  remote-wiring so the module stays pure). Each refusal is a sentence the far
  OPERATOR reads in the move dialog and names this box by `hostLabel`. A wrong
  far path therefore costs nothing: the source has not quiesced yet, no staging
  dir was opened, and nothing is left behind to clean up on a retry.
- `PUT /api/import/<id>/file/<relPath...>` — RAW body, not JSON. Per-request cap
  `IMPORT_CHUNK_MAX` = 4 MiB (413 past it); `offset` from
  `Content-Range: bytes <start>-<end>/*`, absent header = 0. `<id>` must match
  `^[0-9a-f]{16}$` at the route as well as in the module. Reply `{ok, size}`.
- `POST /api/import/<id>/commit` — installs, then calls the injected
  `importCreate`, which seeds the shipped `createdAt` into persistence before the
  far `create()`. Reply `{ok, name, pid, cwd, sessionId, installed, dropped}`. If the
  install succeeded and the create did not: 500 `{ok:false, error, installed}`
  and the files STAY on disk — the transcript is the expensive thing, and the
  client can retry the spawn alone through `POST /api/sessions` with `resumeId`.
- `DELETE /api/import/<id>` — abort; the staging dir goes.

Trust posture is the remote-create posture, unchanged: the peer token is the
auth, `execCommands` is forced `[]`, intents go through
`withoutPrivilegedIntentsFor`, env through `sanitizeFlat`. The ACCOUNT is mapped
by LABEL, never by path — `record.accountLabel` is looked up in this box's
accounts and `env.CLAUDE_CONFIG_DIR` is rewritten to the far dir on a hit; a miss
deletes the key (far default account) and reports `account:<label>` in `dropped`.
A source-box config path never reaches `create()`. Transcript bytes are opaque:
staged, hashed, installed, never parsed. Logs carry sizes and names only.

Consumer half: `PeerConnection.importSeat({name, record, files, onProgress})`
drives begin → chunked PUTs → commit and aborts on any failure, streaming a file
from disk in 4 MiB reads rather than loading a transcript whole. It is a wrapper
over `importBegin({name, record}) → {ok, id}` and `importShip({id, files,
onProgress})`, split so a caller can ask begin to JUDGE the record before it
pays for anything — `moveToPeer` probes with `importBegin` before it quiesces,
and `importAbort(id)` reaps the staging that probe opened on the arms that never
ship. `_requestRaw` is `_request`'s sibling for the non-JSON leg (same auth
headers). `canImport` rides `status()` next to `needsUpgrade`. A commit whose
reply is lost (`importShip` → `{unreached:true}`, no DELETE) is settled by
the commit itself: a `GET /api/sessions/<name>` probe (`sessionGet`) that finds
the seat is a cheap landed shortcut, but a 404 there proves nothing (the box
answers from its live map, before a still-running create registers the seat).
Otherwise `moveToPeer` re-POSTs the commit on the same staging id
(`importShip({id, files: [], retry: true})`, which never DELETEs). The box keeps
one in-flight promise per staging (`_handleImportCommit`), so a re-POST during
the first commit's create answers that create's result, and one after it answers
`unknown staging`. `ok` takes the success arm; any reached refusal (unknown
staging or other) and an unreached re-send both archive the local copy as
`unknown` without a respawn. A local respawn happens only for a refusal the box
returned to the ORIGINAL commit.

### 2c. Suite jobs (owner side: runner mode)

A node started with `CLODEX_SUITE_RUNNER=1` is a test runner: remote-wiring
builds one `suite-runner.js` engine (`suiteRunnerOptions`: work root
`CLODEX_SUITE_WORK`, default `/var/lib/clodex-suite` on Linux and
`<Clodex home>/suite-work` on macOS; `CLODEX_SUITE_ISOLATION=none`
for a loopback throwaway box; `CLODEX_SUITE_PACK_MAX_MB`, default 1 GiB) and injects it as
`suiteRunner`. Without it every `/api/suite/*` route answers 501 and hello
carries no `suite` cap.

The same choice is stored as the ui-setting `suiteRunner`
(`{ enabled, isolation: 'user'|'none', work: <absolute path>|null, boxImage? }`, default
`null` = off; `sanitizeSuiteRunner` in stores.js loads an invalid or absent
record as off). `boxImage` is optional: an image id `sha256:<64 lowercase hex>`
for box jobs; a tag or any other string invalidates the record, and null or
absent is stored as no key. Preferences ▸ Test boxes ▸ Test runner edits it through the
`suiteRunner:get` / `suiteRunner:set` IPC, registered under the
`enableTestBoxes` seam on both hosts, so the browser view of a headless node
(operator token) can make it a runner; `settings:set` drops the key, and no intent writes it;
clodexctl and the remote routes change only its slots, exclusive rule and box options (below). Each env var, when set, wins over its field:
`CLODEX_SUITE_RUNNER=1` forces on (any other value forces nothing),
`CLODEX_SUITE_ISOLATION` forces isolation, `CLODEX_SUITE_WORK` forces the work
root, `CLODEX_SUITE_BOX_IMAGE` forces the box image (a value that is not an
image id forces it to none); `suiteRunnerOptions` returns the forced fields as `forced`,
the image as `boxImage` (null when unset) and the UI
shows them as "set by environment". A save applies without a restart
(`reloadSuiteRunner` closes the old engine and rebuilds the remote server, so
hello caps follow). A save while jobs run is written at once and answered
`pending: true` (`applySuiteRunner`): the runner drains (`drain` — running jobs
finish, no queued job starts, submits still queue, `info` reports every slot in
use), then reloads; queued jobs survive the reload, and uploads in flight are retried by the lead as a runner restart. Saving the live record
again ends the drain without a reload.

A restart that waits (Restart When Idle, `[agent:reboot]`)
also waits for this runner's live jobs: running, building, queued and
awaiting-pack (`suiteRestartJobs` in remote-wiring.js, fed to the idle waiter).
While the wait is armed the runner is fenced (`fence` in suite-runner.js):
`info` reports every slot in use and a new submit is refused with 409
`runner is restarting`, code `runner-restarting`, which the lead repicks around
or classes as a transient `runner-restart`; polls, output, cancels, uploads and
leases of admitted jobs keep working. The wait is bounded by the waiter's 30-minute (45 when held)
cap, after which the restart is dropped with a notice and admission reopens; a
cancel reopens it too, and nothing about the fence is persisted. `Restart Now`
still cuts the job.

The waiter records what held each tick (`currentBlockers` in restart-waiter.js:
busy seats with their team, test jobs, exec runs, merges, operator typing),
each with how long it has held continuously. An exec run stops holding 10
minutes after the later of the wait's arming and the run's own start; a ticket
merge and its post-merge suite hold for as long as they are in flight, however
late they began. A run that begins late in the wait may therefore still be
holding when the 30-minute cap (45 when held) arrives, so the restart is
dropped with its notice and must be asked for again. A drop names the blockers,
capped at 10 then "+N more", in the desktop notification or headless log
(`giveUpBody`) and in the requester's `[agent:reboot] reboot DROPPED — sessions
stayed busy for 30m: …` line (45m when the wait held the host). At 10 minutes
the requester gets one passive progress line. Arm, a blocker-set change (at
most one per 30 s) and the end each broadcast a `restart-wait` ipc-message and
a host log line; while armed, `[agent:who]` leads with `restart waiting since
HH:MMZ, asked by <seat>; waiting on: …` — every blocker for a requester, its
own team's plus a count of the rest for any other seat — and the menu's
pending-restart dialog leads with the same line.

While a restart waits, new ticket work on this host is held (`createHostHold`
in host-hold.js): a `task start`, `task add … start`, cap-freed start or
one-shot `task assign` parks the ticket `parkedBy: 'restart'`, unstarted and
with no seat, and replies `held until the waiting restart ends (asked by
<seat>)`. When the wait ends without a restart the held tickets start (within
the hand cap); after a restart the next ticket sweep starts them. A held wait
is capped at 45 minutes instead of 30. A hold that ends without a restart
leaves a cooldown as long as the hold was up (`hostHoldFreeAt`, the one
persisted field); a wait armed inside it is not held, and the reboot reply and
the `[agent:who]` line say `not held until HH:MMZ`. Granting `reboot` is
therefore host-wide authority to hold new ticket work for every team on this
host for the length of one wait, bounded by that cooldown.

The hold also covers new delegated suite runs this host would submit, so the
wait for this host's outbound runs can end: the suite client (`hostHeld` dep,
`held()`) starts no `run` or `shadow`, and takes no resubmit, repick, reroute
or move; a hand's routed `clodex-run-tests` is refused at once and the seat is
told once to run again when the hold ends or after the relaunch
(suite-hold-notice.js); a gate:on verify is deferred and starts at the hold's
end or at boot; a due automatic box retry waits likewise; a shadow comparison
is recorded `skipped: 'host-hold'`. It does not cover runs already submitted
(they poll, cancel, read output and end as before), runs recovered at boot,
local hand runs, home-suite verifies, the post-merge suite of a merge already
made, or anything on the runner side.

A desktop quit with a live runner job is stopped once and asks: `Quit When
Finished` fences the runner the same way and quits when the jobs end (a second
quit meanwhile offers `Quit Now`, `Keep Waiting`, `Cancel Quit`; at the same
30-minute cap the quit is dropped with a notice and admission reopens), `Quit
Now` cuts the jobs, `Cancel` keeps the app running (`createQuitGuard` in
restart-waiter.js). With no live job a quit is immediate, a restart already
fired passes straight through, and a quit that proceeds leaves the fence up.
A headless node's `[agent:reboot]` waits for the jobs and fences the same way
and its reply names them; `/api/restart` refuses while they run unless the
caller sends `wait` or `cutJobs` (see the node target above), and a cut is
logged with its count. A signal (SIGTERM/SIGINT/SIGHUP) or a crash still cuts the job;
a headless signal logs how many. Closing the last window on Linux/Windows goes
through the same quit guard as Quit; a cancelled quit leaves the app running with no window, and launching Clodex again reopens one.

`shares` is optional: at most 8 `{ name, path, version }` rows, `name` in the
session-name grammar and unique, `path` absolute, `version` matching
`^[A-Za-z0-9._-]{1,64}$`. An invalid list drops only `shares`;
`suiteRunner:set` refuses a record whose list would be dropped. Edited in
Preferences ▸ Test boxes ▸ Test runner ▸ Shared folders, through the same IPC. `info`
answers `shares: [{ name, version }]`, never a path. A box job's submit may
carry `shares: [{ share, version }]` (400 `bad shares` when malformed); at job
start, after setup and before the test command, `shareMounts` in suite-runner.js
resolves each folder's realpath and ends the job `box-failed`, with a stderr
line naming the share, when the name is unknown, the version differs from the
owner's, the folder is missing or not a directory, its path holds a comma, it
equals, contains or lies inside the work root or the state dir, or the tree
already has a `.shares` entry. Each mounted share is stamped as
`env.box.shares: [{ name, version }]` from the runner's own record. The version
is the owner's assertion: Clodex does not hash the folder, and a share is
readable by box jobs from every peer allowed to run jobs here.

The runner's `activity()` is the operator's read of what it is doing; it is
never on the wire (`info()` keeps only job ids). It returns
`{ at, slots: { total, inUse }, running: [job], waiting: [job], recent: [done], box }`:
a job is `{ id, team, ticket, kind, origin, isolation: 'native'|'container', image, definition, phase, queuedAt, startedAt, runStartedAt, lastOutputAt }`
(`startedAt` when setup began, `runStartedAt` when the run phase began and null before it; `lastOutputAt` the mtime in ms of the later-written of the job's stdout and stderr files, null when neither exists; `image` the 12-hex short id of the box image, `definition` the 12-hex short
box definition hash when the job named one, `phase` `upload`/`queued`/`setup`/`run`,
`origin` the dialled peer's label for a claimed job and null for a pushed one);
`waiting` is queue order then uploads; `recent` is the last ten finished jobs,
newest first, adding `{ outcome, pass, fail, endedAt, waitMs, runMs }`, where
`outcome` is the stop reason (`runner-restart`, `setup-failed`, `box-failed`,
`cancelled`, …) or `pass`/`fail` from the job's last stdout `TOTALS:` line, or
`no-summary`. `box` is `{state:'ready', image}`, `{state:'held'|'unavailable', why}`,
`{state:'labels-only'}` or `{state:'none'}`. Durations are left to the reader's
clock. It reads the job records the runner already keeps and copies no env,
setup command, ref or path. A job transition or hold change calls the runner's
`onActivity` at most once per second; the host refreshes its cached snapshot
then and rebuilds the Window menu, whose Test Boxes section (shown while the
runner setting is on) lists the summary, up to eight running and waiting jobs
and a held or unavailable box. Its job rows show since when (local `HH:MM`),
never a duration, plus `quiet since HH:MM` for a run silent past `QUIET_MS`; a timer for the next such crossing refreshes the snapshot, which rebuilds the menu; the browser view's menu, read fresh
on open, shows durations. Test Box Activity… opens a dialog that polls the `suiteRunner:activity` IPC (under
`enableTestBoxes`, so the browser view of a headless node has it, with the same
section in its Window menu) every three seconds while open.
The same `{ enabled, snapshot }` is served on `GET /api/testjobs` as
`{ ok, enabled, snapshot }` (operator token only: a suite-scoped token gets 403,
since rows name other teams' tickets; 501 when the host wires no source), and
`clodexctl get testjobs` prints it as one table, running then waiting then
recent, under a slots-and-box line.

One job's output is the runner's `readOutput(id, { stream, offset, length })`,
built on the same slice as the submitter's `output` verb (which is unchanged):
`offset` null reads the tail, every read is capped at `peekMax` and cut on UTF-8
boundaries, and the answer is `{ ok, id, stream, phase, live, at, queuedAt,
startedAt, endedAt, lastOutputAt, expired, total, offset, next, text }`, where
`next` is the byte offset to read from next and `expired` is true when a finished
job that ran has no file for the stream (a running job with empty files is
`total: 0`, an unknown job is 404). The desktop reads it over the
`suiteRunner:output` IPC, the operator over `GET /api/testjobs/<id>/output?stream=stdout|stderr&offset=&length=`
(operator token only, like `/api/testjobs`; bad stream, offset, length or id is
400), and `clodexctl logs testjob <id> [--stderr] [--tail N]` prints a one-shot
tail. In Test Box Activity a running or recent row opens a read-only pane
(`renderer/lib/testjob-output.js`): one stream at a time, set as text content
after ANSI CSI/OSC sequences and C0/C1 controls other than newline and tab are
stripped (a bare carriage return becomes a newline; the CLI strips the same
set), a buffer capped at 256 KiB characters that drops from the top under an
"earlier output not shown" line, and a Follow toggle while the job runs. The
pane polls every two seconds with one read in flight, doubles the delay on an
error up to 30 s, restarts from zero under a marker when the file shrank below
its offset, and stops when it closes or after the read that finds the job ended.
Opening the dialog opens the pane by itself for the longest-running job, else the newest finished one ("Last ten finished" ships expanded, each job row has an `Output` button, the open row is marked and the pane scrolls into view); it opens on stdout unless stdout is empty and stderr is not, a choice made once per opened job and held until the operator picks the other stream. The stream switch shows each stream's size from the activity record's per-stream `streams: { stdout, stderr: { bytes, lastOutputAt } }` (beside the combined `lastOutputAt`), the header's last-output time is the shown stream's, and an empty stream whose sibling has bytes reads `no stdout yet; stderr has <size>`.

`POST /api/testjobs/slots` with `{ "slots": N }` (operator token only, JSON
body; the `testjobs/slots` row of `/api/resources`) changes only the stored
runner record's `slots`, 1 to 4, through `setSuiteRunnerSlots` in
remote-wiring.js. It is refused (409) on a node with no runner record or with
the runner off, and never turns a runner on; a bad count is 400. The answer is
`{ ok, slots, applied: "now" | "after-drain", running }`: with jobs running the
change waits for them, like a Preferences Apply. `clodexctl patch testjobs
--slots N` sends it.

`POST /api/testjobs/exclusive` with `{ "exclusive": "honour" | "ignore" }`
(same token, body and refusals; the `testjobs/exclusive` row) sets the stored
record's `exclusive` through `setSuiteRunnerExclusive`: the record holds
`exclusive: "ignore"` only. The answer is
`{ ok, exclusive, applied, running }`; `clodexctl patch testjobs --exclusive
honour|ignore` sends it. Preferences sets the same key with its
`prefs-suite-runner-exclusive` box (ticked is `honour`), sent on every Apply
through `suiteRunner:set` and `applySuiteRunner`; an Apply that does not name
`exclusive` (an older web bundle) keeps the stored value.

Box options. The runner's owner may add extra `docker run` options to every
test box on the node: the record's `boxArgs` (a list) and `boxArgsLabel`.
`boxArgsRefusal` in box-args.js is the one validator (stores.js
`sanitizeSuiteRunner`, `suiteRunner:set`, `setSuiteRunnerBoxArgs`,
`boxIsolation` and `runArgv` all apply it): at most 32 elements of 1 to 512
characters with no NUL or line break, each starting with `-`, never `--`, a
value option with its value attached (`--device=/dev/dri`, `-v=/a:/b`); the
options Clodex sets itself are refused by name in both forms (`--name`,
`--rm`, `--detach`/`-d`, `--entrypoint`, `--cidfile`,
`--interactive`/`-i`, `--tty`/`-t`, `--restart`, `--workdir`/`-w`,
`--platform`, `--pull`, `--init`, `--log-driver`, `--log-opt`,
`--label`/`-l`, `--label-file`, and `--help` and `--version`, which would
end the box before the suite ran), as is a short cluster holding `d`, `i` or
`t`. A refusal names the element by its 1-based position and rejects the whole
save. The label is at most 32 of `[A-Za-z0-9._-]`. `runArgv` puts the list
after the env flags and immediately before the image. Box jobs only: native
jobs (`isolation` user or none) never see it.

The fingerprint is the first 12 hex of sha256 over `JSON.stringify(list)`; it
is stamped as `identity.box.custom: { fingerprint, label }` and is an input of
the box `envKey` only when the list is non-empty. The raw list is copied onto
the runner's own job record at admission (`jobFrom`), and the box starts with
that copy, so a job queued before a change runs as it was admitted. Nothing
raw leaves the node: the offer carries `custom` beside `own` (like `slots`; the offer a node announces to a peer it dials carries no `custom`),
`get offers` shows it in CUSTOM (the label, or `yes`), the ledger row's
`remoteEnv` carries `custom`, and a verify decided on such a box adds "on an
owner-customised box (<label or fingerprint>)" to its notice. A box that
`docker run` cannot start under a list (exit 125, or 126 or 127 with Docker's `docker: Error response from daemon:` line in its stderr) ends `box-args-failed`: the
job's stderr holds only "the runner owner's box options failed to start the
box (<label or fingerprint>)", Docker's own stderr goes to the runner's log,
and the source treats it as the `box-args-failed` fallback (deterministic, not
retried, not a test result). A suite that starts and exits non-zero is an
ordinary result. `POST /api/testjobs/box-args` with `{ boxArgs?, boxArgsLabel? }`
(the `testjobs/box-args` row; same token and refusals as `slots`) sets either
key through `setSuiteRunnerBoxArgs` and answers
`{ ok, count, custom, applied, running }`; `clodexctl patch testjobs
--box-arg OPT… | --no-box-args [--box-args-label NAME]` sends it. Preferences
has the `prefs-suite-runner-boxArgs` textarea (one option per line) and the
`prefs-suite-runner-boxArgsLabel` field; an Apply that does not name them
keeps the stored values.

The job's PATH is a fixed list (`jobPath`), never the node's own:
`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, with
`/opt/homebrew/bin:/opt/homebrew/sbin` ahead of it on macOS arm64. Its `LANG`
(`jobLang`) is `C.UTF-8` on Linux and `en_US.UTF-8` on macOS, which has no
`C.UTF-8`. That locale is the `lang` stamped in the runner's `env` (`envIdentity`).
The job env sets `GIT_CEILING_DIRECTORIES` to the job dir, in both isolation
modes, so git inside a job finds the job tree but no repository above the job
dir; a submit cannot override it. A work root inside a git work tree or a `.git`
dir is refused at start: runner mode stays off with a reason naming the
enclosing repository's top level.

When runner mode is asked for (setting or env) but the runner cannot be built (most often
an uncreatable work root), runner mode stays off and `startSuiteRunner` logs one
`suite-runner` error naming the cause, the work root and `CLODEX_SUITE_WORK`.
The same text is the `reason` field of the 501 every `/api/suite/*` route
answers, so `GET /api/suite/info` shows it without the log.

- `GET /api/suite/info[?definitionHash=<h>&rev=<n>]` → `{ok, bootId, env, isolation, box, shares:[{name, version}], limits:{packMaxBytes, chunkMax, queueMax, maxTimeoutMs}, queue, slots:{total, inUse}, exclusive:'honour'|'ignore', lanes?:{maxMs}}`; with a valid definition hash and rev, `box` is the state of that named box rather than the configured image. `lanes` is absent when the runner's lane ceiling is 0.
- `POST /api/suite/jobs` (JSON, ≤ 256 KiB) → `{ok, id, state:'awaiting-pack', have}` or `{ok, id, state:'queued', position}`; idempotent on `id`, a different `treeHash` under the same id is 409; an optional `exclusive` boolean (anything else is 400 `bad exclusive`); an optional `shots` boolean, `true` only with a non-empty `files` (else 400 `bad shots`), and refused 409 `{code:'shots-unsupported'}` by a runner under user isolation for a native job; an optional `lane` (see Long lanes below).
- `PUT /api/suite/jobs/<id>/pack` raw chunk ≤ 4 MiB with `Content-Range: bytes a-b/*` → `{ok, size}`; an offset that is not the current size → 409 `{have}`.
- `POST /api/suite/jobs/<id>/commit` `{bytes, sha256}` → `{ok, state:'queued'}`; 400 on a size or hash mismatch; 409 `{incomplete:true}` when objects are missing.
- `GET /api/suite/jobs?ids=a,b&wait=<ms≤25000>` → `{ok, bootId, jobs:[…]}`, early on any state change; the poll is the job's lease; a job that asked for `exclusive` carries `exclusive:'honoured'|'ignored'`, and beside `ignored` an `exclusiveReason:'mode'|'lane'` (`mode` when the runner's owner set it to ignore, also for a long-lane job there; `lane` when an honouring runner refused because the job is extended); a done job that asked for `shots` carries `shots:{state:'ready'|'expired', files:[{name, bytes, sha256}], dropped:[{name, reason}]}`, reason one of `name`, `not-regular`, `type`, `too-big`, `over-count`, `over-bytes`.
- `GET /api/suite/jobs/<id>/output?stream=stdout|stderr&offset=&length=` → `{ok, total, offset, text}`.
- `GET /api/suite/jobs/<id>/shots?i=&offset=&length=` → `{ok, i, total, offset, data}`, `data` the base64 of at most 512 KiB of shot `i` from `offset` (`length` is clamped); an unknown job is 404 `no such job`, a job that asked for no shots 400, a job not yet done 409, a bad `i` or `offset` 400 `bad index` / `bad offset`, expired shots 410 `expired`. The largest answer stays under the peer client's 1 MiB reply cap and the desk's `SUITE_DESK_REPLY_MAX`, so it rides the desk relay unchanged.
- `DELETE /api/suite/jobs/<id>` → `{ok}`, idempotent.

A runner error answers with the status the engine names (`{ok:false, status, error, …}`).

**Shots.** A `shots` job gets an empty `shots` dir beside its tree and the env
`CLODEX_SUITE_SHOTS` naming it (`/job/shots`, a read-write bind mount, in a box;
the absolute path natively); a job without shots gets neither, and a submitted
`env` cannot set it (`CLODEX_*` is refused). When the test run's child closes on
its own (a native run's process group is killed first), the runner copies the
dir's top-level entries named `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g)$`,
opened no-follow and regular, with the PNG or JPEG signature of their
extension, in name order, under caps of 16 MiB a file, 64 files and 40 MiB a job
counted while reading, into the job store, with a sha256 each; up to 64
rejected names (cut to 100 characters) are listed with their reason. A killed,
timed-out or cancelled job collects nothing and reports an empty manifest. Past
1 GiB of stored shots, the oldest done jobs' shots are deleted and marked
`expired`. The manifest lives in the job record, so a runner restart keeps
serving the files until the job is retired with its store.

**Long lanes.** A job body may carry `lane: { name, argv }`: `name` matches
`^[a-z0-9][a-z0-9-]{0,31}$`, `argv` is 0 to 16 strings each matching
`^[A-Za-z0-9._=:/@,+-]{1,128}$`, and no other key; anything else is 400
`bad lane`. The test command becomes `node scripts/run-tests.js --reporter=dot
<argv…> <files…>`, literal elements, never through a shell; `env` is checked as
for any job. A job without `lane` keeps the 90-minute `timeoutMs` maximum
(`limits.maxTimeoutMs` in `GET /api/suite/info`; a runner that does not
advertise it stops at 36 minutes, and a home sends such a runner no longer job); a
lane job may ask up to the runner's lane ceiling and runs for exactly what it
asked (no clamp), and asking more is 400 `bad timeoutMs`. The ceiling is the
owner's `suiteRunner.laneMaxMinutes` (whole minutes 0 to 240, default 90, stored
only when not 90; Preferences ▸ Test boxes ▸ Test runner ▸ Long lane limit;
`CLODEX_SUITE_LANE_MAX_MINUTES` wins over it, a value that is not a whole number
0 to 240 forcing 0). It is written only by
`suiteRunner:set`: no intent, clodexctl verb or remote route sets it, and the
slots, exclusive and box-options setters keep it. With the ceiling at 0 a lane
job is 400 `lanes off`. The runner advertises the ceiling as
`lanes: { maxMs }` in `GET /api/suite/info` and beside `slots` in its box
offer (2d; not in the one it announces to a peer it dials), both absent at 0; a home must not send a lane to a runner that
does not advertise it. A lane job whose `timeoutMs` is above 36 minutes is
*extended*: a home (the job's `origin`, cut to 64 characters, or `local`) may
have one extended job live (awaiting pack, queued, building or running) at a
time, a second is 429 `lane busy`; every queued ordinary job sorts before every
extended one (after the shadow term, before kind) until the extended one has
waited 30 minutes (see `queue` in `docs/notes/suite-runner.md`); and an extended job never
runs alone: its `exclusive: true` reads `ignored` in polls and activity rows
whatever the runner's exclusive mode, with `exclusiveReason` `lane` on an
honouring runner and `mode` on one set to ignore. On a one-slot runner an extended job
still holds the slot for its whole run. Activity rows and the ledger record
carry `lane: <name>`; the lease is unchanged, so the home's polls must keep
coming for the whole run.

**Box jobs.** An enabled runner's `startSuiteRunner` gives the engine a second
adapter, `boxIsolation` in suite-box.js, whose default image is the box image
(`boxImage` above, from Preferences ▸ Test boxes ▸ Test runner ▸ Box image, or
`CLODEX_SUITE_BOX_IMAGE`). Without one the adapter is `labelsOnly`: it serves
only jobs that name their image (below), and a job naming none is treated as
on a runner with no box; native jobs
are unchanged. A submit asks for it with `isolation: 'container'` (any other
value is 400 `bad isolation`); the lead sends it for `gate:on` runs and for `gate:shadow` runs of a
team whose team.json has `testRunner.box: true`. Each exec of a box job is a
fresh `docker run -i --rm --init --pull never` of the image as the engine's
uid:gid, the job tree bind-mounted at `/job/tree`, labelled `clodex.suite=1`,
`clodex.suite.runner=<runnerKey>` (`runnerKeyOf` the runner state dir) and
`clodex.suite.job=<id>`. The engine never writes or closes the CLI's stdin: when
the CLI dies its stdin closes and the container's wrapper (`DEADMAN`) kills it.
A box job's tree is detached from the mirror (`detachTree`) before it runs.

- `info.box` is `null` without a default image, even on a runner that serves
  named jobs, and then no Docker call answers it; `{state:'ready', env}` when Docker
  answers and the image is present, `env` being the box identity
  (`isolation:'container'`, `platform:'linux'`, the image's arch, the daemon's
  CPU count, `box:{imageId, definitionHash:null, rev:null}`, `host`, its own `envKey`); otherwise
  `{state:'unavailable', why}`: a tag instead of an id, `docker` not on PATH,
  the daemon not reachable, the image absent, an OS or arch mismatch, an engine
  running as uid 0, a comma in the work root, or `cleanup not confirmed: <why>`.
  The probe is cached 30 s.
- A box submit naming no image is 409 `this runner has no box image configured`
  without a default image, and 503 `box unavailable: <why>` when `info.box` is not ready.
- Every box job end clears containers by its job label (`docker ps` /
  `docker rm -f` rounds, pausing 250 ms doubling to 2 s while a container is
  still listed, for up to 30 s; a failed `ps` is never read as empty, and a
  third failed `ps` gives up at once),
  then removes the job dir; cancel, timeout and lease expiry first SIGKILL the
  CLI's process group. At start the engine clears its runner label before any
  job runs; without a default image it does so only when a box job was
  interrupted or a hold is on file, so a runner with no box image and no box
  job behind it makes no Docker call at start.
- A cleanup Docker does not confirm enters the box hold, written to
  `box-hold.json` in the runner state dir as `{why, dirs}`: the dirs are kept,
  box jobs stay queued, box submits are 503 and native jobs run. A tick with no
  box job active retries the runner-label sweep; once it is confirmed the held
  dirs are removed and the file is dropped. After a restart with the image
  removed, the interrupted box jobs' dirs are held the same way until that
  sweep is confirmed, a queued box job naming no image ends `box-unavailable`,
  and a queued named one stays queued.
- A CLI exit of 125 on a box job (Docker's own failure) ends it `box-failed`.
- Removing every suite container on the machine by hand:
  `docker rm -f $(docker ps -aq --filter label=clodex.suite=1)`.

**A job names its image.** One runner can hold a box image per team. A team
with `testRunner.box: true` and a box definition (`[agent:team box set]`)
sends, beside `isolation: 'container'`, `box: {definitionHash, rev,
definition}`: the sha256 of its Dockerfile text (the hash `[agent:team box
show]` prints), its rev, and the text, which this runner reads only to build
a missing image (**Building a missing image** below). A team
with `box: true` and no definition, or a lead on an older version, sends no
`box` key and runs in `boxImage` as before.

- The runner finds the image by the Docker label `clodex.box=<definitionHash>`,
  with `docker image ls -a -q --no-trunc --filter label=clodex.box=<hash>` and
  then `docker image inspect <ids>` (its JSON, no `--format` template: the
  containerd image store has no `Parent` key) on the ids it listed; it never reads labels any
  other way. `-a` is there because an image built with a label and no tag is
  dangling, and `image ls` without `-a` does not list it. Images whose OS/arch
  is not the daemon's are dropped before choosing, and so is any listed image
  that is the `Parent` of another listed one (an intermediate layer of a legacy
  build whose Dockerfile carries the label itself). The look is fresh on every
  submit, never cached.
- Exactly one image left: the job is accepted and stamped `box:{imageId,
  definitionHash, rev}`, and every `docker run` of the job uses that stamped
  id, even if another image gets the label while the job queues.
- A named job does not use `boxImage` and never falls back to it: it runs
  while `boxImage` names an image that is gone or is not set at all. A runner
  with no `boxImage` answers `info` without a Docker call. The lead does not consult
  `info.box` before a named submit, so its `null` there refuses nothing; an
  older lead sends `box: true` and reads `null` as `runner has no box: not
  configured`, as before.
- Refusals, all before anything runs: no matching image is 409 `no image for
  box <hash12> on this runner` (`code: 'no-image'`); two or more distinct
  matching ids is 409 `more than one image carries box <hash12> on this
  runner: <ids>` (`code: 'ambiguous-image'`) — remove or relabel one; Docker
  down or the cleanup hold is 503 `box unavailable: <why>` (`code:
  'box-unavailable'`), which the lead does not retry: the run ends `runner
  refused the job: box unavailable: <why>`; a malformed `box` is 400.
- An image removed after the job was accepted makes `docker run --pull never`
  exit 125, at the setup exec or the test exec: the job ends `box-failed` and
  the next job runs.
- The lead checks the done stamp: a `definitionHash` other than the one it
  sent, or none (a runner that ignores `box` and runs its `boxImage`), reads
  `box mismatch: asked box <hash12>, runner ran image <id12>`. Compare rows
  carry `remoteEnv.definitionHash`.
- Building an image: run the line `[agent:team box show]` prints, `docker build
  -t clodex-box:<hash12> --label clodex.box=<hash> … - < Dockerfile`. An image
  that already exists is labelled without a rebuild: `echo 'FROM sha256:<id>' |
  docker build -t clodex-box:<hash12> --label clodex.box=<hash> -`. The tag
  keeps the image from being pruned as dangling. Labelling gives a new image
  id, so the envKey, and with it the agreement tally on that runner, starts
  over once.
- Rebuilding the same definition moves the tag to the new image, and the old
  one stays, untagged but still labelled: the hash then matches two images and
  is refused until `docker image prune` (or `docker image rm <old id>`)
  removes the old one.
- The label is the operator's assertion that the image serves that
  definition, not provenance: nothing checks that the image was built from the
  team's Dockerfile. The stamp records the actual image id each job ran in.

**Building a missing image.** The `suiteRunner` record takes an optional
`buildBoxes` (boolean, absent = false; any other value drops only that key),
set by Preferences ▸ Test boxes ▸ Test runner ▸ "Build box images that teams ask for" and
written only through `suiteRunner:set`. Off, everything above holds byte for
byte. On, a named box job that carries `box.definition` is handled so:

- The runner hashes the text with `boxFingerprint` (team-box.js), the
  lead's function. A mismatch is refused before any Docker call: the job row
  is created already `done` with reason `box-failed` and stderr
  `suite-runner: box build: definition text does not match its hash`.
- No labelled image (`no-image`): instead of the 409 the job is accepted
  unstamped, with the text kept in its record. A box job that hits a refusal
  below gets the same kind of `done`/`box-failed` row, the reason on its
  stderr as `suite-runner: box build: <why>`.
- Admission: the build runs inside the first such job, through the usual
  slot admission (no second pool, `MAX_SLOTS` unchanged), so it holds that
  job's slot. One build at a time on a runner: a job that needs a build is
  not started while any build runs. Jobs for the same hash that arrive
  meanwhile wait on that build in state `build` (phase `build` in `poll`,
  the output read and activity) and start no build of their own. Jobs in
  state `build` count against `queueMax` at submit, with the usual `queue
  full` refusal.
- When a build is about to start on a runner whose builds are now off (a
  queued job recovered after the setting was turned off), the job and its
  waiters end `box-failed` with `builds are off on this runner`, without a
  cool-off and with no Docker call.
- Before a build starts, and before a job is accepted for one: a build whose
  termination is not confirmed refuses `cleanup of build <token8> is not
  confirmed: <why>`; a hash whose build failed in the last 10 min
  (`BUILD_COOL_OFF_MS`) gets that failure's tail and reason at once, with no
  Docker call; 12 builds (`BUILDS_PER_DAY`) started in the rolling last 24 h for the
  origin the request arrived on (the peer row or dialer, never the team name
  in the job; stored in `box-builds.json` in the state dir) refuses `<n> box
  builds in the last 24 h for <origin>; the cap is 12`; under 10 GiB free
  (`BUILD_DISK_FLOOR`) on the Docker data root (`docker info
  --format {{.DockerRootDir}}`), or on the work root when that path cannot be
  read from the host (Docker Desktop), refuses `<x> GiB free on the <where>; a
  build needs 10 GiB`.
- The build line is fixed and assembled in suite-box.js `buildArgv`: `docker
  build -t clodex-box:<hash12> --label clodex.box=<hash> --label
  clodex.box.build=<token> [--build-arg CLODEX_BASE=ghcr.io/avirtual/clodex:<runner
  version>] --iidfile <job dir>/build/iid -`, the Dockerfile on stdin and no
  build context. No privileged, entitlement, host-network, secret or ssh flag
  is ever passed; the `RUN` steps do get network access. The build runs with
  the runner owner's Docker registry credentials, so a team's `FROM` can pull
  any private image that owner can pull. The build's output
  goes to the job's stdout/stderr files under the usual output cap and is
  readable while it runs; a successful build resets them before the suite.
- Time cap: 20 min (`BUILD_TIMEOUT_MS`).
- Termination is confirmed. On a lead cancel, the time cap, or the boot
  sweep of a build recorded in `box-build.json` (written before the client
  starts), the runner kills the build client's process group, then confirms
  that no process carries `clodex.box.build=<token>` on its command line
  (`ps -A -ww`), that no container carries that label, and removes any image
  carrying it (`docker image rm -f`), re-listing until none is left. Until
  that confirmation succeeds the record stays, new builds are refused with the
  reason above, and the tick retries it; suites, and box jobs whose image
  exists, still run.
- Outcome: a failure (non-zero exit, the time cap, no iidfile, or an image
  `lookNamed` does not find by label for the daemon's OS and architecture,
  or a different id from the iidfile) ends every waiting job `box-failed`
  with the build tail (the last 20 lines) and `suite-runner: box build: <why>:
  <last line>` on stderr, and starts the cool-off. A cancel ends the cancelled
  job `cancelled` and the waiters `box-failed`, without a cool-off.
- Ready: the waiting jobs are stamped with the found image as usual
  (`box: {imageId, definitionHash, rev}`) plus `built: true`, which every job
  that runs in an image this runner built in this process lifetime carries.
  The ids of built images are appended to `box-built.json` in the state dir;
  nothing is pruned.
- `info` with a definition hash answers `building` (this runner is building
  that hash), `can-build` (no image, builds on, every limit open), both with
  `arch` (the Docker daemon's architecture), or the
  `no-image` answer with `; no build: <why>` appended when a limit is closed.
- A mutable `FROM` tag is the team's to pin (`FROM image@sha256:…`): two
  runners can build different images from one definition, and so can one
  runner on two days. The stamp's image id is what tells them apart.

**The suite token.** `CLODEX_SUITE_TOKEN` is a second credential checked by
`_authGate` only after the operator token fails. A request it admits is marked
`req.suiteScoped`; `_route` refuses everything except `GET /api/peer/hello` and
`/api/suite/*` with 403 `{error:'this token is scoped to suite jobs'}`, after the
base-path strip and before the first route match. A scoped hello is exactly
`{ok, app, host, version, bootId, caps:['suite'], scope:'suite'}`; no cookie is
set for it. The operator token is accepted on the suite routes too. The
fail-closed non-loopback rule stays keyed on the operator token, with one
opening: a runner can run on the suite token alone. On a non-loopback bind with
no `CLODEX_REMOTE_TOKEN`, a request carrying the suite token is admitted as
`req.suiteScoped` (Origin compared as for a token-gated bind), so hello and
`/api/suite/*` work and every other route is the scoped 403; a request without
it gets the same 503 as before. With both tokens set nothing changes.

**Lead side.** The runner is an ordinary peer row whose `token` is the suite
token. A hello with `scope:'suite'` skips the dialect probe, the session list,
the event stream, attachments, DM claims and the roster push. Suite calls go
through `PeerConnection.suiteAsk` / `suitePut` on their own keep-alive pool
(`_suiteAgent`, two sockets), so a 25 s long-poll never pins the request pool
the hello loop uses. `suite-client.js` (`reachable`, `run`, `cancel`) drives one
job: snapshot, submit, chunked upload with resume from `have`, commit, poll,
output; it returns `{res, unknown, record}` and writes the `where:'remote'`
records of `logs/suite-runs.jsonl`. A timeout, an unreachable runner, a lost
job or a result for another job or tree is `unknown`, never a pass.

A queued restart (reboot or Restart When Idle) also waits for the runs this
node has in flight on other runners (`outboundRuns`), under the same
`restartWaitsForSuite` seam and 30-minute cap as the local runner's jobs.
A hand run whose caller cancels before its job is submitted leaves that list
at once instead of waiting out its queue budget.
A minute after boot, `recoverOpenRuns` reads the ledger's last 512 KB and
closes every remote start row (`runner` set, `wire` push or pull) that has no
end row, began before this process booted and within the runner's 24 h
retention. A run resubmitted after its start row was written (attempt 2 and
later, a reroute included) appends a full start row again with the new `jobId`
and `attempt` once the runner accepts it, `startedAt` null until it starts, so
the latest start row of a run names its live job. It asks each runner once per
wire for up to 20 open job ids at a time and writes one end row per run marked
`recovered: true`: the runner's outcome and totals for a finished job with a
usable record (reason `recovered after a host restart`), or `lost` for a job
still queued or running (cancelled on the runner), gone, or a runner that did
not answer. The row is a ledger fact only; the ticket loop's own resume
re-runs a verify. A start row older than the tail, or split from it by the
`.1` rotation `scripts/run-tests.js` does at 5 MB, is not recovered.

### 2d. Box offers (owner side)

A node may offer test boxes to named peers (`boxOffer` ui-setting, or env
`CLODEX_BOX_OFFER`, which wins when set; box-offer.js validates both). While the
env var is set the stored setting is not read or checked at all. The record's
`scope` is `discovery` (the default: peers are shown the offer, nothing is built
or run) or `run` (see **Run scope**). remote-wiring injects `offerFor`,
`receiveOffers` and `listOffers` (`offerCallbacks`); without them hello has no
`offers` cap, both routes answer 501 and `offers` is absent from
`/api/resources`.

- **Hello.** Cap `offers` means this node reads `?origin=<name>` on
  `GET /api/peer/hello` and serves `POST /api/peer/offers`. When the origin is a
  valid node name listed in the offer's `peers` and the offer is enabled, hello
  carries `offers: { own, slots?, capacity? }`; otherwise the key is absent. `own` is exactly
  `{scope:'discovery', boxes, open, kinds:['container'], facts:{os, arch, cpus,
  memMb, runtime}}`; `runtime` is `null` when no container runtime answers (or
  the node has no sandbox manager), else `{platforms:[…]}`. `cpus` and `memMb`
  in facts are the host's. `capacity` is `{cpus?, memMb?}`, what the container
  runtime reports (`docker info` `.NCPU`, `.MemTotal`), sent only with a
  runtime and beside `own` rather than inside it (`wireOffers`), because an
  older node refuses an entry with any key it does not know and ignores
  a sibling of `own`. On receipt `sanitizeWireOffers` joins it into the stored
  offer's `facts.runtime` as bounded non-negative integers, dropping anything
  else; it drops an unknown key in the entry, the facts or the runtime instead
  of refusing the entry. `slots` (1..`MAX_SLOTS`) is the node's suite runner
  slot total (`slotTotal`, the value `info()` reports), sent beside `own` for
  the same reason and only when the node has a runner; on receipt it joins the
  stored entry as `own.slots`, anything else dropped. `lanes` (`{ maxMs }`, the
  runner's long-lane ceiling in ms, 1 to 14400000) travels the same way, beside
  `own` on the wire and as `own.lanes` once stored, absent when the node has
  no runner or its ceiling is 0 (`engineLanes`, the engine's `lanes()`). Facts are probed
  when the entry is built, never stored; no host name, version or schedule
  times cross the wire.
- **Dialers.** Every operator hello (not a suite-scoped one) whose `origin` is a
  valid node name is noted by `noteDialer` (offer-directory.js
  `createDialerLog`): name and last-seen time only, in memory, at most 64 names,
  the least recently seen dropped first. No token or address is kept.
- **`POST /api/peer/offers`** (a dialer's announce): body
  `{v:1, from:<dialer label>, own:<entry>|null, capacity?}`. `own` is sanitised by
  `sanitizeWireOffers`, and a `capacity` sibling is joined as for hello; an entry with a missing fact or a scope
  other than `discovery` or `run` is a 400 and nothing is stored. A `null` own removes that
  dialer's row. Any `relayed` field is ignored. Reply `{ok:true}`, or 503
  `{ok:false, error:'offers directory full'}` when the directory refused a new
  row.
- **The dialer's half** (peer-client.js `_syncOffers`, wired by peer-wiring.js
  `offerPeerCallbacks`). A hello carries `?origin=<SELF_LABEL>` when the node has a
  self label (none without one), the name
  this node also sends as a DM `origin` and a roster `via`. After a non-scoped
  hello whose caps include `offers`, the dialer stores the reply's `offers.own`
  as a `hello` row keyed by the peer id (an absent field clears that row), then
  POSTs its own entry for that peer, or `own:null` when it has none. The entry
  says `scope:'run'` only for a `run` record and a peer whose hello caps include
  `suite-pull`; otherwise it says `discovery`, and hello's `own` always does. A repeat
  `null` after an acknowledged `null` is not sent. It rides the hello tick, so
  the dialed node's `announce` row stays fresh while the link lives and expires
  by the TTL when it goes quiet. A far side without the cap gets no POST; a
  suite-scoped hello returns before any of this. `offers` is not part of
  `identityChanged`, so an offer change never re-runs the dialect probe.
- **Which name is matched.** The offer's `peers` holds this operator's names.
  Dialed side: the dialer's self-asserted `origin` (its `SELF_LABEL`). Dialer
  side: the label of the peer row being dialed.
- **`GET /api/offers`** → `{ok, own, offers}`: `own` is this node's entry
  without the peer filter (or `null`), `offers` the directory rows
  `{route, provenance, name, offer, at}` (offer-directory.js, in memory, 60 s
  TTL). `route` is an opaque handle, `provenance` is `announce` (a dialer's
  POST) or `hello` (a peer this node dials). Two routes to one installation
  stay two rows; box counts are never summed.
- **Not an access boundary for a node that dials in.** The per-peer list decides
  who is shown the offer. A dialer's `origin` and `from` are self-asserted, so
  for a dialer the list is a display filter, not authorisation. Under scope
  `run` the same list is a grant for the peers this node dials, matched by row
  label (**Run scope**, below). Both routes ride the operator token; a
  suite-scoped token gets the scoped 403 on both and its hello never carries
  `offers`.
- **Run scope.** `runGrant(offer, peerName, now)` (box-offer.js) answers
  `{admit, serve}` for one peer row label: `serve` is true for a valid, enabled
  `run` record that lists the peer; `admit` (new jobs) also needs the schedule
  open (`scheduleOpen`). A closed schedule keeps `serve`, so jobs that already
  exist are still serviced; disabling the offer or unticking the peer clears
  both. A stored `discovery` record loads as `discovery` and grants nothing.
  peer-wiring.js's suite claimer calls it (§3, "Suite claims"); suite-runner.js,
  suite-client.js and remote.js's suite routes never read the offer.
- **Setting the offer.** Preferences ▸ Test boxes ▸ Offer test boxes (both hosts, `enableTestBoxes`): on/off,
  availability `always` or `schedule` with up to 8 windows, and a
  checklist of names: this node's configured peers by label, then the nodes
  that have dialed in (see **Dialers**, labelled "dials this machine, seen 2m
  ago"), then any stored ticked name that is neither, so a restart does not hide
  it. A text field adds a name by hand (node-name grammar; a duplicate is
  ignored). A node that dials this machine is named by its own label: its
  `CLODEX_LABEL`, else the host's name (see the wire label rule under **Invariants**). The block shows this machine's label,
  the name a node it dials will see. "Ticked peers may" chooses the scope:
  "see this offer" (`discovery`: the list is not an access control and nothing
  runs here because of it) or "see it and run their teams' test jobs on this
  machine" (`run`). Under `run` a line states the test runner's isolation in
  force, or why nothing runs yet (runner off, or waiting for phone access), and Apply on an enabled `run` offer
  first asks for confirmation listing every ticked peer. A read-only line shows the facts this machine
  would announce (`ownFactsLine`): with the runtime's figures known it reads
  `darwin/arm64 · linux/arm64 boxes · 8 cores · 21 GB (host: 14 cores, 48 GB)`,
  the parenthesis left out when the host's figures match; without them, host
  cores and memory and the runtime platforms. The peers popover's
  `peerOfferLine` and `clodex get offers` show the runtime's figures the same
  way when a peer sends them. Apply saves the stored record's `boxes`
  unchanged, or 1 with no stored record (`storedBoxes`). It saves through IPC `offer:set(record, confirm)`, which runs
  `sanitizeBoxOffer` and refuses an invalid record (the stored one is kept),
  refuses an enabled `run` record unless `confirm.peers` names exactly the record's peers
  (`runConfirmed`), and
  refuses with the reason while `CLODEX_BOX_OFFER` is set; its reply's facts are
  the cached ones (`getOfferFacts`), never a fresh probe. `offer:get` returns
  `{self, stored, effective, forced, warning, facts, peers, runner}`; `runner` is
  `{status, isolation}` from the test runner state, or `null`; `self` is this
  node's label and `peers` is `[{name, from:'peer'}]` for configured labels
  followed by `[{name, from:'dialed', seenAt}]` for dialers not configured;
  `warning` is
  `stored offer invalid, treated as off` when the file holds a record the
  sanitiser rejects. No intent, clodexctl verb or wire route writes the offer,
  and `settings:set` drops a `boxOffer` key. A saved change reaches each peer at
  its next hello; there is no extra timer.
- **Seeing offers.** `clodexctl get offers` reads `GET /api/offers` and prints
  `SOURCE PEER SLOTS CUSTOM OPEN OS/ARCH CPUS MEMORY RUNTIME`: this node's own offer as
  `self`, then one row per directory entry with its provenance (`hello` or
  `announce`). SLOTS is how many test jobs the node's
  suite runner runs at once, empty for a node with no runner or one too old to
  send it; the offer's `boxes` figure is not shown (`-o json` keeps it). The
  peer ⓘ popover shows one offer line, led by the slot count when there is one, when the `hello` row
  for that peer's label carries an offer (`offer:directory`), and none
  otherwise. The popover and Preferences re-read on the `offers-changed` broadcast, sent by `offer:set`
  and by either ingest when the directory listing changed.

### 2e. Suite desk (owner side: the lead's queue for a runner that dials in)

The pull wire runs the §2c requests in reverse: the lead queues each one as a
*call* on `suite-desk.js`, a runner that dials the lead claims it, runs it
locally and posts the answer back. engine.js builds one desk and remote-wiring
injects it as `suiteDesk`; with it, the non-scoped hello carries the cap
`suite-pull`. The team runner queues calls on it for a node that has only dialed in.
The runner's side is the claimer (§3, "Suite claims").

- `desk.conn(origin)` offers `suiteAsk(method, path, payload, timeout)` and
  `suitePut(path, buffer, headers, timeout)`, resolving `{status, body, error}`
  like `PeerConnection`. An origin that is not attached answers 503 at once.
  A call's timeout is floored at 20 s; `suitePut` defaults to 120 s, as on the
  push wire. On expiry a call resolves status 0.
- Caps (`DESK_LIMITS`): 32 unsettled calls per origin (pending plus claimed and
  not replied), 128 in all, 32 MiB of held chunk bytes per origin; past a cap
  the call answers 429. A JSON body over 256 KiB or a chunk over 4 MiB is 413.
  A buffer is released when its call is replied to, expires or is failed. The
  desk tracks at most 256 origins; a claim from a new origin evicts the oldest
  detached one holding no calls, or is 429 when there is none.
- **Attachment.** Each claim carries the claimer's `session` id
  (`[A-Za-z0-9_-]{8,128}`, minted once per runner instance). An origin is
  attached for `presenceMs` (45 s, provisional) after its last sign of life
  (`lastSeen`), and for as long as its current session holds a claimed call
  whose deadline has not passed. A sign of life is a successful claim, or a
  blob fetch or reply that presents the right claim token for a call the
  current session holds, whatever that request's outcome; a wrong or unknown
  token, or a call already settled or expired, refreshes nothing. Pending
  calls do not count. `lastClaim` stays the time of the last successful
  claim; `origins()` lists both, and origin eviction orders by `lastSeen`.
  A claim from another session while the current one is attached is 409. A
  new session replacing a lapsed one fails every pending call of that origin,
  and any claimed call past its deadline not yet expired, with 404
  `{reason:'runner-restart'}`. suite-client resubmits once on it for
  info, submit, pack and commit; a second one ends `unknown`. A replaced
  poll or output read of a submitted job is first re-asked on the same job
  id, at most twice per attempt and without a cancel: a `done` job with no
  reason is concluded on, output re-read from offset 0; a `queued` or
  `running` one is waited on; `gone`, `reason:'runner-restart'` or a third
  replaced answer resubmits once like the others.
- A call is delivered once. A second claim never returns a call an earlier
  claim took.
- **Log** (`suite-desk`, info). A call that expires unanswered logs
  `call expired unanswered: <origin> <method> <path> (<pending|claimed>, <age> ms)`;
  the path keeps query keys only, with `ids[<count>]` for `ids`. At most one
  such line per origin per 5 s; the next one ends `+<suppressed>`. A replaced
  session logs `runner session for <origin> replaced; settled <n> call(s)`.
  The first claim of an origin logs `runner <origin> attached`, and a claim after
  it stopped counting as attached logs `runner <origin> attached again after <n> s
  of silence`; an ordinary claim logs nothing.

Routes take the operator token. They sit outside `/api/suite/`, so a
suite-scoped token gets the scoped 403 on all three. Without a desk they
answer 501.

- `POST /api/suite-desk/claim` `{v:1, origin, session}` → `{ok, v:1, calls:[…]}`;
  marks `origin` attached. A call is `{id, claim, ttlMs, method, path, headers,
  body, blob}`; `blob` is `{bytes}` for a chunk, else null. A batch stops once
  bodies pass 512 KiB, always holding at least one call. Bad JSON, origin,
  session or `v` is 400.
- `GET /api/suite-desk/calls/<id>/blob?claim=<token>` → the chunk as raw
  `application/octet-stream`.
- `POST /api/suite-desk/calls/<id>/reply` `{v:1, claim, status, body}` (≤ 2 MiB)
  → `{ok}`. `status` must be an integer 100–599 and `body` a plain object;
  otherwise the call resolves 502 and the route answers 400.
- On blob and reply: unknown id 404, wrong claim token 409, expired or already
  settled 410.
- SSE `suite-mail` `{origin}` on `/api/events` (`notifySuiteMail`) rings when a
  call is queued. It is a doorbell only, separate from `dm-mail`.

**Reads for the Assistant.** `PeerConnection.teams(cb)`, `tickets({team, state}, cb)`, `ticket({team, id}, cb)`, `teamGet(name, cb)` and `transcript(name, {limit}, cb)` wrap `GET /api/teams`, `/api/tickets?team=&state=&view=board`, `/api/tickets/:id?team=`, `/api/teams/:name` and `/api/sessions/:name/transcript` through `readJson`, which answers `{ok: true, value}` or `{ok: false, code, error}` with `code` one of `offline` (not connected; no request is made), `timeout`, `unreachable`, `malformed` (a body that is not JSON, not `ok`, or lacks the field), `refused` (401/403), `not found` (404) or `http` (any other non-2xx). A failure is never an empty list. `PeerManager.get(id)` is the lookup by peer row id.

## 4. Settings reconciliation (peer-wiring.js)

`syncPeerManager` lazily constructs both managers, then reconciles from
`uiSettings.peers`. **Disabled peers are excluded from both syncs** —
paused, not removed: tunnel and connection tear down (hello stops), but the
record and its persisted attachments/claims stay for re-enable. The prune
loop drops persisted `peerAttached`/`peerVisible`/`peerControlled` only for
ids that left settings entirely. Online/offline is logged on transitions
only (peer-state fires in bursts).

Persisted map writers: `peerAttached` on attach, forgotten on explicit
detach — **peer-exit and the disable soft-shed deliberately don't forget**,
so attachments survive a box restart or a pause. `peerControlled` on
successful acquire only (a failed take never persists), forgotten on
release/detach/stale-claim drop. `peerVisible` via Apply (full replace) and
row-hide/create (`peer:visibleRemove`/`peer:visibleAdd`, merged in main against
the saved map); every write broadcasts `peer-visible`.

## 5. Control model

Single-holder server-minted token, last-wins. Two acquisition paths:
explicit Take (bar/menu) and **type-to-take** (peer-input-queue.js
`PendingInput`: first keystroke kicks an async acquire; keystrokes during
it buffer whole-chunk, 4KB cap, keep-or-drop — a spliced keystroke stream
is worse than a bounded-intact one). Auto-release when the last attacher
leaves or the PTY exits. **Resize authority rides control**: the
controlling viewer pushes geometry on explicit fit; the owner echoes an
idempotent resize-in-place (no feedback loop); read-only viewers letterbox
at owner geometry. Every reattach replay resets to read-only; a persisted
control claim re-takes on `onPeerReplay` (covers app AND box restarts);
losing to another holder sheds the stale claim without a retry loop.

## 6. Renderer (renderer/peers-ui.js)

Self-contained island; peer terminals live in the core sessions Map keyed
`name@peerId` (`@` can't occur in local names). Highlights:

- Header per peer: fold caret, online dot, state text, version-severity name
  tint (only when the peer is behind us), hidden-row count while collapsed,
  icon strip — ＋ new session (create cap), ↻ restart Clodex, ◎ visibility
  popover (works offline), ⓘ identity popover (version/platform/caps/age +
  Update + Pause). Right-click menu: new session, restart, rebuild (boxes),
  update, Pause (`Pause <name> (only disconnects)` on a box), Delete Sandbox
  (boxes). Pause is enabled offline too — the ⓘ button that used to be the
  only entry point renders solely when `online && version`. A paused row's
  menu: Resume, and Delete Sandbox (boxes).
- Names: a seat (row, peer bar, toasts) reads `name@<origin>`, the address
  agents use (`status().origin`, from `peerOriginSuffix`). The header shows the
  name the node gives itself, with `@<origin>` beside it when the two differ.
- **Fold state**: `view.expandedPeers` in the WORKSPACE record, via
  `workspace:setView` — so it is per-workspace, and the merge in
  `workspaces.setView` keeps it clear of the sidebar view keys renderer.js
  owns. It lists the EXPANDED peers: absence reads as collapsed, so a new
  workspace (and a newly seen peer in an old one) starts folded. Ids of peers
  that no longer exist are not pruned. Note the local sidebar's
  `collapsedGroups` is deliberately session-lived and NOT persisted.
- **Restore sweep**: `peerRestorePending` is one-shot per name — seeded at
  startup from persisted `peerAttached` (and re-seeded on re-enable),
  consumed as sessions arrive, expired names forgotten after a settle
  delay. Per-name consume prevents an attached-then-closed tab from
  resurrecting on a connection blip.
- **Visibility**: no map entry = show all; attached-always-wins at render,
  except the eye popover's Apply explicitly detaches excluded open tabs.
  X / Cmd+W on a peer tab = detach + hide from list.
- **Disable/pause**: the initiator marks `disabledPeers` before invoking
  `peer:setDisabled`; main broadcasts `peer-disabled` before re-running the
  syncs, so every window discriminates the resulting `peer-removed` as a
  soft shed (`removeSession(key, {keepPersisted:true})` — no durable
  detach). Re-enable re-seeds the restore sweep from durable truth.
- **`PEER_UI_KINDS`** mirroring: owner-initiated UI events (`fileView`
  today) render immediately only when that peer tab is active; otherwise a
  click-to-open toast — the intrusiveness gate that stops a remote agent
  slamming a modal over your work.
- Back-exports to core — the `initPeersUi` return, which is the list:
  `typeToTakeControl`, `renderPeerBar`, `forgetControlMirror`,
  `openPeerSession`, `openPeerSessionDialog`, `closePeerSessionDialog`,
  `peerAddress`, `peerHideFromList`,
  `ensurePeerSessionVisible`, `openPeerArgs`.

## 7. Deploy wizard (peer-deploy.js + ssh-run.js)

`sshRun`: one-shot `ssh … bash -s`, key-auth only (BatchMode), TOFU host
keys, exit 255 = ssh-layer failure. `probePeer` classifies a host without a
tunnel (ssh-fail / no-listener / not-clodex / hello-ok). `clodex-deploy.sh`
is an idempotent one-shot — **re-running it IS the update path** (node-pty build
toolchain checked, clone-or-reset, build, systemd --user unit,
verify-by-hello). It never prompts for sudo: exit 42 + the exact commands
to run. `resolveDeployFolder` is the one precedence rule: live
self-reported `srcDir` (hello) > persisted guess > script default — a
stale persisted folder must never shadow live truth. Failed deploys can
spin up an ad-hoc local fix agent briefed with the log.

## 8. Headless nodes (peering/)

The headless engine (`node headless-main.js`, no Electron or Xvfb) as a systemd `--user` unit (`Restart=always`,
`TimeoutStopSec=15` to release the single-instance lock). The seed script
handles bulk session add/remove via service restart; day-to-day
create/kill/restart now ride the `create` cap over the wire.

"Fix with an agent…" on a failed deploy mints an ad-hoc claude seat
(`peer:deployFix`) that becomes the active tab. Its cwd is
`~/.clodex/fix/<sanitized-host>/` (`clodex-paths.js` `fixDirFor`, 0700) rather
than the operator's home, so its notes land somewhere Clodex owns; the session
record carries `fixFor: <host>`, which puts a muted `fix` chip on the sidebar
row naming the box it ssh-es into. Its briefing pins the outcome note's first
line: `DEPLOY OK <host>` or `DEPLOY FAILED <host>`. A `DEPLOY OK` note from a
`fixFor` seat archives it (never kills it — the transcript stays resumable) and
its sidebar row stays visible as an archived row rather than disappearing;
anything else leaves it running.

## Invariants (do not break)

- 127.0.0.1 default bind + tunnel-is-auth, `_authGate` on the whole surface;
  only input/resize control-token-gated.
- Replay = best-effort scrollback; reset before apply; re-replay on
  reconnect.
- Split request/SSE socket pools (regression test pins this).
- `peer-removed` fires on URL/label/token/inbox/destination edits too — consumers must shed tabs; only a managed peer's tunnel respawn to an unchanged destination re-points instead.
- Disabled ≠ removed: syncs exclude, prune keeps, sheds are soft.
- A forwardable port is ADVERTISED or absent, never guessed — and the wirescope
  forward is subordinate to the web view it decorates: it may cost the dashboard
  link and nothing else.
- An imported seat is a RESTORE (mint=false) of the shipped record — never a
  mint over the shipped promptcache.
- The shipped `createdAt` is in persistence BEFORE the far `create()` — the
  pending-drain hook bakes it, and mail that rode with the seat dies otherwise.
- Restore sweep is one-shot per name.
- Control auto-releases on last-detach; re-take rides replay, not a loop.
- A wterm want is owned by a window and dies with it (both edges: navigation
  and window close); an unresolvable sender is refused on open AND close, never
  defaulted — the dying window's wants go with its `closed` hook instead.
- `resolveDeployFolder` precedence: live srcDir > persisted > default.
- The wire is one-directional; box→consumer traffic is outbox+claim only.
- Hub-relay (messaging.md §4a): spokes never dial each other; a spoke→spoke DM
  is relayed through the hub, reusing the outbox+claim legs. Opt-in per peer
  (`relayAllowed`, default OFF, symmetric both-ends gate); distinct `relay` cap;
  the hub's own agents ride a separate per-peer tick, `shareAgents` ("Share my
  agents with this peer", on for a newly added peer; a row without the key
  follows `relayAllowed`; the Peers dialog shows the tick on every row and writes it
  through `peer:setShareAgents`, as the info popover does), so a dialed node lists the dialer's own agents
  without relay and its other peers' agents only under relay on both rows.
  The shared list leaves out the seats a team makes for one ticket or one
  review (a ticket seat, a cold reviewer, an `[agent:team-review]` seat: the
  persisted record's `ephemeral: true`); leads, standing seats, operator-made
  seats and `[agent:spawn]` children are listed.
  Sharing controls visibility, not delivery: a peer that already knows an
  agent's name and has exchanged a dm can message it either way, so a peer's
  reply to an unlisted ticket seat is still delivered;
  `from`'s local part is sacred, but the hub restamps its origin suffix to its
  own label for the source spoke on the terminal leg; that leg also strips relay
  fields (loop-prevention) and `RELAY_MAX_HOPS=1` is the belt.
- A peer is addressed by its origin (label, else host, else id — the first that
  is a valid node name).
- A node's wire label is, in this order: a usable `CLODEX_LABEL`; on macOS with
  no fixed `HostName` (`scutil --get HostName` says it is not set), its
  `LocalHostName`; else the hostname minus `.local`, made wire-safe. The macOS
  rule is there because such a Mac's host name follows the network, so the label
  changed at the next start on another one. A label of digits and dots only is
  warned about in the log: it is an address and changes with the network. When a
  node's label changes, name it again wherever a team's runner or a saved
  address used the old one. A failed `scutil` read leaves the label on the host
  name and is warned about. A label is a name, not an identity: the wire token
  decides who may connect, not who owns a name. Two Macs with the same local
  host name get the same label; set `CLODEX_LABEL` on one of them.
- **Two nodes under one label.** A dm goes to the first configured peer row of
  that label, even when that row is offline; a configured peer row wins over a
  dial-in. The first time a doubled row label is resolved after a host start,
  the log gets one warning. Dms held for a dial-in label go to whichever node
  claims first (up to 512 KB per claim). A second pull-runner session for one
  label is refused (409) until the first has been silent for 45 s with no
  claimed call open. The host cannot tell two dial-ins under one label apart. A
  queued dm is kept by label only: the node that later takes the label gets it,
  whichever machine that is. Give each node its own `CLODEX_LABEL` where two
  could share a name.
- A ticket assigned over the wire is still owned by the board that filed it;
  no board state crosses.
- A task envelope closes a ticket only when the board's recorded assignee
  equals the dialing sender; the body is never trusted for identity. On the
  claim path a record is honoured only when it carries the box's outbox
  signature, which only the box's own Clodex can produce, so a file dropped
  into the outbox by a seat is skipped.
- The signing key is `<registry>/peer-outbox/outbox-key` (32 bytes, 0600,
  created on first enqueue, read once per process). A credential-sandboxed
  seat is denied reading it; an unsandboxed seat on the box can read it — the
  same limit as the rest of the run-dir trust model. A key deleted and
  recreated invalidates records still queued under the old one; the consumer
  claims every ~15 s, so the loss is bounded to that window. A record the
  claim would drop is refused at enqueue, so its sender is told, and every
  skipped file is logged on the box with its reason.
- A box offer with scope `discovery` grants nothing, and its per-peer list only
  filters who is told of it (a dialer's name is self-asserted). With scope `run`
  the list is an access grant: this machine claims and runs the test jobs of each
  peer it dials whose row label is on it (§2d "Setting the offer", §3 "Suite
  claims"). The suite modules never read `boxOffer` or the offers directory
  (`test/remote-offers.test.js`).
