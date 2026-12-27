# ipc-handlers.js

## stripBytes

`bytes` on a gather plan item is the library file's whole contents, carried so
`applyGather` can write it without a second read. It is stripped from the
`team:gather` reply only — `applyGather` runs inside `gatherTeam`, before this
handler sees the result, so the leaf and the `[agent:team gather]` intent path
still have it.

## enableAccounts

The `accounts:*` family is gated by ABSENCE of registration, the
`enableDrawerServices` shape, not by a flag the handler consults: web-host
dispatches any registered channel by name, so registration IS the capability
there. web-host.js grants it: every web caller already reaches the ungated
`session:create` (a `$SHELL` on the box) and `session:setArgs` /
`session:restart`, which move a seat to any `CLAUDE_CONFIG_DIR`, so refusing
the family protected nothing.

## selectionOwner

The owner of a peek is an id minted here per `e.sender`, never a value from the
payload: a page that could name its owner could release another page's selection.
`gone` is the sender's own `isDestroyed()`. On the web host that is the socket no
longer being open, so a page whose network died without a close frame holds its
peek until the 120 s expiry.

## enablePluginAdmin

`plugin:setEnabled` is absent from the web host's handler map and also refuses a
non-desktop caller where it is registered. The other plugin management calls ride
the shared `plugin:invoke`, which has to stay registered, so `HOST_DESKTOP_ONLY`
in plugin-host-engine.js gates those per call.

## viaOperator

`plugins:writeBundleFile` is registered on every host, outside `enablePluginAdmin`,
and answers the desktop window or a web connection that may write to terminals:
such a page can change the same files through a shell. What may be written is
decided in the loader's `writeBundleFile`, the same for both. `plugin:catalog`
answers the real `editable` to the same senders and `false` to the rest, so the
library drawers offer no save the host would refuse. The kind goes to the loader
as it came: turned into a string first, `['templates']` would be written without
the merge that keeps the fields the form does not own.

## secureTransportOfSender

`accounts:setApiKey` refuses unless this dep answers exactly `true`; an absent
dep refuses. main.js answers `true`; web-host.js answers `true` only for a
connection whose peer address was loopback or whose `Origin` was `https:` when
the socket was accepted. The other six `accounts:*` channels are not gated.
Unverified: a client behind a published Docker port likely arrives from the
bridge gateway, not loopback, so `http://localhost:<port>` would be refused.

## terminalWriteOfSender

`isOperator` answers the desktop surface or a sender this dep answers exactly
`true` for; an absent dep refuses. It gates `messages:*`, closing and reopening
notes, the all-workspace scope of `requests:*`, the sandbox setup log, the lead
exec grants setting, the `drawer:*Selection` channels, `workspace:delete` and the plugin methods a manifest marks
`operator`. web-host.js answers it from
`canWriteTerminals`, the check that also admits `pty-input` frames, so a web
connection that can type into a seat gets them and any other does not.
Do not replace it with a surface test or `viewerOnHost`.

## envLockedSettings

The predicate is the coercer each resolver uses, not "the variable is set". Both
`resolveRemoteBasePathSetting` and `resolveRemotePort` fall back to the STORED
value when the variable is set but fails coercion, so a lock keyed on mere
presence made the field read-only and the note claim the box served a value it
did not. Widening this back to a truthiness check re-opens that lie.
