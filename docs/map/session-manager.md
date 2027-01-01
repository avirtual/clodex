# session-manager.js

## Module-level helpers: exec status, stream codecs, boot-nudge probe, spill — execElapsedLabel … nearMissFormHint

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `execRunStatusReply` | one-line `status:` reply to an exec status query: one run by seq or the last 3 newest-first, tails trimmed by code point, then each head's cmd clipped, to stay inside a 400-char cap | none (pure) | execElapsedLabel | unpinned |
| `execStatusKey` | the supersede key a tracked exec run's status lines carry, unique per command, run seq and start time | none (pure) | none | unpinned |
| `streamCodecCtx` | `{bypass, readOnly, model}` codec context for a stream seat, derived from its adapter and extra argv; readOnly accepts the long, short and `--flag=value` spellings of the cap | none (pure) | cli-adapters.adapterFor, cli-adapters.hasBypass, cli-adapters.hasReadOnlyCap, cli-adapters.resolveModelId | session-manager.test.js |
| `escapeSafeTail` | last `max` code units of a buffer, advanced past an escape sequence or a low surrogate the cut would split | none (pure) | none | session-manager.test.js |
| `bootNudgeProbeOf` | the first non-blank line of injected bytes, paste markers and Ctrl-U stripped, as up to 32 ink-visible chars to look for in the echo | none (pure) | inkVisibleText | unpinned |
| `stripCodexStreamArgs` | `{args, dropped}`: a codex argv minus the flags app-server refuses (with their value, including the `--flag=value` form) | none (pure) | none | unpinned |
| `spillAckLine` | the `[clodex] ... filed at <path>` notice for a prose spill, null for every other verb | none | none | spill-resolve-intent.test.js |
| `nextIncarnation` | a process-life id `pid.base36time.seq` for a spawned session, compared by ticket replay | module `incarnationSeq` | none | session-manager.test.js agent-plugin-spawn.test.js wire-off.test.js stock-template-tool-floor.test.js |
| `addDirArgs` | every directory an argv passes by `--add-dir` (variadic or `--add-dir=`) | none (pure) | none | unpinned |
| `preseedClaudeOnboarding` | marks onboarding done and the cwd and every added dir (raw path and realpath) folder-trusted in the seat config dir's `.claude.json` so a first claude spawn does not stall on a prompt | `<CLAUDE_CONFIG_DIR or home>/.claude.json` | none | claude-onboarding-preseed.test.js |
| `nearMissFormHint` | the "command goes AFTER the bracket" hint when a bounced line starts `[agent:term`, else empty | none | none | unpinned |

### Invariants

- `nextIncarnation` stays module-level and is not a deps seam, because every value it is compared against was minted by the same build and the pid is what makes it unique across app processes.
- `preseedClaudeOnboarding` is merge-only: nothing to change is a no-write false, unparseable JSON is never clobbered, credentials are not touched, and any failure degrades to the prompt instead of blocking the spawn.
- `bootNudgeProbeOf` is sized by the module constant BOOT_NUDGE_PROBE_CHARS, and the echo it is matched against is capped by BOOT_NUDGE_ECHO_CAP in the pty data handler of `_createReserved`, while the nudge timings are the factory's deps-injected BOOT_NUDGE_MS family in `createSessionManager`.
- `nearMissFormHint` only names the correct form and must never reconstruct or run the command the line probably meant.
- `stripCodexStreamArgs` reports what it dropped so `_createReserved` can log it, because posture and model ride the codec instead of the argv on a stream seat.

### Hazards

- `preseedClaudeOnboarding` writes through a tmp file and a rename, which replaces a symlinked `~/.claude.json` with a regular file instead of writing through the link.

## Process reaping, exit disposition and peer keys — defaultKillPid … seatRelFiles

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `defaultKillPid` | the production killPid dep engine.js injects: a plain process.kill, reached only through sigkillPid's guard | OS processes | none | sigkill-pid-guard.test.js sigkill-pid-census.test.js |
| `sigkillPid` | SIGKILLs a pid only when it is positive, and warns and refuses otherwise because non-positive pids broadcast | OS processes | none | sigkill-pid-guard.test.js sigkill-pid-census.test.js reap-seat-descendants.test.js session-move.test.js |
| `ptyOwnership` | classifies a pty pid in a ps snapshot as gone, ours (direct child of the owner pid) or foreign | none (pure) | none | term-marks-bash.test.js |
| `reapFromSnapshot` | SIGKILLs every descendant of a pty pid through the injected killPid, but only when that pty is our direct child, and returns the count | OS processes | ptyOwnership, stall-evidence.descendantPids, sigkillPid | reap-seat-descendants.test.js |
| `reapPtyDescendants` | async entry point that takes a fresh ps snapshot and reaps beneath a pty with the owner pid set to process.pid | OS processes | psSnapshot, reapFromSnapshot | unpinned |
| `isStaleRegistration` | whether a blocking agent.json may be force-cleaned: its pid is dead or is our own pid (the fixed-pid Docker case) | none (pure) | none | session-manager.test.js |
| `exitDisposition` | `{expected, dropRecord, stampExited}` for a process exit, from agentType and the kill/shutdown/archive/move flags | none (pure) | none | session-move.test.js |
| `missingToolOnExit` | names the missing binary when an exit looks like node-pty's silent execvp failure (unexpected code 1, no signal, within 5s) | none (pure) | none | diag-tools.test.js |
| `nameConflict` | {kind, name} of the live or saved seat holding a name being minted, exact match first and then one differing only in case, or null | none (pure) | none | session-manager.test.js ipc-handlers-team.test.js |
| `caseConflictError` | the one refusal sentence for a name that differs from an existing seat only in case, naming that seat in its own spelling | none (pure) | none | session-manager.test.js |
| `deniedBodyDisposition` | spill, note or none for the body of an intent the gate refused, with the label used in the report | none (pure) | none | session-manager.test.js |
| `findPeerByOrigin` | the peer advertised under a DM origin (`peerOriginSuffix`), else the one whose label, then id, then host matches, case-insensitively | none (pure) | relay-protocol.peerOriginSuffix | relay-roster-intake.test.js session-manager.test.js |
| `twinPeerLabel` | the label when more than one peer row is advertised under a DM origin, else null; every caller in the manager and team-tickets.js resolves through a wrapper that warns once per label per host start | none (pure) | relay-protocol.peerOriginSuffix | dm-queued-notice.test.js |
| `seatRelFiles` | a name-sorted list of relative regular-file paths under a seat dir, the file list for a move-to-peer shipment | none (reads fs) | none | unpinned |

### Invariants

- `exitDisposition` folds `_userKilled`, `_shuttingDown`, `_archived` and `_moving` into `expected`, and its `dropRecord === !agentType && !expected` is the natural-exit record gate, so only a bash shell that exits on its own loses its record.
- `sigkillPid` exists for its `> 0` guard alone, because -1 signals the whole desktop and 0 the app's own process group.
- `reapFromSnapshot` refuses any pty that is not a direct child of the owner pid, so a stale or stubbed pid (or pid 1) never reaps someone else's tree.
- `nameConflict` runs at every mint door (`create` with `mint` true, `spawnFromParams`, `_validateSeatName`) and in `rename`; `_nameConflict` drops the name's own record, since the loop mints write a stub before `create`. With `mint` false `create` runs it only for a name not in persistence, so the resume paths (restore, unarchive, restart, move) re-create their own records unrefused, and two records differing only in case both restore.
- `deniedBodyDisposition` defaults to note, so a verb nobody classified reports its destroyed body instead of dropping it silently.

### Hazards

- `reapPtyDescendants` must run while the pty is still alive, because after it exits its children reparent, `ptyOwnership` reports gone and nothing is reaped.
- `isStaleRegistration` returns true for any own-pid record although its comment scopes that clause to a session this process is not running, so a new caller passing a live seat's agent.json would force-clean a running registration.
- `findPeerByOrigin` returns the first of several peers advertised under the same suffix (e.g. tunnelled peers sharing 127.0.0.1).
- `seatRelFiles` skips unreadable dirs and symlinks without a word, so a move-to-peer shipment silently omits them.

## createSessionManager factory, constructor and the wire runtime — createSessionManager … _onHoldLifecycle

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `createSessionManager` | builds one SessionManager from deps: destructured collaborators, NO_ARM stand-ins, deps-injected timing constants and the tickets store | factory-scope bindings (arm, speaker, BOOT_NUDGE_MS, ticketsStore) | SessionManager, tickets-store.createTicketsStore | session-manager.test.js createdat-restart.test.js wire-quota-seam.test.js session-move.test.js |
| `SessionManager` | the box-wide owner of every live seat: spawn, IO, intents, windows, wire, voice, move and teardown | `this.sessions`, `this.windows`, `sessions.json` | constructor, create, _ensureWire, _cleanup | session-manager.test.js session-manager-muse.test.js web-host.test.js exited-seat-row.test.js |
| `constructor` | initialises the session and window maps, mints the per-process launch id, focus/mic/app-focus voice routing, relay and ticket bookkeeping, and the intent deduper and activity tracker | `this.sessions`, `this.windows`, `this._launchId`, `this._micTarget`, `this._appFocused`, `s.activityTs` | wire-intents.IntentDeduper, wire-intents.ActivityTracker, _emitActivity | session-manager.test.js session-manager-muse.test.js |
| `seatWorkRoot` | the work root while the folder switch is on and the roots are apart, also when the work root is unusable, else null; read by the plugin host for `host.paths.seatWorkRoot` | none | ticket-files.seatWorkRoot | session-manager.test.js plugin-host-engine.test.js |
| `_ensureWire` | the in-process WireProxy, memoised in `this._wire` with an in-flight `this._wirePending` so overlapping callers share one build | `this._wire`, `this._wirePending` | _buildWire | session-manager.test.js wire-off.test.js wire-quota-seam.test.js wire-totals-durability.test.js |
| `openRelay` | a private entry on the wire port for one Assistant process, forwarding to the wirescope route it is given and telling its owner when a request fails; null when the wire is switched off | wire agent `assistant-<hex>`, `this._relayLost` | `_ensureWire`, WireProxy.registerAgent | wire-quota-seam.test.js assistant-relay.test.js |
| `_buildWire` | opens the warmth store and hold keeper, restores perpetual holds, then starts the wire, stopping the keeper if the start throws | `this._holdKeeper`, wire-warmth.sqlite, wire-hold-entries.json | _startWire, _restorePerpetualHolds, _onHoldLifecycle | unpinned |
| `_startWire` | constructs, listens and subscribes the WireProxy: quota, spill family, turn start and completion, telemetry and failure recovery | `this._wire`, `this._shadow`, `this._wireTelemetry`, `s.lastMainStop` | _handleIntent, _onWireSessionRotated, _maybeRearmHold, quotaStore, _bindHeldSessions | keepwarm-restart-preserve.test.js |
| `_onWireSessionRotated` | backstop conversation handover when a wire turn is the first news of a /clear: ends the old hold (except on a forked seat's first change, which leaves the parent's hold alone) and moves the seat onto the new sessionId, a session-id edge for the clear hold | `s.sessionId`, `s._holdRearmed`, `s._leftSessionIds`, `sessions.json` | _noteSessionLeft, _wireSessionCorroborated, _noteConversationForDigest, _ctxHoldSessionEdge | clear-continuation.test.js session-manager.test.js ctx-transition-hold.test.js |
| `_bindHeldSessions` | binds each persisted seat whose sessionId the hold keeper holds into wire telemetry, so its hold is visible and stoppable before its first turn | none (reads sessions.json, the keeper's holds) | _wireTelemetry.noteSession | keepwarm-restart-preserve.test.js |
| `_bindHold` | rebinds a seat's turnless hold binding to `sid` when the keeper holds it, else forgets the name; on create (`dropStale`) also drops the wire turn entry of any other conversation; called by create, SessionManager's record drops and `session:forget`; the spawn-failure rollbacks, `sweepReviewerGraveyard` and the scratch-clone retire rely on create's rebind | none | _wireTelemetry.noteSession, _wireTelemetry.forgetSession, _wireTelemetry.dropAgent | session-manager.test.js session-forget-ipc.test.js |
| `_holdSidFor` | the conversation id a seat's keep-warm hold is keyed by: the live sessionId (none for a fork that has not rotated off its parent's), else the record's; none when `_holdSharedOutside` finds another live seat or a record that could own the hold sharing it | none | `_holdSharedOutside` | keepwarm-delete-disarm.test.js |
| `_holdSharedOutside` | whether a live seat or a non-archived `keepWarmAlways` record outside `names` carries `sid`, the same records `_restorePerpetualHolds` accepts | none | none | keepwarm-delete-disarm.test.js |
| `_disarmHoldFor` | observer-grade operator stop of the keeper hold for `sid`, used by destroy, `endHold` and `purgeWorkspace` | the keeper's hold and its perpetual file | _holdKeeper.disarm, _shadowLog | keepwarm-delete-disarm.test.js |
| `endHold` | public disarm of a seat's keep-warm hold by `_holdSidFor`, called by `session:forget`, `kill` with `endHold` (the peer killSession) and `archive`; must run before the record is removed | the keeper's hold | `_holdSidFor` `_disarmHoldFor` | keepwarm-delete-disarm.test.js |
| `_maybeRearmHold` | restores a persisted keep-warm intent onto the seat's current wire id, retried every main-line turn until an arm lands; never on a seat marked `_archived`, so an archive's disarm is not undone by a turn that completes before the pty exits | `s._holdRearmed`, `sessions.json` holdUntil | wire/hold.rearmPlan | keepwarm-restart-preserve.test.js clear-continuation.test.js session-manager.test.js |
| `_onHoldLifecycle` | the hold keeper's event sink: writes re-anchored deadlines, reopens the re-arm gate on a failures disarm, disarms on a 429 ping and reopens the gate, and reports disarms and pings | `sessions.json` holdUntil, `s._holdRearmed` | _nameForWireSession, _keepwarmRow, keepwarmPingBody | clear-continuation.test.js session-manager.test.js keepwarm-quota.test.js |

### Invariants

- `createSessionManager` binds `arm` to the NO_ARM stand-in (and selection, voice-origin, termExec and speaker to their own stand-ins) so every call site runs unguarded, and the NO_SELECTION_ARM stand-in reports a refusal instead of a bare `{armed:false}`.
- `createSessionManager` derives BOOT_DRAIN_SETTLE_MS, BOOT_NUDGE_MS, BOOT_NUDGE_QUIET_MS, BOOT_NUDGE_MAXWAIT_MS, SPEC_CONFIRM_MS and DM_LATCH_CAP once from deps with production defaults, and SPEC_CONFIRM_MS is lent to team-tickets.js instead of being re-derived there.
- `constructor` keeps `_micTarget` separate from `_focusedSession` and starts `_appFocused` false, so no seat arms the microphone before a host has reported focus.
- `_startWire` keeps a per-batch fired Set on the wire path because the deduper allows wire-after-wire, while exempting exec from that intra-turn dedup.
- `_onWireSessionRotated` ends the old sessionId's hold before reassigning `s.sessionId` (except on a forked seat's first change, which leaves the parent's hold alone), refuses ids in `s._leftSessionIds`, and resets `_holdRearmed` itself.
- `_onHoldLifecycle` never erases a persisted keep-warm intent on a ping failure, and only a failures disarm or a 429 ping reopens the re-arm gate.
- `constructor` stamps `activityTs` from the ActivityTracker `onEvent` callback with Math.max, because `_emitActivity` fires only on a label change and an out-of-order event must not drag idleMs back into the hold band.

### Hazards

- `_startWire`'s recovery replay dedups every intent type intra-turn, including exec, so a recovered turn holding two identical exec calls runs one while the live wire path would run both.
- `_maybeRearmHold` must stay outside the rotation guard in `_startWire`, or the first turn after an app restart never re-arms, and it must stay main-line-only or a perpetual hold arms with no replayable entry.
- `_buildWire` stops the hold keeper when `_startWire` throws but leaves the warmth store open, so a retry opens a second WarmthStore on the same sqlite file.
- `createSessionManager` reads spawnStreamSeat, reapBeforeResume, streamFor, loadStreamCodec, streamProc, speaker, pageSpeech, claudeHome and the timing overrides off deps outside the destructure, so the destructure is not the full collaborator list.

## Windows, quota and the broadcast seam — _keepwarmRow … _broadcast

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `unregisterWindow` | drops a workspace's window handle on close and stops the box-wide speaker, which nothing else on that path would | `this.windows` | none | session-manager.test.js web-host.test.js peer-web-host.test.js |
| `workspaceForWindow` | reverse lookup of a handle's workspace id by `===` identity, null when not registered | `this.windows` | none | session-manager.test.js |
| `windowForSession` | the live handle of a session's workspace window, null once the session has left the map or its window is destroyed | `this.sessions`, `this.windows` | windowForWorkspace | external-tap-trigger.test.js session-manager.test.js |
| `quotaStore` | the account plan-quota store, built on first use so the startup read restores from disk before any wire or session exists | `this._quotaStore`, wire-quota.sqlite | wire/quota.QuotaStore, _shadowLog | wire-quota-seam.test.js |
| `accountShadow` | the login shadow recorder, built on first use | `this._accountShadow` | account-shadow.createAccountShadow, quotaStore | account-shadow.test.js |
| `_noteQuotaResponse` | the deferred body of the wire's anthropic `response` handler: files the reading, broadcasts `wire-quota`, then hands the store's threshold crossings on | none | _accountForWireAgent, _quotaPayload, _noteQuotaCrossings | wire-quota-crossings.test.js |
| `_quotaWho` | how a note, log line or dm names a crossing's login: the account label, or that it is not a registered account | none | none | wire-quota-crossings.test.js |
| `_quotaSeats` | the live seats whose account resolves to a label | `this.sessions` | accountFor | probe-account.test.js |
| `_noteQuotaCrossings` | one operator-inbox note per 80/95/100% crossing, naming the window, the reset and up to eight seats on the account; exhaustion also tells the leads | notifications store | _quotaSeats, _quotaWho, _dmLeadsQuotaExhausted, proxy-util.fmtQuotaReset | unpinned |
| `_dmLeadsQuotaExhausted` | dms each lead of a team with a live seat on an exhausted account, each lead once per (subscription, reset) | `this._quotaLeadDms` | _quotaWho, _deliverMessage | wire-quota-crossings.test.js |
| `_sendToSession` | sends one channel event to the session's workspace window, buffering pty-data into pendingOutput (2MB cap, cut by escapeSafeTail) when no window is live | `s.pendingOutput` | windowForSession, escapeSafeTail | session-manager.test.js exited-seat-row.test.js session-move-workspace.test.js web-host.test.js |
| `_broadcast` | sends one channel event to every live window handle, the fan-out for keep-warm rows, quota and ipc-message lines | `this.windows` | allLiveWindows | session-manager.test.js wire-quota-seam.test.js proxy-poller-quota.test.js |

### Invariants

- `_sendToSession` routes by the session's workspace window, so the exit path in `_createReserved` sends session-exit before `_cleanup` removes the session that window resolution needs.
- `windowForWorkspace` and `workspaceForWindow` touch a handle only through `.isDestroyed()` and `===` identity, and `_sendToSession` and `_broadcast` only through `.webContents.send`, because web-host handles are plain literals.
- `quotaStore` is built on first use rather than in `_ensureWire`, and lives in userData rather than run/<name>/, so a cold launch can show the restored reading before any wire-routed seat spawns.
- `_broadcastQuota` sends quota on its own wire-quota channel instead of the wirescope poller's payload, so the wire source never depends on a wirescope base existing.

### Hazards

- `_sendToSession` drops pty-data silently once the session has left `this.sessions`, and every other channel whenever no window is live.
- `unregisterWindow` deletes by workspace id without checking the handle, so a late close after a replacement `registerWindow` for the same workspace drops the live handle and diverts output into pendingOutput.
- `quotaStore` latches null for the process lifetime on a construction failure, with no retry.

## create() and the spawn path — create … _createReserved

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `create` | public spawn entry: rejects a live or reserved duplicate name and, for a mint or a name not in persistence, one differing from any other seat only in case, reserves xdg-overlay names in `_creating`, and delegates to `_createReserved` | `this._creating` | _nameConflict, _createReserved, cli-adapters.adapterFor | session-manager.test.js create-mint-census.test.js createdat-restart.test.js session-move.test.js |
| `_createReserved` | the one spawn body: builds argv and env per agent type, spawns the pty or stream seat, registers the socket, records the live session and persistence, wires watchers and exit | `this.sessions`, `sessions.json`, run/<name>/ agent.json, `s.pendingOutput` | _sendToSession, _parkStreamOutbox (in onProcExit, before _cleanup), _cleanup, exitDisposition, _ensureWire | unpinned |

### Invariants

- `_createReserved` builds claude argv by adding the generated `--settings` hook (unless the user passed one), `--add-dir` for the message dir and, under the seat layout, for the seat's own resolved `sessions/<name>/messages`, `--resume` with `--fork-session` on a fork, `--system-prompt-file` and `--append-system-prompt-file`, while codex stream argv goes through `stripCodexStreamArgs` and bash runs the shell with the extra args verbatim.
- `_createReserved` registers the agent socket first and binds second, and a force-clean of a blocking record happens only when the pre-bind probe proves it dead or `isStaleRegistration` says so and the record bytes are unchanged.
- `_createReserved` stamps each live session with `nextIncarnation` (minted, never persisted) and attaches a TranscriptSentinel for wire-sourced seats and a JsonlWatcher for every other agent seat.
- `_createReserved`'s pty data handler caps scrollback, forwards output through `_sendToSession` (which buffers up to 2MB in pendingOutput for a detached window), and arms the boot drain on the first bracketed-paste edge after BOOT_DRAIN_SETTLE_MS.
- `_createReserved`'s exit handler runs a fixed order: `_dead` first, `_sendToSession` session-exit before `_cleanup`, remote notify, then persistence by `exitDisposition` (a bash natural exit removes the record, an unexpected agent exit stamps exitedAt), then `_cleanup`.
- `_createReserved` buffers pty exit events and stream lines that arrive before the session exists and replays them once the exit handler and `_onStreamEvent` route are installed, so an early exit is not lost.
- `_createReserved` stamps createdAt once, computed above the upsert and baked into the hook, and re-mints it whenever the record is gone, so a restart that drops the record (`applySessionArgs({restart:true})`) must re-seed it through `_preserveAcrossRestart` before create.
- `_createReserved`'s onSessionId clear branch calls `_noteSessionLeft` before `_holdKeeper.endSession` (except on a forked seat's first change, which leaves the parent's hold alone), whose synchronous hold event resolves the seat off the list, and duplicates `_onWireSessionRotated`'s handover on purpose because the symlink repoint usually arrives first.

### Hazards

- `_createReserved` calling `_cleanup` before `_sendToSession` session-exit strands a dead sidebar tab, because window resolution needs the session still in the map.
- `_createReserved` must compute `expected` and the record drop through the one `exitDisposition` call, since a flag added to one and not the other makes an expected exit also drop the record.
- `create` forwards its raw `arguments`, so its own defaults never reach `_createReserved` and a parameter added or reordered in one signature must be mirrored in the other.
- `create` reserves the name only for xdg-overlay adapters, so for every other type two concurrent creates both pass the duplicate check and only the proven-live socket veto in `_createReserved` stops the second from rebinding.
- `_createReserved` resolves prompt args and the baked prompt from one `_realIpcFor` call, and splitting it into two calls can bake a prompt out of sync with the argv.

## Exec ledger and stream-seat IO — lastOperatorInputAt … _refuseStreamInject

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `lastOperatorInputAt` | box-wide stamp of the last operator input (write, seatSend, seatControl), 0 before any | `this._lastOperatorInputAt` | none | injected-turn-bit.test.js headless-reboot.test.js |
| `_execOwnerFor` | the exec-run owner of a seat name (`{name, born, runs, live}`, `live` the handles of runs whose leader has not exited, by seq), minted when absent or when the held one belongs to an earlier generation of the name | `this._execOwners` | `_execOwnerGone` `_bornFor` | unpinned |
| `_execOwnerGone` | true when an owner no longer stands for its name: replaced, record gone with no live or moving seat, or another `createdAt` | `this._execOwners`, `this._movingNames`, sessions.json record | `_bornFor` | unpinned |
| `_dropExecRuns` | SIGKILLs the process group of each running exec run of a dropped seat (a stopping run only while its leader lives), then drops the owner and rewrites the ledger; from `kill` without `respawn`, `_dropPendingDir`, a bash or clone exit | `this._execOwners`, exec ledger file | `_writeExecLedger` | unpinned |
| `_moveExecRuns` | re-keys the owner on `rename`, after the pending dir moved | `this._execOwners`, exec ledger file | `_writeExecLedger` | unpinned |
| `_runningExecRuns` | every running or stopping run with its seat name and whether its group may still be signalled, pruning owners that are gone | `this._execOwners` | `_execOwnerGone` | unpinned |
| `_deliverExecText` | sends an exec line to the live seat under the owner's name, parks it under the name when none is live, returns false when nobody can get it | `this._execOwners`, PENDING_DIR | `_injectText` `_injectTextPassive` `_dropSuperseded` | unpinned |
| `inFlightExecRuns` | "<seat> run #N (cmd)" for every running exec run, a seat between respawns included | `this._execOwners` | `inFlightExecHolds` | exec-run-lost-restart.test.js exec-run-survives-respawn.test.js |
| `inFlightExecHolds` | the same runs as `{ text, startedAt }`, so a waiting restart can count each run's own hold | `this._execOwners` | `_runningExecRuns` | unpinned |
| `_loadLostExecRuns` | lazily reads the in-flight exec ledger once per process, keeping only well-formed name/seq/cmd rows | `this._lostExecRuns`, REGISTRY_DIR exec ledger file | `_execLedgerPath` | unpinned |
| `deliverLostExecRuns` | on a new host, first ends the group of each ledger row whose pid is alive with the recorded start time (`_reapLostExecRun`, `stream-reap` `reapDecision`; another start time is never signalled), then tells each live seat its in-flight exec run died, records it `lost`, keeps rows for persisted-not-live seats | `this._lostExecRuns`, `this._execOwners`, exec ledger file | `_reapLostExecRun` `_loadLostExecRuns` `_writeExecLedger` `_injectText` | exec-run-lost-restart.test.js |
| `_seatMonitors` | a seat's clodex-monitor records as `{id, st, live}`: `st` null when the file cannot be read, `live` when the watcher pid answers | monitors/<seat>/*.json | none | session-manager.test.js |
| `_seatAwaitsNothing` | true when an idle seat has no running exec run, no live or unreadable monitor record, no parked delivery that will start a turn (a plain passive one does not count), no held or queued delivery, no unconfirmed write, no open draft, dialog, compact, clear or reload; `queued` is how many units of its own the caller already has in the pty queue | none (reads session fields) | `_runningExecRuns` `_seatMonitors` `hasActivePending` `oldestDueRide` `ctxHoldState` `_anyDraftOpen` `_streamHintHeld` | session-manager.test.js |
| `deliverLostMonitors` | on restore, tells each live seat which of its clodex-monitor watches lost their watcher, in one `reboot` DM, and removes their state | monitors/<seat>/*.json | `_seatMonitors` `_deliverMessage` | clodex-monitor.test.js |
| `seatSend` | stream-seat composer send: arms the hint, holds idle delivery on its promise up to STREAM_ARM_WAIT_MS, enqueues as operator | `this._lastOperatorInputAt`, `s._armWait`, `s.outbox` | `_armSubmit` `_awaitArm` `_streamReleaseHeld` `_streamEnqueue` | seat-send-images.test.js session-manager.test.js api-contract.test.js |
| `_awaitArm` | the one arm wait shared by stream and PTY submits: releases on the arm settling or at the cap, and lapses the arm at the cap only when `sentAtCap` says the message leaves then | `s._armWait` | `relayTimer` `relayClear` `arm.lapse` | unpinned |
| `seatControl` | operator stop/compact/clear on a stream seat, refusing while a reload/compact/clear is in flight; wire context cmd over a slash cmd | `this._lastOperatorInputAt`, `s.outbox` | `seatInterrupt` `_executeCompact` `_sendContextCommand` | session-manager.test.js transcript-pull-outbox.test.js api-contract.test.js |
| `_streamEnqueue` | single entry into a stream outbox: delivers at once when idle, unheld and the outbox is empty, else queues operator-first (a `ctxClear` item right after the operator items) with parkKey replace, carrying a resend's parkId, a producer's fallback and an onDivert and drains through `_streamTurnEnd` when idle, unheld and not init-stalled | `s.outbox`, `s.streamBusy`, `s._outboxRev` | `_streamHintHeld` `_streamDeliver` `_streamJoin` `_streamHoldPoll` `_streamTurnEnd` | session-manager.test.js stream-outbox-park.test.js |
| `_parkStreamOutbox` | called by `_createReserved`'s onProcExit before `_cleanup`: re-parks every non-wire, non-operator, non-slash-command outbox item to `pending/<name>` with its parkId, parkKey and born = createdAt, an unproduced producer by its fallback text; logs operator and slash-command drops, dropped images, a producer with no fallback, and the whole outbox when `_dropHeld`; fires the item's onDivert after a park | `s.outbox`, pending store under PENDING_DIR | `parkDelivery` `_nextParkSeq` | stream-outbox-park.test.js |
| `_streamTurnEnd` | end-of-turn drain: marks idle, re-polls while hint-held, else delivers a lone wire item or the joined batch before it | `s.streamBusy`, `s.outbox` | `_streamHintHeld` `_streamJoin` `_streamDeliver` `_streamSent` | unpinned |
| `_onStreamPermission` | records a CLI permission request, raises a permission attention plus ipc line, notifies the OS when the window is unfocused | `s.streamPermissions`, `s._streamPermRev`, `s.needsAttention` | `_setAttention` `_broadcast` `windowForSession` | unpinned |
| `seatPermission` | answers one pending permission request with the operator's choice through the codec's encodePermission | `s.streamPermissions`, `s._streamPermRev`, `s.needsAttention` | `_streamSend` `_setAttention` `_sendToSession` `_releasePermissionHold` | session-manager.test.js renderer-source-pins.test.js api-contract.test.js lead-permission-relay.test.js |
| `listSeatAttention` | one row per live agent seat (not dead, not a clone): name, workspace, agent type, io, the needs-attention fact or null, pending stream permission count | `this.sessions`, `s.needsAttention`, `s.streamPermissions` | none | open-requests-manager.test.js |
| `_onStreamEvent` | stream seat event pump: close tears down holds and reports exit, else decodes one line and dispatches by kind | `s._slashCommands`, `s._streamInitStalled`, `s._toolDrainedInTurn`, `s._resultHold`, `s.turnFailed`, `s._turnInterrupted`, `this._streamFails`, `s._compactInTurn` | `_streamTurnEnd` `_noteStreamFail` `_repointStreamTranscript` `_onStreamToolBoundary` `_onStreamPermission` | session-manager.test.js |
| `_noteStreamFail` | counts failed turns in a row per seat name and conversation id; at STREAM_FAIL_NOTICE_AFTER a team seat sends one notice, urgent to the lead or, with no live lead or a refused or held delivery, as a `stream-fail` host note; a throw is one warn | `this._streamFails`, lead pending store, notifications store | `nextFailStreak` `failNoticeText` `failClassOf` `_streamFailLead` `_gatedDeliver` | stream-fail-notice.test.js |
| `_streamFailLead` | the team's lead session when it is another live, settled, non-stopping seat of the same team, else null | none | `_teamOfOrNull` `_streamStopped` | stream-fail-notice.test.js |
| `awaitTurn` | a Promise for the next turn of a live stream seat, null for any other; the waiter rides `s._turnWaiters` and resolves null at `timeoutMs` | `s._turnWaiters` | none | session-manager.test.js |
| `_resolveTurnWaiters` | on a `result`: builds the turn (`splitTurnText` of the result text, the refs written since the last result, cost, duration, error flag, ts), resolves every waiter, and sends an assistant seat's turn to the remote server | `s._turnWaiters` `s._turnRefs` | `splitTurnText` `_dropTurnWaiters` | session-manager.test.js |
| `_dropTurnWaiters` | resolves and clears every turn waiter with the given turn, null on a close, and drops the pending refs | `s._turnWaiters` `s._turnRefs` | none | session-manager.test.js |
| `_repointStreamTranscript` | keeps run/<name>/transcript on the live stream transcript: record mode links the reported path, claude mode relinks to <sid>.jsonl | run/<name>/transcript symlink, `s._repointSkipLogged` | `_claudeTranscriptPath` `linkTranscript` `streamFor` | session-manager.test.js |
| `_refuseStreamInject` | true (with a warn and 80-byte preview) when a stream seat is dead or streamless so callers drop the inject; false for PTY | none | none | unpinned |

### Invariants

- `_streamEnqueue` is the only way into `s.outbox`, and it attaches onSend, produce, parkKey, parkId, fallback and onDivert as non-enumerable properties so `seatOutbox` snapshots never carry them.
- A resend or urgent dm to a stream seat claims its parked file before `_streamEnqueue`; the durable copy is restored only by `_parkStreamOutbox` re-parking the item under the same parkId and parkKey if the seat dies first. Claiming in onSend instead would leave the file for a parked drain to deliver alongside the outbox copy.
- `_streamTurnEnd` always delivers a wire item alone, never joined with queued text.
- `_streamTurnEnd`, `_streamEnqueue` and `_streamReleaseHeld` all consult `_streamHintHeld`, so a hint arm still in flight holds idle delivery on every drain path, bounded by HINT_HOLD_MAX_MS.
- `_loadLostExecRuns` and `_writeExecLedger` keep the exec ledger at the REGISTRY_DIR root, not under run/<name>/, so it survives the per-seat exit cleanup that `deliverLostExecRuns` must outlive.
- `seatSend` and `seatControl` stamp `lastOperatorInputAt` only after validating the seat and the command.

### Hazards

- `_streamTurnEnd` and `_streamEnqueue` call `_streamSent` whether or not `_streamDeliver` succeeded, so an item whose encodeUser yields nothing is consumed and its onSend still fires.
- `seatPermission` clears attention of ANY kind when the last request is answered, while its stale branch and `_dropStreamPermissions` clear only kind permission, so an unrelated attention can be wiped.
- `_onStreamEvent` calls `_repointStreamTranscript` gated only on transcriptPath and passes sessionId unchecked, so a claude-mode seat whose init lacks an id relinks to undefined.jsonl.

## Operator input, drafts, voice and focus — write … resize

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `write` | operator keystrokes into a PTY seat: for human input on a live PTY seat stamps clocks, tracks paste/submit edges, ends a pending submit nudge and the stuck marker, clears attention, folds the draft; a submit whose final arm is in flight queues itself and later bytes in `s._enterHeld` | `this._lastOperatorInputAt`, `s.lastUserInputTs`, `s.lastUserSubmitTs`, `s._inPaste`, `s._injectStuck`, `s.needsAttention`, `s._enterHeld` | `_foldDraft` `_awaitArm` `_releaseEnter` `_setAttention` `_clearSubmitNudge` `isHumanPtyInput` | hint-arm.test.js injected-turn-bit.test.js dictated-draft-protection.test.js |
| `_releaseEnter` | ends a PTY Enter hold: writes the held Enter chunk, then replays every byte queued behind it through `write`, re-queuing the rest when a replayed Enter opens a new hold | `s._enterHeld` | `write` | unpinned |
| `_foldDraft` | carries the PTY draft as line-editor state and drives the hint arm: disarm on clear, submit on Enter (returning the arm's landed value), onDraft otherwise | `s._draftState`, `s._draft` | `foldDraft` `_armSubmit` `_armCtx` | unpinned |
| `_armSubmit` | submit edge shared by PTY and stream seats: final onDraft plus onSubmit, retires the selection queue, returns the arm's landed value | none (hint-arm and selection-arm module state) | `_armCtx` `_sendToSession` | unpinned |
| `_armCtx` | the one hint-routing context {agent, base, route, incarnation} every hint path is built from; selection-arm drops a register of another incarnation | none | `resolveProxyBase` | hint-arm.test.js selection-arm.test.js session-manager.test.js |
| `noteVoiceRecording` | renderer's level report that a recorder is lit: stamps seat and box, stops narration on the rising edge | `s.lastVoiceRecordingTs`, `this._lastVoiceRecordingTs` | `speaker.interruptForRecorder` | speaking-defers-inject.test.js spoken-replies.test.js |
| `noteFocusedSession` | a window's report of which seat it shows: always updates tap routing, moves the mic only from the focused window of a frontmost app | `this._focusedSession`, `this._micTarget` | `_setMicTarget` | external-tap-trigger.test.js spoken-replies.test.js |
| `_voiceRoute` | the single decline table for voice verbs: named or focused seat, refusing missing, dead, voice-off or windowless seats | none | `voiceModeFor` `windowForSession` | external-tap-trigger.test.js |
| `voiceTap` | external wake-word entry: routes to a seat, takes the mic for it, raises its window when needed, sends the tap frame | `this._micTarget` | `_voiceRoute` `_setMicTarget` `_sendToSession` | external-tap-trigger.test.js |
| `resize` | resizes a live PTY, logs only on a changed size/requester key, and tells the remote server | `s._lastLoggedResize` | `getRemoteServer` | peer.test.js drawer-pty.test.js |

### Invariants

- `write` folds the draft only inside the isHumanPtyInput gate, so injected dm, nudge and ticket text never reaches the hint accumulator.
- `_foldDraft` is never awaited and swallows every error; the only hint work that stands between a keystroke and the PTY write in `write` is a submit's final arm, held by `_awaitArm` for at most PTY_ARM_WAIT_MS.
- `_armCtx` is the only place a hint base is resolved, using the live pref as a boolean and the spawn-captured base as the value, and preferring the exact proxyAgent route over the glob.
- `_setMicTarget` is the only writer of the microphone target, and `voiceTap` calls it only after every `_voiceRoute` decline and before both the raise and the frame.
- `noteVoiceRecording` keeps its own per-seat field plus a box-wide copy and computes the rising edge before stamping, so the lastUserInputTs readers are untouched.
- `voiceTap` raises its window (show then focus) when the caller asks or the app is backgrounded, after the retarget and before the frame, so no path arms the recorder in a background app without raising first.

### Hazards

- `noteFocusedSession` moving the microphone on a per-window report without both box-wide focus facts would retarget dictation to a seat the operator cannot see.
- `_voiceRoute` falls back to the focused seat only on an absent target; `voiceSelect` must keep its own empty-name check or an unset shell variable arms a seat nobody named.

## kill, destroy, archive, rename: the record-droppers — kill … rename

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `kill` | user-initiated stop of a live seat that also DROPS its persistence record before the process dies and announces `retired` to the team; `respawn`, passed by `restartSession`, `_coldRespawn` and `applySessionArgs` (engine.js), keeps the record and skips the announce; a no-op on a seat not in the map; `endHold`, passed only by the peer killSession in remote-wiring.js, also disarms its keep-warm hold, which a restart's kill must not | `s._userKilled`, `s._respawning` (set on a respawn kill so onProcExit skips `_handSeatGone`; cleared by the catch arms of `restartSession`, `applySessionArgs` and `_coldRespawn` on a timed-out exit wait), `s._sigkillTimer` (cleared in onProcExit), sessions.json record, proxy spawner-hint row | `endHold` `_notifyComposition` `_procPid` `sigkillPid` `reapPtyDescendants` | session-manager.test.js session-forget-ipc.test.js reap-seat-descendants.test.js sigkill-pid-guard.test.js keepwarm-delete-disarm.test.js |
| `_waitForExit` | polls `this.sessions` every 100ms up to 8s and reports whether the seat left the map | `this.sessions` | none | session-rename.test.js session-move.test.js session-move-peer.test.js session-manager.test.js |
| `destroy` | end a seat for good: kill it, remove the worktree its record names, then drop record and seat dir only when nothing is stranded; disarms the seat's keep-warm hold on every path, kept tree included | sessions.json record, keep-warm hold, REGISTRY_DIR seat dir, worktree on disk | `_markDropHeld` `kill` `_waitForExit` `_settleInjectQueue` `clearHintForRecord` `_holdSidFor` `_disarmHoldFor` `gitWorktree.removeWorktree` `_dropPendingDir` | worktree-restart-preserve.test.js session-manager.test.js keepwarm-delete-disarm.test.js purge-workspace-worktree.test.js |
| `archive` | stop a live seat but KEEP its record stamped archivedAt, so the row resumes with --resume; disarms its keep-warm hold | `s._archived`, sessions.json archivedAt, keep-warm hold | `endHold` `_notifyComposition` `sigkillPid` `reapPtyDescendants` | reap-seat-descendants.test.js sigkill-pid-guard.test.js keepwarm-delete-disarm.test.js |
| `_assistantPolicy` | the persisted record iff its `class` is `'assistant'`, else null; the by-name class test for sleep, wake, the sweep, the dm gate and the reminder (live seats read `s._assistant`) | none (reads sessions.json) | none | unpinned |
| `sleep` | stop an awake assistant to a brief: refuse a non-assistant or a seat not live or already archiving, defer a mid-turn seat to its result via `s._sleepRequested`, else `_sleepNow` | `s._sleepRequested` | `_assistantPolicy` `_sleepNow` | session-manager.test.js |
| `_sleepNow` | write `brief.md` from the transcript tail, `sleep.briefTail` turns when it is 1-50 (a null brief keeps the old file), fold cost, add the awake period since `awokeAt` to `cost.awakeMs`, stamp asleepAt/sleepReason, clear the sessionId, then `archive` | seat-dir brief.md, sessions.json asleepAt sleepReason cost sessionId | `composeBrief` `_foldSeatCost` `archive` | unpinned |
| `wake` | single-flight per name: concurrent callers share one in-flight `_wakeNow`, the slot clears when it settles | `this._wakesInFlight` | `_wakeNow` | session-manager.test.js stream-seat-restart.test.js |
| `_wakeNow` | respawn a sleeping assistant fresh; a live seat answers awake and cancels a deferred sleep: wait out a seat still closing, make room under the template's `sleep.maxAwake` (503 when none), unarchive, clear the sleep stamps, count `wakes`, stamp `awokeAt`, `restartSession` fresh (resuming the record's `sessionId` when it has no `asleepAt`) and then release the room, then sends the window the `_reattachAction` context-action so the archived row turns live; a record removed during either await answers `gone` without writing; a failed restart re-archives and restores the stamps only on a record that still exists | sessions.json archivedAt asleepAt sleepReason wakes awokeAt | `_assistantPolicy` `_waitForExit` `makeAwakeRoom` `restartSession` `releaseAwakeRoom` `_reattachAction` | session-manager.test.js |
| `_awakeAssistantRows` | `{ name, activityTs, busy }` for every live, unarchived seat flagged `s._assistant` whose record is an assistant of the given template (`null` matches only `null`); busy is mid-turn, thinking, queued outbox or a pending permission | none | none | session-manager.test.js |
| `makeAwakeRoom` | count live rows plus names granted room but not yet live; below the cap reserve the holder and answer null; at it, reserve and sleep the idlest non-busy awake assistant (reason `evicted`), or answer the 503 at-capacity refusal | `this._awakeReserved` | `_awakeAssistantRows` `pickMaxAwakeVictim` `_sleepNow` | session-manager.test.js |
| `releaseAwakeRoom` | drop a holder's reservation once its wake or create settled | `this._awakeReserved` | none | session-manager.test.js |
| `startAssistantSweep` | arm the unref'd idle-sweep interval once | `this._assistantSweepTimer` | `_assistantSweep` | unpinned |
| `_assistantSweep` | idle-clear every live non-clone stream seat, then sleep every assistant one `idleDecision` calls idle | none | `_idleClearTick` `idleDecision` `sleep` | session-manager.test.js |
| `_idleClearTicketBound` | whether an open ticket on the seat's team board is bound to it; an unreadable board counts as bound | none | `_teamOfOrNull` `_openTicketsFor` | session-manager.test.js |
| `_teamFreshTicket` | the id of a ticket that keeps a seat from a fresh restart: open and assigned to it (or to the role it fills), started or not, or pinned on its record and not closed out; an unreadable board throws | none | `_ownRowFilter` `_teamLiveSeatNames` `_ticketAssigneeSeat` `_openTicketsFor` | team-fresh.test.js |
| `_teamFreshRefusal` | every check of `[agent:team fresh <seat>]` in one synchronous step: the first refusal key with its sentence, or the live seat and its record | none | `_teamOfOrNull` `_teamLiveSeatNames` `_teamFreshTicket` `_streamStopped` `_ctxHoldReason` `_runningExecRuns` | team-fresh.test.js |
| `_teamFresh` | answer the lead's `[agent:team fresh <seat>]`: refuse, or `restartSession` fresh directly after the checks with no await between, then one reply and one log line | none | `_teamFreshRefusal` `_sendRespawnFailed` `_reattachAction` `_injectText` | team-fresh.test.js |
| `_idleClearTick` | clear a seat with a valid `idleClear` once `idleClearDecision` says so, stamping `lastClear` | `s._idleCleared`, `s._idleClearSkip`, `lastClear` | `idleClearDecision` `seatControl` `_idleClearTicketBound` | session-manager.test.js |
| `_stopStream` | stop a headless seat: reap the CLI's descendants in any process group, then stream kill | `s._streamStopping` | `reapPtyDescendants` | stream-stop-reap.test.js |
| `_stopForRespawn` | the record-keeping stop shared by rename, move and moveToPeer: `_stopStream`, or captured-pid SIGKILL timer plus descendant reap | none (the process only) | `_stopStream` `sigkillPid` `reapPtyDescendants` | unpinned |
| `rename` | give a seat a new name: refuse ticket/assignee seats and collisions, stop it, move name-keyed state, respawn with --resume | `this._movingNames`, `s._moving`, sessions.json key, seat dirs, pending/<name>, library/memory-loadlog/<name>.jsonl, team lead pointer, roster row | `_stopForRespawn` `_waitForExit` `rehomeOrphans` `_claimEntries` `_renameDirs` `renameSeatRow` `create` | session-rename.test.js |

### Invariants

- `kill` calls getPersistence().remove() unless `respawn` (restartSession, _coldRespawn, applySessionArgs) is set, agent or bash, before the pty dies, so a killed agent's record is gone and the bash drop gate `exitDisposition` feeds in the exit handler only suppresses a redundant second remove.
- `kill` returns at its `if (!s) return;` before its remove, so on an already-dead seat only `destroy` drops the record; without that own drop the worktree goes and the record naming it stays.
- `destroy` drops the record per return, never up front: the no-worktree and worktree-removed returns drop it, the `_waitForExit` timeout return (process still running, tree kept, `ok: false`), the `beforeRemove` keep return (`kept: true`, awaited after exit and before removeWorktree) and the removeWorktree failure return keep it (each re-upserting it archived for a live seat whose record `kill` already removed).
- `destroy` decides held mail by arm: the no-worktree arm calls `_markDropHeld` before `kill`, so held injects are dropped at exit, because its seat dir goes without waiting for the exit; the worktree arm never marks, so `_cleanup` re-parks them into `pending/<name>`, which the remove arm's `_dropPendingDir` deletes with the seat and every keep arm leaves for a resume. The worktree arm awaits `_settleInjectQueue` after a successful `_waitForExit` and before `beforeRemove`, so a re-park landing during the settle precedes both `removeWorktree` and `dropSeatDir`.
- `destroy` is the only route that ends a seat for good; restart paths call `kill` on purpose because they recreate the same seat, so worktree removal must never be folded into `kill`.
- `archive` keeps the record stamped archivedAt and sets `s._archived` without touching `s._userKilled`, so `exitDisposition` treats the exit as expected and the record survives.
- `rename`, `move` and `moveToPeer` stop through `_stopForRespawn`, never `kill`, because the record is exactly what they must keep.

### Hazards

- The full record-dropper set is docs/sessions.md's "Every record-dropper" list (not re-copied here so it cannot drift); `kill` and `destroy` are the two that live in this file, and a new getPersistence().remove() call site outside that list is a record dropped where nobody expects one.
- `destroy` on a live seat relies on `kill` having already cleared the proxy hint, since its dropRecord is a no-op when the seat was live.
- `rename` spells out the 26-argument `create` call a third time (with `move` and `moveToPeer`), so a new `create` parameter must be added to all three or a respawn silently drops it.

## move, moveToWorkspace, moveToPeer — move … moveToPeer

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `move` | re-home a seat to a new local cwd: stop it, rewrite cwd, unarchive, respawn with --resume, announce a team change | `this._movingNames`, `s._moving`, sessions.json cwd and archivedAt | `_stopForRespawn` `_waitForExit` `create` `_notifyComposition` | session-move.test.js session-rename.test.js |
| `moveToWorkspace` | reassign a seat (live or archived) to another workspace window with no kill or respawn; the old window always gets moved-out | sessions.json workspaceId, `s.workspaceId` | `windowForWorkspace` `session-restore.liveSnapshotFor` `archivedSnapshotFor` | session-move-workspace.test.js session-move.test.js |
| `_moveBadSegment` | pre-flight: the refusal sentence for the first seat-kind or pending/ relative path a peer would refuse (a segment outside the charset, or a seat/messages/ entry that is not a depth-1 message name), else null | none | `seatRelFiles` | unpinned |
| `_moveRecord` | the record shipped to a peer: cwd set to the far cwd, MOVE_TO_PEER_OMIT keys removed, account carried by label | none | `getAccounts.labelFor` | unpinned |
| `_moveShipment` | the file manifest for a peer move: transcript, every non-run seat kind, pending/<name>, memory load log, reminder rows | none | `seatRelFiles` `getReminders.listForAgent` | session-move-peer.test.js |
| `_moveSizeRefusal` | the refusal sentence (total, cap and largest file in MiB, and the context-clear remedy) when a shipment exceeds the receiver's cap, else null | none (reads fs) | `moveFileBytes` | session-move-peer.test.js |
| `moveToPeer` | refuse an assistant record; ship a Claude seat's conversation and state to a peer, then keep a local archived backup stamped movedTo; respawn here if refused and it was live here | `this._movingNames`, `s._moving`, sessions.json movedTo and archivedAt | `_moveRecord` `_moveShipment` `_stopForRespawn` `create` | session-move-peer.test.js session-move.test.js preserve-census.test.js |

### Invariants

- `move` and `moveToPeer` refuse a second call for a name held in `this._movingNames` for the whole call, not off the live `s._moving`, because a not-live record has no session to carry that flag.
- `move` keeps the record and rewrites only cwd (clearing archivedAt), and its `create` catch arm clears the archive stamp a second time because re-upserting the pre-move snapshot brings it back.
- `moveToWorkspace` sends session:moved-out to the OLD window directly through `windowForWorkspace`, never via `_sendToSession`, which resolves the window from the new workspaceId.
- `moveToWorkspace` builds the session:moved-in row with the same liveSnapshotFor or archivedSnapshotFor that session-restore uses, so the moved row and a restored row cannot drift.
- `moveToPeer` on success stamps movedTo and archives the record, never deleting it, so this box keeps the backup and a click resumes a fork.
- `moveToPeer` makes every refusal (sessionId shape, `_moveBadSegment`, transcript lookup, far importBegin probe) before the pty is touched, so a refusal costs no kill.

### Hazards

- `_moveBadSegment` and `_moveShipment` walk the same kind list (SEAT_KINDS minus run, plus pending/); widening one without the other lets a peer refuse a file mid-ship.
- `moveToPeer` composes the transcript path from claudeHome() with no account dir, while `_moveRecord` knows the seat may run under another CLAUDE_CONFIG_DIR, so a non-live seat on another account can fail with transcript not found.
- `moveToPeer` never calls importAbort when importShip returns ok false, unlike its exit-timeout and throw arms, so the peer may keep a stranded staged import.

## Prompt, team block, roster and restart plumbing — clearHintForRecord … _accountForWireAgent

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `clearHintForRecord` | clears the proxy spawner-hint row a dropped record set, for exits with no live session to read spawnerHintSet from | remote proxy hint table (via HTTP) | `resolveProxyBase` `ProxyClient.spawnerHint` | session-forget-ipc.test.js |
| `_teamBlockFor` | the team half of the IPC prompt (team block plus role prompt unless it rides as system file), reporting a missing role prompt | none (reads team.json and prompt files each call) | `_teamOf` `formatTeamBlock` `matchSeatRole` `readSystemPromptBody` | prompt-refresh-recipe.test.js team-prompt-dir.test.js team-preflight.test.js resolve-seat-shape.test.js |
| `_realIpcFor` | the one recipe for append-prompt bytes, built from the recipe captured at create() plus a freshly resolved team block | none | `_resolveExecDefs` `buildIpcPrompt` `mergeClaudeSystemPrompt` | prompt-refresh-recipe.test.js plugin-scope.test.js team-prompt-dir.test.js |
| `_systemFileBody` | the text of a system prompt file, null when there is none or it cannot be read | none (reads the file) | none | unpinned |
| `_liveSystemBody` | the present system prompt body of a live claude seat, resolved from its persisted stem and captured plugins; null on any failure | none (reads the prompt file) | `_systemFileBody` `resolveSystemPromptFile` | unpinned |
| `refreshPrompt` | at a clear or compact of a live claude seat, re-stages the snapshot-to-current prompt gap and the system prompt file change as one delta without rewriting append-prompt.md | staged delta under run/<name>/, shadow log | `_teamBlockFor` `_realIpcFor` `_snapshotBlockFor` `_liveSystemBody` `restageAtReset` | prompt-refresh-recipe.test.js prompt-regen-at-clear.test.js prompt-regen-at-compact.test.js prompt-snapshot-baseline.test.js |
| `teamNameOf` | the team name of a seat (name + cwd), or null, swallowing resolver throws | none | `_teamOf` | unpinned |
| `teamNameFor` | cwd-first spelling of `teamNameOf`, kept for session-restore and ipc-handlers callers | none | `teamNameOf` | session-move.test.js session-restore.test.js session-manager.test.js |
| `_teamLiveSeats` | {name, label} for every live agent seat on the given team (by `_teamOf`), or under a solo board's root, with a warmth label | `this.sessions`, `this._proxyPoller` | `_teamOf` `_projectRootFor` `peerStatusLabel` | session-manager.test.js |
| `composeRosterFor` | a seat's roster body, reading cwd from persistence when the seat is not in the map yet; null when teamless | sessions.json (read) | `_teamOf` `formatRoster` `_teamLiveSeats` `_seatGrants` `_isEphemeralSeat` | session-manager.test.js |
| `_isEphemeralSeat` | true when the seat's persistence record marks it ephemeral; read lazily by composeRosterFor, _injectRoster, _settleBoot | sessions.json (read), `session._ephemeralSeat` (memo) | none | session-manager.test.js |
| `_stripClaimedTree` | a pre-kill snapshot with its worktree pointer removed iff a different live seat now holds that checkout | none | `_ticketTreeHolder` (team-tickets) | preserve-across-restart.test.js |
| `resumeCwdOf` | the cwd to resume a record in, falling back to the worktree's main (and rewriting the record) when the tree is gone | sessions.json cwd and worktree | none | resume-cwd-tree-fallback.test.js session-restore.test.js |
| `_dropRosterSent` | clears a record's `rosterSentAt` after a respawn kill, so a fresh restart or a cold respawn re-delivers the roster as the removed record used to | sessions.json rosterSentAt | none | createdat-restart.test.js |
| `_reattachAction` | the `reattach` context-action payload (name, type, cwd, live backend, noWire, io) the respawn paths send the window | none | none | session-manager.test.js |
| `_preserveAcrossRestart` | after kill() and before create(), upserts a stub re-seeding caller-named fields plus ALWAYS_PRESERVE from the pre-kill entry | sessions.json record | `_stripClaimedTree` | preserve-across-restart.test.js preserve-census.test.js keepwarm-restart-preserve.test.js createdat-restart.test.js |
| `_injectRoster` | claude: parks the roster passively, re-bakes the digest, stamps rosterSentAt; others: stash the team ref for `_settleBoot` | `session._pendingRoster`, sessions.json rosterSentAt | `_deliverPassive` `_rebakeDigest` `_markRosterSent` `_isEphemeralSeat` | session-manager.test.js |
| `_settleBoot` | closes the boot window: delivers a stashed roster rendered fresh (stamping on write), then replays tickets | `session._bootSettling`, `session._pendingRoster` | `_deliverMessage` `_markRosterSent` `_teamLiveSeats` `_isEphemeralSeat` | session-manager.test.js ticket-replay.test.js |
| `_notifyComposition` | sends a passive composition delta to the team lead only and re-bakes the digest of every other live claude teammate; a seat the manifest cannot place (no role) is not an event | teammates' digest files, lead pending store | `_deliverPassive` `_rebakeDigest` `formatCompositionDelta` | session-manager.test.js session-move.test.js reap-seat-descendants.test.js |
| `modelFor` | a seat's effective model from its persistence record, or empty string | sessions.json (read) | `_settingsModelResolver` `effectiveModel` | unpinned |
| `accountFor` | the account label for a seat's CLAUDE_CONFIG_DIR (a probe answers with its parent's label), or default | `this.sessions`, sessions.json (read) | `_accountResolver` | probe-account.test.js |

### Invariants

- `_realIpcFor` is the single recipe shared by create() and `refreshPrompt`, and `_teamBlockFor` the single team-block assembly, because a second copy drifts and stages a phantom delta at every reset.
- `_teamBlockFor` is deliberately not cached, so a team.json or role-prompt edit lands at the seat's next context reset, and it reports a missing role prompt instead of blocking the spawn.
- `refreshPrompt` never rewrites append-prompt.md and refuses a seat with no captured promptRecipe rather than rebuilding one from the persistence entry.
- `_preserveAcrossRestart` carries ALWAYS_PRESERVE (sessionIds) whether or not a caller names it, and counts the seed after `_stripClaimedTree` so a bare name never manufactures a record.
- `_stripClaimedTree` strips only for a live holder other than the seat itself, keeps the pointer on any throw, and is the path every pre-kill snapshot write-back (rename, move, moveToPeer, restart catch arms) runs through.
- `_settleBoot` stamps rosterSentAt only from the write callback and replays tickets outside the roster guard, so a resumed seat with no pending roster still gets its replay.

### Hazards

- `clearHintForRecord` must run before the record is removed and keep its spawnerHintSet gate, or a blind clear wipes an operator's out-of-band /_hint override.
- `_preserveAcrossRestart` returns before the ALWAYS_PRESERVE loop when fields is not an array, so a caller omitting the list loses sessionIds although ALWAYS_PRESERVE exists to carry them.
- `_injectRoster` writing actively into a booting non-claude TUI leaves the roster as an unsubmitted draft; only the stashed team ref rendered by `_settleBoot` is safe.
- `_stripClaimedTree` guards the kill-to-exit window in which a seat restarting through `applySessionArgs({restart:true})` is live but named by no record; a wholesale snapshot write-back there puts a second record on a tree another seat is committing in.

## Snapshots, list, workspace queries and the voice engine — list … killVoiceEngine

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `list` | renderer row for every live session (type, pid, voice, effort, posture, team, role, ticket badge, activity, account, model, pending count) | `this.sessions`, `sessions.json` via getPersistence().list, tickets store, per-call memo Maps | `_teamLiveSeatNames`, `_procPid`, `accountFor`, `modelFor` | session-manager.test.js team-seat-rows.test.js ipc-unscoped-listing.test.js accounts-session.test.js |
| `listForWorkspace` | `list` rows filtered to one workspace, live sessions only | `this.sessions` | `list` | workspace-delete-orphans.test.js workspace-count-suffix.test.js session-manager.test.js |
| `savedForWorkspace` | the workspace's persisted rows with no live session (archived or saved-not-running), the count the Delete Workspace confirm shows | `sessions.json`, `this.sessions` | getPersistence().listForWorkspace | workspace-delete-orphans.test.js workspace-count-suffix.test.js |
| `worktreeCountForWorkspace` | how many of the workspace's live seats and saved records carry `worktree.path`, the worktree count the Delete Workspace confirm shows | `sessions.json`, `this.sessions` | `listForWorkspace`, `savedForWorkspace`, getPersistence().get | workspace-delete-orphans.test.js |
| `_settleInjectQueue` | await a seat's inject queue `settled()` before `destroy`, `purgeWorkspace` or `rename` moves or removes pending mail; a no-op on a missing queue, a settle error swallowed | none | `queue.settled` | purge-workspace-worktree.test.js |
| `_keepIfDirty` | `destroy` `beforeRemove` hook: keep a tree `isDirty` reports dirty (why `uncommitted work`) or cannot inspect (why the error) | none | gitWorktree.isDirty | purge-workspace-worktree.test.js |
| `purgeWorkspace` | Delete Workspace teardown: first disarm each sid held by the workspace's unforked live seats or its records with no live session, unless a live seat or qualifying record outside the workspace shares it; then send every name whose record carries `worktree.path` through `destroy` with `_keepIfDirty` (a dirty or uninspectable tree, or one it cannot remove, leaves the record archived, re-homed to the default workspace by `_rehomeKept`, and listed in the returned `kept`), kill the other live seats (`kill` drops their records; their seat files go by the record read before the kill) and drop only the records with no live session, clearing each one's hint, seat files and pending dir; a record tagged with the workspace whose seat is live in another workspace is kept | `sessions.json` (remove), proxy hint table, keep-warm holds, `this.sessions` | `listForWorkspace`, `savedForWorkspace`, `_holdSharedOutside`, `_disarmHoldFor`, `destroy`, `_keepIfDirty`, `_rehomeKept`, `_markDropHeld`, `kill`, `clearHintForRecord`, getPersistence().remove, `_bindHold`, `forgetSeatFiles`, `_dropPendingDir` | workspace-delete-orphans.test.js keepwarm-delete-disarm.test.js purge-workspace-worktree.test.js |
| `livePids` | set of PTY pids (stream pids for stream-io seats) across live sessions | `this.sessions` | none | unpinned |
| `pendingCountFor` | parked-DM count for a live claude seat, 0 for anything else | pending store under PENDING_DIR | countPending | compact-indicator.test.js session-restore.test.js |
| `killAll` | app-quit teardown: set quitting, mark every seat shutting down, reap PTY descendants from one ps snapshot, kill every PTY or stream, SIGKILL the group of every recorded running exec run (`_endExecRunsOnQuit`) and the voice engine | `s._shuttingDown`, module appQuitting flag | `_endExecRunsOnQuit`, reapFromSnapshot, `killVoiceEngine` | session-manager.test.js voice-engine.test.js spoken-replies.test.js |
| `ensureVoiceEngine` | the live voice engine once ready, or the single in-flight spawn joined or started | `this._voiceEngine`, `this._voiceEnginePending` | `_spawnVoiceEngine` | voice-engine.test.js |
| `_spawnVoiceEngine` | spawns the box-wide `claude` voice-engine PTY, registers it as a wire voice sink, resolves once its prompt mark goes quiet or the boot cap fires | `this._voiceEngine`, wire agent VOICE_ENGINE_NAME, engine.promptWaiters | `_ensureWire`, `windowForWorkspace`, `_voiceEngineSelfStopped`, `voiceEngineTimings` | unpinned |
| `killVoiceEngine` | drops the box-wide voice engine: nulls the field, kills its PTY, unregisters its wire agent | `this._voiceEngine`, `this._wire` | none | voice-engine.test.js |

### Invariants

- `purgeWorkspace` tears a workspace down over persistence, not the live map, because an archived seat is never spawned and so never appears in `listForWorkspace`.
- `purgeWorkspace` calls `clearHintForRecord` before each remove, since dropping the record is the last moment the proxy route id is knowable and the spawner-hint override (`ProxyClient.spawnerHint`, not the `/_hints` registry, whose entries carry `ttl_s`) has no TTL.
- `list` resolves a seat's role once per call and reuses it for the ticket badge, so the badge and the row's role cannot disagree about which role a seat holds.
- `list` leaves role and ticket null for non-agent sessions by construction, since a bash session has no registry entry and cannot hold a role.
- `ensureVoiceEngine` keeps exactly one engine per box by sharing the in-flight `_spawnVoiceEngine` promise and clearing it in finally.

### Hazards

- `purgeWorkspace` is a record-dropper behind the Delete Workspace… menu: it calls getPersistence().remove on every row tagged with the workspace that has no live session, archived and saved rows included, with no undo.
- `list` keys its ticket badge on the seat's `_teamOf` team, while `_projectRootFor` says a solo seat's board is the repo root, so a teamless seat's open ticket may be missing from first paint.
- `killAll` calls s.stream.kill() and reapFromSnapshot outside any try, so a throw for one seat skips every later seat's kill and `killVoiceEngine`.
- `_spawnVoiceEngine` sends pty-data straight to a window's webContents, so any use of a window handle beyond webContents.send there breaks web-host clients only at runtime.
- `list` must keep its live-seat lookup memoized per team and built from its own per-seat memo, because it runs per session times ticket and a second resolution could disagree with the row's own.

## _cleanup, PTY output scan, activity, attention and compaction — _cleanup … _firePostClearContinuation

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_cleanup` | the entry every teardown calls: runs `_cleanupSeat` as the `seat end` span, so a slow teardown is named in the stall line | `this.sessions` | `_cleanupSeat`, loopWork.span, loopWork.run | loop-stall.test.js open-requests-manager.test.js session-manager.test.js dm-delivery-latch.test.js ipc-prompt-cache-rework.test.js wire-spill-shown-store.test.js |
| `_cleanupSeat` | tears down every per-seat timer, watcher, wire registration, hook file and map entry once the process exits, so nothing fires into a same-named successor; clears a held needs-attention fact before the map delete so its open-request row leaves | `this.sessions`, `s.needsAttention`, ~20 `s._*Timer` fields, `s._compactPending`, `s._postClearContinuation`, `this._intentDeduper`, `this._activity`, `this._reportCache`, `this._transcriptWatches` | `_onCompactEnd`, `_armCtx`, `_setAttention`, registry.unregister | loop-stall.test.js transcript-watch-release.test.js |
| `_scanPtyOutput` | line-at-a-time intent scan over raw PTY output (the non-transcript path), handing each parsed intent except escape and end to the router | `session.lineBuffer` (tail capped at 64KB) | parseIntent, `_handleIntent` | session-manager.test.js |
| `_emitActivity` | the single activity-edge sink: stamps state, clears turn latches on a non-idle edge, flushes held injects and drains mail on idle, notifies renderer, remote and OS | `s.activityState`, `s._idleMidTurn`, `s.activityTs`, `s._turnStartedAt`, `s.lastMainStop`, `s._specUnconfirmed`, `s._bootNudgeTimer`, `s._injectStuck`, `s._reviewStartTimer`, reads `s.turnFailed` | `_clearDmConfirm`, `_clearSubmitNudge`, `_clearInjectStuck`, `_setAttention`, `_maybeFlushInjectQueue`, `_drainPendingAtIdle` | session-manager.test.js dm-delivery-latch.test.js jsonl-activity-turnend.test.js ticket-replay.test.js |
| `_onAttention` | classifies a hook notification (idle dropped), sets attention, broadcasts it and OS-notifies when the owning window is unfocused | `session.needsAttention` | `_setAttention`, `_broadcast`, notifyOS | compact-indicator.test.js |
| `_setAttention` | sets the seat's attention and fans it out: seat window, broadcast, remote server, tray, inject-queue flush on clear, permission inbox note, then the injected onAttention tap | `session.needsAttention` | `_sendToSession`, `_broadcast`, `_maybeFlushInjectQueue`, `_notePermissionInbox`, onAttention | deliver-as-operator.test.js |
| `_notePermissionInbox` | builds a permission dialog's inbox note and raises it at once, or after 3 minutes when the lead dm was delivered; `_settlePermNotes` cancels or closes it when the dialog ends | `session._permInboxTs`, `session._permNotes`, `session._permLeadTold` | `_raisePermNote`, `_seatTicketLead` | lead-permission-relay.test.js |
| `_onCompactStart` | on every PreCompact re-arms the compacting valve; on the first sets the compacting state and announces compact started | `session.compacting`, `session._compactingValveTimer` | `_onCompactEnd`, `_sendToSession` | compact-indicator.test.js |
| `_onCompactEnd` | idempotently clears compacting and removes the ctxwarn file; outside exit appends a capped notice, bumps the rev and announces compact finished on done | `session.compacting`, `session._compactNotices`, `session._compactNoticeRev` | `_sendToSession`, `_broadcast` | compact-indicator.test.js |
| `_onCompactDone` | the SessionStart(compact) and stream compact end signals: ends compacting, and runs the whole compact-landed handler when a kept text has no armed transcript watch left to deliver it | `session._compactKept`, `session.sentinel` | `_onCompactEnd`, `_fireCompactContinuation` | compact-valve.test.js |
| `_onStreamCompactFailed` | a stream seat's failed compact_result ends an in-flight compact at once as failed and injects its continuation, in flight or kept; with none, releases the guard | `session._compactContinuation`, `session._compactKept`, `session.compacting`, `session._compactGuard`, `session._compactTyping` | `_onCompactEnd`, `_releaseCompactGuard`, `_injectCompactContinuation`, `_broadcast` | session-manager.test.js compact-valve.test.js |
| `_fireCompactContinuation` | compact-landed handler: ends compacting, resets memory and hint ledgers, then cold-respawns or re-stages and injects the continuation | `session._compactContinuation`, `session._compactKept`, `session._compactGuard`, `session._compactValveTimer` | `_compactRegen`, `refreshPrompt`, `_injectCompactContinuation`, `_releaseCompactGuard` | session-manager.test.js handoff-spill.test.js prompt-regen-at-compact.test.js compact-indicator.test.js compact-valve.test.js |
| `_takeCompactText` | takes the continuation to deliver, in flight before kept, clearing both; the kept time is returned only for a kept text | `session._compactContinuation`, `session._compactKept`, `session._compactKeptAt` | — | compact-valve.test.js |
| `_dropCompactKept` | discards a kept text and logs why with its length only | `session._compactKept` | — | compact-valve.test.js |
| `_injectCompactContinuation` | after COMPACT_CONTINUATION_DELAY types a compact continuation past the hold, then releases the guard once it settles; nothing on a dead session | `session._compactGuard`, `session._compactTyping` | `_handoffText`, `_injectText`, `_releaseCompactGuard` | compact-valve.test.js |
| `_injectHoldReason` | the predicate every inject checks: compact-window, clear-window or reload-window (`_ctxHoldReason`), codex-prompt (a Codex startup-prompt block), dialog (permission attention), busy (thinking), or null | `session._compactGuard`, `session._codexPrompt`, `session.needsAttention`, `session.activityState` | `_ctxHoldReason` | session-manager.test.js renderer-source-pins.test.js ctx-transition-hold.test.js |
| `_armCtxHold` | arms the per-seat clear/reload transition hold with a new generation, persisted in `ctx-holds.json` at the registry root, plus a failure timer that marks it failed (never releases it) | `this._ctxHolds`, `this._ctxGenSeq`, `this._ctxHoldTimers`, `session._ctxPreArmed` | `_saveCtxHolds`, `_armCtxHoldFailTimer`, `_ctxHoldRow` | ctx-transition-hold.test.js |
| `_releaseCtxHold` | drops the hold for one generation only, clears a context-stuck attention, then hands held mail to the ordinary busy/idle delivery | `this._ctxHolds` | `_ctxHoldRow`, `_maybeFlushInjectQueue`, `_drainPendingAtIdle`, `_setAttention` | ctx-transition-hold.test.js |
| `_bootDialogOf` | the shared boot-dialog check: a codex seat's startup-prompt block when one is up, else classifies the escape-stripped pre-first-turn boot-screen buffer of a watched claude PTY seat with `classifyBootScreen` | `session._bootScreenWatch`, `session._bootScreenText` | `classifyBootScreen` | unpinned |
| `_onTurnHook` | a clodent seat's `turn_hook` attn line: UserPromptSubmit opens the turn and goes thinking; Stop (latching hook mode) and SessionStart close it and go idle, Stop notifying | `session._hookTurnOpen`, `session._hookStopSeen` | `_emitActivity` | session-manager-clodent.test.js |
| `_gateTranscriptActivity` | gates the jsonl watcher's activity edges for clodent: none once Stop was seen; inside an open hook turn only an end_turn idle, which closes it | `session._hookTurnOpen`, `session._hookStopSeen` | none | session-manager-clodent.test.js |
| `_onBootSessionStart` | a startup/resume SessionStart line empties the boot-screen buffer and rescans, releasing a hold the stream text alone would keep; a dialog drawn after it still holds; an open resume question is left to the screen scan | `session._bootDialog`, `session._bootScreenText` | `_scanBootScreen` | ticket-replay.test.js |
| `_scanBootScreen` | pre-first-turn onData scan: on a boot dialog raises a screen-sourced permission attention and withdraws boot-ready; a dialog of another kind or for another folder restamps, closes the old inbox note and replaces that attention; when it leaves, clears it | `session._bootDialog`, `session._bootDialogTs`, `session._bootDialogPath`, `session._bootReadySeen`, `session._bootDrainTimer` | `_bootDialogOf`, `_setAttention`, `_settleBootNotes`, `_recoverBootTrust` | dm-delivery-latch.test.js dm-held-bounce.test.js session-manager.test.js |
| `_scanCodexState` | codex PTY onData scan for Codex's OSC 7501 state sequence, carrying a split sequence across chunks; `blocked` starts a block, any other state ends one | `session._codexStateCarry` | attention.scanCodexState, `_beginCodexPrompt`, `_endCodexPrompt` | codex-startup-prompt.test.js |
| `_beginCodexPrompt` | starts a Codex startup-prompt block once per id: sets `_codexPrompt` and a codex `_bootDialog`, withdraws a pending boot-ready, raises a screen-sourced permission attention and tells the lead | `session._codexPrompt`, `session._bootDialog`, `session._bootReadySeen`, `session._bootDrainTimer` | `_bootDialogOf`, `_setAttention`, `_noteCodexPromptToLead` | codex-startup-prompt.test.js |
| `_endCodexPrompt` | ends the block: clears the codex dialog and attention, flushes held injects, restarts an armed spec-confirm window | `session._codexPrompt`, `session._bootDialog`, `session._specConfirmTimer` | `_setAttention`, `_maybeFlushInjectQueue`, `_armSpecConfirmTimer` | codex-startup-prompt.test.js |
| `_noteCodexPromptToLead` | one `permission` dm to the seat's ticket lead naming the prompt and that a permit cannot answer it; a leadless seat goes to the operator inbox and OS note | notifications store | `_seatTicketLead`, `_gatedDeliver`, `_raiseNote` | codex-startup-prompt.test.js |
| `_armCompactGuard` | holds all non-bypass injects across a Clodex-driven compact, with a fresh inject-hold valve; ends an earlier text's typing mark, so this compact's own failure is acted on | `session._compactGuard`, `session._compactTyping`, `session._injectHoldTimer` | `_armInjectValve` | session-manager.test.js compact-valve.test.js |
| `_armCompactValve` | COMPACT_INFLIGHT_TIMEOUT release valve that clears stuck compact state without retry, moves the continuation to `_compactKept` for the real end, announces it, and flushes | `session._compactValveTimer`, `session._compactPending`, `session._compactGuard`, `session._compactContinuation`, `session._compactKept`, `session._compactKeptAt` | `_clearCompactValve`, `_maybeFlushInjectQueue` | session-manager.test.js compact-valve.test.js |
| `_firePostClearContinuation` | on the sessionId-change edge consumes the post-clear continuation, cancels its valve and injects the handoff text after a delay | `session._postClearContinuation`, `session._postClearValveTimer` | `_clearPostClearValve`, `_handoffText`, `_injectText` | clear-continuation.test.js handoff-spill.test.js hint-arm.test.js |

### Invariants

- `_cleanup` is reached from `_createReserved`'s process-exit handler after the record disposition, and it never removes parked deliveries or the frozen prompt under any gate, `_userKilled` included, because restart also routes through `kill`.
- `_cleanup` stops the watcher before speaker.stop(), because the watcher's final flush re-enters `_maybeSpeak` and can start a narration for the dead seat.
- `_cleanup` passes the dying session's `_armCtx` to selectionArm.forget, because a name-glob fallback would otherwise keep the attachment matching a same-named replacement.
- `_emitActivity` stamps activityTs from the wire's last event, not Date.now(), so an inferred idle edge cannot make a cold seat look fresh and get its dm delivered instead of held.
- `_emitActivity` clears the spec latch only on a turn attributed to that ticket in the transcript, and a null probe trusts the turn.
- `_scanPtyOutput` is deliberately not fence-aware, since one unclosed fence in a PTY stream would disable intent scanning for the pane's life.

### Hazards

- `_emitActivity` flushes held injects and drains pending mail on any idle edge, while its own comment says idle also fires mid-turn and only notify means turn-end.
- `_emitActivity` clears the plain-dm latch through `_clearDmConfirm` on any non-idle edge with no transcript attribution, unlike the spec latch beside it.
- `_compactRegen` nulls the continuation and clears the valve before `_coldRespawn`, so a failed respawn falls through to `_fireCompactContinuation` with the continuation already gone.
- `_fireCompactContinuation` must reset memLoad and the hint-offer ledger side by side and must not rewrite the frozen prompt file, which the CLI would not re-read.
- `_firePostClearContinuation` must stay on the sessionId-change edge, since a timer would inject into whatever conversation is current.

## Inject valves, queue flush and the submit nudge — _armPostClearValve … _armSubmitNudge

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_armPostClearValve` | COMPACT_INFLIGHT_TIMEOUT expiry that drops a post-clear continuation whose clear never landed, logged and announced, no retry | `session._postClearValveTimer`, `session._postClearContinuation` | `_clearPostClearValve`, `_broadcast` | unpinned |
| `_maybeFlushInjectQueue` | releases the held-inject queue once no hold reason remains (or when forced, except past a permission dialog, where it re-parks and re-arms), rerouting to the stream outbox for stream-io seats | `session._injectQueue`, `session._injectHoldTimer`, `session._injectFlushRetry` | `_injectHoldReason`, `_reparkHeldInjects`, `_armInjectValve`, `_flushInjectRun`, `_streamEnqueueSystem`, `_injectText` | session-manager.test.js handoff-snapshot.test.js handoff-spill.test.js |
| `_reparkHeldInjects` | parks each held text entry to the seat's pending dir and returns the producer entries it kept | none | `parkDelivery`, `_nextParkSeq` | session-manager.test.js |
| `_flushInjectRun` | writes one run of plain texts and producers as a single inject, turning the whole run into a producer when any entry is one | none | `_injectText` | unpinned |
| `_drainPendingAtIdle` | on idle, enqueues a parkable late-claiming producer that drains an idle claude seat's active parked mail at write time | pending store under PENDING_DIR (claimed in the producer) | `_anyDraftOpen`, `_bornFor`, `_injectText` | session-manager.test.js dictated-draft-protection.test.js |
| `_drainPendingAtBootReady` | boot-ready twin of the idle drain: peeks, then enqueues a late-claiming producer straight onto the PTY inject queue with the park divert | pending store under PENDING_DIR | `_anyDraftOpen`, `_injectQueueFor`, `_parkDivertFor`, `_bornFor` | session-manager.test.js dm-delivery-latch.test.js parked-drain-fallback.test.js dictated-draft-protection.test.js |
| `_drainPendingAtStreamInit` | stream-seat twin of the boot-ready drain, run at spawn for a codec with no handshake and at each stream `init`: peeks, then enqueues a late-claiming producer onto the stream outbox under PENDING_DRAIN_KEY | pending store under PENDING_DIR (claimed in the producer) | `_streamEnqueueSystem`, `_bornFor` | stream-parked-active.test.js |
| `_recordBootNudgeProbe` | records the first visible line (up to 32 chars) of an injected write as the echo probe, replacing an earlier unit's, and restarts the echo buffer | `session._bootNudgeProbe`, `session._bootNudgeEcho` | `bootNudgeProbeOf` | unpinned |
| `_bootNudgeEchoed` | predicate: has the pane echoed the probe (or the paste placeholder) since the write | `session._bootNudgeProbe`, `session._bootNudgeEcho` | `inkVisibleText` | unpinned |
| `_clearSubmitNudge` | ends a submit-nudge episode: both timers, the armed flag, the probe and the echo buffer | `session._bootNudgeTimer`, `session._submitStuckTimer`, `session._bootNudgeArmed`, `session._bootNudgeProbe`, `session._bootNudgeEcho` | none | unpinned |
| `_clearInjectStuck` | drops the stuck marker and an `inject-stuck` attention | `session._injectStuck`, `session.needsAttention` | `_setAttention` | unpinned |
| `_submitNudgesRecent` | counts nudges fired within SUBMIT_NUDGE_WHO_WINDOW_MS, for the who line | `session._submitNudgeTimes` | none | unpinned |
| `_markInjectStuck` | marks a seat whose nudge gave up or whose Enter started no turn: counter, WARN, `inject-stuck` broadcast and attention unless a permission dialog holds it | `session._injectStuck`, `session._submitNudges`, `session._submitStuckTimer` | `_broadcast`, `_setAttention` | unpinned |
| `_armSubmitNudge` | after an injected write on an idle claude seat, sends a bare Enter if no turn starts within BOOT_NUDGE_MS and the echo is seen on a quiet, draft-free pane, then marks the seat stuck if no turn follows within BOOT_NUDGE_MS more | `session._bootNudgeArmed`, `session._bootNudgeTimer`, `session._submitStuckTimer`, `session._submitNudges`, `session._submitNudgeTimes`, `session._lastPtyDataAt`, `session.firstInputAt` | `_recordBootNudgeProbe`, `_bootNudgeEchoed`, `_anyDraftOpen`, `_clearSubmitNudge`, `_markInjectStuck` | session-manager.test.js |

### Invariants

- `_flushInjectRun` turns a mixed run into one producer so the destructive claim still happens at write time, never eagerly on the hold-release path.
- `_drainPendingAtIdle`, `_drainPendingAtBootReady` and `_drainPendingAtStreamInit` claim parked mail only inside the producer, so a seat that dies or opens a draft before the write leaves the delivery parked.
- `_armPostClearValve` expires a continuation without retry, because a later manual clear must not receive a stale briefing.
- `_armSubmitNudge` only fires when `_bootNudgeEchoed` is true, the pane has been quiet for BOOT_NUDGE_QUIET_MS and no draft is open, otherwise it re-arms every quiet interval until BOOT_NUDGE_MAXWAIT_MS after the write.
- `_armSubmitNudge` arms only on a seat idle at write time, sends at most one Enter per episode, and any non-idle edge in `_emitActivity` or human pty input in `write` ends the episode and the stuck marker.

### Hazards

- `_drainPendingAtIdle` must guard dictated drafts as well as typed ones via `_anyDraftOpen`, or a passive park is re-parked active and wakes the seat.
- `_drainPendingAtBootReady` logs its claimed-but-empty bail apart from the silent deferred bails, and that split is the only evidence left when a boot-window delivery goes missing.
- `_maybeFlushInjectQueue` with force set skips `_injectHoldReason`, so the inject-hold valve writes into a seat that may still be busy or behind a dialog.
- `_recordBootNudgeProbe` depends on the PTY onData handler in `_createReserved` appending to the echo buffer only while it is a string, so nulling it early disables the echo gate and the nudge never fires.
- `_armSubmitNudge` declares a local arm closure that shadows the factory-scope hint arm used by `_cleanup` and `_fireCompactContinuation`.

## Intent extraction and agent-text publication — _pointerStubOf … _maybeSpeak

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_expandReceipts` | rewrites unfenced spill stubs and receipt lines into full intent blocks from the seat's spill files, recording spillAt and collecting unresolved receipts | spill files under REGISTRY_DIR (read only) | `_pointerStubOf`, resolveSpill, resolveReceipt, fencedLines | unpinned |
| `_extractIntents` | fence-aware turn-text intent list: optional receipt expansion, then scanIntentLines, near-misses collapsed into one unknown intent with a more count | none | `_expandReceipts`, scanIntentLines | session-manager.test.js intent-scanner.test.js spill-resolve-intent.test.js plugin-text-feed.test.js |
| `_scanJsonlText` | JSONL-watcher junction for one flushed chunk: speak, publish, extract and dispatch intents, nudge a prose-only reviewer verdict and a ticket claim with no task verb | `s._flushTurnEnd`, `s._verdictNudged`, `this._shadow` | `_maybeSpeak`, `_publishAgentText`, `_extractIntents`, `_handleIntent`, `_nudgeTicketClaims` | session-manager.test.js plugin-text-feed.test.js reviewer-prose-verdict-nudge.test.js ticket-claim-nudge.test.js |
| `_nudgeTicketClaims` | on a seat whose intents list allows task, injects one parkable line per empty-bodied task add/reject/respec at once, and at turn end one line for a prose ticket claim when no task add/reject/respec/cancel ran anywhere in the turn; called per step from both the JSONL and wire junctions | `s._ticketVerbSeen`, `s._ticketClaimWord` | stepTicketClaims, `_injectText` | ticket-claim-nudge.test.js |
| `_publishAgentText` | the single consume-only door for main-line turn text to the phone progress nudge and the plugin fireAgentText feed, never throws | none | getRemoteServer().notifyProgress, getPluginHooks().fireAgentText | plugin-text-feed.test.js file-view-api.test.js spill-resolve-intent.test.js session-manager.test.js |
| `_maybeSpeak` | at turn end, never over a live microphone: with a web host, offers a seat's cleaned final reply to the page that owns speech; without one, reads it aloud on this machine, only with speakReplies on and only for the seat holding control | uiSettings speakReplies, `this._micTarget`, `this._focusedSession`, `this._lastVoiceRecordingTs` | speakable, speaker.speak, pageSpeech().offer | spoken-replies.test.js page-speech.test.js external-tap-trigger.test.js file-view-api.test.js spill-resolve-intent.test.js |

### Invariants

- `_scanJsonlText` speaks and publishes only when the seat is not a wire-routed seat with a live tee, so a tee-blind Bedrock or Vertex seat keeps this watcher as its only voice and feed.
- `_extractIntents` is fence-aware and turn-bounded, unlike `_scanPtyOutput`, and tags each spill-expanded intent with the spill it came from.
- `_publishAgentText` swallows every throw because its caller is the wire event handler that also dispatches intents.
- `_maybeSpeak` never reaches the local speaker while `pageSpeech()` answers a host, whatever speakReplies holds.
- `_maybeSpeak` reads speakReplies fresh per turn and gates on the box-wide recording stamp, never the per-seat one.
- `_maybeSpeak` speaks locally only for `_micTarget` or else `_focusedSession`, because speak() kills the previous utterance and several narrating seats would complete none.

### Hazards

- `_scanJsonlText` calls the async `_handleIntent` with neither await nor catch, so a rejection from a registry or transport await is unhandled and later intents of the same turn can run first.
- `_scanJsonlText` splits authority by kind in shadow mode (jsonl dispatches intents, the wire publishes and speaks), and unifying either half double-delivers or drops.
- `_scanJsonlText` bounces an intent whose body was still open at an interrupt instead of applying the partial body, so removing that check applies truncated bodies.
- `_expandReceipts` keeps an unresolvable spill stub line as-is but turns an unresolvable receipt into an unresolved intent, and `_handleIntent` relies on that intent.receipt to report it.

## _handleIntent routing, shout, spill and reboot — _handleIntent … _turnSinceRebootPark

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleIntent` | central router for a parsed intent: bounces unknowns, drops typed spill pointers, resolves spills, gates per seat, then dispatches dm, resend, who, name, context, scratch, memory, spawn, file, term, exec, remind, shout, team-review, review-done, task, team, team-create, reboot or a plugin verb; refuses urgent, @peer and over-rate dms from a verified subagent; routes a dm to a live subagent into its note queue, folds a dead one to the seat | `intent.body`, `intent.spill`, parked files under PENDING_DIR (resend claims and re-parks) | `_gatedDeliver`, `_armDmConfirm`, `_spillTyped`, `_dispatchPluginIntent` | session-manager.test.js dm-delivery-latch.test.js spill-resolve-intent.test.js plugin-surface-contract.test.js |
| `_handleIntentBody` | the router body `_handleIntent` runs, inside the reply scope when a socket caller passed `replyTo` | as `_handleIntent` | as `_handleIntent` | unpinned |
| `_queueSubagentNote` | writes one 0600 note file under `subq/<id>/` by dot-tmp rename, shared by the `sub` arm and the dm-to-subagent route | `subq/<id>/` | defangTeammateTag | sub-dispatch.test.js |
| `_dispatchSocketIntent` | the socket route into `_handleIntent`; marks a filing task verb seen for this turn's ticket-claim check, which text-borne verbs get from their own scan | `session._ticketVerbSeen` | `_handleIntent` | ticket-claim-nudge.test.js |
| `_startIntentSocket` | binds the seat's `intent.sock` with its credential and the request handler that dispatches through `_dispatchSocketIntent` | `session.intentSocket`, `session.intentCred` (non-enumerable) | createIntentSocketServer, createIntentRequestHandler | intent-socket.test.js |
| `_dispatchPluginIntent` | default router arm: runs a plugin-registered handler synchronously against the seat's plugin handle, turning a throw into a parkable error inject | none | pluginRowFor, getPluginHooks().handleFor, `_injectText` | unpinned |
| `_handleShoutIntent` | shout verb: validates a non-empty note up to SHOUT_MAX_BYTES, files it in the operator inbox, raises a note, and archives a fix session on DEPLOY OK | notifications store | `_raiseNote`, `archive`, `_sendToSession` | session-manager.test.js deploy-visible.test.js body-preview.test.js |
| `replyToNote` | operator reply to a shout note: refuses unknown, empty, oversize, non-replyable and gone seats, stamps operator input, delivers an `[agent:from user]` dm quoting the shout, then marks the note replied | notifications store, `this._lastOperatorInputAt` | `_deliverMessage`, store.markReplied, isReplyable | open-requests-manager.test.js |
| `deliverAsOperator` | in-process operator send: refuses unknown, gone, assistant-class (not-replyable), permission-held and empty seats with a code, else one untagged `[agent:from user]` dm carrying the ref; reports delivered or queued from the first onWrite disposition, never retries, does not stamp operator input | none | `_deliverMessage` | deliver-as-operator.test.js |
| `leadNow` | whether a team lead can take a question from the Assistant now: gone, archived, restarting, stopping, compacting, held or ready with its idle time and whether it went idle inside a turn, and its agent type; reads flags kept for other reasons | none | `_ctxGapHold`, `ctxHoldState`, `_streamStopped` | deliver-as-assistant.test.js |
| `deliverAsAssistant` | in-process send for the operator's Assistant: refuses with a code (bad-ref, unknown, gone, not-replyable, not-persistent, replaced, marker-taken, held, empty), else one `[agent:from operator-assistant]` dm with the host envelope and framed text (`own` picks the envelope of a question the Assistant puts by itself), keyed `assistant:<ref>`; machine input, never human | `this._assistantQueued`, dm store | `_deliverMessage`, `_noticeAssistantSend`, `_dmCapture` | deliver-as-assistant.test.js dm-store.test.js |
| `_noticeAssistantSend` | passive team notice carrying the framed text to the live lead of the seat's team, unless the seat is that lead | none | `_teamOf`, `_deliverPassive` | deliver-as-assistant.test.js |
| `_assistantTaken` | marks an Assistant message its pty queue item has produced, until the queue settles; one withdrawn after it was typed and never submitted then reads withdrawn | `session._assistantTaken`, dm store | InjectQueue.settled, `_assistantSettled` | deliver-as-assistant.test.js |
| `_assistantSettled` | forgets an Assistant message once it was submitted, parked or withdrawn | `this._assistantQueued`, `session._assistantTaken` | none | deliver-as-assistant.test.js |
| `withdrawAssistant` | takes back an Assistant message not yet typed at the seat: the parked file by key, or the copy in the hold queue, pty queue or stream outbox; true when it removed one, false once typed, and a typed one is never parked again | pending/<name>/, `this._assistantQueued`, dm store | claimParkedByKey, `_dropSuperseded` | deliver-as-assistant.test.js dm-store.test.js |
| `recordMisfire` | appends one row to the misfire ledger for a nag or refusal the seat was shown, with the reply's byte size and the seat's last context tokens | intent-misfires.jsonl via getMisfires | store.append | intent-misfires.test.js |
| `_spillTyped` | drops an intent whose body the agent typed as a spill pointer or runtime note, bouncing the correction at most once per reqId | `session.spillMimicReq`, shadow log | `_shadowLog`, `_broadcast`, `_injectText` | unpinned |
| `_spillUnresolved` | drops a spill-verb intent whose pointer names no spill file Clodex wrote, raising an operator note and asking the seat to re-emit | none | `_raiseNote`, `_injectText` | unpinned |
| `_raiseNote` | operator attention: an OS notification with a 200-char preview plus a notify ipc-message to the user | none | notifyOS, `_broadcast` | spill-resolve-intent.test.js |
| `_handleRebootIntent` | reboot verb: refuses when the host cannot relaunch or inside REBOOT_MIN_INTERVAL, else persists the notice stamped with this launch and hands the host a relaunch with an abandon callback | uiSettings lastRebootAt and pendingRebootNotice | `_bornFor`, `_rebootAbandoned`, relaunchApp | headless-reboot.test.js reboot-abandon-stale-seat.test.js |
| `_rebootAbandoned` | undoes a cancelled or timed-out deferred reboot: clears this request's notice only, tells the operator, and tells the requester only if the same generation is live; a give-up names the blockers the waiter passed | uiSettings pendingRebootNotice | `_broadcast`, `_injectText`, waitedClause | reboot-abandon-stale-seat.test.js session-manager.test.js |
| `_rebootProgress` | the waiter's one 10-minute progress line, parked passively for the requester when the same generation is live | none | `_injectTextPassive`, blockersPhrase | session-manager.test.js |
| `_hostHoldClause` | the reboot reply's tail: new ticket work held, or not held until the cooldown's end | none | hostHold.state, clockText | host-hold-dispatch.test.js |
| `_releaseHostHold` | the host hold's onRelease: runs `_startCapParked` and `_boxRetrySweep` once per live team, each in its own try, then `_resumeHostHeldMerges`, `_resumeHostHeldVerifies` and the refused-run notices | tickets.json via `_startCapParked`; suite-hold-notices.json | `_teamOf`, `_startCapParked`, `_boxRetrySweep`, `_resumeHostHeldMerges`, `_resumeHostHeldVerifies`, `_flushSuiteHoldNotices` | host-hold-dispatch.test.js |
| `restartWaitEvent` | forwards each waiter event to hostHold, then broadcasts a restart-wait ipc-message (armed, waiting, fired, dropped, cancelled) with requesters, armed time and blockers | none | hostHold.onWaitEvent, `_broadcast`, restartWaitLogLine | session-manager.test.js host-hold-dispatch.test.js |
| `_restartWaitWhoLine` | the `who` head line for an armed wait: every blocker for a requester, own-team blockers plus a count for anyone else, then whether new ticket work is held | none | restartWaitState, `_teamOfOrNull`, restartWaitLine, `_hostHoldWhoClause` | session-manager.test.js |
| `_hostHoldWhoClause` | the who line's held or not-held tail | none | hostHold.state, clockText | host-hold-dispatch.test.js |
| `maybeDeliverRebootNotice` | on restore delivers the persisted restarted notice unless this launch wrote it: park plus flush and retry for live claude, direct for live codex, offline park otherwise; a live seat's parked copy is claimed first, and one this launch parked that is already drained is not sent again, its ladder dated from that offline park; drops stale or exhausted notices | uiSettings pendingRebootNotice, parked files under PENDING_DIR, `this._rebootNoticeOffline`, `target._rebootNoticeRetryTimer`, `target._rebootNoticeBody` | `_buildDeliveryText`, `_armParkCap`, `_armRebootNoticeFlush`, `_armRebootNoticeRetry` | session-manager.test.js |
| `_armRebootNoticeFlush` | the notice's own REBOOT_NOTICE_FLUSH_MS deadline that forces the park out unless the seat took a turn, re-arming while a draft is fresh | `target._rebootNoticeFlushTimer`, `target._rebootNoticeFlushFire`, `target._rebootNoticeDraftStaleMs` | `_turnSinceRebootPark`, `_flushParkedNow` | unpinned |
| `_armRebootNoticeRetry` | stamps an attempt on the notice and arms the in-launch re-offer ladder, clearing the notice once the seat takes a turn; on a non-final rung whose notice still sits unsubmitted in the composer it sends a bare Enter instead of re-offering, resetting only the stuck latch (the inject-stuck attention stays) and stamping the turn wait as an injected submit | uiSettings pendingRebootNotice.attempts, `target._rebootNoticeRetryTimer`, `target._injectStuck`, `target.lastSubmitInjected`, `target._awaitingTurnSince` | `_turnSinceRebootPark`, `_rebootNoticeInComposer`, `maybeDeliverRebootNotice` | session-manager.test.js |
| `_rebootNoticeInComposer` | predicate for the bare-Enter rung: a pty seat with no inject hold (dialog, compact window, busy) whose notice was the last unit written, since the park, whose submit nudge sent Enter and marked it stuck, with no operator input or draft since the write and an empty inject queue | `target._rebootNoticeWrittenAt`, `target._injectStuck`, `target.lastUserInputTs`, `target._injectPtyQueue` | `_injectHoldReason`, `_anyDraftOpen` | unpinned |
| `_turnSinceRebootPark` | predicate both reboot timers check: did the seat take a real (non-seeded) turn after the park | `target.lastMainStop`, `target._turnStartedAt` | none | unpinned |

### Invariants

- `_handleIntent` bounces unknown verbs with a seat-scoped valid list, so it never advertises a plugin the seat does not have.
- `_handleIntent` arms the dm latch at the dm arm through `_armDmConfirm`, not inside `_gatedDeliver`, because that is the one site with a live sender to tell.
- `_handleRebootIntent` captures born and the request time before relaunch, so `_rebootAbandoned` can tell this request from a same-name one for the whole wait.
- `_rebootAbandoned` clears pendingRebootNotice only on a name and timestamp match and leaves lastRebootAt set, so abandon opens no rapid-retry window.
- `maybeDeliverRebootNotice` does not clear the notice after a live claude park, because a park is a promise to deliver, and its age and attempt bounds are checked before any attempt.
- `_armRebootNoticeRetry` sends its bare Enter only on a rung with a later rung behind it, so a notice that was echoed and then wiped is still re-offered in full.
- `maybeDeliverRebootNotice` suppresses a duplicate offer while `_armRebootNoticeRetry` has a timer in flight, keyed on that timer rather than a launch flag so the give-up path stays reachable.

### Hazards

- `_handleIntent` claims a parked message destructively on resend, so any new early exit after the claim must re-park it or the message is lost.
- `_handleIntent` answers who, name and dm whenever a session exists, while every other arm requires an agent seat, so a bash pane printing an intent gets a reply injected into its shell.
- `maybeDeliverRebootNotice` clears the notice right after a live codex `_deliverMessage`, so a write lost into a booting codex leaves no durable copy.
- `_armRebootNoticeFlush` re-arms without a round bound while a draft is fresh, relying on `_armParkCap` as the backstop, and adding a bound reinstates the draft splice.
- `_armRebootNoticeFlush` forces out the seat's whole park dir through `_flushParkedNow`, so other parked mail for that seat leaves early with the notice.

## remind, exec, term, file, memory and context intents — _handleRemindIntent … _handleContextIntent

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleRemindIntent` | runs `[agent:remind]` list, cancel or schedule, refusing a `for <ticket>` binding to a missing or terminal ticket | remind scheduler records via sched.add and sched.cancel | parseRemindSpec, ticketTerminalReason, `_injectText`, `_broadcast` | ticket-reminder-binding.test.js session-manager.test.js body-preview.test.js spill-resolve-intent.test.js |
| `_resolveExecDefs` | maps a seat's execCommands grants to name, description and schema prompt shapes, degrading to the bare id string | none (reads team exec defs and REGISTRY_DIR/library/exec) | readTeamJson, isFilenameToken | team-templates-exec.test.js session-rename.test.js intent-checklist-seam.test.js |
| `_handleCtlIntent` | runs a ctl line against a named context through the ctl service, refusing (and recording an exec-refused misfire for) a host without ctl, a bad context name, an unparseable line or a denied verb | none | ctlTokenize, ctlParseLine, ctlRefusal, `recordMisfire`, svc.run | ctl-intent.test.js intent-misfires.test.js |
| `_handleExecIntent` | runs a granted registry command with the validated payload on stdin, tracking long runs (only once the child has a pid) with status notices, timeout, status query and the stop of an own run (`running` → `stopping` → `stopped`); for the admin script in the bin folder it opens a ctl-admin-notes row before the spawn, hands over the id as `CLODEX_CTL_RUN_ID` (empty for any other child) and reports the launcher's end | `this._execOwners`, exec run ledger via `_writeExecLedger`, child process, timeout and status timers | execRunStatusReply, parseAndValidate, childProcess.spawn, `_deliverExecText`, `_writeExecLedger` | exec-run-status.test.js exec-run-status-query.test.js exec-run-stop.test.js exec-run-lost-restart.test.js exec-run-survives-respawn.test.js exec-team-root.test.js ctl-admin-wire.test.js |
| `_handleTermIntent` | runs `[agent:term exec]` on the sender's own terminal tab; the result arrives later on the selection queue | none (side effect inside termExec) | termAvailableFor, termExec, `_injectText`, `_broadcast` | term-busy-names-program.test.js host-log-mask.test.js session-manager.test.js |
| `_handleFileIntent` | vets and opens a file externally or shows it in the seat's window, rate-limited to 5 per 30s | `session._fileIntentTs` | vetFileIntent, openPath, `windowForSession` | unpinned |
| `_maybeDeliverDigest` | delivers the memory boot digest as a memory DM to a live idle Claude seat whose current conversation is not yet digested | persistence markDigested, memLoad digest observation | memoryStore.list, composeDigest, `_deliverMessage` | session-manager.test.js worktree-restart-preserve.test.js file-view-api.test.js spill-resolve-intent.test.js |
| `removeMemoryUnit` | the one memory-unit delete path for the intent and host.library.remove, returning an ok or error envelope | memory store, `session.digestNonEmpty`, digest file | memoryStore.forget, writeClaudeDigestFile | session-manager.test.js |
| `setOperatorPin` | toggles a unit's operator pin and rebakes a live Claude seat's digest, returning an ok or error envelope | memory store, `session.digestNonEmpty`, digest file | memoryStore.setOperatorPinned, writeClaudeDigestFile | unpinned |
| `_handleMemoryIntent` | runs `[agent:memory list, remember, recall, pin, unpin, forget]` against the seat's own store and refreshes the boot digest | memory store, `session.digestNonEmpty`, digest file, persistence markDigested, memLoad recall log, run acks file | `_memoryAck`, `removeMemoryUnit`, commonMemoryRecall, `_deliverMessage` | memory-load.test.js session-manager.test.js body-preview.test.js spill-resolve-intent.test.js |
| `_handleProfileIntent` | runs `[agent:profile set, drop]` on one `notes:` key of the seat's own profile, refusing a bad verb or key, a seat with no profile, a bad value or the cap, and rebakes the boot digest | profile file, digest file, run acks file | memoryStore.profileGet, memoryStore.profileSet, parseProfileValue, `_memoryAck`, `_rebakeDigest` | profile-intent.test.js |
| `_deniedIntentPayload` | builds the disabled-intent reply suffix, spilling the denied body up to DENIED_SPILL_CAP times per seat and verb | `session._deniedSpills`, spilled message files, filed ring | deniedBodyDisposition, spillToFile, `_noteFiled` | unpinned |
| `_promptDeltaPending` | says whether a live Claude seat's freshly composed IPC prompt or system prompt file differs from what it runs, so clear must cold-respawn | reads prompt cache and snapshot, writes out.bytes and out.systemOnly | `_teamBlockFor`, `_realIpcFor`, `_liveSystemBody`, ipcDelta | prompt-regen-at-clear.test.js prompt-regen-at-compact.test.js |
| `_coldRespawn` | deferred kill plus create respawn with the persisted spawn config, injecting a handoff as turn one of the fresh process | `session._reloadInFlight`, `this._freshBakeOnce`, sessions.json strip level, label and failure upsert | `kill`, `create`, `_preserveAcrossRestart`, `_injectReloadHandoff` | resume-cwd-tree-fallback.test.js |
| `_handleContextIntent` | runs `[agent:context reload, compact, clear]`: reload and prompt-changed clear cold-respawn, compact latches or fires, clear injects | `session._compactPending`, `session._postClearContinuation` | `_coldRespawn`, `_executeCompact`, `_sendContextCommand`, `_promptDeltaPending` | clear-continuation.test.js reload-env.test.js prompt-regen-at-clear.test.js session-manager.test.js |

### Invariants

- `_handleExecIntent` takes argv wholly from the registry entry and hands the validated payload to the child only over stdin, which makes argv injection structurally impossible.
- `_handleExecIntent` reports a timeout distinctly from a failure and says the command may still be running, so the caller does not re-fire a lock-taking command.
- `_handleRemindIntent` refuses a ticket binding with the same ticketTerminalReason predicate used at close time, so the refused set and the collected set cannot drift.
- `removeMemoryUnit` and `setOperatorPin` scope the digest rebake to a best-effort try after the permanent store write, so a rebake failure never reports the write as failed.
- `_handleContextIntent` refuses a body-less reload before `_coldRespawn` kills anything, so the live session stays intact.
- `_coldRespawn` defers the kill and create with setImmediate so the JsonlWatcher that triggered it is not torn down inside its own callback.
- `_deniedIntentPayload` never spills past its per-seat, per-verb cap, because a denied seat repeats the verb every turn and the spill sweep bounds file age, not write rate.

### Hazards

- `_coldRespawn` and scratch-clone.js each hand-copy the positional create() arguments, so a new create() parameter must be threaded into both or respawned seats and clones silently lose it.
- `_handleMemoryIntent` keeps setPinned and the digest refresh in one try for pin and unpin, so a digest-write throw reports "could not pin" for a pin that was already stored.
- `_maybeDeliverDigest` marks the conversation digested before `_deliverMessage` inside a swallow-all catch, so a throwing delivery leaves a digest marked that never arrived.
- `_handleMemoryIntent` parses directive keys with one regex alternation that stops at the first unknown key, so a new key left out of it strands every directive behind it.

## Scratch aliases and probe — _handleScratchIntent … _handleProbeIntent

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleScratchIntent` | routes the `scratch begin <body>`, `scratch end` and bare `scratch cancel` aliases to the probe arms and bounces every retired in-place sub (bare begin, mark, rewind, replay, a labelled cancel) with one line | none | `_handleProbeIntent`, `_injectText` | session-manager.test.js |
| `_handleProbeIntent` | Claude-only dispatcher for `[agent:probe]`: a clone closes with end, a parent forks with begin or cancels its live clone | none | `_scratchCloneEnd`, `_scratchCloneBegin`, `_scratchCloneCancel` | session-manager.test.js |

## Compact, reload and resume handoffs — _sendContextCommand … _noteFiled

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_sendContextCommand` | Sends a context command: wire enqueue, a solo outbox item on a stream seat (a clear marked `ctxClear`), or a hold-bypassing typed command on a PTY | `s.outbox` | _streamEnqueue, _refuseStreamInject, _injectText | session-manager.test.js |
| `_executeCompact` | Sends a compact now through _sendContextCommand with its continuation, guard and valve armed | `s._compactContinuation`, `s.sentinel` | _sendContextCommand, _armCompactGuard, _armCompactValve | session-manager.test.js |
| `_maybeFireCompactLatch` | Fires a latched compact once canFireCompact sees both inject queues drained, clearing the latch first | `s._compactPending`, `s._injectQueue`, `s._injectPtyQueue` | compact-latch.canFireCompact, _executeCompact, _shadowLog | session-manager.test.js spill-resolve-intent.test.js file-view-api.test.js |
| `_injectReloadHandoff` | Reload-flavoured wrapper that injects a handoff into the respawned CLI after boot | none | _injectAfterBoot | handoff-spill.test.js handoff-snapshot.test.js reload-env.test.js |
| `_injectAfterBoot` | Waits for the fresh CLI's transcript symlink plus a settle delay, then injects turn-one text; false if the seat died or never booted | `s._dead`, run/<name>/transcript link | _handoffText, _injectText, _broadcast | unpinned |
| `_resumeSnapshot` | Builds the capped "State at resume" block (host, trunk HEAD, team role, live seats, open board) | none | gitWorktree.headLogSync, _teamLiveSeats, _taskListText, capResumeSnapshot | unpinned |
| `_handoffText` | Returns a claude seat's oversized handoff as an @spill pointer (body plus resume snapshot), else the body unchanged | spill dir, `s.filedRing` | _resumeSnapshot, writeSpill, _noteFiled, _journalHandoff | handoff-snapshot.test.js file-view-api.test.js handoff-journal.test.js |
| `_noteFiled` | Records a filed entry in the live seat's ring and pings the remote server | `s.filedRing` | remote-server.notifyFiled | unpinned |

### Invariants

- `_injectAfterBoot` gates on the transcript symlink via readlink and never on session.sessionId, because sessionId appears only after the first user turn and gating on it deadlocks turn-one injection.
- `_injectAfterBoot` bails and broadcasts the drop rather than inject blind when the seat dies or the link never appears within the timeout.
- `_maybeFireCompactLatch` clears the pending latch before calling `_executeCompact`, so a compact fires at most once per latch.
- `_executeCompact` injects a typed compact with bypassHold, since the compact itself must pass the hold it creates.
- `_handoffText` spills only for claude seats above SPILL_MIN_BYTES and falls back to typing the body if the spill write fails.

### Hazards

- `_maybeFireCompactLatch` swallows every error into the shadow log, so a failed fire leaves no operator-visible trace.
- `_seedFiledRing` seeds every spill-dir file as kind intent while `_handoffText` files the same spills live as kind handoff, so a handoff changes kind in the ring across a restart.
- `_resumeSnapshot` degrades each git and team probe to null silently, so an unpinned snapshot can omit trunk or board without any log line.

## DM delivery, confirm latch and federation — _gatedDeliver … _deliverReminder

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_gatedDeliver` | Cost/dialog-gated dm entry point (a name@peer target goes to _sendToFederatedTarget) returning held, parked or queued, with onWrite fired only when the text is durable | `target.activityState`, `target.activityTs`, pending/<name>/ | dm-gate.shouldHoldDm, _parkHeldDelivery, _parkBehindQueue, _deliverMessage | dm-delivery-latch.test.js review-cost-durable.test.js accept-standing-seat.test.js session-manager.test.js |
| `_armDmConfirm` | Arms the swallowed-dm latch for an injected dm into an idle seat, pegged to the oldest outstanding unit | `s._dmUnconfirmed`, `s._dmConfirmTimer` | _seatTranscriptSize, _overflowDmEntry, _armDmConfirmTimer | dm-delivery-latch.test.js session-manager.test.js |
| `_retractDmConfirm` | Drop one armed latch entry from the seat's fifo when a dm's disposition moves off `injected`, clearing the confirm timer once the fifo empties | `s._dmUnconfirmed`, `s._dmConfirmTimer` | none | unpinned |
| `_checkDmConfirm` | Deadline check that reports ripe unconfirmed dms by broadcast and per-sender notice, unless transcript growth refutes the silence | `s._dmUnconfirmed`, `s._dmOverflow`, `s._dmUnconfirmedLast` | didGrow, _armDmConfirmTimer, _broadcast, _injectText | dm-delivery-latch.test.js |
| `_dmLatchEvidence` | Gives the stall sweep a count and oldest time over reported, live and cap-dropped unconfirmed dms, or null | `s._dmUnconfirmedLast`, `s._dmUnconfirmed`, `s._dmOverflow` | none | dm-delivery-latch.test.js session-manager.test.js |
| `_relayViaForOrigin` | Finds a hub whose unexpired relay roster advertises an origin, pruning stale rosters | `this._relayRosters` | none | relay-roster-intake.test.js |
| `_routeFederatedDm` | Thin dm-intent caller of _sendToFederatedTarget that injects its notices into the sending session | none | _sendToFederatedTarget, _injectText | relay-roster-intake.test.js session-manager.test.js |
| `_dialInSeen` | Whether a dial-in label is attached (last hello inside suite-desk.js `PRESENCE_MS`) and how long ago that hello was, null with none on record | dialer log (offer-directory.js) | none | engine-web-info-seam.test.js |
| `_sendToFederatedTarget` | Sends a name@peer body directly to an online peer, holds it for an offline one, else outboxes for a known origin (telling the sender when no node with the label is attached), else relays via a hub; logs every outbox enqueue; returns queued+ref or error | `this._peerHeld`, `this._knownDmOrigins`, outbox dir | _mintDmRef, _sendFederatedDm, enqueueOutbox, buildRelayEnvelope, _relayViaForOrigin | remote-assignee.test.js |
| `_deliverClaimedDms` | Drops a claimed record that fails `claimedRecordFault`, then delivers dms claimed from a peer outbox to local seats with a from@origin tag, handing relay envelopes to the hub path | none | claimedRecordFault, _relayClaimedDm, _gatedDeliver, _broadcast | claimed-sender-trust.test.js peer-inbox-claim.test.js relay-roster-local.test.js session-manager.test.js |
| `_relayClaimedDm` | Hub side of a relay: checks version, hop budget and relayAllowed on both peers, then forwards a terminal dm whose sender is qualified with the name-shaped origin `_deliverClaimedDms` passes | peer settings | hopRule, _bounceRelaySender, buildTerminalDm | session-manager.test.js |
| `_isDmReachable` | Predicate for whether a reply to a sender could land now; drives the (no reply path) marker | `this._knownDmOrigins`, `this.sessions` | findPeerByOrigin, outboxKnowsOrigin, _relayViaForOrigin | operator-sender.test.js merged-notice-owes-accept.test.js session-manager.test.js |
| `_isSystemSender` | Predicate for a SYSTEM_SENDERS name that no live or persisted seat holds; gates defuse, the reply-path marker, operator origin and human marking | `this.sessions`, persistence | none | reserved-sender-names.test.js |
| `_buildDeliveryText` | Builds the [agent:from] delivery line, replacing a sender that is neither a system sender nor name or name@origin with peer, spilling bodies over MSG_SPILL_THRESHOLD to an @pointer, marking unanswerable dms and framing every line of an `operator-assistant` body | messages dir, `s.filedRing` | _isDmReachable, spillToFile, _noteFiled | messaging-spill-receipt.test.js file-view-api.test.js ticket-replay.test.js session-manager.test.js reserved-sender-names.test.js deliver-as-assistant.test.js |
| `_deliverMessage` | Universal delivery: stream enqueue, busy/draft park, or parkable inject, reporting injected or parked to onWrite | pending/<name>/, `target._injectPtyQueue` | _refuseStreamInject, _maybeParkDelivery, _injectText, _writeImageFiles | messaging-spill-receipt.test.js dm-delivery-latch.test.js injected-turn-bit.test.js session-manager.test.js |
| `_writeImageFiles` | Decodes base64 image attachments into the seat's messages dir and files them | `this._imgStamp`, messages dir | seatImageFileName, _noteFiled | unpinned |
| `_deliverReminder` | Fires a reminder to a live seat or parks it for an offline, dead or closing persisted seat, then wakes an assistant whose `sleep.wakeOn` lists reminder; returns delivered, parked, waking, deferred (offline seat with no parked-mail drain), gone or error | pending/<name>/, persistence | _deliverMessage, _buildDeliveryText, _bornFor, _assistantPolicy, wake | session-manager.test.js |

### Invariants

- `_gatedDeliver` fires onWrite for a park but never for a bare held verdict, because a hold reached nobody; a name@peer target is the exception, firing `('queued','federated')` once the wire send, peer hold or outbox write is made.
- `_gatedDeliver` returns queued rather than delivered, since only its negative verdicts are decided synchronously.
- `_armDmConfirm` is armed only from the dm arm of the intent handler, never inside `_gatedDeliver`, and only for an injected disposition into an idle seat.
- `_armDmConfirm` pegs the timer to the oldest unit and never restarts it on a later push, so a stream of dms cannot starve the report.
- `_checkDmConfirm` only withdraws on transcript growth past the newest ripe baseline and never content-matches, so it can subtract a report but never manufacture one.
- `_buildDeliveryText` puts the tag only on the spill pointer line and ends a claude @path with a space so the deferred Enter cannot select a different autocomplete file.
- `_armDmConfirm` only detects and reports; it never retries, dedupes, orders or confirms a unit, because a duplicate dm can be expensive and concurrent writes destroy each other's unsubmitted draft.
- `_deliverMessage` callers stamp delivery from onWrite rather than the return value, and arm consumption watchers only on an injected disposition.

### Hazards

- `_checkDmConfirm` sends per-sender notices through an unguarded `_injectText` loop after the ripe units are already consumed, so one throw silences every later sender.
- `_gatedDeliver` parks the raw body on the parkBehindQueue branch without consulting rebody, unlike its hold branch.
- `_deliverMessage` honours rebody on the inject path only when onWrite is also passed, and never on a stream seat.
- `_isDmReachable` splits at the last @ while `_sendToFederatedTarget` splits at the first, so a two-@ relay sender reads reachable but its reply bounces.

## Parking and the inject queue — _nextParkSeq … _armParkedDrainFallback

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_mintParkId` | Mints a 5-char base36 resend id unused in the pending store, widening to 10 chars after 50 collisions | pending/ | pending-store.parkIdInUse | unpinned |
| `_parkHeldDelivery` | Parks a cost- or dialog-held dm with a resend id for the target's next turn, without arming the park cap | pending/<name>/ | _mintParkId, parkDelivery, _bornFor | session-manager.test.js ticket-replay.test.js |
| `_parkWaiting` | The backlog a parked-dm answer carries: count, oldest age and the age-wake state for that seat | pending/<name>/ | pending-store.parkBacklog, _parkWakeHours, _parkWakeSpent | unpinned |
| `_drainParkedBatch` | Claims a seat's whole park dir and logs the drain cause, count and oldest age | pending/<name>/ | parkBacklog, drainPending, _logParkDrain | unpinned |
| `_logParkDrain` | One info line per drain: seat, cause, count claimed, oldest age | — | fmtWaitAge | unpinned |
| `_parkWakeHours` | The `parkWakeHours` setting, 1-48 or 0 for off | ui-settings | getUiSettings | unpinned |
| `_parkWakeFile` | Path of the age-wake allowance store under REGISTRY_DIR | — | — | unpinned |
| `_parkWakeState` | Lazily loads the spent-allowance map from park-wake.json | `this._parkWakeSpentMap` | fs | unpinned |
| `_saveParkWakeState` | Writes the spent-allowance map atomically | park-wake.json | atomicWriteFileSync | unpinned |
| `_parkWakeSpent` | Whether this incarnation of the seat already had its automatic wake | `this._parkWakeSpentMap` | _bornFor | park-wake.test.js |
| `_spendParkWake` | Marks the seat's automatic wake used, stamped with its createdAt | park-wake.json | _saveParkWakeState | unpinned |
| `_rearmParkWake` | Clears a spent allowance on operator interaction (typed input, ✉ click, operator message) | park-wake.json | _saveParkWakeState | unpinned |
| `_sweepParkWake` | Age-limit pass: flushes a seat whose oldest hold-park waited `parkWakeHours`, once per allowance, skipping held, busy or drafting seats | pending/<name>/, park-wake.json | parkBacklog, _injectHoldReason, _flushParkedNow, _spendParkWake | park-wake.test.js |
| `_parkBehindQueue` | Parks a dm instead of queueing it when the claude seat's PTY queue is busy or its last unit's turn has not started | pending/<name>/, `target._injectPtyQueue` | _turnStartPending, parkDelivery, _armParkCap | unpinned |
| `_maybeParkDelivery` | Parks a delivery for a claude seat being typed into or busy so the PostToolUse hook drains it mid-loop; false means inject | pending/<name>/, `target.lastUserInputTs`, `target.activityState` | parkDelivery, _armParkCap | dm-delivery-latch.test.js parked-drain-fallback.test.js speaking-defers-inject.test.js session-manager.test.js |
| `_flushParkedNow` | Forces all parked mail through the inject queue as one joined write, claiming the files late inside the producer | `target._rebootNoticeFlushTimer`, pending/<name>/ | countPending, drainPending, _injectText, _broadcast | dm-delivery-latch.test.js session-manager.test.js |
| `flushPending` | Operator flush of a seat's parked mail, refused while an inject hold is active; resets the badge count | `target._parkCapTimer`, `this._lastPendingCounts` | _injectHoldReason, _flushParkedNow | api-contract.test.js ticket-replay.test.js session-manager.test.js |
| `_injectText` | Single PTY write path: stream enqueue, hold as an entry, or enqueue with an optional fire-time park divert and producer | `s._injectQueue`, `s._injectPtyQueue` | _streamEnqueueSystem, _injectHoldReason, _parkDivertFor, _injectQueueFor | dictated-draft-protection.test.js injected-turn-bit.test.js parked-drain-fallback.test.js session-manager.test.js |
| `_turnStartPending` | Predicate: an injected submit into this claude seat has not started its turn within TURN_START_WINDOW_MS | `s._awaitingTurnSince` | none | unpinned |
| `_parkDivertFor` | Builds the write-time divert that parks the text when a turn start is pending or a typed or dictated draft is open | pending/<name>/ | _turnStartPending, _anyDraftOpen, parkDelivery, _armParkCap | dictated-draft-protection.test.js dm-delivery-latch.test.js |
| `_injectQueueFor` | Lazily builds the seat's InjectQueue with quiet, speaking, boot-ready and dead gates and the re-park of undelivered text; a written restart notice is stamped, also one whose restore pass has not run yet | `s._injectPtyQueue`, `s._bootReadySeen`, `s._awaitingTurnSince`, `s._rebootNoticeWrittenAt`, `this._rebootNoticeOffline` | inject-queue.InjectQueue, parkDelivery, _armSubmitNudge | injected-turn-bit.test.js speaking-defers-inject.test.js dictated-draft-protection.test.js session-manager.test.js |
| `_onIncoming` | Socket dispatcher: passive delivery, box-wide voice and team-retire requests, else a normal delivery | none | _deliverPassive, voiceTap, _handleTeamRetire, _deliverMessage | external-tap-trigger.test.js session-manager.test.js |
| `_deliverPassive` | Parks a never-turn-earning passive entry for a seat that runs the Claude-shape hooks (claude, clodent), falling back to normal delivery | pending/<name>/ | _buildDeliveryText, parkDelivery, _deliverMessage | dm-delivery-latch.test.js session-move.test.js session-manager.test.js lead-notice-ride.test.js |
| `_deliverRide` | Parks a passive entry stamped with a `due` RIDE_MAX_MS out, for a notice that owes the recipient nothing; a seat without the hooks, dead, behind a dialog, or a throwing park wakes via `_gatedDeliver` | pending/<name>/ | _buildDeliveryText, parkDelivery, _gatedDeliver | lead-notice-ride.test.js |
| `_hasParkedRide` | Whether a parked ride of this ticket and kind waits for this seat | pending/<name>/ | hasParkedRide | ticket-done-report-ride.test.js |
| `_flushDueRides` | Ride backstop: flushes the whole pending dir as one turn once the oldest ride is past `due` (or at once with `early`) and no inject hold is set | pending/<name>/ | oldestDueRide, _injectHoldReason, _flushParkedNow | lead-notice-ride.test.js |
| `_dropSuperseded` | Drops every undelivered copy carrying a supersede key: parked files, the hold queue, the pty inject queue and the stream outbox | pending/<name>/, session._injectQueue, session.outbox | claimParkedByKey, InjectQueue.dropSuperseded, _streamOutboxChanged | exec-run-status.test.js |
| `_deliverParkedActive` | Parks a turn-earning entry for a booting pty claude seat so the boot-ready edge drains it, arming the fallback timer; a stream seat gets `_deliverMessage` | pending/<name>/ | parkDelivery, _armParkedDrainFallback, _deliverMessage | parked-drain-fallback.test.js review-scope-in-prompt.test.js session-manager.test.js stream-parked-active.test.js |
| `_armParkedDrainFallback` | Second drain edge for an active park whose boot-ready drain never fired, re-checking until the file is claimed | `s._parkedDrainFallbackTimer`, `s._parkedDrainFallbackFiles`, `s._bootDrainTimer` | _drainPendingAtBootReady | parked-drain-fallback.test.js |

### Invariants

- `_parkHeldDelivery` never arms the park cap, because the cap would inject into the cold or dialog-blocked target the hold protects.
- `_injectText` keeps a producer as a callback on every branch, so parked files are claimed only when the write is imminent and a death mid-hold loses nothing.
- `_injectText` diverts to a park only when the caller opts in with parkable, so self-intents that drive the CLI are never parked.
- `_flushParkedNow` drains everything as one joined injection with the hook's blank-line separator, never N sequential writes.
- `_injectQueueFor` treats absent voice evidence as not speaking, so an unreadable screen delivers rather than wedging the seat.
- `_armParkedDrainFallback` either delivers or leaves a timer armed on every pass, and defers to an armed boot drain timer instead of shortening BOOT_DRAIN_SETTLE_MS.
- `_armParkedDrainFallback` scopes each pass to the file it was armed for, because hasActivePending is name-scoped and would force unrelated mail past the hold check in `_injectText`.

### Hazards

- `_deliverPassive` excludes dead seats and seats without the Claude-shape hooks but not stream seats, so a claude or clodent stream seat gets a pending-store park instead of a stream enqueue.
- `_armParkedDrainFallback` falls through to a forced drain once its deadline passes even while the boot-ready latch is still missing.
- `_maybeParkDelivery` and `_parkDivertFor` arm `_armParkCap`, which forces the park through `_flushParkedNow` after INJECT_QUIET_MAXWAIT with no submit, so a draft left open that long is spliced subject only to the queue's own gates.

## EXEMPT
