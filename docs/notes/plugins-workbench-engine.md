# plugins/workbench/engine.js

## viewRefusal
Every row that changes something takes `{ name, root }`, `root` being the string a `wt.selected` reply gave the view. One session has one folder for every window and page, so a change from a view that shows an older folder would land in the other one; it is refused before any file, git or map change.

## worktreeOf
`git worktree list` answers the same set from any tree of the repo, so switching worktree to worktree works without first going back to the session directory.
The view is checked a second time after the listing, because another window can move the folder while git runs.
