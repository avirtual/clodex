# docs/notes/url-credentials.md

## restoreUrl

A page only ever holds the redacted address, so an address equal to a stored one after redaction means "unchanged" and takes the stored value. Any other host, port, path or scheme takes nothing, so a changed destination never receives the old password. An empty user part (`http://@host`) is the way to remove stored credentials.

## USERINFO_RE

Matches backslashes as slashes and an address with no scheme, because `new URL` accepts the first and the proxy field accepts the second.
