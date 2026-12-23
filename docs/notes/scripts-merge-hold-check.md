# scripts/merge-hold-check.js

## readHostId

Reads the Clodex home's `host-id` and never calls `ensureHostId`, which would
write one. With no id kept, every owner reads as another host's.
