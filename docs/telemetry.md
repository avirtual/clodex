# Telemetry, wirescope & maintenance

How proxy telemetry reaches the UI, when autocompact fires, and the
maintenance layers (statusline, ctx reminders, update checks, ops log).
Companion to [architecture.md](architecture.md); the ctxwarn/acks/pending
drain hooks are detailed in [messaging.md](messaging.md) §7.

Reading guide for a change: **proxy client/poller** → wirescope-proxy.js ·
**managed instance** → wirescope-supervisor.js · **decision logic** →
proxy-util.js · **UI** → renderProxyBar (renderer.js) + renderer/popovers/ ·
**side-channels** → statusline.js + ctx-reminder.js.

## 1. Wirescope client (wirescope-proxy.js `ProxyClient`)

Convention for every action endpoint: **HTTP status = request validity;
the outcome is in the JSON body** — always branch on the body.

- `hold` (keep-warm), `stripThinking` (one mechanism, levels 0/1/2 —
  in-memory proxy write, idempotent), `compact` — the **bake** op: a
  permanent source rewrite of the safe-to-drop set, keyed by transcript
  PATH so it works on a cold session; wirescope backs up and
  integrity-gates, and on any `!ok` the caller MUST resume the original
  transcript untouched.
- `probe` (identity + capabilities, 60s cache), `status` (the poll),
  `subagentDetail`/`bustSeries` (on-demand only — heavy bodies, never
  polled), `prune` (machine-wide log cleanup, capability-gated).

## 2. The poller (`createProxyPoller` → `ProxyPoller`)

One poller per process; one `/_status` fetch per distinct proxy base per
5s tick, fanned out to routed sessions; pauses when nothing is
proxy-routed. The factory takes a deps object because a free-identifier
ReferenceError inside the tick was once swallowed by its `catch(()=>{})`
and the status bar silently vanished — the leak-gate test now pins every
injected name.

Per tick: probe (cached) → status → group records by agent → shape +
annotate (`base`, `stripLevel`, `autoCompact`) → emit `session-proxy` →
mirror to attached peers via `pushTelemetry({proxy: peerProxyView(...)})`.
Wrinkles that are load-bearing:

- **Link hysteresis** (`PROXY_LINK_GRACE` ≈ 4 polls): a briefly-unlinked
  session keeps its last-good payload so affordances don't blink.
- **Strip cap latched permanently per base** — it's a static deployment
  property; a failed probe may read it but never retract it (stops the 🧠
  button vanishing).
- **Strip reconcile every tick, not fire-once**: the poller re-POSTs when
  the proxy's configured level disagrees with persisted intent (debounced).
  The old fire-once latch left Clodex shipping full thinking while
  believing L2 was active.

## 3. Autocompact (proxy-util.js `autoCompactDecision`)

Returns `{fire, reason, band, remaining_s}`; suppression reasons in
priority order (disabled / not-at-prompt / no-payload / unlinked /
keep-warm-hold / cache-not-warm / warmth-headroom / no-context-tokens /
below-min-tokens / recent-user-input / cooldown). Key facts:

- The warmth headroom band is **TTL-relative**: `headroomBand(ttl_s)` =
  clamp(0.15·ttl_s, 60s, 900s). The historical fixed 60s band was tuned
  for a ~300s TTL; when production moved to ttl_s=3600 it became the last
  1.6% — unreachable by a 5s poll, so autocompact had never fired.
- `atPrompt` is **wire-stamped** (`lastMainStop.isTurn && !needsAttention`).
  No wire → never stamped → never fires, deliberately: without it we can't
  rule out a permission dialog, and the injected Enter would answer it.
  A once-per-session WARN flags heavy non-wire-routed sessions.
- On fire: inject the `/compact` slash command with `bypassHold` (a bare
  slash command must never sit in the turn-batch queue). It is skipped
  while a compact is already in flight, but does not arm that in-flight guard
  itself. The
  fire is ops-logged with the context size; transient suppression
  reason-class transitions go to the **shadow** log
  (`autocompact-suppressed`), not clodex.log. clodex.log keeps only the
  fire and the once-per-session structural not-wired WARN.
- Default ON; sessions.json stores only `autoCompact: false` to opt out.

## 4. Managed wirescope (wirescope-supervisor.js)

- **Detect-first adoption**: if a wirescope already answers on the port,
  adopt it — never spawn a second (keeps a shared :7800 a single warmth
  ledger). Ours-vs-external is decided by pidfile.
- The managed instance is spawned **detached + unref'd** — it outlives the GUI
  and is replaced once at the next launch (control-page token). `killAll`
  never touches it.
- Source: explicit `wirescopeDir` wins (set-but-invalid is an error, not a
  silent fallback); otherwise the vendored snapshot (packaged outside asar
  — python can't run from an archive). Venv is stamped with the
  requirements hash; reinstall only on change.
- Vendor-bump pickup: a surviving instance older than the vendored release
  is restarted **once per launch** (latch — no restart loop). External
  instances are never touched.
- **Control-page token**: `_spawn` starts the proxy with `ENDPOINT_TOKEN`
  set to 32 random bytes minted when the supervisor is constructed (once per
  app start) and held in memory only — never in settings, a file, a log line
  or a seat's env. Every `/_` page except `/_identity` then needs it:
  `ProxyClient` adds `Authorization: Bearer` to requests for that proxy's
  origin (`setEndpointToken`/`endpointAuth`), the wirescope window
  (`openWirescopeWindow`, main.js) adds the same header through its own
  session partition, a ⌘-click on a dashboard link to that origin opens the
  Clodex window instead of the browser, and the web view receives the link
  with `?token=` (web-host `openWirescopeWindow`, authed connections only);
  uvicorn runs with `--no-access-log` so that query never reaches `uvicorn.log`.
  The tokened window and the `?token=` url are given only to the two pages
  Clodex itself links, `/_session` and `/_timeline` (`ProxyClient.dashboardPage`);
  any other url on that origin, including one a peer's `proxy.base` was crafted
  into, opens untokened. Inside the window the header rides a first load only
  for a dashboard page, and afterwards only on `/_` requests made from a page
  on the proxy's origin (`ProxyClient.headerAllowed`), so a foreign page shown
  there cannot spend the token and a forward route never carries it upstream.
  A surviving managed instance from an earlier launch cannot know the new
  token, so it is restarted once at app start (the same latch); an external
  instance is left alone and gets no token.
- **No Codex login attached**: the proxy is started with `CODEX_AUTH_FILE`
  naming a path that cannot exist (`/dev/null/codex-auth.json`), so the
  ChatGPT route forwards only what the seat sent. Because the proxy strips
  `/v1` only when it attaches a login, Codex seats are pointed at
  `<proxyBase>/agent/<proxyAgent>/openai` without `/v1`.
- `autoStartWanted()` is true only when the proxy is enabled AND proxyUrl
  points at localhost on the managed port — a remote proxyUrl means the
  user runs their own.

## 5. Renderer consumption

`proxyState`/`ctxPct`/`ctxTokens`/`filesState`/`filesUnseen` maps in
renderer.js; peer telemetry merges **partial frames** (`{proxy}` on the
poll, `{ctx}` on the side-channel, `{files:{count}}` for the badge) into
the same maps under the peer key (peers-ui.js `onPeerTelemetry`). `peerProxyView`
passes a box's public dashboard base to viewers only while the local proxy is
not token-armed; with the token a viewer cannot open those pages, so the link
degrades to plain text.

`renderProxyBar` renders model · ctx · turn/req · warmth · cost ·
refusals · busts · wirescope-link segments, with staleness derived from
payload age (stale >2× poll, dead >4×). Control *presence* (keep-warm,
strip ladder) is a deployment property riding the payload; only *enabled*
tracks the live link. The 📄 files badge latches "unseen" only on an
increase over a known baseline (the attach seed is silent).

The readout is per ACCOUNT, not per window and not window-wide: `wire-quota`
carries `{accounts, latest, groups}`, the store keys each reading by the SEAT's account
label (session-manager `accountFor`, off the persisted
`CLAUDE_CONFIG_DIR` of the seat, or of a probe's parent) rather than by whichever `anthropic-organization-id` header
arrived last, and `quotaChips` runs the whole `pickQuota` selection rule once per
label. One account renders exactly one unprefixed chip; two or more render one
`.quota-chip` element each, `<label> · ` in text and tooltip, `default` first,
each with its own level colour and staleness. The wirescope `/_status` fallback
carries no label, so it files under `default` and only while the wire has said
nothing about `default` itself.

A reading no seat label could be found for is stored under its org id. The page
gets it as `unlabelled <n>`: `pageQuotaPayload` (quota-groups.js) takes every org
id and workspace id out and sends `groups` instead, one integer per subscription.
The inbox note, log line and lead dm call such a reading "a login that is not a
registered account".

`quotaChip` (proxy-util.js) renders every window the payload carries as one
compact bar — `5h 0% (4h52m) · 7d 76% (18h32m) · 7d Fable 86% (18h32m)` — with
a recent refusal appended last and past-tense, `· rate-limited 2m ago`, since a
429 up to five minutes old is not a present-tense outage. Each window carries
its own reset inline, in `fmtQuotaResetTight`'s spaceless units; the tooltip
repeats them spelled out, one line each (`week (all models): 76% used, resets
in 18h 32m`). Labels are single-sourced
in `QUOTA_WINDOW_LABEL`, against the names Claude Code's own panel uses:

| API key | chip | tooltip |
|---|---|---|
| `5h` | `5h` | 5h |
| `7d` | `7d` | week (all models) |
| `7d_oi` | `7d Fable` | week (Fable) |
| `overage` | `overage` | overage |

An unknown key uses the key itself for both. Only windows carrying a percentage
are shown, and only those vote on the level. A window older than its reading
is left off the chip too. The percentage rule matters because an org with overage disabled
publishes `overage` at `rejected` with a null percentage on every payload, and
counting it would hold the chip permanently loud over a segment it does not
render. A payload with no `windows` map (an older wirescope) falls back to the
single-window statement, `week (all models) quota 80% used · resets in 40m`.

The level rule runs in order: a `rejected` window or a 429 under five minutes
old is `loud`; an `allowed_warning` window is `warn`; otherwise any shown window
at `QUOTA_NEAR_PCT` (80%) or more is `warn` too, with one tooltip line per such
window, `nearing the week (all models) limit — resets in 18h 32m`, so a window
climbing under `allowed` is visible before it is gone. Below that, nothing. The
host side pairs it with operator-inbox notes: `QuotaStore.note` runs
`quotaCrossings` (wire/quota.js) on the previous and new reading and queues one
crossing per window per threshold crossed upward — 80, 95 and 100 (100 is
utilization ≥ 1.0 or a `rejected` window or top-level status) — deduped in the
entry's `notified` map on `(window, threshold, reset)`, so a reset re-arms it and
a repeat reading does not. A meter that falls more than 10 points below a threshold under
the same reset re-arms that threshold too. A label whose org id changed starts afresh, without
the old `last_429`; the map keys each mark by org id too, so the new subscription
warns and a flip back to one already warned stays silent. `_noteQuotaCrossings` (session-manager.js) adds each
as an inbox note from `Clodex (app)` naming the reset and the seats on the account; an
exhaustion also dms each lead of a team with a live seat on it, each lead once per
`(subscription, reset)`, and again when a meter was reset early and filled a second time. A 429 carries no headers and never produces a note.

`proxy.auth_refresh.stalled` on `/_status` (wirescope v0.6.59+) means the
OAuth refresh token itself is dead — the proxy cannot renew and a human
must run `claude login`. It rides every payload as `authRefresh` beside
`quota` (account-scoped, so unlinked payloads carry it too) and drives the
sidebar `#auth-banner` off `refreshQuotaChip`'s sweep; an older proxy sends
no block and `authRefresh` is null, which shows nothing.

**The three popover fetches are budgeted against MEASURED proxy latency,
not against a uniform timeout.** On an 8.5k-request session `/_context` is
13ms but `/_context&utilization=1` is 20.1s (it disk-scans every retained
capture), `/_report&detail=1` is 49.5s and 3.07MB — 1.78MB of it the 6820-point
`series` — and `/_prune` is 51s, all against a 20s `PROXY_REPORT_TIMEOUT`. So:

- **The context popover issues two fetches.** The plain read paints the
  composition column immediately; the utilization scan is a second request, made
  only when `capabilities.context_utilization || context_skills`. The right-hand
  column (MCP servers, and any utilization the plain read carried) is built from
  the plain read; the scan only REPAINTS it in place (`#ctx-util-col`) and
  repaints the manage-tools/skills links, whose trim labels need it. A scan that
  fails or never lands costs only what it would have ADDED — never the
  composition, and never the column itself.
- **The cost popover fetches the SUMMARY**, `detail:false`, and renders the
  report's `verdict` headline, `cost_decomposition.by_bucket` and `waste.by_type`
  levers rather than the per-request series. The reduction is
  `renderer/lib/cost-report-view.js` `costReportModel` (pinned by
  `test/cost-report-view.test.js`); the per-request timeline is now reachable
  only through the "Open full dashboard" link. The head line names the report's
  own scope (all-time) and says the bar's chip is scoped separately — `costSeg`
  (turn-stat.js) renders since-compact, this-run or all-time depending on the
  payload, so the popover may not claim a specific one on its behalf.
- **`fetchProxyReport` keeps the last successful summary per session** in a Map
  on the manager (`_reportCache`). A timeout or non-200 with a cached report
  returns `{ok:true, data:cached, at, stale:true, error}` and the popover labels
  it; with nothing cached it returns the failure as before. `detail:true`
  neither fills nor reads it. `SessionManager._cleanup` drops the entry with the
  session, so a same-named replacement never inherits its predecessor's report.

**The Preferences capture-logs block is never hidden by a failed `/_prune`.**
It rides the wirescope panel; a failed `pruneInfo` sets the size line to
`Capture logs: size unavailable (<error>)` and leaves the age select and Clear
usable — Clear runs its own dry-run preview and confirm, which is the real
guard. A failed preview disables Clear alone, and the age `change` re-runs it.

**Capture logs are also cleared automatically, once a day** (`wirescope-auto-clear.js`,
on by default; Preferences → capture logs, "Clear automatically, once a day").
An hourly tick, first five minutes after start, runs when `wirescopeAutoClear`
is on, no run is in flight and the last success is at least 24 h old. It probes
the supervisor's `baseUrl()`; an unreachable proxy is skipped silently. A
reachable one gets two passes, both with no dry run and a 30 minute timeout
(the manual button keeps `PROXY_REPORT_TIMEOUT`). The body pass is a
`POST /_prune` with `older_than=<wirescopeBodyAge>` (180d/90d/30d/7d, default
7d; with no `wirescopeBodyAge` stored, an old `wirescopeClearAge` of 180d, 90d
or 7d carries over and 30d does not, since v5.242.0 wrote its 30d default on
any settings save; the store no longer writes the old key; the manual `any` age is never used
automatically), `tier=receipts`, `scope=all`. That removes the request and
response bodies of sessions whose newest capture is older than the age, plus
old probe-traffic files in `_no-session/`; the small receipts
(`.response.json`, `_session.json`) and `_totals.json` stay. Only when it
succeeds, and `wirescopeSessionAge` (90d/180d/365d/never, default 90d;
Preferences, "Remove whole sessions older than") is not `never`, the session
pass follows: `older_than=<wirescopeSessionAge>`, `tier=full`,
`scope=sessions`, which removes whole session directories, receipts included.
A removed session loses its report, timeline and cache-bust detail; lifetime
totals (`_totals.json`) and the cost rollup stay. The proxy skips any session
whose newest capture is younger than the age, and warm or held sessions, so a
session still receiving requests is never removed. Age limits are not a size
ceiling: heavy recent use still accrues its bodies and receipts in full.
Clodex never deletes a capture file itself. A proxy not started by Clodex
(supervisor state other than `managed`, or a `GET /_prune` `log_dir` other than
the supervisor's own) is never cleared automatically. The outcome is in
`<userData>/wirescope/auto-clear.json` (`lastSuccessAt`, `lastAttemptAt`,
`age`, `filesDeleted`, `bytesReclaimed`, `error`, `sessionAge`,
`sessionsRemoved`, `sessionBytesReclaimed`, `sessionError`); a run counts as a
success only when every pass it attempted succeeded, a failure of either pass
is recorded there and the whole run is retried at the next tick, and the
Preferences status line reads it through `wirescope:autoClearStatus`. `ProxyClient` sends the
managed proxy's control-page token (section 4) to that proxy's origin only; a user-run proxy with
its own `ENDPOINT_TOKEN` answers 401, so both this run and the manual button fail there.

**`popoverApi(name)`** is the local-vs-peer data seam: local sessions call
the direct IPC (getProxyContext/Report/Bust, sessionFiles, filePeek,
fileDiff); peer sessions route the same kinds through `peerQuery`, with
identical response shapes so render code is shared. `sessionFiles` carries
`filed[]` (the seat's spilled intent bodies, handoffs and message spills, from
`session.filedRing`) beside `files`; `filePeek` answers `{path, size, mtime,
offset, length, truncated, binary, content, editable, encoding?}` (`editable:
false` with `encoding` `crlf` or `non-utf8` on text the Edit tab must not
rewrite) plus `image` (a media type; then `content` is the whole file as
base64, `offset`/`length` ignored) and, on failure,
`{ok:false, code, error}`. Confinement of `filePeek`/`fileDiff` lives in the
remote query path only, so the direct IPC is unchanged; the peer file drawer goes over the query path and is confined. `peerProxyView` is
the owner-side trim: no capabilities cross the wire, and no base/sessionId unless
`CLODEX_WIRESCOPE_PUBLIC_URL` is set (then the public base and the real sessionId do), plus a computed `queries[]` advertising which
popovers the owner will answer.

## 6. Side-channels

- **Statusline** (statusline.js): the generated per-session script always
  writes `run/<name>/ctx` (pct/used/size/model) even in `headless` mode
  (proxy-routed sessions suppress the visible line but the CLI is the sole
  source of the context-window SIZE). `rebuildAllStatusScripts` (engine.js)
  re-renders on preference changes. The template is a bash heredoc —
  byte-sensitive, test-pinned.
- **Ctx reminders** (ctx-reminder.js): absolute thresholds (nudge 150k,
  escalate 200k; Fable 5.1/5.2 200k/250k — cost scales with absolute context size, not window %),
  per-model-capable and operator-overridable (`CTX_MODEL_THRESHOLDS` ships the
  Fable 5.1/5.2 rows and the Haiku 5.5 row (75k nudge, 100k stop)).
  `ctxThresholdsFor` resolves settings-model > builtin-model >
  settings-default > builtin-default and names which layer answered, so a
  lookup that found nothing is distinguishable from one that found the
  baseline. Models are keyed by the family `modelFamily` derives from the
  model ID and matched by EXACT equality, not by the prefix regex
  MODEL_WINDOWS uses — a prefix reaches rows it does not own and does it
  silently. The family KEEPS the minor version (`fable-5-1` is not `fable-5`)
  because that is the axis this vendor's prices move on; a release date and a
  routing version are dropped, so one model does not fragment across builds.
  The ctx tick writes/removes `run/<name>/ctxwarn`; the read-only drain hook
  re-delivers every submit while over (recurrence counters habituation).
  The tick SKIPS the write for a seat whose persistence record is `ephemeral` —
  the decision function stays pure and still calls the context heavy; only the
  write site acts on it. The REMOVE arm still runs for a suppressed seat, so a
  ctxwarn written before it was suppressed is cleared rather than stranded to
  re-deliver every submit forever (pinned by `test/ephemeral-ctxwarn.test.js`);
  and the record is read once per seat once it answers — memoized on the session
  at the first over-threshold tick, since `get()` re-parses the whole of
  sessions.json.
  The Haiku 5.5 row (75k/100k) is a `stop` row: its wording tells the seat to
  finish and close its ticket rather than compact (that model is priced 5x past
  100k), and it reaches ephemeral seats, which the compact nudges do not.
- **Update checker** (update-checker.js, data layer only): startup + 6h;
  `updateInfo` drives the banner/tray/notification (side effects stay in
  main.js, and in web-host.js for a node's web page, whose node checks against
  its own version); `releasesCache` feeds the peer ⓘ popover's version-severity
  and "N releases behind" line (severity helpers live in proxy-util.js).
- **Ops log**: `initLog`/`log.{info,warn,error}` in main.js, injected into
  every factory. `~/.clodex/clodex.log`, one-generation 5MB rotation at
  startup, coarse low-frequency events only (lifecycle, state-mutating
  intents, autocompact decisions, peer transitions, crashes). Logging must
  never throw into callers — it wraps the PTY and the crash net.
- **Submit nudge** (session-manager.js `_armSubmitNudge`): `inject` log lines `submit nudge for <seat>` (Enter sent) and WARN `submit nudge exhausted for <seat>` (stuck); per-seat counters `submitNudges: { fired, exhausted }` on the session row, `(nudged N)` in `[agent:who]` for the last hour.
- **Lifetime totals** (wire-telemetry.js `WireTelemetry`, `<userData>/wire-totals.json`): one row per conversation id, `cost, requests, turns, refusals, unpricedRequests, inputTokens…`, each the base loaded at start plus the in-process ledger for that id (`_lifetime`). A context clear changes the seat's id: `noteTurn` books the left conversation's row into `_dropped` before switching, so the seat's total (`team-cost.js sumSessions` over its `sessionIds`) keeps what was spent before the clear; a side call carrying the new id before the first main turn is skipped rather than written under the old id. `unpricedRequests` is wire/billing.js `bump`'s `unpriced_requests` carried through the row, `sumSessions`, `perSession`, COST.json, the three ledger rows (`unpriced`) and `rollupTeam`'s `unpriced.requests` (`unpriced.byTicket` per ticket); a count above zero means the dollars are a floor, and `clodex-team cost` says `at least`.

## 6b. In-process keep-warm holds (wire/hold.js `HoldKeeper`)

An ok ping is billed: `ping` emits `pinged`, `WireProxy` adds its usage to the
session's ledger (`_bookPing`) and emits `ping.billed`, and
`WireTelemetry.notePing` saves the row. It counts as one request and no turn.

A count that cannot be known is marked, not left as a silent zero: a 200 reply
with no usage, or a stream that ends without a `stop_reason`, adds one to
`partial_requests` in the ledger and `partialRequests` in the session's
`wire-totals.json` row. A cut stream keeps the output count of its latest usage
block (usually `message_start`'s), so its cost is a floor. Codex streams carry no
such mark.

The built-in wire proxy's hold keeper replays the session's last request as a
1-token cache-read ping, so its state includes request bytes + auth headers; only
a perpetual hold's entry touches disk (`HoldEntryStore`, `wire-hold-entries.json`, 0600).
The hold **intent** persists in one of two mutually exclusive
fields on the session's sessions.json record:

- `holdUntil` (epoch ms) for a timed hold, written on arm (from the arm
  result's clamped `until`, never the raw requested hours), re-written on
  every re-anchor (organic turns restart the keeper's window, so the
  persisted deadline must track it), and cleared on explicit disarm or on
  lapse (`rearmPlan`'s clear verdict, checked on the next main-line turn on
  which the re-arm gate is open — so after an `'expired'` disarm a stale
  `holdUntil` lingers until a restart, `/clear`, or failures-disarm reopens it).
- `keepWarmAlways` (boolean) for a perpetual hold — a property of the SEAT
  rather than a window. It has no deadline, so it must never be encoded as a
  large `holdUntil`: `rearmPlan` and the fire button both read that field as a
  real timestamp. A perpetual seat re-arms with no deadline at all, and its
  re-anchors persist nothing (the emit carries `until: null`, below the
  `> 0` gate).

Neither field is ever cleared by a **ping failure**. A failure-strike disarm is
provisional — it stops the LIVE hold and reopens the re-arm gate, so the
surviving intent is restored on the seat's next main-line turn. The 401 is why:
an overnight rejection is transient, and erasing an explicit operator setting on
it was permanent and silent. Only the operator (`wire:hold`, Settings) withdraws
an intent.

A 429 ping is a decline in `pingOutcome`, not a strike, and a decline sets
`urgent`, so a rate-limited account was re-pinged every 15 s indefinitely
(measured: 16 in a row). `_onHoldLifecycle` therefore disarms the live hold on a
429 ping and reopens the re-arm gate; the persisted intent stays, and the next
main-line turn re-arms it.

A ping no longer replays the captured `authorization` bearer. An OAuth token
lives ~8h and the CLI refreshes it only on a turn, so the header snapshot taken
at the last forwarded turn goes stale on exactly the idle seat a perpetual hold
exists for — measured, that struck out a hold overnight and left it dead for ten
hours. `wire/claude-auth.js` re-reads the CLI's current token at ping time
(credentials file, else the login keychain), gated on the `sk-ant-oat` prefix so
an API key or a codex entry keeps the header it came with. A token that cannot
be read or is already past expiry DECLINES the ping. A decline (this, a 408/429/5xx,
a transport error, or a session no seat record owns) spends neither a strike nor
the timed hold's ping budget; the prefix stays due (a non-200 never restamps the
ledger) and the next tick retries until the window closes on its own. A
`max-pings` disarm, like a `failures` one, reopens the re-arm gate
(`_onHoldLifecycle` in session-manager.js clears `_holdRearmed`).

The strike budget therefore bounds waste per TURN, not per launch — and NOT
because a turn proves the credential works: a 401'd main-line turn emits
`turn.completed` too (the tee is built for any non-SSE `/v1/messages` POST
regardless of status) and the re-arm probe does not inspect it. The bound holds
because a re-arm needs a main-line turn at all: an idle seat with a dead
credential earns none, while an actively-used one burns two replays per turn
until the operator notices — which they will, because their own turns are
failing alongside.

Arming either one clears the other, as does an explicit disarm — a seat must
never carry both. After an app restart a perpetual hold re-arms at startup
(`_restorePerpetualHolds`), and `_bindHeldSessions` binds the seat into
wire telemetry, so the payload carries the hold and `wire:hold` off
disarms it before the seat's first turn. The binding follows the seat: create rebinds or forgets it (`_bindHold`), SessionManager's drops and `session:forget` forget it (the spawn-failure rollbacks, `sweepReviewerGraveyard` and the scratch-clone retire rely on create's rebind), and a rename moves it (`WireTelemetry.renameSession`), so a new seat reusing a name never arms the old conversation. For a timed hold the first main-line wire turn
re-arms the remaining window — retried each turn until the warm-gated
`arm()` accepts (a strict once-per-spawn guard would silently re-lose the
hold on a first-turn decline). Failure-disarm detection keys on the
disarm event's machine-readable `cause` field (`'failures'`), never the
human `reason` string. Residual gap, accepted: a timed-hold session that stays idle
across the restart has nothing to warm-gate against, so it sits cold
until its next organic turn. Operator-facing lifecycle (disarms, ping
failures) logs to clodex.log under `keepwarm`; the per-ping firehose
stays in the shadow log. The same three events — an ok ping with its
outcome (warm hit or cold re-cache, tokens, TTL slide), a failed ping,
and the disarm — also broadcast a `keepwarm` ipc-message row into the IPC
traffic tab. Skipped ticks get no row: the poll runs every 60s and
declines most of them, so a row per tick would be noise, not signal.
- **Spill filing** (wire/spill.js → session-manager `wire.on('spill')`): shadow records `wire-spill` per filed body, a prose spill gets the agent a `[clodex] … filed at …` notice on its next prompt while an intent body gets no notice and its transcript stand-in is the intent head followed by a runtime note (the first two bodies of a session are exempt and ride in full), and the filing also lands as a `spill` ipc-message row in the IPC traffic tab (`clodex → <agent>`, with the file path clickable) so the operator sees every spill without reading the shadow log; the transcript keeps `<head> [<title> — ]<size> filed at <path>` in the body's place, the same path, and clodex.log's `intent` line names it too. The tee holds `task add/respec/reject/done`, `dm`, `sub` and `shout`; a `context compact|clear|reload` handoff is never spilled, because a body the triggering action discards is never carried forward, so there is nothing to save.
- **Prompt regeneration** (session-manager `_handleContextIntent` clear arm, `_compactRegen`): shadow records `prompt-regen-at-clear` {agent, bytes} when a `[agent:context clear]` on a seat with a pending instruction change cold-respawns it on a regenerated prompt, and `prompt-regen-at-compact` {agent, bytes} when a compact summary landing on such a seat respawns it with `--resume` and a fresh bake; bytes is the regenerated realIpc size. `prompt-refresh-error` {agent, error} when the predicate could not assemble the prompt.
- **Spill-stub cut** (wire/spill-cut.js): shadow records `wire-spill-cut` (agent, reqId, lines/blocks/messages/placeholders counts; `placeholders` is the subset of `messages` — pointer-only, no head to render — kept as a third-person placeholder behind a `role:"system"` row rather than dropped) per edited request, plus `wire-spill-cut-error` (agent, reqId, error) when the editor throws and the request is forwarded uncut; one `intent` line each in clodex.log, no PTY injection. An expanded body stays expanded on later requests until a cold boundary (session id change, compact completion, or an idle the cache did not survive (warmth store says not-warm; an unknown verdict keeps the set)), and only the first two bodies after a cold boundary are ever expanded; a Clodex restart is not a cold boundary: the set is persisted per agent in userData/wire-spill-shown.json and reloaded with its lastAt, and the event carries `sticky` and `expanded` counts.

## 7. Wirescope window & settings

`openWirescopeWindow` (main.js) hosts the proxy UI in a hardened
BrowserWindow (`contextIsolation:true, sandbox:true` — it loads external
content, unlike the main renderer). Settings: `proxyEnabled` (default on),
`proxyUrl`, `wirescopeDir`, `wirescopePort`; per-session persisted:
`stripLevel`, `autoCompact` (opt-out only), `proxyAgent`. The
`[wirescope:*]` spawn directives are **not handled in this repo** — they
are a proxy-side concept; the nearest in-repo trace is the supervisor's
`WS_OMIT_DEFAULT=useremail` env default.
The bundled wirescope removes the CLI's "no visible output" line from every
request an agent's main conversation sends, as a live request or in its history.
Only a text block of a user message that is exactly the line goes; quoted
copies, tool results and assistant text stay. A line that is the only content
of its message is forwarded unchanged and counted `refused`. Subagents, side
calls and token counts are not changed. A changed form of the line passes
unchanged and is counted.

## 8. Main-process stall line (loop-stall.js)

Both hosts run `createLoopStall` from engine.js, always on: a 500 ms
unref'd timer whose lateness is measured on a monotonic clock. A tick
1000 ms or more late writes `[loop] main process blocked for <ms> ms
(ended <ISO time>)` at warn level to clodex.log; over 60 s the wording is
`blocked or suspended`, since a laptop waking from sleep leaves the same
gap. At most one line per 10 s; stalls in between ride on the next line as
` +<n> more, longest <ms> ms`. When known, the line also names what ran:
`; work: <label> <ms> ms` is the synchronous section with the most time of its
own since the previous tick (100 ms or more), and `; in flight: <labels>` lists
seat spawns and seat ends open during that time. Labels: `ipc <channel>` (the
part of a handler before its first `await`; `sidebar:meta` also labels its team
pass), `ticket watchdog`, `roster prune`, `seat spawn`, `seat end`,
`ctx watcher close`, `ps snapshot`, `git (sync)`. A stall with neither part
came from unlabelled code. A seat spawn or seat end over 500 ms also writes
`[session] seat spawn took <ms> ms`, which is elapsed time, not blocked time.
A peer's `socket hang up` or 5 s timeout
against this host at the same moment means the main process could not
answer, not that the network dropped it.

## Invariants (do not break)

- Branch on the JSON body, not the HTTP status, for every action endpoint.
- `/_compact` is a bake: on `!ok`, resume the ORIGINAL transcript.
- Strip cap never retracts; strip intent reconciles every tick.
- Autocompact requires wire-stamped `atPrompt`; the headroom band must stay
  TTL-relative.
- The managed wirescope outlives the GUI; adopt (ours: replace once at launch), never double-spawn;
  vendor-bump restart at most once per launch.
- Nothing that reaches a peer carries capabilities, nor base/sessionId unless
  `CLODEX_WIRESCOPE_PUBLIC_URL` is set.
- Keep-warm persistence carries the hold INTENT only (`holdUntil` for a
  timed hold, `keepWarmAlways` for a perpetual one, never both); request bytes
  and auth headers persist only in a perpetual hold's 0600 `HoldEntryStore` entry.
- Ops log stays coarse and never throws.
- Statusline heredoc bytes are pinned; headless still writes the
  side-channel.
