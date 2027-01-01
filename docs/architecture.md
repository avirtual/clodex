# Clodex architecture — module map

Two processes: **main** (Electron main — flat `*.js` at the repo root) and
**renderer** (`renderer/`). `main.js` and `renderer/renderer.js` are thin
coordinators; everything else is a module with an explicit interface.

The project-instructions file is the tracked root `AGENTS.md`, read by Claude
Code (2.1.277+), Codex and Muse seats alike; there is no `CLAUDE.md`, because
any `CLAUDE.md` in the cwd or above (`.claude/CLAUDE.md` included) suppresses
Claude's `AGENTS.md` read, and the gitignored `.claude/` never reaches
worktrees, the box or contributors.

This file answers "where does code live", one line per module naming what it
OWNS. One level down, `docs/map/` holds symbol-level maps of the
giant modules, gated by `test/module-map-fresh.test.js`. The
subsystem docs answer "how does it work and what must I not break":

- [sessions.md](sessions.md) — session lifecycle: create/argv, hooks,
  transcript watching, exit/kill/restore, persistence, workspaces.
- [messaging.md](messaging.md) — intents: grammar, routing, DM delivery,
  injection, parking/resend, federation, memory, protocol text, drains.
- [peering.md](peering.md) — remote server, peer client, tunnels, control
  model, peers UI, deploy wizard, headless nodes.
- [telemetry.md](telemetry.md) — wirescope client/poller/supervisor,
  autocompact, statusline, ctx reminders, updates, ops log.
- [exec-tools.md](exec-tools.md) — the `[agent:exec]` registry and its
  payload validation.
- [teams.md](teams.md) — operator guide: standing a team up on a project that
  is not this one, and the four things such a project must supply.
- [renderer-events.md](renderer-events.md) — the renderer's event surface.

`test/architecture-map-complete.test.js` is the ratchet: every module in the
tree is either named here or carries an `EXEMPT` reason there.

Conventions:

- **Factory + deps object.** Extracted modules export `createX(deps)` /
  `initX(deps)` / `registerX(deps)`. Stable values inject by value; anything
  assigned in `app.whenReady()` (or declared below the init site) crosses as
  a lazy getter (`getX: () => x`); singletons the module writes cross as
  get+set pairs (`getRemoteServer`/`setRemoteServer`).
- **The electron gap.** `session-manager.js` and the infra modules around it
  never `require('electron')` — electron-touching behavior injects as seam
  functions, which is what makes them unit-testable. **`engine.js` assembles
  the entire electron-free module graph** and only the host-adapter layer
  (`main.js`, `app-menus.js`, `preload.js`) imports
  electron. `test/electron-boundary.test.js` pins that allowed set — shrinking
  it is welcome, growing it needs a documented ruling. See *Engine and host
  adapters* below.
- **Leak gates.** `test/free-identifier-leaks.test.js` guards both
  directions of every extraction: a module referencing a coordinator-scope
  name that was never injected (forward), and a coordinator referencing a
  name that moved into a module (reverse, `danglingRefs`). New extractions
  MUST be added to `SCANNED_MODULES` / `RENDERER_SCANNED_MODULES`.
- **Template literals are byte-sensitive.** Generated scripts (cli-hooks,
  term-shim) and injected HTML keep interior columns exactly; re-indenting a
  moved multi-line template is a real bug class (broke every hook script once
  — pinned by test).

## Main process

### Engine and host adapters

The main process is a plain-Node **engine** plus thin **host adapters**, so the
Electron desktop app is one frontend among several. There are three hosts
today: the **Electron desktop app** (`main.js`), the **headless node**
(`headless-main.js`, plain Node for Linux/k8s spokes), and — layered on the
headless node — the **browser frontend** (`web-host.js` + the `web-dist/`
bundle), whose packaged form is the Docker image under
[`../docker/web/`](../docker/web/).

- **engine.js** — `createEngine({ userDataPath, seams, log })` owns the whole
  electron-free bootstrap: stores → pollers → scheduler → log → wirescope →
  remote → peers → sandbox autostart → wirescope watchdog → cleanup → legacy
  sweep → tickets migration → reviewer-graveyard sweep → plugin host, in that
  exact order (restore is not part of it — hosts call
  `restoreSessionsForWorkspace` after createEngine returns). It constructs the
  SessionManager and every module above, and returns a **flat handle
  object**: the six primary handles (`manager`, `stores`,
  `syncRemoteServer`, `syncPeerManager`, `restoreSessionsForWorkspace`,
  `shutdown`), the shared infra, the `get{RemoteServer,PeerManager,…}`
  accessors, and the helper surface `ipc-handlers.js` / `app-menus.js`
  consume. The return is deliberately **broad, not a lean six-tuple**: the
  adapters need dozens of engine internals (`manager` most of all), and
  constructing `manager` in `main.js` would drag the entire electron-free graph
  back into the adapter. Handing the internals out through the return keeps the
  adapter from reaching into engine internals directly. `engine.js` is in the
  leak-scanner's `SCANNED_MODULES` and never imports electron
  (`test/electron-boundary.test.js`).
- **The seam contract** — the host→engine boundary. Every electron touch the
  engine needs is an optional seam fn on `createEngine`'s `seams`, each
  defaulted to a no-op / sane fallback: `openPath`, `openExternal`, `notifyOS`,
  `setAppQuitting`, `appVersion`, `isPackaged`, `refreshAppMenu`,
  `scheduleAppMenuRefresh`, `refreshTrayMenu`, `scheduleTrayRefresh`,
  `restartHost`, `restartHostWhenIdle`, `restartUnavailable`, `thumbnail`,
  `webInfo`. A seam nothing reads is a lying contract — an inert
  `getUserDataPath` seam was dropped (the engine derives `userDataPath` from
  its own param). `userDataPath` is a plain constructor arg, not a seam.
- **main.js** — the **desktop adapter**. Its `whenReady`
  first takes the folder ownership lock (`desktop-host-lock.js`), then resolves `userDataPath` (`app.getPath('userData')`), builds the electron
  seams (`shell.openPath`, `Notification`, `app.relaunch`, the tray/menu
  refreshers), calls `createEngine`, then stacks the desktop-only layer on top:
  windows (`createWindow`, `workspaceOfSender`, `openWirescopeWindow`), tray +
  app menu, `registerIpcHandlers`, update-checker banners, and the shared
  session helpers (`fetchProxyContext/Report/Bust`,
  `fetchSessionFiles/FilePeek/FileDiff`, `restartSession` — defined in
  engine.js and injected; deliberately NOT a module).
  `window-all-closed` quits only off macOS (the tray keeps the app alive there);
  `before-quit` → `engine.shutdown()` is the real quit.
- **browser-launch.js** — `launchInBrowser`, main.js's `openInBrowser` seam
  for `file:openBytes` images: opens a file with the default web browser (the
  `https` handler on macOS, the xdg default on Linux), since a `file://` URL
  goes to the file type's app. `defaultBrowserMac` parses `LSHandlers`.
- **headless-main.js** — the **headless adapter**, `node headless-main.js`. No
  Electron, no Xvfb, no windows/tray/ipc: `userDataPath` from
  `CLODEX_DATA_DIR` (or the platform default; the Electron host honours the same
  variable, via `app.setPath('userData')` before its single-instance lock), the
  folder ownership take (`host-folder-lock.js`, directly after `takeNodeSecrets`
  and before anything that starts a child or opens a store; a refusal exits 1
  with one line), a pidfile single-instance lock (`headless-lock.js`),
  log-only `notifyOS` and refusing `openPath` seams, `restartHost` that shuts down and exits
  64 for a supervisor to relaunch, the `headless-restart.js` seams for the agent
  path, and SIGTERM/SIGINT/SIGHUP → `engine.shutdown()` →
  exit 0. It restores what `workspacesToStart` (`startable-workspaces.js`) names:
  the exact `CLODEX_WORKSPACES` list, or when that is unset or empty
  `DEFAULT_WORKSPACE_ID` and every recorded workspace with a session to start. Also in
  `SCANNED_MODULES`. Deployment: [../peering/README.md](../peering/README.md).
- **web-host.js** — the **browser frontend**, engine-side. Plain Node (HTTP +
  `ws`), started by `headless-main.js` when `CLODEX_WEB_PORT` is set; the
  Electron app never loads it. It drives the SAME `registerIpcHandlers` map and
  event-push surface over a WebSocket that the desktop `window.api` speaks over
  ipcRenderer. Optional `CLODEX_WEB_TOKEN` gates every route + the WS upgrade +
  the hello frame; absent = on a loopback bind every local process, under any account, is the owner. NOT in the leak-scanner lists (new
  code, not a move-only extraction) and never imports electron. Packaged as the
  Docker image in [`../docker/web/`](../docker/web/) (a two-stage build of the
  headless host + the web bundle); the peer test-box in `../docker/` is
  unrelated.
- **api-contract.js** — the shared table of `window.api` methods and events.
  The browser client (`renderer/web/`, built by `build/build-web.js` into
  `web-dist/`) rebuilds `window.api` from it, so the renderer runs unchanged
  under either host.
- **preload.js** — the desktop side of the same contract: wraps
  invoke/send/event-listener IPC as `window.api`.
- **ipc-handlers.js** — every `ipcMain.handle/on` registration, run from
  whenReady via `registerIpcHandlers(deps)`.
- **app-menus.js** — tray + application menu builders (the `createAppMenus`
  return is the list).

### Host lifecycle and upgrade

- **inspector-guard.js** — keeps a signal or a start flag from opening a debugger in
  a host process. First statement of `main.js` and `headless-main.js`: it takes
  `SIGUSR1` over from Node and refuses to start with an `--inspect*` flag, one in
  `NODE_OPTIONS`, or Chromium's `--remote-debugging-port` or
  `--remote-debugging-pipe`. The packaged app also has Electron's
  `EnableNodeCliInspectArguments` fuse off (`build/afterPack.js`). To debug, start
  from a terminal with `CLODEX_ALLOW_INSPECTOR=1 npm start` and send `SIGUSR1`, or
  add `-- --inspect`; the packaged app ignores `--inspect` but takes the signal and
  the remote-debugging flags. The variable is
  removed at startup, so seats, plugin children and a relaunched app do not get it.
  `scripts/inspector-probe.js` checks this on the dev app and on a built DMG.
- **electron-child.js** — boots the Electron binary straight into a plugin's
  child script (`--clodex-electron-child=<script>`) instead of a second Clodex:
  `main.js` dispatches on it right after the inspector guard, and `childSpawnSpec` builds
  the launch spec behind `host.runtime.electronChild`.
- **host-stamp.js** — is the RUNNING main process older than the code on disk?
  Merging a fix implies no restart, so every intent-handling fix is inert for
  the running host until the operator restarts; this is what says so.
- **restart-waiter.js** — the countable/waitable logic behind the "Restart
  Clodex" dialog: sustained-idle detection with clock, timers, session
  snapshot and actions all injected, so it is testable with a fake clock.
  `askRestart` is the dialog flow itself (plain, busy, already pending): main.js
  runs it with Electron's dialog, web-host.js's `app:restart` with the page's.
- **host-hold.js** — the host hold: while a restart waits, new ticket dispatch
  on this host is parked (`parkedBy: 'restart'`) and started when the wait ends
  or at boot. Driven only by the waiter events `restartWaitEvent` forwards;
  process memory except the `hostHoldFreeAt` cooldown.
  See `docs/notes/host-hold.md`.
- **suite-hold-notice.js** — the seats whose delegated `clodex-run-tests` was
  refused under the host hold, one row per seat per hold, in
  `suite-hold-notices.json` under the Clodex home; each seat is told once to
  run again, when the hold ends without a restart or at boot after it.
- **merge-hold.js** — `createMergeHold({fs,git,now,pid,host,hostId,instance,isAlive,log})`:
  the durable merge hold, one record per (repository, target ref) under the git
  common directory, created exclusively so it is also the claim on that ref;
  plus `postMergeVerdict`, which binds a post-merge suite result to the sha it
  ran on, and the readers behind the merge marks of the ticket boards
  (`heldRefs`, `mergeMark`, `flakeMark`, `heldLines`). Electron-free; in SCANNED_MODULES. Built in engine.js and passed to
  the ticket methods. See `docs/notes/merge-hold.md`.
- **ticket-step.js** — what the ticket loop is doing with one ticket, as
  `ticketStep(ticket, hold, lock, now)` → `{ code, text, since }`, pure and
  Electron-free; in SCANNED_MODULES. `stepHold` shapes the merge-hold rows and
  `readSuiteLock` the suite lock for it, `stepText` ages a pushed text, `mergeRetryText` words a merge that waits for its runner. The
  tickets viewer carries a copy. See `docs/notes/ticket-step.md`.
- **own-test-selection.js** — `selectOwnTests({ tree, roots, base })`, the
  `own` test selection of `scripts/clodex-run-tests.js` measured against any
  base branch, returning `{ ok: false, reason, message }` instead of exiting.
  The selection itself stays in the script, which must remain free of local
  requires (`bin-materialize.js` copies it alone); this module re-exports it.
- **headless-lock.js** — the headless host's single-instance lock file: the
  pid on line 1 and the holder's process identity on line 2 (older builds'
  `parseInt` still reads the pid), so a pid reused
  by another process after a reboot is taken over rather than refusing.
  fs, the signal-0 probe and the identity / command-line readers are injected.
- **headless-background.js** — `node headless-main.js --background`: the
  launcher half (`launchBackground` starts the same script detached and exits
  with the outcome) and the node's half of the handshake (`joinLaunch`). They
  talk only over the spawn's IPC channel, each message carrying the launch nonce
  that `takeLaunchNonce` removes from the node's environment first thing: the
  node sends `ready` with the startup report, the launcher answers `ack`, the
  node confirms and drops the channel. Without an ack the node stops itself. In
  a background node the log is not mirrored to the console, and stray output
  goes to the capped `clodex-background.out`. `announce` holds `ready` back until
  the control socket is open and writes the record between `ack` and the
  confirmation.
- **headless-control.js** — how a background node is asked for its status and told
  to stop. Node half: `openControl` opens `.node.sock` in the data folder (mode
  0600, two operations, one line in and one out) once both locks are held,
  `publish` writes `.node-record.json` (incarnation, pid, folders, socket path,
  key), `release` removes both on the way out, and `clearLeftovers` removes those
  of a dead node at any headless start. Client half: `askBackgroundNode` is
  `--status` and `--stop`; it reads the record, asks the socket, and takes no
  lock, sends no signal and changes no file.
- **headless-startup-report.js** — what `headless-main.js` reports once restore
  is done and every asked-for listener has settled or run out its bound: one
  plain object (engine, signal handlers, listeners, web page, restore per
  workspace, `complete`) and its one `startup complete` / `startup incomplete`
  log line. Each listener is watched through `RemoteServer.start()` and
  web-host.js's `listened`.
- **startable-workspaces.js** — pure: `startFateOf(record)` is the one answer to
  whether a restore starts a saved session (`start`, `archived`, `exited`, `no
  type`), used by `session-restore.js` and by `workspacesToStart`, the list of
  workspaces a node restores at start.
- **headless-startable.js** — `node headless-main.js --startable`: reads the stores
  and the parked mail as files, prints what a start would bring up, and writes
  nothing (a broken file is reported, never moved aside).
- **host-folder-lock.js** — one cooperating host per supported file system:
  `takeHostFolders` starts `host-folder-lock-holder.js` (a child that holds
  `.host-data.lock` in the data folder and `.host-home.lock` in the Clodex home
  under a `node:sqlite` `BEGIN EXCLUSIVE` until its stdin ends) and waits
  synchronously for its one JSON line. Only `held` lets the host start; `busy`
  and every other failure refuse, `unsupported` (no `node:sqlite`) and
  `CLODEX_HOST_LOCK=off` (consumed from the host's environment, never inherited)
  start degraded with a warning. The `.host-*.owner` files beside the locks only
  word the refusal (`refusalLine`). A holder that dies is taken again at once;
  `onLost` fires when that fails. The host holds no lock itself, so its own
  reads of the lock file cannot drop it. Both hosts take it: `headless-main.js`
  directly, `main.js` through `desktop-host-lock.js`.
- **desktop-host-lock.js** — the desktop's side of that lock.
  `createDesktopHostLock({ app, dialog, takeHostFolders, … })` returns `take()`,
  the first statement of `whenReady`, and `held()`, which the `second-instance`
  handler asks before it opens a window. A refusal shows a native dialog with
  Try Again (takes again) and Quit (`app.exit(1)`); a lost holder logs one line
  and exits 1. The loser of the single-instance lock takes nothing.
  `consumeOverride` removes `CLODEX_HOST_LOCK` from `process.env` at module
  load, before the login-shell probe starts.
- **work-root.js** — the root of the folders seats write to. `resolveWorkRoot`
  runs once in `createEngine`: it builds the root with `workRootFor`
  (`clodex-paths.js`), checks it with `checkWorkRoot` (fs reads only) and hands
  it to modules as `getWorkRoot()`. `CLODEX_WORK_ROOT` is the operator's override
  and never reaches a seat. With the `seatFolderSplit` switch on (as engine.js sets it) and
  the root apart from the data folder, `prepareWorkRoot` makes the root itself and
  validates it, at start and in `recheckWorkRoot()`; an unusable one gets one
  inbox note per reason. `workRootRefusal` words the state for the refusal of a
  ticket's dispatch to a local seat (team-tickets.js). Seats and exec children
  get `CLODEX_SEAT_WORK`, which names it only when `seatWorkRoot` (ticket-files.js)
  gives it, and the data folder's `projects` folder otherwise. An override that
  overlaps a protected path refuses the start: `headless-main.js` exits 1 with the
  line, `main.js` goes through `refuseStart` of `desktop-host-lock.js`. A bad
  default starts with `usable: false`; with the switch on `seatWorkRoot` still
  names it, and no other folder takes its place.
- **headless-restart.js** — the headless host's shell over that waiter, plus its
  restart CAPABILITY. Off Electron a restart is an exit-64 a supervisor must
  answer, so `[agent:reboot]` is refused unless `CLODEX_SUPERVISED` declares one
  (declared, never detected); when it is, the agent path arms the same sustained
  idle wait main.js arms rather than exiting under the requesting seat. The
  human `restartHost` control is ungated and stays immediate; the web page's
  `app:restart` asks first (`askRestart`), against this host's own waiter.
  See [notes/headless-restart.md](notes/headless-restart.md).
- **update-checker.js** — GitHub release poller (data layer only; main.js
  and web-host.js each keep their notify/banner side effects; headless-main.js
  hands web-host.js the fetchers as `updateCheck`).
- **bin-materialize.js** — stamps the exec helper scripts into `~/.clodex/bin/`
  at every launch. Overwrite-always: the packaged sources live sealed inside
  `app.asar`, which an external `node` cannot require across, so the bin copy
  is the stable path — and re-stamping kills version drift.
- **dev-reload.js** — DEV-ONLY hot reload, wired from main.js only under
  `CLODEX_DEV`. Two granularities: `renderer/**` reloads live windows in place;
  a main-process `*.js` change relaunches the app.

### Sessions and PTY

- **session-manager.js** — the SessionManager class and the largest module in
  the engine (`wc -l session-manager.js`): PTY spawn/kill/restore, per-session
  state, intent routing, DM delivery/parking, inject queue integration. Zero
  electron — verifiably so (`grep -c "^[^/]*require('electron')"` → 0, the
  `^[^/]*` skipping the header's own prohibition of it); it reaches
  renderers through opaque handles, and the file's own WINDOW BRIDGE header
  states that contract. Its collaborators arrive through
  `createSessionManager(deps)`: the destructure plus the `deps.X || default`
  reads below it (`grep -n 'deps\.' session-manager.js`).
  It also owns the **dm-delivery latch** — `_armDmConfirm`,
  `_armDmConfirmTimer`, `_checkDmConfirm`, `_clearDmConfirm`,
  `_overflowDmEntry`, `_dmLatchEvidence` — which makes a swallowed plain dm
  visible to its sender instead of silently lost.
  `SPEC_CONFIRM_MS` lives here, at the core/deps seam, and is lent BACK to the
  tickets half through `createTicketMethods`'s second bag: one deadline serves
  both the dm latch and the ticket spec-confirm latch, and splitting it would
  let the two drift.
- **session-args.js** — the pure field-resolution core of Edit Session:
  `resolveSessionArgsPatch(patch, prev)` and the "undefined means untouched"
  rule (an explicit `[]` or `null` DOES overwrite).
- **session-restore.js** — the electron-free restore-on-launch leaf behind
  `app:restore-sessions` and the headless start (`quiet`: `pendingOutput` stays
  buffered): iterates persisted entries → archived (never spawned,
  `{archived:true}`) / already-running (replay `pendingOutput`) / cold
  (`--resume`) / failed (`{failed:true}`, entry kept). Injected deps, unit-pinned.
- **single-flight.js** — `singleFlightByKey(run, afterQuiet)`: one in-flight `run(key)` per
  key, later callers share its promise, and one that joins a `quiet` run gets
  `afterQuiet` of its value; engine.js wraps the workspace restore in it.
- **compact-notices.js** — pure helpers for the compacting indicator: the
  5-minute display valve, the transcript-pane notice text, and
  `mergeCompactNotices`, which splices the main-side notice records into
  `transcript:pull` by timestamp.
- **assistant-sleep.js** — pure helpers behind assistant-class sleep: `composeBrief`
  (the transcript tail as a capped `brief.md`, intent lines dropped),
  `idleDecision` (the idle sweep's verdict), `pickMaxAwakeVictim`, and
  `briefPathFor`. SessionManager's `sleep`/`wake`/`_assistantSweep` and
  cli-hooks' `writeClaudeDigestFile` are its callers.
- **operator-client.js** `createOperatorClient` — the client half of the operator protocol: a per-node token store (`op-tokens.json`, 0600), reads, acts resolved by outcome lookup when the reply is lost, and an event-stream reader that resumes from its cursor and surfaces `gap`; engine.js builds it over the peer connections; see [operator-protocol.md](operator-protocol.md).
- **operator-clients.js** `createOperatorClients` — the operator-client credential store (sha256 of each `opc_` token, client x team x verb grants) behind `/api/op/v1/*`; see [operator-protocol.md](operator-protocol.md).
- **operator-events.js** `createOperatorEvents` — the in-memory ring (last 500, per-boot cursor) of ticket, seat-attention and permission-hold events behind `/api/op/v1/events`; see [operator-protocol.md](operator-protocol.md).
- **permission-holds.js** `streamHoldRow`, `holdFingerprint` — the row `/api/op/v1/holds` lists for a pending permission request and the fingerprint an `answer_permission` act must match; see [operator-protocol.md](operator-protocol.md).
- **operator-ops.js** `createOperatorOps` — the durable operation log (`operator-ops.jsonl`) that dedupes operator-client acts by client and operation id and answers outcome lookups; see [operator-protocol.md](operator-protocol.md).
- **operator-records.js** `createOperatorRecords` — reads one project-record scope through `scripts/clodex-records.js` `loadScope` for `/api/op/v1/records`; see [operator-protocol.md](operator-protocol.md).
- **ticket-activity.js** `createTeamReads` — the activity, cost and releases reads of one team over a time window, computed from the ticket store, the team's cost file and the team root's git tags; served at `/api/op/v1/teams/:team/activity`, `/cost` and `/releases` and to the Assistant's local ports; also `brief`, the newest handoff note of the team's lead, for the Assistant's local port only, on no route, and `notes`, what that lead saved as memories (`savedNotesOf`, read with memory-store's `list`), on the same port and on no route; see [operator-protocol.md](operator-protocol.md).
- **operator-assistant-*.js** — the terminal assistant's engine, driven by
  `scripts/assistant-chat.js` ([assistant-chat.md](assistant-chat.md)) and, over a frozen question set, by
  `scripts/assistant-eval-run.js` ([operator-assistant.md](operator-assistant.md#running-an-evaluation)); its
  system prompt is `resources/operator-assistant/core.md`.
  **operator-assistant-chat.js** `createConversation` (the conversation loop, `CORE_FILE`);
  **operator-assistant-launch.js** argv parsing, key read, child env, clodent check;
  **operator-assistant-proc.js** `createProc` (the clodent child, `argvFor`);
  **operator-assistant-proc-claude.js** `createProc` (one ordinary `claude` process per turn on the operator's plan, its tool-list check and launch line);
  **operator-assistant-backend-api.js** `createApiBackend` (the supervisor's default backend: clodent's preflight, environment and settings file);
  **operator-assistant-backend-plan.js** `createPlanBackend` (preflight, environment, files and stop state for that process; the config key `backend: "plan"`, or `scripts/assistant-chat.js --backend plan`);
  **operator-assistant-prompt-file.js** `promptOutsideArchive` (the copy of a packaged prompt file that an external CLI can read, made by both backends' `files`);
  **operator-assistant-supervisor.js** `createSupervisor` (the worker clodent process and one per pool member, `proc.json` orphan reap);
  **operator-assistant-pool.js** `createPool` (the Assistant's members: cold, warm or working, the four-process cap and its wake queue, each member's system prompt file);
  **operator-assistant-router.js** `route` (`@scope/topic` addressing);
  **operator-assistant-card.js** a scope's card from its records;
  **operator-assistant-context.js** a thread's head (`head`), the per-message record feed (`feed`) and the per-turn context;
  **operator-assistant-retrieve.js** the lexical record ranker (`rank`, `search`), metadata lines and cited ids, shared by the feed and the `records` lookup;
  **operator-assistant-topics.js** per-topic thread history;
  **operator-assistant-ledger.js** `createLedger` (the cost ledger, `rev`, `compare`);
  **operator-assistant-estimate.js** `createEstimate` (the next turn's cost estimate);
  **operator-assistant-oplog.js** `createOplog` (the operator log), `appendDurable` and `readDurable` (the act rows, all of them or from one month on);
  **operator-assistant-channel.js** `createChannel` (one tool socket and its
  `mcp-tools.json` per clodent process, over `intent-socket.js` `createIntentSocketServer`);
  **operator-assistant-tools.js** `createTools` (the read verbs of
  `resources/operator-assistant/tools.json`, checked against the job's mandate);
  **operator-assistant-ports.js** `createLocalPorts` (the `ports.local` read sources those verbs call);
  **operator-assistant-acts.js** `createActs` (the act gate for `request_status` and
  `message_lead`: the on/dry/off switch, the fsync'd operation claim in the oplog,
  one `deliverAsOperator` call per claimed operation) and `askCounts` (pure: the outcomes of the Assistant's own questions per team, for a day and a week, `ASK_WEEK_MS`);
  **operator-assistant-replies.js** `createReplies` (the reply watch: a lead's reply to a
  sent act, collected at the lead's next turn end, waited for in the turn or answered late), `ownedReply` (pure: the reply to an own question, or why the lead's turn does not prove one), `reportText` (that reply fenced and cut), the fixed texts `ownReplyText`, `ownLateText`, `ownNoticeText` (its two halves `ownNoticeParts`) and `ownEndedText`, `SETTLED` (the three end states), `CUT_LINE` and `WRITE_WAIT_MS` (how long an own question that is not written yet holds its call);
  **operator-assistant-events.js** `createPool` (the ticket-event queue: per-member durable queue under `events/`, routing to a scope or `front`, the per-turn events block and its `inspected`/`surfaced` cursors);
  **operator-assistant-routing.js** `createRouting` (which member answers an operator message: the router process input and its strict reply, the host checks, the named-project rule for a router that gave no answer and the 10-minute recency rule, submission order, `log/routes.jsonl`);
  **operator-assistant-members.js** `createMembers` (which local teams each project member covers: `members.json` with its revision, the computed default, `node.json`, source keys and the six changes);
  **operator-assistant-holds.js** `createHolds` (the permission request numbers of the teams a member holds: `holds.json`, bindings, the shown entry, and the rule that decides which request an operator message answers) and `createPermits` (the act gate's view of it);
  **operator-assistant-address.js** `bindSeat` (pure: the one persistent seat an operator sentence asks to send to, or a refusal with its reason) and `recheckSeat` (the same seat, not a replacement);
  **operator-assistant-question.js** `askOf` (pure: the Assistant's own question: the four question types and their fixed sentences, the check that a subject is the operator's own words, `ownSend` (which `message_lead` or `request_status` to a local lead is a question of its own), `continueAsk` (the subject of the turn before), `asksAnyway` (the word that wakes an idle lead), `LEAD_TYPE` (the refusal of a Codex lead), the question's key and operation id, the `ask_lead` catalog row, `LEAD_FRAME` and `ABOUT_MAX` (the words around a lead's answer and its size) and the place of its prompt paragraph; off unless `asking` in the Assistant's `config.json` says otherwise or `createService` is given `trial`);
  **operator-assistant-service.js** `createService` (the one object behind the assistant: config, single-holder lock, mandates, and the lazy build of supervisor, channel, tools, acts and conversation).
  In the app, engine.js `createOpAssistant` builds the service and its `ports.local` from the
  engine's own sources, behind the `enableOpAssistant` seam (`headless-main.js` and `web-host.js`
  set it false), and `shutdown` disposes it; ipc-handlers.js serves it as the `opAssistant:*`
  channels and `renderer/lib/assistant-console.js` is its console ([operator-assistant.md](operator-assistant.md)).
- **idle-pause.js** — the idle question: `idleCandidates` (live sessions idle
  past the threshold, each pausable or exempt with one reason), `shouldAsk`
  (5 or more pausable, "Not now" memory) and `createIdlePauseAsker` (the automatic mode,
  start-up and hourly check, the `idle-pause:ask`/`idle-pause:closed`/`idle-pause:auto`
  broadcasts, first answer wins). engine.js wires it to SessionManager's
  `idlePauseSurvey`/`pauseIdle` and the ui-settings store.
- **jsonl-scan.js** — `readFirstLine` (bounded first-line read, used by
  seat-config.js's Codex rollout cwd check) and `createSessionMetaReader`
  (engine.js's `readSessionMeta`: chunked, incremental per-path scan of a
  Claude transcript for title, first/last timestamp and turns).
- **loop-stall.js** — `createLoopStall`: a repeating unref'd timer that
  logs `main process blocked for <ms> ms` under the `loop` tag when a tick
  fires a second or more late, rate-bound to one line per 10 s, with
  `stats()`. engine.js starts it and stops it in `shutdown`. `loopWork` is
  the process-wide label book the line reads: `run(label, fn)` around a
  synchronous section, `span(label, log)` around an async one; see
  telemetry.md §8.
- **proc-memory.js** — process-tree memory: `treeRssBytes` (pure, RSS summed
  over each root pid and its descendants) and `sample` (one `ps` call for all
  roots, empty Map on failure or win32). The idle question's `sample` dep.
- **host-memory-watch.js** — the advisory memory watch: `detect` (pure: samples
  in; per episode at most one early, one critical and one kill note out),
  `createMemoryReader` (async `sysctl` and `ps` on macOS; on Linux the memory
  group's files and `/proc`, no subprocess; null elsewhere) and
  `createHostMemoryWatch`, the five-minute timer that writes each note as one
  `memory` host note to the inbox, one OS notification and one log line.
  engine.js wires it for both hosts in `createHostMemory` and stops it in
  `shutdown`; the `memoryWatch` setting turns it off. It takes no action on any
  process or seat. Constants and calibration: docs/notes/host-memory-watch.md.
- **ctl-admin-notes.js** — `createCtlAdminNotes`: one inbox note for the operator
  per admin `deploy` or `upgrade` run (`scripts/clodex-ctl-admin.js`) that left a
  node awaiting enrollment. `open` writes a row before the run; `pass` matches it
  to the run record by `hostRun`, checks the saved context again and ends the row
  with a note or a fixed log word. Its 30 s timer runs only while a row is open.
  engine.js builds and starts it for both hosts beside the memory watch, calls
  `pass` when the boot sweep of `runRestoreForWorkspace` exits and stops it in
  `shutdown`. `_handleExecIntent` in session-manager.js calls `open` before the
  spawn of the admin script, then `launcherEnded` or `spawnFailed`. The note is
  an `enrollment` host note plus one OS notification. Limits:
  docs/notes/ctl-admin-notes.md.
- **stream-seat.js** — the electron-free child-process owner behind a stream
  seat (`io: 'stream'`, `claude -p` over stream-json): spawns detached in its
  own process group, splits stdout into JSON lines with no length cap, writes
  one JSON line per `send`, and fires `onClose` only after both `exit` and the
  stdio `close`. `groupKill` / `isAlive` / `kernelStartTime` are its guarded
  signal, probe and `ps -o lstart=` helpers.
- **stream-fail-notice.js** — the count and the wording of the failed-turns
  notice of a stream seat (`STREAM_FAIL_NOTICE_AFTER`, `nextFailStreak`,
  `failClassOf` from the HTTP status alone, `failNoticeText`). Pure;
  session-manager.js `_noteStreamFail` holds the counts and delivers.
- **stream-codec-claude.js** — pure decode of the claude stream-json CONTROL
  records (`init`, `result`, `conversation_reset`, `compact_boundary`,
  `system/status`, `permission_denied`) and `encodeUser`. Content records are
  not decoded: the transcript file carries them.
- **stream-codec-codex.js** — `create(ctx)` returns a stateful codec for
  `codex app-server` JSON-RPC: the `open()` handshake (initialize, thread/start
  or thread/resume with the seat's posture), `decode` into the claude record
  kinds, approval requests declined through `send` under bypass and otherwise
  surfaced as `permission-request` cards answered by `encodePermission`,
  `encodeUser` (turn/start, text only), `encodeContext` (thread/compact/start, a fresh thread/start) and
  `encodeInterrupt` (turn/interrupt).
- **stream-codec-muse.js** — `create(ctx)` returns a stateful codec for
  `muse serve` JSON-RPC 2.0: UUIDv7 `commandId`s on every command, the `open()`
  handshake (initialize, session/start with the posture's approval mode, or
  session/resume), `decode` into the claude record kinds, approval
  notifications aborted through `send` under bypass and otherwise surfaced as
  `permission-request` cards answered by `encodePermission`, `encodeUser`
  (turn/start, text and image parts), `encodeContext` (session/compact, a fresh session/start) and
  `encodeInterrupt` (turn/interrupt).
- **stream-reap.js** — the reap-before-resume decision (`kill` / `recycled` /
  `dead` from liveness + a start-time match) and `reapBeforeResume`, which
  applies it (SIGTERM the group, wait, SIGKILL) before a stream seat resumes,
  so two processes never write one transcript.
- **exec-stop.js** — the pure half of `[agent:exec stop]`: the payload rule, the plain
  answer for a run that cannot be stopped, the eviction rule for run records, and
  `watchRunnerCancel`, which wraps the suite client so a stop learns whether the
  runner confirmed the cancel. The state machine of a run is in session-manager.js
  (`_handleExecIntent`).
- **session-discovery.js** — scans for adoptable external agent processes
  (opt-in startup discovery), excluding Clodex's own `livePids`; in
  SCANNED_MODULES.
- **session-meta.js** — `createSessionMeta({REGISTRY_DIR})`: cheap `fs.stat`
  last-activity timestamps + TTL-cached `gh pr view` PR status for the sidebar
  organizer (group/sort/filter). Electron-free; in SCANNED_MODULES.
- **meta-tiers.js** — the shared vocabulary for sidebar-meta refreshes: which
  keys belong to which cost tier, and how a refresh merges into what the
  renderer already holds. Pure leaf, required by BOTH `session-meta.js`
  (producer) and `renderer/renderer.js` (consumer) — it lives apart precisely
  because session-meta pulls in fs + child_process, which the renderer must not
  drag into the web bundle.
- **session-info.js** — `createSessionInfo({fs,readline,homedir,pathFor,…})`:
  the sidebar ⓘ panel's data layer, gathered on demand (`session:info`). Sums
  `wire-totals.json` across a name's whole `sessionIds` history for the
  monotonic per-agent total, and STREAMS the transcript for compact boundaries
  (70MB/157ms — a sync read is ~10x that and copies the file into memory).
  Never merges the cost scopes (`session-info.js` names them and says why they
  are not interchangeable). Electron-free; in SCANNED_MODULES.
- **seat-file-watch.js** — `watchSeatFiles`: one file watch per status file a
  Claude-hook seat's scripts write (`ctx`, `attn.jsonl`, `delivered.jsonl`),
  created empty first and re-armed on `rename`. `fs` injected; the kqueue facts
  behind its deferred re-read are in `docs/notes/seat-file-watch.md`.
- **jsonl-watcher.js** — polls the per-agent transcript symlink, extracts
  assistant turns, emits text/sessionId/activity.
- **cli-hooks.js** — generates the per-session hook scripts + settings for
  Claude and Codex (transcript symlink, ack/pending/ctxwarn drains).
  Generated bytes are test-pinned.
- **credential-sandbox.js** — `buildCredentialSandbox`, the Bash sandbox block
  and Read/Edit deny rules a template's `protectCredentials` adds to a Claude
  seat's settings.
- **argv-merge.js** — CLI argv assembly: prompt-channel merging +
  context-window math.
- **inject-queue.js** — serialized PTY injection with typing quiet-gate and
  park-at-fire divert.
- **review-gate.js** — `stripReviewGated`, a port of the Claude CLI's
  invisible-character review gate; InjectQueue applies it to Claude seats.
- **ipc-prompt.js** — `IPC_PROMPT`, the canonical all-enabled literal that is
  the sole source of truth for the agent-facing IPC protocol text, plus
  `buildIpcPrompt(intentsList)` which assembles the per-seat variant (gating
  grammar lines + the MEMORY section to a session's allowed intents via
  intent-catalog's `intentEnabled`; double byte-pinned back to the literal).
- **ipc-prompt-cache.js** — freezes a session's system prompt at spawn and
  delivers later changes as a DIFF, so shipping an `ipc-prompt.js` edit does
  not rewrite the system prompt underneath every `--resume`d conversation.
- **notice-queue.js** — per-session one-off advisories, drained into the next
  prompt by the UserPromptSubmit hook (`~/.clodex/notices/<name>/`). Carries
  what the frozen prompt cannot: AT-MOST-ONCE (claim by rename, consume on
  read), and **must not be merged with the prompt delta**, which is
  at-least-once.
  A resumed seat under a newer host gets the version notice; a resumed lead
  of the team whose root releases Clodex (`releasesClodex`) also gets a
  release-review notice naming the tag range release.sh launched the cloud
  review for, whose issue the lead triages (`releaseReviewNoticeFor`).
- **bash-live.js** — the in-flight half of the Console tab, and a different file
  class from the one below: a FOREGROUND Bash call's output file is unlinked at
  completion, which is exactly why `PostToolUse` cannot see it. A PreToolUse
  OBSERVER (emits nothing, so it cannot break a Bash call) records the call and
  its command; `fs.watch` detects the new file for free, and ownership is
  resolved by matching that command against `ps` argv and taking the matching
  process's fd 1, which IS the output file. Watches open only while a pane is
  reading. An unref'd sweep releases the seat `IDLE_REAP_MS` after its last read, and its liveness is keyed to the SEAT,
  not to the watch: a tab with no call in flight holds no watch, so a
  watch-keyed sweep stopped in the gap between two Bash calls and left the seat
  armed forever. The hook is gated on a `.watching` sentinel this module writes
  while reading and removes with the seat, so an unwatched seat skips the
  interpreter spawn entirely.
- **bash-console.js** — the reader behind the drawer's Console tab: normalizes the
  raw hook JSON into blocks and serves them bounded by a CURSOR — the last spool
  basename read (`console:read`). Bounded, not incremental: it re-serves the
  cursor's whole timestamp group, so suppressing the repeat is the tenant's job.
  The spool is a DIRECTORY of one file per record, claimed by atomic rename,
  because the CLI fires Bash hooks CONCURRENTLY
  and a shared append loses records silently (`docs/notes/cli-hooks.md` has the
  measurements). It owns the TWO-SHAPE problem —
  a succeeding Bash call fires `PostToolUse` with `tool_response`, a FAILING one
  fires `PostToolUseFailure` with no `tool_response` and the exit code inside a
  top-level `error` — so a reader built for only the first silently omits every
  failure. ANSI is stripped here, since the pane renders to HTML. It exports
  `RECORD_NAME_RE`, the spool's filename grammar, which `ipc-handlers.js` validates
  an incoming cursor against rather than restating.
  Measured CLI facts live in `docs/notes/bash-console.md`.
- **claude-env.js** — a Claude session's EFFECTIVE process environment, merging
  `process.env` with the settings layers the CLI loads (user < project < local),
  and classifying whether that env routes the CLI to a TEE-BLIND backend
  (Bedrock / Vertex) the wire tee cannot see.
- **voice-settings.js** — the per-seat voice flag, which lives in sessions.json
  (`entry.voice`, off|tap), with ephemeral (loop-minted) seats defaulting to
  off; every seat's own CLI recorder is disabled by its
  generated settings, so the hidden voice engine is the only recorder, and
  recording starts from the external tap or from space on an empty prompt.
- **voice-capability.js** — whether the Claude CLI on THIS machine could capture
  audio at all, behind the disabled state of both voice surfaces and the `voice`
  cap on peer hello. `darwin` records through the system; everywhere else SoX
  must be on `PATH`, and `linux` additionally needs an entry under `/dev/snd`, so
  a headless node says why the controls are dead instead of offering a mode
  nothing can listen through. Pure `fs` lookups with no spawn, memoized per
  process because the renderer polls it every fifteen seconds.
- **claude-config-lock.js** — `withClaudeConfigLock`, the Claude CLI's own
  `<file>.lock` mkdir lock around a `.claude.json` read-edit-write; used by
  `preseedClaudeOnboarding` and by the accounts mint and Re-sync.
- **accounts.js** — the registered-subscription registry (`~/.clodex/accounts.json`,
  0600) plus the mint recipe for `~/.clodex/accounts/<label>/`, the isolated
  `CLAUDE_CONFIG_DIR` a seat on that account spawns with. The `default` account is
  implicit — label `default`, configDir `~/.claude`, never stored, always first in
  `list()`. `labelResolver()` is what puts an `account` on every `session:list`
  row — the batch form of `labelFor(configDir)`, reading the registry once per
  list rather than once per row; `settingsModelResolver()` is its counterpart for
  the `model` column and for the move sweep, memoizing the `model` key of each
  config dir's `settings.json` so `effectiveModel(entry)` can answer for a seat
  that carries no `--model` flag. Deps injected (fs/path/os/clodexHome/claudeHome),
  so it unit-tests under plain node; no electron.
- **env-scopes.js** — merges the GUI-managed environment scopes over the base
  process env for a wrapper PTY, and is the single source for the canonical
  precedence. Pure fs/path, no electron.
- **node-secrets.js** — takes a headless node's own tokens out of its environment
  at start, from the plain variable or the file `<NAME>_FILE` names, and hands
  them out by name (`nodeSecret`, `withSeatLogin`). Pure fs, no electron.
- **url-credentials.js** — removes `user:pass@` from a proxy or peer url on its way
  to a page and puts the stored part back when that page saves it. Pure strings.
- **plugin-template-view.js** — the peek and diff of a plugin's template file
  without the proxy credential; `engine.js` `fetchFilePeek`/`fetchFileDiff` use it.
- **env-defaults.js** — reads `resources/env-defaults.json` (Clodex's shipped env
  vars for wrapped seats) and computes the seed plan stores.js applies into the
  GLOBAL scope. `planEnvSeed` is where "once per key ever" lives: a key on the
  file's `seeded` list is never written again, which is what makes an operator's
  deletion stick across launches. Pure, fs-read only, no electron.
- **env-file.js** — atomic 0600 `KEY=value` env-file primitives. The shape both
  the sandbox's `auth.env` and the host's `remote.env` use: values that reach a
  process env yet never enter a config store, log or IPC result. Multi-key by
  design — setting one key never disturbs another.
- **git-worktree.js** — stdlib-only git worktree ops (create/remove/repoInfo/
  defaultBranch) behind the New-Session worktree option, `[agent:spawn
  worktree:<branch>]`, and the delete flow's awaited `removeWorktree`.
  `execFile`, never a shell; in SCANNED_MODULES. Its ticket-seat consumers are
  under *Teams and tickets*.
- **suite-snapshot.js** — exact-tree transfer for the remote test runner.
  `snapshotTree` mints a commit of the working tree (HEAD, tracked changes,
  untracked non-ignored files) through a temporary object store and index, so
  the source repo gains no objects, refs or index writes; `buildPack` streams it
  minus the runner's `have` into a file under the snapshot's `tmpDir`, stopping git
  once the file would pass `maxBytes`; `ingestPack` indexes it into a per-`repoKey` bare
  mirror and answers `incomplete` when prerequisites are missing; `materialize`
  checks it out with the hand's HEAD and index and proves the tree hash with
  `treeHashOf`. Shells git through `git-worktree.js`'s `git` (`buildPack` spawns it
  with `git-safe.js`'s `safeGitArgsFor`); required by suite-client.js and
  suite-runner.js; in SCANNED_MODULES. The mirror side also keeps `refs/keep/*` (`keepRefs`),
  answers `have` (`mirrorHave`, `mirrorHolds`) and repacks (`gcMirror`).
- **resolve-fs.js** — `resolveFs(load)`: `original-fs` under Electron, `fs`
  under node, so a walk over a job tree or deps cache sees an `.asar` archive
  as a file. The fs of `suite-runner.js` and `suite-box.js`.
- **suite-box.js** — the container adapter for suite jobs, beside the
  native `userIsolation`/`noneIsolation`. `createDocker({spawn, timeoutMs})`
  wraps the Docker CLI as `call(args)`; `boxIsolation({image, work, stateDir,
  docker, kill, uid, gid})` returns the adapter (`probe`, `sweep`, `env`, `prepare`,
  `spawn`, `kill`, `attach`, `seal`, `reap`, `clear`). `runArgv` builds the
  `docker run -i --rm --init` line with the stdin dead-man wrapper and read-only
  deps mounts; `clear(label)` is the only cleanup primitive and throws when
  Docker cannot confirm an empty list. `suite-snapshot.js`
  `detachTree` repacks a job tree off its mirror's alternates. In
  SCANNED_MODULES.
- **workspace-delete.js** — the Delete Workspace… confirm copy and the kept-worktrees message, shared by
  `app-menus.js` and the `workspace:delete` handler, and the Window menu session-count suffix, shared by
  `app-menus.js` and the web menubar.
- **renderer/lib/theme-sync.js** — `themeSync`: what a web page reports to its node and applies from it
  at load.
- **suite-activity-view.js** — pure rows from the runner's `activity()` snapshot: `menuRows`
  (the Window menu Test Boxes section, desktop and browser) and `activityView` (the Test Box Activity dialog).
- **renderer/lib/web-seat-actions.js** — `openSeatTerminal` (select a seat, then open the bottom Terminal tab)
  and `openNodeFile` (a node-side path in the selected local seat's side panel).
- **renderer/lib/testjob-output.js** — the Test Box Activity output pane's pure half: `sanitizeOutput`, the capped
  `createOutputBuffer` and the polling `createOutputFollower`.
- **suite-runner.js** — runner-mode engine for remote suite jobs, plain methods
  served through `suite-dispatch.js` under `/api/suite/*` when remote-wiring builds it (`CLODEX_SUITE_RUNNER=1`). `createSuiteRunner({root, work, isolation,
  limits, spawn, now, log, timers, onActivity})` returns `info`, `activity`, `submit`, `putPack`,
  `commit`, `poll`, `output`, `shot`, `cancel`, plus `tick`/`start`/`close`. Job records
  and outputs (and a shots job's `shots/`) live under `<root>/suite-runner/jobs/<id>/` (never `run/`);
  mirrors, deps cache entries and job trees under `<work>`. `slots` jobs at once (default one), queue
  order post-merge → verify → hand, FIFO within a kind; a job not polled for
  the lease is cancelled; restart turns setup/running into `runner-restart`.
  Each job is rebuilt with `suite-snapshot.js`, gets its declared setup from a
  sealed deps cache, and runs `scripts/run-tests.js --reporter=dot` with an
  environment built from empty. Isolation is a strategy: `userIsolation`
  (through `docker/web/clodex-suite-exec` and sudo) or `noneIsolation`. Never
  decides pass or fail: returns exit, output and a ledger-shaped record. In
  SCANNED_MODULES.
- **suite-dispatch.js** — the runner's suite verb table, transport-free.
  `SUITE_VERBS` is an exact allowlist, one row per verb (method, path pattern,
  body kind and byte cap); `suiteRoute({method, path, headers})` matches a row
  and checks the job id and `Content-Range` before any body is read;
  `suiteDispatch(runner, {method, path, headers, body, bytes})` resolves the
  `{status, body}` the HTTP route sends, 404 for anything off the table.
  `remote.js` `_handleSuite` only reads the request and writes that answer. In
  SCANNED_MODULES.
- **suite-shots-store.js** — a shots job's image files: `collectShots({src, dest,
  limits})` copies the accepted top-level png/jpeg files of the job's `shots`
  dir into `<root>/suite-runner/jobs/<id>/shots/<index>` and returns the
  manifest `{state, files, dropped}`; `readShot` reads one chunk for the
  `shot` verb. In SCANNED_MODULES.
- **suite-client.js** — the lead's side of a remote suite job.
  `createSuiteClient({getPeerManager, ledgerFile, log, now, sleep, randomUUID,
  snapshot})` returns `reachable(peer)`, `run({peer, tree, kind, scope, …})`
  and `cancel(peer, jobId)`. `run` snapshots the tree, submits, uploads the pack
  in chunks (resuming from the runner's `have`), commits, long-polls and reads
  the output through `PeerConnection.suiteAsk` / `suitePut`, and returns
  `{res, unknown, record}`; it writes the `where:'remote'` start and end records
  of `logs/suite-runs.jsonl`. Built in engine.js; team-tickets.js decides what is routed to it. In
  SCANNED_MODULES.
- **suite-shots.js** — the source side of a hand run's returned screenshots.
  `confineShots(dir, roots)` keeps the destination inside the measured tree or
  the Clodex projects directory with no symlink ancestor; `fetchShots({shots,
  dir, read, roots})` reads each manifest row in chunks, checks name, caps,
  bytes and sha256, and publishes without overwrite; `shotsLine` is the digest
  clause. Called by suite-client.js `createChannelHost`, which takes `seatWorkRoot`
  only to word a refusal: the host writes no picture below that root. In SCANNED_MODULES.
- **ticket-files.js** — how the ticket loop writes its own ticket files and reads
  a seat's. `createTicketFiles({fs, path, ensureDir, log})` gives `put` (temp file,
  then rename), `append`, `drop`, `list` and `hashFile` (by descriptor), and `holdsAny`
  (names only, up to the first); each one
  refuses a folder chain with a symbolic link in it, with a reason key.
  `readText` reads one of the loop's own files the same way, a refused one as absent.
  `seatWorkRoot` is the one reader of the `seatFolderSplit` switch: the loop, the
  seat environment and the tickets-viewer plugin all ask it. `writeAside` and
  `openAppend` are the bare primitives, which tickets-store.js uses for the board.
  Called by session-manager.js, team-tickets.js, remote-wiring.js and tickets-store.js. In SCANNED_MODULES.
- **suite-desk.js** — the lead's in-memory queue of suite calls for runners
  that dial in (docs/peering.md §2e). `createSuiteDesk({now, timers, notify,
  limits, presenceMs})` returns `conn(origin)` (`suiteAsk` / `suitePut`, the
  `PeerConnection` shape), `claim`, `blob`, `reply`, `attached`, `origins`,
  `retained` and `close`. Built in engine.js, injected into remote.js as
  `suiteDesk` through remote-wiring.js. In SCANNED_MODULES.
- **suite-claimer.js** — the runner's side of the pull wire (docs/peering.md
  §3). `createSuiteClaimer({claim, blob, reply, execute, grant, ready, log,
  now, session, concurrency})` returns `ring()`, `stop()`, `status()` and `session`: a
  ring claims calls (serialised, coalesced), runs them concurrently with a
  bound that a cancel bypasses, skips a call past its deadline, refuses a
  submit while `grant().admit` is false and cancels the jobs it submitted when
  `grant().serve` turns false. Built per `PeerConnection` by peer-wiring.js
  `suiteClaimerFor`, which injects `runGrant` and `suiteDispatch` over
  remote-wiring's `getSuiteEngine`. In SCANNED_MODULES.
- **box-args.js** — pure validation of the test runner owner's extra `docker run`
  options (`boxArgsRefusal`, `boxArgRefusal`, `boxArgsLabelRefusal`), their
  fingerprint (`boxArgsFingerprint`, `boxCustom`) and the `{ fingerprint, label }`
  stamp that is all other machines see (`cleanCustom`, `customField`,
  `customName`). Read by stores.js, ipc-handlers.js, remote-wiring.js,
  suite-box.js, suite-runner.js, suite-client.js, box-offer.js and team-tickets.js.
- **box-offer.js** — pure validation of the `boxOffer` ui-setting (a
  offer to host test boxes for named peers, scope `discovery` or `run`): `sanitizeBoxOffer`
  (whole record or null), `offerFromEnv` (`CLODEX_BOX_OFFER`), `scheduleOpen`,
  `offerEntry` / `wireEntry` (the announce entry, unfiltered / per peer),
  `sanitizeWireOffers` and `warnStoredOffer`. Read by stores.js, remote.js,
  remote-wiring.js and engine.js. In SCANNED_MODULES.
- **offer-directory.js** — the in-memory offers directory
  (`createOfferDirectory`: rows keyed by provenance and source in a `Map`, an
  opaque route handle each, `OFFER_TTL_MS` swept on read, injectable clock),
  `createRuntimeProbe` (bounded, cached `docker` calls behind an injected
  `run` for platforms and `info` for the runtime's CPUs and memory) and
  `hostFacts`. Built in engine.js; served by remote.js through
  remote-wiring's `offerCallbacks`. In SCANNED_MODULES.
- **git-safe.js** — `safeGitArgs` prefixes app-process git calls in a seat cwd
  with `-c` overrides for core.fsmonitor, core.hooksPath (/dev/null by
  default), diff.external, core.sshCommand (`ssh` by default) and core.pager,
  plus `--no-ext-diff --no-textconv` on diff/show/log; `safeGitArgsFor` also
  blanks the `filter.<name>.*` drivers and disables the `hook.<name>` hooks (git
  2.54+) defined outside the system and global
  config (repo, worktree, includes; the lookup is skipped for the command
  forms in `DRIVER_FREE_OPTIONS`) and takes core.hooksPath and
  core.sshCommand from the last system- or global-scope value for that cwd
  (`includeIf` files included), via `operatorGitConfigFor`. Copied byte-for-byte into
  `plugins/workbench/` and `plugins/git-branches/` (plugins cannot require
  core); `test/git-safe.test.js` pins the copies and the sites.
- **transcript-readers.js** — one transcript reader per platform (Claude,
  Codex, Muse Code): `readerFor(id)` → `{ expand, classify }`, `sniffReader(obj)`
  for the per-record consumers. The watcher and transcript.js both consume its
  classification instead of sniffing the JSONL shapes inline. Pure leaf (no
  `require`, no I/O, like clodex-paths.js); NOT in the leak-scanner lists.
- **transcript.js** — JSONL transcript → markdown/messages rendering over the
  readers above; re-exports `isTurnEndEntry` (whether one entry ENDS the
  main-line turn, read off the model's own `stop_reason` (Claude) or
  `task_complete` (Codex)) for its existing consumers. The renderer activity
  seam cannot answer that — it reports `state === 'idle'`, true on every
  inter-tool flush. `exportMarkdown` streams the Markdown export to a temporary
  file renamed over the destination on success; `tailMessages` serves the
  remote transcript from the newest `FETCH_TAIL_BYTES`, `seq` being each
  message's byte offset in the file (or in the concatenated files of a sleeper).
- **transcript-read.js** — bounded transcript reads shared by transcript.js and
  transcript-spike.js: `readAt`, `recordsIn` (newline-split records over a byte
  range, a record over `RECORD_CAP_BYTES` skipped and reported), `openSnapshot`.
- **speakable.js** — an agent's reply → the text worth reading aloud, or ''.
  Strips fences, tables, intent bodies, paths and URLs, and bounds the
  utterance. Pure string → string.
- **speaker.js** — owns the single `say` child and the voice catalog behind the
  spoken-reply setting. `execFile` with the text as an argv element, never a
  shell string: model text reaches this call. One utterance at a time; stopped
  on session kill, window close and quit.
- **statusline.js** — statusline script generation + proxy-base resolution.
- **ctx-reminder.js** — context-pressure reminders on the session's own tail.
- **attention.js** — which sessions are asking for the operator's attention.
- **day-clock.js** — `dayClock(ts, now)`: `HH:MM` for a stored event, with the
  date when it is from another local day.
- **quota-groups.js** — which quota readings belong to one subscription
  (`groupLabelsByOrg`, by org id), and the `wire-quota` payload with the org and
  workspace ids taken out (`pageQuotaPayload`).
- **account-chooser.js** — `chooseAccount`: which login of a pool a ticket seat would
  get from the weekly meters (pure), and `familyOf`, a model id's family word.
- **account-shadow.js** — the shadow mode of that choice: the `accountAuto` setting's
  cleaning, one decision per ticket seat, its record `account-shadow.jsonl` in the
  Clodex home, and the counts Preferences shows. It changes no login.
- **open-requests.js** — the operator's open-requests list: open permission
  dialogs (from `manager.listSeatAttention()`) plus unread shout notes, with a
  coverage sentence naming what the list cannot see. One assembly that the
  desktop drawer, the web tab and the phone all read, so the count agrees.

### Intents and messaging

- **intent-scanner.js** — `[agent:…]` intent matching on assistant text
  (ANSI/decorator stripping, the `\[agent:…]` escape).
- **body-preview.js** — one-line preview of a stored intent body, for the four
  readouts that show one (remind list, memory list, the memory digest index,
  shout). Picks the first NON-EMPTY line: a greedy body written on the
  lines following its intent line is stored with a leading newline, so
  `split('\n')[0]` renders intact data as blank.
- **intent-registry.js** — the single verb table three consumers read (the
  scanner's parse chain, intent extraction in session-manager, and the
  handler's routing switch). Do not reintroduce a parallel verb list in any
  of them.
- **intent-segments.js** — `scanIntentLines`: the greedy body loop split out
  of `_extractIntents`, returning prose / intent / near-miss / end segments
  over a turn's lines. Shared by session-manager and transcript-records.
- **intent-socket.js** — the per-seat subagent channel: credential mint, seat
  env, the unix-socket server (auth, 64KB cap, 8 connections, timeout) and the
  request handler (one intent, subagent filter, captured reply). Wired by
  session-manager `_startIntentSocket`; see docs/messaging.md §7b.
- **subq.js** — the parent → subagent queue run by `run/<seat>/subq.sh`: drains
  `subq/<agent_id>/` (one file per note, claimed by rename into
  `subq/<agent_id>.draining.<pid>/`)
  with a `[parent <nonce>]` or `[dm <nonce> from …]` header per note, maps Agent names to ids (and back, `nameOfSubagent`, for the caller label), and
  parks a note left at TaskStop/SubagentStop; resolves an `agent-<id8>` target
  by a unique id tail, reads names through `readNameFile` (non-blocking open,
  fstat check), and carries dm replies to a subagent as `[dm <nonce> from …]` notes;
  see docs/messaging.md §7b.
- **intent-glyphs.js** — the glyph vocabulary: `glyphFor`, `headOf` (glyph,
  label, target, chips for a card head), `REPLY_GLYPHS` for runtime replies,
  and the plugin-glyph check `registerIntent` applies. Main-side, no deps.
  See docs/explorations/intent-cards.md §1.
- **intent-catalog.js** — the single source of truth for the GATEABLE intent
  set: which verbs a session may be allowed or denied, in IPC-prompt order.
  Three consumers across two processes read it (the fire-time gate in
  `_handleIntent`, the renderer checklist, and `buildIpcPrompt`).
- **scratch-clone.js** — the `[agent:probe]` clone (alias `[agent:scratch begin] <brief>`),
  grafted onto SessionManager like team-tickets.js: forks a muted clone seat
  from the parent's record, routes its `scratch end` summary to the parent, and
  retires it quietly (docs/messaging.md, "Clone path").
- **exec-seat-wrap.js** — `seatWrapFor`: for an exec def with `runsSeatCode`
  called by a sandboxed seat, turns the seat's `buildCredentialSandbox` result
  into a `sandbox-exec` argv prefix plus the env names to unset, handed to the
  child as `CLODEX_SEAT_WRAP` and applied by the launcher to the code the seat
  supplies (docs/exec-tools.md).
- **exec-schema.js** — the payload validator for `[agent:exec <cmd>] {json}`.
  Deliberately tiny (type/required/maxLength/enum + `array` items/bounds + the
  `filename` token guard + a raw-body size cap) so it stays auditable; a full
  ajv would not be.
- **mcp-plan.js** — the pure MCP-library leaf: the server-name grammar
  (`MCP_NAME_RE`), `validateMcpEntry` and its literal-secret lint, `${NAME}`
  resolution against a seat's merged env (`resolveMcpEntry`, fail closed),
  the Claude server set and applied digest (`claudeMcpServers`), the Codex
  `-c` pairs (`codexMcpArgs`, `tomlString`), the Muse sse rule
  (`museExpressible`), the always-strict argv plan (`mcpArgvPlan`), the leak set (`mcpLeaks`) and the
  Claude-config discovery behind the migration notice (`discoverMcpSources`,
  `normaliseDiscovered`). The store is `mcpLibrary` in stores.js
  (`~/.clodex/library/mcp/<name>.json`); docs/notes/mcp-plan.md has the facts.
- **seat-images.js** — `validateSeatImages`, the one image rule set for a seat
  message (≤5, png/jpeg/gif/webp, base64, 5 MB decoded each), shared by the
  desktop `seat:send` IPC and the phone `POST /api/sessions/:name/dm` route. Pure
  leaf, no I/O, like clodex-paths.js.
- **seat-files.js** — `validateSeatFiles` and `safeFileStem`, the file rule set
  for `seat:file-upload` (≤5, any type, base64, non-empty, 10 MB decoded each;
  names sanitised to `[A-Za-z0-9._-]`, ≤64). Pure leaf, no I/O.
- **seat-message-names.js** — `isSeatMessageFileName` and `seatMsgFileName`, the
  one list of names a seat's messages dir may hold (`msg-`, `img-`, `file-`),
  shared by the spill writer, seat import and the spawn-time dir check. Pure
  leaf, no I/O.
- **agent-transport.js** — per-agent registry (`run/<name>/agent.json`) +
  Unix-socket (`run/<name>/agent.sock`) transport; discovery iterates
  `run/*/agent.json`.
- **pending-store.js** / **peer-outbox.js** — durable delivery parking
  (local layer-3 / federation outbox).
- **relay-protocol.js** — the bytes-on-the-wire commitments for hub-relay DM
  federation: the relay ENVELOPE and the `POST /api/peer/roster` payload.
  Dependency-free pure functions, so the main-process router and the wire layer
  (`remote.js` / `peer-client.js`) agree by construction. Prose:
  [messaging.md](messaging.md) §4.
- **memory-store.js** — agent memory units (list/remember/recall/pin).
- **remind-schedule.js** — the pure parse/timing leaf for `[agent:remind …]`:
  a spec string → a normalized schedule, and the next fire time against an
  injected `now`.
- **remind-scheduler.js** — the durable-schedule ENGINE that ties that math to
  the `reminders` store and drives delivery. The only piece with timers; clock
  and timer primitives are injected. A reminder the operator adds from the
  Reminders panel is stored with `by: 'operator'`, fires whether or not the seat
  holds the remind intent, arrives as `[<id> <spec>, set by your operator] <text>`,
  and only the panel can cancel it (`[agent:remind cancel]` bounces). A ticket
  watch the loop arms for the lead is stored with `by: 'ticket-loop'`, arrives as
  `[<id> <spec>, set by the ticket loop] <text>`, and the lead may cancel it.
- **verdict-nudge.js** — the pure predicate behind the prose-verdict nudge: a
  reviewer seat's flushed turn reads as a verdict but carries no
  `[agent:review-done]`, so the loop tells it once to re-emit through the
  intent. Dependency-free, so `_scanJsonlText`'s tail stays a one-line call.
- **ticket-claim-nudge.js** — the pure step function behind the ticket-claim
  nudge: an empty-bodied `[agent:task add|reject|respec]` nags at once; turn
  prose (outside intent bodies and fences) claiming a ticket was filed,
  rejected, respec'd or cancelled nags at turn end only if no filing verb ran
  anywhere in that turn; a sentence recounting a past filing (a retrospective
  marker, FOLLOWUPS, or filed/dispatched next to a ticket id) is skipped.
- **wire-intents.js** — intent helpers shared with the wire layer.

### Teams and tickets

The ticket cluster is six modules and a mixin, and the split is by lifetime,
not by size:

- **tickets-store.js** — the PROJECT ticket registry
  (`projects/<leaf>-<hash8>/tickets.json`, moved off the team in t301). Owns the
  record shape and the pure projections over it: `nextTicketId`, `ticketTitle`,
  `extractTaskDir`, `extractMustFix`, `countMustFix`, `ticketStarted`,
  `ticketInFlight`, `branchSlug`. Tickets FORMALIZE lead→member work as tracked
  envelopes; they do not replace lifecycle-by-dm. `onSave(fn)` is the board's
  one change hook: listeners run after a successful write, each in a try, so a
  throwing listener never fails the save.
- **ticket-events.js** — the change source over that hook. `createTicketEvents`
  subscribes to the engine's store, counts each ticket's events per root and
  hands every newly appended event, shaped with the ticket's `state`,
  `assignee`, `title` and team, to `on(fn)` listeners. The first save seen for
  a root seeds the counts and emits only events dated after start; a ticket
  that leaves the board drops its count.
- **tickets-migrate.js** — the one-time migration of each TEAM's board into the
  PROJECT board it is rooted at. Modelled on `legacy-sweep.js`: pure leaf whose
  entry point `runTicketsMigration` is called from `engine.js` inside a catch-and-log so a failure
  degrades to a log line. COPY then mark — the source file is left in place. It
  reruns on every launch (the marker dates the initial copy, it does not gate),
  so a pass that changes nothing writes nothing: the board is saved only when
  that pass added or re-synced a record.
- **ticket-review-scope.js** — the reviewer's scope, built from the ticket
  record, git, and a caller-resolved `taskDir`/`taskDirRule` — no lead prose
  (`buildReviewScope`, `VERDICT_GRAMMAR`). Zero lead prose is the whole point:
  the measured defect it closes is every verdict costing two round trips through
  a lead whose own verification had already happened. There is deliberately NO
  fallback to `ticket.taskDir`: that field is the raw spec string and the
  reviewer's cwd is the repo, which carries a stale `tasks/` whose names collide
  with the artifact dir's — restoring the fallback sends a reviewer into a real
  but wrong tree, silently, and does it precisely when resolution was REFUSED.
- **stall-evidence.js** — the evidence a stall alarm carries, so a lead can tell
  a seat that is WRITING from a seat that is WEDGED without probing by hand. The
  failure it prevents is measured: a watchdog fired "hand quiet 30m", the lead
  checked the worktree was dirty with real work and dismissed it — the seat had
  been SIGKILLed and the dirt was its corpse.
- **team-cost.js** — cost attribution: the per-ticket records (`COST.json`,
  `REVIEW-COST.jsonl`) and the per-team ledger rolled up from
  `~/.clodex/teams/<team>/cost.jsonl`. A leaf: no git, no electron, no file read —
  the ledger reader takes an injected `readFile`, and callers pass every other
  input already read. Its only file-system call is `lstat`, in `resolveTaskDir`.
- **team-tickets.js** — the teams/tickets half of the SessionManager class:
  board verbs, seat shaping/spawn, spec delivery, review/verdict/auto-merge, the
  ticket loop + suite, watchdog/stall sweep, team role editing, retire. It
  returns METHODS, not an API: `createSessionManager` grafts them onto
  `SessionManager.prototype`, so they run with `this` = the manager and ticket
  state stays on the instance. **A file split, NOT a decoupling** — every
  cross-boundary call is still `this.<name>()`, so the coupling graph is
  unchanged and `free-identifier-leaks.test.js` structurally cannot see the
  seam (it scans module-scope names; a prototype lookup is not one).
  `ticket-mixin-surface.test.js` is what guards it, and its `this.*` inventory
  is the starting spec if the boundary is ever made real.
  The stall sweep has three rungs: one early message to an idle ticket seat
  (`_maybeEarlyWake`, `earlyWakeMs`, 5 min), the automated wake at the stall window
  (`_wakeStalledSeat`, `watchdogMs`, 30 min) and the lead's alarm. The early rung
  keeps its own stamp (`earlyWake`) and its own liveness samples, so the other two
  run as if it did not exist, and a refusal there reaches nobody.
- **team-manifest.js** — the team roster and its membership predicate.
  `createTeam` and `addRole` also give each role the team's OWN copy of its stock
  template at `templates/<role>.json` and repoint the role's `template` at
  `<role>`, so a team edits its own file rather than the library's, which is
  re-seeded on boot; `docs/notes/team-manifest.md` carries the ordering and unwind
  constraints that copy runs under.
  Team membership is a REPO, not a path: `cwdInProject`
  accepts a worktree of the root as a member, so seats in sibling worktrees stay
  on the roster and stay ticket-addressable. It reads the worktree's `.git` FILE
  rather than shelling out to git — `resolveTeam` runs on every roster render and
  ticket resolution, and a subprocess there would make membership a latency
  problem.
- **team-delete-text.js** — the Delete Team… dialog copy, shared by the desktop menu and the web page.
  `seatFolderApart` on the check adds what stays in the seat work folder.
- **team-delete.js** — the in-use check and the gated delete behind `Delete Team…`.
  One body, two callers: the Teams menu reaches it through `getTeams()` (the main
  process has no IPC to itself) and the renderer through `team:delete`, which
  web-host serves from the same registration — built in main.js the channel would
  be absent from the web host's deps and throw there while working on the desktop.
  The gate is `_teamInUse` on the manager (live role seats, non-terminal tickets);
  a team whose manifest will not load skips it and is deletable, because that is
  the team an operator most wants gone.
- **team-box.js** — the team's test-box definition, `teams/<name>/box/Dockerfile`
  with `box.json` beside it: the form check (`validateBoxDefinition`), the
  definition hash, `rev` and a 20-deep history (`writeBox`, `clearBox`), and the
  Dockerfile `init` generates from the sandbox bootstrap. Pure fs; the
  `[agent:team box]` verb in team-tickets.js (`_handleTeamBox`) is its only caller.
- **team-preflight.js** — "does this team's manifest name anything that resolves
  to nothing?", as findings rather than as N scattered warns. One resolver, and
  every surface (roles popover, Create Team…, the spawn/dispatch replies) is a
  caller relaying the same findings on its own channel. Pure leaf over injected
  probes — no fs, its requires being `plugin-prompt-refs` and `cli-adapters` — which is what makes
  the whole findings table assertable with no library installed. What it resolves
  per role: the role's `prompt`, its template, that template's `systemPromptFile`
  and `appendPromptFiles` stems, and every exec def the template grants (plus the
  `${TEAM_ROOT}` paths inside those defs). A template stem that is a
  plugin-namespaced ref by `splitPluginPromptRef` — the runner's own rule — is the
  plugin's to resolve and is checked at neither site. Absence of a finding for a role is
  resolution FROM THE LIBRARY; the one resolution that carries a finding is a
  prompt, template or exec def served by the team's own directory, noted because
  the shadowing is the fact. A team's prompt copy that names `.clodex/projects`
  also warns, only while `seatFolderApart` (engine.js) is true. A role whose template has
  a protect list and runs the Claude CLI gets one `sandbox` note, the verdict of
  `sandbox-measurement.js`. Not a hot path (it stats files and parses template/exec JSON), so it
  belongs to a popover open or a team create, never to `resolveTeam`.
- **sandbox-measurement.js** — compares the shipped `resources/sandbox-measurement.json` with this host's platform, architecture and `claude` executable (streamed sha256, kept in memory), for the team check (docs/sessions.md, "What was measured").
- **team-prompt-dir.js** — the one place that knows a team directory carries
  `prompts/system`, `prompts/append`, `templates/` and `exec/` beside its
  `team.json`, on both the read and the write side.
  READ: `teamPromptFile({fs,path}, team, kind, stem)` and
  `teamJsonFile`/`readTeamJson` for kinds `templates` and `exec` — the path (or
  the parsed object) when the file is readable, else null; never throws, never
  lists a directory. These take the RESOLVED team object and key off `team.dir`.
  WRITE: `teamTemplateSave`/`teamTemplateRemove`/`teamPromptSave`/
  `teamPromptRemove`, each returning `{ok, file}` or `{ok:false, error}` rather
  than throwing. These take the team NAME plus `{fs, path, teamsDir, listTeams}`
  and refuse a name `listTeams()` does not carry, so an unknown team is a
  refusal and never an mkdir. Both `templates:saveTeam`/`removeTeam` +
  `prompts:saveTeam`/`removeTeam`
  (ipc-handlers.js) and the four `[agent:team template-save|prompt-save|…]`
  verbs (team-tickets.js) go through them — one writer, so the drawer and the
  intent cannot drift into producing different bytes.
  Confinement is on the INPUT — a stem with a separator, a leading
  `..` or a `:` is refused before any join, because `team.dir` comes off an
  agent-writable manifest and a post-hoc containment check would have to be
  re-derived correctly at every call site. Deps injected except durability:
  `ensureDir` + `atomicWriteFileSync` are required directly, for the reason
  team-manifest.js states — a caller must not be able to vary whether a write
  is durable. Not in the leak scanner's lists, like `clodex-paths.js`.
- **team-staging.js** — `stagingSite` / `stagingCheckout` /
  `retireStagingCheckout`: where a staging ticket merges (the root when it has
  the staging branch checked out, else a loop-kept worktree of that branch,
  leaf `stagingLeaf(branch)`), created on first use and removed on `off` or a
  change of branch only when clean and at the branch tip. Takes `gitWorktree`
  as an argument.
- **team-gather.js** — `planGather(team, sources)` / `applyGather(plan, io)` /
  `formatGatherReport(result, {dry})` / `usesByRole(items, roleKeys)` (the plan
  folded per role into `{kind, stem, via, where}` rows, `where` being
  team/library/plugin/missing — what the roles popover badges each piece with.
  The walk emits one item per kind+stem for the whole team, so a stem a second
  role also names is recorded as an `also` entry on the first role's item and
  fanned back out here — without that, a role sharing a template has no rows at
  all;
  duplicated byte-identically into `renderer/lib/team-roles.js`, which cannot
  require this module across the browser-bundle boundary): the walk that finds every LIBRARY piece a
  manifest references and the copy that makes the team own them, under the same
  stems, so the team-first rule above picks them up with nothing rewritten. Pure
  leaf — no `fs`, no `path` joins onto anything but `team.dir`; the probes
  (`readLibrary`/`teamHas`/`readTemplateForWalk`/`libraryPath`) and the writer
  (`io.write`, the `ensureDir` + `atomicWriteFileSync` pair team-manifest.js
  uses) are bound in engine.js's `gatherTeam`. Copy-only by construction: a stem
  the team already has is `kept`, never overwritten, and confinement is the same
  `badStem` team-prompt-dir.js refuses on, imported rather than restated so a
  ref the resolver would not read cannot be a ref this writes. Three entry
  points, one plan: `[agent:team gather [dry]]`, `team:gather`, the roles
  popover's Gather button.
- **team-template-derive.js** — `resolveModelId(type, v)` / `deriveModelTemplate(base,
  roleName, modelId)`, behind `[agent:team role-add|role-set <role> model:<id>]`:
  the copy of a role's seat template carrying that `--model`, so a lead changes a
  hand's model without hand-writing template JSON. Pure leaf — no `fs`, no
  `path`; team-tickets.js reads the base (own copy first, then the library, the
  same precedence `_templateShape` uses) and hands the result to
  `teamTemplateSave`, so this module never learns where a template lives.
  `resolveModelId` is an ALLOWLIST — four aliases, else an
  `[a-zA-Z0-9][a-zA-Z0-9.-]{0,63}` id with at most one trailing lowercase `[…]`
  suffix — because the value reaches a spawn's argv, so the brackets are legal
  ONLY in that trailing position and a stem containing one is still refused. The
  suffix is lowercase-only because `argv-merge.js` matches `/\[1m\]$/` case-
  sensitively, so an accepted `[1M]` would keep a 200k denominator. All four
  aliases resolve to `[1m]` ids, and the alias is the only way to reach one:
  a bracketed id typed into the kv is unreachable, since the intent's family
  regex stops at the first `]` and delivers a truncated `claude-opus-5[1m` the
  allowlist then refuses — which is why the aliases exist.
  Derivation drops every prior `--model <x>` pair and `--model=<x>`
  token before prepending the new one, so re-deriving from the role's own copy
  cannot accumulate a second pair, and it never mutates `base`. It also strips
  the LISTING decoration (`id`, `shadowedBy`, `plugin`, `pluginName`) the library
  fallback carries: that base is a `templates.list()` row, not the file, and
  persisting `plugin` into the team's own copy files it under the plugin in the
  drawers while a stale `shadowedBy` labels it shadowed by an unrelated team.
  The file is not inside the mutator's transaction, so the caller makes the write
  UNDOABLE rather than trying to predict the throw: it captures the target's prior
  bytes, and if `addRole`/`setRole` throws it rewrites them (or unlinks a file that
  did not exist) before the error reply. Enumerating refusals cannot work here —
  a bad `dispatch:` or `cwd:` riding the same intent is raised inside the mutator,
  and on a role that already owns its derived template that would leave it running
  a model the lead was told it had not been given.
- **team-root-expand.js** — the `${TEAM_ROOT}` token for a TEMPLATE's `cwd`,
  read by the spawn intent (team-tickets.js) and the New Session dialog's
  template dropdown (renderer.js). Pure leaf. An unresolved root REFUSES rather
  than expanding to empty — a seat booted in the wrong project reports success,
  so a missing spawn is the cheaper failure. The exec registry keeps its own
  substitution (session-manager.js `expandVars`): it spans three tokens over
  argv and cwd against a live session, and merging the two token sets would
  couple the spawn path to the exec path's vocabulary.
- **prompt-rails.js** — rail classification for library system prompts: the
  prompt library mixes a full replace-class system prompt with an APPEND delta
  that composes onto the append rail, and the team join path must not confuse
  them. Pure leaf — the caller supplies `{ name, body }` rows.

Branch per ticket: a role with `dispatch: "worktree"` in team.json gets a branch, a
worktree and a fresh seat per ticket. `dispatch: "spawn"` is the same one-shot
seat WITHOUT the branch and tree — it works in the shared checkout, so it is
the mode a team whose root is not a git repo can use; `_ticketDispatchMode` is
the single resolver both read, and it fails closed to `standing` on anything
else. BOTH dispatch paths mint — `_taskAdd` and `_taskAssign` (releasing a
parked ticket), each via `_spawnTicketSeat`; minting in only one silently opts
the role out on the other. The ticket is re-pinned from the ROLE to that seat
name, which is what keeps the seat one-shot — `_ticketAssigneeSeat` resolves a
role to the first live seat holding it, so a role-pinned ticket would route the
next one into the previous ticket's checkout. Everything below is the worktree
mode's; a spawn ticket has no `worktree` key at all, and a dispatch to a spawn
role CLEARS one it inherited (a worktree ticket reassigned to a spawn role) so
the tree-reading paths — `WORK IN:`, the verify/review loop gate, the accept
teardown — cannot disagree with the mode.
A ticket that already HAS a tree never mints a second one: the seat name derives
from the ticket id, so `_mintTicketSeat` returns `taken` with that name.
`_taskAssign` splits three readings of taken, on LIVENESS not on the record —
the ticket's own live seat means re-send the spec to it (un-pinning would hand
this ticket's tree to another ticket's hand); a record with no live seat
(archive, natural exit, non-ephemeral retire) is a dead end that stays pinned and
names its recovery, since respawning would bypass `nameConflict` and split the
name across two rows; only a fully released name respawns onto the tree, which
`_existingTicketTree` re-verifies against `git worktree list` before reuse. The
check that matters there is `prunable`: a tree deleted outside git keeps its
admin entry and is listed like a live one, so path+branch alone would hand the
seat a `WORK IN:` path with nothing at the end of it (`locked` is excluded too —
an operator's explicit hands-off). `createWorktree` prunes first for the other
half of the same fact: the stale entry otherwise makes git refuse the branch
forever. `_ticketTreeHolder` is the occupancy gate git used to provide by
refusing one branch two checkouts: moving a ticket to a DIFFERENT worktree role
keeps the tree while changing the derived name, so reuse would otherwise spawn a
second seat into a checkout the first is still editing. That gate keys off the
TICKET's tree, not the destination's role — a plain role, a name-addressed seat,
lead and reviewer all receive the ticket's `WORK IN:` line just the same — and it
runs with the taken-but-not-live refusal ABOVE the reassign notice and above every
field `_taskAssign` writes: below them a refusal has already told the holder its
ticket moved, cleared `parked`, and pushed `lastActivityAt` past the watchdog's
one nudge, while replying that nothing changed. A spawn also MOVES the record's
worktree pointer off any other record naming that path (canonically — a record
written elsewhere can reach the same tree through a symlinked prefix):
`session:kill` reads the tree off whatever record it deletes, so two records
naming one path means deleting either force-removes a live seat's checkout. That
scan is NOT gated on reuse — deleting a tree's directory by hand makes
`createWorktree` prune and recompute the identical default path, so a FRESH tree
lands where an archived seat's record still points. A reused tree is never
rolled back on a failed spawn (it holds the previous seat's commits) and the
ticket is not un-pinned there either — a role-assigned ticket carrying a live
`WORK IN:` pointer replays into every seat filling that role. The same holds when
`create()` succeeded and a later step threw: the tree is kept because a live seat
is in it, so the un-pin is skipped for that case too — as it is on the
`createWorktree`-failure exit, which is reached with the ticket still naming the
tree `_existingTicketTree` rejected — and that exit tests the ticket's tree
itself rather than `!reused && !live`, which coincides with it only on the paths
a CAUGHT throw takes today, and only while `clearTicketTree()` runs on exactly
that path. Both failure replies branch on the predicate rather than asserting the
un-pin: it is skipped in more states than the un-pin used to be. A live seat's
record must NAME its tree or `_ticketTreeHolder` cannot see the occupancy and
`session:kill` orphans the checkout, so the claim runs straight after `create()`
and again in the catch — `create()` can seat the session and then throw. Both go
through one `claimTree()`: the write and the move-off-other-records scan are ONE
operation, and splitting them is worse than either half — writing this seat's
pointer alone on the reuse path leaves two records naming one tree, which is the
collision the scan exists to close.
`resolveSeatShape` takes the template's `systemPromptFile` when the template
names one and the role's `prompt` otherwise — except that, on both arms
(`_teamRolePromptStem`), a team-owned role prompt outranks a seeded or implied
template — and a role prompt that did not ride as the system prompt is appended
after the team block by `_teamBlockFor` (session-manager.js), so nothing is
dropped.
A worktree-dispatch seat's cwd IS its tree (`seatCwdInTree` re-roots a role area
onto it), which is why team membership is by repo and not by path. The path is
stored on the TICKET (`ticket.worktree`) so a replay can re-tell a respawned seat
where it is, and on the SEAT's record with a `main` naming the shared checkout —
`SessionManager.resumeCwdOf` falls back to it when the tree is gone, which is
what keeps a resume out of ENOENT now that the seat lives in a checkout the
accept teardown removes.

### Peering and remote

- **remote.js** — the remote/peer HTTP+SSE server (phone access + peering
  owner side).
- **remote-wiring.js** — RemoteServer construction/reconciliation
  (`syncRemoteServer`). Peer terminal sharing is ONE box-wide capability:
  `wtermCallbacks` returns nulls when it is off, so an ungranted box 501s and
  omits the cap from hello.
- **remote-token.js** — the operator's remote-wire token, GUI-managed and
  persisted in `<userData>/remote.env` (0600, single key), so the peer-wire gate
  survives restarts without an env var the operator has to remember.
  DELIBERATELY separate from the sandbox's `auth.env`. A non-empty
  `CLODEX_REMOTE_TOKEN` wins over the file, and while it is set Preferences is
  read-only: it shows the pin and `remote:setToken` refuses the edit.
- **service-ports.js** — `CLODEX_REMOTE_PORT` / `CLODEX_WIRESCOPE_PORT`, the env
  overrides for the two service ports, so a second instance on one box is fully
  env-configurable. Env wins over the persisted setting and is never written
  back; a garbage value falls back and warns. Pure leaf, applied once at
  `uiSettings.get()` in `stores.js`.
- **auth-token.js** — the single operator-token predicate shared by BOTH HTTP
  hosts (`web-host.js` and `remote.js`), so the two wires cannot drift on "does
  this request carry the configured secret". Pure leaf: a token string in, a
  `{ check, fromReq, configured }` triple out.
- **peer-client.js** — consuming side of the peering protocol (hello loop,
  SSE attach, reconnect).
- **peer-wiring.js** — PeerManager + TunnelManager reconciliation and
  persisted-attachment/control helpers.
- **tunnel-supervisor.js** — ONE supervised local port forward (`ssh -N -L` or
  a vendor CLI's own), under three consumer-decided parameters: retry, port
  stability, readiness. Both tunnel managers below are built on it.
- **peer-tunnel.js** — `TunnelManager`: reconciles the peer settings list into
  a set of supervised tunnels (supervision OF supervision lives here, not in
  the supervisor).
- **web-tunnel.js** — on-demand port forwards to a PEER'S WEB FRONTEND, so
  "look at that box's GUI" is a click. Same supervisor as `peer-tunnel.js` under
  different policy; the file says only what makes a web-view forward different,
  and each difference is a parameter rather than a fork.
- **peer-web-url.js** — the web-UI address of a peer Clodex reaches by plain
  URL: its own scheme and host, the port its hello advertises. The one producer
  for both halves of that open — main pops what it returns and the renderer's
  tip promises it — so the tooltip cannot name an address the click does not go
  to. Pure leaf, `null` on anything it cannot read rather than a guess.
- **web-socket-path.js** — the checks for serving the web page on a Unix socket
  file: which paths are allowed, the private 0700 folder made or checked before
  the listen, a stale socket removed only after a refused connect, and the
  socket's own mode after the listen. Pure of other modules.
- **peer-visibility.js** — a peer's "visible sessions" selection: either
  UNMATERIALIZED (no explicit array ⇒ every known session shows) or an explicit
  whitelist. Main applies the single-name add/remove math at call time
  (`peer:visibleAdd` / `peer:visibleRemove`) against the saved map and
  broadcasts `peer-visible`, so a window's stale copy never reverts another's.
- **peer-deploy.js** + **ssh-run.js** — deploy-wizard classification +
  one-shot ssh transport.
- **peer-input-queue.js** — PendingInput buffer behind type-to-take.
- **peer-import.js** — seeds Clodex PEERS from clodexctl's contexts file, the
  mirror of `cli/src/import.js`. Read-only on the CLI's file. IMPORT IS A COPY,
  NOT A LINK: an imported peer keeps no back-reference to its context.
- **peer-shell.js** — the decisions behind a terminal tab pointed at a PEER box:
  whether the serving side offers one, what crosses the wire as a seat, and what
  a refusal reads like on the consumer.

### Plugins

- **plugin-api.js** — the pure leaf both plugin-host halves share: constants,
  id rules, the kill switch, and the invoke error envelope, so the engine host,
  the renderer host, the loader and the tests agree by construction rather than
  by three copies of a string.
- **plugin-loader.js** — manifest discovery + validation
  (`validateManifest`, `isNewerVersion`). An unrecognized `scope` is REFUSED,
  never defaulted: `scopeOf` resolves anything unknown to `global`, so a typo on
  a plugin meant to be invisible would silently load it everywhere. Also owns
  installing a plugin from a source (`resolveSource`/`installFromSource`/
  `resolveUpdate`/`applyUpdate`/`removeSourcePlugin`, plus `libraryCatalog`,
  which decorates the library listing with what the plugins folder already
  holds; plugins/plugin-sources.md §9), built on the **plugin-source.js** leaf
  below. A manifest `requires` the host cannot meet (`hostFeatures`, wired
  from `seams.electronChild`) is SKIPPED at discovery, not refused: hidden
  from the dialog, the catalog and every seat.
- **plugin-source.js** — deps-injected leaf (fs/path/https/execFile/os) parsing a
  GitHub plugin-source spec and fetching/extracting its tarball, and listing the
  plugin folders of the library repo off one such tarball
  (`fetchLibraryCatalog`); see docs/notes/plugin-source.md for the
  tarball-naming and byte-cap specifics.
- **plugin-update-watch.js** — deps-injected factory (constructed in engine.js)
  answering "which installed library plugin has a newer version". TWO STAGES,
  and merging them is the bug it exists to avoid: `libraryCatalog`'s `upToDate`
  compares against the library REPO's head, so it is false for every installed
  plugin whenever any plugin in that repo moves — a candidate filter only.
  `resolveUpdate(id)` is the per-plugin confirmation, and only a confirmed
  change reaches `list()`. Detection and display only; nothing auto-updates.
  See docs/notes/plugin-update-watch.md for the cap and the failure behaviour.
- **plugin-prompt-refs.js** — the pure leaf resolving a `<plugin-id>:<stem>`
  prompt reference, and listing a plugin's templates. THROWS where the library
  path returns null: a namespaced stem the seat cannot reach means the template
  naming it was applied to the wrong seat, so a silent fallback would boot a seat
  missing the whole system prompt it was configured with.
- **plugin-host-engine.js** — the main-process host. No unqualified `list()`:
  `listAll()` is global, `listWorkspace(id)` is what per-window surfaces want,
  and `fsScope` refuses PEERS rather than foreign workspaces — so nothing
  downstream catches a global list handed to one window.

### Hints, memory and vectors

- **hint-arm.js** — automatic contextual hint arming: accumulate the draft as
  the operator types, pre-arm on a typing pause, re-arm on Enter. THE ARM MUST
  PRECEDE ENTER — a hint is `turn_start_only` + `once`, Enter reaches the CLI in
  ~0ms and a rank takes 190–320ms, so arming ON Enter always lands a turn late.
  On a proxy whose `/_identity` advertises `capabilities.hints.pop_at` (read
  from `ProxyPoller.hintsPopAtTurnEnd`'s cached probe, never fetched on Enter)
  the hint also carries `pop_at: "turn_end"`: it rides every main-line request
  of the turn it first lands in and pops when that turn ends. An older proxy,
  or a cold cache, gets the plain `once` object, which pops on the first 200.
  A `/clear` DELETEs it (`onContextReset` with the seat's ctx).
- **hint-retrieve.js** — the lexical retriever behind the injector: rank records
  against a draft and pick the ones worth spending tail budget on. The
  `retrieve(draft, {agent, limit}) -> [record]` interface is deliberately not
  memory-specific.
- **hint-embed.js** — semantic re-ranking over a local embedding model; its
  header carries the measured split (28 paraphrase queries against the curated
  `tags` ground truth) that justifies using it over the lexical pass alone.
- **vector-store.js** — an append-only vector store: fixed-width float32 rows in
  a binary blob plus a JSON sidecar mapping row → record. Not the JSON cache in
  `hint-embed.js`, which holds the whole map in memory and rewrites on flush —
  right for 184 curated units, wrong for a corpus that grows daily.
- **memory-load.js** — which memory units are LIVE in an agent's context right
  now, as a fold over transitions Clodex already observes (digest delivery,
  recall, /clear, compaction) — not an inference about what the model retained.
  The injector asks it before spending tail budget re-stating a loaded unit.
- **selection-hint.js** — the operator's drawer SELECTION as tail-hint TEXT, in
  two tiers that differ by intent, not size: a PEEK (selecting while reading) is
  a weak signal and rides one request; an explicit send is not.
- **selection-arm.js** — WHICH CHANNEL carries that text and when it comes off.
  Selecting (peek) goes to the wirescope tail, one-shot and short-TTL; the
  explicit gesture takes the durable channel. The two-gestures/two-channels
  split is the design. A register belongs to one seat incarnation, and a peek to
  the page or window that armed it.
- **voice-origin-arm.js** — marks a hands-free submit as voice-originated, so
  the reader treats a garbled word as a likely mis-transcription rather than a
  deliberate choice. Its own hint id, never hint-arm.js's: that register is
  fixed-id and self-clearing under the operator's typing, while the proxy
  registry is keyed by id and armHints merges, so distinct ids coexist. The
  renderer decides WHETHER (it watched the microphone); this owns the id, the
  text and the TTL. The recorder being LIT is not enough — t571's re-arm lights
  it at every turn end — so typing clears the evidence and an unmarked submit is
  the default.

### Sandbox and external tools

- **sandbox.js** — container-backed session placement, from the app's own
  version, an image override, or a git ref of the checkout (a box tracking
  `ref` builds from `<userData>/<subdir>/src`, a detached worktree refreshed on
  every Start). Electron-free and deps-injected so the unit suite drives it with
  spawn/docker mocked; `<userData>/<subdir>/compose.yaml` is regenerated from
  config on every Start and is never the source of truth. Delete keeps the row
  and replies with the reason when Docker cannot be reached or cannot remove the
  container, so Delete Team… on a sandboxed team stops there too.
- **sandbox-port-forwarder.js** — the TCP forwarder a box's `<box>-ports`
  gateway service runs: listens on each host port of `CLODEX_PORT_MAP` and pipes
  every connection to the box's in-box port, half-closes included. Runs from the
  same image as the box, so it ships in `/app` with the rest of the repo.
- **sandbox-seeds.js** — `seedSandboxSessions`: create a box's starting seats
  over its peer-wire API (`GET /api/sessions`, then one `POST` per missing
  name), so `[agent:team sandbox up]` can reply with a box that is already
  usable. A leaf so `team-tickets.js` never grows a fetch dependency.
- **tool-doctor.js** — external-tool presence detection: probe a list of tool
  specs via an INJECTED `whichBin`, return a presence report plus pure UI copy.
  The app warns or gates on this BEFORE a user spawns a session whose CLI is
  missing.
- **detect-cache.js** — a generic TTL + in-flight-dedupe cache around an async
  probe, lifted out of `sandbox.js` so `tool-doctor.js` can share it without a
  lean leaf pulling in compose generation, net and crypto.
- **box-files.js** — the desktop's side of a box's shared folder
  (`boxes/<id>/{data,dot}`), which the box can fill with links and special
  files. `writeBoxFile` refuses a link or non-directory in any path part below
  the box's own folder and lands through a temp file plus rename;
  `readBoxJson` / `readBoxTail` open with no-follow and non-block, require a
  regular file and cap the size (1 MB JSON, a bounded log tail), so a FIFO or a
  link to `/dev/zero` reads as absent instead of blocking the main process;
  `boxText` admits a box-supplied value into seat-bound text only as a number,
  an ISO date or a short `[A-Za-z0-9._+-]` token, else a `?` placeholder.
- **dm-store.js** — `createDmStore(deps)`, the per-host archive of direct
  messages: `<userData>/dm-store.sqlite` (mode 0600, `node:sqlite`), table `dm`
  plus the external-content FTS5 table `dm_fts` kept in step by triggers.
  `record` / `outcome` / `sweep` / `stats` / `search` / `get` / `teamTraffic` /
  `close` never throw; failures are
  counted and surface as `stats().gapSince`. engine.js builds it for both hosts
  and hands it to session-manager.js as `getDmStore`; the capture call sites are
  session-manager.js `_handleIntent` (dm case), `deliverAsOperator`,
  `_deliverClaimedDms`, and remote-wiring.js `deliverDm`. Capture rules,
  outcomes and retention: `docs/messaging.md` "Message store".
  `withDmEvents(store, emit)` wraps it so a stored row or a changed outcome
  sends its metadata (`meta(id)`, no body) to `messages:changed`.
- **dm-outcome.js** — `dmsOutcomeLabel`, the outcome wording shared by the
  seat reader in dm-store.js and the renderer's Messages view. Pure leaf.

### Telemetry

- **wirescope-proxy.js** — wirescope client + the ProxyPoller telemetry tick.
- **wirescope-supervisor.js** — wirescope process supervision.
- **wirescope-auto-clear.js** — the daily automatic clear of capture logs: an hourly tick (first at five minutes) that, when `wirescopeAutoClear` is on and the last success is 24 h old, prunes `receipts` older than `wirescopeBodyAge` and then, unless `wirescopeSessionAge` is `never`, whole sessions (`full`, `scope=sessions`) older than it through `ProxyClient.prune`, only on the supervisor's managed proxy whose `GET /_prune` `log_dir` matches `_dirs().logDir`, single flight, state in `<userData>/wirescope/auto-clear.json`.
- **wire-telemetry.js** — the pure telemetry projections over wire records.
- **subagent-ring.js** — the per-session ring of subagent turns: `createSubagentStore`
  (one store per session, hung off the Session), `noteSubagentTurn` on the wire
  tee's write side, `feedSince` behind `proxy:subagentFeed`. Owns all five bounds
  (`FEED_CAP`/`SUB_CAP`/`TEXT_CAP`/`TOOLS_CAP`/`THINKING_CAP`) rather than trusting callers — a
  feed lives as long as its session, so nothing upstream is positioned to
  remember. `seq` is monotonic per SESSION, not per feed, which is what lets one
  cursor order every subagent's turns and answer a single feed without gaps; the
  reply's `seq` is the store HEAD, so a quiet feed still advances. `key` is the
  `x-claude-code-agent-id` header verbatim (role-name fallback), byte-identical to
  wirescope's — the chip strip stays wirescope-driven and the feed is looked up BY
  the chip's key, so a divergence shows an empty feed instead of failing. Pure leaf
  (no I/O, no electron, like file-touch.js); NOT in the leak-scanner lists.
- **proxy-util.js** — proxy address/base helpers shared by the telemetry layers.

### Workbench drawer (main side)

- **drawer-pty.js** — the drawer's terminal tab, main side. A workbench terminal
  is a NEW OBJECT, not a session, and the distinction is the whole design: no
  entry in `sessions`, no `~/.clodex/run/<name>` registry file, no transcript.
- **drawer-avail.js** — which drawer tabs a given seat can be SERVED, and what a
  seat may type into one (`termAvailableFor`, `termBackendFor`,
  `vetTermCommand`, `TERM_EXEC_MAX`). A pure leaf rather than lines inside
  `term-tab.js`, which is DOM-bound.
- **term-marks.js** — OSC 133 semantic prompt marks: the parser, and the prose
  that describes a finished command back to the agent. A terminal is a screen,
  not a stream of results, which is why the marks exist at all.
- **term-read.js** — `[agent:term read]`'s tail/grep over a seat's terminal
  scrollback: ANSI and `\r` stripped, clamps, the 16 KB cap, the regex budget.
  Pure, so tests reach it without a pty.
- **term-host.js** — decides whether the program holding a terminal is hosting
  a shell an agent's command could be typed into (`ssh`, `su`, `sudo -i`,
  `docker exec -it`, a nested shell), from the C-mark command text alone. Narrow
  by design: a false negative refuses and costs one message, a false positive
  types into something that is not a shell.
- **term-shim.js** — the generated shell startup that emits those marks. THIS
  REACHES INTO THE OPERATOR'S SHELL STARTUP, the most intrusive thing Clodex
  does to a surface it does not own; its header is the constraint list.
  Template-literal bytes matter here for the same reason as `cli-hooks.js`.
- **ctl-service.js** — an in-process clodexctl REPL for the drawer's `ctl` tab.
  MAIN-PROCESS, and that is a security property, not a layering preference:
  `~/.clodex/cli/contexts.json` holds TOKENS, and a renderer-side client would
  pull them into the renderer.

### Persistence, paths and stores

- **stores.js** — `initStores(userDataPath, …)` builds every persistence store;
  the return object is the list. Paths derive inside the factory, post-whenReady
  by construction.
- **seat-config.js** — the per-seat XDG overlay for platforms whose adapter row
  says `account.bootstrap: 'xdg-overlay'` (Muse): `bootstrapSeatConfig` rebuilds
  `run/<name>/xdg` on every `create()` (every `~/.config` entry symlinked, a real
  `muse/` with `auth.json`/`trust.json`/`settings.json` copied 0600, the
  reviewer profile deep-merged into settings), plus `uuidv7`, `findMuseTranscript`
  (date-tree glob for `<sid>/session.jsonl`), `museRegistryFor(pid)` and
  `linkTranscript` (tmp+rename symlink). Pure leaf: `fs`/`path`/`os`/`crypto`
  arrive through a deps object, no top-level `require`; NOT in the leak-scanner
  lists, like `clodex-paths.js`. Measured facts in `docs/notes/seat-config.md`.
- **clodex-paths.js** — the per-agent runtime path grammar under the registry
  root (`~/.clodex`, or `CLODEX_HOME` when set — `defaultClodexHome()` here is
  the one fallback resolver `main.js`, `headless-main.js`, `sandbox.js` and
  `engine.js`'s `resolveRegistryDir` all share, so one setting moves the whole
  tree and no subsystem can split off; an injected `registryDir` still outranks
  it, and a `.app` launched from Finder inherits no shell env):
  `pathFor(root, name, kind)` / `runDirFor(root, name)` over the artifact kinds
  in `KINDS` (`clodex-paths.js`; count them with
  `node -e "console.log(Object.keys(require('./clodex-paths').KINDS).length)"`),
  the single source every mint site routes through, plus `projectDirFor` for the
  project board. Pure leaf (no I/O, like scope-util); NOT in the leak-scanner
  lists. Shared dirs (`messages/`, `pending/`, `agents/`, `skills/`, `fix/`, …)
  stay at the root and are outside the grammar — its header is the authority on
  which, because a dir is there precisely because it must OUTLIVE `run/<name>/`.
  `fixDirFor(root, host)` mints the `fix/` leaf a deploy-fix seat runs in.
- **legacy-sweep.js** — one-time, marker-gated (`run/.migrated`), name-driven
  migration of the OLD flat `{name}-*` artifacts into `run/<name>/`, plus a
  log-only orphan pass. `runLegacySweep` deletes only `{knownName}{knownSuffix}`
  (never filename-parsed, so shared `wire-shadow.jsonl` / `codex-session-hook.sh`
  can't be misattributed); `findOrphans` is pure.
- **seat-layout.js** — PER-KIND, marker-gated (`sessions/.migrated`, a
  `{"kinds":{…}}` record) move of a seat's shared dirs into the single home
  `sessions/<seat>/`, leaving a symlink at each old spelling (`ensureSeatLink`
  mints one at first use). A kind runs over all known names once and is then
  stamped, so a kind un-deferred later still migrates on a box that already
  launched; a bare-timestamp marker is read as L-A's five kinds. Pure leaf,
  `fs`/`log` injected; `run/` is deleted rather than moved and stays the REAL
  socket dir — `sessions/<seat>/run` links to it, not the reverse, because a
  sandbox mounts `run/` as the box's only socket-capable tmpfs — and
  `DEFERRED_KINDS` is empty — every reader over a shared parent
  is link-aware, and `pending` is not a seat kind at all.
- **seat-import.js** — the owner-side fs half of Move-to-peer: stages a shipped
  seat under `~/.clodex/import/<id>/` and installs it atomically (transcript,
  seat kinds, pending, loadlog, reminders), checking everything before it writes.
  Pure fs leaf, no HTTP — M-A2 owns the routes. See `docs/notes/seat-import.md`.
- **project-root.js** — the git-repository root for a cwd, for keying a PROJECT
  ticket board when no team owns that cwd. Pure leaf; `fs` injectable.
- **spill-grammar.js** — the `… filed at <abs>/spill/<agent>/<hex16>.md` receipt
  regex (`FILED_SRC`, `FILED_POINTER_RE`), a pure leaf with no `fs` so the
  renderer's intent marks and the tee's stub parser match ONE source;
  `intent-spill.js` re-exports it.
- **spill-stand-ins.js** — the runtime-note literals Clodex writes or once wrote in place of
  cut text (`SPILLED_BODY*`, the spill-cut `PLACEHOLDER` and its legacy form) and
  `STAND_INS`, a pure leaf with no `fs` so the wire cut and the transcript rows
  match ONE source; `intent-spill.js` re-exports the `SPILLED_BODY*` and `STAND_INS`.
- **handoff-journal.js** — keeps a team lead's compact, clear and reload handoff
  bodies, one JSON file each, newest 40, in `<root>/spill/<seat>/handoffs/`. Deps
  object factory (`fs`, `path`, `now`, `spillDirFor`); the one writer is
  `session-manager._handoffText`, the one reader `createTeamReads` (`brief`,
  `lastNote`) in `ticket-activity.js`, for the Assistant.
- **intent-spill.js** — the FORMAT of intent-body spill (`SPILL.md` and its
  conformance suite `test_spill.py` live in the upstream wirescope repo and are
  not vendored under `vendor/wirescope/`): constants, verb set,
  id/agent charsets, the content-addressed writer, the confined resolver, the
  receipt grammar (`RECEIPT_RE`, `receiptOf`, `resolveReceipt`) and the stub
  parser (`pointerOf`: the `… filed at <path>` line, plus the legacy
  `@spill:<id>` token), so the tee, the resolver and the injection half
  cannot drift. The listed verbs are task add/respec/reject/done, dm and shout —
  not context compact/clear/reload, whose body the triggering action discards,
  so nothing is saved by filing it; the transcript keeps the head line with
  `[<title> — ]<size> filed at <abs path>` in place of the body, `[agent:end]`
  after it, and a bare `<size> of prose filed at <abs path>` line for a spilled
  prose tail — the path links in the terminal, and recovery resolves the id
  from its basename. Every over-limit intent body is filed; on each request the cut
  renders the first two intent stubs after each compact whose file resolves as the original
  intent with its filed body, as examples (standing seats only; loop-minted seats get none; derived from the payload, no process
  state). The model never sees the pointer: `wire/spill-cut.js`
  rewrites every outgoing request so the turn reads as the intent the model
  emitted — the head line with its title, then
  `[agent:end]`, with no body — and removes the receipt and filler stand-ins earlier versions
  wrote. Nothing tells the model a cut happened: no receipt is enqueued for a
  spilled intent body, and the ordinary confirmation that follows (`ticket
  created`, the dm delivery) is the proof the action ran (Bogdan's ruling
  2026-09-23: telling the model its body was removed produced phantom dispatches
  that announced the next action instead of performing it). A model that copies
  either runtime note back as a body is bounced like a typed pointer
  (`spilledBodyOf`), on the wire path and the jsonl path alike. The intent tee reads the UNSPILLED upstream bytes, so the wire path
  dispatches the full body and never a pointer; a pointer body that does arrive
  on the wire path was typed by the model and is bounced (`fromWire`), never
  resolved. A non-wire scan (`_scanJsonlText`, sentinel recovery) expands the
  tee's stub — and a receipt line that an older transcript holds — back into
  the intent from the named file before the dedupe key is taken, so a
  tee-failure replay of a turn the wire already dispatched is rejected as a
  cross-path overlap rather than fired twice; the receipt path is confined to
  the sender's own spill dir — a copied or typed receipt fails confinement or
  the file check and bounces with the same note as a typed pointer. The filter also watches the
  RAW stream it is fed for a receipt-, filler-, runtime-note- or pointer-shaped line
  (`mimicKindOf`) outside any intent body it holds or passes through: upstream of
  its own rewrite, such a line is model-authored by construction, so it raises
  `spill-mimic` and the seat is told nothing was executed. A stub with a head is
  never emptied by the cut — its rendering stands in place — so only a message
  holding nothing but bare pointers or receipts can be dropped, and behind a
  `role:"system"` row that one is kept by the editor as a third-person placeholder
  instead, since `system → user` is a shape the API rejects.
  `id = sha256(body)[:16]`, path `<root>/spill/<agent>/<id>.md`,
  0700 dir / 0600 file, an existing file left alone. Pure leaf (`fs`, `path`,
  `crypto`, plus `path-confine` and `fs-util`). Every failure returns null or an
  `ok:false` reason and the caller forwards the original body — a truncated
  spec is worse than a spammy transcript. Callers: `wire/spill.js` (the line
  state machine and SSE rewriter that hold a listed verb's body and strip the
  block), `session-manager._handleIntent`, `_handoffText`, and engine's
  `resolveFilePath`. Notes: `docs/notes/intent-spill.md`, `docs/notes/wire-spill.md`.
  The three Settings switches `spillTickets`, `spillMessages` and `spillProse` (all on by default) are NOT copied onto a seat at
  spawn: every capable Claude seat registers `spill: {root, verbs}` on the wire
  and carries the grammar line, and `WireProxy`'s injected `spillEnabled()` gate
  is consulted ONCE PER REQUEST. So a flip reaches every running seat at its next
  turn without a restart, an in-flight response finishes under the decision it
  started with, and the baked prompt's bytes never move when a switch does.
  S-G2 extends the same tee one level up: on a turn Clodex INJECTED (the seat's
  `lastSubmitInjected`, read once per request through `registerAgent`'s
  `turnInjected`), the seat's trailing prose after its last intent — or a whole
  reply with no intent — is removed the same way under the same floor and
  writer, confirmed by a `[clodex] the N B of prose you wrote after your last intent
  were removed from your retained transcript to save context; they reached the
  operator's log and were filed at <path>.` note, while a typed turn
  is never touched. A turn whose submitted delivery is headed by the
  Assistant's marker (`[agent:from operator-assistant]`) is exempt too: its
  prose is never filed, though its intent bodies are.
- **path-confine.js** — one caller-supplied name, one path segment, POSITIVELY
  confined to a directory Clodex owns. Positive because a charset regex is not
  containment: `.` and `..` pass `/^[a-zA-Z0-9._-]{1,64}$/`. Pure leaf, no I/O.
- **fs-util.js** — filesystem primitives (ensureDir etc.).
- **store-json.js** — `createStoreJson({fs, log})`: the reader for the stores
  listed here (`readStoreJson(file, isShape)`,
  `quarantine`, `refuseUnreadable`). The rule: a file that exists but does not
  parse or fails its shape predicate is moved to a dated `.corrupt-` sibling and
  logged once; a file that cannot be opened (a permission error) is left in
  place, reads as `unreadable`, and every save to it is refused and logged once
  until it reads again; only a missing file is an empty store. Used by
  stores.js (sessions, workspaces, agent-defaults, ui-settings, reminders,
  notifications, env-scopes, skills-seen), accounts.js (`accounts.json`) and
  session-manager's `_wireTotalsPersist` (`wire-totals.json`). `createStateFile`
  puts the same reader and `atomicWriteFileSync` behind `read`/`save` for the
  Assistant's small JSON files (replies, holds, proposals, op-cursors,
  peer-snapshots, activity-marks, phone-rev, proc, state). Pinned by
  `test/store-damaged-files.test.js`.
- **file-touch.js** — recently-touched-file tracking. Pure leaf.
- **comment-census.js** — `countCommentLines(src)`, a tokenizer over strings,
  template literals (nested `${}` frames) and regex literals; a line counts if any
  part of a `//` or `/* */` token lands on it, and `eslint`/`@ts`/`prettier`
  directive lines are exempt. `codeOnly(src)` is the same pass returning the
  source with every comment, string, template and regex body blanked to spaces,
  line numbers preserved — what a source-shape scanner needs to grep for a call
  without matching prose that names it. Naive `//` counting is wrong for this repo —
  `cli-hooks.js` reads 170 naively and 102 tokenized, the gap being shell text
  inside the template literals that generate the hook scripts. Drives
  `test/comment-ratchet.test.js`, which fails a tracked non-test `.js` that gains
  comment lines against `git merge-base master HEAD` (a file absent at the base
  counts 0, so a new file's budget is zero). Pure leaf, no I/O; a new leaf rather
  than an extraction, so NOT in the leak-scanner lists.
- **file-edit.js** — the write-side policy for the file-peek Edit tab. The peek
  is the only read surface that takes a bare absolute path, because reading
  bytes into a modal is not an authority — writing them is, so the policy is
  here, pure, with fs injected.
- **file-peek.js** — the read side of the file peek: `peekFile(path, {offset,
  length})` reads a byte range clamped to `PEEK_MAX_BYTES`, pulls the cut back
  to a UTF-8 boundary at both ends (`utf8CutAt`, `utf8ForwardFrom`), sniffs
  the file's first 8 KB for a NUL whatever the range, and answers
  `{ok:false, code}` with `not-found`, `not-a-file` (stat: dir, device — a
  symlinked file is followed, as the desktop viewer always did) or `unreadable`.
  An image (magic bytes, `imageMediaType`) adds `image: <media type>` and
  returns the whole file as base64 `content`, ignoring `offset`/`length`.
  Pure leaf over node fs; `engine.js` `fetchFilePeek` is the seam that calls it.
  The remote query arm (`remote-wiring.js` `confineRemotePath`) is where a
  symlink is refused and where confinement decides before existence.
- **filed-ring.js** — the per-seat ring of files a seat's transcript points at
  (`session.filedRing`): spilled intent bodies, handoffs, message spills. Newest
  first, deduped by path, capped at 50, `list()` drops entries whose file is
  gone (it records a message spill's transcript-literal `messages/<seat>/` path; `list()`,
  the remote peek and the resolver fall back to `durableMessageCopyOf`); seeded
  on `create()` from the spill and messages dirs. `head` is clipped
  to 120 UTF-8 bytes on a character boundary. Pure leaf, no coordinator names.
- **file-resolve.js** — turn a path as it was DISPLAYED into a path that exists.
  Every path a user clicks was written for a human (relative to the repo, to the
  file it appears in, or shortened to fit a terminal); resolving it against the
  MAIN PROCESS's cwd is the bug this closes. A swept `<root>/messages/<seat>/msg-*.txt`
  falls back to its durable copy (`durableMessageCopyOf`). Pure leaf, fs injected.

### Shared pure leaves

- **catalogs.js** — static shared constants (CLAUDE_TOOLS, THEME_KEYS,
  AGENT_NAME_RE, DEFAULT_WORKSPACE_ID, …).
- **clodent-tools.js** — `createClodentTools`: asks the installed clodent for
  its built-in tools (`clodent --list-tools`), cached per binary path, mtime and
  size; falls back to `CLODENT_TOOLS` with a logged reason.
- **doc-parse.js** — the Help window's markdown reader: `parseDoc(text)` →
  `{ blocks, headings, title }`, plus `slugify` (GitHub's rule, so the corpus's
  own `#anchor` links resolve), `plainText`, `sectionSlice`, `buildSearchIndex`
  and `search`. Pure — no DOM, no fs, no requires. It covers exactly the markdown
  subset the shipped docs were measured to use and treats everything else as
  literal text, which is what lets Help ship with no markdown dependency.
- **help-corpus.js** — the Help window's corpus reader: `loadHelpCorpus(root)` →
  `{ list, get, section, search, index }` over the pages named in
  `docs/help.json`, titles taken from each page's single H1 through `doc-parse`.
  fs + path + `doc-parse.js` only, no Electron; pages are read and parsed once
  per `root` and cached in the returned object, so two roots are two corpora. A
  name outside the manifest returns null and reads no file. In the leak-scanner
  root list beside `doc-parse.js`, the other half of the Help pair.
- **scope-util.js** — skill/agent visibility: `visibleTo` / `autoEnabledFor` /
  `unionEnabled` / `reconcilePartialSelection` — the `workspace:`/`sessions:`
  frontmatter scope predicate + spawn-union + scoped-checklist save semantics.
- **agents-util.js**, **skills-util.js** — the agent and skill library layers.
- **skill-delivery.js** — `createSkillDelivery(deps)`: how a seat's selected
  skills REACH it, one adapter per CLI. `deliver(provider, name, records)` →
  `{ args, instructions }` or null; `cleanup(provider, name)` reaps the seat
  dir; `providers()` lists the CLIs with an adapter. Claude = the
  `--plugin-dir` scaffold; codex = SKILL.md files under the seat dir plus a
  `# Clodex skills` catalog appended to the instructions, because Codex has no
  per-process skill root (docs/notes/skill-delivery.md). Every path it writes
  and every builder it uses arrives injected, so the app's most destructive
  `rmSync` can be aimed at a temp root by a test. A third CLI is one entry.
- **skills-off.js** — the deferred skill-denial vocabulary. A stored
  `disabledSkills` may hold DIRECTIVES beside plain names: `"*"` ("every skill
  this box knows at spawn") and `"!name"` (an exemption from that sweep). Neither
  can be resolved when it is written — skill names differ per box and the CLI
  announces some only once a seat has run — so `expandSkillsOff(disabledSkills,
  { known, injectSkills })` resolves them at spawn against the catalog
  `createSessionManager`'s `knownSkillNames` dep supplies (engine unions
  CLAUDE_SKILLS, `skillsSeen`, and the effective overrides), returning the sorted
  union minus the directives, minus the exemptions, and minus the seat's injected
  skills under either spelling (bare or `clodex-skills:<name>`). A list with no
  directive comes back untouched. `deferredSkillDeny(keep)` builds the shape
  (`DEFAULT_SKILL_DENY_FLOOR` is one), `skillOffSetFor(names, list)` is what every
  checklist renders from, and `isSkillDenyDirective` is what keeps a directive out
  of a name list. The persisted entry keeps the directives raw, so a restart
  re-expands against a catalog that has grown since. `skillDenyForPeer` is the
  wire guard: a create routed to a BOX gets `[]` rather than a directive list,
  because a peer older than this vocabulary reads `!x` as a skill name and would
  deny its whole roster.
- **muse-skills.js** — the platform-listed skill roster and its off-block, for
  adapters whose row carries a `skills` field (Muse): `parseSkillsList` reads
  `<cmd> skills list --json` into `{id, scope, path, activation}` rows,
  `resolveOffSkills` applies a template's `disabledSkills` (explicit names match
  the id or the SKILL.md directory name; `*` sweeps every listed skill minus
  `!keep` and injected names), `activationBlock` keys the off entries by path
  URI under their scope table (`project` never emitted), and
  `activationSettings` nests that under the adapter's `activation.key` for
  `bootstrapSeatConfig`'s `settingsMerge`. `createSkillLister` owns the spawn
  and a per-(platform, configDir) cache for the process lifetime; `execFileSync`
  and the scratch dir arrive injected, so the catalog IPC and the spawn arm are
  both assertable against a fake CLI.
- **skill-roster.js** — `classifySkillRoster`: splits a transcript's
  `skill_listing` attachments into the session's roster (`isInitial: true`,
  last one wins) and the DIRECTORY-SCOPED sets (`isInitial: false`, keyed by
  source dir) that load only under their own directory. Engine keeps the
  realpath; `readSkillRoster` streams the transcript into the classifier record
  by record. The opposite direction from skills-util,
  which writes clodex's own library OUT to a plugin scaffold.
- **external-link.js** — the scheme filter for "open this URL in the user's
  browser", shared by BOTH hosts (main's window-open/will-navigate guards and
  the renderer's WebLinksAddon). True ONLY for http/https — the sole schemes
  handed to `shell.openExternal`.
- **log-mask.js** — `maskSecrets(text)`, the credential mask both hosts' `writeLog`
  applies to every ops-log message before it reaches `clodex.log`, and that
  `remote.js` re-applies per line on the `/api/node/logs` read. Pure leaf (no
  I/O, like clodex-paths.js); NOT in the leak-scanner lists.
  `docs/notes/log-mask.md` carries the rule order and why it is load-bearing.
- **library-menu-shape.js** — `categoryMenu(categories, { empty, foldAt })`:
  the layout every Library submenu uses. Takes `[{ label, rows }]` in source
  order (Library, then one per team, then one per plugin bundle) and returns
  either today's flat shape — library rows inline, each further category behind
  a separator + disabled header — or, past `FOLD_AT` rows counted over rows
  alone, one `{ label, submenu }` per category including Library. app-menus.js
  requires it; renderer/web/menubar.js carries a hand copy (`categoryRows`,
  the bar's `{sep}`/`{head}` vocabulary) because the web bundle cannot require a
  root module, and test/library-menu-shape.test.js measures both against one
  table.
- **system-senders.js** — the one list of system sender names: `SYSTEM_SENDER_GLYPHS`
  (renderer transcript glyphs via `renderer/lib/sender-class.js`) and `SYSTEM_SENDERS`
  (session-manager's no-reply-trailer set = the glyph names plus `clodex`, `user`).
- **sidebar-width.js** — the clamp/reset decision for the resizable sidebar.
  Pure leaf shared by both hosts: `stores.js` clamps on read AND write through
  it, and the renderer clamps every drag frame and the pre-paint localStorage
  mirror through the same fn.

## CLI infra assets

- **cli/deploy/** — the packaged infra catalog: one reviewable deployment
  asset per `clodexctl deploy` flavor (`clodex-fargate.yaml` for the AWS
  Fargate CloudFormation stack, `helm/clodex/` for the Kubernetes chart,
  `clodex-deploy.sh` for the ssh/SSM installer). Shipped in the `clodexctl`
  npm package and resolved `__dirname`-relative by the deploy verbs. Full
  catalog + review posture: `cli/deploy/README.md`. The container image build
  (`docker/web/Dockerfile`) is separate — it produces the image these assets
  run, not a deploy asset itself.

## Renderer

### Coordinator

- **renderer/renderer.js** — the regions that share
  coordinating state: sessions Map + activeSession, terminal management
  (createTerminal/switchSession/removeSession/remeasureReadonlyPeer), the
  sidebar render loop + session context menus, PTY data routing, the
  new-session dialog, proxy/ctx telemetry state + `renderProxyBar`,
  `popoverApi` (the local-vs-peer data seam), the peers-SETUP dialog
  (connection config; reads the core peerStatuses Map),
  preferences/edit-args dialogs, the Manage Plugins dialog (library +
  install-from-source), keyboard shortcuts, restore IIFE, and the island init
  sites.

### Islands

Own state + DOM, `init*(deps)`:

- **drawer-host.js** — the bottom drawer as a TAB HOST: owns collapsed state,
  the tab strip, badges, the `#main` layout contract and pane swapping; tenants
  register with `{id, label, available, mount, onShow, onHide, onResize}` and get
  a `notify(level)` back. Tab ids are frozen: `log`, `activity`, `console`,
  `ctl`, `term`.
  Collapsed/expanded and the active tab are remembered PER SEAT and restored
  when that seat becomes active again (a seat never visited boots collapsed);
  `tall` stays per window.
  Its header comment carries the numbered rules a tenant author must not
  re-derive.
- **ipc-log.js** — the `log` tenant: rows + export only.
- **activity-tab.js** — the `activity` tenant, and the seam between the two owners:
  the CHIPS are wirescope's, off the free 5s `session-proxy` payload, and the FEED
  is ours, ONE `proxy:subagentFeed` read of subagent-ring.js for the SELECTED
  subagent only. A feed with no chip is not shown — one roster. Polling starts in
  `onShow` and stops in `onHide` with no idempotence of its own (the host
  guarantees alternating edges), so a hidden or collapsed tab costs nothing.
- **ctl-tab.js** — the `ctl` tenant: a clodexctl REPL against one warm context
  held in the MAIN process (`ctl-service.js`). The renderer sends a command
  string and receives a rendered block; it never sees a token, a contexts file
  or a transport, and it must not grow a client of its own.
- **console-tab.js** — the `console` tenant: one block per Bash tool call for the
  ACTIVE SEAT, with the full command and its real output. Per-seat like the
  terminal tab, and `availableFor` narrows it to `claude` seats — the data comes
  from a hook only `setupClaudeHook` registers. It PULLS and only while visible,
  so a console nobody is watching costs no IPC. TWO lanes on one timer:
  `console:read` serves the settled blocks (`bash-console.js`), `console:live`
  the in-flight preview (`bash-live.js`). `PostToolUse` fires at completion and
  stays the system of record — a live row is REPLACED by its settled block, and
  because the CLI unlinks the file it tails, the preview may miss the final
  chunk. That is only safe because it is not what gets kept. The pair sits on its
  own `enableConsole` seam rather than the drawer-services gate, and the web host
  grants it, so the tab works from the browser too — a read of a seat's own
  records, which a client that can already open a shell on the box could see
  anyway.
- **term-tab.js** — the `term` tenant: a REAL PTY in the workbench, not a
  command runner. `vim`, `less` and interactive prompts must work, which is why
  it is an xterm bound to a shell rather than a block list like the ctl tab. It
  is NOT a session, and nothing here should make it look like one.
- **term-search.js**, **banners.js**, **themes.js**, **library-drawers.js**
  (prompts/agents/skills drawers).
- **intent-highlight.js** — marks the emitted `[agent:…]` TOKEN in a terminal
  and ticks its row in the scrollbar lane (one decoration does both: span-scoped
  on screen, line-granular in the ruler). RECONCILES against the buffer per pass
  rather than appending: decorations are push-based, and the CLI repaints its
  live tail. Skips the pass while the ALTERNATE buffer is active (it reads
  empty, so a pass there would dispose every real mark), and re-reads
  `marker.line` instead of trusting a stored index, which scrollback trim
  shifts. Maps the token's string offset to a buffer COLUMN by walking cell
  widths — a wide char is two cells and one index, so `indexOf` as a column
  misplaces the span. Disposed BEFORE its terminal.
- **inbox-drawer.js** — operator inbox for `[agent:shout]` notes +
  the sidebar-footer unread badge; no core state, but takes `openFilePeek`
  and `showToast` by injection so a link in a note lands in the same side
  pane and toasts the same miss a path click in the terminal does.
- **dock.js** — the right dock `#dock` beside `#terminal-container` inside
  `#work-row`: its panes, the drag handle with a 150 ms apply throttle (the
  terminal refits through the existing `ResizeObserver` →
  `refitActiveTerminal`, never on its own), `sidePaneWidth` persistence, and
  the under-700px hide and toast (a sheet on web). No pane holding an xterm
  may be added: the closed dock is `display: none`.
- **side-pane.js** — the Files pane, the dock's first pane: per-seat tab sets
  (memory-only) and the agent-edit refresh rules fed by `noteFiles` (the
  `onSessionFiles` push) and by an mtime revalidation whenever a tab becomes
  visible. Every `openFilePeek` caller lands here.
- **file-tab.js** — one file tab's DOM: the Diff / File / Edit views, the
  save button and the agent-changed banner. The git diff is still rendered
  through `renderDiffHtml` into `innerHTML`; the file view is built with DOM
  nodes. A remote or web viewer gets Save… and Open instead of the editor
  Open: `side-pane.js` fetches the whole file in raw chunks
  (`lib/file-fetch.js`, 64 MB cap) and hands it to `file:saveBytes` /
  `file:openBytes` (a Blob download / tab on web).
- **splitter.js** — `attachSplitter`, the one pointer-capture drag behind the
  dock width handle and the Files/Tickets `#dock-split`: moves coalesce to one
  rAF with an optional throttle, one `commit` on release, `reset` on
  double-click.
- **lib/split.js** — the pure size math `splitter.js` and its callers share:
  `clampPx`, `sizeFromPointer`, `clampFraction`. Tested by `test/split.test.js`.
- **lib/side-pane-tabs.js** — the pure tab reducer behind `side-pane.js`
  (preview / permanent / dedupe, the 12-tab LRU cap, the agent-edit matrix),
  plus `peekEditable` (the truncation guard) and `saveArgs` (the save always
  sends the mtime of the read the buffer came from). Tested by
  `test/side-pane-tabs.test.js`.
- **voice-control.js** — the voice-mode state machine (off · tap),
  reading the seat's mode over `getVoiceMode` and writing it over
  `setVoiceMode`, which routes through the manager's `voiceMode` into the
  seat's persistence record, so a target or focused session is required.
  `createVoiceCore` owns all of it — state, the pending
  affordance and the poll — and publishes snapshots; `popovers/voice-popover.js` (the session bar's 🎤 button)
  is the surface over it and owns only its own painting. Keeping the core
  DOM-free is what lets `test/voice-core.test.js` pin it with no jsdom.
- **live-split-view.js** + **lib/live-split.js** — the transcript
  pane (t1122 spike, `transcriptPane` setting). The pure half
  finds the composer anchor on the visible screen and applies the hysteresis; the
  view translates and clips the unresized xterm into a bottom strip under a
  `<div>` pane. See docs/explorations/split-proof.md.
- **lib/menu-rows.js** — pure reader for a CLI's own slash-command menu (t1212
  measurement): `readMenuRows(rows, cells, platform)`
  finds the composer, collects the menu rows above it (Codex) or below it
  (Claude Code, Muse) and returns `{ rows: [{ name, description, selected,
  matchSpans }], anchor }` or null. `name` is the painted label, not the
  command: it can carry an alias (`/usage (cost)`) or a clipped source tag.
  `cells` is one array of attribute runs
  `{ x, n, fg?, bg?, bold?, dim?, inverse? }` per screen row, as
  scripts/explore/capture-menu.js reads them from `@xterm/headless`. See
  docs/notes/renderer-lib-menu-rows.md.
- **lib/status-rows.js** — pure `readStatusRows(rows, at, platform)`: the
  rows Claude Code, Codex and Muse Code draw below their input, read from the
  screen text at `measureSplit`'s `at`, to `{ mode: { key, label, cycles },
  tasks, warnings }` or null (unreadable). See
  docs/notes/renderer-lib-status-rows.md.
- **lib/menu-cells.js** — pure `rowCells(line, cols)` and `colour(cell, fg)`:
  one xterm buffer line to the attribute runs `readMenuRows` takes. Shared by
  scripts/explore/capture-menu.js and live-split-view.js.
- **lib/working-row.js** — pure `spinnerText(rows, top, platform)` (t1227):
  the CLI's own spinner line among the rows above the split anchor, with its
  elapsed stripped, or null. live-split-view feeds it to the transcript pane's
  working row while a turn runs. Shapes in docs/notes/renderer-lib-working-row.md.
- **lib/seat-view.js** — the per-seat view (Conversation · Internals · Terminal)
  on a renderer session entry: the initial view from `transcriptPane` +
  `transcriptPaneMode`, the bar and ⌘⇧T toggles, and the Prefs select's
  mapping back onto those two keys. Nothing here writes settings.
- **lib/menu-mirror.js** — pure per-seat state machine for the pty composer's
  slash menu (t1214): ON while the draft is a bare `/command`, `draft(text)` and
  `key(e)` return the pty writes that keep the CLI's input equal to the draft;
  live-split-view reads the CLI's menu with `readMenuRows` while it is ON and
  renders it as the seat slash list. See docs/notes/renderer-lib-menu-mirror.md.
- **lib/paint-delta.js** — pure helpers for Codex and Muse pty seats (t1224):
  `createPaintDelta` returns the rows newly painted above the input strip
  between two screens, `blockText` turns a settled run of them into one
  `command-output` record's text, `mergeByTs` interleaves those records with
  the transcript file's. The paint scrape only captures tagged slash-command
  output; the conversation surface is file-sourced for every platform. See
  docs/notes/renderer-lib-paint-delta.md.
- **lib/ansi-html.js** — pure SGR converter for the transcript pane: `ansiRuns`
  turns a local command's stdout into `{ text, style }` runs and strips every
  other escape sequence; the view builds the spans with `textContent`.
- **transcript-spike.js** — the main-side reader behind `transcript:pull`:
  reads the last `TAIL_BYTES` of `run/<name>/transcript.jsonl` on a first pull,
  then only the bytes appended since, after `fs.watch` fires, and returns
  `{ ok, rev, records, source }` built by `transcript-records.js` over that
  bounded window; `source` = `hash(realpath):epoch`. A failure is
  `{ ok:false, reason }`, `unreadable` also carrying the error `code`.
- **transcript-records.js** — pure, electron-free record builder:
  `recordsOf(text)` turns transcript JSONL into typed records (prompt, inbound,
  reply, notification, thinking, assistant, tool paired with its result summary,
  command, command-output, notice, boundary, turn-end), capped at 400 on a turn boundary.
  An assistant record holding an intent line also carries `segments` from
  `segmentsOf`, each intent's card head computed here, main-side.
  `HOOK_CONTEXT_RE` matches a complete clodent hook element.
  See docs/explorations/pane-app-view.md §1 and intent-cards.md §4.
- **transcript-internal.js** — `isInternalRow(rec)`, the one predicate for which
  transcript records Clodex injected (non-operator inbound, reply, notice,
  notification), and `TURN_KINDS`. Dependency-free so the renderer and the web bundle can require it;
  re-exported by transcript-records.js.
- **transcript-rows.js** — DOM builders per record kind and the keyed reconcile
  behind the transcript pane: turn blocks keyed by their first record, rows keyed
  by record id and replaced only when their summary changes. No innerHTML.
  Paints intent segments as cards in an `.intent-stack` and a runtime reply as
  a verb-glyph row, attached (`↳`) when it directly follows its card.
  A dm or sub body is never inline on the head; every card head ends with the
  record time (inert cards excepted).
- **lib/voice-submit.js** — the DOM-free trigger-phrase matcher (`findSubmit`,
  `shouldFire`) and the recorder-indicator predicates (`recordingObserved`,
  `processingObserved`) the composer and pty voice paths share; pinned by
  `test/voice-submit.test.js`.
- **lib/sidebar-filter-fold.js** — the sidebar Find bar's fold: which filter
  criteria a folded header names, and the class toggle that folds it. The
  summary lists only what DIFFERS from the defaults, in control order, so a
  folded bar that says nothing is a bar filtering nothing — the whole point is
  that a filtered list can never look like a short one. Labels come in from the
  caller rather than being restated here, since the `<select>` options in
  index.html are the one place those strings live. The class goes on the bar AND
  on the header: the bar's is what hides the body, the header's is what rotates
  the caret through the shared `.session-group-header.collapsed` rule. Lifted
  out of renderer.js, which has no harness, so `test/sidebar-filter-fold.test.js`
  can reach both halves.
- **voice-engine.js** — the stream seat's recorder: one hidden `claude` pty
  per box (session-manager `ensureVoiceEngine`), never in `sessions`, so it is
  absent from `list()`, `[agent:who]` and every roster; its wire registration
  carries `voiceSink`, so wire/proxy.js answers each request locally through
  **wire/voice-sink.js** and nothing reaches a model. `voice:record` writes the
  recorder key into it for a stream seat; `planRecord` maps a tap onto keys.
- **voice-mirror.js** + **lib/cursor-row.js** + **lib/composer-voice.js** — the
  renderer half: the engine's output feeds a hidden xterm, the mirror reads its
  input row (the cursor-row read in `lib/cursor-row.js`) and hands each new draft to the stream composer, which
  replaces only the span it mirrored (`applyDraft`) and runs the trigger-phrase
  submit on it (`attachTriggerSubmit`).
- **plugin-host.js** — the renderer-side plugin host. Plugins hand it data or
  callbacks, NEVER HTML: everything user-supplied is escaped here, and every
  registered id becomes `"<pluginId>:<id>"` before it reaches the DOM, so a
  `data-act` carrying a colon is by construction a plugin's and never core's.
- **session-hovercard.js** — the custom hover card for sidebar rows, replacing
  the native `title` tooltip (macOS-rendered: slow, unstylable). One shared
  fixed-position node reused across rows, `pointer-events:none` so it can never
  intercept interaction, killed on any mousedown/scroll/keydown.
- **tooltip.js** — one shared attr-driven tooltip for the sidebar chrome, same
  bg/border/radius as the hovercard family so the sidebar reads as one system
  rather than a mix of custom cards and OS tips.

### Popovers

`renderer/popovers/` — the popover family behind `popoverApi`:
`report-panel.js`, `context-popover.js`, `cost-popover.js`,
`bust-popover.js`, `files-popover.js` (also exports `openFilePeek` +
`isFilesPopoverForKey` for the peer subsystem), plus `session-info-popover.js`
(the sidebar row's ⓘ — anchored to the ROW, so it opens for a session that
isn't active, and off `window.api.sessionInfo` rather than the data seam
since it reads local persistence; peer rows build their own markup and
deliberately have no ⓘ), plus the ones that are NOT on the data seam by
design — `grep -L 'popoverApi(' renderer/popovers/*.js` lists these four plus
`session-info-popover.js` above and the two below:
`checklist-popovers.js` (tools/skills/agents/**intents**
— local config editors, direct `window.api`; tools/agents suppressed for
peers, but **skills takes an optional peer `source`** so the same popover
edits a peer session's skills over the wire under the `args` cap; the intents
popover applies IMMEDIATELY — the fire-time gate re-reads persistence — with an
optional restart only to refresh the seat's prompt),
`session-menus.js` (warm/strip/history dropdowns + the consolidated
`⚙ session ▾` launcher menu — local action menus), and
`team-roles-popover.js` (the team manifest is a file, not session state, so
it goes direct rather than through the local-vs-peer seam), and
`help-panel.js` (the Help overlay: index and pages over
`window.api.helpIndex/helpPage`, rendered by `render-doc`).
`selection-popover.js` also lives here but is the drawer's 📋 inspector on
`window.api.drawerInspectSelection`, a different subsystem, not a seam bypass.
`voice-popover.js` is likewise off the seam by design: it is the session bar's
🎤 button and its two-mode picker, and it holds no state of its own — every
value comes from voice-control.js's shared core, which reads the local seat's
persistence record over `window.api`, and the bar offers no 🎤 on a peer seat,
so there is nothing for the local-vs-peer seam to answer differently.

### Peer runtime

- **renderer/peers-ui.js** — the peer runtime: sidebar peer rows, peer bar,
  control + type-to-take, the peer event subscriptions
  (`grep -cE "api\.on[A-Za-z]+\(" renderer/peers-ui.js`), restore sweep,
  visibility/control maps, `PEER_UI_KINDS`, and the peer-select/peer-info
  popovers. Back-exports to core — the `initPeersUi` return, which is the list:
  `typeToTakeControl`, `renderPeerBar`, `forgetControlMirror`,
  `openPeerSession`, `openPeerSessionDialog`, `closePeerSessionDialog`,
  `peerDisplayHost`, `peerHideFromList`, `ensurePeerSessionVisible`,
  `openPeerArgs`.

### renderer/lib — pure leaves

Unit-tested and free of renderer state; peers-ui and the popovers are imperative
and are not, which is why the judgement worth testing is pushed down here.

- **constants.js**, **format.js** (string formatters), **render-html.js**
  (DOM-string builders).
- **render-markdown.js** — `renderMarkdown(text, opts?)` → a `DocumentFragment` built
  node by node, every leaf set through `textContent`. Its shape is its security
  property: no raw HTML path, no images, hrefs allowlisted to http/https, and a
  blockquote depth cap so hostile nesting cannot overflow the stack. Frozen into
  `rhost.lib` beside `renderDiffHtml`, which is why widening it is a published
  API change rather than a local edit. `opts` (all optional): `doc`, `text`
  and `link` hooks for plain runs and safe links, and `breaks` to keep soft
  line breaks — the transcript's assistant prose passes all four.
- **render-doc.js** — the same idea for the Help window's docs, over
  `doc-parse.js`'s tree instead of raw text: `renderDoc(parsed, { resolveHref })`
  → a `DocumentFragment`, every leaf through `textContent`/`setAttribute`, the
  string `innerHTML` absent from the file and pinned absent by a source-shape
  test. Link policy is entirely the injected `resolveHref`: external links get
  `target=_blank rel="noreferrer noopener"`, in-corpus ones become
  `<a href="#" data-page data-slug>` so a destination never reaches `href`, and
  an unresolved one renders as plain text with no anchor at all.
- **checklists.js** — render/collect checklist pairs; owns the library caches
  behind setters.
- **session-actions.js** — the type→entries mapping for the consolidated
  `⚙ session ▾` menu.
- **session-info-view.js** — the ⓘ panel's rows as data, so the cost scopes and
  their labels are unit-testable; the three-scopes ruling is pinned there.
- **subagent-policy.js** — `classifySubagent`: live/done/drop is POLICY, there
  is no wire signal for it, and the sidebar child rows and the drawer's Activity
  chips share this one copy so they cannot disagree.
- **subagent-feed.js** — the accumulating turn feed as pure state, folding
  `proxy:subagentFeed` replies into what the operator has seen. The cursor IS
  the dedup, and the feed owns no running/done opinion of its own.
- **activity-badge.js** — the badge state machine: which subagents did something
  while the operator was NOT looking, so the away-period is the unit and
  wirescope's `requests` is an advanced/not-advanced edge that never reaches
  the screen.
- **turn-stat.js** — which turn number is shown, shared by the statusbar and the
  sidebar hovercard so the two can never disagree.
- **cost-by-line.js** — the cost popover's per-line attribution model. Owns the
  scope pick (`costRun` when `telemetrySource` is `'wire'`, else `cost`) that keeps the section rendering identically
  with the W2 overlay on and off; distinct from turn-stat.js's `costScopes`,
  which deliberately returns BOTH scopes for the bar to label.
- **cost-report-view.js** — the cost popover's reduction of a wirescope
  `/_report` to what it paints: verdict headline, reclaimable, the bucket
  decomposition and the waste levers. Sibling of cost-by-line.js and a different
  SOURCE, not a different view: that one reads the free live poll, this one the
  fetched report. Every section is optional (an older proxy omits
  verdict/waste/cost_decomposition), so absent means empty here, never a throw
  that would take the whole popover down.
- **meta/session dialog leaves**: **args-model.js** (the Model field as a VIEW
  onto the `--model` token inside extraArgs — no separate persisted field),
  **env-edit.js** (the `KEY=value`-per-line textarea → the flat object `create()`
  persists), **env-row.js** (one Preferences ▸ Env row — its layout CLASSES, its
  full-text titles, and the "shipped" marker, which tracks the VALUE so an edited
  default drops it; takes `document` as a parameter so all of that is assertable
  without a browser), **env-lock.js** (which settings an environment variable has
  taken over, and what a Preferences field does about it: the note naming the
  variable, the read-only field, and — the load-bearing half —
  `patchUnlessEnvLocked`, which OMITS a locked key from the save so the stored
  value round-trips and removing the variable returns to what Settings holds),
  **account-select.js** (the Account picker as a VIEW onto the
  `CLAUDE_CONFIG_DIR` line inside the env textarea — no separate persisted field,
  the same shape args-model.js gives `--model`; `default` is the ABSENCE of the
  line and an unregistered dir reads as `custom`, which the picker leaves alone),
  **account-row.js** (one Preferences ▸ Accounts row — its layout classes and its
  per-kind button set, the default row having no Re-sync or Remove; also
  `modelOptions(rows)`, the "Move seats on model" list, built from the `model`
  column of live claude rows plus the four aliases),
  **subscription-rows.js** (the Preferences ▸ Accounts list of subscriptions:
  the pure `subscriptionRows`, its text and DOM, and `createSubscriptionList`,
  which repaints on `wire-quota` and on the clock),
  **account-auto.js** (the Off / Shadow select, the "in the pool" ticks and the
  counts line above that list), **name-suggest.js** (`session-<counter>` minted before the global
  reserved-name set is prefetched, so it must resolve collisions),
  **name-validity.js** (whether the typed name may be created — the grammar, the
  live-vs-archived reason line, whether Create is enabled, and whether a
  `{ok:false}` create reply closes the dialog; it never closes on a refusal, so
  a configured form survives one),
  **tool-gate.js** (whether Create is allowed given the tools:check report, the
  inline notice, and the missing-CLI overlay plan), **cli-adapters.js** (a root leaf, shared with main; its `ui` rows say which
  Advanced sections a CLI's seat may be shown, in the new-session dialog and in
  Edit Session alike — `capsFor(type)` answers a whole-object row and an unlisted
  type reads all-false; a third CLI is a row, not a new gate. Its `injectSkills`
  column may not exceed `skill-delivery.js`'s adapters, since the dialog must not
  offer skills main cannot deliver. The rows are claude, codex, muse and clodent —
  clodent, the Messages-API CLI, runs Claude-shape hooks and transcripts, so
  `runsClaudeHooks(type)` is true for it beside claude), **placement.js** (the "Run
  in" selector: `'host'` or a sandbox BOX ID), **prefs-gate.js** (which
  Preferences controls are inert given dialog state, plus the reason line),
  **plugin-source-dialog.js** (Manage Plugins ▸ Install from GitHub… and a
  fetched row's Update…: the preview lines for both, the source line under the
  row's name, the trust warning naming repo/ref/commit, and whether the button
  is enabled — for an install only while the resolved spec still equals the
  trimmed field, so an edit after a resolve disables it; for an update only
  while the source has actually moved off the installed commit. Either way the
  warning on screen is always about the code that would land. It also decides a
  Clodex-library row: `libraryRowAction` reads the row's `installed` state into
  one Install/Update verdict with the reason a disabled one carries, and
  `librarySpec` builds the `repo:subpath` the ordinary install path parses),
  **plugin-module-eval.js** (the CommonJS shim a renderer half that is NOT in
  the built web bundle is evaluated through — a user plugin's half arrives as
  source text over `renderer.info` and runs here, so it gets its buttons and
  panels in the browser too; its `require` throws naming the plugin, because a
  half that requires a module resolves in no browser).
- **focus-policy.js** — whether a session that was just CREATED may take the
  keyboard. An open draft in the focused session vetoes it whatever spawned the
  new one; otherwise provenance decides, so agent-spawned seats stay in the
  background and manual creates focus as before. The draft answer arrives by
  injection from main (`session:draftOpen` → proxy-util's `isDraftOpen`) — the
  predicate the inject queue already gates on, never a renderer-local guess at
  who is typing.
- **term-webgl.js** — `loadWebglIfEnabled`: the one loader for the opt-in
  `@xterm/addon-webgl` renderer, shared by session terminals (renderer.js) and
  the drawer Terminal tab (term-tab.js); a refused or lost context leaves the
  DOM renderer in place.
- **intent-marks.js** — classify rendered terminal rows as a `fire` intent, an
  `inert` one (intent-shaped, will not fire), or unmarked (escaped/fenced).
  Uses intent-scanner's own grammar, never a private regex: a mark is believed,
  so one promising a turn that never happens is worse than no mark.
- **effort-options.js** — `effortOptions`: the Effort select's rows for a seat
  type, read from cli-adapters' `effort.values`, plus a marked row for a saved
  value the CLI no longer accepts.
- **path-scan.js** — find path-like tokens (with an optional `:line`) in a line
  of plain text, as offsets. Answers "what LOOKS like a path here" and nothing
  about existence — resolution is main-side (`file-resolve.js`), because only
  main can stat. A spill stub (`intent-spill.js`) carries the file's absolute
  path, so it is an ordinary path hit here and in the IPC log; the legacy
  `@spill:<id>` token has no scan any more (t1065 removed `scanSpillPointers`
  and the resolver branch behind it).
- **gutter-scan.js** — recognize the line-number gutter the CLI prints under a
  file-editing tool call, so those numbers become clickable. Offsets only.
- **sender-class.js** — `classifySender`: an inbound `[agent:from X]` token as
  a transcript-pane badge (`system`, `seat`, `operator` or `peer`, a glyph and a
  short label). Pure; no live roster is consulted, seats are recognised by shape.
- **transcript-surface.js** — `surfaceOf(rec)` / `segmentSurface(seg)`: a
  transcript record or assistant segment as `conversation` or `internals`, by
  kind, sender class, ticket marker tag and intent verb. `turnEndProse`: the
  closing prose segments of a folded machine-driven turn, which render below
  the fold. Pure.
- **outbox-rows.js** — `outboxRowOf`: a queued stream-seat outbox item as a
  dimmed row above the composer (first line, origin, and for a runtime reply the
  intent reply glyph). Pure.
- **drop-paths.js** — the string typed at the prompt when files are dropped on a
  pty seat: each path shell-quoted, space-joined, one trailing space.
- **terminal-drop.js** — `dropToTerminal`: the web page's drop on an agent seat in
  terminal view; uploads the files to the seat and writes their `dropText`. Pure,
  effects injected. A drop on a composer attaches through attach-files.js.
- **composer-keys.js** — `composerReadlineEdit`: Ctrl-U/K/W/A/E on the stream
  seat composer as the new value and cursor, per line of a multi-line draft. Pure.
  `isAttachKey`: Cmd/Ctrl+Shift+U, which opens either composer's image picker.
- **composer-slash.js** — the stream seat composer's slash menu: `slashQuery` (is the
  cursor in a leading `/token`), `filterCommands` (prefix then substring) and
  `slashMenuKey` (arrow/Tab/Enter/Escape while the menu is open). Pure.
- **pty-composer.js** — `ptyComposerWrites`: a pty seat composer draft as the
  writes sent to the CLI, the text as a bracketed paste, then CR as its own write. Pure.
- **clipboard-images.js** — `readImageFile` / `clipboardImages`: a file or the clipboard's image
  items read into `{ mediaType, data }` base64 through an injected FileReader; `readImageFile`
  serves the stream-seat attach, `clipboardImages` the pty-composer paste.
- **copy-text.js** — `copyText`: the web-safe clipboard write. Uses `navigator.clipboard` when the
  browser gives one, else (or when it refuses) an off-screen textarea and `execCommand('copy')`,
  restoring focus and selection; rejects when both fail.
- **attach-files.js** — the composer paperclip: `attachPicker` (one hidden
  `<input type=file>` per composer; it hands over every pick), `splitAttachable`
  (a pick split into seat images, other files up to 5 at 10 MB, and the rejects
  `rejectedNotice` toasts) and `attachButton` (`.seat-attach-btn`). Both
  composers upload the files through pty-composer.js's `attachFiles`; the pty
  composer uploads images through `attachImages`, the stream composer
  (`attachStreamFiles`) reads them into its send payload.
- **prompt-echo.js** — recolour the CLI's submitted-prompt echo on the wire,
  before `terminal.write`. The echo is truecolor SGR, which xterm renders as
  inline styles that `options.theme` cannot reach, so the bytes are rewritten
  rather than the palette remapped. Carries the per-session echo-run gate and a
  bounded carry for an escape sequence split across PTY chunks.
- **ipc-export.js** — one grep-friendly line per message for the IPC log's
  Export button, plus the download filename.
- **plugin-origin.js** — where a Manage Plugins row's plugin came from, as a
  glyph and a tooltip: built in, the clodex-plugins library, another GitHub
  repo, or a local folder. A pure function of the `plugins.status` row. It
  MIRRORS `plugin-source.js`'s `LIBRARY_REPO` as a literal rather than requiring
  it — the require would drag that module's https/tar code into the web bundle
  for one constant — and test/plugin-origin.test.js pins the two copies equal.
- **mcp-group.js** — fold a wirescope tool roster into per-MCP-server groups.
  MCP servers are the single biggest per-turn context carriage, which is why the
  grouping is a leaf and not a rendering detail.
- **sandbox-view.js** — the Sandbox dialog's presentation decisions
  (`detectNotice`, `sandboxActionGate`, `boxRowStartGated`, …); a leaf so the
  copy-selection logic, which is the part with real branches, is unit-tested.
- **selection-view.js** — what the drawer's selection inspector SAYS given
  main's `inspect()` answer.
- **popover-drag.js** — make a `position:fixed` popover draggable by its title
  bar; openers call `resetDrag()` so a fresh open re-anchors instead of
  inheriting the last drag offset.
- **offer-view.js** — the text of the box-offer surfaces: the Preferences ▸
  Offer test boxes facts line, peer checklist and status, the record the form
  saves, and the peer ⓘ popover's offer line (`peerOfferLine`).
- **team-runner-row.js** — the roles popover's test-runner row: the peer
  field, the `hands` and `gate` selects (disabled with no peer) and the state
  line built from the `team:runner` answer, repainted alone by `paintRunnerState`
  when `team:runnerReach` answers; the set buttons send one key to
  `team:setRunner`.
- **popover-place.js** — where a bar-anchored popover goes: the live-anchor
  re-query and the clamped above-the-button geometry, with an all-zero (detached)
  anchor rect falling back to the viewport's bottom-left corner instead of off
  the top.
- **popover-group.js** — mutual exclusion for the bar-anchored popovers: each
  island registers its own closer under a key and gets back a `closeSiblings`
  that runs every OTHER member's, so opening one closes the rest. Self-exclusion
  is structural (a key cannot reach its own closer), and each opener calls it
  before revealing itself.
- **peer-collapse.js** — per-workspace fold state for peer headers. The state
  lives outside the DOM because `renderPeers()` rebuilds every row. The
  persisted set names the peers the operator EXPANDED, never the folded ones.
- **peer-web-view.js** — the pure decision behind the peer web-view (↗)
  affordance: given a peer's live hello state and its web-tunnel state, does the
  button render, what does it say, is a click a "close".
- **far-cwd-guess.js** — the pure decision behind the Move-to-Peer dialog's
  prefilled folder: same platform ⇒ the local cwd verbatim and no note; a peer
  on another OS ⇒ the local home prefix swapped for a guess at the far one, plus
  the note that says it IS a guess. A cwd outside home, or a platform with no
  home root we know, keeps the path and still warns.
- **peer-state-text.js** — the pure decision behind the word in a peer header's
  state slot: offline, tunnel down, `needs upgrade` (online but too old to serve
  the sessions subresource wire), or nothing. Unreachable outranks the dialect
  flag — a peer that cannot be reached is not a peer that needs updating.
- **served-banner.js** — the pure decision behind the sidebar notice that a peer
  has a shell open on this machine: given the seats being watched, is the notice
  shown and what does it say.
- **assistant-console.js** — the Assistant view in the main window: the row
  model per log entry kind, the cost line, the away card, and
  `mountAssistantConsole`, which mounts nothing when `window.api` has no
  Assistant methods.
- **operator-clients-dialog.js** — Window ▸ Operator Clients…: lists, creates and
  revokes operator clients, removes revoked ones, and edits each one's per-team grants, record scopes and
  inbox flag through the `opClients:*` channels. The created key lives only in
  the open dialog and is dropped when its panel or the dialog closes.
- **ticket-step-row.js** — `paintTicketStep(item, step, now)`: the ticket-loop
  line on a sidebar row and the `data-loop` mark behind its colour
  (`working`, `waiting`, `stopped`).
- **messages-dialog.js** — File ▸ Messages…: the operator's read-only search
  over the whole message store through the `messages:*` channels, on the desktop
  and on a node's web page; every body and snippet is set as text.
  Also inserts rows live from `messages:changed` and counts unread ones for
  the footer button.
- **dm-route.js** — whether the IPC traffic log draws an
  `ipc-message`: stored dms are dropped while the message store is on (read
  from `messages:stats` at start and after Preferences save), and the first
  dropped one shows the moved-to-Messages hint once. Draws everything when the
  store does not answer.
- **login-owed.js** — the pure decision behind the sidebar notice that the proxy
  can no longer refresh the Claude login (`proxy.auth_refresh.stalled`): given
  the proxy payloads, is the notice shown and what does it say; names the
  account and the login command. Account-wide, so
  any one stalled payload is the answer; a proxy too old to report it sends no
  block and reads as not owed.
- **team-roles.js** — the team-management popover's row model from a manifest,
  plus the client-side validation worth a unit test.
- **web-notify.js** — browser-frontend OS notifications. The desktop raises
  them through main's `notifyOS` seam; a browser tab raises its own for
  attention, a mention, a finished turn (`session-finished`), and a failed turn
  or given-up restart wait (`node-notice`).
- **web-drafts.js** — unsent text the web page carries across its own reload:
  `createWebDrafts` holds the registered inputs and the entries read from
  `sessionStorage`, `openWebDrafts` builds the page's one instance and saves on
  `pagehide`. The stream composer, the pty composer and inbox-drawer.js use it;
  on the desktop there is no instance.
- **web-new-tab.js** — the web page's stand-in for a second window: opens a
  workspace in a new browser tab, falling back to this tab when blocked, and
  turns a `#rename-workspace` load into one rename after the session restore.
- **web-refit.js** — `refitOnReturn`: on the web page only, a window focus or a
  visible `visibilitychange` sends the terminal sizes again, once per frame.
- **web-speech.js** — the web page's speaker for final replies:
  `createWebSpeech` picks a `localService` voice, checks each `speak` event
  against the page as it is now, cancels stale speech, and keeps the ownership
  token, voice and rate in `localStorage`; `openWebSpeech` builds the page's one
  instance. On the desktop there is none.
- **web-shortcuts.js** — the pure map from a keydown to a browser Alt-chord
  action. A tab reserves Cmd+T/W/1-9 for its own chrome, so the desktop Cmd
  shortcuts silently fail in-tab. A chord that stands for a menu row
  (`isMenuChord`) reaches web/menubar.js as a `clodex-menu-chord` document event
  and runs that row's own function. `chordTip` turns a desktop tooltip into the
  web page's: the Alt chord instead of the Cmd one, or no chord.
- **archive-guard.js** — the confirm text and `guardedArchive` every manual
  archive (row ✕, Cmd+W / Alt+W) goes through.
- **sidebar-hold.js** — `createSidebarHold`: background sidebar relayouts are held while the pointer, a row rename or a row menu is on the list, and one refresh applies them on release.
- **chord-guard.js** — what Cmd+W / Alt+W should do given which modals are open.
  It probes BOTH ways a modal exists here: by id for the ones `index.html`
  declares, and by class for the ones script builds at runtime (`promptText`'s
  backdrop, plugin overlays, the web frontend's `clx-modal-bg`), which no scan of
  the markup can see. Membership is decided by what the CSS does — a
  `position:fixed; inset:0` backdrop over the session — not by whether the name
  contains "overlay"; four `-editor` modals were missed on exactly that. A modal
  missing from either list is a session archived behind a dialog the operator is
  looking at.

## Tests

Plain `node --test` (`ls test/*.test.js | wc -l` for the file count; the runner
prints the assertion total). Notable guards:

- `test/architecture-map-complete.test.js` — the completeness ratchet on THIS
  file: every module in the tree is named here or `EXEMPT` with a reason.
- `test/free-identifier-leaks.test.js` — the two-directional extraction
  gate described above; its scanner self-tests pin the lexer classes that
  once hid real leaks (multi-line declarations, template interpolations,
  control-flow heads, nested backticks).
- `test/cli-hooks.test.js` — pins generated hook-script bytes (heredoc
  terminators at column 0, interpreter body first line at column 0). The
  drains shell out to the app's own Electron-as-node
  (`ELECTRON_RUN_AS_NODE=1 "<nodeInterp>"`, baked absolute at generation), not
  an ambient `python3` — so a Finder-launched packaged `.app` on launchd's
  stripped PATH still drains transcripts/intents/parked-DMs.
