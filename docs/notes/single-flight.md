## singleFlightByKey

engine.js wraps `runRestoreForWorkspace` in it as `restoreSessionsForWorkspace`: on the headless host the boot restore and a web tab's `app:restore-sessions` can overlap on one workspace, and two runs each create the same entries. The in-flight entry clears on settle, a throw included, so a window reload restores again.

Every caller that joins a `quiet` run shares one `afterQuiet` pass: it empties the seats' `pendingOutput`, so a pass per caller would give the output to the first page only.

Known loss: page 1 joins the start restore and closes; page 2 has said hello but not yet asked when the flight settles.
`windowForWorkspace` is true because of page 2, so the pass drains `pendingOutput` into page 1's lost reply and page 2's own run gets no `replay`.
Left as is: any page that closes with a reply in flight loses its output the same way.
To close it, drain only when a connection that asked is still attached.
