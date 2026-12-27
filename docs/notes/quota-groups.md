# docs/notes/quota-groups.md

## groupLabelsByOrg

Takes the rows of `QuotaStore.snapshotAll` and keys its result by their raw `account`, which is an org id for a reading no label was found for: host use only. The integers mean nothing outside one result.

## unlabelledNames

The host's inbox notice and the page payload number id-keyed readings through this one function over `snapshotAll`, so both say the same `unlabelled <n>`.

## pageQuotaPayload

A label cannot hold a space, so `unlabelled <n>` never collides with a registered one; an unregistered login shows as its folder's name, which can, hence the `taken` check.
