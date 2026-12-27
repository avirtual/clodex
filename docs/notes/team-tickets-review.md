# docs/notes/team-tickets-review.md

The review-start half of team-tickets.js — split out of
`docs/notes/team-tickets.md`, which is at its 120-line cap. Same module.

## _checkReviewStarted

"Started" is a turn-bearing record — `turnStart`/`isReply`/`turnEnd` under the
seat's `transcript.reader` — past the byte offset `_armReviewStartCheck` stamps
on its first arm (`_reviewStartSize`), never a byte count: a Muse seat's mint
turn is in `session.jsonl` before the PTY spawns, and the resume appends ~6 KB
of inert boot records (`session.resumed`, the permission transaction) AFTER the
arm, so `> 0` and `size > baseline` both read a reviewer that never took a turn
as started. Claude and Codex seats have no transcript at arm; a boot-written
`session_meta` classifies as no turn either way.

## _retireFinishedHand

Archives and leaves the record's `worktree` in place: `_acceptSeatFacts` reads
it for the teardown after the merge. `_reworkSeatFor` clears it only when a
fresh seat takes the tree, since a still-exiting holder blocks tree reuse.

## _goneHandOf

Needs `archivedAt` or `exitedAt` on the record. A seat merely absent from
`sessions` may be one the boot restore has not reached, and a fresh seat would
then share its tree.

## HAND_QUIET_MS

An idle state also occurs inside a turn, so the sweep waits this long before
taking idle as a missed turn end.

## REVIEWER_SHELL_DENY

Measured against CLI 2.1.261. `permissions.deny` refuses; `permissions.allow`
does NOT — it names what runs without a prompt, so a command absent from an
allowlist still runs. Hence a denylist, not an allowlist.

Deny survives `--dangerously-skip-permissions`, which is what lets the shell arm
inherit the lead's posture like every other seat. Verified by hand under bypass:
`touch`, `rm -rf` and `git commit` were refused and the disk confirmed
untouched, while `git status` and `node --test` ran.

Matching is prefix-on-argv, so each spelling needs its own rule — `sed -i` and
`sed --in-place` are two entries. It cannot see shell syntax: `echo x > f`
writes under a full deny list (measured), so redirection is owned by the
reviewer-shell prompt and no addition here closes it.

## REVIEWER_TOOL_CAP

The cap is an intersection for every tool except `Bash`, which
`REVIEWER_SHELL_DENY` admits beside it on a template's opt-in — so a template
listing Bash gets the full cap plus Bash even when it named fewer read tools.
`beyondCap` deliberately omits Bash: reporting it would print the "requires
operator approval" warning about a grant this arm just made on purpose.
