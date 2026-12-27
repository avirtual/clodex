# docs/notes/account-chooser.md

## chooseAccount

`now` and every `as_of`, `reset` and `last_429` are epoch seconds, as `QuotaStore` keeps them. `readings` is the host's `snapshotAll`, with org ids; the rows a page gets have none, and every candidate would be unknown.

## judge

A group is what the last readings said, so the label that stands for it must pass on its own reading: known, and not refused since. Only then does the newest reading of the group give the numbers. A refusal is tested before the age, so a refused login never turns from out into unknown.

## unknownWhy

A passed reset of any weekly window makes the whole reading unknown, also of a family window the seat does not use.

## FAMILY_WINDOW

Unverified: that Fable draws on `7d_oi` comes from the label text of `QUOTA_WINDOW_LABEL` alone. The API's claim word for that window is `seven_day_overage_included`.

## MARGIN

`MARGIN`, `RESERVE_PER_SEAT` and `READING_MAX_AGE_S` are guesses, not measurements. Being below the margin is no promise of room.
