# cli/src/verbs.js

## logsFollow

`seq` is the byte offset of a message's first record in whatever jsonl
`run/<name>/transcript.jsonl` currently points at (transcript.js `tailMessages`),
and a restart repoints that symlink at a fresh file (session-manager.js, the
SessionStart hook at CLI boot). So the follow cursor can legitimately need to move
BACKWARDS: after a restart the new transcript's seqs start at 0 and every
`since=<old lastSeq+1>` page comes back empty forever. The node-wide `/api/events`
stream survives the restart, so nothing else signals it — an empty-page streak is
the only evidence available to the client.

## get

`get doc <name>` is the ONE singular get that routes to the describer instead of
answering "takes no name". Every other node resource points you at `describe`,
because its single-get view is a different rendering of a row you already saw in
the list. A doc page is not in its list at all — the list carries name/title/
section, never content — so pointing at `describe doc` would be a redirect with
no information behind it, and `get doc <name> -o json` is how an agent pulls a
page it can pipe. `describe doc <name>` still works and prints the same block.

## cloudTokenSource

The flavor picks the source, never the transport key: a context of `deploy node --ssm` and one of `deploy node --fargate` both hold an `ssm` key. A value read from a release or a stack is used only when the context's one transport is that deployment's own. A helm context's release, namespace and kube context come from `releaseOf`, shared with `upgrade`; a second per-field order could read the secret of another release than the one the transport reaches.
