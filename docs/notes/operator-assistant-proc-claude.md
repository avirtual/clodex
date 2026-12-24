# operator-assistant-proc-claude.js

Measured on Claude Code 2.1.355; the recorded lines are in `test/fixtures/stream-claude-plan/`.

## QUIET_LINE

A user line with `shouldQuery: false` and empty content makes the CLI print its `init` line and a zero-turn `result` with no API request, and adds nothing to the next request. An empty string instead of an empty list adds a `(no content)` block to the prompt.

## BUILTIN_AGENTS

`init.agents` lists these five names even with every tool off; without an Agent tool none of them can be started.

## classify

A plain 429 also arrives with a `rate_limit_event` whose status is `rejected`; only a plan limit names its window in `rateLimitType`.

`isUsingOverage: true` keeps the status `rejected`: the plan window is used up and credits pay, so only the text of the result says whether that turn reached a limit.

## FIXED_ENV

The empty `CLAUDE_SECURESTORAGE_CONFIG_DIR` is what lets a separate config directory use the operator's normal login. Leaving it out gives "Not logged in".

## CACHE_MARK

The CLI puts three `cache_control` marks of its own on every request (two on the system text, one on the last message), and four is the API's limit, so `turnContent` marks one block only. Seen with a fake API through repeated tool rounds of one turn: always four, the history mark staying in place. The API refuses a longer mark that comes after a shorter one, so the history mark must never outlast the CLI's own.

The probe scenario `cache-ttl` shows the CLI's marks in each state. With the plan allowance they are one hour. On usage credits (`isUsingOverage`) the first request of a process carries one hour and every later one five minutes, ahead of the history mark, which the API refuses. `ENABLE_PROMPT_CACHING_1H=1` in `FIXED_ENV` keeps them at one hour in both states, so the two go together. `FORCE_PROMPT_CACHING_5M` beats it; `envFor` passes no such name on.

## onProgress

Each `api_retry` line counts as progress. The waits between the 10 retries carry jitter, so the period can pass the 180 s turn stop although it was measured at 176 to 177 s; the CLI's own retry count bounds it.

## RELAY_LOST_RE

Seen on Claude Code 2.1.357 (`e12-connection-lost.json`). A refused or reset connection ends, after the CLI's own 10 retries (170 to 183 s), as a result with `api_error: "connection_failed"` and no status. When Clodex's port stands in between and only wirescope is gone, the port answers and the CLI reports a plain 502 whose text carries the `upstream error:` body `WireProxy` writes; that text is the only thing that tells it from a 502 sent by the API.

## initMisses

With a base URL set and the operator's normal login, the CLI still reports `apiKeySource: "none"`, and the start makes no request (2.1.357, quiet line only).
