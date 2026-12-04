# headless-lock.js

## processIdentity

Off Linux the identity is `ps -o lstart=`, which prints local time and honours `TZ`; `runPs` runs it with `TZ=UTC` and the result carries a `utc:` prefix, so a timezone or daylight-saving change cannot make a live holder read as another process. The Linux form (boot id and `/proc` start time) has no prefix and never changes with `TZ`.

## usableIdentity

Off Linux a recorded identity without the `utc:` prefix was written in local time by an older build and counts as no identity, as does a `utc:` record on Linux (only same-form identities are compared): `decide` takes the legacy command-line path, the suite lock stays held, and wirescope's `_isProxy` uses the command line. A 5.229.0 node on macOS reads a `utc:` record as a mismatch and takes over a live new-build lock.
