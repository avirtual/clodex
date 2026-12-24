# docs/notes/url-credentials.md

## restoreUrl

A page only ever holds the redacted address, so an address equal to a stored one after redaction means "unchanged" and takes the stored value. Any other host, port, path or scheme takes nothing, so a changed destination never receives the old password. An empty user part (`http://@host`) is the way to remove stored credentials.

The row's own stored value wins even when it holds no credentials; the other sources serve only a row with no stored value for that address. Skipping a credential-free own value brings removed credentials back from another seat.

## shownLabel

A peer label is redacted only when it is a web url: the default label of an ssh peer is `user@host`, which `redactUrl` reads as a url with no scheme. It runs on the way out, never in `sanitizePeers`, which also runs on load.

## USERINFO_RE

Matches backslashes as slashes and an address with no scheme, because `new URL` accepts the first and the proxy field accepts the second.
