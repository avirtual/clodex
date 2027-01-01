# cli/src/transport.js

## sshArgv

Measured on OpenSSH 10.6: `-L <socket path>:127.0.0.1:<port>` works, and ssh makes the file with mode 600.
Measured on OpenSSH 10.6: a bind on a file that exists exits 255 under `ExitOnForwardFailure=yes`.

## makePrivateSocket

Measured on OpenSSH 10.6: ssh does not remove the socket file when it ends.
macOS takes at most 104 bytes for a socket path; `MAX_SOCKET_PATH` stays below that.
OpenSSH reads a backslash in a forward argument as an escape of the next character (not measured).

## openTransport

Measured with a TCP local end: a local process that took the picked port before ssh did received the first request and its wire token; ssh gave up about 400 ms later.
For a context with `sshPin`, in this order: the pin file (`pinFile`); the user's and the global known-hosts files searched for a revoked line of the pinned key (`revokedReason`); the argv with the pin options directly after `ssh`; `checkPinnedCall` on it; the spawn of that same argv. A refusal at any step ends the open, and nothing falls back to an unpinned call.
The check is on the exact argv because options after the pin options still change the call (`pinOptions` in `docs/notes/cli-src-ssh-pin.md`).
The revoked search is needed because the pin options replace the known-hosts files, so ssh itself no longer sees a `@revoked` line in them. A known-hosts name that is not an absolute path is refused (`known-hosts-path`): it would read as missing.
The local port is looked at again after the check, which runs ssh twice and gives another process time to take the port.
The ssh destination, the kubectl target and the gcloud instance are refused for a leading hyphen by `refuseHyphenValue`, called here and by the entry validator, not inside the argv builders: the host's tunnel code imports `kubectlArgv` and `gcloudArgv`, and a throw there would land in its tunnel spawn.

## pinnedSshArgv

For a caller that must spawn ssh itself. The list is valid only for the spawn that follows at once.

## pinnedSshRun

In this order: the entry and the command, the pin file and the revoked search, the argv and `checkPinnedCall` on it (all in `pinnedSshArgv`); then the run of that same argv. A refusal before the run runs nothing; `run-failed` comes after it started or was tried, so the remote command may have run. Nothing falls back to an unpinned call.
The remote stdout is a secret for the caller: it, the command and the argv reach no log line, thrown message or refusal.

## runSshBytes

The limit is its own timer because `spawn`'s `timeout` signals only the direct child, is cleared at that child's exit and leaves the pipe open: a process left holding stdout would hang the call.

## tmpRoot

`ssh_config(5)`: `LocalForward` expands `%` tokens, and `${NAME}` in a socket path; `-L` splits its argument at `:`.

## installSignalReaper

The wait for ssh blocks the thread on purpose: back in the event loop, a verb whose request just failed runs on, and `upgrade` would start the installer after a Ctrl-C.

## hasExited

Before Node collects an ended child, a `kill(-pid, 0)` fails with EPERM on macOS (measured on Darwin 27.3) but succeeds on Linux, so Linux reads the state in `/proc`.

## pinRefusal

The error carries the reason word as `pinReason`.
