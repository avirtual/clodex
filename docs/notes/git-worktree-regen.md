# git-worktree.js — regen-paths rebuild in a merge candidate

## regenerateCandidate

The rebuilt files are amended into the last merge commit, not committed on top: `mergeTipInCandidate` confirmed that commit's parents and `publishMergeCandidate` fast-forwards the trunk to a merge commit per ticket; a plain commit on top would put the bundle outside every ticket's merge.
`npm run` is spawned detached and the whole process group is killed at the time limit: npm forwards no signal to a hung script, so killing npm alone leaves the generator running.
Status is read with `--untracked-files=normal`: an unignored dependency tree would otherwise be listed file by file, and a new untracked directory still shows as one entry.

## regenRangeGuard

Before the script runs the guard is run again from the merge sha where it last held to the final HEAD: a tip that merged cleanly after the conflict can carry the generator change the conflicted tip was checked for, and the same two tickets in the other order would have been refused.

## regenSidesGuard

Each side is diffed from `merge-base HEAD MERGE_HEAD`: in a candidate HEAD already carries the earlier tip, so a generator change there blocks the rebuild as one on the branch does.
