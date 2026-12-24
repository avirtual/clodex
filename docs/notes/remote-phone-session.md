# remote.js — phone session cookie

## _phoneSessionList

The session file is re-read whenever its mtime or size changed, never cached
past that: two instances serving one home (same `clodexHome`, different ports)
each write the whole record, so a cache keyed on the process would deny a
session the other instance just issued. The record's `token` is a SHA-256 of
the wire token, compared on load: a session issued under a previous token is
dropped, which is the lifetime the token-valued cookie had (it stopped matching
when the token changed).

## _maybeSetSessionCookie

The cookie's name carries the node's listening port (`this._port` after
`listen`), not the Host header's: a browser sends every cookie of a host name
to every port of it, so the name is what keeps two nodes on one host apart, and
the Host header is the browser's view, which a tunnel can renumber.
