# git-worktree.js

## hasCommit

`git worktree add <path> HEAD` fails `fatal: invalid reference: HEAD` on a repo
with no commits (measured), so a team rooted on one refuses its first ticket.
The probe is `git rev-parse --verify --quiet HEAD`: exit 1 on the unborn branch,
a sha otherwise — a nonzero exit here is an answer, not a failure to run.

## initRepo

The `-c user.name` / `-c user.email` pair on the commit is load-bearing: a box
with no configured git identity (CI, docker) fails `git commit` and would leave
a commitless repo behind — exactly the state `hasCommit` exists to keep teams
out of.

## diffText

`-U20` is measured, not taste: over 16 cold reviewer rounds, 55 of 87 ranged
source reads of a touched file landed within 25 lines of a hunk the diff already
carried. At git's default 3 the diff answers almost none of them. The trade is
size — the largest observed round-1 diff (96KB) roughly doubles.

`headSha` is the full sha the `head` ref resolved to, taken from the `rev-parse
--verify` already run for the existence check. Callers stamp it on a record that
outlives the branch's position, where the ref name would later resolve somewhere
else. Null on every failure arm, so a failed diff cannot be stamped.

Binary is decided by content, as git's own check does (a NUL byte in the first 8000
bytes, `FIRST_FEW_BYTES`), never by attributes: a branch's `.gitattributes` must not
be able to drop a file out of the review text. Such files go to `omitted` and out
of the text via `:(exclude,literal)` pathspecs; `--text` stays for the rest, so an
attribute-marked text file still shows hunks. A file is omitted when its post-image
(or, for a deletion, its pre-image) is binary and at least `BINARY_OMIT_BYTES` (256 KiB):
a smaller one stays in the text, so one NUL byte cannot drop a source file out of it.

The text diff streams through `gitToSink`; `maxBuffer` is only the cap on what one
review diff may be (`DIFF_TEXT_CAP`, 256 MB, under V8's string limit). Over it the
result is `ok:false` naming the size and the largest text files, never a partial diff.

## parseRawDiffZ

`--raw -z` puts a rename or copy's two paths in separate NUL fields; any other
status has one.

## gitToSink

Spawned, not `execFile`, because `execFile`'s `maxBuffer` kills the child on
overflow and the output arrives truncated at a hunk boundary.

## headLogSync

`%h %s` on one line, so the subject may be empty (a commit with a blank subject)
and the parse tolerates that. 2s timeout: the only caller is on the resume-handoff
write path, where a hung git must not hold the handoff.

## relativizeWorktreePointers

The two pointer files are rewritten by hand because `git worktree add --relative-paths` (git >=2.48) sets
`extensions.relativeworktrees`, and a box on git older than 2.48 refuses the whole repo with that extension set;
plain relative pointers with no extension work on both sides (measured). `.clodex-wt/` must stay in `.gitignore`.
Measured on the box's git 2.39.5: `git worktree list` shows the in-root tree `prunable`, and `git worktree prune` there removes `.git/worktrees/<n>`, killing the tree on both sides.
Recovery on the host (git 2.52, tmp repo): `git worktree repair <tree>` fails ("does not reference a repository"); moving the dir aside and running `git worktree add --force <tree> <branch>` recreates the entry on the branch's committed tip, then `relativizeWorktreePointers` again and copy uncommitted files back from the moved-aside dir.

## deleteBranchIfAt

`git update-ref -d` deletes a ref even while a worktree has it checked out (unlike `git branch -d/-D`), so the checked-out refusal is done here by reading `git worktree list` first.

## mergeCheck

`git merge-tree --write-tree` exits 1 for a conflict and anything else (128 for
a bad ref) for a failure to run, so only exit 1 with a tree oid reads as a
conflict; every other outcome is `ok:false`, an infra error, never a conflict.
A conflict on `CHANGELOG.md` alone reads `clean:true, changelogOnly:true`:
`mergeNoFf`'s `unionChangelogConflict` resolves that case at merge time.

## relativePointersRefusal

The 2.48 floor is from git's release notes (RelNotes 2.48.0: worktree linkage switched to relative paths, plus the extension that keeps older git from misreading them); by behaviour, 2.39.5 lists such a tree `prunable` and its `worktree prune` deletes the live tree's admin dir, 2.52.0 reads it. 2.47 was not run.
A failed version read is not cached, so a transient spawn failure refuses only that dispatch.

## createWorktree

`baseSha` is read once, before `worktree add`, and that sha is the start point: a second read of a moving `HEAD` after the add stamped a merge that landed during the checkout (DIAG t2476). An existing branch gets `baseSha: null`, since its tip already carries its own commits; the ticket caller carries the recorded fork point instead.

## unionHunks

`unionTextStages` runs `git merge-file` with `--marker-size=40` (`UNION_MARKER`) so a file's own seven-character `=======` or `<<<<<<<` lines are never read as hunk boundaries; a side that already carries a 40-character marker line is refused rather than parsed.

## jsSyntaxError

`process.execPath` is the Electron binary under the desktop app, so the `--check` spawn needs `ELECTRON_RUN_AS_NODE=1`; the temp file keeps the listed file's extension so `.mjs` checks as a module and a `.js` with `import` passes through Node's syntax detection.

## restoreDroppedBlanks

A blank line a side dropped is put back at its base position before `git merge-file --union`, after the hunk's added lines unless the base line before it is a `## ` heading and the one after is not; both sides then carry every base blank line once, so the union neither eats nor doubles one.

## commonDir

`--path-format=absolute` needs git 2.31; an older git echoes the unknown flag as
a line of its own, which the single-absolute-path check refuses. git 2.31+ already
resolves symlinks in this form; `realpathSync` adds only the existence check.

## mergeTipInCandidate

`mergeNoFf` aborts a conflicted merge before it returns, so the conflicted names are re-read with `mergeCheck` on the same two commits.

## buildMergeCandidate

With `tips` the result also carries `merges`, and a refused merge names its `tip`; the `tip`/`message` form returns neither.
After two merges the union and rehome notes of the result are those of both together; each entry of `merges` carries its own.

## publishMergeCandidate

`trunk-moved` carries `head`: after a crash mid-publish it equals the candidate sha, which tells a landed fast-forward from a foreign commit.
The sha is compared before git runs because `--ff-only` alone accepts a trunk moved to any commit the candidate contains.

## releaseGoneRegistration

A repo shared by the desktop and a team box is seen at different paths, so each side sees the other's live trees as gone; only the registration holding the wanted path or branch may be removed, never a repo-wide `worktree prune`.

## classifyMergeConflict

Measured on git 2.52: `merge-tree --write-tree -z` prints the tree, one `<mode> <oid> <stage>\t<path>` record per conflicted stage, an empty record, then per message a path count, the paths, a type and a text; an add/add arrives with stages 2 and 3 only under the type `CONFLICT (contents)` (the text says add/add), a binary content conflict adds a `CONFLICT (binary)` message, a symlink against a file is `CONFLICT (distinct modes)` with a `<path>~<branch>` sibling, and a mode change plus content conflict shows only in the stage modes (100644 against 100755), with no message of its own.
A chmod on one side against a content change on the other merges clean, so a mode row needs a content conflict on both sides. Reading the stages is what makes the answer affirmative; the messages only add kinds.

## parseMergeTreeZ

Split on NUL, never on newlines: a conflicted path may contain one, and `-z` is the only form in which it is unambiguous.
