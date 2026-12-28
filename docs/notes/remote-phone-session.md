# remote.js — phone session cookie

## _phoneSessionList

The session file is re-read whenever its mtime or size changed, never cached
past that: two instances serving one home (same `clodexHome`, different ports)
each write the whole record, so a cache keyed on the process would deny a
session the other instance just issued. Each entry is HMAC-SHA256(key = wire
token, id), so the file names neither the id nor the token, a reader of the
file cannot test a guessed short token against it, and a token change
invalidates every entry on its own: that is the lifetime the token-valued
cookie had (it stopped matching when the token changed).

A file that exists but cannot be read turns persistence off for this process,
so the next sign-in cannot write over it. A file that reads but is damaged is
not moved aside: it holds only hashes and nothing restores from it.

## _phoneSessionAdd

A write that fails (read-only home, full disk) drops persistence for this
process and keeps the list in memory: the phone is signed in, `warn` names the
file, and a restart asks for the token once. Throwing would turn a correct
token into a 500.

## _maybeSetSessionCookie

The cookie's name carries the node's listening port (`this._port` after
`listen`), not the Host header's, as the spec asked. Residual: two nodes both
on the default port, tunnelled to one host name, still share the name and sign
each other out; naming by the Host port would separate them at the price of a
token prompt whenever a tunnel is renumbered. The `?token=` hit also expires a
`clodex_remote_token` cookie the request still carries: it is HttpOnly with no
expiry, so only a `Set-Cookie` from the node can remove it, and until then the
browser keeps sending the token to every port of the host name.
