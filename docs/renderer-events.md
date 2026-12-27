# Renderer event push surface — the other half of the browser contract

The contract map for every event the main process pushes at a renderer.
`preload.js` invoke/send is the request half of `window.api` (324 endpoints);
THIS is the push half. A browser frontend must receive each of these over WS
exactly as the Electron renderer receives them over `ipcRenderer.on`.

**Authoritative receiver list**: the `ipcRenderer.on(channel, …)` calls in
`preload.js` (87 channels). This doc maps each to its emission point, its
payload shape (field NAMES, not full types), and the interception point a web
host subscribes to.

Both counts above are derived from `api-contract.js` row kinds and are pinned
by `test/renderer-events-figures.test.js` — they are the only two figures in
this doc another document quotes, so they are held by a test rather than by a
reader's goodwill. If that test fails, this sentence is what to update.

## The interception model (why Phase 2 forces no new seam work)

Every renderer-bound event reaches a window through **one seam that already
exists**: the `workspaceId → window` handle map that `SessionManager` owns
(`registerWindow` / `unregisterWindow`). Its handles are **opaque objects used
through exactly five methods** — `.webContents.send()`, `.isDestroyed()`,
`.isFocused()`, `.show()`, `.focus()` (session-manager.js header, "WINDOW BRIDGE
/ opaque-handle contract"). SessionManager never imports electron to reach them.

So a web host swaps BrowserWindows for **connection-backed handles implementing
those same five methods**, registers them in the same map, and passes the
Phase-1 WS-backed `handle`/`on` + opaque sender tokens. Every routed channel
then flows with **zero engine change**. Concretely, every channel below reaches
the renderer through one of four paths:

| Path | Mechanism | Web-host equivalent |
|---|---|---|
| **A. session-scoped** | `manager._sendToSession(name, ch, …)` — resolves the session's workspace window from the map (buffers `pty-data` when detached) | resolve name → the connection(s) on that workspace |
| **B. broadcast** | `manager._broadcast(ch, …)` — every live window in the map | every connection |
| **C. sender-token** | `e.sender.send(ch, …)` from inside an invoke/menu handler (the Phase-1 opaque token) | the connection that made the invoke |
| **D. desktop-shell-only** | native-menu / app-lifecycle `win.webContents.send(ch, …)` **outside** A–C | **not served** — the browser's menu is in-page DOM; designated, not routed |

`_sendToSession` and `_broadcast` are the two primary interception points; a web
host subscribes there. Some in-engine emits resolve a handle from the same map
directly rather than via `_sendToSession` — still the same map, still no new
seam. `session-file-view` does it because it needs `.show()` + `.focus()` +
`.send()` on one handle; the workspace-move pair does it because
`_sendToSession` resolves from the session's workspace id, which a move has
already rewritten, so the OLD window is exactly the one it can no longer reach.
The voice engine's `pty-data` and `voice-engine-stopped`, workspace-scoped
`plugin-event` and the workbench terminal's `wterm:data` also go straight to
`windowForWorkspace(...)`.

## A. Session-scoped channels (via `_sendToSession`)

Resolve the owning window from the session's workspace; a web host targets the
connection(s) attached to that workspace. `pty-data` is buffered into
`session.pendingOutput` (2MB cap) when no window is attached and replayed on
reattach — a web host needs the same replay-on-connect for a reloaded tab.

| Channel | Payload (positional args) | Emitter |
|---|---|---|
| `pty-data` | `name, data` (data = raw PTY chunk; base64 over WS) | session-manager (PTY onData); the voice engine's pty (`VOICE_ENGINE_NAME`) sends it by **direct handle** instead, unbuffered |
| `session-exit` | `name, exitCode, {expected, signal, agentType, missingTool, lastOutput}` | session-manager (ptyProc.onExit) |
| `session-activity` | `name, state, turnEnd` (`working`/`idle`; `turnEnd` false for the gap timer's mid-turn idle; on the transcript-watched path it is true only for a flush whose entry is a terminal end-of-turn — Claude `stop_reason: end_turn`, Codex `task_complete` — not for every idle, so an inter-tool flush reports false) | session-manager `_emitActivity` |
| `session-ctx` | `name, pct, tok, size, cost, modelName` | session-manager (ctx poll) |
| `transcript-changed` | `name` — the seat's transcript file changed on disk (debounced to at most one per 100 ms per seat); the transcript pane pulls on it instead of waiting for the next terminal write | ipc-handlers `createTranscriptSpikeReader({ onChange })` → `manager._sendToSession` |
| `session-proxy` | `name, payload` (status-bar telemetry snapshot; wire-overlay shape) | wirescope-proxy poller |
| `session-files` | `name, files` (fileTouches array) | session-manager |
| `session-file-view` | `name, filePath` — **direct handle** (`show`+`focus`+`send`), `[agent:file view]` | session-manager |
| `session:moved-out` | `{name}` — **direct handle** on the OLD workspace's window: the row leaves it, the pty keeps running (`removeSession(name, {keepPersisted:true})`) | session-manager `moveToWorkspace` |
| `session:moved-in` | the restore row (`session-restore.js` `liveSnapshotFor`/`archivedSnapshotFor`) — **direct handle** on the destination window, sent only when that window is open, because building it DRAINS `pendingOutput` | session-manager `moveToWorkspace` |
| `session-attention` | `name, attn` (needs-attention fact object, or null to clear) | session-manager `_setAttention` |
| `session-compacting` | `name, c, end` — `c` is `{since, trigger}` while the seat compacts, null when it stops; on stop `end` is `{outcome: 'done'\|'valve'\|'exit', ms}` | session-manager `_onCompactStart` / `_onCompactEnd` |
| `session-mention` | `name, mtype, from` (`dm`/…) | session-manager (dm/mention gate) |
| `session:context-action` | `msg` object `{action, name, …}` (`reattach` on the reattach/spawn path; `retired` with `disposition` and an optional `cause` (`idle`, or `asleep` with `wakeOn`); `respawnFailed` with `error, type, cwd` when a context reload, an account-move restart or a wire restart fails to respawn, sent to the workspace window when the seat is gone) | session-manager (`_sendRespawnFailed` too), team-tickets, engine (`moveAccountByModel`), remote-wiring (`restartSession`, `setSessionArgs` and a bare `createSession`; the local IPC restart rebuilds its own row instead) |
| `selection-sent` | `name` — the pending selection list retired on submit | session-manager |
| `wterm:data` | `data, seat, seq` (workbench terminal output; `seq` absent on the shell-exited line) — **direct handle** on the workspace's window (`windowForWorkspace`) | drawer-pty via engine.js `createDrawerPtys` `send` |
| `session-peer-control` | `name, holder` (control-holder tag or null) | remote-wiring |
| `voice-tap` | `name` (ensure-on request from an outside script for a seat whose voice mode is `tap`; the renderer asks main to start the voice engine's recorder for that seat over `voice:record`) | session-manager `voiceTap` |
| `voice-engine-stopped` | `name` — the voice engine's recorder stopped itself on a recording this seat armed, so its recording light goes out — **direct handle** on the arming workspace's window (`windowForWorkspace`) | session-manager `_voiceEngineSelfStopped` |

## B. Broadcast channels (via `_broadcast`)

Every live window; a web host fans to every connection.

| Channel | Payload | Emitter(s) |
|---|---|---|
| `ipc-message` | `msg` object, a union keyed by `.type` — `dm`/`notify`/`remind`/`exec`/`attention`/`file`/`spawn`/`spill` (carries `{path}`; the log renders it as a link)/… — common fields `{type, from, to, body}`; some carry `{ts, kind}` — the message-state kinds `parked`/`passive`/`delivered` get a kind badge in the IPC log; `restart-wait` carries `{phase, requesters, armedAt, blockers}` (phase `armed`/`waiting`/`fired`/`dropped`/`cancelled`; each blocker `{type, name, team, since}`) from `restartWaitEvent`; `keepwarm` carries `{session}` and NO `to`, which is what makes it render as a one-sided row — on the desktop, while the message store is on, the IPC log does not draw `dm` entries (unless `unstored: true`) nor a `spill` entry with `verb: 'dm'` (docs/messaging.md, IPC traffic log); the web frontend draws them | session-manager (intent routing, DM fan-out, remind/exec/notify), team-tickets, remote-wiring (wire relay), wirescope-proxy, plugin-host-engine (`broadcast('ipc-message',…)` via engine.js injection), peer-client (`_emit('ipc-message')`, funnelled by peer-wiring.js); count with `git grep -c -e "broadcast('ipc-message'" -e "_emit('ipc-message'" -- '*.js' ':!test'` |
| `pending-count` | `msg` object `{name, count}` (parked-DM badge) | session-manager |
| `seat-voice` | `name, mode` — a seat's voice mode (`off`, `tap`) changed in its record; broadcast to every window | session-manager `setVoice` |
| `session-ticket` | `{name, ticket, ticketStep}` (the seat's open ticket id, or null; what the ticket loop does with its open or finished ticket as `{code, text, since}`, or null) | team-tickets |
| `served-terminals` | `seats` (the terminals this box serves to peers) | remote-wiring (`onWtermStreams`) |
| `plugin-event` | `pluginId, t, payload` — scope `all` broadcasts; a `{session}` scope goes via `_sendToSession`, a `{workspace}` scope by **direct handle** | plugin-host-engine |
| `attention:changed` | `{name, workspaceId, attn}` — a seat's needs-attention fact set (`attn` object `{kind, ts}`; the tool preview stays on the per-window `session-attention` row) or cleared (`attn` null), including a dying seat's fact cleared at `_cleanup`. The broadcast sibling of the per-window `session-attention` row in A: every window and web connection hears it, so a drawer can re-pull the open-requests list | session-manager `_setAttention` |
| `notifications:changed` | `payload` `{kind, id?, unread, note?}` — an operator-inbox mutation, from ANY surface including a phone over `/api/inbox`. Distinct from the `ipc-message` `{type:'notify'}` row above, which fires on ARRIVAL only: a note marked read off-box produces no `notify`, and without this the desktop badge keeps counting it | remote-wiring `watchInbox` (the notifications store's `onChange`) |
| `opAssistant:changed` | `{entries, state}` — `entries` holds one Assistant log entry (an answer, a job, an act or its outcome merged onto its claim), redacted of the api key; `state: true` asks the console to re-read `opAssistant:state`. Desktop only: `headless-main.js` constructs no service (`enableOpAssistant: false`), and the web host registers no `opAssistant:*` channel | engine `createOpAssistant` (the service's `broadcast` dep) |
| `idle-pause:ask` | `ask` `{id, hours, thresholdMs, pausable, exempt, memBytesTotal}` — the idle question; each row `{name, type, idleMs, idle, reason, memBytes}` (`reason` null when pausable; `memBytes` is the RSS of the session's process tree, null when unknown; `memBytesTotal` sums the pausable rows, null when none is known) | engine `createIdlePauseAsker` (idle-pause.js) |
| `idle-pause:closed` | `{id}` — the question was answered in some window; the others drop the dialog | idle-pause.js `answer` |
| `idle-pause:auto` | `{names, hours, memBytes}` — an automatic pass (`idlePauseAuto` on) paused these sessions, `memBytes` their summed process-tree RSS sampled before pausing (null when unknown); the renderer shows a toast. Not sent when nothing was paused | idle-pause.js `createIdlePauseAsker` `check` |
| `wire-quota` | `{accounts, latest, groups}` (plan quota off the wire's `anthropic-ratelimit-unified-*` response headers; absolute `reset`, no baked countdown). `accounts` is one labelled snapshot per account the wire has seen, `default` first; `latest` is the last-seen account's alone; `groups` maps each `accounts[].account` to a small integer, equal for two readings of one subscription. No org id or workspace id is in it (quota-groups `pageQuotaPayload`): a reading keyed by an org id is named `unlabelled <n>` | session-manager `_broadcastQuota` / the wire `response` consumer, both via `_quotaPayload` |
| `session:move-progress` | `{name, phase, bytes, total, files, fileIndex}` — phases `begin` → `transcript` → `seat` → `commit`; `bytes`/`total` are BYTES across the whole shipment (monotonic, so a bar can read `bytes/total` directly), `files`/`fileIndex` the file count and the one in flight | session-manager `moveToPeer` |
| `peer-disabled` | `id, on, label` | ipc-handlers (`peer:setDisabled`) |
| `peer-visible` | `map` (the whole saved `peerVisible` whitelist map) | ipc-handlers (`peer:setVisible`, `peer:visibleAdd`, `peer:visibleRemove`) |
| `peer-state` | `id, status` (`{online, label, …}`) | peer-client `_emit` → peer-wiring `emit` |
| `peer-removed` | `id` | peer-client / peer-wiring |
| `peer-tunnel` | `id, status` | peer-wiring (TunnelManager onState) |
| `peer-web-tunnel` | `id, status` | peer-wiring (WebTunnelManager onState) |
| `peer-shell-allowed` | none | ipc-handlers (`peer:setShellAllowed`) |
| `offers-changed` | none — the listener re-reads `offer:get` / `offer:directory` | ipc-handlers (`offer:set`), peer-wiring `offerPeerCallbacks` (hello ingest), remote-wiring `offerCallbacks` (announce ingest); ingest emits only when the directory listing changed (offer-directory.js `setNotifying`) |
| `peer-activity` | `id, name, state` | peer-client |
| `peer-replay` | `id, name, info` | peer-client |
| `peer-data` | `id, name, data` (remote PTY bytes) | peer-client |
| `peer-resize` | `id, name, geom` (`{cols, rows}`) | peer-client |
| `peer-ui` | `id, name, evt` (`{kind, args}`) | peer-client |
| `peer-telemetry` | `id, name, tele` | peer-client |
| `peer-control` | `id, name, holder` | peer-client |
| `peer-exit` | `id, name, exitCode` | peer-client |
| `peer-wterm-replay` | `id, seat, {data, cols, rows}` | peer-client |
| `peer-wterm-data` | `id, seat, data` | peer-client |
| `peer-wterm-exit` | `id, seat, exitCode` | peer-client |
| `peer-wterm-closed` | `id, seat, text` (the `peerShellRefusal` sentence), plus `{reason}` for a server `closed` frame | peer-client |

All `peer-*` (except `peer-disabled`/`peer-visible`/`peer-tunnel`/`peer-web-tunnel`/`peer-shell-allowed`) originate in
`peer-client.js` `this._emit(...)`; the PeerManager `emit` closure in
**peer-wiring.js** is the single funnel that routes them to `manager._broadcast`
(and fires the menu/ops-log side effects). That closure is the natural single
seam if a web host ever needs to intercept peer events before the fan-out — but
today it already ends in `_broadcast`, so no change is needed.

### Message readers only (via `_broadcastToMessageReaders`)

| Channel | Payload | Emitter(s) |
|---|---|---|
| `messages:changed` | `{id, ts, kind, from, fromPeer, to, toPeer, outcome, bytes}` — a message-store row was recorded or its outcome changed; metadata only, never the body or a snippet. Sent by session-manager `_broadcastToMessageReaders` to windows registered with `{ desktop: true }` (main.js) or `{ messages: true }` (web-host.js), so the phone SSE, the plugin event bus and peers never get it. The Messages view inserts or updates the row; the footer button counts new ones | engine (`withDmEvents` around `createDmStore`) |

### Web host only (sent by web-host.js, no desktop emitter)

| Channel | Payload | Emitter(s) |
|---|---|---|
| `session-finished` | `name, id` — a turn ended while no page of that seat's workspace had focus. Sent to every page that can write to seat terminals, so a workspace with no page open still raises the notice. `id` is one per finish and part of the notice `tag`: several pages show one notice, and each later finish alerts again. The desktop raises its own through `notifyOS` | web-host `notify`, from the headless `notifyOS` seam |
| `node-notice` | `{kind, title, body}, id` — a failed turn (`turn-failed`) or a restart wait given up at its cap (`restart-gave-up`). Sent to every page that can write to seat terminals. `title` is cut to 120 characters and `body` to 300; `id` is part of the notice `tag` | web-host `notify`, from the headless `notifyOS` seam |
| `speak` | `{session, text, n}` — a seat's final reply, cleaned by speakable.js, to be read aloud. Sent to one connection: the page that owns speech (`speech:own`), is visible and focused, and shows that seat; to none otherwise, and never later. `text` is at most 700 characters; `n` grows by one per event of a host run. On a transcript-watched seat it comes before the `idle` that ends its turn. Consumed by renderer/lib/web-speech.js `speak`, which checks all of that again and drops what no longer holds | web-host `speech.offer`, from session-manager `_maybeSpeak` through the headless `pageSpeech` seam |
| `speech-owner` | `{own: false, reason}` — the page no longer owns speech: another page claimed it (`moved`), or another tab of the same browser released it (`off`). Sent to each connection that lost it. Consumed by renderer/lib/web-speech.js `ownerEvent`: speech stops, the tick goes off and the stored token is removed; `moved` also shows a notice | web-host `speech.own` |
| `open-workspace` | `workspaceId` — the page navigates there; handled in renderer/web/api-shim.js, never reaches a subscriber | web-host `revealSession`, `closeWorkspaceWindow` |

## C. Sender-token channels (Phase-1 opaque token)

Pushed from inside an invoke/menu handler via `e.sender.send(...)` — the same
opaque sender token Phase 1 established. A web host delivers to the connection
that made the call; no window map involved.

**The sender-token contract — exactly two methods.** `e.sender` is used through
`send(channel, ...args)` and `isDestroyed()`, and nothing else. Both halves bind:
a host adapter must supply both, and a handler must reach for neither more. The
second half is the one that bites, because the window-handle contract above is a
FIVE-method object reached through the same `e`-shaped ergonomics — a handler
that borrows a window-handle method from it type-checks in a reader's head and
throws at runtime on the web host. Historically that method was `isDestroyed`,
which is why it is in the set at all: the borrow came first and the token was
widened to answer it, after `peer-deploy-line` lost a 15-minute deploy's output.
`test/sender-token-contract.test.js` scans ipc-handlers.js for that;
`test/web-host.test.js` pins that the web adapter supplies both. The electron
adapter is not pinned by us and cannot be: main.js passes Electron's own event
through untouched, so `e.sender` there is a real `WebContents` no code of ours
can shrink.

The web host also hangs a `conn` field on its token (web-host.js) to resolve a
connection's workspace. That is adapter-private and NOT part of the contract:
a handler reading it works on the web host and reads `undefined` on the desktop.

Invoke and send arguments, and invoke replies, keep `undefined` as they do over
desktop IPC: the web wire is JSON, so renderer/web/api-shim.js and web-host.js
carry it as `{"$type":"undefined"}` and restore it on the other side, at any
depth. Events are not encoded this way: in an event an `undefined` array element
arrives as `null` and an `undefined` key is dropped.

| Channel | Payload | Origin |
|---|---|---|
| `peer-deploy-line` | `sshHost, line` (streamed deploy progress) | ipc-handlers `peer:deploy` (`wc = e.sender`) |
| `session:context-action` | `msg` `{action, name}` (menu-click path — `rename`/`editArgs`/`restart`/`export`/`kill`/…) | ipc-handlers `session:context-menu` |
| `peer:context-action` | `msg` `{action, id, name}` | ipc-handlers `peer:context-menu` / `peer:header-menu` |

`session:context-action` has two producers — this menu-click path (sender token)
and the engine path (§A). Both are legitimate; a web
host serves the menu path only if it renders these context menus server-side
(Phase 3 degrades native menus to in-page menus, so the menu-click path likely
becomes pure in-renderer and this channel is served only for the §A path).

## D. Desktop-shell-only channels (designated, NOT routed)

Emitted by native menus (app-menus.js `sendToFocused` / direct
`win.webContents.send`) or app lifecycle (main.js) — **outside** `_sendToSession`
/ `_broadcast`. These are a native-shell → renderer bridge. **The browser
frontend does not need them**: its menu bar is in-page DOM, so it opens the same
drawers/dialogs directly with no main→renderer round-trip. Designated
desktop-only per the "designate, don't force" ruling; a web host simply omits
them.

- **Menu → open a drawer/dialog** (app-menus.js): `request-open-new-dialog`,
  `request-open-preferences`, `request-open-peers-dialog`,
  `request-open-operator-clients` (Window ▸ Operator Clients…; the browser menu
  bar has no route to it, since the `opClients:*` channels answer the desktop only),
  `request-open-messages` (File ▸ Messages…; the browser menu bar has the same row),
  `request-open-peer-session` (`id, name`), `request-open-exec-drawer`
  (`name`), `request-open-mcp-drawer` (`name`), `request-open-inbox-drawer`, `request-open-ipc-log`,
  `request-rename-workspace`, `request-switch-session` (`name` — session-manager
  `voiceSelect` sends this one too, ahead of the tap, so the named seat is on
  screen before its recorder lights),
  `request-open-team-roles` (`name`), `request-open-team-create`,
  `request-open-help` (`name?`, `slug?` — bare from the Help menu's own item,
  named from its per-page items), `request-toggle-raw-terminal` (View ▸
  Screen; the active seat's transcript pane toggles off and on),
  `request-open-discovery`, `request-open-plugins-dialog`,
  `request-open-sandbox-dialog`, `request-open-test-activity` (Window ▸ Test Box Activity…;
  the browser menu bar emits it in-page).
  - `request-open-prompts-drawer` — library `{ kind, name }`, plugin `{ plugin, kind, name }`, team `{ team, kind, name }`, `:new`, or `null` (Manage).
  - `request-open-templates-drawer` — library the template id (or name), plugin `{ plugin, name }`, team `{ team, name }`, `:new`, or `null`.
  - `request-open-agents-drawer` — library a bare name, plugin `{ plugin, name }`, `:new`, or `null`.
  - `request-open-skills-drawer` — library a bare name, plugin `{ plugin, name }`, `:new`, or `null`.
- **`set-theme`** (`name`) — app-menus theme submenu; on a node, web-host pushes
  it to the other pages when one page chooses a theme (the choosing page sets its
  own in-page).
- **`zoom-nudge`** — Electron `zoomFactor` refit (app-menus + main.js
  `did-finish-load`); the browser uses native zoom, no nudge.

`update-available` (`info`) is not desktop-only: main.js sends it to every window
and web-host.js sends it to every authenticated page, each from its own host's
release check. The web host adds two synthetic channels the shim handles itself,
outside `api-contract.js`: `update-notice` (`{ title, body, url? }, id` — the OS
notice main.js raises, as a browser notification) and `browser-download`
(`fileName` — a finished session export to fetch once from `/exports/`; the name
to save it under comes in the response's `Content-Disposition`).

## Composer attach (renderer-only, no channel)

Both seat composers carry a paperclip (`.seat-attach-btn`, renderer/lib/attach-files.js)
and open the same picker on Cmd/Ctrl+Shift+U (`isAttachKey`, composer-keys.js); it
takes any file. On both composers a non-image file reaches the host through the
`seatFileUpload` invoke. On the pty composer a picked image goes through
`seatImageUpload`; the stream composer carries images in the seat's send payload
and appends one `File: <path>` line per uploaded file to the text it hands
`seatSend` — no new event. A `terminalContainer` drop reaches the active seat's
`attachPickedFiles` in the browser and, on the desktop, on a stream seat; a
desktop pty seat still types the paths. On the pty composer a paste with a
file item and no `text/plain` goes to the same sink; the stream composer attaches
every file item, `text/plain` present or not. On a
web surface a paste whose clipboard items are empty still toasts
`STRIPPED_PASTE_NOTICE` instead of being ignored.

## Bottom line

No seam work is forced by this phase. Categories A/B route through the two
existing engine interception points (which reach windows through the injected
opaque-handle map); C rides the Phase-1 sender token; D is intentionally
desktop-only. Phase 3's web host provides connection-backed handles for the
five-method contract plus WS-backed `handle`/`on` + sender tokens, and the whole
A/B/C surface flows unchanged. The one place to watch is `pty-data` replay: a
browser tab reconnecting must get the same `pendingOutput` replay a reattaching
Electron window gets.
