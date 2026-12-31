# operator-client.js

## act

A reply lost after the socket connected may still have been delivered, so the
act is resolved by `GET ops/:op` on the same op and never re-posted; a connect
that never happened returns `sent: 'no'` without a lookup.

## scrub

Transport errors can echo request headers; every error text passes through it
so neither the stored token nor any `opc_` string reaches a caller.

## IDLE_MS

The node pings every 25 s (`_handleOpEvents`); 90 s of silence is read as a
half-open socket and the stream is reopened from the cursor.

## forNode

A `token` option replaces the stored token for that handle, for the `hello` that must succeed before `setToken` stores it; an invalid one is treated as no token rather than falling back to the stored one.
A handle on a stored or given token compares addresses, not connection objects, because `PeerManager.sync` replaces the object when only the wire token or label changes; without a `connection` dependency there is no current address and the given one stands.

## fingerprint
A token is stored with the sha256 of `destOf(node)` (engine: the peer row's `peerDest`, not the dial url, which can move with a tunnel). A row whose destination changed, or a token stored without a fingerprint while `destOf` is wired, reads as no token, so the token is never sent to the new destination.

## probe

A `refused` answer stays readable through `probed` while the next `probe` asks again, so Members keeps its text during the re-ask.

## dropActing

A 401 or 403 on any call only drops an `unscoped` entry: one route may be refused while the token still stands, so whether the machine refuses is read from the next `hello`.
