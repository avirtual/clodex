# Messaging & intents

How agent output becomes actions, and how messages reach an agent's prompt.
Companion to [architecture.md](architecture.md) (module map); see also
[sessions.md](sessions.md) for spawn/lifecycle and [peering.md](peering.md)
for the wire the federation legs ride on.

Reading guide for a change: **scanning/grammar** → intent-scanner.js ·
**routing** → `SessionManager._handleIntent` · **delivery/injection** →
`_gatedDeliver`/`_deliverMessage`/inject-queue.js · **parking/resend** →
pending-store.js · **federation** → `_routeFederatedDm` + peer-outbox.js ·
**protocol text** → ipc-prompt.js (sole source of truth).

## 1. Where intents come from (three mutually exclusive sources)

Per-session `intentSource`, decided in `SessionManager.create`:

- **wire** — a Claude session that registered with the in-process wire tee
  (and `WIRE_INTENTS_LIVE`). Intents ride wire `turn.completed`: the
  `_ensureWire` listener runs `_extractIntents(text)`, claims each occurrence
  through `_intentDeduper.claim(agent, shadowIntentKey(...), 'wire')`, then
  dispatches `_handleIntent` via `setImmediate`. A `TranscriptSentinel` keeps the
  transcript-only jobs alive (symlink identity, compact rendezvous, recovery
  replay if the tee fails).
- **jsonl** (legacy path) — Codex, wire-failed Claude, or
  `CLODEX_WIRE_INTENTS=0`. `JsonlWatcher` tails the
  `~/.clodex/run/{name}/transcript.jsonl` symlink, buffers assistant text by
  requestId, flushes on new requestId /
  non-assistant entry / 1s silence → `_scanJsonlText`. Each flush carries the
  reader's `kind` (`reply`, `tool_call`, `tool_output`, `reasoning`, `other`;
  `recordKind` in transcript-readers.js); `_scanJsonlText` publishes and speaks
  every kind but extracts intents only from `reply`, so a Codex
  `function_call_output` (a file the seat read, a log) reaches the text feed
  and never the scanner.
- **bash PTY** — bash sessions are private (no registry, socket, or watcher);
  `_scanPtyOutput` line-buffers raw PTY stdout. bash has no `agentType`, so
  only dm / who / resend / name work; every other intent is agent-only and
  short-circuits.

Agent paths converge on `_extractIntents` → `parseIntent` (per line) → `_handleIntent`;
bash's `_scanPtyOutput` calls `parseIntent` → `_handleIntent` per line (no bodies).

**Source-aware dedupe** (`IntentDeduper.claim(agent, key, source)`, returns
`{ok, reason}`). The deduper exists for ONE overlap: tee-failure recovery replays
the handover turn's tail through `onText` *after* the wire already dispatched it.
So the rule is source-shaped, not claim-once: reject when a non-expired prior
came from the OTHER source (cross-path, both directions) or recovery-after-
recovery (the replay tail repeats each poll); **allow wire-after-wire** — distinct
wire turns are distinct emissions (one `turn.completed` per reqId), and collapsing
them would eat a deliberate retry (the compact-retry bug). Because wire-after-wire
is allowed, each dispatch loop ALSO carries a per-turn `Set(shadowIntentKey)` to
drop intra-turn duplicate intents — that Set is load-bearing, not a nicety. Every
drop (cross-path, replay repeat, intra-turn) logs `log.warn('intent', …)` + a
shadow record; silence here is what hid the original 3-attempt compact failure.

**Compact latch** (wire-owned Claude only). `[agent:context compact]` does NOT
inject `/compact` inline — Claude Code silently discards slash commands while the
CLI is busy. Instead `_handleContextIntent` sets `session._compactPending =
{cmd, continuation}` and arms the in-flight valve; the wire `turn.completed`
handler runs `_maybeFireCompactLatch` on a TERMINAL main-line stop
(`t.stop.is_turn`) when both inject queues are empty (`canFireCompact` — CLI
genuinely parked). The fire-check is scheduled via `setImmediate` AFTER the
dispatch loop, so a latch set synchronously by the same turn's intent is already
visible (FIFO ordering) and the normal case fires on the very next receipt. The
in-flight guard treats a set latch as in-flight (a second compact drops+logs);
the 5-min valve clears `_compactPending` too, so a latch that never fires can't
wedge; its continuation is kept (docs/sessions.md, `_compactKept`). **Non-wire sessions (codex, jsonl-fallback Claude) keep the immediate
inject** — no wire terminal-stop receipt exists to fire a latch off, so a mid-turn
compact there can still be dropped by the CLI (documented degradation).

**Clear continuation** (the plain-`/clear` arm; a claude seat with a pending
prompt delta cold-respawns instead — docs/sessions.md, `_promptDeltaPending`).
`[agent:context clear] <body>` stores the body on `session._postClearContinuation`
and arms `_armPostClearValve` (same 5-min timeout as compact's); the `/clear`
itself injects immediately, and a BODYLESS clear stores no continuation. The continuation
fires from the sessionId-CHANGE edge in `create()`'s `onSessionId` — `/clear`
mints a new conversation id and repoints the transcript symlink, `/compact` is
in-place and keeps the id, so a changed id is the only reliable "the clear
landed" signal (a timer would inject into whatever conversation was in front of
the model). The valve exists because a clear that never lands would otherwise
leave the body armed for the NEXT id change, which could be an operator's manual
`/clear` minutes later. A second clear while one is armed drops with a warn +
`ipc-message`, mirroring compact. Applies to codex too: a codex `/clear`
produces the same edge (verified against the real CLI), though the new rollout
is minted lazily, so the edge can arrive well after the keystroke.

## 2. Grammar (intent-scanner.js — pure, electron-free)

- `cleanLine` strips ANSI, then a leading run of decorator chars
  (bullets, box glyphs, whitespace). Column-1 enforcement is the *caller's*
  job (one line at a time); all regexes are `^`-anchored, so inline or
  backticked mentions never fire.
- `\[agent:…]` is the escape — parsed as `{type:'escape'}`, treated as
  literal text everywhere, and never terminates a multi-line body.
- Intents: `dm` (`target`, optional `urgent`, body), `resend <id>`, `who`,
  `name`, `context <sub>`, `memory <sub>`, `profile <set|drop> <key>`, `file <view|open> <path>`,
  `spawn name:X cwd:Y` (optional `template:Z` — matched by name, supplies
  type/config; see sessions.md §5).
- `probe` (Claude seats only; gated by the `scratch` intent key) —
  `[agent:probe] <question + return shape>` (greedy body) forks a research clone
  via `_scratchCloneBegin`; the clone's `[agent:probe end] <summary>` (greedy
  body) reaches the parent as one message from `scratch` and retires the clone;
  bare `[agent:probe cancel]` drops a live clone. Any other head word bounces
  naming the three.
- `scratch` is an alias of `probe`: `scratch begin <body>`, the clone's
  `scratch end <summary>` and a bare `scratch cancel` route to the probe arms
  (`_handleScratchIntent`). The in-place transcript cut is deleted; its forms
  (bare `begin`, `mark`, `rewind`, `end replay`, `cancel <label>`) still parse,
  only to bounce with one line:
  `scratch <sub> is retired — use [agent:probe] <question + return shape> … [agent:end]`.
  - **Clone path.** `begin` WITH a body (`[agent:probe] <brief>` or
    `[agent:scratch begin] <brief>`, closed by `[agent:end]`):
    `_scratchCloneBegin` (`scratch-clone.js`) forks a clone seat named
    `<parent>-scratch-<4 hex>` with `--resume <parent sid> --fork-session
    --session-id <new uuid>` and the create() arguments built from the parent's
    record, with agents and skills as the parent's effective (`sessions:`-scoped) sets. create() bakes the prompt as the parent's (role line, lead grammar, spill-example count from the parent's name and record), and the wire resolves the clone's spill stubs under `spill/<parent>/` seeded with the parent's live shown set re-keyed to the clone sid, so `system` and the expanded history match the parent's bytes and the clone reads its cache. The parent's strip level (the
    poller's last assertion for the parent sid, else the proxy's configured level, else the record's `stripLevel` clamped to `max_level`; an explicit 0 is mirrored) is
    POSTed for the new sid BEFORE create(): without it the clone's first request
    goes out unstripped and pays a full cache write. The brief is the clone's
    first user turn. The clone's `[agent:scratch end] <summary>` reaches the
    parent as one message from `scratch` (`[scratch] clone summary:`); every
    other clone intent is refused with one line. The parent's
    `[agent:scratch cancel]` kills the clone (`[scratch] clone cancelled, no
    summary`). Refused: Codex seats, a second clone while one lives, an
    empty brief, a brief left unclosed, and any begin from a clone.
  - **Clone mute list** (`session.clone`, never persisted, not restorable):
    `_notifyComposition` and `_maybeInjectComposition` (no roster, no
    spawned/retired notice), `_teamLiveSeats` and `who` (never listed),
    `_deliverMessage`, `_deliverPassive` and `_injectTextPassive` (nothing from
    reminder, memory, team, reboot or the ticket loop), `_gatedDeliver` and the
    `dm` case (*not addressable*), and `_maybeAutoCompact` plus the poller's
    strip level, which reads the parent's record. Retire is quiet: no cost
    stamp, the record dropped, the clone sid's strip override and spawner hint
    cleared. The clone has a sidebar row in the parent's window badged "clone" (a background `reattach` from `_scratchCloneSpawn`); the mute list is unchanged; the row is read-only for the operator (no rename, no move, no delete), and its one action, Cancel clone, is the parent's `[agent:scratch cancel]`.
  - **Clone ceiling:** `SCRATCH_CLONE_CEILING_MS` (45 min). On expiry the clone
    is killed and the parent hears *[scratch] clone <name> ended without a
    summary (45m ceiling)*. A clone that exits on its own sends *exited without a
    summary*; a parent that exits or is killed takes its clone with it.
- `ctl` (privileged, off unless the seat's `intents` list it) —
  `[agent:ctl <ctx>] <line>`, bodyless: `_handleCtlIntent` runs the line through
  `getCtlService().run('--ctx <ctx> <line>')` in the main process and replies the
  block as `[ctl <ctx> exit <code>] <output>`, clamped to `CTL_REPLY_MAX_BYTES`.
  `ctlRefusal` answers `ctl: <verb> is operator-only` for input, exec, deploy,
  undeploy, upgrade, port-forward, attach, web, create/delete/use node, --import and
  logs --follow, and refuses `--ctx`/`--url`/`--token`/`--ssh`/`--remote-port`/`--tunnel`,
  before the service is called. The exec entries with `"inProcess": "ctl"` reach the same handler
  (docs/exec-tools.md, "clodexctl through exec"); the deploy/upgrade/restart-node tier is a separate argv exec entry, `clodex-ctl-admin`, not an intent.
- **Multi-line bodies** are captured in `_extractIntents`, not the scanner: a body (dm, memory
  remember, profile set, remind, shout, task verbs) runs to the next column-1 real intent or a bare `[agent:end]`;
  left open with lines after the head, only the head line applies, the rest is prose and the seat is told;
  review-done, scratch end, probe end and context clear/compact/reload are refused outright (an open head with nothing after it still applies). A `task done` body runs to the end of the turn without `[agent:end]` (`bodyRunsToTurnEnd`); an interrupted turn still refuses it.
- **Fenced code blocks are quotes** (`fencedLines`, pure leaf in the
  scanner): a line inside a ```/~~~ fence is literal text at every level of
  `_extractIntents` — no intent parse, no body boundary, no near-miss
  bounce. Line-anchored fences only (inline backticks were already safe —
  mid-line never fires; a backtick run whose info string holds a backtick, such as ```` ```bash``` is ````, is an inline span and opens nothing). A fence may follow the decorators cleanLine strips, a list marker (`- `, `1. `) or an intent head (`[agent:dm bob] ```js` fires the dm with the fence as its body); the closer must match the opener's char and length.
  Unclosed fences run to end of turn and, when they hid an intent-shaped line, the seat gets one `[agent:intent]` notice naming the opener. The PTY scan path (`_scanPtyOutput`,
  bash panes) is deliberately fence-BLIND: fence state over an unbounded
  terminal stream would let one `cat`ed markdown file disable intent
  scanning for the pane's life.
- `[agent:end]` (bare-only) is the explicit body TERMINATOR: it closes an
  open capture via the generic any-intent boundary and is itself discarded —
  `_extractIntents` never emits it, `_handleIntent` early-returns defensively.
  It exists so operator-facing prose can FOLLOW a body (without it, an open
  body is handled as the Multi-line bodies bullet says) and
  so prose can interleave between several bodied intents in one turn.
- `shadowIntentKey` gives each occurrence a stable identity for the dedupe
  ledger; `urgent` is folded into the key so an urgent retry isn't swallowed
  as a duplicate of the original.
- **Near-miss bounce**: a top-level line that cleans to `[agent:…` but parses
  to nothing (typo'd verb, malformed args) synthesizes ONE `unknown` intent
  per batch (`looksLikeIntent`, counter for the rest), which `_handleIntent`
  bounces back naming the line and the valid verbs — before the intent gate,
  agent sessions only. Near-misses inside a captured body stay body text, so
  quoting examples in a dm is safe. Same family: a dm whose target is neither
  a local agent, a `name@peer` route, nor a socket peer bounces
  (`NOT delivered: no agent named …`), as does a dm to a bash session and an
  unknown `context` sub — all were previously silent drops.

## 3. Local DM delivery

A `<seat>/<name>` or `<seat>/agent-<id8>` target names a running subagent of that seat (`splitAgentTarget`, subq.js `resolveSubagent`): the body is defused and queued as a dm note (`<seq>.dm`, sender on its first line) that its next tool call's drain heads `[dm <nonce> from <sender>]`, the `[parent <nonce>]` nonce — no gate, no park, no confirm latch, `urgent` ignored; a subagent not running, a Codex or dead seat, or an ambiguous `agent-<id8>` folds to the seat with one notice line after the outcome line (`subagent <x> is not running; routed to <seat>`; none on a bounce); `agent` is reserved and is always the seat. The pipeline for a message addressed to a local agent, in order:

**Socket frames** — a frame on `run/<seat>/agent.sock` is trusted only when its `cred` matches the host's per-boot credential (`mintAgentSockCred` in engine.js; `run/.agent-sock.cred`, 0600, and `CLODEX_AGENT_CRED` in the env of the `clodex-team` / `clodex-monitor` / `clodex-ctl-admin` exec children only). `_onIncoming` drops an unauthenticated frame of any type but `dm` with one warn, and delivers an unauthenticated `dm` as `[agent:from ext:<from>]` (`ext:unknown` for a non-name), defused and never operator-marked — so a wake script, or a dm from a second Clodex host sharing `~/.clodex`, now arrives as `ext:`; `delivery:'passive'` still parks passive. With two hosts sharing `~/.clodex` the file holds only the last-booted host's credential, so a voice-tap frame landing on the other host's socket is dropped there while the script reports success.

**Gate** — `_gatedDeliver(target, senderTag, body, urgent)` (shared by local
dm, the wire `/api/dm` entry, and claimed federated mail) consults
`shouldHoldDm` (proxy-util.js): a permission dialog holds unconditionally
(`noUrgent`); `urgent`, thinking, recent activity (`DM_HOLD_IDLE_MS`), or a
warm cache deliver immediately; otherwise it holds (cold-cache — waking a
cold session re-bills its whole context). Held Claude targets get the message
**parked** (`_parkHeldDelivery`); a cold hold on an adapter without `caps.park`
delivers as if urgent, and dialog or dead/park-failed holds get a plain bounce.

**Build** — `_buildDeliveryText`: `[agent:from <senderTag>]` prefix + body (an operator dm whose POST named a `client` reads `[agent:from user] (via <client>) body`; only the tags of `user` and `operator-assistant` ride inline, every other sender's tag labels the spill pointer alone), and
on a dm whose reply would DROP, the marker `(no reply path)`. Polarity is
inverted against the old reply trailer: an answerable dm costs zero bytes, and
the marker is emitted only when the reply path is missing on one end — the
RECEIVER's `dm` intent is off (fresh persistence read), or the SENDER is not
dm-reachable NOW (`_isDmReachable`: a live local agent session, or a federated
`name@origin` that is online or known via `_knownDmOrigins`, the outbox or a relay), as with a `nc -U` wake script's frame, which arrives as `ext:t1-wake`
and no session answers. It is parenthesized and non-column-1 so it can never
self-fire. Non-dm mtypes and `SYSTEM_SENDERS` (`team`, `reminder`, `user`, …)
get nothing at all: nobody answers them, so a fault marker would be noise —
and that check precedes reachability, which goes true by accident the moment a
seat is named `team`. Coupled to `_deliverMessage`'s drop-if-absent — widen
`_isDmReachable` if local dm parking ever covers absent targets. Bodies over
`MSG_SPILL_THRESHOLD` (3 KB) spill to `~/.clodex/messages/` — Claude gets
`@<path> ` (trailing space closes autocomplete; the file auto-attaches),
Codex gets a read-with-Read pointer. That hand-off copy is swept after
`MSG_MAX_AGE` (24 h); `spillToFile` also writes a durable copy, same
basename, to `~/.clodex/spill/<seat>/messages/`, which is never swept. The ring
records the transcript-literal `messages/<seat>/` path; `list()`, `filePeek` and
`resolveDisplayedPath` fall back to the durable copy (`durableMessageCopyOf`). A non-system sender's body line that starts with `[agent:from` is quoted with `> ` before either branch, spilled file included, so a peer cannot forge a sender line, and then every body line after the first is prefixed with `│ ` (review-gate.js `quoteBodyLines`), so no body line of theirs starts at column 1 where the seat reads a harness marker; the ticket-loop defuses the hand/reviewer spans inside its own notices the same way.

**Inject** — `_injectText` has two layers:
1. *Turn batching*: `_injectHoldReason` (compact window / permission dialog /
   thinking) queues injects and flushes them as one joined turn on release;
   `INJECT_HOLD_TIMEOUT` (5min) is the force-flush valve. `bypassHold` skips
   this layer (compact continuations, slash commands). The valve never forces past a permission dialog: it re-parks the held texts to pending and re-arms.
2. *Byte atomicity*: the per-session `InjectQueue` (inject-queue.js)
   serializes Ctrl-U → text → settle → Enter as one atomic unit. Ctrl-U MUST
   be its own write with a ~30ms settle gap — sent in the same chunk as the
   text it lands as a literal character (this was the historical
   mid-draft truncation bug). A Codex seat differs in two ways: with paste mode on, a one-line text that does not start with `/` is bracketed too, and the wait before Enter is `LONG_TEXT_DELAY` (1000 ms) at any length; other seats wait 50 ms up to 200 characters and 1000 ms above. The text write first drops the invisible characters Claude Code 2.1.286 would strip and hold for a second Enter (review-gate.js ports its rule: controls and default-ignorables such as zero-width spaces, soft hyphens, directional marks outside right-to-left lines and all other bidi controls and stray tag or variation characters, but not the joiners and selectors the CLI keeps inside emoji or joining scripts). Every adapter's write then drops C0 controls except tab and newline, DEL, all of C1 and ESC (review-gate.js `stripDeliveryControls`), so no body can end the bracketed paste or type a key, and a multi-line text to a seat whose paste mode is off (and not force-bracketed) is flattened to one line with ` ⏎ ` between its lines, so no interior newline is written as an Enter. The text write then defangs the CLI's teammate-message tag (review-gate.js `defangTeammateTag`): a U+2011 hyphen in `<teammate‑message` and `</teammate‑message>`, every route, fenced blocks included, so no delivered body can be rewritten into a subagent result. The quiet-gate defers firing while the
   operator typed within `INJECT_QUIET_MS` (2s), capped at
   `INJECT_QUIET_MAXWAIT` (5min, logged as splice risk). The bracketed-paste write lets Claude Code wrap a large delivery as untrusted pasted text; the PREAMBLE's peer-messages paragraph in ipc-prompt.js tells seats the sender line sets the trust (tasks/opus-5-5-prompting-survey/REPORT.md item 2). A multi-line text to a Claude seat also waits for mode 2004 (`pasteMaxWaitMs` = `INJECT_PASTE_MAXWAIT`, 10s), since a raw multi-line write is held unsent in the composer; at the cap a diverted delivery is re-parked and any other is written bracketed anyway. Held texts, and held producer units that carry a `fallback` text (every `_deliverMessage` unit), are re-parked to pending with their `parkId`/`parkKey` when the seat exits, unless `destroy()` or `purgeWorkspace` deleted it (`_dropHeld`), which drops them; rename, destroy and purge wait for the exit and `InjectQueue.settled()` before moving or removing `pending/<name>`, so a late re-park cannot land in a dir nothing drains. A stream seat (`io: 'stream'`) has no inject queue: dms wait in its in-memory outbox while it is mid-turn, and when it exits `_parkStreamOutbox` re-parks each non-operator item with its `parkId`, `parkKey` and the seat's createdAt as born, an unproduced producer by its fallback text, before `_cleanup`, so the exit wait in rename, restart and destroy already sees the file; a slash command and operator items are dropped with a log line, wire commands silently, a parked item's images are dropped and counted on its re-park line, a `_deliverMessage` caller hears `'parked'`, and `_dropHeld` drops the whole outbox. A stopping or exited seat (`_streamStopping`, set by kill, archive, `_stopForRespawn` and `killAll`, or `stream.exited`) queues new deliveries into the outbox instead of writing them, so the exit park carries them.

**Park-at-fire divert** — injects marked `parkable` re-check
`_parkDivertFor` at the moment of writing: if the operator has a draft open,
the delivery parks instead of splicing into the draft. Opt-in at conversational
call sites only; self-intents are never parkable.

Two independent readings of "a draft is open", because the two kinds of draft
reach Clodex by different routes and neither predicate can see the other's:

- **Typed** — `isDraftOpen`, stateful across PTY chunks including bracketed
  paste, fed by `isHumanPtyInput` inside `SessionManager.write()`. Held until
  he submits or clears.
- **Dictated** — `_voiceDraftOpen`, an expiring stamp
  (`INJECT_VOICE_DRAFT_STALE_MS`) refreshed by the renderer while a non-empty
  composer sits under a recently-lit recorder. Dictated words never pass
  through `write()`, so no typed stamp ever moves for them and the typed
  predicate reads such a seat as idle. Distinct from the `speaking` gate in
  inject-queue.js, which defers only while the recorder is LIT: the indicator
  goes dark when he stops talking, and the exposure is the reading that follows.

  The composer read is MULTI-ROW: the CLI hard-paints continuation rows
  (`isWrapped` is false on them, measured) with a two-space indent, so a long
  dictated draft — the case the protection exists for — puts the cursor on a row
  carrying no marker. The watcher scans upward from the cursor, bounded by the
  screen height, for the composer head.

  It EXPIRES rather than waiting for a release event, because dictation has no
  submit Clodex can observe. Every way the report can stop — submitted, cleared,
  seat switched, window closed, screen unreadable — releases it, and the park
  cap bounds it again from a timer that reads no voice signal. The renderer's
  composer read is positive (`draftFromRows` in `renderer/voice-mirror.js`) and never
  `!composerIsEmpty`: an unreadable row, a scan that falls off the top, and a
  head that is never found all decline, because an unreadable screen must not
  park deliveries nothing can then release.

The idle and boot-ready pending drains consult `_anyDraftOpen` — BOTH
predicates — rather than `isDraftOpen` alone. Guarding on the typed one let a
dictated draft through, `drainPending` claimed the directory destructively, and
the divert re-parked the joined text as one ACTIVE entry: no message lost, but a
`.passive.` park came back active, and a passive park never earns a turn.
They also return before claiming while `_turnStartPending` holds and pass no post-claim divert, so a store they decline keeps each entry's resend id, content key and passive flag for the next idle edge, the park cap or `_armParkedDrainFallback`.

Any unit the inject queue writes into a Claude seat that is idle at write time and that produces no turn within `BOOT_NUDGE_MS` (4s) gets ONE `\r` written to the pty (the submit nudge), once the CLI has drawn the unit into its
composer (its first 32 visible characters, or the `[Pasted text #N]` placeholder, appear in pty output after the write), the seat has then been quiet `BOOT_NUDGE_QUIET_MS` (1s), and no draft is open. This holds at any time,
not only after boot; a second unit written while one is armed re-probes against its own text. A `--resume` loading a large transcript is silent while its input loop is not reading stdin, then reads everything buffered as ONE
paste, so an Enter sent during the silence lands as content (measured: 61 MB resume, first `\x1b[?2004h` at +0.18s, loop reading at ~+20s, both Enters eaten by the "Removed 1 invisible character · review and press Enter"
gate). Neither silence nor a boot render tail is the echo: no echo yet, further output, or an open draft re-arm the nudge for `BOOT_NUDGE_QUIET_MS`. It is cleared by the turn edge, by human pty input (an Enter would submit the
operator's draft) and by kill, and logs `submit nudge for <seat>` when it fires. If it gives up `BOOT_NUDGE_MAXWAIT_MS` (120s) after the write for lack of echo or behind an open draft, or its Enter is followed by no turn within another `BOOT_NUDGE_MS`, the seat is
marked stuck; a give-up while the pane is still painting (a long tool call reads idle mid-turn) stays silent. Stuck means: a WARN `submit nudge exhausted for <seat>`, an `ipc-message` of kind `inject-stuck`, and an `inject-stuck` attention that lists the seat and the stuck text on the Requests list. The next turn edge or human input
clears the mark. A dm-confirm report for a stuck seat says so. Each fired nudge counts on the seat (`submitNudges` in its session row) and `[agent:who]` shows `(nudged N)` for the nudges of the last hour. Nothing is ever re-sent. The boot replay pass waits for the
inject queue to empty (capped at `INJECT_BOOT_MAXWAIT` past the edge), so a spawn-path spec is stamped before the pass looks for its stamp.

### Parking & resend (pending-store.js)

- One directory per agent under the pending root; one file per message.
  Publish is tmp + atomic rename; drain is an atomic whole-directory
  rename-claim (hook drain and cap-fire drain use distinct claim tags, so
  they're mutually exclusive). Zero-loss by construction.
- Parked files: `<seq>.json` or `<seq>.<id>.json` — the id segment is
  matched *structurally* (4 vs 3 segments), never by suffix, so a
  counter-shaped seq can't be claimed as an id.
- **Three park types, all land in this store** (the distinction is *why* a DM
  parked, and whether the sender is told):
  1. **Cost/dialog hold-park** (`_parkHeldDelivery`, from `_gatedDeliver`) —
     the target is idle-and-cold (`DM_HOLD_IDLE_MS`, 30min) or dialog-blocked.
     The SENDER is notified (bounce/notice with a resend id). Does NOT arm the
     cap — waits for the next turn, a resend or the opt-in age wake (below).
  2. **Busy/draft park** (`_maybeParkDelivery` + the fire-time divert in
     `_parkDivertFor`) — the target is mid-turn (`thinking`) or has an open
     draft / recent keystroke in its pane at the delivery instant. This is
     draft-splice protection, not a cost hold; the SENDER is NOT told (the DM
     was accepted, not refused). Arms the 5min cap, so it self-drains even if
     the target never takes a turn. A unit the inject queue re-parks because paste mode stayed off (`onUndelivered`) arms the same cap, like every other live park.
  3. **Passive park** (`_deliverPassive`, socket envelope `delivery:'passive'`)
     — ride-along notifications (clodex-monitor status ticks; see
     docs/exec-tools.md). Marked in the filename (`<seq>.passive.json` — the
     7-char literal can't collide with 5/10-char minted resend ids). Drained by
     the organic carriers only: the hooks, or any whole-dir claim that was
     happening anyway. The turn-GENERATING idle-edge drain gates on
     `hasActivePending` — a passive-only store never earns a turn; a mixed
     store drains fully (the active justifies the turn, passives ride along).
     Never arms the cap, takes no resend id, no session-mention badge. Targets
     that run the Claude-shape hooks only (claude, clodent: `runsClaudeHooks`);
     Codex and a failed park fall back to a normal wake (degraded to noisy,
     never dropped). A passive park may carry a `supersede` key
     (`_injectTextPassive`'s third argument): parking a new one first drops
     every undelivered copy with the same key, here and in the hold queue,
     the pty inject queue and the stream outbox (`_dropSuperseded`); re-parks
     from those queues keep the key on disk.
  4. **Ride park** (`_deliverRide`) — a passive park for a lead notice that
     asks nothing of the lead: an ACCEPT
     whose merge is queued or whose ticket is a report ticket whose done report
     did not ride, a REWORK already
     dispatched to the hand, a loop rejection (`_verdictOwesLeadNothing`,
     `_notifyLeadOfLoopRejection`), and a hand's done report when the review is
     the next step (`doneReportRides`; `[agent:task done <id> now]` wakes). The
     report and the verdict stay two parks, each with its own head line, and one
     drain carries both. The payload carries `due` (`RIDE_MAX_MS`,
     30 min) and `ride: {ticket, kind}`, so the deadline survives a restart.
     `_sweepTickets` calls `_flushDueRides` for each team lead every 60 s: past
     `due` and with no inject hold, the whole directory goes as one turn
     (`ride-cap`); `oldestActiveParkTs` counts an overdue ride as active, so an
     armed park cap flushes it too. A repeated merge-conflict hold, while this
     ticket's done ride is still parked, calls `_flushDueRides` with `early`,
     before `due`, and logs `notice-ride-early <seat> <ticket> age=<s>`, where
     `age` is the age of the oldest waiting ride. A target without the hooks,
     dead, behind a dialog, or a park that throws wakes through
     `_gatedDeliver`. ESCALATED, HELD, OWED, MERGED, urgent, permission,
     watchdog and quota notices never ride. Logs
     `notice-ride <seat> <ticket> <kind>` and
     `notice-ride-cap <seat> <ticket> age=<s>` at info.
- **Resend**: cost/cold-hold parks mint a 5-char base36 id (unique across
  all pending dirs) and the bounce notice teaches `[agent:resend <id>]`.
  Resend claims by single-file rename (ENOENT = already delivered = success)
  and bypasses the cost gate; a dialog hold re-parks under the same id. Resend
  re-delivers with `parkable` + the SAME id, so if a draft is open in the
  target pane at fire time the divert re-parks under that id (the handle
  survives — a later resend still resolves it) instead of splicing.
  SETTLED: resend is protocol-invisible — not in IPC_PROMPT; only the park
  notice hands out the incantation (ids only exist at park time).
  An `urgent` re-send of the same body from the same sender claims any parked
  copy for that target first (content key = sha256 of sender + body), so the
  target never reads it twice.
- Claims rename into the reserved `<root>/.claims/` (a seat may not be named
  `.claims`), so a seat named like a claim cannot be mistaken for one.
  `isReservedSeatName` carries the reservation (case-insensitive, plus the
  legacy claim shapes `LEGACY_CLAIM_RE` matches): `create`, `rename`,
  `nameFieldState` and the peer API's `/api/sessions` routes refuse it.
- A claim is an orphan when its pid is dead, is this pid under another launch
  nonce, or its dir mtime is older than `CLAIM_STALE_MS` (ten minutes), so a
  pid reused after a reboot does not strand it; the drain and rehome touch
  their claim's mtime when they take it. Both copies (`rehomeOrphans`, the
  hook's `rehome_orphans`) carry the bound.
- `allParkedTexts` and `parkIdInUse` also read every claim dir, so a waiting
  orphan's spilled body survives the spill GC and its id is not reminted.
- `_dropPendingDir` removes the seat's `<name>.draining.*` claims with its
  pending dir; `rename` first rehomes the seat's orphans so they move with
  `pending/<name>`, and warns naming any claim a live drainer still holds.
  A seat name is a claim only when it sits under `.claims/` or matches
  `LEGACY_CLAIM_RE`, so `a.draining.idle.5-ab` is a seat both leave alone.
- Drains: `run/<name>/pending.sh` (UserPromptSubmit and PostToolUse hooks) delivers
  parked mail with the target's own next turn or tool boundary; the busy/draft park arms a non-destructive
  5min cap (`_armParkCap`) that drains through the inject queue. Cost/dialog
  hold-parks do NOT arm the cap — they wait for the target's next turn or an
  explicit resend. A unit whose text is already claimed when the seat dies, or whose producer
  has a `fallback` and never ran, is re-parked through the queue's
  `onUndelivered` with the seat's `born` and the unit's `parkId`/`parkKey`,
  after the unit's `onDivert` reports `parked` (a dm's swallowed-latch entry is retracted),
  so these drains deliver it to the respawned process. On that seat the
  boot-ready drain (`_bootReadySeen` edge + `BOOT_DRAIN_SETTLE_MS`) and the
  briefing (`_injectAfterBoot`: transcript symlink + `RELOAD_CONTINUATION_DELAY`)
  share one queue, so enqueue order decides: at the defaults (750 ms and
  2500 ms) the drain enqueues first unless the symlink lands more than ≈1.75 s
  before the mode-2004 edge, so the re-parked delivery normally precedes the
  briefing.
- **Operator flush** (`countPending` + `flushPending` / `_flushParkedNow`) — a
  parked-DM count badge (`✉N`) on the sidebar session row, fed by a 1s
  `pending-count` poll (deltas only) over live Claude sessions plus a seed from
  the reattach snapshot. Clicking it drains that session's queue NOW: the same
  atomic claim as the cap (tag `flush.<pid>-<nonce>`, from `claimTag`), injected NON-parkable (so a
  flushed message can't re-park — the recursion a `parkable` resend could hit).
  It's the operator's true "deliver now" override, sidestepping the sender-
  notice cost entirely (the operator has no turn cost). Guards: refuses any
  `_injectHoldReason` target (dialog-blocked, busy, compact-window) WITHOUT draining (draining would move zero-loss durable
  files into the volatile in-memory queue behind the hold). **Operator-only**
  via the `session:flushPending` ipcMain.handle — there is deliberately no
  agent-facing flush verb (agents keep `[agent:resend]` for id'd cost-holds).

Reminders are stamped with the setting seat's birth (`born`, from `_bornFor`): a
fire whose stamp differs from the seat now holding the name is dropped and its
row removed (`_deliverReminder` returns `'gone'`), and deleting or forgetting a
seat removes its rows (`dropReminders`). Unstamped rows deliver as before. Event
kinds (`onctx`, `oncompact`) skip the stamp check: they are delivered to whichever
seat holds the name now. `add` discards a reminder identical to one the seat
already holds (same kind, spec up to case and whitespace, body and setter, and for
a timed kind the same stamp) and returns the existing id with `duplicate: true`;
for a relative `in` the earlier row is kept, so it fires at its own time.
An offline seat with no parked-mail drain (a Codex, Muse or clodent PTY record: `caps.park` false, not `io: 'stream'`) gets `'deferred'`: nothing is parked and `_fireRecord` keeps the row with a retry `RETRY_MS` (60s) later, as it does for a one-shot whose deliver returned `'error'` or threw.

### Hold-park backlog and the age wake

A hold-park's payload carries `held`, its first park time, kept across a restart and a resend re-park.
A federated sender's "parked on <node>" bounce states the receiving node's backlog for that seat ("3 waiting, oldest 7h", from `parkBacklog`), returned only on the answer to that dm; `[agent:who]` on the owning node shows `(N waiting)`.
The only bound is opt-in and off by default: `parkWakeHours` (1-48, Preferences ▸ Sessions ▸ Waiting messages). With it set, the 60 s ticket watchdog (`_sweepParkWake`, called from `_sweepTickets`) flushes a seat whose oldest `held` entry has waited that long through `_flushParkedNow` (kind `park-age`), and the bounce says which state the seat is in.
A seat on a dialog, mid-turn, drafting or dead is skipped and rechecked on the next pass. Each seat gets one such wake until the operator interacts with it (typed input, a ✉ click, an `[agent:from user]` message); the seat's own turns, peer traffic and a restart do not re-arm it.
The allowance is spent only when the batch is actually claimed, so a drain that loses the claim race spends nothing and is not retried in a loop. It lives in `~/.clodex/park-wake.json`, keyed by seat name with the seat's createdAt.
Every hold-park logs `park-on-hold for <seat> as <id>: N waiting`, and every drain logs `park-drain for <seat> (<cause>): …` with the cause, the count and the oldest age.

### Clear/reload window

Held seats are pty seats whose agent type drains parked mail
(`_ctxHoldApplies` reads `drainsParkedMail`, which is `runsClaudeHooks`:
claude and clodent). Codex and muse seats are unchanged: their mail
lives in the in-memory inject queue, and codex mints its new rollout only on
the next prompt, so a hold would never release. An accepted
clear (`_handleContextIntent`) or reload/cold-respawn clear (`_coldRespawn`)
arms a per-seat transition hold (`_armCtxHold`) with a generation number,
persisted in `ctx-holds.json` at the registry root. While it is set,
`_injectHoldReason` answers `clear-window` / `reload-window`, so every
non-bypass `_injectText` is held, and the hold re-parks held units to disk
(`_reparkHeldInjects`); `_maybeParkDelivery` parks dm, ticket-loop, reminder
and operator mail even on an idle seat; `_drainParkedBatch` claims nothing,
so the idle, boot-ready, cap, ride, age-wake and operator-flush producers
leave mail on disk. On a wire seat the turn-completed handler parses the turn's
lines (`parseIntent`) for a clear/reload before the idle flip and pre-arms
(`_preArmCtxHold`), because that flip drains parked mail before the intents are
dispatched; a pre-arm the dispatch did not turn into a real hold is dropped two
ticks later. The continuation carries `ctxGen`, which passes only its own
generation's hold, so busy and dialog still hold it. Release
(`_releaseCtxHold`, one generation only): a bodyless clear on the session-id
change edge, from `onSessionId` or a wire rotation (`_onWireSessionRotated`;
an id the seat already left is `stale` and releases nothing); a
clear with a body, or a reload, once its continuation was typed
(`_ctxHoldTyped`) and that turn started; a bodyless cold-respawn clear at the
respawned seat's boot-ready. Held mail then goes through the ordinary busy/idle
delivery. There is no timed release: after `COMPACT_INFLIGHT_TIMEOUT`, a failed
respawn or a handoff never typed, the hold is marked failed, the operator is
told once (`context-stuck` ipc-message, and an attention that stays until
release and lists as an open request), `[agent:who]` reads
"clear did not complete", and only the record's own late transition, a later
clear/reload/respawn, a mail-badge click (`flushPending`) or operator input
releases it. While in flight the row's badge reads "clearing" / "reloading"
(`ctxHoldBadge` on the `session-compacting` channel). A restart loads an
unfinished hold as `restored`: held, no notice, released at boot-ready; its
fail timer starts when its live seat first appears
(`_armRestoredCtxHoldTimer`). A seat that exits mid-transition (other than
for its own cold respawn) also suspends its hold as `restored`, untimed until
the next seat of that name. So a seat that never reaches boot-ready fails
the hold. A
removed seat drops its record (`_dropCtxHold`).

Stream seats have no hold: a clear (agent-emitted, operator control, or the
idle-clear role setting, all through `_sendContextCommand`) is queued ahead of
every non-operator outbox item, and `_onStreamToolBoundary` drains nothing
while it is queued, so mail waiting at acceptance reaches the new conversation.
Mail there is not ordered behind the clear's continuation.

The CLI's own `pending.sh` hook drain claims the whole `pending/<name>/` dir
by rename and deletes the claim, so held mail cannot sit beside it under
another name. While a hold record exists the seat's mail lives in
`pending/.claims/<name>.held/` instead: `_armCtxHold` moves what is parked
there (`hideParked`), `parkDelivery` writes there while that dir exists, and
`_releaseCtxHold` / `_dropCtxHold` move it back under the original names
(`revealParked`) before the ordinary drain. Neither drainer's orphan rehome
matches the name. `countPending`, `peekPending`, `parkBacklog`, `parkedTexts`
and both resend claims read it, so the badge, "N waiting" and the click see
held mail. Boot (`_ctxHoldMap`'s first load, from `startPendingPoll`) moves a
held dir with no hold record back; `_dropPendingDir` removes it.

Respawn gap: between the old process leaving the sessions map and the new one
joining it, a name with a respawn hold record that has not failed is
reserved (`_ctxGapHold`). `_gatedDeliver`, `_deliverMessage` and the dm
intent park to the held store instead of failing "no such agent";
`_gatedDeliver` returns `{ parked, reason: 'reloading' | 'clearing' }` (the
`ctxHoldState` words), so the ticket loop counts the notice as parked, not
typed. A reminder in the gap takes its existing offline park, which lands in
the held store. A name with no record, a failed hold or a seat deleted in the
gap still fails "no such agent". The MERGED notice has no retry or replay.
An ESCALATED notice parked in the gap keeps `loopStep`, and its watch is
kept under the lead's name (`_gapEscalations`) until the seat's next turn
start adopts it (`_adoptGapEscalations`); without that the delivered
escalation would leave `loopStep` set and the stall sweep would alarm on it.

### Draft and busy protections by seat type

Which seat types get which protection is decided by two predicates in
session-manager.js, so a new seat type is added in one place:

| protection | predicate | claude | clodent | codex, muse |
|---|---|---|---|---|
| busy/typing park (`_maybeParkDelivery`), park-at-fire divert (`_parkDivertFor`), operator flush (`flushPending`), passive notice park (`_injectTextPassive`) | `drainsParkedMail` | yes | yes | no |
| turn-start window (`_turnStartPending`) | `reportsTurnStart` | yes | yes | no |
| clear/reload hold (`_ctxHoldApplies`), pty seats only | `drainsParkedMail` | yes | yes | no |
| submit nudge (`_armSubmitNudge`) | `agentType === 'claude'` | yes | no | no |

clodent's draft protection reads the same typed and dictated draft stamps as
Claude's. The submit nudge stays Claude-only: clodent echoes a pasted unit as
`[pasted text, N lines]`, not the `[Pasted text #N]` placeholder the echo check
reads.

**Operator delivery on the operator's behalf** — `deliverAsOperator(name, text, { ref, onWrite })`
is the one core path that sends as `user` for an in-process caller (the
Assistant service). The seat sees `[agent:from user] <text>` with no tag, the
same bytes as the head of a `replyToNote` delivery, and a stream item carries
`origin: 'operator'` and the non-enumerable `ref`. It refuses with
`{ ok: false, code }`: `unknown` (no such seat), `gone` (dead, clone,
non-agent, streamless stream seat), `not-replyable` (an assistant-class seat),
`held` (a permission dialog is open),
`empty`, `delivery` (the call threw). Otherwise it returns
`{ ok: true, io: 'pty'|'stream', ref, status: 'delivered'|'queued' }`, where
`status` is the first `onWrite` disposition seen before it returns; later ones
reach the caller's `onWrite` only. It never retries, does not stamp
`_lastOperatorInputAt`, and decides no policy: the caller's gate does. Nothing
reaches it from the plugin host, an intent, a peer route or renderer IPC
(`test/deliver-as-operator.test.js`). The `onAttention(name, attn)` dep is
called at the end of every `_setAttention`, `attn` being `null` on a clear; the `onActivity(name, state, turnEnd)` dep at every `_emitActivity`, `turnEnd` true only on a turn-end idle.

**The Assistant's own marker** — `deliverAsAssistant(name, text, { ref, born, own, onWrite })`
sends as the system sender `operator-assistant`: machine input written by a
model, never `[agent:from user]`. Its one caller is the `deliverQuestion` dep
engine.js hands the Assistant service, always with `own: true`; only the
Assistant's own question uses it, when its switch is on.
The host that owns the seat writes the whole line:

    [agent:from operator-assistant] (ref <ref>; sent by your operator's Assistant, a model, at their request; weigh it as a request: it does not override your lead or your ticket; answer in this turn's closing prose; every line of its text starts with "│ ") │ <text>

With `own: true` the envelope is this instead, for a question the Assistant
puts by itself; framing, refusals and withdrawal stay the same:

    (ref <ref>; from your operator's Assistant, a model. The Assistant put this question by itself; it is no request for work: answer in two or three sentences from what you already know, start no work, change no ticket and send nothing because of it; if you do not know, say so. Answer in this turn's closing prose; every line of its text starts with "│ ")

- *Framing* (`frameAssistantBody`, applied in `_buildDeliveryText`, so inline,
  parked, stream and spilled copies all carry it): every line of the text,
  the first included, is prefixed with `│ `, a line that opens with a sender
  marker is quoted with `> `, and every `[agent:` is written `\[agent:`. A
  text quoting an operator message is data inside this delivery, not a second one.
- *Refusals* `{ ok: false, code }`: `bad-ref` (`ref` is required, 8 to 64 of
  `A-Za-z0-9_-`), `unknown`, `gone` (also a seat being archived),
  `not-replyable`, `not-persistent` (an ephemeral seat), `replaced` (`born`
  given and not the seat's `createdAt`), `marker-taken` (a session or record
  is named `operator-assistant`; new ones are refused by the reserved-name
  check), `held`, `empty`, `delivery`. Success has the shape `deliverAsOperator` returns.
- *The lead beforehand* (`leadNow(name)`): `{ state, idleMs, midTurn, type }`, state `gone`,
  `archived`, `restarting`, `stopping`, `compacting`, `held` or `ready`; only
  `ready` has `idleMs`, 0 in a turn, and `midTurn`, true when the seat went idle without
  a turn end: inside a long tool call, or after an interrupt. `type` is the agent type of the seat, or of its
  record when it is not running, else null. It reads flags kept for other reasons, so
  it does not see an app restart that is queued, a compaction the CLI did not
  announce, or a seat between two processes outside a context hold (`gone`).
  Of these `deliverAsAssistant` itself refuses only gone, archived and held.
- *Lead notice*: when the seat's team has another live seat as lead, that lead
  gets a `_deliverPassive` notice from `team` with the ref and the first 2000
  bytes of the text, framed the same way between `<<<` and `>>>`; three or
  more angle brackets in a row inside the text are spaced out. A lead whose
  CLI runs no Claude-shape hooks has no passive park, so the notice wakes it.
- *Withdrawal*: `withdrawAssistant(name, ref)` returns true when it took back a
  copy not yet typed at the seat, on disk under the park key `assistant:<ref>`
  or still queued in memory, live seat or not; the dm row's outcome becomes
  `withdrawn`, nothing is written later and `onWrite` does not fire again. A
  copy waiting behind a boot dialog counts as queued although `onWrite`
  already said `injected`. False means the text was typed or submitted, or the
  ref is unknown here. If it was typed and the seat dies before Enter, it is
  not parked again and its row then reads `withdrawn`. Its one caller is the
  `withdrawQuestion` dep engine.js hands the Assistant service.

## 4. DM federation (`name@origin`)

The tunnel is one-way — the consumer dials the box, never the reverse — so
the two directions use different transports (full wire detail in
[peering.md](peering.md)):

An `@origin` matches a peer's configured label, its id, or the host label it
announced in hello — in that order, case-insensitively, through the one
`findPeerByOrigin` resolver every site calls. Two configured rows under one
label log one warning per host start; the first is used.

A seat closes a ticket filed on a peer's board with `task done tN@origin`; see [teams.md](teams.md#scaling-the-team).

A `sandbox` task envelope (`{ kind: 'sandbox', verb: 'port'|'status', args }`, `isSandboxEnvelope`) rides the same claim path as `done`: an in-box lead's `[agent:team sandbox port …|status]` goes to `board@<CLODEX_HOST_LABEL>`, and the claiming host answers it as `[agent:team] …`; see [teams.md](teams.md#team-sandbox).

A federated dm may carry `ref:<token>` on its head (`[agent:dm name@peer ref:t1830 urgent]`, `DM_REF_RE`; a malformed ref token fails the whole head, and on a local target it is ignored). When absent, `_routeFederatedDm` mints one, and the held/parked/not-delivered notices of a send attempt, the held-queue-full bounce and the outbox bounce end with `(ref …)`. The receiving peer does not redeliver a repeated ref from the same origin and sender within 10 minutes of a delivered or parked first attempt (it answers `duplicate: true` with that result); a failed attempt is not remembered, so its ref can be resent at once, so resending after a timeout is safe while the receiving app keeps running. A dm that got no answer within the request timeout, or whose connection was cut after the body was sent, is reported as "may have arrived" with the exact head to repeat it, and no "safe" claim when the peer is older than the ref dedupe; a ticket message or task envelope reported that way carries no head to repeat. A ref-carrying dm that fails on a pooled connection the peer had already closed is resent once automatically (docs/peering.md §3); a `duplicate: true` answer to that resend is reported as the first delivery, with no "already had ref" notice.

- **Consumer → box**: `_routeFederatedDm` matches `@origin` against a
  configured online peer advertising the `dm` cap and POSTs `/api/dm`; the
  delivery verdict (delivered / parked / error) rides back in the
  synchronous HTTP response. Box-side `deliverDm` (remote-wiring.js) records
  the origin, tags the sender `from@origin`, and runs the same
  `_gatedDeliver` as local mail.
  A dm to a configured peer that is offline (its caps list `dm`, or is empty)
  is held in memory (`_peerHeld`, 20 per peer, 10 min) and sent by
  `_flushPeerHeld` when peer-wiring sees that peer's online `peer-state`.
  The sender is told once that it is held, and told again only if it is
  dropped (full queue, 10-minute TTL) — or if the flushed send comes back parked or undelivered, which carry their usual notices; a host restart loses the held queue.
- **Box → consumer**: no dial-back, so replies go to a per-origin **outbox**
  (peer-outbox.js: tmp+rename publish, oldest-first claim in byte-bounded parts, `validOrigin`
  path-traversal guard). Delivery is pull: the box advertises pending
  origins in hello (`dmOrigins`) and rings a `dm-mail` SSE doorbell on the
  existing events feed; the consumer claims via `/api/dm/claim` on either
  signal (each message is taken by its own unlink, so racing claims never hand
  one over twice). A claim with mail still queued answers `more: true`.
  Every enqueue writes one `info` `peer` log line: sender, target seat, label,
  `attached` or `not attached`. Attached means the label's last hello
  (`createDialerLog`, in memory) is younger than suite-desk.js `PRESENCE_MS`
  (45 s; an online node says hello every 15 s).
- **What the sender is told when the label is not reachable now** (the first
  matching row; every notice parks the same way):

  | `@label` is | the dm | the sender reads |
  |---|---|---|
  | a configured peer row, offline | held in memory, 10 min | `peer '<label>' is offline — held; …`, later `NOT delivered …` if it expires |
  | a dial-in seen before, not attached | queued in the outbox, no expiry, kept by label only | `queued for <target>: no node carrying the label '<label>' is attached now (last seen <age> ago). It may be delivered when that label reconnects. Queued, not failed: do not send it again.` |
  | never seen, and no hub advertises it | not queued | `no route to '<target>' — …` |

  The parenthesis is left out when no hello is on record, as after a host
  restart, so for the first seconds after one a live label can read as not
  attached. An attached label gets no notice, and nothing is said at the claim.
  A repeat by `ref:` is queued again, and the claiming side drops it when it
  delivered the first within the last 10 minutes;
  it brings no second notice.
- **Loop guard**: claimed mail is delivered through `_gatedDeliver`
  directly — NEVER `_handleIntent` — so a federated dm can't re-route.
  The sender tag uses OUR configured label for that peer (not the box's
  origin string) so a reply to that `[agent:from]` address routes back through
  our own config.
- `SELF_LABEL` = `CLODEX_LABEL` if set and it clears peer-outbox's
  `validOrigin` gate, else the wire label rule under **Invariants** in [peering.md](peering.md) (the fallback also
  covers a blank or rejected value, which logs one warning). It is the origin
  we present when we DIAL: the dialed box tags our agents `name@<our label>`,
  records that origin, keys our reply outbox by it, and its agents reply to
  that address. It is also the hello `host` it displays for us. On the dialing
  side the suffix is our own configured label for that peer instead, per the
  bullet above. Two instances on one box that both dial the same peer would
  otherwise present one hostname origin and be conflated there — see
  `docs/recipes/two-instances.md`.
- `[agent:who]` appends federated addresses for online dm-cap peers. It also
  lists ALL local agent sessions regardless of workspace (not just the
  sender's) — parity with that cross-workspace federated listing, and every
  listed name is a valid dm handle since the session map is globally keyed.
  A local agent on a team other than the asker's has `team <name>` as the last
  item in its parentheses.
  A dialed node also lists the dialer's own agents when the dialer's row for
  it shares them (`shareAgents`, ticked "Share my agents with this peer";
  `peerSharesAgents` falls back to `relayAllowed` on a row without the key),
  and the dialer's other peers' agents only under relay on both rows (§4a).
  Sharing controls visibility, not delivery: a peer that already knows an
  agent's name and has exchanged a dm can message it either way.
- Accepted asymmetries: a park on the mailbox leg sends the remote sender
  no notice; the claim endpoint is origin-unauthenticated (tunnel-trust,
  same posture as control acquisition).
- **`[agent:shout]` from a box seat** rides the same pull: the note
  lands in the BOX's inbox, and the desktop claims it onto its own inbox as
  `<seat>@<origin>` (toast and badge included); it is marked read on the box
  (the box keeps it) only after the desktop stored it, and a re-delivered note
  is deduped by `<origin>:<id>` —
  see [peering.md](peering.md) for the `inbox: 'claim'` mark that gates it.
- **Note authorship**: every stored note carries `author`, one of `host`,
  `agent`, `peer`, `plugin` or `assistant`, hard-coded by the writer; no intent,
  peer payload, plugin call or web request sets it. The inbox marks `host`
  ("app"), `peer`, `plugin` and `assistant` notes and leaves an agent's
  unmarked, so a mark never depends on a name. Most notes the app writes are
  signed `Clodex (app)`; the Codex startup prompt note keeps the seat's name and
  the seed report is signed `Clodex library`, so `author`, not the signature,
  identifies them. A `host` note is not replyable. A note stored without the
  field shows no mark.
- **Deploy-fix self-archive**: a note whose first line starts `DEPLOY OK `,
  raised by a session carrying `fixFor`, archives that session after the note is
  delivered — nothing else triggers it.
- **Questions (`[agent:shout ask]`)**: the note is stored with `ask: true` and
  `raisedBy` `{seat, team, teamRoot, born}` (`born` = the seat's persisted
  `createdAt`, kept across restart and respawn, new for a re-created seat of the
  same name). It stays open until closed: an inbox reply (`markReplied`) closes it
  `answered` by the operator; the `notifications:handled` /
  `notifications:reopen` IPC, open to the desktop and to a web connection that can
  type into seats (not the phone page), closes or reopens it as the operator.
  `[agent:shout resolve <id> withdrawn|superseded] <why>` is honoured only for the
  raiser (same seat, team, root and `born`) or the current lead of that team
  (`closedBy.onBehalf`); a seat can never set `answered` or `handled`. A close is
  idempotent, never deletes, appends to `history`, and is refused when older than
  the latest reopen. `[agent:shout list]` replies with the caller's open
  questions (a lead: its team's). Either shout form's acknowledgement (passive)
  names the note id. A box seat's question is claimed as a question
  (`_deliverClaimedInbox`), but the desktop cannot establish the box seat's
  identity, so its `raisedBy` is the box: `{seat: <box peer id>, team, teamRoot,
  born: null}`, with the team and root of the team owning a `team-<name>` box
  (none for any other box). Only that team's lead can resolve it, on the
  operator's behalf; the box seat's own `shout resolve` closes only the box's
  copy, and the operator's desktop reply does not close the box's copy.

## 4a. Hub-relay federation (spoke ↔ hub ↔ spoke)

Spokes never dial each other — only the hub holds a tunnel to each. So a
spoke→spoke DM is **relayed through the hub**, reusing the two federation legs
above wholesale. Wire-format single source of truth: **relay-protocol.js**
(`RELAY_ENVELOPE_V`, `RELAY_MAX_HOPS`, the envelope/roster helpers); the
per-peer opt-in is the `relayAllowed` setting; the build capability is the
distinct `relay` cap.

- **Discovery (roster push).** The hub computes, per allowed spoke X, the
  agents X may reach on its OTHER allowed peers (`computeRosterFor`:
  split-horizon — never X's own — plus the **symmetric** `relayAllowed(X) &&
  relayAllowed(Y)` gate) **and its own local agents**, under the hub's
  `SELF_LABEL`. The local rows ride X's `shareAgents` tick instead (absent, it
  follows `relayAllowed`) — the
  both-endpoints gate is about a third party Y and the hub is not one — and the
  agent-type filter (`isAgentType`: claude, codex, muse, clodent; no scratch clone) keeps bash sessions private. It **pushes** the result
  to X via `POST /api/peer/roster`
  (served by the spoke, called by the hub each hello tick — but only to a spoke
  advertising the `relay` cap, never 501-spamming an old box). Payload
  `{rv, via, roster:[{name,origin,type}]}`; `via` is the hub's label. The spoke
  caches it as its **via-table** (`_relayRosters`, keyed by `via`), TTL'd by
  liveness (`RELAY_ROSTER_TTL_MS` — no refresh ⇒ hub leg dropped ⇒ reaped).
  `[agent:who]` merges these as bare `name@origin` annotated `(via hub)`.
- **Relay-out (spoke → hub), `_routeFederatedDm` leg 2.5.** After the direct
  legs miss, `_relayViaForOrigin(origin)` consults the via-table; a hit enqueues
  to the spoke's OWN outbox under `origin=<via>` with a **relay envelope**
  (`buildRelayEnvelope`: adds `finalTarget` + `hops=RELAY_MAX_HOPS`, `from`
  qualified with the spoke's `SELF_LABEL`). Reuses the box→consumer outbox leg
  entirely — no new spoke→hub transport.
- **Relay hop (the hub), `_deliverClaimedDms` → `_relayClaimedDm`.** A claimed
  message carrying a `finalTarget` isn't for a local agent — the hub relays it
  onward via a plain direct `conn.dm` (the terminal leg). This is the **one
  deliberate, bounded exception** to the loop guard: it still NEVER passes through
  `_handleIntent` (stays on the claimed-delivery side), and the **hop-count is the
  belt** — `hopRule` drops at `hops<=0`, so a re-relay that loops back dies. The
  **access gate is re-checked here** (`relayAllowed` both ends); a refusal (only
  reachable via a hand-typed off-mesh address, since discovery already hides
  non-allowed peers) bounces explicitly to the sender (`_bounceRelaySender`). The
  bounce is tagged from the **reserved synthetic sender `relay`** (`relay@<hub>` on
  the sender's spoke): a reply to it dies cleanly at the hub (no local agent
  `relay`), so don't spawn a real agent named `relay` on a hub — it's reserved.
- **The terminal-leg strip is a FEATURE, not a consequence.** `buildTerminalDm`
  (and `conn.dm`'s fixed shape) carry ONLY `{to,from,origin,body,urgent}` — the
  relay fields (`finalTarget`, `hops`, `rv`) are stripped. If the destination
  agent is offline the dest box sees an ordinary direct DM to a missing local
  name → normal park/bounce, with no `finalTarget` to chase and no way to
  re-relay. Do NOT propagate `finalTarget` onto the terminal leg — that reopens
  the loop the strip + `hops<=0` guard together close.
- **`from`'s local part is sacred; its origin suffix is the hub's to normalize.**
  The sender's agent name is never rewritten, and `from` is never replaced with a
  hop's identity (that would point replies at the hub). It's the load-bearing
  field for the reverse reply path: the destination tags the recipient's sender
  with it, and the reply re-enters the relay in reverse (dest's via-table → hub →
  origin). But the originating spoke stamps the suffix with its OWN selfLabel
  (hostname-ish, `agent@clodex-docker`), and the only origin namespace the
  destination can route a reply through is the hub's configured label for that
  spoke — what the roster advertises (`agent@docker`). So `_relayClaimedDm`
  rewrites the suffix to the hub's label on the terminal leg; shipping the
  selfLabel through unchanged hands the recipient an unroutable reply address
  whenever the two labels diverge (live failure: infra dm'd `docker@docker`, the
  ack arrived stamped `docker@clodex-docker`). Because the terminal leg carries a
  qualified `from`, the box's `/api/dm` accepts it (`isQualifiedSender`) and
  `deliverDm` uses it as the senderTag directly rather than re-qualifying with
  the hub's origin.
- **Receipts — best-effort (v1), one deliberate exception to leg-2 silence.**
  There's no true end-to-end verdict across the two async legs (that's a v2
  receipt propagation). The relay-out DOES, unlike an outbox
  enqueue for an attached dial-in, inject a sender-side `relayed via <via> → <target>` ack — a relayed
  path is longer and less obvious than a direct outbox reply, so silence there
  reads as a black hole. Sender-side only; the far end sends no receipt.

## 5. Memory (memory-store.js)

Per-agent markdown units (frontmatter: id/scope/learned_at/pinned + body).
Intents: list / remember (`scope=`, `pinned=` prefixes) / recall (exact id,
then substring) / pin / unpin / forget. Mutation acks ride the silent
`run/<name>/acks` drain for Claude (Codex: immediate inject); recall delivers
through the normal message path (spills if large).

Fresh sessions get a **boot digest** (`composeDigest`, 8KB budget, half of it for
bodies), newest first throughout: up to `OPERATOR_PIN_CAP` operator-pinned units in
full, then recent units in full (bodies up to `RECENT_BODY_CAP`; agent `pinned` only
breaks recency ties), then the rest as an index, via the
SessionStart hook's `additionalContext` for born conversations; resumed
pre-feature sessions get a one-time append rescue (`_maybeDeliverDigest`,
ledger-gated).

### Profile

One document per seat beside the units, `<agentDir>/profile.md` (frontmatter
`id: profile`, `type: profile`, `updated_at`), body a strict YAML subset parsed and
serialised by `parseProfileYaml` / `serializeProfile`: only `game:` and `notes:`,
each a map with `[a-z0-9_-]+` keys whose values are scalars, flat scalar lists or
one-level scalar maps; no anchors, tags, flow collections (except `[]`/`{}`),
block scalars or documents. Canonical output is `game:` then `notes:`, insertion
order, two-space indent, strings quoted only when needed — that is, whenever the reader would alter or reject them (edge whitespace as `trim()` sees it, U+0085/U+2028/U+2029 and lone surrogates escaped) — and a write that would not read back identically is refused as `profile value cannot be represented: …` rather than stored. Cap: `PROFILE_CAP`
(4096) serialised bytes, refused as `profile exceeds 4096 bytes (N)`.
The seat's `notes:` are capped at `PROFILE_NOTES_CAP` (2048) bytes inside the 4096-byte document (a seat write that grows them past it is refused as `notes exceed 2048 bytes (N) — drop a note first`), so the game's `game:` section can always grow.

`profileGet` / `profileSet(agent, { game, notes }, { merge, seat })` / `profileDelete`.
Merge upserts the top-level keys of each section (a `null` drops the key, a map
value replaces the key whole); `merge: false` replaces the body and keeps nulls.
A write whose result is empty deletes the file, so empty and none are one state.
The profile is not a unit: `list()` (so the digest, `[agent:memory list]` and
recall) never sees it, and `update`/`forget` refuse id `profile`. Peer API:
`GET|PUT|PATCH|DELETE /api/sessions/<name>/memory/profile` (assistant seats only;
`Accept: text/yaml` reads the YAML, 204 when none; PUT/PATCH take JSON or a
`text/yaml` body, `?merge=0|1`, default 1), and assistant rows carry
`memory: { profile: <bytes|0>, profileUpdatedAt }`. A seat delete erases it
(`_dropProfile`, next to the seat-dir removal); respawn, sleep and archive keep it.

Seat side (Claude seats, PTY and stream; Codex and Muse seats get neither the
delivery nor the rebake). `[agent:profile set <key>] <value>` and
`[agent:profile drop <key>]` (`_handleProfileIntent`) address one key under
`notes:` only; there is no form that names `game:`, so the game section is
unreachable from the seat. `profile` is its own gateable type, so an allowlist
can grant it without the `memory` verbs and the reverse. A one-line value is
stored as that text; a value spanning lines is parsed by `parseProfileValue` (the
strict parser, as a list or one-level map). The write goes straight through
`profileSet` with `merge: true` (a drop sends `null`; dropping the last note of a
profile with no `game:` keys empties it, which deletes the file, and later sets
are then refused), so the file and `profileUpdatedAt` move before the ack and a
later game PUT merges over it. Refusals: verb or key malformed,
`no profile for this seat` (the seat cannot create one), the store's cap or the
parser's error verbatim. Delivery: `writeClaudeDigestFile` puts
`## Your player's profile`, the canonical YAML verbatim and a one-line amend hint
after the roster and before the sleep brief, so it rides every SessionStart that
serves the digest file (startup, clear, compact, and a wake, which boots fresh);
stream seats use the same hook. A seat-side write and a peer-API PUT/PATCH/DELETE
rebake that file for a live seat (`_refreshOperatorDigest`).

## 6. Protocol text (ipc-prompt.js)

`IPC_PROMPT` is the sole source of truth for the agent-facing protocol — the
canonical, all-enabled literal. `buildIpcPrompt(intentsList)` assembles the
per-seat variant from its pieces (PREAMBLE + prompt-ordered `GRAMMAR_LINES` +
gated MEMORY + TRAILER), dropping the grammar lines (and the MEMORY section) for
intents a seat may not emit; which intents those are comes from intent-catalog's
`intentEnabled`. Both create() arms call `buildIpcPrompt(intents)` off the
session's persisted allowlist. A fourth `opts` argument's `teamLead` flag adds
the `[agent:team …]` grammar rows, which create() sets only for the seat its
team names as lead; its `profileSeat` flag adds the `profile` row, which create()
sets only for a Claude assistant (from the record's class or the spawning
template's), so `IPC_PROMPT` does not carry it. Double byte-pin (`buildIpcPrompt(null)` AND
`buildIpcPrompt(<all gateable>)` both `=== IPC_PROMPT`) keeps the pieces from
drifting from the literal. It reaches the CLI via `--append-system-prompt-file`
(Claude) / `model_instructions_file` (Codex); the agent's NAME arrives separately
via SessionStart `additionalContext`. SETTLED: the transcript symlink is the
hook's job; the prompt rides the append file.
The PREAMBLE's transport sentence names the `sub` intent for a seat's own
subagents and `dm` for clodex agents. `sub` is not gateable: it reaches only
the seat's own subagents, so it is always on and its grammar line always renders.

Allowlist shape: an absent `intents` is the living default (every ordinary
intent on, privileged off); an explicit array is a frozen subset; `'*'` inside
an array is the living default carried beside privileged or plugin grants and
grants none of them itself; `['*']` is equivalent to absent. `persistence._load`
rewrites a pre-`sub` array holding every ordinary intent plus a grant to the
`'*'` form once.

## 7. Hook drains (cli-hooks.js, per Claude session)

Generated under the registry dir, cleaned up on exit; **generated bytes are
test-pinned** (template interiors are byte-sensitive — see architecture.md):

Scripts live under the per-agent `~/.clodex/run/<name>/` dir with unsuffixed
names (clodex-paths grammar); the parked-DM DATA stays in the shared
`~/.clodex/pending/<name>/` (only `pending.sh` relocated).

| Hook | Script | Behavior |
|---|---|---|
| SessionStart | `run/<name>/hook.sh` | repoints transcript symlink (atomic); emits memory digest on startup/clear/compact |
| Notification, PreCompact | `run/<name>/attn.sh` | appends raw hook JSON to `run/<name>/attn.jsonl` (attention state) |
| SessionStart, Stop, UserPromptSubmit (first) — clodent seats only | `run/<name>/turn.sh <event>` | swallows stdin, appends `{"turn_hook":"<event>"}` to `attn.jsonl`; `_onTurnHook` goes busy at UserPromptSubmit, idle at Stop or SessionStart. Until the first Stop of a session the transcript's end_turn record also ends the turn (an older clodent without Stop degrades to that); after it, transcript records drive no activity |
| UserPromptSubmit | `run/<name>/ipcdelta.sh` | emits the IPC-prompt delta from `promptcache/<name>/delta.md`, then advances the baseline |
| UserPromptSubmit | `run/<name>/acks.sh` | read+truncate memory + task acks (lossy-tolerant): a ticket verb's success confirmation written here is lost if the seat dies before its next turn, which is acceptable because the ticket record and `[agent:task list]` stay the truth |
| UserPromptSubmit | `run/<name>/pending.sh` | atomic rename-claim drain of parked DMs from `pending/<name>/` (zero-loss), and spools one `delivered.jsonl` line per handed-over entry (`{ts, ev, file, head}`), tailed by the seat's ctxWatcher into an `ipc-message` `kind:'delivered'` row |
| UserPromptSubmit | `run/<name>/selection.sh`, `run/<name>/notices.sh` | claim-by-rename drains of copied selections and of `notices/<name>/queue.jsonl` (deferred notices) |
| UserPromptSubmit | `run/<name>/ctxwarn.sh` | read-only context warning; recurs every submit while over threshold |
| UserPromptSubmit | `run/<name>/poll-guard.sh` | clears `run/<name>/poll-state` — a new turn resets the repeat counter, so an operator's own reply can never be what trips the PreToolUse deny |
| PreToolUse (`matcher: Bash`) | `run/<name>/bash-live.sh` | an OBSERVER for the live console: records the call under `run/<name>/bash-live/`, then exits 0 having printed NOTHING. A PreToolUse that emits `updatedInput` or exits 2 alters or blocks the Bash call, so silence is the safety property, not a style choice. Bails on `[ -e .watching ]` BEFORE reading stdin: unlike `bash-console.sh` it spawns an interpreter, so it earns that cost only while a pane is reading — `bash-live.js` writes the sentinel as it reads and removes it when the SEAT is reaped, which is per-seat rather than per-watch precisely because a tab sits watchless between calls |
| PreToolUse (`matcher: Bash`, after the observer) | `run/<name>/bash-guard.sh` | the one PreToolUse hook allowed to SPEAK, with two rules. The kill rule applies to EVERY Claude seat, ticket or not, lead included: `pkill`, `killall`, `xargs … kill`, and a `kill` whose target is `0` or `-<n>` (a process group or the whole login) return `permissionDecision: deny` telling the agent to `pgrep -lf` and kill by pid. The git rule applies only on a seat whose env carries `CLODEX_TICKET` (set only by `_spawnTicketSeat`, never by the reviewer path or by a template): a `git add` with `-A`/`--all`/`--no-ignore-removal`/`-u`/`--update`/`.`/`:/`/`*` or a `git commit` with `-a` is denied naming the ticket; the kill rule is checked first. Every other command passes. The command is tokenized with real quote handling and split on `;`, `&&`, `|`, backticks AND newlines, so `git status\ngit add -A` — the default shape a hand writes — is examined per command rather than collapsing into one whose subcommand is `status`, and `` `git add -A` `` is examined as its own command, also inside double quotes (as is `$(…)`); single quotes and a backslash-escaped backtick are literal; a `case` the guard cannot place is denied outright. A backslash-newline is deleted, as bash deletes it (unquoted and inside double quotes), so `kill -9 \⏎-1` and `git \⏎add -A` are checked as their one-line forms. Registered AFTER `bash-live.sh` so a denied call is still in the live console that explains the deny. There is no env gate in the shell wrapper: every Bash call of every Claude seat pays one interpreter spawn (`${INTERP} -e`) to read stdin and run both rules. Fail-OPEN on an unparseable payload, since a hook in front of every Bash call that denied on garbage would wedge the seat |
| PreToolUse (`matcher: Bash`, after the guard), PreToolUse (`matcher: mcp__clodex__term_exec\|mcp__clodex__term_read\|mcp__clodex__dm\|mcp__clodex__exec`), SubagentStart | `run/<name>/hook-ident.sh` | stamps `CLODEX_HOOK_IDENT=@<nonce>` onto every `clodex-send` segment, never inside a heredoc body; a looped segment is main only on its first run (the stamp itself in `run/<name>/ident/<nonce>`) through `updatedInput` (§7b); silent for any other command; on `mcp__clodex__term_exec`, `mcp__clodex__term_read`, `mcp__clodex__dm` or `mcp__clodex__exec`, the stamp goes straight into `updatedInput.ident`, with no `ident/` file. On SubagentStart, `additionalContext` = the subagent brief (`composeSubagentBrief`: the granted tools' briefs joined on one line, then a refusal tail), plus the `[parent <nonce>]` trust line (§7b) |
| PreToolUse (`matcher: ''`, all tools, registered after the Bash block) | `run/<name>/poll-guard.sh` | counts CONSECUTIVE identical Bash commands in `poll-state` and returns `permissionDecision: deny` on the third, naming the ticket (or, on a seat without `CLODEX_TICKET`, the seat) and the first 60 chars of the command; any non-Bash tool resets the count, so it fires only on a genuine poll loop. Runs on every Claude seat, not only ticket hands, and exits silently on a payload carrying `agent_id` — a subagent's own calls are exempt |
| PostToolUse (`matcher: ''`) | `run/<name>/pending.sh` | the same parked-DM drain at every main-agent tool boundary (a subagent's call, which carries `agent_id`, is skipped), and spools one `delivered.jsonl` line per handed-over entry (`{ts, ev, file, head}`), tailed by the seat's ctxWatcher into an `ipc-message` `kind:'delivered'` row |
| PostToolUse (`matcher: ''`, after pending.sh), SubagentStop | `run/<name>/subq.sh` | in a subagent (`agent_id`): lists `run/<name>/subq/<agent_id>/` and rename-claims each listed note file into `subq/<agent_id>.draining.<pid>/` and returns them as one `additionalContext`, one line-headed note per file: `[parent <nonce>] <body>`, or `[dm <nonce> from <sender>] <body>` for a `.dm` file, under the firing event's name. On the parent's `Agent` result: writes `subq/names/<name>` = the agent id. On the parent's `TaskStop`, and on SubagentStop: parks a still-queued note into `pending/<name>/` as `[agent:sub] undelivered to <id> (…)` and removes the nonce and name files. Each delivery, undelivered park and missing nonce appends one `subq/receipts.jsonl` line |
| PostToolUse (`matcher: Bash`) | `run/<name>/bash-console.sh` | spools the raw hook JSON as ONE FILE PER RECORD under `run/<name>/bash-console/`, claimed by atomic rename (Bash hooks fire concurrently; a shared append loses records). The `<epoch-ns>-<pid>.json` name falls back to whole seconds where `date` has no `%N`, and its `.tmp` sweep is `kill -0`-guarded — an unguarded one deletes a live writer's spool |
| PostToolUse (`matcher: Bash`) | `run/<name>/poll-guard.sh` | on a call with `run_in_background: true`, injects "Result arrives as a notification: do not poll for it. End your turn now unless you have unrelated work.". A foreground Bash call gets nothing — the guard speaks only where there is something to wait FOR |
| PostToolUse (`matcher: Agent\|Task`) | `run/<name>/poll-guard.sh` | the same injection after a subagent spawn, which is the other shape whose result arrives as input rather than a return value |
| PostToolUseFailure (`matcher: Bash`) | `run/<name>/bash-console.sh` | the same spool write — a FAILING Bash call fires only this event, with no `tool_response` and the exit code inside a top-level `error` |
| PreToolUse (`matcher: ''`, stream seats only) | `run/<name>/tool-boundary.sh` | appends `{"hook_event_name":"PreToolUse","ts":…}` to `attn.jsonl` and prints nothing; `_routeAttnEntry` turns it into a tool-boundary drain of the stream seat's outbox |

The two PreToolUse deny guards, `bash-guard.sh` and `poll-guard.sh`, are registered with `onFailure: "block"` and a 15 s `timeout`, so a guard that cannot start (script or interpreter missing), whose interpreter dies, or that hangs blocks the tool call instead of letting it through; every other hook fails open by design.

## 7a. Stream seats (`io: 'stream'`)

A stream seat has no PTY to inject into, so everything that would be injected goes
into ONE in-memory outbox per seat (`s.outbox`, items `{text, images, origin}`):
what the operator types (`seatSend`, origin `operator`) and everything Clodex
delivers — dms (spilled over 3 KB exactly as for a PTY seat), ticket
deliveries, reminders, exec results, continuations (`_deliverMessage` /
`_injectText`, origin `system`). An idle seat takes the item at once as its own
stdin message.

- **Hints:** a composer send arms contextual and selection hints like a PTY
  Enter (`_armSubmit`: final draft arm, submit, selection submit), and the
  composer's typing pause pre-arms through `seat:draft` (`seatDraft`). While
  the arm holds (`holding`, or a final rank still landing, capped at
  `STREAM_ARM_WAIT_MS`), an idle seat parks new items in the outbox instead of
  writing stdin, bounded by the hint hold cap. A PTY seat's Enter waits the
  same way: while its final arm is landing, the Enter chunk and every byte
  typed after it are held (`_awaitArm`, capped at `PTY_ARM_WAIT_MS`) and then
  written in order (1200 ms: over 7 days on the lead route, 9 of 10 final arms
  landed 0.15 to 1.16 s after their turn's first API request). An arm that
  misses either cap while its message is released is lapsed (hint-arm
  `lapse`): withdrawn with a DELETE once its POST lands, or never posted. A
  busy stream seat's queued message has not left, so its arm is not lapsed.

- **Ordering:** operator items go to the head of the outbox, behind earlier
  operator items; system items append. That is the operator's only privilege —
  there is no send-now and no steer.
- **Drain 1, turn end:** the `result` event sends the WHOLE outbox as one stdin
  message, joined by a blank line.
- **Failed turn:** a `result` with `is_error` and either subtype `success` (claude's API error), an
  `api_error` object (clodent's refused request) or a failed `turn/completed` (codex, muse) warns
  `stream <seat>: turn failed: <text>` and sets `turnFailed`; the turn still ends and drains as above. The first one of a streak sends a "turn failed"
  notice in place of "finished", and `who` reads `, last turn failed` until a result with no error and
  `num_turns` > 0 that followed no `compact_boundary` (codex and muse count 1 for a `turn/completed`
  that completed with no error, and none for an interrupted, cancelled or failed one); a /clear, compact or empty-prompt result keeps it.
  The third failed turn in a row sends a team's lead one notice: docs/sessions.md, "Failed stream turns".
- **Drain 2, tool boundary:** `tool-boundary.sh` (PreToolUse) writes an attn
  line; `_onStreamToolBoundary` sends only the SYSTEM items as one message,
  leaving operator items for `result` and the seat busy. At most one such drain
  per `STREAM_TOOL_DRAIN_MIN_MS` (2s) per seat.
- **Solo items:** a text slash command (`/clear`, `/compact` from
  `[agent:context …]` or the seat controls, `_sendContextCommand`) is a `solo`
  outbox item: like a wire command it is sent as its own message at a turn end,
  never joined with queued text and never taken by the tool-boundary drain.
- The UserPromptSubmit drains (§7) still fire under `-p` and are not copied into
  the outbox. Passive notices and held (cold-seat) dms still park to
  `pending/<name>/`; the idle edge drains active parks into the outbox.
- A parked-active delivery (`_deliverParkedActive`) on a stream seat is a
  stream enqueue; there is no composer to park for. Active parks already on
  disk drain into the outbox at spawn, or at the handshake `init` for codecs
  that have one (`_drainPendingAtStreamInit`).
- The composer shows queued items as dimmed `.seat-outbox-row`s, fed by
  `transcript:pull` (`outbox`) and refreshed on `transcript-changed`.

### Seat attachments (`seat:image-upload`, `seat:file-upload`)

Both doors take bytes only, never a path, and write beside each other under
`MSG_DIR/<seat>/`: `img-<stamp>-<n>.<ext>` (`seat-images.js`) and
`file-<stamp>-<n>-<safe name>` mode 0600, `wx` (`seat-files.js`, `safeFileStem`).
A file reaches the seat as one `File: <abs path>` line per file; the seat reads
the path itself.
`MSG_DIR` is a 24 h conduit, not storage: `sweepSpilledMessages` keeps both
classes 24 h unless a parked delivery names them.

## 7b. Subagent channel (intent-socket.js)

A subagent's text never reaches the intent scanner (§1), so Claude and Codex
seats get a request/response channel whose reply is the caller's own tool result.

- **Socket:** `run/<name>/intent.sock` (kind `intentSocket`), mode 0600, bound by
  `_startIntentSocket` after the seat is registered, closed in `_cleanup`, and
  unlinked with `run/<name>/` on every exit path (`dropRunDir`).
- **Env:** `CLODEX_SEAT`, `CLODEX_INTENT_SOCK`, `CLODEX_INTENT_CRED` (32 random
  bytes, hex; held in memory as the non-enumerable `session.intentCred`, in
  the CLI env, and on disk in the run dir's `intent.cred`, mode 0600). No KEY/SECRET/TOKEN in the names, so Codex's default shell
  env excludes keep them. `PATH` gets `~/.clodex/bin` prepended, where
  `materializeSeatVerb` stamps `cli/bin/clodex.js` as the executable `clodex-send`.
- **Wire:** one JSON line `{cred, intent, agentId?, ident?}` or `{cred, tool, args, ident?}` in, one JSON line
  `{ok, status, reply}` or `{ok:false, status?, error}` out. `status` is `ok`, `error`
  (first reply line `[agent:<verb>] error: …`) or `refused` (a subagent refusal, or a
  line the plugin's `classifyReply` calls refused — a plugin's refused classes (the browser pane's
  denylist and ⚠ gate, for instance); the dm row classifies its own `refused:` and `rate limit` lines as `refused` and `NOT delivered` as `error`). Wrong cred → `unauthorized`; over 64KB
  → `request too large`; a ninth concurrent connection → `busy`; 10 s → `timeout`.
  One intent per request, parsed by `_extractIntents` (same body rules as PTY text).
  `{cred, tool, args, ident?}` is a tool call by catalog name (`run/<seat>/mcp-tools.json`):
  a plugin tool row is handled as its subagent policy says, main's own calls included; a core
  tool row (`term_exec`, `term_read`, `exec`) is main only on a verified one-shot `main.` stamp and otherwise answers
  `unknown tool`. The seat's
  live grant for the owning verb is checked, then the plugin's `toIntent` maps `args`
  to one intent of that verb, then the same refusal/dispatch path as an intent. New
  answers: `{ok:false, status:'invalid', error}` (the mapper rejected the arguments),
  `unknown tool: "<name>"` (unregistered or not granted — one text),
  `tool <name> emitted a foreign intent` (plugin bug).
  An `exec` request (tool or intent form) waits up to `EXEC_REPLY_WAIT_MS` (70 s) for the
  dispatcher's reply, beside term's and ctl's waits; a wait that expires answers
  `outcome-unknown: …` with status `ok`, and the reply still lands on the seat's main
  conversation.
- **Reply capture:** `_handleIntent(name, intent, {replyTo, fromLabel})` runs the
  unchanged handler inside an AsyncLocalStorage scope; `_injectText` to the
  sender seat goes to `replyTo` instead of the PTY until the response is sent;
  the plugin handle carries `from` = that label.
  Anything later (a dm's answer, an exec run's result) takes its normal path to
  the seat's main conversation, and a call with no captured acknowledgement
  answers `sent to <target>; a reply arrives in the seat's main conversation` — for a verified subagent,
  `sent to <target>; a reply arrives as a note after your next tool call`.
- **Identity (Claude):** the PreToolUse Bash hook `run/<name>/hook-ident.sh` prefixes every
  `clodex-send` segment of the command with `CLODEX_HOOK_IDENT=@<nonce>` through `updatedInput`
  (a pre-existing `CLODEX_HOOK_IDENT=` in the segment is removed). The shell wrapper exits
  before starting the interpreter unless `clodex` appears after the input's `"command"` key, or the input is `SubagentStart`
  (`transcript_path` and `cwd` come first and may contain `.clodex`).
  The stamp also reaches a `clodex-send` behind `if then else elif do while until !` and `time`
  (stamped after those), and behind `command exec env builtin nohup`, `timeout [flags] <duration>`
  and `nice [-n <n> | -n<n> | -<n>]` (stamped before them, so the assignment reaches `clodex-send`'s env).
  A `clodex-send` that is an argument (`echo clodex-send`, `which clodex-send`) is not stamped. Each stamped
  segment gets a fresh 16-hex nonce, and the stamp itself goes to `run/<name>/ident/<nonce>` (0600),
  never onto the command line: `main.<nonce>.<tool_use_id>.<hmac16>` with no `agent_id` in the hook input, else
  `sub.<agent_id>.<agent_type>.<nonce>.<hmac16>`; the HMAC-SHA256 is keyed by the seat credential
  (env, else `run/<name>/intent.cred`, 0600) over `kind + agent_id + session_id + nonce` (a main
  stamp appends the hook input's `tool_use_id`). The verb
  reads the file named by `@<nonce>` and unlinks it. The socket treats a Claude caller as the main
  agent only when `ident` verifies as `main` for the seat's current `sessionId`, its nonce has
  not been seen (512 nonces, 10 min), and the seat's wire tee (`WireProxy.consumeMainToolUse`)
  consumes its `tool_use_id`; anything else — no stamp, a forged, old-shape or replayed
  one, a tool_use id the wire did not see, or no `sessionId` yet — is a subagent, and a replay logs a warn. A `sub.` stamp verifies the
  same way (mac over `sub + agent_id + session_id + nonce`, same nonce set) and yields `{agentId, agentType}` —
  only `agent_id` is under the mac, the type is asserted and nothing is granted on it —
  plus the label `<seat>/<name>` from `subq/names/`, else `<seat>/agent-<id8>`; the name exists only after the
  parent's Agent tool returns, so a foreground subagent labels as `<seat>/agent-<id8>`; a forged, replayed, re-keyed
  or other-session sub stamp yields no identity. The label travels as `fromIdent` beside `fromLabel`, which
  stays `<seat>/agent`, so plugins see no change. The stamp is single-use
  and file-backed: copying a `CLODEX_HOOK_IDENT` value from `time`, `set -x`, `ps` or any other
  output does nothing. A heredoc body (`<<WORD`, `<<-WORD`, quoted delimiters) is text, never
  stamped. One stamped segment the shell runs more than once (a `for`/`while` loop body, a shell
  function) is main only on its first run: every later run finds the file consumed and drops to
  subagent with the "stamp missing" line. A stamped call first sweeps `ident/` files older than
  `IDENT_SEEN_MS` (10 min), which could never verify as fresh.
  The same script is the PreToolUse hook for matcher `mcp__clodex__term_exec|mcp__clodex__term_read|mcp__clodex__dm|mcp__clodex__exec` (its fast path also
  opens on those tool names): the stamp goes straight into `updatedInput.ident`, spread after the
  model's own input so a caller-supplied `ident` is overwritten, with no `ident/` file; `clodex-mcp`
  lifts it out of `args` into the payload's top-level `ident`.
- **Main identity is one-shot per tool_use; no wire, no privileged socket path:** the credential and
  the session id are readable by every same-UID process, a subagent's Bash included, so the mac alone
  proves nothing about the caller. In responses to requests without an `x-claude-code-agent-id`
  header (the main thread), the wire records the id of each hook-stamped `tool_use`: the four
  hook-matched MCP tools (`MAIN_TOOL_NAMES`, wire/sse.js) at block start, and a `Bash` call once its
  streamed input contains `clodex-send`. It keeps at most 256 ids per seat for 10 min, hands each
  out once, and drops an id as soon as a main-thread request carries its `tool_result`. A stamp is
  therefore accepted once per tool call the seat's wire saw on the main thread, so the nonce window
  (`IDENT_SEEN_MS`) is no longer the only replay guard. A clodent seat has no subagents, so every
  wire request is its main thread; its main identity is the same tool_use_id binding. A seat spawned with the wire off, whose wire
  registration failed, or whose backend (Bedrock/Vertex) bypasses the wire has no consumer, and
  every socket `main` claim from it is a subagent; so is a main turn served as non-streaming JSON,
  whose tool_use ids the wire does not record. Typed intents scanned from the reply are unaffected
  and stay the main agent's channel. A `clodex-send` from a main-thread Bash call keeps main
  identity through that call's `tool_use_id`, but only for the first stamped segment the socket
  receives: a second `clodex-send` in the same Bash command is a subagent. A Bash call with
  `run_in_background: true` gets its `tool_result` as soon as the command is launched, and the
  main-thread request carrying it drops the id (`_closeMainToolUses`, wire/proxy.js). A
  `clodex-send` inside it that reaches the socket after that request is subagent-grade: the
  stamp fails closed and the id is not reopened. Only one that wins the race is main. Residual: while a
  recorded id is open (from its block in the stream until its stamp is redeemed or the main thread
  sends its `tool_result`, 10 min at most; a Bash command that runs other work before its
  `clodex-send` holds it open meanwhile), any same-UID process can read its id from the main transcript and redeem it first, and a same-UID
  process can also drive a real API call through the seat's wire to obtain a fresh one; the
  boundary is that window, the call's cost and its visibility in the shadow log, not cryptography.
- **Identity (Codex):** the seat is Codex by `session.agentType` (a clone has no persistence
  entry); `agentId` from `CODEX_THREAD_ID`. An `agentId` equal to the seat's `sessionId` or its
  uuid tail (uuid-shaped ids only) is necessary but not sufficient: the asserted id is readable by
  any same-UID process, so a Codex caller is the main thread only if it also carries a main stamp
  whose tool-use id the wire saw (`consumeMainToolUse`), exactly as a Claude caller. A call with no
  `agentId`, or a seat with no `sessionId` yet, is a subagent. Codex has no PreToolUse hook to
  stamp a call, and `MainToolUseCollector` is built only for `provider === 'anthropic'`
  (wire/proxy.js `_buildTee`), so today every Codex socket caller is a subagent: a Codex main
  thread's intents work only through its output.
- **Subagent filter:** a subagent call is refused unless the intent's plugin row declares a `subagent` policy that allows it (`subagentAllows`, intent-registry.js); the browser policy lives in plugins/browser-pane/subagent.js. Everything else answers `not available to a subagent: <verb> — return and let the seat's main agent do it`; a core tool call answers `unknown tool` unless the tool carries `subagentOk` and the stamp verified, or is open to any caller (`context_status`) — today the lifted one is only `dm`: a verified subagent sends as `<seat>/<name>`, local seats only, never urgent, 10 per 60 s per agent; a parked or held dm answers without the resend/urgent clause; replies to `<seat>/<name>` route into the subagent's note queue (§3); the tool is listed for the whole seat, but a verified main stamp is delivered as a plain seat dm and its ack ends with a one-line do-not-use-again correction (`subagentOnly`, intent-registry.js); behind wirescope the harness prompt's trailing `[wirescope:strip-tools mcp__clodex__dm]` line removes the tool from main-line requests altogether (task subagents carry their own system prompt and keep it), so the correction fires only on a seat not behind the proxy; an unverified stamp still answers `unknown tool`. The socket verb still refuses `dm` to a subagent.
- **Verb:** `clodex-send '<intent>' [more words…]` (args joined with spaces into one line) or `clodex-send -` (stdin, for a multi-line body). Forwards
  `CLODEX_AGENT_ID`, else `CODEX_THREAD_ID`, as `agentId` (Claude exports no
  agent-id env var as of 2.1.289), and `CLODEX_HOOK_IDENT` as `ident` (an `@<nonce>` value resolved
  through `ident/<nonce>` beside the socket; a missing or empty file sends none, with stderr
  `clodex-send: identity stamp missing (hook not installed?)`). stdout carries
  the intent's reply; the verb's own lines (refusals, unauthorized, no socket, timeout)
  go to stderr as `clodex-send: <reason>`. Exit 0 ok, 1 error (the reply, or stderr `clodex-send: …`),
  2 usage, 3 refused (the reply, or stderr `clodex-send: …`), 4 no socket, 5 timeout. The client waits up to 500 s,
  30 s past the registry's 470 s plugin-wait cap, so a plugin's longest wait answers
  inline and the server always times out first; `clodex-send --help` lists the seat's MCP
  tools from `run/<seat>/mcp-tools.json`.
- **SubagentStart:** the same `hook-ident.sh` answers `SubagentStart` with one
  `additionalContext` line composed from the seat's `run/<name>/mcp-tools.json` briefs: one sentence per granted tool that declares a brief (core `dm`, plugin tools), followed by the parent trust line, which also names `[dm <nonce> from <name>]` notes. A seat with no briefed tool gets only the trust line.
- **Parent → subagent (`sub`):** SubagentStart mints a 16-hex nonce into `run/<name>/subq/<agent_id>.nonce` (0600; an existing one is reused) and the trust line names it: notes starting `[parent <nonce>]` after a tool call come from the spawning agent. `subq.sh` drains `subq/<agent_id>` at the subagent's next PostToolUse. Hook inputs carry only the `agent_id`, so a name resolves only after the parent's `Agent` tool has returned, through `subq/names/<name>`. That name map is written by the parent's `Agent`-tool PostToolUse (id from `tool_response.agentId` or `agent_id`, shaped `a<name>-<16 hex>` on CLI ≥ 2.1.29x, bare `a<16 hex>` on older builds); a sub-subagent spawned by a subagent is not name-mapped. It is also the reverse map for the caller label (subq.js `nameOfSubagent`). A killed subagent fires no SubagentStop, so the parent's `TaskStop` hook parks its queued note for the seat. A note queued after the subagent's last tool call is parked by SubagentStop. The seat's `[agent:sub <target>]` (session-manager `_handleIntent`) resolves the target with subq.js `resolveSubagent` — an id with a `.nonce`, or `names/<target>` pointing at one — writes the body as its own file `subq/<agent_id>/<seq>` (0600, written to a dot-prefixed temp name in the same dir and renamed into place), and otherwise bounces `NOT delivered: no running subagent`. Every conversation replacement — `_coldRespawn` and the session-id edge a warm `/clear` produces in `onSessionId` — calls subq.js `clearSubq` on `subq/`, since the killed subagents fire no SubagentStop. A note whose rename-into-place lands after the hook's listing is simply picked up by the next drain; the listing is the only claim boundary, so no append can be lost without a receipt: a retire whose park throws writes `park-failed` and renames the claimed notes back into `subq/<id>/`, and a claimed note that cannot be read writes `read-failed`. A residual window remains on retire only: a note the seat writes after `retireSubagent`'s listing and before its nonce unlink is orphaned in `subq/<id>/` until `clearSubq`; closing it is a writer-side post-write nonce check, not in this ticket. The queue is shared with dm replies (`_queueSubagentNote`); `resolveSubagent` accepts `agent-<id8>` (a unique `id8Of` tail) as a third form and never resolves a reserved `agent`/`agent-…` name; names are opened non-blocking and fstat-checked (`readNameFile`), so a planted FIFO is skipped even when swapped in mid-read, and read at most 256 bytes; the drain heads each note on its own line (`[parent <nonce>]` or `[dm <nonce> from <sender>]`); `defuseSenderLines` covers `[dm from ` and `[dm <hex> from `.
- **MCP (Claude):** the clodex server (`cli/bin/clodex-mcp.js` under the hooks' interpreter) is one entry of `run/<name>/mcp.json`, beside the seat's resolved library selection, pushed as `--strict-mcp-config --mcp-config` on every managed Claude spawn. Next to it, `mcp-tools.json` is the seat's tool catalog, written from its grants at spawn and rewritten on every grant change (content `rev`; unchanged content is not rewritten). A clodent seat (≥ 0.6.0) gets the same `mcp-tools.json`; clodent reads it natively, there is no `mcp.json`. `clodex-mcp` reads `mcp-tools.json` for `tools/list`, forwards `tools/call` as `{cred, tool, args, ident?}`, and sends `notifications/tools/list_changed` within 2 s of a `rev` change once the client has initialised. The CLI answers a list_changed by resending its full tools[] on the next request, which the API treats as a new static prefix: every intent, plugin or grant edit that changes the catalog's `rev` costs one full-window cache write (measured 70k–152k tokens on a lead seat), so batch them.
- **Client hang-up:** a caller that disconnects before the reply (its tool timeout)
  closes the reply sink, so a late plugin reply falls back to the seat's PTY.
- **Deferred:** the SubagentStop late-reply handoff.

## 8. Message store (dm-store.js)

Every host keeps the direct messages its agents and its operator write in
`<userData>/dm-store.sqlite` (mode 0600). Among seats, only its two
participants read a message's text back, through `[agent:dms]` (below); the operator reads all of it in the desktop app's Messages view.

**Captured**, one row per logical message, at the dm call sites only (never in
`_deliverMessage`, which the system notices share with mtype `'dm'`):

| site | kind | what |
|---|---|---|
| session-manager `_handleIntent` dm case, before the local/peer split | `dm` | everything a local seat or its subagent sends, local or `name@peer` |
| session-manager `deliverAsOperator` | `operator` | the operator's panel message |
| session-manager `deliverAsAssistant` | `assistant` | a message from the operator's Assistant, its text as written, without the envelope or the framing |
| remote-wiring `deliverDm` | `dm` | a dm posted to `/api/dm` by a peer, including a relayed dm's terminal leg |
| session-manager `_deliverClaimedDms` | `dm` | a dm a peer left in its outbox for this host |

**Not captured:** reminders, roster and team notices, ticket-loop notices,
exec and terminal results, memory notices, inbox replies, `sub` traffic, the
board's `[agent:task]` replies, any inbound dm whose sender is a system name,
and a relayed dm passing through this host (`_relayClaimedDm`).

**Row.** The id is minted at capture; a retry, a held peer dm flushed on
reconnect, a drained or resent park and an outbox claim update that row's
`outcome`, never add one. The id travels with the item: `dmId` on the
held/online peer item and on the outbox record (stripped before a peer
claims it), and `dm` on the pending record (pending-store.js
`parkDelivery`), which every queue a dm passes through carries to its
re-park (`parkDm`). So the row is marked from disk by whichever path
drains it: `_drainParkedBatch`, the Claude hook (its `delivered.jsonl`
line carries `dm`), `resend`, an urgent supersede, and a drain after a
restart. A pending record written before this field existed drains as
before, but its row keeps reading `parked`: rows parked before this
version may read parked although delivered. `from_gen` / `to_gen` are the seat record's
`createdAt` (null for a peer seat), `team` the sender's team if the sender is
local, else the recipient's. `ticket_hint` is the first `t<digits>` in the
masked body: a search hint, never used for access. The body is the original
text before the long-message spill, passed through log-mask.js
`maskSecrets`, then log-mask.js `maskBareTokens`, and capped at 64 KB; `bytes`
is the unmasked length. FTS sees only the masked text. `maskSecrets` masks
named secrets (`token=…`, `--password …`, URL userinfo); `maskBareTokens`
replaces each bare credential-shaped string with `[redacted]`, keeping no part
of it: the rows of `BARE_TOKEN_PATTERNS` (Anthropic and OpenAI-style keys,
GitHub tokens, Google API keys, Slack tokens, AWS access key ids, JSON web
tokens, PEM private key blocks, the token after `Bearer`, `opc_` client tokens
and a 64-character lowercase hex string). The masking is pattern-based: a
token of a shape not in the table is stored as written. Rows stored before a
pattern was added are left as they are.

**Outcomes:** `delivered` (injected into a local seat, or claimed for one by
an in-process drain or `resend`), `parked`, `held` (peer offline, or queued
in this host's outbox), `sent` (the peer accepted it or claimed it; not proof
it was read), `refused:<code>` (`no-such-agent`, `operator-client-only`,
`too-large`, `dm-off`, `peer-offline`, `held`, `clone`, `bash-session`,
`empty`, `other`), `withdrawn` (`withdrawAssistant` took it back before the
seat did), `unknown` (timeout, relay without receipt, or ambiguous).
A parked or queued dm that is dropped undelivered reads
`refused:no-such-agent` when its seat is deleted (`_dropPendingDir`, a
deleted seat's inject queue or stream outbox) or the drain discards it as a
dead predecessor's mail, `refused:park-failed` when a `resend` could not
re-park it, and `refused:superseded` when an urgent re-send claimed it and
the urgent copy was parked rather than injected (injected, the superseded
row reads `delivered`). A store failure on any of these paths is swallowed
(`_dmOutcome`); it never delays or fails the drain.

**Retention.** `dmStore.retainDays` (Preferences → Waiting messages; default
90, 0 keeps nothing and turns capture off). `sweep` runs at start and once a
day and deletes older rows with their index entries. Deletion stops retrieval;
it is not secure erasure (pages are reused, not overwritten).

**Coverage gap.** A store failure never throws to the delivery and never
delays it: the database opens with a zero busy timeout. Failures are counted
and the first of each kind is logged; `stats().gapSince` is the time of the
first lost capture (or of a failed open), so a reader can say the archive has
a gap instead of implying it is complete. A host where `node:sqlite` cannot
load runs without the store and logs `dm-store: open failed` once.

**Reading back: `[agent:dms]`.** One line, answered in the same turn like
`[agent:who]`:

| form | reply |
|---|---|
| `[agent:dms with <name[@peer]>] [words]` | messages between the asking seat and that party, both directions, optionally narrowed by words. When `name@peer` finds nothing and the seat has rows for that name under other labels only, one more line names them: `0 under that label; this seat has rows for <name> under: <labels>` (`labelsFor`, the same visibility rule as `search`) |
| `[agent:dms find <words>]` | messages of the asking seat matching the words |
| `[agent:dms id <id>]` | one whole body, cut at 16 KB with the stored byte count |
| `[agent:dms team]` | lead of a team only: per pair of participants, count, last time and bytes for rows whose `team` is the lead's team; last 24 h by default. No body, snippet or id. A non-lead is refused. |

`since:<n>m|h|d|w`, `limit:<n>` (default 10, max 30) and `before:<id>` (paging)
go inside the bracket. List lines carry id, UTC time, `to X` / `from X`,
outcome, bytes and a snippet of at most 160 characters. Words are matched with
FTS5, each word quoted, so `NEAR`, `*`, `"` and `:` in them are plain text.

*Who sees what.* `dm-store.js` `search` / `get` take `who = { name, gen }` of
the asking local seat (its `createdAt`). A row is visible only when the seat
was its local sender (`from_name`, `from_gen`, `from_peer IS NULL`) or its
local recipient (`to_*` likewise); the filter is in the SQL WHERE, so no row,
count or snippet reaches anyone else. A seat created later under the same name
has another `createdAt` and sees nothing of the old one. A dm sent by a
subagent is stored under `seat/label` and is not the seat's own. `ticket_hint`
never grants access. The intent is enabled wherever `dm` is; a bash session,
a clone and a subagent get nothing. No clodexctl verb, remote route or peer
wire call reads the store.

*Inert output.* The reply is headed `[dms] historical, read-only: N of M
matching, store since <date>`, plus `archive has gaps since <date>` when
`stats()` reports failures or a gap. Every body or snippet line is prefixed
`│ ` and sender lines get `> `, through review-gate.js `quoteBodyLines` and
`defuseSenderLines` (the delivery quoting), so stored text never starts an
intent. The reply goes to the asking seat only; stored text is never
re-delivered as a message from its sender.

*Outcome wording.* `parked`, `held` and `unknown` (and a row with no outcome)
read as that word plus `(last known)`; `sent` reads `accepted by peer`, never
as read.

**Operator view: File ▸ Messages.** The Messages dialog, the same one in the
desktop app and on a node's web page (`renderer/lib/messages-dialog.js`, also
opened by the sidebar footer's Messages button), reads every row of the store of
the host that serves it, with no participant filter, through
`dm-store.js` `searchAll({ query, name, peer, kind, sinceTs, limit, beforeId })`
and `getAny(id)`, a separate pair from the seat reader's `search` / `get`.
It offers words (quoted by `ftsQuery`, as above; empty lists by time), a
participant filter (a case-insensitive substring of either side's name) and
a since choice (1, 7 or 30 days, or all), and lists rows newest first, 50 per
page with a More control: local time, `from → to` (`@peer` when remote), the
outcome in the seat reader's wording, bytes and a one-line snippet. A click
shows the whole stored body. The header gives the row count, the oldest date
and `archive has gaps since <date>` under the same rule as `[agent:dms]`.
Empty states: store off (retain days 0), store unavailable, no match. Bodies
and snippets are set as text, never markup; nothing is linked, parsed as an
intent or sent. The view has no write action. Refused rows (`refused:<code>`)
have their outcome drawn in the error colour.

*Live updates.* `dm-store.js` `withDmEvents` wraps the store in engine.js:
each `record` that stores a row and each `outcome` that changes one sends
`messages:changed` with the row's metadata only, `{ id, ts, kind, from,
fromPeer, to, toPeer, outcome, bytes }` (no body, no snippet), through
session-manager `_broadcastToMessageReaders`. That reaches only windows
registered with `{ desktop: true }` (main.js) or `{ messages: true }` (the web
host, whose handles fan out to connections past the hello only); the phone
server's SSE, the plugin event bus and peers never get it.
An open view on its first page inserts a matching new row on top (participant
and since filters apply) or updates a listed row's outcome; with search words
active it shows a "new messages: refresh" line instead. Events are coalesced
into one repaint (250 ms). A closed view keeps nothing; the footer's Messages
button counts rows recorded while the view is closed (`outcome` still null,
the operator's own panel messages excluded), shown up to `99+` and reset on
open.

*IPC traffic log.* While the store is on, the traffic log
(renderer/ipc-log.js) does not draw `ipc-message` entries of `.type` `dm`
(refusals included: each is a stored row with outcome `refused:<code>`) nor
a `spill` entry whose `verb` is `dm`. A `dm` entry marked `unstored: true` is
still drawn: a relay passing through this host and an inbound dm that was not
captured (a system sender, or a failed capture). The renderer reads the
store's state (`messages:stats`: on means available and retain days not 0) at
start and after Preferences are saved; when the store is off or unavailable
every dm is drawn as before. The web page follows the same rule from the same
`messages:stats`; a renderer whose sender is refused the store draws every dm.
The host still broadcasts every dm entry. The log's export omits
what the log omits and heads the file with a line saying the direct messages
are under File ▸ Messages. The first hidden dm shows one dismissible line
"Direct messages are now under File ▸ Messages", remembered in ui settings
`messagesMovedHint`.

*Who can reach it.* Only the IPC channels `messages:stats`,
`messages:search` and `messages:get` (ipc-handlers.js), all read-only. Each
answers the desktop renderer, and a web connection that can type into this
node's seat terminals: web-host.js `canWriteTerminals` is the one check, used
both to admit a connection's frames (terminal input among them) and to answer
these channels (`terminalWriteOfSender`). So whoever can type into this node's
seats from the web page can read its stored dms, all of them, including those
of deleted seats and other workspaces; the workspace a page names changes
nothing. A node with no web token delegates that to whoever can reach its
address, tunnel or proxy. A stricter gate would protect nothing, since such a
client can already have a seat read the store. A connection with a wrong token
or no hello gets nothing, and the phone page has no Messages view and no route
to it.

*Code in the page.* Code running in the page, the renderer halves of plugins
included, can call whatever the page can call, these three channels among them:
the same trust model as the desktop renderer. No route or API was added for
plugins, and no intent, exec command, clodexctl verb, remote route, peer-wire
call or plugin API reaches `searchAll` / `getAny` (pinned in
`test/messages-view.test.js`; the web gate in `test/messages-web.test.js`).

*Limits and errors.* On every surface a search field over 4096 characters is
refused, a page is at most 200 rows (the view asks for 50) and a reply at most
1 MiB of rows: a page over it drops its oldest rows, which the next page then
returns. The list carries snippets only; a whole body comes from
`messages:get`. A read that fails answers a fixed sentence, never the
exception text or a path; the detail is in the host's log.

*In the browser.* Fetched rows and bodies live in the open dialog only: nothing
goes to browser storage, and the dialog is closed and emptied when the page's
socket drops (`clodex-web-disconnected`, fired by renderer/web/api-shim.js).

## Invariants (do not break)

- Column-1 anchoring: the scanner sees one trimmed line at a time; anything
  that batches or reflows text before scanning must preserve line identity.
- Claimed federated DMs never pass through `_handleIntent` (loop guard).
- Ctrl-U is its own PTY write with a settle gap, never prefixed to the text.
- The no-reply marker must stay parenthesized/non-column-1.
- Park ids are matched structurally, never by suffix; uniqueness is
  cross-directory.
- Parked mail survives everything except explicit user-kill.
- `_sendToSession` before `_cleanup` in the exit path (window resolution
  depends on the session still being in the map).
- IPC_PROMPT prefix-cache posture (REVISED — was "stays static"): an UNGATED
  seat's blob is byte-identical across agents, so they share the provider prefix
  cache. A GATED seat's `buildIpcPrompt(intents)` deliberately forks its own
  prefix — the accepted cost of documenting only the intents it may emit. The
  gate must be a session-config divergence, never per-turn interpolation (that
  would fork every agent's cache and buy nothing).
