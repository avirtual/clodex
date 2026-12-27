# docs/notes/quota-groups.md

## groupLabelsByOrg

Takes the rows of `QuotaStore.snapshotAll` and keys its result by their raw `account`, which is an org id for a reading no label was found for: host use only. The integers mean nothing outside one result.

## unlabelledNames

The page payload names id-keyed readings `unlabelled <n>` through this function. The number moves when another such login appears, so no inbox notice carries it.

## pageQuotaPayload

A label cannot hold a space, so `unlabelled <n>` never collides with a registered one; an unregistered login shows as its folder's name, which can, hence the `taken` check.
