# cli/src/ssh-pin.js

## pinOptions

Measured on OpenSSH 10.6: the first `-o` of a name on the command line wins, so these options must head the argv; one caller option before them can undo the pin.
Measured on OpenSSH 10.6: without `KnownHostsCommand=none` a command that prints the server's real key lets a wrong pin through.
`RevokedHostKeys` is left unset on purpose: a caller's or the user's revocation file stays in force.

## discoveryArgv

Measured on OpenSSH 10.6: a call that rides a shared connection prints no host key line, so discovery turns sharing off with `ControlPath=none`, ahead of the caller's options.

## capture

A pin claims "the same ssh host key and configured destination", never "the same machine": a copied host key passes on another machine, and a reinstalled machine with a new key does not.

## unsupportedReason

Checking off, a known-hosts command, DNS trust, a jump host and a proxy command are refused, and so is a host certificate (`parseDiscovery`). A refusal ends the attempt: a caller never falls back to an unpinned call.
