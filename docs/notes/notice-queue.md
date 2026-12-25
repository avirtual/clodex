# notice-queue.js

## releaseReviewNoticeFor

Edge-triggered like `versionNoticeFor`; lead-only because release.sh launches the cloud review and the lead triages its issue; the range is last-spawn→host, so a lead that missed two releases triages the whole span at once.
It goes only to the lead of a team whose root releases Clodex (`releasesClodex`): the review's issue is triaged by whoever cuts releases, and any other lead would act on a false instruction. It never fires on a downgrade.

## releasesClodex

Two markers, both required: `package.json` with `name: "clodex"` and an existing `scripts/release.sh` under the team root; any read or parse error is false.

## coalesceUpgrade

An upgrade note queued while one waits replaces it in place, naming the oldest version and the newest host; if those are equal the waiting note is removed.
A failed read, or a drain claiming the file mid-rewrite (`rewriteQueue`'s inode check), falls back to appending the new note unmerged.

## rewriteQueue

The inode check keeps a rewrite from recreating a queue the drain already claimed, which would deliver it twice. It narrows that window and does not close it; closing it needs a lock.

## trimNotices

Over `NOTICE_MAX_DEPTH` the oldest lines that are not upgrade notes go first: the merged upgrade note keeps its first slot while holding the newest content.
