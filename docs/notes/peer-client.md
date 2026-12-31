# peer-client.js

## status

t925: `direct` is main's verdict on which route this peer's web view takes,
relayed for the renderer. It is not a wire field and nothing on this side reads
it — `peer-wiring.js`'s `resolvePeerUrls` computes it, `status()` carries it, and
`renderer/lib/peer-web-view.js` is its only consumer.

Read strictly (`=== true`), because the direct arm is the one that PRODUCES an
address: a status from a main that predates the field must fall to the tunnel
arms rather than compose one.

## sync

A `direct` change alone updates the connection IN PLACE and re-announces, rather
than joining the url/label/token list that restarts it. Nothing on the wire
depends on the flag, so a restart would shed every live attachment to carry one
boolean; but a silent no-op would leave the sidebar offering a direct address for
a peer main now tunnels to.

A `managed` row (an ssh or cloud tunnel peer) whose only change is its `url` — its `dest` key from `resolvePeerUrls` (destination plus remotePort) equal to the connection's `_dest` — is the exception to "a url edit restarts the connection": `repoint` keeps the connection and its wanted attachments and wterms, so a tunnel drop or re-dial never emits `peer-removed`. A changed `dest` is a different box and restarts. While the tunnel is down a managed row has no address (`url: null`): its connection stays and nothing is sent for it.

## _closeAgents

Node's `Agent.destroy()` closes sockets but keeps queued requests: `removeSocket` then dials the old address again for each closed socket (read in Node 25.8). `createConnection` is replaced first so a queued request, with its `Authorization` header, cannot reach a port another process may have taken.

## _probeDialect

t938: one successful fetch per hello IDENTITY, not per tick; a failed one is
retried on the next tick. `identityChanged` already
re-fires on a version or caps change, which is every way the far side's dialect
can move under a live connection, so a per-tick fetch would buy nothing at
fifteen round trips a minute per peer. A hello whose caps omit `resources` is
older than the document itself and is classified without any round trip.

## _openAttach

t938: while `needsUpgrade` is true no SSE is opened at all. Every attach against
such a node 404s, and the reconnect backoff would hammer it indefinitely; the
attach entry carries an error string naming the upgrade instead. Because that
skips arming the backoff timer, the guard needs a clearing edge — see
`_setNeedsUpgrade`.

## _setNeedsUpgrade

t938: clearing the flag re-opens every wanted attachment. `_probeDialect`'s fetch
is async, so on the hello that follows an upgrade the `wasOffline` re-open loop in
`_helloLoop` runs while the flag is still true and is refused; without this edge
the pane stays blank until the user detaches and re-attaches, because `attach()`
returns early for an already-wanted entry.

## withoutAssistants

An assistant host is also a peer of the operator's desktop; unfiltered, every awake assistant becomes a sidebar row there. The filter is client-side because the wire list must still show them to the game.

## STALE_SOCKET_CODES

Measured 2026-12-01: all 16 resets that day were `reused=true`, idle 4.2 to 7.1 s, against Node's server default `keepAliveTimeout` of 5 s; the far side closes an idle keep-alive socket just as the request is written to it. Only a GET or a `retrySafe` request is resent, and on `_retryAgent` (keepAlive false) so the second attempt cannot take another stale pooled socket.

## IDLE_SOCKET_MS

Measured 2026-12-01 on Node 24 and 25: a server with no `keepAliveTimeout` set (remote.js) closes an idle keep-alive socket 6000 ms after its response; an agent `timeout` of 4000 closed it on the client at 4002 ms. It must stay below 6000; a main loop blocked past both still loses the race, which the stale-socket retry covers.

## DM_REF_DEDUP_SINCE

5.126.0 is the first tag whose receiver de-duplicates a dm on `ref`; an older receiver would deliver a resent dm twice.
