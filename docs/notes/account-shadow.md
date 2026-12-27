# docs/notes/account-shadow.md

## createAccountShadow

`decide` and `start` must run in one synchronous step: the place a would-pick takes is counted from the open seats, so an await between them lets a burst of mints all name one login. `start` takes the place before the line is written, so a full disk does not free it.

`actual` is always `default`: a role or template that names an account is not looked at. An env scope that sets `CLAUDE_CONFIG_DIR` is not seen here, as `accountFor` and the meters do not see it either.

## load

The record is the state. The counts are taken from its lines, so they fall when old lines are dropped and are the same after a restart. A line that could not be written is counted as an error until the restart only. A record that cannot be read is never written over.

## usedOf

A family window older than `READING_MAX_AGE_S` is left out, as `unknownWhy` answers `family-stale` for it in a candidate's `why`.

## observe

A refusal is an event: the store keeps the newest reading only, and `note` files no `last_429` for a 429 that carries quota headers. A response without quota headers leaves the old reading standing, and the store comes back from disk at start, so a rejected reading counts only for a seat minted before it was taken. A seat whose life crossed a restart or a time with the mode off was not watched throughout, so it ends with `unknown`, not `false`.

## choose

The pool is checked again at every mint: an account can get an API key after the operator ticked it.
