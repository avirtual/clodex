# team-tickets.js

## Sandbox clauses, template env and close-line wording — seedClaudeToken … ticketTaskDirLine

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `seedClaudeToken` | gives a box with no Claude auth token one borrowed from shared, then sandbox, then any other box, as a present/seeded/failed/none result | target box auth token (via setAuthToken) | claudeSeedClause | unpinned |
| `filterTemplateEnv` | the one allowlist filter for every agent-initiated template env, returning sessionEnv (or null) plus separate dropped and badType lists | none (reads REVIEWER_ENV_ALLOWLIST) | none | team-role-account.test.js reviewer-read-token-cap.test.js |
| `ticketCloseVerb` | renders the ready-to-fire task done intent that dispatches, hold notices and the close line embed after a prose prefix | none | none | hold-recovery-single-source.test.js |
| `holdRecoveryText` | the one renderer of who clears a held ticket and with which verb, picked by the verifyHold class (hand, spec, infra, box, lead or unchanged) | none | HOLD_RECOVERY.hand, HOLD_RECOVERY.spec, HOLD_RECOVERY.infra | hold-recovery-single-source.test.js ticket-loop-verify-stall-hold.test.js |
| `verifyIsCurrent` | true while a ticket is still at verify in the rework round a verify run started on | none | none | unpinned |
| `heldUnchanged` | true for a closed ticket held at `review: rework-unchanged` | none | none | rework-unchanged.test.js |
| `unchangedSinceRework` | the round entry of the standing REWORK when this close brings the same evidence (spec with tip and review base, or with the artifact set), else null; null on missing evidence, a rework reason not from the loop since the verdict, or a `review-forced` event of the current rework round | none | none | rework-unchanged.test.js |
| `boxRetryState` | what a ticket's automatic box retry is doing for the board and the stall alarm: armed, due (with the not-admitted reason), queued or running on a runner, with the attempt number and the episode deadline | none | boxRetrySince | unpinned |
| `ticketCloseLine` | the CLOSE WITH dispatch line telling a hand only the task done intent closes a ticket, a dm does not | none | ticketCloseVerb | tickets-viewer-path-parity.test.js hold-recovery-single-source.test.js |
| `ticketTaskDirLine` | the TASK DIR dispatch line for the seat that writes the artifact: fact clause plus the so-create-it imperative | none | taskDirRuleClause, taskDirRelative | tickets-viewer-path-parity.test.js review-verdict-ticket.test.js |

### Invariants
- `filterTemplateEnv` returns null rather than an empty map when nothing survives, because create() treats an empty map as a real empty env.
- `ticketCloseVerb` output is inert only because prose precedes it on its line, and `ticketCloseLine` keeps that prefix.
- `holdRecoveryText` is the single renderer every reader of a held ticket uses, so the escalation body, stall alarm, done bounce and respec route agree.
- `taskDirRuleClause` carries facts only, because the reviewer scope embeds it and that seat is read-only; the imperative lives in `ticketTaskDirLine`.
- `filterTemplateEnv` passes only reviewer-allowlist keys because a template is agent-writable and env is an authority surface, and the read-token cap value stays plain digits since the CLI's parseInt reads '6e4' as 6.
- `ticketCloseLine` carries the close verb on every dispatch rather than only in the role prompt, because the prompt is a seeded file that stops re-syncing once its live copy diverges.

### Hazards
- Reflowing text so the verb from `ticketCloseVerb` starts a line makes the anchored intent scanner fire task done and a seat closes its own ticket on receipt.
- Merging the dropped and badType buckets of `filterTemplateEnv` sends an operator to seek approval for a key they already have.
- Copying the prose of `ticketTaskDirLine` or `ticketCloseLine` into a fixture drifts silently, since suites pin delivered bodies byte-for-byte.
- An unknown class passed to `holdRecoveryText` falls back to the hand advice, which tells a seat to re-commit against a failure its branch did not cause.

## Module helpers: reviewer model, ages, seat predicates — reviewerModelArgs … ignoreCwdDir

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `reviewerModelArgs` | the only argv a reviewer template may contribute: a rebuilt model flag and name from the first model token, plus a refused spec | none | cli-adapters.adapterFor | team-hand-template-portable.test.js |
| `standingSeat` | true for a persistence record that is neither minted for a ticket nor a reviewer (an absent record counts as standing) | none | mintedForTicket | team-cost-wiring.test.js |
| `seatCwdInTree` | maps a seat cwd under the project root onto the same spot in a ticket worktree, or the tree root when it escapes | none | none | resolve-seat-shape.test.js |
| `ignoreCwdDir` | writes a star .gitignore into a per-seat cwd dir in the hand's worktree so it stays out of git status, only where none exists; an existing different one is left and a note returned; returns a warning, a note or null | seat cwd dir .gitignore on disk | none | worktree-codex-exclude.test.js |

### Invariants
- `reviewerModelArgs` rebuilds the model argv from the parsed name and never passes template tokens through, so no neighbouring flag can ride along.
- `reviewerModelArgs` lets the first model token decide, valid or not, and refuses a value starting with a dash.
- `seatCwdInTree` returns the tree root for a cwd outside the project root, so a seat never lands outside its tree.

### Hazards
- Dropping the refused result from `reviewerModelArgs` silently spawns a reviewer on the default model the operator did not configure.

## Spawn intent and team activity — createTicketMethods … _forgetTeam

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `createTicketMethods` | factory taking deps and shared that returns every ticket, team and merge verb, grafted onto SessionManager.prototype | none in closure; borrows shared.ticketsStore, nameConflict, SPEC_CONFIRM_MS | accountStore, allTemplates | ticket-mixin-surface.test.js tickets-viewer-path-parity.test.js |
| `_resolveSpawnTemplate` | a spawn's `template:` value to a template: a path-shaped value reads that JSON file, else the spawner team's own template, else one case-insensitive library match; an error string otherwise | none | readTeamJson, allTemplates | unpinned |
| `_validateSeatName` | the spawn intent's name gate: shape, reserved names, then a live or saved holder — exact first, then one differing only in case, named in its own spelling | this.sessions, sessions.json | nameConflict, caseConflictError, isReservedSeatName, isReservedSenderName | session-manager.test.js reserved-cli-config-names.test.js reserved-sender-names.test.js |
| `_handleSpawnIntent` | the agent spawn intent: resolves a template, expands TEAM_ROOT, optionally cuts a worktree, mints the seat with privileged intents stripped | this.sessions, sessions.json (setWorktree), git worktree | _validateSeatName, _resolveSpawnTemplate, _templateShape, filterTemplateEnv, _applyTemplatePersistence | spawn-template-env.test.js spawn-template-team-root.test.js spawn-template-plugin.test.js |
| `teamActivity` | read-only snapshot of one team: per-role seats and tickets, reviewer live and last, open and landed rows, 24h counts | none (reads manifest, tickets.json, this.sessions) | ticketsStore.read, matchSeatRole | ipc-handlers-team.test.js |
| `_teamOf` | the seat's team: roster row first, then the unique root team (teamOf), else the cwd resolver when no roster dep is wired | roster.json (inference write via teamOf) | teamOf, resolveTeam | team-roster.test.js |
| `_teamOfOrNull` | `_teamOf` with a throw read as no team | none | _teamOf | unpinned |
| `_leadGrantTeamOf` | the team whose roster claims the seat, or null | none | teamOfSeat | team-exec-grant.test.js |
| `_heldLeadExecGrants` | the seat's lead-granted exec ids that still hold, with the team they hold under | none | _leadGrantTeamOf, heldLeadExecGrants | team-exec-grant.test.js |
| `_teamByName` | a team manifest by name, a throw or a missing team read as null | none | loadManifest | inbox-asks.test.js |
| `_teamNow` | the current manifest of the team a merge was queued with, or that object when it cannot be read; `gone` names why nothing may merge: the manifest threw and its folder under `teamsDir` is gone, or the team now has another root | none | loadManifest, fs.existsSync | ticket-merge-settings-while-queued.test.js |
| `_teamsOf` | the team names tied on the seat's cwd, for the ambiguity refusals | none | teamsOfCwd | unpinned |
| `_teamsOfRoot` | the team names owning a root, empty when none | none | teamsOfCwd, resolveTeam | ipc-handlers-team.test.js |
| `_noTeamError` | the no-team refusal, naming both teams when a shared root leaves the seat on neither roster | none | _teamsOf | unpinned |
| `_bindRosterSeat` | fire-and-log bindSeat for the loop's own binds (ticket seat, reviewer, spawn) | roster.json | bindSeat | unpinned |
| `_rosterText` | the team roster verb's reply: rows with state, and any quarantined file | none (reads roster.json) | rosterOf | unpinned |
| `_teamBind` | team bind verb: team-create grant, reserved roles and an existing record gate a bindSeat row; grants untouched | roster.json | bindSeat, intentEnabledForSeat | unpinned |
| `_teamUnbind` | team unbind verb: refused while the seat holds an open ticket, then unbindSeat | roster.json | unbindSeat, _openTicketsFor | unpinned |
| `_forgetTeam` | drops every ticket-watch entry whose root matches a deleted team, or whose root no team owns any more, and returns the count | this._ticketWatch | _teamsOfRoot | teams-menu.test.js ipc-handlers-team.test.js |

### Invariants
- `createTicketMethods` keeps ticket state on the manager instance, never in a factory closure, because a closure leaks across managers in one process.
- `_handleSpawnIntent` creates the worktree before create() so the seat boots in it, and records it with setWorktree only after create() mints the record.
- `_handleSpawnIntent` strips privileged intents on this agent-initiated mint and nulls the proxy base rather than honouring a template-chosen one.

### Hazards
- A core method deleted from the manager that a body of `createTicketMethods` calls through this is a runtime TypeError only the mixin-surface test catches.
- Moving the worktree binding in `_handleSpawnIntent` inside the try makes it invisible to the catch that removes a worktree after a failed spawn.
- Both `_handleSpawnIntent` and `_handleTeamReview` call create() with a long positional argument list, so a signature change must update both in the same order.

## team-review verdict — _handleTeamReview … _writeVerdictBody

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleTeamReview` | the lead-only team-review intent for ad-hoc and loop reviews: shapes, refuses unsafe shapes, reserves a scoped name, spawns the reviewer | sessions.json reviewer stub (upsert), this.sessions, review-start watch | resolveSeatShape, _armReviewStartCheck, _deliverParkedActive, _applyTemplatePersistence | reviewer-ticket-name.test.js resolve-seat-shape.test.js |
| `_landVerdictOnTicket` | parses the body's line-anchored ACCEPT or REWORK verdict lines outside `>` quotes, fenced code and indented code, saves the single distinct value onto the in-flight ticket, or returns null (no line, or conflicting lines) so the raw body falls through to the lead | tickets.json (verdict, mustFix, reviewRound, rounds, loopStep cleared) | ticketInFlight, scanVerdict, extractMustFix, recordEvent, _reconcileTickets | review-verdict-ticket.test.js reviewer-round-end.test.js |
| `_reviewBindingOf` | the three keys a ticket reviewer's seat record is stamped with at spawn: the review round it reads, the open rework round, and the commit (the one `_writeTicketDiff` noted for the round, else the stamped head, else the branch tip; null for a report ticket) | none (reads tickets.json rounds, the branch ref) | _notedHead, _branchTipOf | ticket-row-checks.test.js |
| `_noteHead` | keeps in memory the commit git gave for a round's review diff (`diff`) or the one an ACCEPT was given for (`accept`) | this._gitHeads | none | ticket-row-checks.test.js |
| `_notedHead` | the commit `_noteHead` kept for that ticket and round, else null (another round, or the app restarted since) | none (reads this._gitHeads) | none | ticket-row-checks.test.js |
| `_ticketTreeRefusal` | null when the row's folder and branch are one registered worktree of the team repository that no other unfinished ticket names, else the reason key | none (reads tickets.json, `git worktree list`) | gitWorktree.ticketTreeCheck | ticket-row-checks.test.js |
| `_staleVerdictOf` | null when a reviewer's recorded round, rework round and commit still match the ticket and its branch tip (or when the record carries no binding), else the two sides named for the discard notice | none (reads tickets.json, the branch ref) | _verdictTipOf | review-verdict-binding.test.js |
| `_branchTipOf` | the ticket branch's current commit read off the ref in the team root, so it is known while the worktree is absent | none | gitWorktree.revParseSync | unpinned |
| `_verdictTipOf` | the commit a verdict is compared against: the branch tip, else the current round's stamped head | none | _branchTipOf | unpinned |
| `_discardStaleVerdict` | the one lead notice for a verdict that no longer counts (commit read, commit there now, both rounds), then the ticket's continuation: an open ticket stays with its hand, a ticket in review re-runs from verify unless another reviewer is on the tip | tickets.json (via _retryFromVerify on the review arm) | scanVerdict, _liveReviewSeatsFor, _liveReviewerSeat, _retryFromVerify, _gatedDeliver | review-verdict-binding.test.js |
| `_landUnreviewedAccept` | records a staging ticket's green own-scope verify as an ACCEPT with no reviewer: mustFix 0, unreviewed on the ticket and its round, and the verified tip as the round's headSha; `refused` when the row names no staging branch or not the one of the team now | tickets.json (via _saveRoundVerdict) | _saveRoundVerdict | ticket-auto-merge-staging.test.js ticket-row-checks.test.js |
| `_saveRoundVerdict` | the one store write of a round's verdict, shared by the reviewer and the unreviewed staging path: stamps the ticket and its round entry, queues the merge on an ACCEPT, clears loopStep | tickets.json (verdict, mustFix, unreviewed, reviewRound, rounds, mergeWaiting, loopStep cleared) | ticketInFlight, recordEvent, _reconcileTickets | ticket-auto-merge-staging.test.js |
| `_writeVerdictBody` | writes the full verdict prose beside the reviewed diff in the task dir and stamps the round's verdictFile, returning ok and path | task dir verdict file, tickets.json rounds | _hostTicketDir, _stampRoundFile | review-verdict-ticket.test.js |

### Invariants
- `_handleTeamReview` refuses a busy verify ticket only when no ticket id was passed, since the loop's own reviewer spawn arrives for a ticket in verify.
- `_handleTeamReview` makes every refusal before the synchronous persistence upsert, because that upsert is the name reservation.
- `_landVerdictOnTicket` counts the round on the ticket, not the reviewer name index, and deletes loopStep in the same save that makes the verdict durable.
- `_landVerdictOnTicket` reads only lines outside `>` quotes, ``` / ~~~ fences and 4-space/tab indented code, because the previous round's verdict and the hand's report arrive quoted, fenced or indented in the new body; a quote exclusion alone let a fenced echoed ACCEPT win.
- `_landVerdictOnTicket` returns null when the surviving verdict lines disagree, so an ambiguous body goes to the lead instead of being guessed.
- `_handleTeamReview` fails open when the board cannot be read while checking for a busy verify ticket, because team-review is the escape hatch for when the loop cannot spawn a reviewer.
- `_handleTeamReview` names a ticket's reviewer from the ticket and its round, falls back to the counter name rather than refusing when that name is taken, and never bumps the round at spawn because the rework ladder reads verdicts, not spawns.
- `_handleTeamReview` writes `wireLabel` and `reviewTicket` in the same synchronous upsert as the name reservation, because create() and review-done read them back off the record and a field written after the deferred create() routes nothing.

### Hazards
- Letting the onReply diversion in `_handleTeamReview` suppress a reply loses the template and tool-cap refusals the loop turns into escalations.
- Deriving the round in `_handleTeamReview` from the mint index instead of the ticket bills a later round's spend to an earlier round's label.
- Un-anchoring the verdict regex in `_landVerdictOnTicket` lands the old round's quoted ACCEPT on a ticket the reviewer just sent back.

## Seat ledger and cost stamps — _seatLedger … _stampSeatCost

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_seatLedger` | a seat's lifetime spend from persisted wire-totals rows plus a gated live overlay for its current session id | none (reads wire-totals.json, this._wireTelemetry) | teamCost.sumSessions | team-cost-wiring.test.js review-cost-durable.test.js |
| `_stampSeatCost` | at a seat boundary, appends a standing seat's spend since its last stamp to the team ledger and advances its cursor | team ledger file, cost-cursor.json | _seatLedger, _readSeatCursors, _appendTeamLedger, _writeSeatCursor | team-cost-wiring.test.js |

### Invariants
- `_seatLedger` applies the live overlay only when the wire's session id matches the record and the cost is a finite number.
- `_stampSeatCost` must run before the seat's persistence record is removed, because no record means no stamp.
- `_readSeatCursors` returns null on an unreadable cursor file, and `_stampSeatCost` then drops the stamp rather than re-billing every seat.
- `_seatLedger` needs both readers, because the persisted wire-totals file lags about a second and misses the reviewer's last turn, the biggest one.

### Hazards
- Dropping the session-id gate in `_seatLedger` bills a dead round's ledger to a live seat that reuses the counter name.
- `_stampSeatCost` appends the ledger row before `_writeSeatCursor`, so a failed cursor write means the next stamp re-counts that delta.

## Verdict routing — _writeReviewCost … _notifyLeadOfVerdict

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_writeReviewCost` | prices one review round and appends it to the ticket's review-cost artifact and the team ledger before the reviewer is torn down | task dir review-cost file, team ledger file | _seatLedger, _hostTicketDir, _appendTeamLedger | review-cost-durable.test.js team-cost-wiring.test.js |
| `_dispatchReworkFromVerdict` | turns a REWORK verdict into a rework hand-off carrying the must-fix list and saved verdict path, returning ok false instead of throwing | tickets.json (via the reject) | _rejectTicketFromLoop | unpinned |
| `_notifyLeadOfVerdict` | tells the lead a verdict landed as a short summary plus the saved verdict path, after the verdict is durable | task dir verdict file, lead inbox | _writeVerdictBody, _verdictBriefLines, _verdictOwesLeadNothing, _deliverRide, _gatedDeliver | merged-notice-owes-accept.test.js ticket-marker-surface.test.js lead-notice-ride.test.js |
| `_verdictOwesLeadNothing` | true for an ACCEPT whose ticket has a merge queued or is a report ticket whose done report did not ride, and for a REWORK whose dispatch reached the hand: the notice rides instead of waking | none | _teamOfOrNull, _loadTicket | lead-notice-ride.test.js |

### Invariants
- `_writeReviewCost` takes the seat record as an argument captured before the reap and never re-resolves it by name.
- `_writeReviewCost` returns on every failure arm, so pricing a review can never cost the verdict or strand the seat.
- `_notifyLeadOfVerdict` runs after `_landVerdictOnTicket` has saved, and is fully wrapped so a throw cannot unwind a durable verdict.

### Hazards
- Giving an ACCEPT a step line in `_notifyLeadOfVerdict` invites an accept that destroys the worktree the auto-merge is about to read.
- Hoisting `_notifyLeadOfVerdict` above the verdict save lets a notify throw lose the verdict.
- Re-resolving the record by name inside `_writeReviewCost` looks like a tidy-up and captures nothing once kill() has removed it.

## Auto-merge — _queueAutoMerge … _notifyMergeLanded

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_queueAutoMerge` | serializes every ACCEPT auto-merge process-wide on one promise chain, counting and listing what is held | this._mergeChain, this._mergePending, this._mergeHeld | _autoMergeTicket | ticket-auto-merge-hold.test.js ticket-auto-merge-staging.test.js ticket-auto-merge-trunk.test.js ticket-auto-merge-undecided.test.js ticket-auto-merge-verify.test.js ticket-auto-merge-waiting.test.js |
| `_takeMergeTurn` | puts an entry at the tail of the merge chain and resolves when its turn comes; the link behind it opens at `_endMergeTurn` | this._mergeChain, this._mergePending, this._mergeHeld, this._mergeTurns | none | ticket-merge-runner-retry.test.js |
| `_endMergeTurn` | takes an entry off the merge chain, running or still queued, and lets the next one run; `away` keeps it listed as a run that comes back | this._mergePending, this._mergeHeld, this._mergeTurns, this._mergeAway | none | ticket-merge-runner-retry.test.js |
| `_mergesInHand` | the entries on the merge chain plus the runs that left it to wait for their runner | reads this._mergeHeld, this._mergeAway | none | ticket-merge-runner-retry.test.js |
| `_mergesWaiting` | the auto-merge turns of one team and target that are on the chain and have not started, in turn order; each target resolved against the current manifest, not the one the turn was queued with | reads this._mergeHeld | _teamNow, gitWorktree.mergeTargetFor | ticket-merge-candidate-edges.test.js ticket-merge-settings-while-queued.test.js |
| `_stampMergeAhead` | `candidate` lane: stamps a waiting row `queued` with the ticket ahead of it on the chain that will merge, or to a plain `queued` that keeps the `parked` record when nothing is ahead and it was parked behind a hold; returns whether the merge takes that lane | tickets.json (mergeWaiting, mergeWaitingHold) | _willMerge | ticket-merge-candidate-edges.test.js |
| `_willMerge` | whether an entry of the merge chain stands for a merge still to come: not a re-verify, and not a ticket rejected, cancelled or closed out since | none | _mergeAbandonedWhy | ticket-merge-candidate-edges.test.js |
| `_restampMergesAhead` | after a reject, a cancel, a close-out or a run that leaves the chain to wait: gives every candidate-lane ticket on the chain the merge now ahead of it | tickets.json (mergeWaiting, mergeWaitingHold) | _stampMergeAhead | ticket-merge-candidate-edges.test.js |
| `_resumeHostHeldMerges` | requeues every auto-merge `_autoMergeTicket` held under an active host hold, once | this._mergeHostHeld | _queueAutoMerge | ticket-auto-merge-trunk.test.js |
| `inFlightRestartHolds` | the work that should hold a restart: in-flight exec runs (`{ text, startedAt }`) followed by the running and queued merges (strings) | reads this._mergeHeld | inFlightExecHolds, inFlightMerges | exec-run-lost-restart.test.js headless-reboot.test.js ticket-auto-merge-waiting.test.js |
| `_requeueWaitingMerges` | boot recovery: marks merge holds with a dead owner unverified, waits for the leads concerned, tells the ticket each names, and settles every done ACCEPT ticket stamped waiting through `_requeueOneWaiting`, tells the asker of a verify or check that was still queued, and re-verifies the holds left by a restart or a crash through `_reverifyAtBoot`, each once its holder team's lead wait, notices and requeues are done and the notice owed to the asker of its own hold is given, without waiting for any other team or asker | tickets.json (all teams), merge-hold records | _normaliseStaleHolds, _awaitBootLeads, _tellStaleHold, _tellStaleAsker, _tellDroppedAsk, _requeueOneWaiting, _reverifyAtBoot | ticket-auto-merge-trunk.test.js team-shared-root.test.js |
| `_reverifyAtBoot` | runs the suite once more, with no lead asking, on a hold whose cause is restart or a first crash; waits up to five minutes each for the lead and for a gate runner; a run that could not start is told once | merge-hold record (cause.refusalTold) | _heldTeam, _awaitBootLeads, _awaitBootRunner, _reverifyHold, _gatedDeliver | ticket-auto-merge-undecided.test.js ticket-auto-merge-verify.test.js |
| `_requeueUnlistedMerges` | the boot requeue of one team whose board could not be read then, run by a watchdog sweep: waits for the lead seat, then drops stale candidates and settles the waiting rows that nobody works on | tickets.json | _awaitBootLeads, _mergeInWork, _discardStaleCandidate, _requeueOneWaiting | ticket-board-unread.test.js |
| `_mergeInWork` | whether a ticket's merge is on or away from the merge chain, waits behind a hold, a restart or the suite lock, or has a merge step owed to a sweep | none | _mergesInHand, _lockWaitsOf, _boardOwedKey | ticket-board-unread.test.js |
| `_requeueOneWaiting` | runs `_requeueWaitingRow` for one row, and owes it to the next watchdog sweep when the board cannot be read | `this._boardOwed` | _requeueWaitingRow, _oweToBoard | ticket-auto-merge-hold.test.js |
| `_requeueWaitingRow` | one waiting row at boot. A candidate-lane row goes to `_recoverMergeCandidate` or back into the lane; any other is decided from the merge-hold record: requeue, clear a hand-landed one, escalate a landed merge with no result, or watch a record another process owns | tickets.json, merge-hold record | _currentHold, _escalateStaleMerge, _escalateUnrecordedMerge, _watchHeldTrunk, _queueAutoMerge | ticket-board-unread.test.js |
| `_requeueMergeAtBoot` | queues the auto-merge again from the row alone, with the verdict text read back and any rebuild count carried | tickets.json, verdict file | _queueAutoMerge | ticket-merge-candidate-restart.test.js |
| `_discardStaleCandidate` | drops the candidate stamps of a row rejected or cancelled before the restart | tickets.json (mergeWaiting, mergeCandidate) | none | ticket-merge-candidate-restart.test.js |
| `_normaliseDeadHold` | turns a claimed or verifying record whose owner is gone into unverified with cause `crash` (at boot `restart`, told to nobody, when the run was waiting to ask the runner again; a retry cut while the runner had it is a `crash`), never into no record; `_claimLanding` fills the sha of a claim whose merge did land | merge-hold record | mergeHold, _claimLanding | ticket-auto-merge-hold.test.js ticket-auto-merge-premerge.test.js |
| `_currentHold` | the record as it stands now: normalises a dead one and tells the tickets it names | merge-hold record | _normaliseDeadHold, _heldTeam, _tellStaleHold, _tellStaleAsker | ticket-auto-merge-hold.test.js ticket-auto-merge-verify.test.js |
| `_tellStaleHold` | tells the lead of the ticket an abandoned hold names, once, by whoever marked it | tickets.json | _escalateStaleMerge, _gatedDeliver | ticket-auto-merge-hold.test.js ticket-auto-merge-verify.test.js |
| `_tellStaleAsker` | tells the lead who asked for a re-verify that was cut short, or at boot the holder's lead when that seat is gone, unless that lead already hears it as the lead of a ticket the hold names | merge-hold record | _heldTeam, _gatedDeliver | ticket-auto-merge-verify.test.js ticket-merge-chain-asks.test.js |
| `_parkHeldMerge` | puts a merge that met a hold behind it: `trunk-held` stamp, one notice per hold, a waiter in `_mergeTrunkHeld` | tickets.json (mergeWaiting, mergeWaitingHold, mergeUnsure), this._mergeTrunkHeld | _tellMergeWaiting, _watchHeldTrunk | ticket-auto-merge-hold.test.js |
| `_checkHeldTrunk` | the timed re-read of one held record, for a hold that ends in another process or by hand: runs the waiters it no longer holds, resends an undelivered notice | this._mergeTrunkHeld | mergeHold | ticket-auto-merge-hold.test.js |
| `_takeHeldMerges` | removes and returns the merges waiting on one record, so the timed check can no longer start them | this._mergeTrunkHeld | none | ticket-auto-merge-verify.test.js |
| `_wakeHeldMerges` | starts every merge waiting on a record this process just released | this._mergeTrunkHeld | _takeHeldMerges, _queueAutoMerge | ticket-auto-merge-hold.test.js |
| `_heldWaiters` | the tickets waiting behind one record in this process, with their leads | none | none | ticket-auto-merge-verify.test.js |
| `_holdRunning` | whether a merge or verify under this record is in flight: this process's own by `_holdBusy`, any other by owner liveness | none | mergeHold | ticket-auto-merge-verify.test.js |
| `_heldTrunkOf` | the merge hold on a ticket's target, the entry naming that ticket, and why the ticket may not act on it | none | mergeHold, heldEntryOf | ticket-auto-merge-verify.test.js |
| `_taskVerifyLanded` | the landed-merge arm of task verify: refuses an unreadable, foreign-host or running hold, else re-verifies it | none | _heldTrunkOf, _holdRunning, _reverifyHold | ticket-auto-merge-verify.test.js |
| `_reverifyHold` | queues one re-verify of a held ref on the merge chain, asked for by a lead or by the loop; a lead's request is kept in the team dir until the run starts | this._holdVerifyQueued, chain-asks.json | _onMergeChain, _noteChainAsk, _runHoldVerify | ticket-auto-merge-verify.test.js |
| `_noteChainAsk` | records a verify or staging check a lead queued on the merge chain, with this app as its owner; returns the call that drops it | chain-asks.json | _readChainAsks, _writeChainAsks | ticket-merge-chain-asks.test.js |
| `_tellDroppedAsk` | boot: tells the asker of a queued verify or check, or the lead when that seat is gone, that the restart dropped it and how to ask again, then drops the record | chain-asks.json | _awaitBootLeads, _tellDroppedVerify, _gatedDeliver, _dropChainAsk | ticket-merge-chain-asks.test.js ticket-auto-merge-staging.test.js |
| `_runHoldVerify` | on the chain: normalises a dead record, checks the merge checkout is the clean tip, takes the record to verifying and hands the tip to `_verifyLandedMerge` | merge-hold record | _normaliseDeadHold, _leftUnverified, _verifyLandedMerge | ticket-auto-merge-verify.test.js |
| `_leftUnverified` | whether a row is still in the state its held merge left it, so settling may touch it | none | _mergedTipOf | ticket-auto-merge-verify.test.js |
| `_mergeFate` | whether a held merge still stands on the target, and the revert that removed it | none | _standingMerge, _mergedTipOf | ticket-auto-merge-verify.test.js |
| `_settleHold` | after a hold ended by a green re-verify or an override: settles every merge the record names and tells the other leads | tickets.json | _settleHeldMerge, _gatedDeliver | ticket-auto-merge-undecided.test.js ticket-auto-merge-verify.test.js |
| `_settleHeldMerge` | one named merge: closes out a standing one, stamps `reverted` and tells the lead for one undone by hand | tickets.json | _mergeFate, _settleLandedMerge | ticket-auto-merge-verify.test.js |
| `_tellHoldRun` | tells the lead who asked, and the holder's lead when its row was left alone, what a re-verify gave | none | _gatedDeliver | ticket-auto-merge-undecided.test.js ticket-auto-merge-verify.test.js |
| `_suiteLockHolder` | the live pid holding the root checkout's suite lock, or null when absent or dead | reads .test-digest.lock pid file | isAlive | ticket-auto-merge-waiting.test.js |
| `_requeueLockWaits` | the turn that finds a team's suite lock free queues every merge deferred behind it again, oldest first deferral first, before `_mergeThroughCandidate` looks for a mate; `_requeueLockWait` adds the time since the deferral to the retry's `heldMs` and does nothing for a wait already taken off the list | this._mergeLockWaits (per team root) | _requeueLockWait, _queueAutoMerge | ticket-merge-batch.test.js ticket-auto-merge-waiting.test.js |
| `_stampMergeError` | re-load, mutate and save of the board's mergeError: a step sets it with a merge-failed event, null clears it | tickets.json (mergeError, escalationUndelivered) | recordEvent | ticket-auto-merge-waiting.test.js task-respec.test.js |
| `_stampMergeHold` | re-load, mutate and save of the row's copy of the merge hold (ref, sha, cause, since), for display; the record in the git directory is the authority | tickets.json (mergeHold) | none | ticket-auto-merge-hold.test.js |
| `_stampMergeWaiting` | re-load, mutate and save of a deferred merge's mergeWaiting reason and what it waits behind, kept apart from mergeError | tickets.json (mergeWaiting, mergeWaitingHold, mergeUnsure) | none | task-respec.test.js |
| `_autoMergeTicket` | re-reads the team manifest first, so trunk and lane are the current ones and a deleted team ends in a log line and no merge; gates an ACCEPTed branch (refusing at must-fix on any live REWORK line or more than one live MUST-FIX header), waits behind a standing merge hold through `_parkHeldMerge`, claims the merge hold, merges with --no-ff and hands the landed merge to `_verifyLandedMerge`; a claim whose merge did not land is dropped in the finally | tickets.json, merge message file, git commits in the team root, retry timer, merge-hold record | mergeHold, gitWorktree.mergeNoFf, _verifyLandedMerge | ticket-auto-merge-accept.test.js ticket-auto-merge-changelog.test.js ticket-auto-merge-hold.test.js ticket-auto-merge-staging.test.js ticket-auto-merge-steps.test.js ticket-auto-merge-trunk.test.js ticket-auto-merge-waiting.test.js ticket-merge-settings-while-queued.test.js clodex-team.test.js |
| `_verifyLandedMerge` | the one path that decides a post-merge run: runs the suite (none for a staging ticket), binds the result to the expected sha with `postMergeVerdict`, measures a fallback home red (any home red of a boot run) twice, then settles a green (the second run's included), keeps a red whose names all failed at the pre-merge tip (measured first when no result is on record), reverts a red merge, or keeps the merge as unverified | merge-hold record, tickets.json, revert commit in the merge site | _runTicketSuite, _remeasureLanded, _measurePreMerge, _settleLandedMerge, _keepUnverifiedMerge, gitWorktree.revertCommit | ticket-auto-merge-hold.test.js ticket-auto-merge-undecided.test.js ticket-auto-merge-verify.test.js |
| `_mergeThroughCandidate` | the `candidate` merge lane after the gates of `_autoMergeTicket`: build and test, record the green, publish; three rebuilds when the trunk moved, else the lead | tickets.json (mergeWaiting, mergeCandidate) | _testMergeCandidate, _stampMergeCandidate, _landMergeCandidate, _sendBackBySuite | ticket-merge-candidate.test.js |
| `_candidateNotPublished` | what a refused publish means, in the lane and at boot: the rebuild count to build again with, kept on the row, or null once the lead is told or the ticket was abandoned | tickets.json (mergeCandidate) | _stampMergeCandidate | ticket-merge-candidate-refusals.test.js |
| `_mergeReady` | the gates on one accepted ticket before any merge of it: the verdict is a clean ACCEPT, the folder and branch match `git worktree list`, the recorded base is in the branch, the branch is at the reviewed commit; gives that commit, or the step and text of the refusal | none | scanVerdict, countMustFix, _ticketTreeRefusal, _notedHead, gitWorktree.isMerged | ticket-merge-batch.test.js ticket-row-checks.test.js |
| `_batchMate` | under `merge-batch 2`: the first waiting ticket for the same trunk that may be tested together with this one | none | _mergesWaiting, _mergeAbandonedWhy, _mergeReady | ticket-merge-batch.test.js |
| `_mergeBatch` | marks two tickets, tests both merges in one run, records the green on both rows, moves the trunk once and closes both out; false when it was discarded | tickets.json (mergeCandidate.batch, mergeBatched, mergeWaiting), the trunk | _testMergeBatch, _stampMergeBatch, _publishMergeCandidate, _landMergeCandidate, _discardMergeBatch | ticket-merge-batch.test.js |
| `_discardMergeBatch` | clears the batch from both rows and gives the second ticket its turn back, queued again when that turn had passed | tickets.json, merge chain | _stampMergeBatch, _queueAutoMerge, _restampMergesAhead | ticket-merge-batch.test.js |
| `_retakeMergeTurn` | the merge turn a pair's first ticket gave up to wait for its runner, taken again before that ticket goes on alone; null when it still has the turn or was itself abandoned | merge chain | _takeMergeTurn | ticket-merge-batch.test.js |
| `_testMergeBatch` | builds both merges in one scratch checkout and runs the suite once on the last | scratch worktree | _inCandidateScratch, gitWorktree.buildMergeCandidate, _runCandidateSuite | ticket-merge-batch.test.js |
| `_skipRiddenTurn` | the merge turn of a ticket that is being tested in another one's run: passes without a merge | the turn's riding mark | none | ticket-merge-batch.test.js |
| `_clearMergeBatch` | boot: drops the record of a pair that never reached the trunk from one row, and the pair's scratch checkout when its owner is gone | tickets.json, scratch worktree | gitWorktree.removeMergeCandidate, _stampMergeCandidate | ticket-merge-batch.test.js |
| `_recoverMergeCandidate` | boot, on the merge chain: settles a row stopped with a tested merge on record through `_settleCandidateAtBoot`, then requeues it or clears its stamp | tickets.json | _settleCandidateAtBoot, _requeueMergeAtBoot | ticket-merge-candidate-restart.test.js |
| `_settleCandidateAtBoot` | compares the record with git: close out what landed and still stands, publish what did not, discard an earlier round, escalate `candidate-record` when they disagree; a pair not on the trunk is cleared, never published; true to build again | tickets.json (mergeCandidate), the trunk | _mergeFate, _landMergeCandidate, _candidateNotPublished | ticket-merge-candidate-restart.test.js |
| `_sweepMergeCandidates` | boot: removes registered candidate checkouts whose owner file names a Clodex that is gone; one with no owner file is left and logged | scratch worktrees | gitWorktree.listMergeCandidates, _candidateOwner, gitWorktree.removeMergeCandidate | ticket-merge-candidate-restart.test.js |
| `_candidateOwner` | who an owner file names: none, dead, mine or elsewhere | none | mergeHold | ticket-merge-candidate-restart.test.js |
| `_checkoutNames` | failing test names with every spelling of the measuring checkout — its path, its real path, the root, the root's real path and the runner box's `BOX_TREE` — rewritten to the root's real path, so a trunk run and a candidate run name the same test | none | fs.realpathSync | ticket-merge-candidate-trunk.test.js ticket-auto-merge-premerge.test.js |
| `_candidateRunElsewhere` | whether another live process tests this ticket's candidate, alone or in a pair; if so, looks again every 30 s and requeues the row once that owner is gone | retry timer | _candidateOwner, _requeueOneWaiting | ticket-merge-candidate-restart.test.js |
| `_publishMergeCandidate` | the checks right before the fast-forward, and the fast-forward; null once the trunk carries the merge | the trunk | gitWorktree.publishMergeCandidate | ticket-merge-candidate-refusals.test.js |
| `_inCandidateScratch` | claims the ticket's scratch checkout, runs one piece of work there and removes it on every path | scratch worktree, owner file | gitWorktree.removeMergeCandidate | ticket-merge-candidate-trunk.test.js |
| `_testMergeCandidate` | builds the would-be merge in a scratch checkout removed on every path and runs the suite on it, twice when red | scratch worktree | _inCandidateScratch, gitWorktree.buildMergeCandidate, _runCandidateSuite, _keepCandidateOutput | ticket-merge-candidate-refusals.test.js |
| `_trunkUnderRed` | after a double red: the suite result of the trunk commit the candidate was built on, from the history or from one run in the scratch checkout; no run when a name list may be cut short | scratch worktree, history.jsonl | _inCandidateScratch, _runCandidateSuite, mergeHold.lastResult, mergeHold.recordResult | ticket-merge-candidate-trunk.test.js |
| `_tellCandidateElsewhere` | the one notice to the lead when a row starts waiting for a candidate checkout another process owns | none | _gatedDeliver | ticket-merge-candidate-restart.test.js |
| `_landMergeCandidate` | publishes the merge the row's `mergeCandidate` records by fast-forward and settles it, from that record alone, or from the `tested` one of the run that just made it; at boot `landed` skips the publish | tickets.json (mergeCandidate), the trunk | gitWorktree.publishMergeCandidate, _settleLandedMerge | ticket-merge-candidate.test.js |
| `_sendBackBySuite` | reopens a ticket whose candidate was red twice on a shared test, stamping `sentBackBy` for the next review scope, or tells the lead `trunk-red` when the trunk already failed them all | tickets.json | _rejectTicketFromLoop | ticket-merge-candidate-refusals.test.js |
| `_sendBackBySlowGate` | sends a ticket with no branch suite back to its hand when both candidate runs were slow-only on a test in a file its branch changed; false leaves the undecided path | tickets.json | _slowTestsOwned, _sendBackMerge | ticket-loop-review-first.test.js |
| `_sendBackMerge` | the rework round of a merge the suite refused, or `merge: suite` to the lead when it cannot be sent | tickets.json | _rejectTicketFromLoop, _escalateTicket | ticket-loop-review-first.test.js |
| `_measurePreMerge` | the one run of a hold on the commit its merge was made onto, in a scratch checkout removed on every path; records a complete result, else says why there is none | scratch worktree, merge-hold record (preMerge), history.jsonl | gitWorktree.checkoutDetached, _remeasureLanded, mergeHold.recordResult, gitWorktree.removeWorktree | ticket-auto-merge-premerge.test.js |
| `_remeasureLanded` | a further run for a red landed merge, on the merge or on the commit before it: gives the record a new deadline first, and runs nothing for a team whose current manifest has no gate runner while a restart waits | merge-hold record (owner.deadline) | _postMergeCeilings, _runTicketSuite | ticket-auto-merge-premerge.test.js ticket-auto-merge-undecided.test.js |
| `_keepUnverifiedMerge` | keeps an undecided merge: marks the record unverified with its cause and run, stamps the row and escalates `merge: unverified` | merge-hold record, tickets.json (mergeError, mergeHold) | mergeHold, _stampMergeHold, _stampMergeError, _escalateTicket | ticket-auto-merge-hold.test.js ticket-auto-merge-verify.test.js |
| `_settleLandedMerge` | closes out a verified merge and sends its MERGED notice | tickets.json | _closeOutMergedTicket, _mergeTouchedChangelog, _notifyMergeLanded | ticket-auto-merge-hold.test.js |
| `_mergeTouchedChangelog` | measures whether the merged range touched the root CHANGELOG.md (a header naming it on either side, so a move out of the root reads as touched) and whether it exists, known false for anything unproven | none (reads diff text, stats CHANGELOG.md) | gitWorktree.diffText | ticket-auto-merge-accept.test.js |
| `_notifyMergeLanded` | one lead DM for a landed merge: sha, tip drift, close-out or step owed, suite, union and CHANGELOG state; stamps merged | tickets.json (merged stamp), lead inbox | _stampMerged, _gatedDeliver, closeOutDetail | merged-notice-owes-accept.test.js ticket-auto-merge-accept.test.js ticket-auto-merge-changelog.test.js |

### Invariants
- `_queueAutoMerge` runs one merge at a time process-wide, with the catch inside each link so one rejected merge cannot break the chain.
- `_autoMergeTicket` leaves mergeWaiting set only on the defer arm, clearing it for every other exit in its finally.
- `_autoMergeTicket`'s `fail` re-reads the ticket before any merge ran and logs ABANDONED instead of stamping when it is gone, reopened, rejected or closed out.
- `_autoMergeTicket` merges `rounds[reviewRound].headSha`, never the branch ref, and refuses at `moved` when that stamp is missing and at `tip-not-reviewed` when the tip git gives differs from it or from the commit `_notedHead` kept for the ACCEPT; `_requeueOneWaiting` inherits the gate.
- `_autoMergeTicket` retries only the suite-in-flight arm, through `_deferMergeForLock`: the wait goes on the team's list and its timer re-enters via `_requeueLockWait`; a merge behind a hold is not retried but woken, by `_wakeHeldMerges` or `_checkHeldTrunk`.
- `_autoMergeTicket`'s twenty-minute and one-hour budgets read the retry's `heldMs`, the time spent deferred behind a holder, never the wall clock since the first deferral; `_requeueLockWaits` runs after the lock probe and before `_mergeThroughCandidate`, so the requeued merges are in the chain when `_batchMate` reads it.
- `_autoMergeTicket` claims the hold in the same synchronous stretch as the last `abandonedWhy`, so `mergeHold.claim` must stay synchronous.
- `_suiteLockHolder` keeps the liveness probe outside the read's catch, so a probe fault reaches the catch-all rather than reading as no suite running.
- `_verifyLandedMerge` reverts only on `postMergeVerdict`'s red, read again after the lock gate, and a red measured twice only when both runs share a name in `failingNames`, and never when `lastResult` at the pre-merge tip already holds every name; no other outcome, a timeout and a throw included, may touch the trunk.
- `_mergeTouchedChangelog` keeps the header pattern's path prefix optional (diff.noprefix emits none) and `^`-anchored, and every misread fails toward asking the lead to look, never toward saying nothing is owed.

### Hazards
- Adding an await in `_autoMergeTicket` between the last state re-read and the merge reopens the window where a task reject lands and the merge still goes on the trunk.
- Letting the evidence dump in `_verifyLandedMerge` throw before the revert reaches its catch, which keeps a red merge on the trunk as unverified.
- A reflow or multi-line interpolation in `_notifyMergeLanded` that puts the task accept verb at column 1 makes the lead auto-accept and destroy the worktree.
- Turning a known-false path of `_mergeTouchedChangelog` into a claim either ships a release without notes or trains the lead to skip the line.
- An await in `_verifyLandedMerge` between its last read of HEAD and the revert, or between the verdict and a green release, acts on a commit the suite did not run on.
- Stamping mergeWaiting on the defer arm of `_autoMergeTicket` without its synchronous `_mergeStillOwed` re-read writes the field back after a task accept cleared it, and `deferred` then makes the finally keep it.

## review-done intent — _handleReviewDone … _handleReviewDone

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleReviewDone` | Closes out a review-done verdict: discards one whose round or commit the ticket has left, else lands it on the ticket (else to the lead), books spend, retires the seat, kicks merge or rework | ticket record, verdict body file, review cost row, reviewer persistence record (dropped by kill) | _staleVerdictOf, _discardStaleVerdict, _landVerdictOnTicket, _queueAutoMerge, _dispatchReworkFromVerdict, _notifyLeadOfVerdict | review-verdict-ticket.test.js review-cost-durable.test.js ticket-auto-merge-staging.test.js ticket-auto-merge-waiting.test.js |
| `_handleReviewDone.bookReview` | Books the review's cost row once, called right before each kill because both teardowns destroy the record joining spend to ticket | closure booked latch, review cost ledger | _writeReviewCost, _loadTicket | review-verdict-ticket.test.js |

### Invariants
- A ticket review's verdict lands on the ticket record through `_landVerdictOnTicket` only after `_staleVerdictOf` finds the ticket still in the reviewer's round and its branch at the reviewed commit; a stale one is discarded with one lead notice, and lead delivery of the raw body is reached only when the ticket cannot be resolved or the verdict does not parse.
- `bookReview` is bound to each kill rather than run once up front, which is the fix for a double-booked re-fired review.
- On ACCEPT, `_handleReviewDone` queues the merge through `_queueAutoMerge` unawaited and only after the verdict is durable and the reviewer is retired.

### Hazards
- In `_handleReviewDone` the broadcast and context-action sends between the landed verdict and `kill` are unwrapped, so a throw there strands a live reviewer on a decided ticket.
- Calling `bookReview` in the undelivered-verdict arm of `_handleReviewDone` (where the seat stays live) books a row that a re-fire books again.
- Widening the return of `_landVerdictOnTicket` to carry the team is warned against; `_handleReviewDone` re-resolves the team from the reviewer's cwd instead.

## Team verbs: create, team, trunk, sandbox, role templates — _classifyTeamRoot … _hostIsThisTeamsCode

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_classifyTeamRoot` | Classifies a would-be team root as new-absent, new-empty or takeover, or refuses it (parent-missing, is-file, files-no-repo, no-commits) | none (stats and reads the root) | gitWorktree.repoToplevel, gitWorktree.hasCommit | team-create-root.test.js team-kits.test.js |
| `_handleTeamCreate` | Validates, dry-runs createTeam, creates and git-inits a NEW root (a takeover root is untouched), writes team and brief, spawns the lead | root dir and its git repo, team dir files, team-project append prompt, new lead seat | _classifyTeamRoot, createTeam, teamPromptSave, _handleSpawnIntent | team-manifest.test.js team-hand-template-portable.test.js session-manager.test.js |
| `_handleTeam` | Lead-only dispatcher for team verbs: role add/set/rm/rename, gather, set-lead, watchdog, template and prompt save or rm, trunk, sandbox | team.json, team templates and prompts dirs, app menu | _deriveRoleModelTemplate, _deriveRoleEffortTemplate, _handleTeamTrunk, _handleTeamSandbox | team-file-intents.test.js team-role-kvs.test.js team-gather.test.js |
| `_handleTeamExecGrant` | Lead verbs exec-grant, exec-revoke and exec-list: delegates a team exec definition the lead may run to a roster seat, as a teamExecGrants entry | sessions.json, seat.json, host log, seat inbox | leadExecRefusal, _heldLeadExecGrants, _deliverMessage | team-exec-grant.test.js |
| `_handleTeamTrunk` | Reports the team's trunk (explicit or repo default) or sets it after checking the branch exists locally | team.json trunk | gitWorktree.mergeTargetFor, gitWorktree.localBranches, setTeamTrunk | ticket-auto-merge-trunk.test.js |
| `_handleTeamStaging` | Reports the staging branch and where its merges happen, sets it after checking it exists and is not the trunk, clears it unless an open ticket is stamped for it, and on off or a change removes the old loop checkout when clean and at the tip | team.json staging, the loop's staging worktree | teamStaging.stagingSite, teamStaging.retireStagingCheckout, setTeamStaging | team-staging.test.js |
| `_promoteStaging` | Freezes the staging tip on a promote branch and worktree and files one lead-assigned ticket already at verify, stamped `promotion`, then runs the loop; refuses with no staging, nothing ahead, an open promotion, a red check at the tip, or a staging merge or check on the merge chain | tickets.json, the promote branch and worktree | _stagingAhead, gitWorktree.createWorktree, _linkSetupPaths, _runTicketLoop | ticket-auto-merge-staging.test.js |
| `_handleTeamTestRoots` | Reports the team's test roots (set or the default test cli/test), clears them on off, or sets them after checking each is a valid repo-relative directory that exists in the root | team.json testRoots | normalizeTestRoots, setTeamTestRoots | team-test-roots.test.js |
| `_handleTeamUnionPaths` | Reports the team's union paths (or none), clears them on off, or sets them after checking each is a valid repo-relative file path (no glob) that is a file in the root | team.json unionPaths | normalizeUnionPaths, setTeamUnionPaths | team-test-roots.test.js |
| `_handleTeamRegenPaths` | Reports the team's regen paths (or none), clears them on off, or sets them from `<file>=<script> gen:<path> check:<path>` tokens after checking each file and gen/check path is a file in the root, each script is in the root's package.json, and every entry names a gen or a check | team.json regenPaths | normalizeUnionPaths, normalizeRegenPaths, setTeamRegenPaths | team-test-roots.test.js |
| `_regenBuild` | the regen options a candidate build gets: the team's regenPaths with a node_modules linker and a credential-free env, or nothing when a gate:on test runner decides the suite | none | _linkWorktreeNodeModules, withoutHostCredentials | ticket-merge-regen.test.js |
| `_handleTeamMergeLane` | Reports the team's merge lane (post, candidate or review-first, set or defaulted) or sets it | team.json mergeLane | mergeLaneOf, normalizeMergeLane, setTeamMergeLane | team-merge-lane.test.js |
| `_handleTeamMergeBatch` | Reports whether two waiting tickets are tested in one merge, or sets it to 2 or off; 2 is refused in the post lane | team.json mergeBatch | mergeBatchOf, setTeamMergeBatch | ticket-merge-batch.test.js |
| `_handleTeamRunner` | Shows the team's test runner, its wire, its reachability (attached or not for a pull runner) and the shadow comparison tally, or sets the peer (a peer row stores wire push, a name only the suite desk has seen stores wire pull, starting at hands off when no runner was set), the hands mode or the gate mode; with settings parked and no runner set a naming restores them or is refused | team.json testRunner, parkedRunner | setTeamTestRunner, restoreTeamTestRunner, _handleRunnerOff, _handleRunnerDrop, _runnerPeerStatus, _runnerDialedIn, _runnerReachFor, _runnerPullReach, _runnerTally, _runnerLabelTally, getSuiteClient().reachable and .tally | team-test-runner.test.js |
| `_handleRunnerOff` | `runner off`: parks the runner block with the id of its peer row, then cancels box runs and re-verifies held tickets only when a live block was parked | team.json testRunner, parkedRunner, linkPaths | parkTeamTestRunner, _runnerParkIdentity, _cancelBoxRuns, _reverifyBoxHeld, _runnerOffText, _logRunnerParked | unpinned |
| `_handleRunnerDrop` | `runner drop`: deletes the parked settings of the generation the team object names, refused when none are parked | team.json parkedRunner | dropTeamParkedRunner, _logRunnerParked | unpinned |
| `_runnerParkIdentity` | The raw block's peer name and, for a push runner, the id of the peer row that name resolves to now | none | _runnerPeerStatus | team-runner-park.test.js |
| `_runnerParkedText` | The bare runner line about parked settings: whose, since when, which key names and the ways out | none | _runnerInvalid, _runnerNoRowText | unpinned |
| `_logRunnerParked` | One host log line at a park, a restore or a drop: team, acting seat, runner names, key names and generation, never a value | none | none | unpinned |
| `_handleRunnerLimits` | Lead verbs runner run: (minutes or off), queue: (minutes or off), exclusive: (on or off), arch: (any, arm64 or amd64) and hand-env:, verify-env: and merge-env: (KEY=VALUE, KEY= or off): refuses a mix with the peer, hands, gate or fallback, an out-of-range or repeated run, queue or exclusive, a bad name or more than 32 env names, and replies with the stored run limit, queue wait, exclusive request and phase env | team.json testRunner.runMs, testRunner.queueMs, testRunner.exclusive, testRunner.handEnv, testRunner.verifyEnv, testRunner.mergeEnv | setTeamTestRunner, _runnerLimitsText | unpinned |
| `_handleRunnerLane` | Lead verb runner lane <name> run:<minutes> env:KEY=VALUE … with the argv after the bracket, or lane <name> off: refuses a bad name, another key, argv inside the bracket, a missing, repeated or out-of-range run, a bad env token or lane, and a ninth lane; sets, replaces or removes the lane and replies with its minutes, argv and env names | team.json testRunner.lanes | runnerLaneError, setTeamTestRunner, _runnerLaneLine | unpinned |
| `_handleRunnerShare` | Lead verb runner share <name> <version>, or share <name> off: refuses a missing or extra token, a bad name or version (by normalizeRunnerShares), off of a share not asked for and a ninth share; adds, replaces or removes the row | team.json testRunner.shares | normalizeRunnerShares, setTeamTestRunner | unpinned |
| `_runnerSharesText` | The bare runner line of each share asked for: offered, not offered or runner unreachable against each probed runner's info.shares | none | missingShare | unpinned |
| `_runnerInvalid` | Whether the manifest dropped an invalid testRunner | none | none | unpinned |
| `_runnerTallyData` | The suite client's shadow tally for the team and env key, or for a box definition hash when one is given, null on a throw, undefined with no client | none | getSuiteClient().tally | unpinned |
| `_runnerTallyView` | The shadow tally for an env key (latest when none) as agree and disagree counts, null when empty | none | _runnerTallyData | unpinned |
| `_runnerUnknownText` | The line for a testRunner dropped over a key this version does not know, else null | none | none | unpinned |
| `_runnerStored` | The stored test runner setting (wire included) and latest tally as an object for the team popover, with no network call | none | _runnerInvalid, _runnerUnknownText, _runnerTallyView | team-test-runner.test.js |
| `_runnerProbe` | The runner's wire, attached state (pull), reachability, suite capability and tally for its env key, for the team popover | none | _runnerPeerStatus, _runnerReachFor, _runnerTallyView | team-test-runner.test.js |
| `_runnerMembers` | The team's runners in manifest order: the first member (peer, wire) then each pool row, wire defaulted to push | none | none | unpinned |
| `_runnerVia` | Whether one runner member is attached (pull) or online with the suite capability (push), and the address a submit uses for it | none | _runnerDesk, _runnerPeerStatus | unpinned |
| `_pickPool` | Probes the info route of every live member, adds the suite client's count of jobs sent to each and not yet shown (`sentTo`) and when it last chose each (`lastChosen`), picks, claims the chosen member for the run id, logs one `suite-client` pick line and returns the choice with its `pick` record; with `arch` set and none chosen it returns `fallback: arch-mismatch` when every member is excluded for architecture, else `lead` (the first member not so excluded), and when a member is still probing it waits `PROBE_SETTLE_MS` (`deps.archSettleSleep`) and picks once more, returning `probing` (those members) if one still is and no lead remains; given a team and a box definition it records each answering member's box sighting | runner-box.json (via _runnerBoxSighting) | _runnerMembers, _runnerVia, _runnerBoxSighting, getSuiteClient().reachable, getSuiteClient().sentTo, getSuiteClient().lastChosen, getSuiteClient().claim, pickRunner, pickLine, pickRecord | team-runner-pool.test.js |
| `_pickGateRunner` | `_pickPool` reduced to the chosen member (with its run id and pick record), or null when none qualifies | none | _pickPool | unpinned |
| `_runnerRepick` | The one-shot repick a gate submit hands the suite client: the best member other than the failed one, else the first member; with `arch` set, from one `_pickPool` run, the chosen member, else the member that failed, else the first member not excluded for architecture (`lead`) | none | _pickGateRunner, _pickPool, _runnerVia | team-runner-pool.test.js |
| `_runnerReroute` | The one-shot reroute a gate run hands the suite client for a runner lost after accept: the best member other than the lost one, else null (no fall back to the first member) | none | _pickGateRunner, _runnerVia | unpinned |
| `_runnerMove` | The periodic re-pick a pooled hand, verify or shadow job hands the suite client while it waits queued: the pick (no claim, no pick line) when it names another member that is idle, ready for the box and, for an exclusive job, honouring exclusive with nothing running, else null | none | _pickPool, _runnerVia | team-runner-pool.test.js |
| `_handBox` | The box a routed hand run asks for: `_shadowBox` under `box: true`, else false | none | _shadowBox | unpinned |
| `_handRunners` | What a routed hand run gets from the pool, over every member, push or pull: the gate pick with the hand run's box (box readiness and shares, as a boxed gate pick) when pooled, the repick when it chose, and the reroute; with `arch` set (one runner or a pool) the pick runs and returns `fallback` (arch-mismatch) or `probing` instead of a runner, else the chosen member or `lead` | none | _runnerMembers, _pickGateRunner, _runnerRepick, _runnerReroute | unpinned |
| `_runnerPoolLines` | One line per runner member: name, wire, reach text and slots in use of total, with the runner's `slots.held` reason in words; given a team and a box definition, each member's info feeds its box sighting | none | _runnerReachFor, runnerLoad, SLOTS_HELD_TEXT | team-runner-pool.test.js |
| `_runnerBoxSighting` | Per team and member, the first-seen time a member answered with a box that cannot take the team's definition (usable: ready, building, can-build; probing changes nothing); cleared on a usable answer or a definition change; tells the lead once at `RUNNER_UNUSABLE_NOTICE_MS` | runner-box.json | _readRunnerBox, _writeRunnerBox, _notifyRunnerUnusable, _runnerClockNow | team-runner-pool.test.js |
| `_notifyRunnerUnusable` | The lead's one notice per unusable-box episode: runner, since when, the runner's reason and a fix clause | none | runnerBoxFix, _gatedDeliver | team-runner-pool.test.js |
| `_runnerPoolText` | The bare runner verb's reply for a pooled team: a head line, one line per member, then the tally line | none | _runnerPoolLines, _runnerTally, _runnerLabelTally | unpinned |
| `_stopMemberRuns` | On runner rm: stops this team's hand jobs and verify shadows bound to the member (`stopOn`) and its verify box flights (`_cancelBoxRuns` with the member, cause superseded, re-entering verify), and returns the reply suffix naming the count and any post-merge runs left to finish | `this._boxFlights` | getSuiteClient().stopOn, _cancelBoxRuns | unpinned |
| `_handleRunnerPool` | Lead verbs runner add and runner rm: add resolves the wire as the peer verb does and appends a pool row; rm drops a row or promotes the next one to first, stops the jobs bound to it (`_stopMemberRuns`), and refuses the only runner | team.json testRunner.pool | setTeamTestRunner, _stopMemberRuns, _runnerPeerStatus, _runnerDialedIn, _runnerReach, _runnerPullReach | unpinned |
| `_startCapParked` | starts the lead's cap-parked and restart-held tickets in id order through _taskStart, skipping cap ones while the cap is full and doing nothing while the host hold is up; a work-root refusal of a cap-parked one is told and logged once per reason until a check finds the root usable | tickets.json via _taskStart; _capWorkRootTold | hostHold.active, _handCap, _liveHandCount, _taskStart, _dropRestartPark | team-shared-root.test.js host-hold-dispatch.test.js |
| `_dropRestartPark` | turns a restart-held ticket that _taskStart refused after the hold ended into a plain park, so the sweep does not retry and re-report it | tickets.json parkedBy | ticketsStore.loadForSave, _reconcileTickets | host-hold-dispatch.test.js |
| `_holdDispatch` | while the host hold is up, parks a one-shot dispatch as `parkedBy: 'restart'` with no startedAt and acks it held | tickets.json parked, parkedBy, restart-park event | hostHold.held, _hostHoldAsker, _taskAck | host-hold-dispatch.test.js |
| `_shipTeamIntoBox` | Copies the team's prompts, templates and exec into the box state dir, then a translated team.json last, without role accounts, `sandboxed` or `parkedRunner` (an existing box manifest is kept) | box state dir teams copy | ensureDirMode700, atomicWriteFileSync | team-sandbox-verb.test.js, team-runner-park.test.js |
| `_handleTeamBox` | Team verb box set, init, show and clear over the stored Dockerfile; a damaged box.json is named as kept aside, or refuses the write when it cannot be moved | team box/ folder | writeBox, clearBox, showBox, _readBoxFile | unpinned |
| `_handleTeamSandbox` | Lead verb sandbox up, rebuild, down or status for the team's dedicated box; reports or removes a stale record when there is no box | sandbox manager registry, box container, sandbox.json (unlinked on down) | _teamSandboxFile, _bringUpTeamBox | unpinned |
| `_sandboxBootstrap` | Box bootstrap verb: packages, setup or start saved through the intent writer with the seat, show and clear; replies name rebuild or restart | box config bootstrap and bootstrapHistory (via setConfig) | normalizeBootstrap, bootstrapFieldText, bootstrapSha | unpinned |
| `_bringUpTeamBox` | Brings a team box up or rebuilds it: config, token seed, ship the team, write sandbox.json, wait healthy, seed a bash seat and the lead | box config and container, sandbox.json with tokens, in-box sessions | _shipTeamIntoBox, _teamSandboxFile, seedClaudeToken, seedSandboxSessions | team-sandbox-verb.test.js teams-menu.test.js |
| `_deriveRoleModelTemplate` | For a role add or set with model, saves a team template named after the role with the model pinned, returning an undo restoring prior bytes | team templates dir file | _rolesNaming, teamTemplateSave, deriveModelTemplate, _refreshAppMenuQuietly | unpinned |
| `_deriveRoleEffortTemplate` | Effort-only role edit (reviewer carve-out): saves a role-named team template with the effort, returning undo, reply clause and reserved flag | team templates dir file | _rolesNaming, teamTemplateSave, deriveEffortTemplate, _refreshAppMenuQuietly | unpinned |
| `_staleHostSuffix` | Builds the stale-host NOTE suffix for task replies, returning empty on any throw | reads run dir under REGISTRY_DIR | hostNotice | session-manager.test.js |
| `_hostIsThisTeamsCode` | True only when the team root realpaths to this module's own directory, i.e. the team edits the running host's source | none | none | session-manager.test.js |

### Invariants
- `_handleTeamCreate` runs every refusal, including a createTeam dry run, before it creates or git-inits the root, because neither later failure arm undoes the root.
- `_deriveRoleModelTemplate` and `_deriveRoleEffortTemplate` refuse a role-named stem that `_rolesNaming` shows other roles already point at, so an edit never re-models a shared template.
- `_shipTeamIntoBox` writes the team manifest last and atomically, because its presence means already shipped.
- `_staleHostSuffix` swallows every throw because instrumentation must never break the reply it rides on.

### Hazards
- In `_handleTeam` the trunk and sandbox verbs are async and escape the outer try, so each must keep its own catch into reply around `_handleTeamTrunk` and `_handleTeamSandbox`.
- In `_handleTeam` the derivations write the template before the role mutator runs, so every later failure path must run the composed undo from `_deriveRoleEffortTemplate` then `_deriveRoleModelTemplate`.
- `_bringUpTeamBox` writes remote and web tokens into the sandbox.json named by `_teamSandboxFile`, so that file must stay in a 0700 dir and be written atomically.
- `_shipTeamIntoBox` reads the team dir from the team object while `_teamSandboxFile` derives it from teamsDir plus name, and the two derivations must not diverge.

## task intent and assignee resolution — _handleTask … _repinTicketToSeat

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_handleTask` | Entry point for task intents: resolves team or solo context, adds the stale-host suffix, dispatches the sub-verb with a parkable `reply` and a deferred `_taskAck` | none directly (verbs mutate the board) | _soloContext, _staleHostSuffix, _taskAccept, _taskAdd, _taskAck | task-start.test.js solo-tickets.test.js session-manager.test.js |
| `_resolveAssignee` | Returns who if it is a team role key or a live seat name on the team root, else null | none | _teamLiveSeatNames | task-start.test.js task-respec.test.js accept-standing-seat.test.js |
| `_ticketAssigneeSeat` | The one ticket-to-seat resolver: role to first live seat, live pin to itself, else mint-pending or role degradation off-worktree | reads live seats and persistence | _seatMintPending, matchSeatRole | team-cost-wiring.test.js task-start.test.js |
| `_repinTicketToSeat` | Re-pins a role-assigned or dead-pinned ticket in memory to the seat delivery will reach; never pins the lead; caller saves | ticket role and assignee (in memory) | _ticketAssigneeSeat | ticket-replay.test.js task-start.test.js tickets-viewer-plugin.test.js |

### Invariants
- `_handleTask` treats no team as the solo case and refuses only outside a git repo, deliberately without a cwd fallback because a wrong board is silent forever.
- `_ticketAssigneeSeat` gates degradation on a ticket having no worktree, so a worktree ticket is never handed to a sibling in another branch's checkout.
- `_repinTicketToSeat` resolves through `_ticketAssigneeSeat`, the same resolver delivery uses, so the pin can never name a seat other than the one the spec reached.

### Hazards
- Dropping the catch on the accept arm of `_handleTask` leaves `_taskAccept` rejections floating and the lead waiting on a confirmation that never comes; its reply names the error only, since a throw after the teardown has already removed things.
- Letting `_repinTicketToSeat` pin to the lead reads downstream as an exact seat pin and bills one ticket for the lead's whole ledger via `_costSeatFor`.
- A second copy of the role-or-name match outside `_ticketAssigneeSeat` lets pin, delivery and queue disagree invisibly.
- `_ticketAssigneeSeat` degrades a spawn ticket like a standing one, so a second one-shot seat can pick it up after the first dies, and accepting the first can archive a seat mid-work on the second.

## Spec delivery, displacement and owed specs — _deliverTicketSpec … _drainOwedSpec

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_deliverTicketSpec` | Renders and sends a ticket dispatch (fresh, REPLAY or RESPEC head plus context) to the resolved seat and arms the spec latch | seat latch via hook, spill file under messages dir | _ticketAssigneeSeat, _gatedDeliver, _armSpecConfirm, _ticketTaskDirRender | tickets-viewer-path-parity.test.js ticket-replay.test.js task-start.test.js |
| `_armSpecConfirm` | At write time arms, keeps or drops the per-seat spec latch, carrying the retry budget and owing redelivery for a displaced ticket | session spec latch (byte anchor and the resolved transcript file) and confirm timer, owed-spent set | _oweDisplacedSpec, _pruneOwedSpent, _seatTranscriptSize, _armSpecConfirmTimer | ticket-replay.test.js |
| `_redirectDeliveryText` | One builder for a seat-bound rejection or must-fix redirect, optionally with a REDELIVERY head; with the folder switch on it carries the ticket's TASK DIR line, unless the caller says the spec beside it does (`inSpec`) | none | ticketCloseLine, _seatSideLine | seat-lines.test.js |
| `_armSpecConfirmTimer` | Arms the unref'd confirm-window timer that runs the spec check inside a logging try | session confirm timer | _checkSpecConfirm | dm-delivery-latch.test.js ticket-replay.test.js |
| `_oweDisplacedSpec` | For a latch displaced by another ticket's write: escalates if its budget is spent, else queues one owed redelivery and arms the drain | session owed queue | _escalateTicket, _armSpecOwedTimer, _soloOpenerTeam | ticket-replay.test.js |
| `_pruneOwedSpent` | Releases one ticket-and-kind key from the owed-spent budget set | session owed-spent set | none | unpinned |
| `_drainOwedSpec` | Redelivers one owed spec or redirect per timer pass, or drops or escalates it when redelivery is moot | session owed queue, owed-spent set, in-flight flag; tickets.json via escalation | _deliverTicketSpec, _deliverRedirectReplay, _seatTranscriptHas, _escalateTicket | ticket-replay.test.js |

### Invariants
- `_deliverTicketSpec` arms the latch from the durable write, never from its queued return, and runs the arm before the caller's hook with a finally so neither can skip the other.
- `_armSpecConfirm` replaces rather than stacks latches, so at most one latch is ever live, and keeps the retry budget only for the same ticket and kind.
- `_pruneOwedSpent` is called only at the three release sites (attributed turn, deadline re-probe, park), never on escalation exits and never wholesale.
- `_drainOwedSpec` delivers exactly one redelivery per pass and never while a latch or in-flight redelivery owns the composer.
- `_deliverTicketSpec` renders the superseded-spec notice on every dispatch except the respec arm itself, gated on the respec count rather than on `replay`, and only in the body, never the pointer line.
- `_deliverTicketSpec` takes the backlog start note from the caller's `fromBacklog` flag, never from spec prose, and the note speaks only to whether to begin, so the body's scope fences stay in force.
- `_armSpecConfirm` arms only for an injected write: the quiet gate can hold bytes for minutes, and a parked file is durable but unconfirmable, so arming on it redelivers into a working seat.

### Hazards
- Giving `_armSpecConfirm` a default disposition arms a latch over text never written, since the unsafe value is injected.
- Shifting the owed entry in `_drainOwedSpec` before the team resolves drops the ticket on a transient failure and hands it back to the stall watchdog.
- Clearing the in-flight flag in `_drainOwedSpec` only on an injected write latches the drain shut for the life of the seat.
- Dropping the try in `_armSpecConfirmTimer` or `_armSpecOwedTimer` turns a spill failure into an unhandled exception in the host process.
- Dropping the owed-spent add in `_drainOwedSpec` lets repeated dispatch displace and redeliver the same ticket forever, because a fresh latch starts with `retried` false.

## Spec confirm, review-start check and replay — _armReviewStartCheck … _replayTicketsOnce

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_armReviewStartCheck` | Arms a one-shot unref'd check that a freshly spawned reviewer took its first turn, anchoring arm time, transcript size and the transcript's resolved file on the first arm | session review-start armed-at, size, file and timer | _seatTranscriptSize, _checkReviewStarted | review-scope-in-prompt.test.js session-manager.test.js |
| `_checkReviewStarted` | At the reviewer start deadline re-arms on a dialog, re-sends the start nudge once, then escalates to the lead with the measured age | session nudge-retried flag | _seatTurnSince, _armReviewStartCheck, _deliverParkedActive | review-scope-in-prompt.test.js |
| `_seatTranscriptHas` | Three-valued probe for whether a ticket dispatch marker appears in the seat transcript after a byte offset, reading the anchored file from the offset and a repointed current file from 0 | reads seat transcript | _seatTranscriptTail | ticket-replay.test.js |
| `_checkSpecConfirm` | At the spec-confirm deadline re-arms, confirms from transcript, drops, escalates, or redelivers once then escalates after two silent writes | session spec latch; tickets.json via escalation | _seatTranscriptHas, _ticketAssigneeSeat, _deliverTicketSpec, _escalateTicket | ticket-replay.test.js solo-tickets.test.js codex-startup-prompt.test.js |
| `_deliverRedirectReplay` | Re-sends a redirect from the latch snapshot as a REDELIVERY with the same return shape and arm-on-write hook as spec delivery | seat latch via hook | _redirectDeliveryText, _gatedDeliver, _armSpecConfirm | ticket-replay.test.js |
| `_openTicketsFor` | The single resolver of a seat's open, assigned, unparked, started tickets, FIFO by openedAt then numeric id | reads tickets.json | _ticketAssigneeSeat, ticketStarted | session-rename.test.js task-start.test.js session-manager.test.js |
| `_advanceSeat` | On a started ticket's close hands the seat its next open ticket, re-pinning and delivering it REPLAY-marked | tickets.json role and assignee of the next ticket | _openTicketsFor, _repinTicketToSeat, _deliverTicketSpec | ticket-reminder-binding.test.js rework-context-gate.test.js ticket-replay.test.js |
| `_stampSpecDelivered` | Write-time hook stamping deliveredTo seat and incarnation, optionally re-pinning, only if the ticket still resolves to that seat | tickets.json deliveredTo, role and assignee | _ticketAssigneeSeat, _repinTicketToSeat | session-manager.test.js |
| `_alsoOpenLines` | with the folder switch on, one line for each other open ticket of the seat, shown in the replay | none | _ticketTaskDirRender, _ticketAssigneeSeat | seat-lines.test.js |
| `_replayOpenTickets` | After a respawn redelivers the first open ticket whose record cannot show this incarnation got its spec; returns whether the pass finished | tickets.json via stamp hook | _openTicketsFor, _deliverTicketSpec, _stampSpecDelivered | ticket-replay.test.js task-start.test.js session-manager.test.js |
| `_replayTicketsOnce` | Runs the per-process ticket replay once whichever boot edge fires first, keeping the one-shot armed when the pass was held | session replay-pending flag | _replayOpenTickets | ticket-mixin-surface.test.js ticket-replay.test.js session-manager-boot-replay.test.js |

### Invariants
- `_armReviewStartCheck` stamps the arm time and transcript size on the first arm only, so the escalation's age is measured rather than a constant.
- `_seatTranscriptHas` matches the dispatch marker, never the bare id, and returns null only when the transcript cannot be read.
- `_stampSpecDelivered` rides the write, never the return, and loads the board itself rather than taking a caller snapshot.
- `_replayOpenTickets` redelivers one ticket per respawn and keys on the in-memory incarnation, not a persisted timestamp.
- `_checkReviewStarted` re-sends a scope-free start nudge once, because a seat in a single modal swallows one delivery whole (measured 3/3) and a duplicate nudge costs at most a second Begin.
- `_openTicketsFor` is the only resolver of a seat's tickets, defers liveness to `_ticketAssigneeSeat` and alone excludes unstarted tickets, while the two badge filters omit that term and must move together.

### Hazards
- Loosening the strict true test on `_seatTranscriptHas` in `_checkSpecConfirm` or `_drainOwedSpec` lets an unreadable transcript swallow a real redelivery.
- In `_checkSpecConfirm` a team-resolve failure returns with the latch still set and no timer re-armed, which also stalls `_drainOwedSpec` behind that latch.
- `_advanceSeat` delivers the next spec with no missing-spec guard and ignores the delivery result, unlike `_replayOpenTickets` which skips spec-less records.
- `_replayTicketsOnce` spends the one-shot on a throw, although a throw reached no seat.
- Calling `_seatTranscriptHas` without the write-time anchor lets a resumed seat's transcript, which already holds the ticket marker, attribute every later turn to the stale copy.
- `_advanceSeat` must refuse an unstarted closed ticket, since a role-pinned backlog ticket resolves to whichever seat holds the role and closing it would redeliver an unrelated in-flight spec.

## Dispatch: seat shape, worktree minting, _spawnTicketSeat — _ticketDispatchMode … _spawnTicketSeat

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_ticketDispatchMode` | the one resolver for what dispatching a role-addressed ticket does, standing or spawn or worktree, fail-closed to standing | none | none | session-manager.test.js |
| `_mintTicketSeat` | derives the one-shot seat name and branch (a recorded branch wins), refusing an illegal or taken name with the name attached | reads this.sessions and persistence | branchSlug, titleLine | session-manager.test.js |
| `_ticketTaskDirRefusal` | refuses start or assign of a non-solo ticket with no task dir before any seat or tree is minted | none | none | tickets-viewer-path-parity.test.js |
| `_ticketWorkRootRefusal` | with the folder switch on, refuses start, assign or a rework replacement to a local seat while the split work root is unusable, after one re-check; null for a re-send; also asked by the plugin host for `host.paths.seatWorkRefusal` | none | _workRootUnusable, _isRemoteSeat | ticket-work-root-hold.test.js |
| `_workRootUnusable` | with the folder switch on, re-checks the work root and gives the reason and the sentence when a split one is unusable; null otherwise, which also drops the work folder reasons the cap pass has told | _capWorkRootTold | recheckWorkRoot, workRootRefusal | ticket-work-root-hold.test.js ticket-folder-move-hold.test.js |
| `_ticketCwdRefusal` | refuses start, assign or a rework replacement when the seat about to be made has a protect list and would work inside the closed data folder, as reason key and one-line text; a row that gets past loses its told entry | _capWorkRootTold | _ticketCwdTrouble | ticket-cwd-close.test.js |
| `_ticketCwdTrouble` | the reason key behind the refusal, or null when the data folder is not closed on this host or the role template lists nothing | none | closesDataFolder, _templateShape, _ticketSeatCwd, cwdInData | ticket-cwd-close.test.js |
| `_ticketSeatCwd` | the folder the seat about to be made will work in: the shared checkout, the recorded tree, or the path of the tree about to be made | reads the filesystem | _resolveRoleCwd, _treesInRoot, seatCwdInTree | ticket-cwd-close.test.js |
| `_ticketTreeHolder` | live agent session whose persisted worktree path realpath-equals the tree, or null | reads this.sessions and persistence records | none | preserve-tree-handoff.test.js worktree-restart-preserve.test.js |
| `_existingTicketTree` | the ticket's recorded worktree when git still lists it, it is on disk, unlocked, unprunable and unheld, else null | reads git worktree list and the filesystem | gitWorktree.listWorktrees, _ticketTreeHolder | preserve-tree-handoff.test.js rework-context-gate.test.js |
| `_orphanTicketTree` | an unheld, unprunable, unlocked tree git still lists on the branch, shaped as a createWorktree result, else null | reads git worktree list and the filesystem | gitWorktree.listWorktrees, _ticketTreeHolder | session-manager.test.js |
| `_ticketForkPoint` | the merge base of the base branch and the ticket branch, or null | reads git | gitWorktree.mergeBase | session-manager.test.js |
| `_templateShape` | a template name resolved into the create() seat shape with env allowlisted and privileged intents stripped | reads team templates and the library | readTeamJson, filterTemplateEnv, withoutPrivilegedIntentsFor | resolve-seat-shape.test.js team-templates-exec.test.js |
| `_resolveRoleCwd` | the absolute boot dir for a role's cwd, falling back to the team root with a printed reason; never throws or creates | reads the filesystem | _roleCwdRel, resolveTeam | unpinned |
| `_teamRolePromptStem` | the role's prompt stem when the team's own prompts/system copy outranks the template (no template, or the seeded one whose stem is the role key), else null; shared by both resolveSeatShape arms | reads the team's prompts/system dir | teamPromptFile | resolve-seat-shape.test.js |
| `resolveSeatShape` | the ONE seat shape both team spawn paths hand create(), with the login shadow decision beside it when the mode is on | none | _decideSeatShape, _accountShadowChoice | resolve-seat-shape.test.js reviewer-read-token-cap.test.js |
| `_accountShadowChoice` | the login the shadow mode would pick for a seat no role or template pinned, else null; never throws | none | accountShadow.decide | unpinned |
| `_decideSeatShape` | the body of that shape, refusing an assistant-class template, with the review purpose adding the reviewer cap and allowlists | reads persistence for the lead's extraArgs | _templateShape, _resolveRoleCwd, _teamRolePromptStem, resolveAccount, reviewerModelArgs | resolve-seat-shape.test.js |
| `_spawnTicketSeat` | the one-shot seat spawner behind start, assign and rework: acquire or reuse the tree, spawn, deliver the spec, roll back on failure | persistence seat stub and worktree, tickets.json worktree and pin, git worktree on disk | _existingTicketTree, resolveSeatShape, _deliverTicketSpec, _linkWorktreeNodeModules | preserve-tree-handoff.test.js ticket-loop-verify-suite-runner.test.js session-manager.test.js |
| `_spawnTicketSeat.claimTree` | writes this seat's worktree record and clears every other record naming the same tree by realpath | persistence worktree records | none | preserve-tree-handoff.test.js worktree-restart-preserve.test.js |

### Invariants
- `_ticketDispatchMode` resolves any unrecognized dispatch value, and the lead and reviewer roles, to standing, never to spawn.
- `_mintTicketSeat` returns a recorded branch over the derived one, because a branch is an identity minted once.
- `_spawnTicketSeat` reserves the persistence stub synchronously before any await, and on spawn mode skips tree acquisition entirely so no git call sits on the dispatch path.
- `claimTree` writes the seat's worktree and runs the one-tree-one-record realpath scan together, not gated on reuse.
- `_teamRolePromptStem` decides the system prompt stem for both purposes: a NAMED template (or a review override) keeps its own prompt, a seeded one yields to the team's copy.

### Hazards
- Falling back to the team root when createWorktree fails in `_spawnTicketSeat` has the hand commit onto the operator's checked-out branch.
- Dropping the realpath compare, the prunable filter or the holder check in `_existingTicketTree` silently mints duplicate trees or hands a seat a dead path.
- Letting an unknown purpose fall to the ticket arm of `resolveSeatShape` spawns a reviewer with no read-only cap.
- Moving the task-dir gate from `_ticketTaskDirRefusal` into the spec delivery funnel strands spec replay to respawned seats.
- Dropping the nested-team ownership check in `_resolveRoleCwd` boots a seat under a child team.json, so its ticket verbs address the wrong team's board, roster and lead.
- Un-pinning a ticket in the `_spawnTicketSeat` failure path while it still names a tree, or deciding that from `!reused && !live` instead of the ticket's own worktree pointer, replays its WORK IN line into another branch's checkout.

## Verbs: add, start, assign, done — _reviewerTemplateNames … _resumeOrphanedVerify

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_reviewerTemplateNames` | names of library templates whose prompt is a reviewer prompt, or empty on any throw | none | allTemplates | resolve-seat-shape.test.js |
| `_taskAdd` | the task add verb: files a ticket, optionally parked, with a reviewer template or with a done: token over the team's own setting, dispatching only via _taskStart | tickets.json new record and add event | _resolveAssignee, extractTaskDir, _taskStart | free-identifier-leaks.test.js tickets-viewer-plugin.test.js |
| `_taskStart` | the task start verb: one-shot dispatch of an assigned unstarted ticket, minting a seat or delivering to a live standing seat | tickets.json startedAt, assignee, role, parked | _ticketWorkRootRefusal, _ticketCwdRefusal, _ticketDispatchMode, _mintTicketSeat, _spawnTicketSeat, _deliverTicketSpec | task-respec.test.js tickets-viewer-path-parity.test.js session-manager.test.js |
| `_mintRemoteTicketTree` | mints the worktree for a ticket dispatched to a remote seat, recording its base branch and refusing a host git below 2.48 or a detached root under trunk @head, rolling back on any failure | tickets.json worktree and startedAt, git worktree on disk | gitWorktree.relativePointersRefusal, _rootBaseBranch, gitWorktree.createWorktree, _linkWorktreeNodeModules | remote-assignee.test.js |
| `_taskAssign` | the task assign verb: moves a ticket to a role or seat, re-sending, minting and spawning, or delivering to the answering seat | tickets.json assignee, role, startedAt, assign event | _ticketWorkRootRefusal, _ticketCwdRefusal, _ticketDispatchMode, _mintTicketSeat, _spawnTicketSeat, _gatedDeliver | task-respec.test.js tickets-viewer-path-parity.test.js session-manager.test.js |
| `_taskDone` | the task done verb: closes a ticket or re-enters a held verify, persists the report, advances the seat, fires the loop | tickets.json state, report, rounds, loopStep, verifyHold, runnerPid | doneReportRides, _deliverRide, _gatedDeliver, _advanceSeat, _reapRunner, _runTicketLoop | ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-stall-hold.test.js ticket-reminder-binding.test.js |
| `_adoptSeatBranch` | on a close of a worktree-dispatch ticket with no loop-eligible branch, records the closing seat's linked tree when its branch is named for the ticket id | ticket.worktree in memory, saved by _taskDone | gitWorktree.linkedTreeSync, gitWorktree.mergeBaseSync, _ticketDispatchMode | session-manager.test.js |
| `_liveReviewerSeat` | the live agent reviewer seat for the ticket's next review round, or null | reads this.sessions | none | ticket-loop-verify-close-out.test.js |
| `_resumeOrphanedVerify` | after a host restart, re-fires the loop for done tickets at verify with no hold, no live reviewer and no loop this process, and lands an accepted report whose close-out was cut short | this._verifyLooped, tickets.json lastActivityAt and runnerPid | _liveReviewerSeat, _runTicketLoop | ticket-loop-verify-box-bypass.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-box-queue.test.js ticket-loop-verify-box-retry.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-staging-spawn.test.js |

### Invariants
- `_taskAdd` writes the ticket and dispatches nowhere but `_taskStart`, never by growing a second spawn path.
- `_taskStart` and `_taskAssign` run every refusal above the mint and above every write, so a refused verb changes nothing.
- `_taskDone` gates re-entry on the verify hold rather than on the verify step alone, so a running check never gets a second loop.
- `_taskDone` stamps the verify step and clears the hold in the same save that closes the ticket, not later in `_runTicketLoop`.

### Hazards
- Moving the general already-started refusal in `_taskStart` above the not-live and occupancy diagnoses makes them unreachable.
- Re-stamping startedAt on a re-send or un-pinning a live own seat in `_taskAssign` routes the WORK IN line to another ticket's hand.
- Letting a re-entry in `_taskDone` overwrite the first close or re-run `_advanceSeat` moves the recorded close or re-delivers the next spec.
- The reviewer name `_liveReviewerSeat` builds must match what `_spawnTicketReview` mints, or `_resumeOrphanedVerify` re-runs verify beside a live reviewer.

## Ticket loop and suite run — _runTicketLoop … _runTicketSuite

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_runTicketLoop` | the verify step: commits, ancestry, the ticket folder against git, task dir, diff, full suite with one re-measure, then reject, hold, or advance to review; a report close with the folder switch on is held while the work root is unusable, and once when files are still in the old folder; a close unchanged since the standing REWORK is held for the lead instead; under `merge-lane review-first` a trunk ticket goes from the diff to review with no suite | this._verifyLooped, tickets.json verifyHold, loopStep, runnerPid, suite stamps | _ticketTreeRefusal, _runTicketSuite, _rejectTicketFromLoop, _spawnTicketReview, _escalateTicket | ticket-loop-verify-box-bypass.test.js ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-box-queue.test.js ticket-loop-verify-box-retry.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-rejection.test.js ticket-loop-verify-review-diff.test.js ticket-loop-verify-staging-spawn.test.js ticket-loop-verify-stall-hold.test.js ticket-loop-verify-suite-runner.test.js ticket-loop-verify-suite-verdict.test.js ticket-auto-merge-staging.test.js ticket-auto-merge-trunk.test.js ticket-auto-merge-verify.test.js |
| `_runTicketLoop.fail` | the hold arm: stamps a verify hold for a verify step, escalates to the lead, and notices the hand for the hand class only | tickets.json verifyHold | _stampVerifyHold, _escalateTicket, _notifyHandOfHold, holdRecoveryText | ticket-loop-verify-box-bypass.test.js ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-rejection.test.js ticket-loop-verify-staging-spawn.test.js ticket-loop-verify-stall-hold.test.js ticket-loop-verify-suite-runner.test.js ticket-loop-verify-suite-verdict.test.js |
| `_linkWorktreeNodeModules` | symlinks the root's node_modules into a ticket tree, returning null on success or an error sentence | worktree node_modules symlink | none | ticket-loop-verify-suite-runner.test.js |
| `_linkSetupPaths` | symlinks each `linkPaths` and testRunner.setup path the team root has into a hand-less tree (staging checkout, promotion tree), refusing absolute, `..` and out-of-tree-parent entries and adding each link as an anchored pattern to the shared info/exclude so the tree reads clean, returning warnings | worktree setup-path symlinks and their in-tree parent dirs, root .git/info/exclude | none | team-staging.test.js |
| `_runTicketSuite` | wraps `_runTicketSuiteOnce`: a verify (non-merge) run registers a stop entry in `this._suiteStops` for its duration, which `_stopVerifySuite` triggers to void the run, cancel its shadow job and stop its child | this._suiteStops | _runTicketSuiteOnce | ticket-loop-verify-box-bypass.test.js ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-rejection.test.js ticket-loop-verify-staging-spawn.test.js ticket-loop-verify-stall-hold.test.js ticket-loop-verify-suite-runner.test.js ticket-loop-verify-suite-verdict.test.js |
| `_runTicketSuiteOnce` | takes the team as `_teamNow` reads it, once at its start and once more when a box run did not decide; refuses (`refused`) a ticket folder that does not match git, before the link, before a runner gets it and before a home run after one; runs the branch's own suite in the tree under the root checkout's test lock and classifies never-ran, green, red, slow-only; under gate:shadow also submits the same tree to the test runner for comparison, or writes a skip row when a pull runner is not attached; under gate:on runs the box job first via _boxDecide and spawns at home only on a fallback `_homeStop` allows (else returns `held`, with `heldCode` on a post-merge run), or skips the box for a consumed home verify authorisation of the commit it measures; a stopped run returns `cancelled` with no compare row, after a SIGTERM then grace SIGKILL of its group and a release of a lock its runner left | child process group, root test lock dir | _ticketTreeRefusal, _linkWorktreeNodeModules, gitWorktree.currentBranch, _killRunner, _shadowSubmit, _ledgerReapEnd | ticket-merge-turn-settings.test.js ticket-row-checks.test.js |
| `_boxDecide` | under gate:on submits the tree to the runner as a container job with the team box definition and waits; returns decided for an attested pass or fail, else cancels the job and returns the fallback reason; with `arch` set it picks for a single runner too, returns `arch-mismatch` with nothing sent when every member is excluded for architecture, `runner-unreachable` when a member is still probing after the settle wait, else sends to the chosen member or `lead`; a verify run registers itself in `_boxFlights` and returns `cancelled` when stopped, after cancelling its submitted job | `this._boxFlights` | getSuiteClient().run, boxVerdict, getSuiteClient().cancel, _shadowBox | ticket-loop-verify-box-bypass.test.js ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-gate.test.js ticket-loop-verify-box-queue.test.js ticket-loop-verify-box-retry.test.js ticket-loop-verify-staging-spawn.test.js |
| `_boxDecideMerge` | asks the runner through `_boxDecide`; for a merge run whose code has `retry: true` waits and asks again on the `MERGE_ASK_DELAY_MIN` schedule until a decision, the cap or the window, then returns the last answer; a candidate whose trunk moved during the wait ends as `trunk-moved` with the count kept; a waiting restart and the count it left on the ticket are taken up again; the first ask takes the runner settings stored now, a gate that reads off by then is not asked, and time queued for the turn moves `since` on | tickets.json mergeRetry | _boxDecide, _mergeRunner, _waitRunnerRetry, _stampMergeRetry | ticket-merge-runner-retry.test.js |
| `_runnerGateNow` | the team's runner config as stored now when its gate is on, else null; a manifest that names another root is not read | none | _teamByName | ticket-merge-runner-retry.test.js |
| `_mergeRunner` | the runner settings a merge run and its deadline use: those stored now for a team whose gate is on, else the ones of the team object passed in | none | _runnerGateNow | ticket-merge-runner-retry.test.js |
| `_waitRunnerRetry` | gives up the run's turn on the merge chain, sleeps to the next attempt in slices of at most 30 s, then takes a new turn and returns once it comes, handing the time it queued for that turn to its caller; moves the owner deadline on throughout, gives the turn up again while a restart waits, and ends without one on a stop or a candidate no longer under test | reads host hold; merge-hold record or candidate owner file (deadline) | _takeMergeTurn, _endMergeTurn, _scheduleMergeRetry, _runnerGateNow | ticket-merge-runner-retry.test.js |
| `_stampMergeRetry` | re-load, set or clear the ticket's `mergeRetry`; sets it only on a done row of the same rework round | tickets.json mergeRetry | none | ticket-merge-runner-retry.test.js |
| `_shadowSubmit` | under gate:shadow submits the tree to the test runner (the pool pick when pooled, its claim id and pick record passed along) for comparison with the home run, or writes a skip row when a pull runner is not attached, or (with `arch` set) a skip row `arch-mismatch` or `probing` when no member qualifies | none | _pickPool, _runnerMembers, _runnerDesk, _runnerPeerStatus, getSuiteClient().shadow, _runnerRepick, _runnerReroute | team-runner-pool.test.js |
| `_takeHomeBypass` | consumes a ticket's homeBypass in one write and returns it with the fallback fields of the held verify record it bypasses | tickets.json homeBypass | suiteProvenanceOf | ticket-loop-verify-box-bypass.test.js |
| `_notifyHomeBypassUnused` | tells the lead a home verify authorisation was not used because the branch is at another commit | none | _gatedDeliver | ticket-loop-verify-box-bypass.test.js |
| `_bypassRow` | writes the compare row of a home verify run, marked bypass | suite compare file | getSuiteClient().decided | ticket-loop-verify-box-bypass.test.js |

### Invariants
- `_runTicketLoop` reaches the lead only through `_escalateTicket` and tears nothing down on any arm.
- `_runTicketLoop` clears the verify hold in its finally on every non-fail, non-superseded exit rather than at each arm.
- `_runTicketLoop` re-loads after each await and bails when the step left verify or the rework round moved, reaping its runner via `_reapRunner`.
- `_runTicketLoop` stamps the verify phase before each suite run and before the review step, and `fail`, a spawned or refused reviewer, a landed verdict and `_rejectTicketFromLoop` clear it.
- `_runTicketSuite` pins the lock to the root checkout while tests run in the tree, and reports could-not-run as ran false, which the loop escalates rather than rejects.
- `_runTicketLoop` keeps `loopStep` at verify and stamps the hold before the escalation message, and only for a verify step, so a review-step throw never leaves a hold the re-entry gate refuses or re-runs verify over a spawned reviewer.

### Hazards
- Spawning the reviewer before the suite in `_runTicketLoop` outside `merge-lane review-first`, or rejecting on a suite that could not run, is the expensive mistake the order exists to prevent.
- Rethrowing a preservation failure from `_writeTicketSuiteFailure` inside `_runTicketLoop` turns a red suite into an escalation and eats the rejection.
- Swapping the isMerged arguments in `_runTicketLoop` asks the inverse ancestry question.
- Letting `_runTicketSuite` fall back to the root's runner or rename its dependency reader to deps shadows the factory seams or verifies the wrong runner.

## Loop rejection, holds, stamps and review spawn — _reworkSeatName … _spawnTicketReview

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_reworkSeatName` | first free replacement seat name for a rework, or null when none is legal | reads this.sessions and persistence | none | rework-context-gate.test.js |
| `_finishedHand` | the live one-shot session that closed a done worktree ticket, or null for the lead, a standing seat, a seat on another branch or one holding another open ticket | reads this.sessions and persistence | _openTicketsFor | unpinned |
| `_handMidTurn` | whether a seat is in a turn, so a retire waits | none | none | unpinned |
| `_retireFinishedHand` | archives a finished hand, keeping record, tree and branch, and writes why on the ticket | tickets.json events (seat-retired) | archive, recordEvent | unpinned |
| `_retireAcceptedHand` | retires the hand of a ticket whose review said ACCEPT, or leaves a mark for the turn end when it is mid-turn | the session's _retireAtTurnEnd | _finishedHand, _retireFinishedHand | unpinned |
| `_retireHandAtTurnEnd` | turn-end hook of `_emitActivity`: runs the retire an ACCEPT left pending | the session's _retireAtTurnEnd | _retireAcceptedHand | rework-context-gate.test.js |
| `_sweepFinishedHands` | sweep pass: retires accepted hands quiet for a minute and hands with a cold cache in verify or review, each seat once per ticket | reads tickets.json events (seat-retired) | _finishedHand, warmthNow, _retireFinishedHand | rework-context-gate.test.js |
| `_reworkHolder` | the ticket's live seat, null when that seat is already archived and only exiting | none | _ticketAssigneeSeat | unpinned |
| `_goneHandOf` | the retired or exited one-shot hand a fresh seat may take over from, or null | reads persistence and the tree on disk | _reworkSeatName | unpinned |
| `_reworkSeatFor` | replaces an ephemeral hand past the compact threshold, or one already retired, with a fresh seat on the same tree, else (or while the work root is unusable, or the new seat could not write in its working folder) returns the seat unchanged, with `unsent` when a retired one got no replacement | caller ticket role, assignee, seatReplacements; old seat's persistence worktree | _goneHandOf, _seatSideDir, _oldJournalClause, _reworkSeatName, _ticketWorkRootRefusal, _spawnTicketSeat, archive | seat-lines.test.js ticket-work-root-hold.test.js |
| `_rejectTicketFromLoop` | the loop's own reject: reopens a done ticket to its seat, bumps the rework round, retires the reviewer, delivers the rework | tickets.json state, reworkRound, rework reasons, loopStep | _reworkSeatFor, _gatedDeliver, _retireReviewSeatsFor, _notifyLeadOfLoopRejection | ticket-loop-verify-box-gate.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-rejection.test.js ticket-loop-verify-stall-hold.test.js rework-context-gate.test.js ticket-rework-reasons.test.js |
| `_notifyLeadOfLoopRejection` | the lead's ridden summary of a delivered loop rejection, never the suite dump | lead pending store | _deliverRide | hold-recovery-single-source.test.js ticket-loop-verify-rejection.test.js lead-notice-ride.test.js |
| `_taskRejectFollowUp` | a lead reject on a ticket already open for rework, sent as a follow-up into the running round | tickets.json lastActivityAt, rework reasons, reject event | _reworkSeatFor, _gatedDeliver, _seatReplacedClause | ticket-rework-reasons.test.js reviewer-round-end.test.js |
| `_notifyHandOfHold` | best-effort urgent notice to the hand that its ticket is held at verify, with the hand recovery text | none | _ticketAssigneeSeat, holdRecoveryText, _gatedDeliver | hold-recovery-single-source.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-stall-hold.test.js |
| `_notifyBoxHold` | the lead's one notice per box hold, its last line chosen by the fallback class | none | boxHoldNext, _gatedDeliver | ticket-loop-verify-box-gate.test.js |
| `_gateFallback` | the team's `fallback` as its manifest reads now, `hold` or `home`; the caller's team object only when the manifest cannot be loaded | none | _teamByName | ticket-loop-verify-box-cancel.test.js |
| `_homeStop` | why an undecided box run may not fall back to the home suite, or null: fallback:hold and home's architecture for every kind but the staging check, and for a post-merge run also a waiting restart (first) and `_homeShownUnable` | none | _gateFallback, homeArchHold, _homeShownUnable | ticket-auto-merge-premerge.test.js ticket-auto-merge-undecided.test.js ticket-loop-verify-box-gate.test.js |
| `_homeShownUnable` | a sentence when the last full home run in that tree to pass, fail or time out was killed at its limit after its guaranteed running time and less than `HOME_SPENT_MS` ago, else null; stopped runs are skipped | reads suite-runs.jsonl and its `.1` | _suiteLedgerFile | ticket-auto-merge-undecided.test.js |
| `_announceHomeRun` | before a home suite that replaces an undecided box run: stamps the home run for the board and sends the lead, and the other lead who asked for a re-verify, one urgent notice with the reason, directory, limit and what follows | tickets.json (via _stampHomeSuite) | _stampHomeSuite, homeRunNext, _gatedDeliver | ticket-loop-verify-box-cancel.test.js ticket-auto-merge-trunk.test.js ticket-auto-merge-verify.test.js |
| `_releaseBoxHold` | clears a box hold on a ticket row in hand, recording a verify-release event with its cause and resetting the verify provenance and the stall episode | the passed row | suiteProvenanceOf | ticket-loop-verify-box-gate.test.js |
| `_boxHeld` | true for a done ticket at verify held at `verify: box` | none | none | ticket-loop-verify-box-gate.test.js |
| `_reverifyBoxHeld` | releases and re-enters verify for every own ticket held at `verify: box`, returning the count | tickets.json verifyHold | _ownRowFilter, _boxHeld, _releaseBoxHold, _runTicketLoop | team-test-runner.test.js |
| `_cancelBoxRuns` | stops the team's in-flight verify box runs whose ticket left their verify round, or all of them (only those on one member when given) for a cause, re-entering verify on the new manifest for those still current | `this._boxFlights` | verifyIsCurrent, _runTicketLoop | ticket-loop-verify-box-cancel.test.js ticket-loop-verify-box-queue.test.js |
| `_taskVerify` | lead verb that re-enters verify once for a ticket held at `verify: box`, hands a ticket that may have merged to `_taskVerifyLanded`, and refuses any other state | tickets.json verifyHold | _foreignRowRefusal, _boxHeld, _releaseBoxHold, _runTicketLoop, _taskVerifyLanded | ticket-loop-verify-box-bypass.test.js |
| `_taskVerifyHome` | the `home` arm of task verify: stamps homeBypass with the branch head, releases the box hold with cause `home-bypass`, records the event and re-enters verify | tickets.json homeBypass, verifyHold | _releaseBoxHold, _runTicketLoop | ticket-loop-verify-box-bypass.test.js |
| `_taskUnhold` | lead verb that ends a merge hold without a run: reason required, refused while a verify runs or before another host's deadline, recorded in the hold history and on the ticket | merge-hold record, tickets.json | _heldTrunkOf, _holdRunning, _normaliseDeadHold, _settleHold, _takeHeldMerges | ticket-auto-merge-verify.test.js |
| `_taskRetry` | lead verb that re-runs the step a ticket escalated at: the reviewer spawn on the recorded head and diff, a verify hold of recovery `infra`, one forced review of a ticket held at `review: rework-unchanged`, or a merge step in CANDIDATE_RETRY_STEPS (a row that did not match git or the team settings included); a moved head re-runs verify; a reviewer spawn first checks the folder against git and reads the row again, the one of a report ticket first asks whether the work root is usable, and a refusal leaves the row as it was; refuses any other state | tickets.json loopStep, verifyPhase, verifyHold, events | openEscalation, _liveReviewerSeat, _retryHead, _ticketTreeRefusal, _workRootUnusable, _retryFromVerify, _retryMerge, _retryElsewhere, _spawnTicketReview | ticket-loop-verify-staging-spawn.test.js ticket-merge-candidate-edges.test.js ticket-row-checks.test.js rework-unchanged.test.js |
| `_retryMerge` | queues an escalated candidate merge again on its standing ACCEPT, with the merge error and the rebuild count dropped | tickets.json mergeError, mergeCandidate, mergeWaiting, events | _requeueMergeAtBoot | ticket-merge-candidate-edges.test.js |
| `_boxRetryAfterHold` | after a `verify: box` hold, creates, advances or drops `boxRetry` and says whether the lead gets the class notice, none, or the exhausted notice | tickets.json boxRetry | _boxRetryNow, _boxRetryDelayMs | ticket-loop-verify-box-queue.test.js ticket-loop-verify-box-retry.test.js |
| `_notifyBoxRetryExhausted` | the lead's one notice when the sixth automatic box retry is held again | none | _gatedDeliver | unpinned |
| `_boxRetryDue` | the team's due, not-in-flight box holds, oldest hold first | none | _boxHeld | unpinned |
| `_boxRetryNotReady` | the reason text for a gate pick that chose no runner, from its skipped members | none | none | unpinned |
| `_boxRetryNotAdmitted` | re-load and stamp `notAdmitted` on due holds that were not claimed, logging each reason once per episode through `told` | tickets.json boxRetry | none | unpinned |
| `_boxRetrySweep` | watchdog step: claims every due hold once the gate pick chose a runner, busy or not, releasing each with cause `auto-retry`, marking it in flight and re-entering verify; records why when none could be admitted | tickets.json verifyHold, boxRetry | _boxRetryExpire, _boxRetryDue, _shadowBox, _pickPool, _boxRetryNotAdmitted, _releaseBoxHold, _runTicketLoop | ticket-loop-verify-box-retry.test.js |
| `_stampBoxRetryRun` | re-load, set or clear the in-flight attempt's `run` (queued or running, its job and runner) | tickets.json boxRetry | none | ticket-loop-verify-box-queue.test.js |
| `_stampVerifyHold` | re-load, set or clear the verify hold and its event, with one more event of the caller in the same save, null being a no-op when absent | tickets.json verifyHold | recordEvent | hold-recovery-single-source.test.js ticket-loop-verify-box-retry.test.js ticket-loop-verify-stall-hold.test.js |
| `_slowTestsOwned` | the slow test names that appear in files under the runner's TEST_ROOTS the branch changed since its merge base or recorded base | none | _slowTestsOwnedFrom, gitWorktree.mergeBase | ticket-loop-verify-close-out.test.js ticket-loop-verify-suite-verdict.test.js |
| `_reapRunner` | kills an abandoned suite runner pid that is still alive, never this process, and writes its ledger end row when it knows the run id | suite-runs.jsonl | _killRunner, _ledgerReapEnd | sigkill-pid-census.test.js |
| `_stampFlakyFirstRun` | stamp of the names that failed in a first run a second run passed (three at most, plus the count), dropped by a later clean pass; display only | tickets.json (flakyFirstRun) | none | ticket-auto-merge-undecided.test.js |
| `_stampSuiteAfterAccept` | marks or unmarks a ticket whose review comes with no branch suite behind it; the loop sets it at its start from the lane, and the scope, the step text and `task verify` read it | tickets.json suiteAfterAccept | none | ticket-loop-review-first.test.js |
| `_stampVerifyPhase` | re-load, set or clear the verify phase the board renders (suite run 1 or 2, reviewer spawn), null being a no-op when absent | tickets.json verifyPhase | none | ticket-loop-verify-suite-verdict.test.js |
| `_stampHomeSuite` | marks a running home suite on the row, as `verifyPhase.home` or, while `merging`, `mergeWaitingHome`; the next phase or merge stamp drops it | tickets.json (verifyPhase, mergeWaitingHome) | none | ticket-loop-verify-box-cancel.test.js ticket-auto-merge-trunk.test.js |
| `_stampRoundEvidence` | sets, in one save, what a round is reviewed on (head and review base, or the artifact count and digests) with the hash of the spec the row holds | tickets.json rounds | none | rework-unchanged.test.js |
| `_setLoopStep` | re-load, set or clear the loop step and end the stall episode | tickets.json loopStep, lastActivityAt, nudgedAt | none | ticket-loop-verify-escalation.test.js ticket-loop-verify-stall-hold.test.js ticket-loop-verify-suite-verdict.test.js |
| `_recordedFolderIsNow` | whether the folder a snapshot was recorded for is the seat-side folder derived now, compared as real paths and whole | none | _seatTicketDir, sameFolder | ticket-folder-move-hold.test.js |
| `_recordMoved` | with the folder switch on, whether a recorded snapshot names another folder than the one derived now | none | _recordedFolderIsNow, _seatTicketDir | ticket-folder-move-hold.test.js |
| `_askOldFolder` | with the folder switch on, puts one question to the host-side folder of a ticket and gives both folders and the answer, null answer and one warning with the ticket id and the cause when it cannot be listed; null when the two are one | none | _hostTicketDir, _seatTicketDir | ticket-folder-move-hold.test.js |
| `_oldSeatFiles` | with the folder switch on, both folders of a ticket and how many seat files the host-side one still holds, a REPORT-t<n>-r<n>.md of any ticket not counted, null count when it cannot be listed; null when the two are one | none | _askOldFolder | ticket-folder-move-hold.test.js |
| `_oldFolderHasSeatFile` | whether the host-side folder still holds a seat file, by names alone and stopping at the first: true, false, or null for unknown | none | _askOldFolder | ticket-folder-move-hold.test.js |
| `_folderMark` | the `folder-moved` event a folder hold writes, null when the row has one | none | none | ticket-folder-move-hold.test.js |
| `_oldFolderLine` | the sentence under a TASK DIR line that names the old folder, empty when it holds no seat file and not when that is unknown | none | _oldFolderHasSeatFile | ticket-folder-move-hold.test.js |
| `_oldJournalClause` | names the JOURNAL.md of the host-side folder for a replacement seat, empty when there is none | none | _hostTicketDir | ticket-folder-move-hold.test.js |
| `_seatSideDir` | a ticket's folder in the work root for the texts that name one only with the folder switch on, null for a remote seat | none | _ticketTaskDirRender, _isRemoteSeat | seat-lines.test.js |
| `_seatSideLine` | the TASK DIR line of that folder, empty where there is none | none | _seatSideDir, _ticketTaskDirRender | seat-lines.test.js |
| `_ownTicketLine` | the same line for a reply to the sender that holds the ticket itself, which gets no spec delivery | none | _seatSideLine, _ticketAssigneeSeat | seat-lines.test.js |
| `_writeTicketSuiteFailure` | preserves a red run's output as a per-ticket per-round stamped file in the task dir, written aside and renamed | task dir suite-failure file | _hostTicketDir | ticket-loop-verify-rejection.test.js ticket-loop-verify-suite-runner.test.js ticket-auto-merge-hold.test.js ticket-auto-merge-premerge.test.js ticket-auto-merge-steps.test.js |
| `_writeTicketDiff` | writes the round's review diff into the confined task dir and stamps it on the round with the head and the review base | task dir review diff, tickets.json rounds | _hostTicketDir, _stampRoundFile, _stampRoundEvidence | review-verdict-ticket.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-escalation.test.js |
| `_snapshotArtifacts` | a report ticket's artifact set: writes the report as REPORT-<id>-r<round>.md, hashes every non-loop file under the artifact dir by descriptor and names the ones it refuses, and with write stamps .artifact-r<round>.json and the row's artifact digest | task dir report and snapshot files, tickets.json artifact | _hostTicketDir, _seatTicketDir, _artifactFiles | team-done-report.test.js |
| `_landArtifactAccept` | a report ticket's ACCEPT: holds it when the work root is unusable or the snapshot was recorded for another folder, else re-hashes the set and on an equal digest closes out, branchless or through _closeOutReportTree, else holds at verify: artifact | tickets.json via the close-out or the hold | _workRootUnusable, _recordMoved, _holdMovedRecord, _snapshotArtifacts, _closeOutBranchless, _closeOutReportTree, _holdArtifact | team-done-report.test.js ticket-folder-move-hold.test.js |
| `_holdMovedRecord` | holds a report ticket whose snapshot was recorded for another folder, naming both folders, or the seat-side one alone when the other holds no seat file, with the `folder-moved` event when the row has none | tickets.json verifyHold, events | _oldSeatFiles, _folderMark, _holdArtifact | ticket-folder-move-hold.test.js |
| `_holdUnchangedRework` | holds a close that repeats what the standing REWORK was given on, and escalates it once with the must-fixes, the report and the compared evidence | tickets.json verifyHold | openEscalation, _stampVerifyHold, _escalateTicket | rework-unchanged.test.js |
| `_reportTreeState` | what a report ticket's own tree holds that must not be there: commits past the fork point, staged, changed and untracked files; not ok when git could not tell | reads git | gitWorktree.commitsOnBranch, gitWorktree.uncommittedIn | ticket-done-report.test.js |
| `_closeOutReportTree` | reads the tree again after an ACCEPT, holds the ticket when it is not clean, else removes tree and branch with no merge | tickets.json via the close-out or the hold | _reportTreeState, _holdArtifact, _closeOutMergedTicket | ticket-done-report.test.js |
| `_reviewBase` | the review diff's base: the sole merge base with the merge target when the recorded base is its ancestor, else the recorded base | none | mergeBase, isMerged | ticket-loop-verify-review-diff.test.js |
| `_spawnTicketReview` | spawns the loop's reviewer as the lead through the team-review path with a built scope, turning refusals into escalations; a round with no entry, or whose stamped head is not the diffed commit, gets no reviewer and a `review: head-moved` hold; a report ticket with no snapshot, no host folder or a record for another folder is held at `verify: artifact` | none | buildReviewScope, _ticketTaskDirRender, _handleTeamReview, _escalateTicket | review-verdict-ticket.test.js ticket-row-checks.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-staging-spawn.test.js ticket-loop-verify-stall-hold.test.js ticket-loop-verify-suite-verdict.test.js review-cost-durable.test.js |

### Invariants
- `_rejectTicketFromLoop` resolves the seat before any write, so with no seat the ticket stays done for the lead to escalate on.
- `_rejectTicketFromLoop` keeps its reopen field-for-field with the lead's reject, bumping the round before filing the reason.
- `_taskRejectFollowUp` bumps nothing that implies a fresh review round and stamps activity only once the follow-up is away.
- `_spawnTicketReview` diverts rather than suppresses the team-review reply, so an unbriefed or refused reviewer becomes an escalation.
- `_snapshotArtifacts` skips the files the loop itself writes into a task dir (snapshots, diffs, verdicts, cost), so an ACCEPT's re-hash compares only what the hand submitted.

### Hazards
- Hoisting `_notifyLeadOfLoopRejection` above the save, or unwrapping it, lets a notice throw unwind a rejection.
- Merging `_stampVerifyHold` into the loop step or saving a caller's snapshot across the loop's awaits loses the hold or overwrites fresher writes.
- `_reworkSeatFor` discards the `_spawnTicketSeat` result after detaching and archiving the old seat, so a failed replacement spawn is still reported as queued.
- Sending `_notifyHandOfHold` to the lead or arming the spec-confirm latch invites the wrong action on a done ticket.
- Reading `team.done` instead of the ticket's own `done` stamp in `_taskDone`, `_runTicketLoop` or the verdict landing lets a policy flip mid-flight skip or swap a ticket's gate.
- `_writeTicketSuiteFailure` compares pre-run and post-run HEAD by sha, gates the moved line on the carried `suite.head` rather than the fallback re-read, and labels neither sha as the measured one, because the suite lock wait sits between both reads.

## Escalation and ticket cost — _escalateTicket … _writeTicketCost

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_escalateTicket` | the loop's one channel to the lead: record an `escalated` event, deliver an ESCALATED body, then release, watch or keep the loopStep hold by delivery outcome | tickets.json `escalated` event, loopStep or escalationUndelivered, lead `_parkedEscalations` | _recordTicketEvent, _gatedDeliver, _setLoopStep, _watchParkedEscalation, _stampEscalationUndelivered | ticket-loop-verify-close-out.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-stall-hold.test.js reviewer-round-end.test.js ticket-auto-merge-waiting.test.js |
| `_watchParkedEscalation` | record a parked escalation's ticket and step on the live lead session, or under the lead's name while it is in a reload gap, so the hold can be released once the parked text drains | lead session `_parkedEscalations` Map, manager `_gapEscalations` | ticketsStore.read, _ctxGapHold | unpinned |
| `_releaseDrainedEscalations` | for one session, clear loopStep on each watched escalation whose ESCALATED tag is no longer in its parked texts | session `_parkedEscalations`, tickets.json loopStep | parkedTexts, _setLoopStep | unpinned |
| `_costSeatResolve` | decide which seat's ledger a closing ticket's cost belongs to, as seatName, entry and attribution, preferring a declared unknown to a guess | none (reads persistence records) | mintedForTicket, matchSeatRole, getPersistence | unpinned |
| `_costSeatFor` | extend the resolved seat's session ids with every seatReplacements prev seat, collapsing to unknown if a prev record is missing | none | _costSeatResolve, entrySessionIds | team-cost-wiring.test.js rework-context-gate.test.js |
| `_writeTicketCost` | write the per-ticket COST.json rollup at close, deferred and best-effort, and append the team ledger row | taskDir COST.json, team ledger, reads wire-totals.json | _costSeatFor, teamCost.costRecord, gitWorktree.commitsOnBranch, _appendTeamLedger | team-cost-wiring.test.js rework-context-gate.test.js ticket-reminder-binding.test.js |

### Invariants
- `_escalateTicket` delivers first and only then clears the hold, and on a failed delivery the hold stays so the watchdog re-surfaces the ticket.
- `_escalateTicket` keeps the hold under keepHold because a live reviewer may still land a verdict, and only an undelivered escalation logs an error.
- `_costSeatResolve` never uses the first-live-seat resolver, excludes the lead outright, and returns unknown rather than a guessed seat.
- `_writeTicketCost` resolves the taskDir and refuses loudly on an escaping path, and a rollup failure never stops a ticket closing.

### Hazards
- A disposition that turns parked after the delivery call returns is re-held in `_escalateTicket` from the step its reached branch saved, so dropping that save releases a hold `_releaseDrainedEscalations` should have watched.
- `_costSeatFor` merges prev seats' whole-life session ids while keeping the current seat's attribution, and only `_reworkSeatFor`'s ephemeral check keeps a standing seat out of seatReplacements, so dropping it inflates a ticket labelled exact.
- `_writeTicketCost` counts commits against the mint-time fork SHA, and dropping the baseSha argument makes it fall back to a merge-base.

## Verbs: reject, respec, cancel, accept — _taskReject … _taskAccept

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_taskReject` | lead verb that reopens a done ticket for rework, or routes a rework-open ticket to the follow-up path | tickets.json state, reworkRound, rework reasons, strips close, accept, loop, verify and merge stamps | _taskRejectFollowUp, _reworkSeatFor, _retireReviewSeatsFor, _gatedDeliver, _ticketRoleLabel | ticket-rework-reasons.test.js reviewer-round-end.test.js ticket-auto-merge-accept.test.js ticket-auto-merge-staging.test.js ticket-auto-merge-trunk.test.js ticket-auto-merge-waiting.test.js |
| `_taskRespec` | lead verb that replaces an open ticket's spec, keeps the superseded body, re-derives title and taskDir, and re-delivers only if dispatched; on a ticket whose merge is being tested it goes through `_respecUnderTest` | tickets.json spec, title, taskDir, respecs, nudgedAt | _replaceSpec, _deliverTicketSpec, _resolvableAssignTarget, _ticketDeliverySuffix, _reconcileTickets, _ownTicketLine | hold-recovery-single-source.test.js ticket-loop-verify-rejection.test.js |
| `_replaceSpec` | writes the new spec, title and taskDir on the row and keeps the old spec in respecs | the row passed in | extractTaskDir | ticket-merge-candidate-edges.test.js |
| `_respecUnderTest` | respec while the would-be merge is tested: replaces the spec, then rejects with it, which stops the run | tickets.json | _replaceSpec, _taskReject, _ownTicketLine | ticket-merge-candidate-edges.test.js |
| `_taskCancel` | lead verb that closes an open ticket, or one held at `review: rework-unchanged`, as cancelled, tells a started seat (with a default line when no reason is given), advances it (not one held at that step, whose seat went on at the close), writes cost and drops bound reminders | tickets.json state, closedAt, closedBy, events | _advanceSeat, _writeTicketCost, _cancelTicketReminders, _gatedDeliver | ticket-reminder-binding.test.js team-cost-wiring.test.js rework-unchanged.test.js |
| `_cancelTicketReminders` | drop remind-scheduler entries bound to a ticket on a terminal close and return a report fragment or empty string | remind scheduler | getRemindScheduler | ticket-rework-reasons.test.js |
| `_armLoopWatch` | replace the loop-owned ticket watch on the lead with one timed from now (team watchMs, default 60 min) on start, assign and lead rework rounds | remind scheduler | getRemindScheduler | ticket-reminder-binding.test.js |
| `_dropLoopWatch` | drop the loop-owned ticket watch on the lead when a ticket is reported done, leaving the lead's own bound reminders | remind scheduler | getRemindScheduler | ticket-reminder-binding.test.js |
| `_stampTicketRevival` | write the write-once revival link (seat, session id, branch, worktree, baseSha) onto a ticket before teardown | tickets.json revival, lastActivityAt | getPersistence, ticketsStore.save | accept-standing-seat.test.js review-cost-durable.test.js |
| `_acceptSeatFacts` | the one source of seat name, record, branch and ephemeralSeat that both accept paths read | none (reads persistence record) | getPersistence | unpinned |
| `_finishAccept` | shared tail of every accept arm: stamp acceptance, end the loop hold, clear answered merge marks, retire reviewers, reap reminders | tickets.json acceptedAt, closedOut, loopClosedOut, mergeError, mergeWaiting | _retireReviewSeatsFor, _cancelTicketReminders, recordEvent | ticket-auto-merge-accept.test.js |
| `_taskAccept` | lead accept verb: validate, no-op on a loop close-out, own the no-branch arm, else hand off to the shared close-out | archives a one-shot seat, board via callees | _suiteVeto, _acceptSeatFacts, _stampTicketRevival, _finishAccept, _closeOutMergedTicket | accept-standing-seat.test.js ticket-auto-merge-accept.test.js ticket-auto-merge-waiting.test.js |

### Invariants
- `_taskReject` bumps reworkRound and never clears it, since that counter is the only mark separating a rejection-reopened ticket from one that never closed.
- `_taskRespec` delivers only to a started, unparked ticket and never stamps a start, so `task start` stays the one dispatch verb.
- `_finishAccept` takes closedOut from the calling arm and clears mergeError by compare-and-clear against the stamp that accept acted on.
- `_acceptSeatFacts` reads the branch and the one-shot flag from the seat's persistence record, and a missing record never licenses a teardown.

### Hazards
- `_taskReject` retires the ended round's reviewer after the save, and moving `_retireReviewSeatsFor` above it leaves the board wrong if teardown throws.
- `_stampTicketRevival` is write-once, so a field that must change on an already-stamped ticket needs its own targeted write, as `_closeOutMergedTicket` does.
- `_cancelTicketReminders` must get the lead, because `_finishAccept` also runs on loop-driven accepts whose by is not the reminder owner.
- `_taskRespec` keeps each superseded body whole in respecs rather than appending it to the spec or capping the array: title, taskDir and branch slug derive from the spec and replay sends only `ticket.spec`.
- `_stampTicketRevival` must run before teardown on both dispositions because a discard drops the persistence record, and takes ticketId as its own parameter, since recycled seat names make a seat-name lookup pick the oldest unstamped ticket.

## Accept teardown, park and list — _closeOutMergedTicket … _taskListText

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_closeOutMergedTicket` | shared accept teardown for lead and loop, vetoing a lead accept while mergeWaiting is `merging` (post-merge suite running) or the merge hold names the ticket, gating archive, destroy and branch delete on merge, seat kind, tree dirtiness and liveness | tickets.json revival mergeVetoed or mergedInto, seat worktree and branch | _suiteVeto, _acceptSeatFacts, _finishAccept, destroy, gitWorktree.isMerged, gitWorktree.isDirty, gitWorktree.deleteBranchIfAt | ticket-auto-merge-accept.test.js ticket-auto-merge-trunk.test.js merged-notice-owes-accept.test.js accept-standing-seat.test.js |
| `_acceptHold` | the merge hold an accept must respect, or null for a ticket the loop never merged | none | _heldTrunkOf | ticket-auto-merge-verify.test.js |
| `_suiteVeto` | the refusal a lead accept gets while mergeWaiting is `merging` or the merge hold names the ticket, null for the loop or any other row | none | none | ticket-auto-merge-accept.test.js ticket-auto-merge-verify.test.js |
| `_closeOutMergedTicket.seatClause` | the reply fragment saying what happened to the seat, split on one-shot first, then liveness, then record | none | none | accept-standing-seat.test.js |
| `_taskPark` | lead toggle of parked on an open ticket, never re-delivering the spec on unpark | tickets.json parked, nudgedAt | _reconcileTickets, _resolvableAssignTarget | task-start.test.js |
| `_taskList` | task list verb: validate the filter and reply with the rendered board | none | _taskListText | clodex-team.test.js |
| `_sharedTaskList` | the read-only board an unbound seat on a shared root gets, headed by both team names | none | _taskListText | unpinned |
| `_taskListText` | render the board: filtered rows by numeric id, plus a capped recently-closed block, one line per held branch and done and cancelled counts on the open view | none (reads tickets.json, merge-hold records) | ticketsStore.read, mergeHold.held, mergeMark, heldLines, humanizeAge | clodex-team.test.js, merge-hold-board.test.js |

### Invariants
- `_closeOutMergedTicket` treats a merge check that could not run as not merged, so absence of evidence never deletes unmerged work.
- `_closeOutMergedTicket` destroys only a seat that `_acceptSeatFacts` reports one-shot and whose tree reads clean after the seat exited: the dirtiness read runs as destroy's `beforeRemove`, and a dirty or unreadable tree keeps the record archived.
- `_closeOutMergedTicket` deletes a merged branch through `deleteBranchIfAt` at the tip read before `isMerged`, which judges that sha rather than the ref, so a commit landed after that read keeps the branch.
- `_closeOutMergedTicket.seatClause` splits on seat kind before liveness, never on whether an archive ran, so a gone one-shot seat is not called standing.
- `_taskListText` must stay behaviourally identical to the second implementation in scripts/clodex-team.js, so the two change together.
- `_closeOutMergedTicket` returns closedOut for the ticket and ok for the cleanup, so only ok licenses "Closed out", and the mergeError veto and dirty downgrade return closedOut without ok.
- `_closeOutMergedTicket` closes out on every outcome including the seat-keeping ones and sets complete only for a fully torn-down loop seat, so the dirty downgrade knowingly drops bound reminders while a later accept still finishes the teardown.

### Hazards
- `_closeOutMergedTicket` counts commits before destroy and the branch delete, and moving the count below them turns every reply into the unknown case.
- Letting the board save after `_closeOutMergedTicket`'s teardown throw uncaught makes the loop's MERGED notice say nothing was torn down after the tree and branch are gone.
- `_closeOutMergedTicket` re-reads the board for the mergeError veto after its awaits, and reading the entry snapshot lets a stamp landed mid-accept be torn down.
- The dirty-tree arm of `_closeOutMergedTicket` skips the branch delete on purpose, since the second accept it invites reads the branch back through isMerged.
- `_closeOutMergedTicket` vetoes teardown on the loop's own mergeError stamp rather than a content comparison, because `git revert -m 1` leaves the merge an ancestor so `isMerged` reads landed over work that is off master.

## Watchdog: stall, nudge, sweeps and team retire — _reconcileTickets … _handleTeamRetire

| symbol | purpose | state | calls | pins |
|---|---|---|---|---|
| `_ticketStepReader` | returns ticket → `ticketStep`, reading merge holds and the suite lock once, on the first done ticket | reads merge holds and `.test-digest.lock` | ticketStep, stepHold, readSuiteLock, mergeHold.held, mergeMark | ticket-step-push.test.js |
| `_seatTicketStep` | step of a seat's open ticket, else of its newest done ticket not closed out; null for done | none | none | ticket-step-push.test.js ipc-handlers-team.test.js |
| `_seatOpenTicket` | first open unparked ticket a live seat holds by name, role or degraded pin | none | matchSeatRole, _ticketAssigneeSeat | ticket-step-push.test.js |
| `_broadcastTicketStep` | sends one seat's session-ticket payload, skipped when unchanged unless forced | `this._ticketStepSent`, session-ticket broadcast | stepText | ticket-step-push.test.js |
| `_pushTicketSteps` | on a board save or a runner's lock note, sends the changed steps of every live seat of the teams on that root | session-ticket broadcast | _teamsOnRoot, _teamLiveSeatNames, _seatOpenTicket, _seatTicketStep, _broadcastTicketStep | ticket-step-push.test.js |
| `_reconcileTickets` | per-team pass that first cancels verify box runs no longer current, then sets each live seat's ticket watch and session-ticket badge from its first open unparked ticket, no-op on solo; its first run subscribes `_pushTicketSteps` to board saves | `this._ticketWatch`, `this._ticketStepsFollowed`, session-ticket broadcast | _cancelBoxRuns, _teamLiveSeatNames, _ticketAssigneeSeat, matchSeatRole | session-manager.test.js ticket-reminder-binding.test.js ticket-loop-verify-box-cancel.test.js ticket-loop-verify-escalation.test.js |
| `_touchTicketActivity` | on a watched seat's activity edge, stamp lastActivityAt and clear nudgedAt on every open ticket it holds, and record the first activity after an early wake | tickets.json lastActivityAt, nudgedAt, earlyWake.answeredAt | _ticketAssigneeSeat, loadManifest (watch row's team), resolveTeam | ticket-mixin-surface.test.js session-manager.test.js |
| `startTicketWatchdog` | idempotently start the unref'd sweep interval and the boot requeue of waiting merges | `this._ticketWatchdogTimer`, `this._bootRequeue` | _sweepTickets, _requeueWaitingMerges | lib/ticket-auto-merge-fixture.js |
| `_sweepTickets` | one watchdog pass: the park age-wake pass, stale roster rows pruned, the steps owed since the board could not be read, stall sweep once per board root, reconcile, orphaned-verify resume, the automatic box retry and the lead's ride backstop once per team file | roster.json (prune) | pruneStaleRows, _runBoardOwed, _archivePassFor, _sweepTeamTickets, _reconcileTickets, _resumeOrphanedVerify, _boxRetrySweep, _flushDueRides | team-manifest.test.js ticket-loop-verify-box-retry.test.js ticket-loop-verify-close-out.test.js ticket-loop-verify-staging-spawn.test.js session-manager.test.js |
| `_archivePassFor` | run the store's archive pass for a board root on the first sweep after boot, then once a day, or on the next sweep while rows remain past the cap | `this._lastArchiveAt`, tickets.json, tickets-archive.jsonl, tickets-archive.meta.json | ticketsStore.archiveOldTickets | tickets-archive-pass.test.js |
| `_stallEvidence` | gather last tool, API error, branch commit count and tree dirtiness for a stall alarm, dropping any field whose probe fails | none | readTail, gitWorktree.commitsOnBranch, gitWorktree.isDirty | session-manager.test.js |
| `_stallDialog` | the dialog a stalled seat is held on for the alarm: message, age, source, whether a stream request is pending, and the permit target when it was relayed to the lead | none (reads session fields) | none | unpinned |
| `_liveReviewSeatsFor` | every live ephemeral reviewer seat for a ticket id, scoped to the team's project root | none | _projectRootFor, getPersistence | reviewer-round-end.test.js review-cost-durable.test.js |
| `_retireReviewSeatsFor` | book and discard-retire live reviewer seats when the lead ends a round by reject or accept, never throwing | review-cost ledger, kills reviewer sessions | _liveReviewSeatsFor, _writeReviewCost, kill | rework-context-gate.test.js accept-standing-seat.test.js review-cost-durable.test.js |
| `_sampleSeatLiveness` | sample transcript size and pty-tree CPU, classify against the last sweep's sample, report wedged only on a second consecutive reading | session review, stall or early sample and wedged-once fields | _samplePtyTreeCpuMs, classifyReviewSeat | stall-evidence.test.js session-manager.test.js |
| `_wakeSeatEligible` | the single structural gate for a rung-2 wake, checked at sweep time and again inside the wake's produce | none (reads session fields) | isDraftOpen, _seatTranscriptSize | unpinned |
| `_wakeStalledSeat` | rung 2: queue one hedged wake line into a wedged seat, re-checking eligibility and the stall episode inside produce | tickets.json wakeAt, session `_stallWakeAt` | _wakeSeatEligible, _wakeText, _injectText | unpinned |
| `_earlyWakeText` | the one wording of the early message to an idle ticket seat | none | none | session-manager.test.js |
| `_earlyWakeOpen` | whether an open, started ticket and its live local seat may get the early message: idle between earlyWakeMs and the stall window, not already sent for this round and seat, wake-eligible, nothing pending, no other open ticket of the same seat was written to since the seat last moved; asked at sweep time and again inside produce | none (reads tickets.json and session fields) | _ticketAssigneeSeat, _bornFor, _wakeSeatEligible, _seatAwaitsNothing | session-manager.test.js |
| `_maybeEarlyWake` | the early rung below the stall window: after two wedged samples of its own, queue one message to the seat, re-checking everything and stamping inside produce; any refusal is silent | tickets.json earlyWake, session `_earlyLiveSample`, `_earlyWedgedOnce` | _earlyWakeOpen, _sampleSeatLiveness, _earlyWakeText, _injectText | session-manager.test.js |
| `_probeReviewSeat` | sample every live reviewer of a review-step ticket and return a moving or unknown one first, else the first wedged | session review samples via callee | _liveReviewSeatsFor, _sampleSeatLiveness | unpinned |
| `_sweepUndeliveredMergeErrors` | re-send a merge-error escalation stamped undelivered and clear the stamp once it queued or parked | tickets.json escalationUndelivered | _gatedDeliver | unpinned |
| `_sweepMergedUnaccepted` | nudge the lead once when a merged done ticket sits unaccepted past the nudge window, stamping only from the delivery callback | tickets.json mergedNudgedAt | _gatedDeliver | rework-context-gate.test.js |
| `_sweepTeamTickets` | per-team stall pass: run both sub-sweeps, then stay silent, wake the seat, or alarm the lead on a geometric ladder; tickets still below the stall window get the early check after the loop | `this._stallProbing`, tickets.json nudgedAt, orphanNudgedAt | _stallEvidence, _probeReviewSeat, _wakeStalledSeat, _maybeEarlyWake, _gatedDeliver | merged-notice-owes-accept.test.js ticket-loop-verify-box-queue.test.js ticket-loop-verify-escalation.test.js ticket-loop-verify-stall-hold.test.js session-manager.test.js |
| `_handleTeamRetire` | team-retire handler: refuse unless both seats resolve to one team, decide discard or archive from manifest and record, downgrade on a dirty tree, book reviewer cost, tear down | seat worktree and record via destroy or archive, review-cost ledger, revival stamp | matchSeatRole, gitWorktree.isDirty, _stampTicketRevival, _writeReviewCost | accept-standing-seat.test.js review-cost-durable.test.js |

### Invariants
- `_sweepTickets` dedups the stall sweep per board root and the reconcile per team file, because collapsing them under one key breaks whichever loses.
- `_sampleSeatLiveness` needs two consecutive wedged verdicts before an alarm, and an unknown sample neither confirms nor clears the wedge.
- `_wakeStalledSeat` re-runs `_wakeSeatEligible` and stamps wakeAt with the sweep's instant inside produce, so a seat that moved is never written to.
- `_maybeEarlyWake` never writes `wakeAt`, `seat._stallWakeAt` or `nudgedAt`, and `earlyWake` is compared by round and born, never against lastActivityAt, which the turn the message causes moves.
- `_sweepTeamTickets` runs the early checks after its loop, so a wake queued for another ticket of the same seat is ahead of them and refuses them through `_stallWakeAt`.
- `_handleTeamRetire` discards only a seat outside the manifest or one whose record is one-shot, and downgrades to archive on a dirty or unreadable tree.

### Hazards
- `_sweepTeamTickets` stamps nudgedAt only from the delivery callback on a re-loaded board, so saving its own snapshot would undo those stamps.
- `_retireReviewSeatsFor` must price each round before kill drops the record, and is called only where a lead transition drops the hold, never from `_escalateTicket` keepHold arms.
- `_liveReviewSeatsFor` is project-scoped because ticket ids repeat across projects, and an unscoped walk lets another project's reviewer suppress `_probeReviewSeat` alarms.
- `_sweepUndeliveredMergeErrors` skips any ticket with closedOut set, although `_sweepMergedUnaccepted` notes that loop tree-keeping arms set it without closing out.
- `_sweepTickets` sweeps once per board root, so when two teams share a root whichever is reached first sets `watchdogMs` for that pass.
- An operator `session:kill` or `session:archive` followed by `sweepReviewerGraveyard` reaps a reviewer with no ticket context, so unlike `_retireReviewSeatsFor` that round's spend is deliberately not booked.
- `_retireReviewSeatsFor` books the round as `reviewRound` plus one, so a stranded round-1 seat reaped after round 2's verdict is attributed to round 2 and only the seat name tells the rows apart.
- `_sweepTeamTickets` exempts unstarted tickets through `ticketStarted` rather than an unassigned test, because `add` writes the role name into assignee, and keeps a done ticket with a live `loopStep` in scope so a dead loop step still nudges the lead.
- `_sweepTeamTickets` treats a ticket whose role is not in the sweeping team's roles as never orphaned, because the per-board dedup lets team A meet team B's tickets, whose live seat would read as orphaned and burn the one-shot orphan alarm.

## EXEMPT

