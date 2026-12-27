# docs/notes/renderer-lib-subscription-rows.md

## subscriptionRows

`readings` is the `wire-quota` payload. Of several readings in one group only the newest counts, whole: each response replaces all windows of its account, so mixing windows of two readings would show a state the subscription never reported.

The store never deletes an entry, so a row with no account, no seat and only unknown windows is dropped, or it would stay forever.

## createSubscriptionList

`tick` repaints because a reset passes with no event. `listSessions` builds the whole seat list with the ticket files, and `wire-quota` comes with every answered request, hence `SEATS_GAP_MS`.
