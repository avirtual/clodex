# Files a seat references, over the phone-access server: contract

Purpose: let a client that cannot open local paths (ClodexApp on iPhone, the web
host in a browser) discover and read the files an agent's transcript points at —
spilled intent bodies, context handoffs, spilled inbound messages, tool-touched
files. Written by the Clodex lead with the clodex-ios lead (2026-09-21); the
Clodex side implements it in `engine.js` / `remote.js` / `session-manager.js`,
the app side in ClodexKit. Both sides build against this file.

## What exists today (Clodex repo, reference)

- `POST /api/sessions/:name/query` body `{kind, args}` (`remote.js` `_handleQuery`
  → `remote-wiring.js` `query` → engine fetchers). Same operator-token auth as
  every route. Advertised as `"query"` in `/api/peer/hello` `caps`.
  - `files` → `{ok, cwd, files: Touch[]}` — the seat's tool-touched files
    (`engine.js` `fetchSessionFiles`, `session.fileTouches`).
  - `filePeek` args `{path}` → `{ok, size, mtime, truncated, binary, content, editable, encoding?}` —
    first 512 KB (`file-edit.js` `PEEK_MAX_BYTES`) as UTF-8, `content: null` when
    binary. Reads only under the seat's allowed roots (§3); any other path is `outside`.
  - `fileDiff` args `{path}` → git diff of that path in the seat's repo.
- Four writers put pointers into a seat's transcript, into two directories:
  - `~/.clodex/spill/<seat>/<16hex>.md` — long intent bodies filed by the wire
    tee (`intent-spill.js` `writeSpill`; terminal shows
    `<head> [<title> — ]<size> filed at <abs path>`), and context handoffs
    (`session-manager.js` `_handoffText`, shown as
    `Continue from your handoff: @<abs path>`).
  - `~/.clodex/messages/<seat>/msg-<pid>-<n>.txt` — inbound message bodies over
    3 KB (`engine.js` `spillToFile`, `MSG_SPILL_THRESHOLD`), shown as
    `[agent:from X] Message (N bytes) attached: @<abs path>`; also rejected and
    denied intent bodies (`spillToFile('<verb> (rejected)', …)`). Each also
    gets a durable copy under `~/.clodex/spill/<seat>/messages/`
    (`durableMessageCopyOf`). Images sent to a non-stream seat land in the
    same `messages/<seat>/` directory (`_writeImageFiles`).
- The global SSE `/api/events` already carries `dm-mail {origin}` as a payload-free
  refetch signal (`remote.js` `notifyDmMail`). The iOS app holds exactly one
  stream — this one — and polls the transcript; it never holds a per-session
  attach stream, so anything emitted only on `/attach` does not reach it.

`~/.clodex` above is this host's default; every path in this document is really
`<REGISTRY_DIR>/…` — see the confinement section.

## Changes to the host

### 1. `files` gains `filed`

```
POST /api/sessions/:name/query   {kind: "files"}
  -> 200 { ok: true, cwd, files: Touch[], filed: Filed[] }
```

`Filed = { path, kind, head, bytes, ts }`
- `path` — absolute, `path.resolve`d, byte-identical to the string as it appears
  in transcript text. Never `~`-abbreviated. The client matches these literals
  against transcript text to make rows tappable; a mismatch is a silently dead
  row, so this is the invariant the whole feature rests on.
- `kind` — `"intent"` (wire-tee spill), `"handoff"` (context handoff),
  `"message"` (inbound message spill, incl. rejected/denied bodies, and images
  sent to the seat).
- `head` — one line, ≤ 120 UTF-8 BYTES, cut back to a character boundary
  (never a replacement character): the intent head + title for `intent`
  (`[agent:task add hand] Regenerate the append prompt…`), `handoff` for
  handoffs, `From: <sender>` for messages, `Image #<n> (<type>)` for images.
- `bytes` — body size on disk. `ts` — ms epoch of the filing.

`filed` is newest first, capped at 50 entries INDEPENDENTLY of `files` (one list
cannot push the other out). Entries whose file no longer exists at list time are
dropped BEST-EFFORT: the drop is a stat at list time, so a file removed between
the list and the tap answers `gone`, and that is the ordinary path to `gone`,
not a race the client may ignore. Source: a per-seat in-memory ring appended at each writer (`writeSpill`
callers via the `wire.on('spill')` listener and `_handoffText`; `spillToFile`
call sites), seeded on `create()`/resume by listing the spill dir, the messages
dir and `spill/<seat>/messages/` (each durable copy listed under its
`messages/<seat>/` literal, `literalMessagePathOf`, once) by mtime so a
restarted host still lists earlier filings. A swept `messages/<seat>/` entry
whose durable copy (`durableMessageCopyOf`) exists stays listed, and its
`filePeek` reads that copy under the literal path. Seeded spill-dir entries all come back as `kind: "intent"`, handoffs
included, with the file's first line as `head` (no `[agent:<verb>]` prefix).

### 2. `filePeek` gains a range and hard error codes

```
POST /api/sessions/:name/query   {kind: "filePeek", args: {path, offset?, length?}}
  -> 200 { ok: true, path, size, mtime, offset, length, truncated, binary, content, editable, encoding? }
  -> 4xx { ok: false, code, error }
```

- `offset` (default 0) and `length` (default and max: server's `PEEK_MAX_BYTES`)
  are BYTES. The server clamps `length` and echoes the range it actually
  returned, so the client needs no arithmetic; `truncated` is
  `offset + length < size`.
- `content` is always valid UTF-8, at BOTH ends. An `offset` that lands inside
  a multibyte sequence is moved FORWARD to the next character boundary and the
  moved value is echoed as `offset` (ten `é`, `offset 5 length 5` → echoed
  `offset 6 length 4`); a cut that lands inside one trims the END back to a
  boundary and reports the trimmed `length`. A client resuming from the echoed
  `offset + length` therefore never re-reads or skips a byte.
- `editable` rides every text reply. `false` with `encoding: 'non-utf8'` when
  the returned bytes are not valid UTF-8 (`content` is then the lossy decode,
  with U+FFFD for each invalid byte), or `encoding: 'crlf'` when they contain a
  `\r`; `true` and no `encoding` otherwise. An Edit surface must not offer
  editing on `false`: a textarea round-trip rewrites the line endings or the
  invalid bytes. `writeFilePeek` refuses both cases on the on-disk bytes too.
- `binary: true, content: null` for a file with a NUL in its first 8 KB; the
  client renders "binary, N bytes" and offers nothing. On that reply `size` is
  the real size and `offset`, `length` are `0`, `truncated` is `false`: there
  is no range to advance, so a client must never offer "load more" on it.
- `image` (a media type: `image/png`, `image/jpeg`, `image/gif`, `image/webp`)
  is set when the file's magic bytes name an image. Then `content` is the whole
  file as base64 (or `null` over `IMAGE_MAX_BYTES`, 4 MiB), `binary` is `true`,
  `offset` is `0`, `length` is the whole-file length (`0` when `content` is
  `null`), and the request's
  `offset`/`length` are ignored.
- `raw: true` (a literal JSON `true`) answers any file as a base64 byte chunk:
  `content` holds `length` bytes from `offset` (clamped to `RAW_CHUNK_MAX`,
  1 MiB), `binary` is `true`, `image` is the media type or `null`, and
  `truncated` says more bytes follow; this is how the desktop file tab fetches
  past `IMAGE_MAX_BYTES` for Save… and Open.
- `ok:false` NEVER rides a 2xx: the HTTP status and `ok` agree on every reply
  (200 ⇔ `ok:true`). A client may trust either; a host answering
  `200 {"ok":false,…}` is non-conforming.
- Error codes (machine-readable `code`, human `error`):
  - `outside` (403) — path is outside what the client may read (see 3).
  - `not-found` (404) — nothing at that path. This is also the answer for a path
    INSIDE the confinement roots that was never listed in `filed` (a guessed
    path): confinement decides `outside`, existence decides `not-found`, and the
    ring decides `gone` — in that order.
  - `gone` (410) — path was listed in `filed` for this seat but the file has
    since been removed (the ordinary case for a cleaned-up spill, not an edge).
  - `not-a-file` (400) — directory, symlink, device.
  - `unreadable` (500) — stat/read failed for another reason, including a
    non-traversable ancestor inside a root.
- A `files` or `filePeek` for a name that is not a session answers HTTP 404
  `{ok:false, error:"no such session"}` with NO `code` field, deliberately: a
  client distinguishes 'no such session' from 'file not found' by the presence
  of `code`. If this reply ever gains a code it will not be `not-found`.

### 3. Confinement

A `filePeek` (and `fileDiff`) arriving over the phone-access server may read only:
- the seat's `cwd` tree (resolved; symlinks inside must not escape),
- `<REGISTRY_DIR>/spill/<seat>/`,
- `<REGISTRY_DIR>/messages/<seat>/`,
- the project's task-artifact dir `<REGISTRY_DIR>/projects/<leaf>-<hash>/tasks/`,
- where the work folder is apart from `<REGISTRY_DIR>`, the seat's `<work folder>/<leaf>-<hash>/tasks/`.

`<REGISTRY_DIR>` is the RUNNING host's registry root (`engine.js` builds
`MSG_DIR` from it), never a literal `~/.clodex` and never `os.homedir()` +
`.clodex`: a second Clodex on the same Mac (clodex-ios runs one at
`~/.clodex-ios`) would otherwise answer `outside` for every one of its own
filings. The same root drives the directory listing that seeds `filed` on
resume (section 1).

Anything else is `outside`. The check runs on the resolved real path, so a
symlink planted inside cwd pointing at `~/.ssh` is refused. Confinement is
applied in the remote query path, not in `fetchFilePeek` itself, so the desktop's
local file tab is unchanged; the peer file drawer goes over the peer link's
query and is confined too.

### 4. Live signal on `/api/events`

Event name `filed`, data `{ name }` — pure refetch signal, no payload, same shape
as `dm-mail`. Fires from every writer in 1 (intent spill, handoff, message
spill) for the seat named. The client refetches `files` for that session and
re-scans the visible transcript for the new literal.

### Capability flag

`/api/peer/hello` `caps` gains the string `"filed"`. `query` is a subresource
route only (`/api/sessions/:name/query`), so a host advertising `filed` serves
subresource routes by construction; no host will advertise `filed` while serving
legacy top-level routes, and the client may treat the flag as the only
discriminator. A host without it serves the
old `files` reply (no `filed` array) and an unconfined, rangeless `filePeek`;
the client must treat a missing `filed` as an empty list, not an error.

## App-side behaviour (ClodexApp) — owned by clodex-ios

- Transcript detail: on load and on each `filed{name}` event, fetch `files`;
  make every `filed[].path` literal in the visible transcript tappable.
- Tap → file sheet: `filePeek` with `{path, offset: 0, length: 64*1024}`,
  "load more" advances `offset`; render `binary` and each error `code` with its
  own sentence.
- No regex over terminal bytes; no per-session SSE; no mtime polling.
- Send side needs nothing: the composer already mirrors `MSG_SPILL_THRESHOLD`.
