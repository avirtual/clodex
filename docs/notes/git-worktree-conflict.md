# git-worktree.js — merge conflict classification

## classifyMergeConflict

Measured on git 2.52: `merge-tree --write-tree -z` prints the tree, one `<mode> <oid> <stage>\t<path>` record per conflicted stage, an empty record, then per message a path count, the paths, a type and a text; an add/add arrives with stages 2 and 3 only under the type `CONFLICT (contents)` (the text says add/add), a binary content conflict adds a `CONFLICT (binary)` message, a symlink against a file is `CONFLICT (distinct modes)` with a `<path>~<branch>` sibling, and a mode change plus content conflict shows only in the stage modes (100644 against 100755), with no message of its own.
A chmod on one side against a content change on the other merges clean, so a mode row needs a content conflict on both sides. Reading the stages is what makes the answer affirmative; the messages only add kinds.

Measured (git 2.52): a rename on one side with conflicting edits puts stages 1, 2 and 3 under the NEW path and emits only `Auto-merging` and `CONFLICT (contents)` — no rename message. The stage-provenance check (`stageOid`: each stage's oid equals `<commit>:<path>` in the merge base, target and tip) is the only thing that catches it.

## parseMergeTreeZ

Split on NUL, never on newlines: a conflicted path may contain one, and `-z` is the only form in which it is unambiguous.
