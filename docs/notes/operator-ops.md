# operator-ops.js

## RETENTION_MS

30 days (lead ruling v): rows older than that are pruned on the first load. An
op id replayed after its rows were pruned is treated as new.

## statusText

A copy of operator-assistant-acts.js `statusTemplate`, kept here because the
remote server must not import the Assistant module; test/remote-op-v1.test.js
pins the two equal.
