# suite-snapshot.js

## snapshotTree
The snapshot commit's message carries `index-tree <sha>`, so the same working tree over a different staged state mints a different `snap`; the commit dates are fixed in `SNAP_IDENT`, so the same tree, index and HEAD always mint the same `snap`.
The index copies keep the real index's mtime: git re-reads an entry whose mtime is not older than the index file's (racy-clean), and a copy stamped "now" would trust a stale stat and snapshot old content.
The copies live under `os.tmpdir()` and APFS keeps the source's birthtime on them, so macOS's daily temp cleaner can delete one mid-snapshot. `write-tree` (and `add -A`) on a missing `GIT_INDEX_FILE` exits 0 and writes a fresh empty index there, so an existence check after the step passes; `fromCopy` instead treats the copy as swept when the file is missing or its header counts zero entries over a copy that had some, or counts zero with no `link` extension over a split copy that counted zero (`indexHead`). Any other change in the count is legitimate: a split real index's copy counts only its non-shared entries (zero once every entry is in `sharedindex.<sha>`), and `write-tree` under `core.splitIndex=false` rewrites it unsplit (git 2.52). That rewrite also turns a genuinely emptied split index (`git rm -r --cached .`) into the swept shape, so on the retry `emptiedReal` accepts it only when `ls-files -s` on the real index prints nothing.
What does not travel: gitignored files, empty directories, submodule contents, LFS payloads, local branches other than the trunk and the current one, `.git/info/exclude`.

## materialize
The far index is the near index's tree (`read-tree -m <indexTree>`), not a reset to HEAD: far `git status --porcelain` equals the near one, staged-only changes included. A near index with unmerged entries cannot `write-tree`; `indexTree` falls back to HEAD's tree.

## ingestPack
`git index-pack --strict` refuses a pack whose prerequisites are missing with "did not receive expected object", indistinguishable by exit code from a corrupt pack; `--fsck-objects` plus the `rev-list --objects` connectivity check separates `bad-pack` from `incomplete` (git 2.52).

## keepRefs
Each job keeps `refs/keep/job/<stamp>-<id>` (the snapshot commit) and `refs/keep/index/<stamp>-<id>` (its index tree), plus `refs/keep/trunk`; the stamp is zero-padded so a name sort is age order and the oldest beyond `KEEP_JOBS` are dropped. `mirrorHave` answers only commits reachable from these refs: a commit left by a failed ingest may lack its history.

## detachTree
`git repack -a` keeps only what the tree's refs, HEAD and index reach, so the job's snapshot commit is gone afterwards: `treeHashOf(dir, {base: snap})` fails on a detached tree. Run it after the `materialize` proof, never before.
