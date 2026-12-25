# suite-client.js

## handSlackMs
The runner's setup phase (tree materialize plus the team's setup command, killed at the team's `setup.timeoutMs`, else the runner's `setupTimeoutMs` of 15 min, up to 30 min) is counted by the client's run budget but not by the runner's kill timer; the slack is that setup limit plus 2 min for the kill and finish.

## handExecSlackMs
The exec ceiling counts from spawn, before the client's own start, so it sits 2 min past the client's slack.

## BOX_TIER
`probing` (a runner whose named box probe has not finished) ranks with `can-build`, the worst tier a pick accepts; a 5.208 source has no `probing` row and skips that member as `no box for this job`, which is how it treated the timeout the answer replaces.

## loadBeats
Recency (`staler`) ranks above most free slots because an `exclusive` job takes the whole runner: two idle runners of 3 and 1 slots must alternate, not send every job to the bigger one.

## PROBE_SETTLE_MS
Equals suite-runner.js `NAMED_BOX_WAIT_MS`: a runner answers `probing` after that wait while its probe keeps running and caches, so a re-ask this much later finds the settled state.

## takenEnv

A runner from before `jobEnv` refuses the whole job over a `CLODEX_` name, which
would send every merge suite home until that runner is updated.

## UNADVERTISED_MAX_TIMEOUT_MS
A runner whose info has no `limits.maxTimeoutMs` is 5.285.0 or older and kills a no-lane job at 36 min (its `DEFAULT_LIMITS.maxTimeoutMs` then); the home counts it as 36 and sends no longer job rather than let the runner clamp it.
