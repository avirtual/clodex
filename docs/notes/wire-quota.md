# docs/notes/wire-quota.md

## note

The SEAT's account label is the key whenever the caller could resolve one. The
`anthropic-organization-id` header is whatever the last response happened to
carry, so keying by it collapses two subscriptions into one flickering number
the moment both are in use. Without a label it keys by org as before — that
fallback is what keeps an unresolvable agent, and the 429 branch, correct.

## snapshotAll

`default` sorts first because it is the account an unconfigured install runs on:
the row an operator with one subscription already sees must not move when a
second one appears beside it.

## quotaCrossings

Thresholds below 100 compare utilization only; 100 is the exhausted flag. A
`rejected` status at 40% is one exhaustion note, not three. Windows with no
utilization never vote: an org with overage disabled publishes `overage` at
`rejected` with a null percentage on every response. The dedupe key includes the
reset epoch, so a window that rolls over and climbs again notifies again.

## movedLogin

A label whose org id changed is a new subscription: nothing of the old reading is a baseline for it, or a window already past a threshold on both never warns. A missing org id proves no change, so the comparison uses `last_org`, which outlives such a reading; `org_id` stays null there.

`notified` is the one thing kept across the change, keyed `<org>|<window>:<threshold>`, so a flip back to a subscription already warned in this window is silent. Keys stored without an org go to the last-known one.

## mergeWindows

`7d_oi` comes only on Fable replies, so a reply without it keeps the stored one until its reset. The learned id outlives the window in the entry's `scope_ids`, so a later reply that reports it under `others` builds the window again. `5h` and `overage` are never kept.

## learnScope

`anthropic-ratelimit-unified-usage-scopes` names meters by opaque ids. The id of `7d_oi` is taken only from a `claimed` entry equal to that window; other replies then report it under `others`.

## rearm

A meter can be reset early with its reset time unchanged (measured: 95% to 0), so a mark is cleared once the window is more than `REARM_POINTS` below its threshold. The 100 mark also needs a use lower than the one it was set at, because a status alone can set it; a mark stored as a bare reset compares with the previous reading instead. Each such clearing is counted under its reset, so the lead dm can tell a second exhaustion from a repeat.
