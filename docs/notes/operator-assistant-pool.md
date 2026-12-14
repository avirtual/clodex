# operator-assistant-pool.js

## routeOf

wirescope's `/agent/<name>/` route accepts `[A-Za-z0-9_.-]` only (`_ROUTE` in vendor/wirescope/proxylab/core.py), so the `~` of a topic member's encoding is written as `.` in its route; `a.core` the scope and `a/core` the topic share a route name.

## createPool

A member's tool socket is `chan/<encoded member>/tools.sock` under the Assistant home, and the socket path limit (`SOCK_PATH_MAX`, 103 bytes) is measured: in the suite's tmpdir `chan/@clodex/tools.sock` was 104 bytes. A member whose path passes the limit fails to start with `needs: socket-path`. A member named like a fixed process (`worker`) gets `chan/@worker`.

## wake

The prompt hash is compared only while the process is up: a thread rebuilt for size while warm changes its head, so the member is stopped and started on the new prompt rather than run with a head that no longer matches its messages.

## holding

A wake waiting for room is not counted against the cap; only members whose process is up, or that passed `room` and are starting, are.
