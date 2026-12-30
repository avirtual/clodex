# remote-wiring.js

## watchInbox

Armed once per PROCESS, not once per RemoteServer, because the store's
`onChange` list has no unsubscribe: a per-instance subscription would strand a
listener holding a dead server on every port change and every remote
disable/enable. It therefore reads `getRemoteServer()` per call rather than
capturing one.

Called at the top of `syncRemoteServer`, ahead of the `enabled` bail, so the
desktop half (the `notifications:changed` IPC that keeps a second window's badge
honest) does not depend on the phone server being switched on.

## syncRemoteServer

The restart comparison is against `resolveRemoteBasePath(s.remoteBasePath)`, not
the stored string, and against the server's `basePath` getter rather than its
`_basePath` field. Both halves matter: a restart drops every SSE client on the
box, so `c`, `/c` and `/c/` — one prefix in three spellings — must compare equal
or an unrelated settings save costs a phone its stream. A field this comparison
does NOT cover cannot be applied to a running server at all; the operator token
is the other such field, and `refreshRemoteToken` exists to force the teardown
that gives it effect.

The boot log fires in `start()`'s `then`, gated on the server having just been
constructed. `syncRemoteServer` runs on every settings write on the box, so an
ungated line would log on writes that started nothing, and on a start that
`stop()` cancelled mid-flight: that promise still resolves, so the line is also
gated on `running`.

`log` is injected, so `log.info` can throw. It is wrapped in its own
`try {} catch {}` because the surrounding `.catch` is the BIND-failure handler:
it records a remote error and nulls the server, which under a live socket makes
the next sync bind the same port again and get EADDRINUSE.

## importCreate

`createdAt` is upserted into persistence BEFORE `manager.create`, not seeded
after it with the other preserved fields. `create()` reads
`(existingEntry && existingEntry.createdAt) || Date.now()` and BAKES that value
into the generated pending-drain hook, so a post-create seed leaves the hook
expecting the far box's now. The `pending/` mail seat-import just installed
carries the SOURCE box's stamp, and the drainers are directional:
`born < expected` is discarded with no restore, `born > expected` is parked
forever. A failed spawn removes the record again, or the retry through
`POST /api/sessions` would find the name taken.

`_preserveAcrossRestart` is deliberately NOT used here: its always-preserve set
carries `worktree`/`ticketId`/`wireLabel`/`pluginGrants`, which name
things on the source box.

The call carries `fixFor`, `io` and `effort` (positions 24-26) like every other
restore site, so a stream seat or an effort-pinned seat lands on the far box as
it left; before t1519 it stopped at `shellDeny` and came back pty at default effort.

## send

Wake-on-dm calls `manager.wake` and then `_deliverMessage` as `'user'`, so it never enters `_gatedDeliver` and the assistant-class guard does not see it. `_archived` covers a seat still closing after `archive()` while it sits in the map; `wake` waits for its exit, so the wiring never calls `restartSession` itself.
The ref rides the full-arity `_deliverMessage` call only when set, because the three shorter call forms are argument-list pins.
A sleeper wakes on a dm unless its `sleep.wakeOn` is an array without `'message'`. An absent `wakeOn` keeps waking: records written before the field existed must keep the T3 behaviour.

## claudeTranscriptFile

`claudeTranscriptFile` honours `env.CLAUDE_CONFIG_DIR` because an account seat's `projects/` sits under its config dir (`_claudeTranscriptPath` in session-manager.js).

## spawnFromTemplate

Only a library template name crosses: `_handleSpawnIntent` reads a `/`, `~` or `.`-led value as a JSON file path, and that file's `execCommands` would become grants.

## killSession

Only an assistant-class record is destroyed (record, seat dir, transcripts, `pending/<name>`); any other seat's DELETE stays `kill`, so a peer cannot erase a desktop seat's memory or worktree. Transcript paths compose from the record's own `cwd` and `SESSION_ID_RE`-vetted ids only.

## createSession

`client.token` is read and validated from the raw body before
`withoutExecGrants` and any branch's mapping, so a bad token is refused before
anything spawns on every path, and no create argument is built from `client`.
Only the plain and template arms write it; the team-lead arm refuses any token
with a 400. It is written to the seat dir only after the create succeeds, so a
refused or failed create leaves no token file for a later seat of the same name
to inherit; a write that fails answers the create with `clientToken: false` and
the warning `client token not stored`, never the token.

## setSuiteRunnerSlots
The second writer of the `suiteRunner` record besides `suiteRunner:set` in ipc-handlers.js, because a headless host registers no IPC. It refuses a node whose runner is neither enabled in the record nor forced by `CLODEX_SUITE_RUNNER=1`, and a node with no record at all (a forced runner with no record runs at one slot).

## rosterLogged

The receiver sees no connect event for a roster pusher, so a push arriving more
than `RELAY_ROSTER_TTL_MS` after the previous one from that `via` counts as the
first after a reconnect and is logged even when the count is unchanged.

## remoteReadRoots

The seat's `tasks` folder is compared from the work root, not from the project's
folder in it: a seat can replace that folder, and a comparison starting at it would
follow the link.
