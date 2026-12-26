# scripts/web-smoke.js

## nodeExtras

A node on empty folders has `proxyEnabled` true and `proxyUrl` on port 7800, so without `CLODEX_WIRESCOPE` off it adopts or starts the operator's proxy. `CLODEX_WIRESCOPE_PORT` is still needed: `wirescope.status()`, which Preferences calls, probes the port whatever the gate says.
`CLODEX_SUITE_RUNNER` is on because the page offers Test Box Activity only while the test runner is on; the failing `docker` first on the PATH keeps the Sandbox dialog and the runner off the operator's containers.

## runWindow

Electron ends with exit code 0 when it is told to quit or its last window closes, so without the `before-quit` handler a window that ended early would read as a green check.
