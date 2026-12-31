# cli/src/transport.js

## sshArgv

Measured on OpenSSH 10.6: `-L <socket path>:127.0.0.1:<port>` works, and ssh makes the file with mode 600.
Measured on OpenSSH 10.6: a bind on a file that exists exits 255 under `ExitOnForwardFailure=yes`.

## makePrivateSocket

Measured on OpenSSH 10.6: ssh does not remove the socket file when it ends.
macOS takes at most 104 bytes for a socket path; `MAX_SOCKET_PATH` stays below that.

## openTransport

Measured with a TCP local end: a local process that took the picked port before ssh did received the first request and its wire token; ssh gave up about 400 ms later.

## tmpRoot

`ssh_config(5)`: `LocalForward` expands `%` tokens, and `${NAME}` in a socket path; `-L` splits its argument at `:`.

## installSignalReaper

The wait for ssh blocks the thread on purpose: back in the event loop, a verb whose request just failed runs on, and `upgrade` would start the installer after a Ctrl-C.

## hasExited

Before Node collects an ended child, a `kill(-pid, 0)` fails with EPERM on macOS (measured on Darwin 27.3) but succeeds on Linux, so Linux reads the state in `/proc`.
