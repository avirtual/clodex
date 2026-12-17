# operator-assistant-members.js

## createMembers

Once `members.json` exists it is the whole assignment: a records scope created later appears as a member with no team, and its same-named team stays unassigned until the operator adds it. Without the file, every call recomputes the default, so a new scope gets its team at once.

## keyOf

`node:nodeGen:name@stamp`. `:` cannot occur in a node id, a generation or a team name, and `@` cannot occur in a team name, so the key splits back unambiguously.

## bindPeer

The one write to `members.json` outside the desktop IPC: it only stamps the identity the node reports on a peer source that has none, never replaces one, and leaves `rev` alone. `teamId` stays out of `keyOf`, so an assignment made before identities keeps its key.
