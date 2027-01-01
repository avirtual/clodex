# scripts/clodex-ctl-admin.js

## contextsFile
HOME-based on purpose: clodexctl reads `~/.clodex/cli/contexts.json` from `os.homedir()`, not from `CLODEX_HOME`, so the launcher must read the same file the child will.

## runsDir
`ctl-runs/` lives beside `run/`, never under `run/<name>/`, which every exit path removes; run logs and records must survive a restart.

## tokenize
A copy of `tokenize` in ctl-service.js (same quoting and escapes, no shell). The script is copied flat into `~/.clodex/bin`, so it cannot require the original; change both together.

## childEnv
Deletes `CLODEX_URL`/`CLODEX_TOKEN`: the CLI's `resolve` lets env override an explicit `--ctx`, so an app environment carrying them would re-target every wire verb. `ELECTRON_RUN_AS_NODE=1` lets `CLODEX_NODE` (the Electron binary under the desktop app) run `CLODEX_CTL`, which is an asar path in the DMG; plain node ignores it.
It sets `CLODEX_DEPLOY_NO_ENROLL`: the refusal in `deployLocator` is the early, readable stop, and this env is what holds when the record changes after the check.

## redact
`KEYED_TOKEN_RE` also accepts `=` before the key so a systemd `Environment=CLODEX_REMOTE_TOKEN=…` line is caught. The 48-hex pattern matches the `randomBytes(24)` wire token a deploy mints before it is saved. `redactionTokens` is re-read at child exit because a deploy saves a new token mid-run.

## runWorker
The clodexctl child is spawned `detached` so the ceiling kill reaches the installer's vendor children. The worker is a grandchild of the Electron main process (the exec dispatcher spawns the launcher), never of the seat's CLI, so the seat's credential sandbox does not wrap it. Progress dms are passive and capped at one per `THROTTLE_MS`; dm failures never abort the run. The result dm is sent after the record is written and the lock released. `ctl-admin` is deliberately absent from system-senders.js: a non-system sender's body goes through `defuseSenderLines` (session-manager.js `_buildDeliveryText`), so an `[agent:from …]` line in remote deploy output is quoted rather than read as a message from another sender. The worker writes its own `workerPid`, so the launcher never rewrites the record after the spawn; `claimLock` rewrites the lock only while it still names this seq (a read-then-write, so a sub-millisecond window remains).

## sweep
Reconciles on lock present + pid dead + no final record; it never re-runs anything. A record whose `workerPid` is still alive is skipped when re-sending undelivered results, so a worker mid-retry is not doubled.

## buildArgv
`-o json` is forced on every verb: every CLI prompt site throws `EXIT.USAGE` under `flags.json` before prompting (pinned in test/ctl-admin.test.js), so no built argv can block on stdin. `deploy` gets `--force` so the record is re-stamped with `deploy.flavor`/`webPort` (a later `upgrade` routes on it) and because ssm refuses to deploy over an existing name without it.

## deployLocator
A record with `ssh` and no `deploy.flavor` is inferred as an ssh-installer node; `docker` is only ever taken from `deploy.flavor`. Helm gets no `--port`: the carried values restore it. An agent `--docker` is refused even on a docker record: the flavor already comes from the record, so the flag would add nothing. An ssh record is refused, pinned or not, unless its `ssh` is the very string the line passes to `--ssh` and a truthy `remotePort` is all digits: a line that does not match its record is a first deploy for the verb, and a first deploy enrolls.

## allocSeq
The `wx` create of `<seq>.json` is the allocator; `next` is only a hint, so concurrent launchers never share a seq.

## VERB_TABLE
Ceiling reasons: deploy/upgrade: ssh installer + verify + token delivery; CloudFormation + fargate verify; helm `--wait`. undeploy: `--wait` on a stack delete.

## noteEnrollment
Reads the raw stdout line, because `redact` would turn a context name of 48 hex digits into `***`; stderr is ignored because remote output can forge it there. It is a record field, not an `outcome` value, so `unknown` and `failed` keep their meaning. It writes at once, so a killed worker keeps the fact, and catches its own error, because a throw in the `data` handler would end the worker and orphan clodexctl; `finish` writes it again.
