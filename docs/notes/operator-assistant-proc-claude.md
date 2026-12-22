# operator-assistant-proc-claude.js

Measured on Claude Code 2.1.355; the recorded lines are in `test/fixtures/stream-claude-plan/`.

## QUIET_LINE

A user line with `shouldQuery: false` and empty content makes the CLI print its `init` line and a zero-turn `result` with no API request, and adds nothing to the next request. An empty string instead of an empty list adds a `(no content)` block to the prompt.

## BUILTIN_AGENTS

`init.agents` lists these five names even with every tool off; without an Agent tool none of them can be started.

## classify

A plain 429 also arrives with a `rate_limit_event` whose status is `rejected`; only a plan limit names its window in `rateLimitType`.

## FIXED_ENV

The empty `CLAUDE_SECURESTORAGE_CONFIG_DIR` is what lets a separate config directory use the operator's normal login. Leaving it out gives "Not logged in".
