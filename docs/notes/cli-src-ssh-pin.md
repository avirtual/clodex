# cli/src/ssh-pin.js

## pinOptions

Measured on OpenSSH 10.6: the first `-o` of a name on the command line wins, so these options must head the argv; one caller option before them can undo the pin.
Measured on OpenSSH 10.6: without `KnownHostsCommand=none` a command that prints the server's real key lets a wrong pin through.
`RevokedHostKeys` is left unset on purpose: a caller's or the user's revocation file stays in force.
Measured on OpenSSH 10.6 (`ssh -G`): flags after these options still change the call. `-S` (also joined or clustered) sets a control path despite `ControlPath=none`, and `-J`, `ProxyCommand`, `-p`, `-l` and `HostName` change the route or destination.
The position of the options alone does not hold the pin; `checkPinnedCall`, which reads `ssh -G` of the exact argv before the call, does.

## parseEffective

Measured on OpenSSH 10.6 (`ssh -F /dev/null -G`): `-S ''` or `-S ' '` after the pin options prints `controlpath ` with a blank value, so the control path is no longer `none`.
A key with a blank value counts as set; only an absent key or `none` passes.

## parseDiscovery

A `Server host certificate` line refuses `host-certificate`. Not measured (no certificate host at hand): the line's text is taken from OpenSSH's source.

## discoveryArgv

Measured on OpenSSH 10.6: a call that rides a shared connection prints no host key line, so discovery turns sharing off with `ControlPath=none`, ahead of the caller's options.

## capture

A pin claims "the same ssh host key and configured destination", never "the same machine": a copied host key passes on another machine, and a reinstalled machine with a new key does not.

## unsupportedReason

Checking off, a known-hosts command, DNS trust, a jump host and a proxy command are refused, and so is a host certificate (`parseDiscovery`). A refusal ends the attempt: a caller never falls back to an unpinned call.
