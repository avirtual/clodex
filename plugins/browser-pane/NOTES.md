# browser-pane — facts the code cannot carry

Lifted from the spike (`tasks/browser-pane-spike/`) and the design
(`tasks/browser-pane-design/DESIGN.md`). The plugin's `.js` files carry no
comments; these entries do that job, keyed by file and symbol.

## driver.js — withTimeout

`executeJavaScript` never settles when the document is replaced mid-call. Every
page call is raced against a timeout (8 s for scripts); `child.js` retries a
read once when it times out (null).

## driver.js — armIdle

Idle means: not loading, no in-flight XHR/fetch/document request (CDP Network;
WebSocket, EventSource and Ping excluded; streams, long polls and learned
chains are background, see the age rule and learned background below), and no
DOM mutation, all held for `quietMs`. Lifecycle events are recorded but not
trusted: pushState transitions fire none.
An absent `worldId` runs the probe in the main world and is for harnesses only;
production passes `scripts.ISOLATED_WORLD`.
Poll keys with equal counts are listed by key, and a tie picks the lexically
first key's cadence for `everyMs`.

## driver.js — act

Arm the idle wait **before** acting. A click or Enter can send its XHR
synchronously, before an after-the-fact listener exists, and the wait then
returns on stale DOM.

## driver.js — pinSessionCookies

Spike Q1: without re-saving session cookies with an expiry, every tested site
was logged out after a relaunch, even on a `persist:` partition. Pinned cookies
carry an expiry, so they stop being session cookies and do not retrigger the
`changed` listener. `__Host-` cookies keep `secure`, `path=/` and no domain.

## page-scripts.js — READ_TEXT

Readability-style heuristic, no library: prefer `main`/`article`/`[role=main]`,
else the block with the most non-link text. `innerText` on a detached clone has
no layout, so the clone is attached off-screen to keep line breaks.
`select` is dropped from the text: its options are listed with the element, and a
month dropdown's ~80 options filled the 1,200-char text head. Data tables become
one line per `tr`, cells joined by ` | `, empty cells kept so a value keeps its
column. A table holding another table or a cell over `LAYOUT_CELL_CHARS` (400)
is layout and keeps its normal rendering.

## page-scripts.js — READ_INTERACTIVE

Numbers are stable per service and site: the child keeps `svc.numbers`
(stored key → number), `nextN` and `volatile` per origin (see `numState`), passes them into the
script, and merges back the keys the script assigned. They reset on `forget` and
window close. Every read rebuilds `window.__cxEls`
(n → WeakRef) and `window.__cxKeys` (n → stored key) in isolated world 4242, so
the page cannot reset or forge them; `data-cx` is only a mirror, cleared from
the previous elements first. Several live elements with one key get
`key#<ordinal>|<context>`: the context is the text of the element's own block,
the highest ancestor holding no other element of that key, counters and clocks
masked, 40 chars (row/section text or the preceding heading only when that
block is the body or has no text); the ordinal breaks ties of identical context
only. A retired twin therefore never hands its number to the next one, and
`verify` reruns the same rule over the live twins, so a changed block is
`ambiguous`, never re-pointed. An act runs `CHECK(n, storedKey)` first: on a fresh document the
child restamps once; an element that no longer yields its stored key, or a
vanished number whose base key is still on the page, is refused `AMBIGUOUS`.
A clickable wrapping exactly one input/button/select/link is not listed. Open
shadow roots are walked. Identical link repeats (nav duplicated in mobile menus)
are listed once. Controls under a modal's backdrop (`covered` from
READ_INTERACTIVE) are hidden from the default read but keep their number; `--all`
prints them, and a click on one is refused by the COVERED check, not by the listing.

Beyond the standard controls, `a` without href, `[onclick]`, `[tabindex]` not
-1 and pointer-cursor elements are numbered as `clickable`. The pointer test
costs a `getComputedStyle` per element, so it is capped at `POINTER_SCAN_MAX`
(3,000) elements in document order; past that only attribute-marked clickables
are found. A pointer element whose parent is also pointer inherited the cursor
and is skipped. A clickable with no standard control inside suppresses
clickables below it (a row is numbered once, not per cell); one that contains a
standard control is a page wrapper (`<div onclick=closeMenus()>`) and does not,
unless it is a `tr` or `[role=row]`.

## keys.js — learnVolatile

Key = `kind \0 label \0 href`, href origin-relative, hash dropped, volatile
params removed, the rest sorted. Well-known volatile names, plus `t`/`ts`/
`time`/`timestamp`/`rand`/`r`/`v` with a 9+ digit or 16+ alnum value. A param
is learned only from two reads of the same document URL (equal after dropping
already-volatile params, the candidate included), so HN's `p=` and `id=`,
which change only between pages, are never learned. The functions are inlined
into the page scripts with `toString()` (`PAGE_SOURCE`), one implementation.

## page-scripts.js — FIND_TEXT

Own text only (direct text nodes, plus the value of input buttons). A hit's
candidate is its closest `STD_SEL` element, else its nearest plain clickable when
that is a row or its whole label is the hit text; a control the read folded into
an identical link is skipped. Candidates are keyed by `storedKeysOf` over the same item
set `READ_INTERACTIVE` collects (`collect`), so a later read gives them the same
numbers. A hit with neither (X post text inside a `tabindex` article) is listed
as `[–] … (not clickable)` and never placed. A candidate whose key's number is
still stamped on another connected element is returned unnumbered (`twinText`):
re-pointing it would let an ordinal shift aim an old number at the next row. An exact own-text match outranks
substring matches: one exact is the target, several are the only ones listed.
A control's `aria-label`/`title` is tried only when no visible text matched at all, and the reply then
says `(matched by label)`; a visible-text hit never widens to names.
Run 13: the substring list numbered "Show more" and post text with numbers the
next read never used.
A `--text` act stamps the page on demand (`textTarget` → `stampPage`), so only
numbered acts need a read first.

## child.js — run

`app.setPath('userData')` and `('sessionData')` run before anything else: the
default userData is the parent's Chromium profile, and two browser processes on
one profile corrupt it. A `window-all-closed` listener keeps the child alive
when the last window closes. `console.log` goes to stderr so stdout carries only
protocol frames. stdin EOF means the parent is gone: pin cookies and quit,
capped at 2 s.

## child.js — openService

Stripping ` Electron/…` and ` Clodex/…` from the user agent makes it a plain
Chrome UA. With it, Google's refusal is an explicit `/v3/signin/rejected` page
rather than the Lite-flow dead end (spike Q1).

## driver.js — emulateFocus

Measured in T3 (Electron 43): in a window shown with `showInactive()`, synthesised
`sendInputEvent` mouse and key events reach a `data:` page but never reach an
`http:` page (no `mousedown` at all) until `Emulation.setFocusEmulationEnabled`
is on. It is re-sent before every act, since a navigation can swap the renderer.

## driver.js — S

`sendInputEvent` fires `before-input-event` / `before-mouse-event` synchronously
inside the call, so a module-level flag set around it marks our own events. CDP
`Input.dispatchKeyEvent` bypasses `before-input-event` entirely, so the filters
cannot be proven against keys from this seat; real OS keys take the native path.

## driver.js — click

`getBoundingClientRect` is in CSS px and `sendInputEvent` takes view DIPs, so
coordinates are multiplied by `getZoomFactor()`. CDP `Input.dispatchMouseEvent`
takes CSS px and needs no scaling.

## driver.js — typeText

Per-character `keyDown`/`char`/`keyUp`, not `insertText`: `insertText` fires no
key events, and keyup-driven widgets (debounced auto-submit, typeahead) ignore
it. Characters outside the BMP fall back to `insertText`.

## page-scripts.js — SELECT

Native `<select>` popups are not drivable by input events. The value is set with
the prototype setter from the isolated world, which bypasses a main-world
instance value tracker (React's), so the page's `change` handler sees a changed
value and fires `onChange`.

## child.js — mutating

When the idle wait times out and the page is still loading (a subresource that
never finishes), the load is stopped before the login probe runs:
`executeJavaScript` waits for load in both worlds, so without the stop every later
`read` times out and the probe sees nothing. For an act the stop runs only if the
main frame committed during the act: stopping an uncommitted navigation would
cancel a slow form POST the server may already have processed.

## client.js — OP_DEADLINE_MS

Deviation from DESIGN §3.4 (50 s / 90 s), which predates `open` being gated.
`open` worst case: gate 60 s + load 25 s + idle 15 s + probe 8 s ≈ 108 s → 110 s.
Acts: gate 60 s + FIND 8 s + idle 15 s (+≈3.5 s overrun) + probe 8 s ≈ 95 s, plus
`withChange`'s baselines (2 × 2 s + 0.3 s), target state (2 s) and late watch
(3 s + a last 2 s snapshot and 2 s target read) ≈ 106 s → 110 s.

## child.js — mutating (pendingNav)

`svc.doc !== docAt` proves a main-frame commit, not that no main-frame
navigation is still pending: an interstitial that auto-POSTs after committing
(3-D Secure, SAML, "processing payment") would be cancelled by the stall stop.
`svc.pendingNav` is set on a cross-document main-frame `did-start-navigation`
and cleared on `did-navigate`, a main-frame `did-fail-load` /
`did-fail-provisional-load`, or `did-stop-loading`; no `wc.stop()` while it is set.

## child.js — routerFor

One `will-download` handler per partition. Waiters match by URL against
`getURLChain()` (redirects included), else the oldest URL-less waiter from the same tab's webContents.
A download with no waiter is the operator's: it lands in the service's default
folder with no dialog. `setSavePath` must be called synchronously in the handler
or Electron shows a save dialog.

Electron 43 fires `done` synchronously inside `item.cancel()`, so `once('done')`
is attached before any cancel, and every refusal (`stopWith`: too large, timeout)
rejects the waiter and sends `download-lost` itself, before `cancel()`, instead
of relying on `done`: a waiter whose `w.done` never settles holds the service's
`serial` chain, and every later op on it times out. The cap is `DOWNLOAD_MAX_BYTES` in replies.js (the refusal text quotes it).

## child.js — opScreenshot

`capturePage` can return an empty image when the window is hidden or minimized;
CDP `Page.captureScreenshot` is the fallback.

## engine.js — removePartition

`persist:<service>` lives at `chromium/Partitions/<service>`: service names are
`[a-z0-9-]`, so Electron uses the name verbatim. A service name is `<profile>[:<tab>]`; the
partition, numbers dir, downloads dir, storage record and denylist scope are per PROFILE (a `:` never
reaches a path); the window, lease, hold and a seat's read state are per TAB; bare `close <profile>`
closes every tab of the profile. A subagent's tab is stamped with its `<seat>/agent` identity at
open; only that identity or the main agent closes it. Two tabs open on one origin keep separate in-memory number maps
and the last flush wins on disk, so a number holds across tabs only through each tab's own read.

## child.js — clickWatched

A click carries a URL-less download waiter into the service's downloads folder
(or the `--to` folder the scheduler resolved inside the seat's cwd), so a download
it starts is named in the reply with its full path, size, type and source URL. A `window.open` that shows a PDF
is saved through the router and the view goes back. The idle wait stops as
soon as either happens (the PDF viewer never reports idle). Waiting on the
file is capped at `CLICK_DOWNLOAD_MS` (5 s) to stay inside the 110 s click
deadline; past it the reply says `still downloading`. The PDF popup's load and
the way back bump `svc.doc` twice; `navOf` reads that as the same page when a
download landed and the URL is unchanged (e-bloc `click --to` said
`navigated → page=4…` for the page it was already on).

## child.js — withChange

Every act snapshots `document.body.innerText` (`PAGE_TEXT`, main world) before
acting and again after the idle wait; `changedRegion` reports the lines between
the common prefix and suffix. Each snapshot is capped at `SNAP_MS` (2 s), not
the 8 s script timeout, so the snapshots stay inside the 110 s act deadline.
A cross-document navigation, a download or a popup skips the after snapshot; an
in-page (pushState) navigation keeps it, since no new document replaces the text.
Two baselines `BASELINE_GAP_MS` (300 ms) apart: lines that differ between them
change with no action (clocks, "updated 3s ago") and are compared by their
digit mask (`tickersOf`), so a SmartThings tile clock no longer passes for the
click's effect. 300 ms misses most ticks of a 1 s clock, so `H:MM:SS` tokens are
masked in every comparison as well. When the first after-snapshot shows nothing,
`settleChange` re-snapshots every 500 ms for up to `LATE_CHANGE_MS` (3 s): a cloud
round-trip flipped the SmartThings AC tile ≈1 s after the idle wait returned.
Only click and select take that watch (`lateMsFor`); type and key settle on the
first snapshot, their reply being `value now` or the key itself.
A click also diffs the target's and its tile's (`TILE_SEL`) aria-label,
aria-pressed, aria-checked, aria-expanded, class and value; class tokens matching
focus/hover/ripple are focus noise from the click itself, and a class-only diff
does not end the watch early. `TILE_SEL` is `BOX_SEL` (the row list `contextOf`
uses) plus `[role=button]` and `[class*=card]`; `[class*=tile]` matched `subtitle`.

## child.js — routerFor (dedupe)

After an agent waiter's download lands, it is hashed (sha256) only when a
same-size regular file already sits in its folder; on a match the new file is
deleted and the reply names the existing one (`same as`). Operator downloads
are never deduped. Hashing is synchronous in the child's main process.
`keepOrFold` never folds a waiter with a `nameHint` (`download --as=<name>`
asks for that path) or one marked `abandoned` (`settleDownload` gave up and
the reply already named the planned path, or `clickWatched` returned).

## child.js — listenersOf

`inspect` reads listeners through the attached debugger: a main-world
`Runtime.evaluate` of the element's `data-cx` mirror gives an objectId for
`DOMDebugger.getEventListeners` (depth 0). Elements inside shadow roots are not
reachable by `querySelector` from the document, so they read `unknown`. Up to
four ancestors are probed for a click/mousedown/pointerdown/mouseup listener
when the element has none of its own.

## read-format.js — chromeStrip

`READ_TEXT` keeps `CHROME_SEL` landmarks (nav, header, footer, aside and their
roles) and prefixes each of their text nodes with `CHROME_MARK` (`\u0001`), so
a chrome line starts with the mark; `formatRead` removes every mark. Only
marked lines are stripped: e-bloc's "Suma de plată 335,90 Lei", repeated at
the top of a same-URL re-read after an expand click, was cut as chrome when
any common prefix counted. Mixed lines (chrome inline in body) do not start
with the mark and stay.
Lines are compared trimmed with blank lines skipped; a common top or bottom run
counts only at `CHROME_MIN_LINES` (3) and is capped at `CHROME_MAX_LINES` (40).
When the common runs cover all of the new text (same page), nothing is stripped.

## scheduler.js — runRead

The strip base is the seat's previous read of the service on the same origin.
Re-reading identical text reuses that read's base, so `--page=2` paginates the
same stripped text as page 1. The leading title line (`READ_TEXT` prepends
`document.title`) is kept out of the comparison: titles differ per page and
would otherwise end every common prefix at line 1. `--all` and `--links` skip it.

## scheduler.js — attachBudget

Claude Code attaches any `@path` in a reply to the agent's context; runs 12–13 cost
≈13k tokens of reads plus ≈1.5k per screenshot, re-billed every later turn. Measured
e-bloc pages (600–700 tok) and filtered reads (100–250 tok) fit the 1k default.

## child.js — loadingOf

`svc.watch` is an `armIdle` handle armed at the first `open` and never waited
on. A read is loading when `wc.isLoading()` or a non-skipped request has been in
flight over `LOADING_INFLIGHT_MS` (300 ms). `READ_TEXT` also counts visible
`BUSY_SEL` elements (`.loading`, spinners, `aria-busy`); either signal marks the
reply `still loading`. A `role=progressbar` with `aria-valuenow` (a storage-quota
meter) counts only when animated or under `aria-busy=true`; one without
`aria-valuenow` (indeterminate) always counts. The action idle rules in driver.js
don't use this scan.

## page-scripts.js — DEEP (vis)

Visible means a non-zero box that intersects the document (scroll offsets
added, against `max(scrollWidth, innerWidth)` × `max(scrollHeight, innerHeight)`),
computed opacity not `0`, no `clip: rect(0…)`/`rect(1px…)` or `clip-path:
inset(50%|100%)`, and not a ≤1×1 box with overflow hidden. e-bloc parks its
Highslide spinner (`a.highslide-loading`, "INCARCA...") at `top:-9999px`; before
this rule every read said `still loading`. The busy scan, the element list,
`FIND_TEXT`, `INSPECT` and `LOGIN_PROBE` share it. The rule is per element:
opacity or clip on an ancestor is not seen. When an ancestor scrolls
(`overflow` auto/scroll with overflowing content — app layouts with
`html,body{overflow:hidden}` and a scrolling `#app`), the box is tested against
that scroller's content range instead of the document: there `scrollY` stays 0
and the document is one screen tall. The walk stops at `document.scrollingElement`
(the body in quirks mode, where `body{overflow-x:hidden}` makes it look like an
inner scroller and would count the window scroll twice); the document range is
measured by that element. A scroller must itself be placed, so the children of a
scrolling drawer parked off-screen stay hidden. A `position:fixed` element is
tested against the viewport, since no scroller moves it; so is a descendant
of a fixed container that is not inside a nearer scroller. Scroller lookups are
memoised per script run.

## page-scripts.js — OVERLAY

`screenshot --numbers` restamps the page, draws one fixed container
(`OVERLAY_ID`) with a badge per numbered element visible in the viewport,
captures, then removes it (`OVERLAY_OFF`). It waits two animation frames,
capped at 150 ms since a minimised window may never paint.
An element whose box is 1 px or less in either direction, or that fails `vis`,
gets no badge; its number goes in a bottom-left legend (`not drawn: [23] [41]`).
X's hidden "New posts are available" button drew a badge over "Following".
A text-sized box tries five slots in order: left, above, right, below, then a
superscript whose bottom edge sits 1 px above the box top. One predicate gates
every slot: it is blocked when it leaves the viewport, overlaps another numbered
box (not one that contains this one) or a placed badge, has text under its
mid-height, or has media (`img,svg,canvas,video,picture` or a background image)
at any of three points (left third, centre, right third) per `elementFromPoint`.
One centre sample let badges land on the MasterCard logo between glyphs. Overlaps
of 1 px or less do not block, so a row wrapper that starts at the box's left edge
a pixel higher leaves the above slot free (X ad name rows). With all five blocked
it scans right of the box, shifted up to its own width; with that blocked too the
badge sits inside the box at its top-left. Block rows and media boxes keep the
inside placement nudged `BADGE_NUDGE_PX` left. Any final placement that hits a
placed badge moves below it ("18 7" on apometre). Left-of placement covered the
end of the previous inline link ("[20]Mo[21]Tabletă").

## page-scripts.js — TABLES

One snippet renders data tables as `cell | cell` rows for both `READ_TEXT` and
`PAGE_TEXT`, so an act's changed region reads like the read. `PAGE_TEXT` inserts
its body clone into the live document, so iframes, objects, embeds and media are
removed from the clone first: a cloned iframe would re-request its `src`. A trailing
image-only cell keeps its slot as a trailing `|` (innerText trims the space).

## read-format.js — elementStrip

Compares the stored keys the read carries (`keys: n → storedKey`): a line is
hidden when the previous read listed the same stored key and the element sits
inside a chrome landmark (`chrome`, from `READ_INTERACTIVE`); body elements are
never hidden. Without keys it
falls back to the line text minus the number, `t=`/`_=`/`ts=` digits blanked,
under the same number. Form controls are never hidden, and at least one line always stays.

## scheduler.js — runRead (element strip)

The element base is the previous read of the service on the same origin and a
different URL (hash ignored); a re-read of the same URL shows every element,
except `--page>1` of an unchanged page, which reuses page 1's base so the pages
line up. The chrome strip skips a read on the same path whose text is within
`IN_PLACE_LINES` (2) changed lines of its base, so a one-line in-place change
is not reported as a stripped header.

## driver.js — armIdle (age rule)

`blob:` and `data:` requests are never counted: X keeps four `blob:` fetches
open and idle never settled. A request still open after `STREAM_MS` (8 s) is a
stream or long poll: it leaves `size()`, the idle wait and the `loading:` count,
and is counted by `background()` (shown in `read --all` only).

## driver.js — armIdle (learned background)

`learnOf` keeps, per webContents and until the next `did-navigate`, the
method+origin+path keys whose request was held at least `CHAIN_HELD_MS` and
reopened within `CHAIN_GAP_MS` of its end, `CHAIN_RUN` times in a row (each end
credits at most one send, so a burst after one slow request is one link); those
requests count in `background()`, not in the idle wait. Apart from learned
chains, a request whose key also holds a request open longer than `STREAM_MS` (found in
the wait's map or the learner's `open`, so an unseeded `act` sees it) is
background too, until that request ends: Google Drive opens its
`multi-watch/channel` long polls 1.2 s, 11.2 s and 12.2 s into a load and none
ends within 135 s. The probe keeps the
elements it saw churning in a `WeakSet` on the probe world's global, and later
probes on that document ignore their mutations unless a node is added or
removed outside them. `body`, `html` and any element containing another hit
are never learned: `inKnown` walks ancestors, so learning one would exempt the
whole subtree. Known false idle: a sequential same-path chain of slow
requests (paginated or GraphQL calls of 1 s or more, back to back) is learned
after two links, and an act whose only effect is inside an already-ticking
element reads as quiet; a request the act causes on a key that also holds a
request stuck open over 8 s is not waited for. Mitigation: `wait --for="<text>"`. `waitIdle` seeds its
map from the requests the learner saw open, so it agrees with `loading:`.

## driver.js — armIdle (watch reset)

`reset()` clears the in-flight map; `child.js` calls it on every main-frame
`did-navigate`, so a request of the previous document that never finishes is
not counted as loading forever. `fired.lifecycle` keeps the last
`LIFECYCLE_MAX` (64) events, since `svc.watch` is never detached.

## driver.js — watchNet

The watch's `armIdle` gets a `tap` and an inert learner: it never feeds
`learnOf`, so with no `svc.watch` attached it learns nothing either. It matches
`<s>` against origin+path only, so a seat cannot probe a query value by
substring. A held service (or held profile sibling) is refused because the
watch would list the operator's own browsing; `opIdle` passes `shouldStop`, which checks
every tab of the profile: a takeover, or a sign-in hold started by a read or
act on a sibling tab, cuts the watch short.

## child.js — opOperatorOpen

An `open` with `operator: true` has no seat and takes no lease: it opens or
reuses the window, dispatches `takeover` before loading so the service is
`held` (reason `takeover`) the whole time, and the input filters stay off. The
engine reports a held/takeover service as `operator: true` in `status` and
`services.list`. An agent seat with queued, in-flight or waiting work on the
service (`activeSeat`) refuses the open.

## engine.js — handOver

Order is grant, then child `handback`, then one `inject`. The lease goes to the
seat before the hold ends so no other seat's queued command takes the window in
between; the inject is last so the seat's first `read` finds the window idle.
`lastCmdAt` is the grant time, so the usual 5-minute expiry applies if the seat
never acts. plugin-api.md offers no `host.intents.granted` query, so the
missing-grant suffix is not sent.

## renderer.js — clickActionFor

Segment click: no windows does nothing, one calls `show` (the engine's
`pickShown`), two or more open the plugin's own fixed `<div>` picker (no
popover primitive in `rhost.ui`), closed on Escape or an outside mousedown.

## child.js — barNav

The bar (`bar.html`, the window's own webContents) talks to the child only by
`console.log`: `cxb:takeover`, `cxb:handback`, `cxb:back`, `cxb:reload` and
`cxb:go <typed text>`. Typed text gets `https://` unless it carries a scheme
(`urlpolicy.typedUrl`), then `checkOpenUrl` and the policy. Bar actions run
only while the service is `idle` or `held`, through `serial` so they never
overlap an agent op, and stamp `svc.lastInput` so an agent's quiet gate waits.
The bar sends no `operator-nav` itself: see `operatorNav`. `driver.installFilters` sits on the page view's
webContents, not the bar's, so typing in the address bar is never filtered.
The bar's own `before-input-event` stamps `svc.lastInput`, so an agent's quiet
gate waits while the operator types a URL.

## child.js — policyDenies

The one denylist check, called from every navigation path: agent `open`,
`opOperatorOpen`, the address bar, `block` (`will-navigate`, `will-frame-navigate`, `will-redirect`,
also attached to every allowed popup via `guardPopup`), both
`setWindowOpenHandler`s, `viaUrl`, and the per-partition `will-download`
router. The child gets the lists with every `open` (`args.policy`) and with the
`policy` op the engine sends on a Settings save. Repeats of one URL within
1 s send one `denied` event. `block` records the refused URL in
`svc.blockedNav`, so a redirect refused during an agent open reads as the
refusal text, and `viaClick` races `w.done` so a refused download does too.

## urlpolicy.js — compilePolicy

`host` matches the host and its subdomains on any scheme and port; `*.host`
subdomains only; `host/path/*` a path prefix, `host/path` the exact path;
`http://` or `https://` pins the scheme; `!` makes an allow exception, checked
across both lists before any deny. Host compare is case-insensitive (WHATWG
host parsing), path compare exact-case. Ports, IPv6, `@`, `\`, `?`, `#` and inner `*`
are rejected. A trailing dot on the URL host is dropped before matching, and
the path is compared raw, percent-decoded and dot-segment-normalised, so
`example.com./` and `/%61dmin/` cannot slip past a rule. An allow exception
matches only the normalised decoded path, so `/ok/..%2Fadmin/` is not inside
`!host/ok/*`. A pattern host may end in a dot. 200 patterns per list, 512 chars each; blank lines are dropped.

## child.js — numState

Numbers are kept per origin in `svc.origins` (`ORIGINS_MAX` = 8, least recently
used dropped first); `svc.num` is the active entry. A SmartThings sign-in detour
used to wipe e-bloc's numbers. A number the active origin never assigned is
`NO_ELEMENT`, never another site's element. `listed` holds the numbers a read
has shown, so a number first assigned unlisted (out of `--main` scope, past the
cap) is new when a read first lists it.
Each origin entry (`numbers`, `nextN`, `volatile`, `listed`, `savedAt`, schema `NUMBERS_SCHEMA`)
is saved by `saveNumbers` to `<cxb-data>/numbers/<service>/<origin slug>.json` at most
1 s after a merge, and on window close and shutdown; `numState` loads it the first
time it touches the origin, keeping `savedAt` (else the file mtime, for files
saved before `savedAt` existed) as `restoredAt` so the first read
says `numbers restored (saved …)` instead of `first read of …`; at most `ORIGINS_MAX` files per service, oldest mtime
deleted. After a host reboot e-bloc's PDF link number became the payment button's.
Persistence only keeps numbering continuous; `genRefusal` is what voids a stale
transcript: the child mints `gen` at start, reads and `pageInfo` carry it, and a
number act or inspect whose seat's last read carried another gen is RESTARTED even
when the saved map would resolve the number. `--text` targets are exempt.

## keys.js — keyOf

The label part is the whole whitespace-collapsed label up to `LABEL_KEY_MAX`
(400) chars, then `~` and an FNV-1a hash of the rest (`keyLabel`); the shown
line keeps its 60-char clip. With the clip in the key, e-bloc's July and August
"Lista de plată … [Document generat 03.0x.2026]" shared one number after a
month select.
Counts are masked in the key label (`counterMask`): a number next to like,
repost, reply, view, bookmark, posts or followers/following reads `#`. X
renumbered those buttons as counts ticked (248→250 likes read as new [150],
retired [98]). A bare amount ("19,486") is not a counter. A button or link in an
`article` whose label is only counter words and counts is keyed by its action
word and the post's permalink (`a[href*="/status/"]`, else the `time` link), so
"Like" and "1 Like. Like" share a number. The article itself, or a clickable in one
with no action word, keys as `article <permalink path>`; every other element inside an
article (neither the action nor the permalink branch) has every number in its key label read `#`: X article labels
carry bare counts ("84 587 3K 88K") that ticked into fresh numbers. `changed:` signatures are masked the same way.

## page-scripts.js — consequentialOf

Labels are folded (NFD, combining marks dropped, lower case) so plată/plata,
ş (cedilla) and ș (comma) match one term list. Terms must stand as whole words:
the e-bloc nav "Carduri" must not read as "card"; so "payment" is its own term.
On links and plain clickables, label, value and aria-label count only up to
`CQ_LABEL_MAX` (40) chars, so a long document title that names a payment
("Lista de plată pentru Bloc M4 …") is not tagged; buttons and submits are never
capped. id/class match only the verbs in `ID_TERMS`: Bootstrap's `card`,
`order-*` and `transfer-list` classes are layout. Text inputs and textareas are never
tagged. A submit's `formaction` or form `action` containing pay, checkout,
order or delete tags it too.
Each category splits into verbs (pay, plătește, delete, ieşire, …), which tag any
element, and nouns (payment, plată, plăți, card), which tag only a button, an
input submit/button/image or a `[role=button]` inside a `form` or carrying
`formaction`, never a document link (.pdf/.xls/.doc or `download`). On e-bloc
the "Lista de plată" links, the "Plati online" nav and the "Suma de plată
335,90 Lei" row were refused without `--confirm`, and agents learned to pass it
reflexively; "Card bancar" is an input submit in the Datorii form and stays tagged.
The publish verbs (`LEAD_CATS`) match only as the whole label, at its start, or after
". " (X labels its Like button "84 Likes. Like"), never with a following hyphen, so
"Latest posts" and "Like-minded" are not tagged. A form action naming pay, order or
delete outranks them ("Trimite" submitting to /plata reads payment).
The sign-out verbs (`SIGN_OUT`) also drive `LOGIN_PROBE`'s `logoutLink`, matched on
text, aria-label and href path, so e-bloc's `<a href="index.php?page=5">Ieşire</a>` reads signed in.

## read-format.js — filterLines

With `blocks` (the text section only), a matched `cell | cell` row brings the
first row of its run of row lines (the header); any other match brings its
blank-line-delimited block, or ±1 line when the block is over `BLOCK_MAX` (8)
lines: X's sidebar has no blank lines, so "Trending in Romania" brings its topic
line. Element lines are filtered one by one.

## child.js — operatorNav

Sent on every main-frame `did-navigate` the agent did not cause, and on a
`did-navigate-in-page` that changes the URL. Agent-caused means `svc.busy` at
commit, or a navigation started while busy (`svc.agentNav`, cleared like
`pendingNav`); a navigation the page starts after the agent's op returned is
reported as the operator's. The cross-document event is sent at
`did-stop-loading`, not at commit: at `did-navigate` the title is still the URL.
`about:blank` is never reported, nor is any navigation while a sign-in hold is
up (`signinHold`): the hand-back line already names where the page ended. The engine's
`createNavNotifier` holds the first event `OPERATOR_NAV_MS` (5 s) and tells the
lease holder once, naming the last URL of the burst.

## read-format.js — redactUrl

A Google sign-in button frame carried `cas=<token>` into a read header. Frame
URLs are host + path only (`frameLabel`). URLs the agent acts on (read `url:`,
`navigated →`, operator-nav, download `from`, open, handback) keep the query
but values of 20+ `[A-Za-z0-9_-]` and params named token/session/sid/auth/code/cas
read `<redacted>`, the fragment too when it is `k=v` pairs.

## page-scripts.js — LOGIN_PROBE

`loggedInHint` scans without the visibility test, so a logout item inside a
closed account menu counts. X `/home` has no visible logout link; its profile
tab and composer are the signal. Any password field on the page suppresses it.

## child.js — retiredOf

`lastRead` is per origin, so returning to a page compares against the last page
read on that origin, not the last visit to this one. `retired` lists the previous
page's numbers whose base key is on this page under another stored key (a twin's
block context differs); `changed` lists numbers on both pages whose line or row
text differs (shared nav and chrome links). Nothing within an origin is evicted:
the `numbers` map and `nextN` are unbounded, `ELEMENTS_MAX` only stops listing,
and `ORIGINS_MAX` drops whole origins.

## page-scripts.js — SCROLL_INFO

Feed items are counted as `article` in the document, else `[role=listitem]`,
else `li`, the latter two under `READ_ROOT_SEL` (the read root), else `body`.

## child.js — scrollCode

`up`/`down` move by `innerHeight − 40` per page, so one line of the previous
viewport stays visible.
`behavior: 'instant'` overrides a page's CSS `scroll-behavior: smooth`, which would
animate the scroll and let the after-measure land mid-animation.

## page-scripts.js — feedPosts

A post is a top-level `article` (one not inside another). Its permalink is the
link holding its own `time`: the linked `time` whose status path starts with the
author's path. On a status page the focal post's time link sits below the quote
box, whose linked `time` comes first. A post quoting its own earlier post has two
such links; the one outside any `[role=link]` card wins, else the last. Without
one it is the first linked `time`, else a status link with no `/photo/N`,
`/video/N` or `/analytics` suffix. X ads have no `time`, so their number is the
article's numbered clickable wrapper (`[1020] clickable "… Ad …"`) and their path comes from
the analytics link with the suffix stripped. X's header has two levels: the name
link and ✓ svg sit in one div, and `@handle · time` in a sibling div. The handle
link has path `/<handle>` and text `@handle`. The name link is the link to the same
path that sits closest to it, because a self-repost's "Ana Lee reposted" link
also points at `/analee`. Ads show `@handle` in a plain span. Text before the
author row is read with a DOM Range, since `indexOf` on article text matches the
name inside "Ana Lee reposted". X puts "Ad" below the header. The time link's
aria-label (`10 minutes`) has the count shape, so the permalink and time units are
skipped. The body is the first `[lang]` descendant (X, Mastodon and Bluesky
mark post text with `lang`). Counts come from aria-labels shaped `<number> <Word>`:
X labels `1058 Replies. Reply` with the exact value while the visible text says
`1K`. A second `time` outside the permalink marks a quote; its block is the widest
ancestor of that `time` that does not also hold the post's own `time`. That block
can hold the outer post's `/photo/1` link, so the quote link is the one with a
different status id. X Article quotes have no status link. Card hrefs on X are
`t.co` or carry utm tags, while the link text shows the real domain
(`From millerandhill.com`). X's "Parody account" label links to `help.x.com`.

## page-scripts.js — clickPoint

X's quote card is a ~500×370 `div[role=link]` with the quoted photo at its centre (run 20):
a geometric-centre click opened the photo viewer. Above 120 px tall, the card is clicked
on its time link or first text line instead.

## site-notes.js — createStore

Writes are serialised per origin by an in-process promise chain only: the
scheduler is the single writer. A second process writing the same file would
race; tmp+rename keeps each write whole but one of them is lost.

## site-notes.js — screen

The filters (intent, URL, credential words, account-like numbers) are
best-effort, not a security boundary: notes live under the same user as every
seat, and surfaced bodies are quoted and labelled as unverified data.

## scheduler.js — RESTRICTED_OK

An allow list, not a deny list: a verb added to `SUBCOMMANDS` is refused on a
restricted service until it is put here (`test/browser-pane-restricted.test.js`
iterates the verbs). `submit` and `pump` both check it, so a command queued
before the switch went on is refused when it leaves the queue.

## child.js — followLink

On a restricted service `opAct` hands every act to `followLink` before focus
emulation, the quiet gate or any input dispatch. A link is followed with
`loadIn`, the body `opOpen` uses, so the denylist, the blocked-redirect refusal
and the sign-in hold of `mutating` apply as for `open`. What counts as a link
is decided by the `FIND` record only (`tag === 'a'`, `href` scheme http or
https); a span inside a link is its own record and is refused. A ⚠ link is
refused whatever `--confirm` says. `svc.restricted` arrives with every `open`,
operator open and `policy` op, and `restrictedAct` also reads the `restricted`
the engine adds to every act and download frame: a switch ticked while a cold
browser's first `open` is in flight sends no `policy` op. A link whose href
differs from the page URL only by its `#…` part is refused.

## engine.js — onRestricted

The notification is once per profile per app run (`restrictedNoticed` is never
cleared, not even on child exit); later refusals send the `bar` op, which
only sets the window bar text.
