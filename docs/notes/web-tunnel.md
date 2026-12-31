# web-tunnel.js

## httpAnswers

Measured with OpenSSH 10: `ssh -N -L` to a socket file with no listener stays alive
and resets every request; `ExitOnForwardFailure` does not fire. The same forward
answers again once the listener is back. So a TCP connect to the local port succeeds
while nothing serves the page, and only an HTTP status line tells the two apart.

`HEAD`, because the answer's body is never read and a page is megabytes.

## PROBE_MS

One attempt's time for a first answer. It covers ssh's `ConnectTimeout=10` plus the
login, and the seconds a vendor CLI needs to start; ending an attempt sooner would
keep a slow tunnel from ever coming up. Below `STABLE_MS`.

## PROBE_POLL_MS

Each refused try on a socket or port with no listener can leave a line in the far
sshd's log, so the gap is not shorter.
