# operator-assistant-proc notes

## callableFor

clodent 0.11.0 prefixes every catalog row with a hard-coded `mcp__clodex__` and answers any other name `unknown tool <name>` before a hook fires, so the host can neither register a bare name nor answer the call. A line written to stdin mid-turn is folded only into a later tool-results message, too late for a batch of refused calls alone; the correction therefore goes through an interrupt and a continuation turn.
