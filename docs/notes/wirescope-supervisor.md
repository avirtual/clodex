# wirescope-supervisor.js

## _spawn

`STRIP_MCP_SERVERS` defaults to `claude_design` because the vendored proxy
defaults it OFF in code (`proxylab/transforms.py`) and `start_proxy.sh`, which
turns it on, is not what Clodex runs. Kill switch is an exported empty string
(preserved by the `??`); per-agent re-admit is `[wirescope:keep-mcp claude_design]`.

`ENDPOINT_TOKEN` is this instance's `_endpointToken`, 32 random bytes made in the constructor and kept
nowhere else; the vendored `_endpoint_auth_ok` accepts it as `Authorization: Bearer` or `?token=`, and
leaves `/_identity` open. `CODEX_AUTH_FILE_ABSENT` is under `/dev/null`, which is a device and never a
directory, so `codex.py` `_read_codex_auth` always fails and never swaps in the operator's ChatGPT login.

## start

A managed survivor predates this default, so it is restarted once on the
`_upgradeTried` latch when it does not report the strip at `/_identity`.
The same latch restarts a managed survivor whose pid is not in `_tokenedPids`: a proxy from an earlier
launch holds that launch's token, which this process cannot know, so every app start replaces its
surviving proxy once (the proxy's in-memory account logins reload on the next seat turn). An external
proxy is never restarted and is never sent the token.
The arm is derived on every `start()` from the proof, not latched: a `ps`/`lsof` timeout reads as
external and disarms, and the next proven `start()` (every `settings:set` runs one) arms again.

## _reclaimPidFile

A 2 s `lsof`/`ps` timeout returns null, which reads as "not adopted", so under box load a negative
test passes for the wrong reason; the tests drive canned output through the injected `exec` dep and use the real binaries only in the one smoke test.

## _isProxy

The command-line fallback matches `uvicornArgs` only; argv carries no `WARMTH_DB`, so a user-started proxy on the same host and port with the same args passes it. It is reached only for a record without a readable identity.

## _survivorPid

`_provenProxy` holds the last proven record (pid, port, identity), so the `status()` watchdog does not run a synchronous `ps` every tick; only `status()` reuses it (`reuseProof`): `stop()` and `restart()` signal the pid, so they prove it again, as does any other record or a pid that fails signal 0.

## usableIdentity

Injected from `headless-lock.js`: off Linux a recorded identity without the `utc:` prefix was read in local time, so `_isProxy` treats it as absent and falls to the command line.

## LOG_TAIL_BYTES

`_logTail` reads only the last 64 KiB of `uvicorn.log`: the whole-file `readFileSync` throws past V8's string limit (536,870,888 bytes), which one machine's 627 MB log crossed, losing the error text of a failed proxy.

## LOG_ROTATE_BYTES

`_rotateLog` renames a log over 16 MiB to `uvicorn.log.1` at `_spawn` only; an adopted survivor is never spawned, so its log keeps growing until the next spawn. The vendored prune excludes `uvicorn.log`.
