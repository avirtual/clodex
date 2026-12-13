# operator-assistant-service notes

## createService

The supervisor is constructed when the service takes the lock, so `reapOrphan` runs before any send; constructing it spawns nothing. Channel, tools, acts and conversation are built at the first `send`, the channel before the first spawn, since the supervisor reads `channelEnv` only when it spawns.

The lock is `headless-lock.js` `acquireLock` on `service.lock` under the home: a holder whose pid is dead, or alive with a different process identity, is taken over. A live holder with no recorded identity is kept: `cmdline` defaults to `() => null`, so `headless-lock`'s command-line fallback refuses.

## viewOf

The mandate is set on a prototype view of the conversation's job, not on the job: state, generation and `calls` are read through to the live job, so a call recorded by the tools lands on the job the conversation reports in the answer's `tools`.

## mandateFor

Only an `operator` job in a scope whose team `hasTeam` accepts gets `request_status` and `message_lead`; a `challenge` gets the reads, `front` gets the reads over `'*'`, and a scope with no local team gets an empty verb list, so every call is `not in mandate`.

## secretIn

`secretIn` is true when `redact` changes the value, so the acts gate and the entry redaction match on the same key read in `build`; before `build` reads the key it is false.
