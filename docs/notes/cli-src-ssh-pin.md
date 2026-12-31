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
The text is split on `\n` only, and a line is a key, or a key, one space and the value byte for byte. Do not split with `linesOf`, trim, or skip an odd line: each turns a set value into `none` or an absent key.
Measured on OpenSSH 10.6 (`ssh -F /dev/null -G`): `-S 'none '` prints `controlpath none ` and `-S ' none'` prints `controlpath  none`; both set a control path.
A carriage return inside a value is printed inside the line. A CRLF text refuses, because a value that ends in a carriage return must not read as the value without it.
Measured on OpenSSH 10.6: a newline in a free-text value prints a second line, so `-b $'192.0.2.7\ncontrolpath none' -S /tmp/made-up-master` prints a made-up `controlpath none` before the real one. A repeated read key therefore refuses; keeping the first or last would trust one of them.
Keys the library does not read (`identityfile`, `sendenv`, the forwards) repeat in normal output, so the repeated-key rule must not cover them.

## checkPinnedCall

An argument with a control character refuses `argv-control` before `run`: a newline in one makes `ssh -G` print lines the caller chose. `capture` applies the same rule to the ssh options and the destination.

## parseDiscovery

A `Server host certificate` line refuses `host-certificate`. Not measured (no certificate host at hand): the line's text is taken from OpenSSH's source.

## discoveryArgv

Measured on OpenSSH 10.6: a call that rides a shared connection prints no host key line, so discovery turns sharing off with `ControlPath=none`, ahead of the caller's options.

## capture

A pin claims "the same ssh host key and configured destination", never "the same machine": a copied host key passes on another machine, and a reinstalled machine with a new key does not.

## unsupportedReason

Checking off, a known-hosts command, DNS trust, a jump host and a proxy command are refused, and so is a host certificate (`parseDiscovery`). A refusal ends the attempt: a caller never falls back to an unpinned call.
