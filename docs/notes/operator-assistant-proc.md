# operator-assistant-proc notes

## callableFor

clodent 0.11.0 prefixes every catalog row with a hard-coded `mcp__clodex__` and answers any other name `unknown tool <name>` before a hook fires, so the host can neither register a bare name nor answer the call. A line written to stdin mid-turn is folded only into a later tool-results message, too late for a batch of refused calls alone; the correction therefore goes through an interrupt and a continuation turn.

## MIN_VERSION

clodent prices `claude-sonnet-5-6`, the default model, from 0.11.3. `argvFor` always passes `--budget`, and clodent stops a budgeted process after its first request on a model it has no price for.
