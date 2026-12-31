# web-host.js

## createWebHost

An unset `host` is Node's all-interfaces bind, which the docker port map
(`127.0.0.1:HOST_PORT→container:8080`) depends on; a loopback container bind
breaks it. Deploys pass `CLODEX_WEB_HOST=127.0.0.1` explicitly instead. An
all-interfaces bind counts as non-loopback, so with no `CLODEX_WEB_TOKEN` the
host answers 503 unless `insecure` (`CLODEX_WEB_INSECURE=1`) is set — the
compose file sets it and publishes the port on the host's loopback only, so
every process on the host can open the page.

The token compare goes through `makeTokenGate` and is constant-time; do not
replace it with `===`.

## socketMode

Any `socket` value turns it on, a malformed one included: a listen without a
`port` binds a random port on every interface. No path leads back to a port.
A connection counts as loopback, and always as `proxied`: a browser cannot open
a socket file, so a forward is in between.

Who can connect: every process of the node's own user, seats included, and root.
Two nodes of one user given the same path: the second is refused `in-use` while
the first answers, or `listen EADDRINUSE` when both start at once.

## socketListening

Runs after the bind and before the event loop accepts a connection, so nothing
is served, announced or told to a peer before `finishSocket` passed. Only the
line that announces the page names the path; a refusal carries the reason key
and the errno code, since an error's message can hold the path.
`server.close()` removes the file.

## canWriteTerminals

Every handler in the map, `pty-input` included, runs only past this check in
`onFrame`, and every channel gated by `isOperator` (ipc-handlers.js) asks the
same function, as does `notify`. A future read-only or phone-scoped connection
must be refused here, so that losing terminal input loses those with it.

## peerViewerOf

`onNode` only decides whether a peer tunnel is worth starting for this page; it
is not an access check. It starts from the socket address, and the page's own
`viaTunnel`, a proxy's forwarding header and a Host that is not loopback may only
turn it off, and so may a Host port other than the bound one. A forward opened by
hand on the node's own port (`ssh -L 7801:127.0.0.1:7801`) cannot be told from a
browser on the node.

## isFocused

Answers from the page's `visible` frame, which means shown and focused, as a
BrowserWindow's does: a page showing behind another app must still get the
finished notice.

## updateCheck

Absent, the host makes no release check, which is what keeps every test that
builds a host off the network; headless-main.js passes the real fetchers.

## noticeSeq

A browser replaces a notice with the same `tag` silently, with no banner, so
each finish and each update notice needs its own id. It starts from the clock because a host restart
must not reuse the id of a notice still in the notification centre.

## browserDownload

`prepare` puts random hex in front of the operator's file name and `deliver` cuts
it off again for the download header, so an export that fails leaves no entry
behind. A path in no log line means `err.code` only: `err.message` of an `unlink`
carries the path.

## serveExports

Only a GET removes a delivered file: a HEAD finishes too, with no bytes sent.
`finish` also fires for a response the client aborted (measured on Node 22, 24
and 25: the socket has `errored` EPIPE and is not yet `destroyed`), so the socket
checks decide whether the file was sent. `res.socket` is already detached then.
The page's link has an empty `download` attribute so that every browser takes the
name from `Content-Disposition`.

## speech

One browser at a time owns spoken replies: `claim` mints a token and drops every
other owner, `resume` with that token adds a tab of the same browser, `release`
clears it. Any call needs `canWriteTerminals`. A disconnect only shrinks the
owner set: the token stays, and nothing passes to another page. The token
appears in no file, log line or broadcast; the set lives in memory.
`speech-owner.json` keeps the token's hash only, so that ownership survives a
restart and the file's content does not let its reader resume.
`offer` sends one reply to one owner page that shows the seat, or to none; it
never queues. `conn.visible` starts true before the page has reported anything,
so it is no proof of a visible page: `offer` reads `shownSeq`, which is 0 unless
the last report was `visible: true` and orders those reports by age.

## terminal size

`sizeGate.admits` skips one `session:resize`: the sender has not reported focus
(`shownSeq` is 0), and another open connection on the same workspace reports
focus and has had a size for that session applied while focused. The caller gets
the same reply either way. Without this, a background page that loads after the
page in use (both reload after a node restart) draws it at the wrong width.

The evidence is `conn.sized`, held in memory. It is dropped in two places: with
the connection when its socket closes, and for one name on every connection when
`fanEvent` carries that session's `session-exit`. No evidence is recorded for a
name with no live session. A second `hello` is not read, so a connection cannot
change workspace.

Limits: two pages that both report focus are last-wins; a device that went to
sleep with the focus keeps its say until its socket closes; the bottom panel's
shells (`wterm:resize`) are not covered; a desktop app window is not a web
connection and takes no part. An exit of a session moved to a workspace that no
page is on never reaches `fanEvent`, so its evidence stays until the socket
closes.
