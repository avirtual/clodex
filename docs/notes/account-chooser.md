# docs/notes/account-chooser.md

## chooseAccount

`now` and every `as_of`, `reset` and `last_429` are epoch seconds, as `QuotaStore` keeps them. `readings` is the host's `snapshotAll`, with org ids; the rows a page gets have none, and every candidate would be unknown.

## judge

A group is what the last readings said, so the label that stands for it is the first in pool order that passes on its own reading: known, and not refused since. When none passes, the first label stands with its own reason. The newest reading of the group gives the numbers, except a family window: that is the one with the newest own age among all logins of the subscription, pooled or not, whose reset has not passed, because only a family reply reads it. Refusals are still judged on each reading as it is. A refusal is tested before the age, so a refused login never turns from out into unknown.

## isRefusedWhole

A top-level `rejected` is about the whole login unless the rejected window is a family meter the seat does not use: a refused Fable request must not close the login to an Opus seat. A disabled `overage` is always `rejected` and explains nothing. A `held` window was not in this reply's own headers, so it explains nothing either, and `isRejectedReading` passes it over too.

## unknownWhy

A passed reset of any weekly window makes the whole reading unknown, also of a family window the seat does not use. So does the passed reset of a rejected or full `5h` window; any other `5h` window is not looked at.

A family window can be older than its reading (`as_of` of its own). Past `READING_MAX_AGE_S` it answers `family-stale`, and it no longer counts as family room. `no-family-meter` is for when no login of the subscription has a family window whose reset is still ahead.

## FAMILY_WINDOW

Measured over 8 days on two subscriptions: 11,782 Fable replies all carried `7d_oi`, 22,627 others none. `7d` counts all use, Fable included, so a Fable seat needs room on both and any other seat on `7d`. The API's claim word for that window is `seven_day_overage_included`.

## MARGIN

`MARGIN`, `RESERVE_PER_SEAT` and `READING_MAX_AGE_S` are guesses, not measurements. Being below the margin is no promise of room.
