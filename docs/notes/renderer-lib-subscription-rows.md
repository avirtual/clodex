# docs/notes/renderer-lib-subscription-rows.md

## subscriptionRows

`readings` is the `wire-quota` payload. Of several readings in one group the newest is the row's, except a `7d_*` window missing from it or older there, which comes from the reading of the group that read it last. Such a window, like one `QuotaStore` held for an account, shows its own age.

The store never deletes an entry, so a row with no account, no seat and only unknown windows is dropped, or it would stay forever.

## createSubscriptionList

`tick` repaints because a reset passes with no event. `listSessions` builds the whole seat list with the ticket files, and `wire-quota` comes with every answered request, hence `SEATS_GAP_MS`.
