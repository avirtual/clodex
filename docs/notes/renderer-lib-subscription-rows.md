# docs/notes/renderer-lib-subscription-rows.md

## subscriptionRows

`readings` is the `wire-quota` payload. Of several readings in one group only the newest counts, whole: windows are never mixed across labels here. The only older window in a reading is the one `QuotaStore` held for that account, and it shows its own age.

The store never deletes an entry, so a row with no account, no seat and only unknown windows is dropped, or it would stay forever.

## createSubscriptionList

`tick` repaints because a reset passes with no event. `listSessions` builds the whole seat list with the ticket files, and `wire-quota` comes with every answered request, hence `SEATS_GAP_MS`.
