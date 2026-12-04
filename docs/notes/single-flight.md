## singleFlightByKey

engine.js wraps `runRestoreForWorkspace` in it as `restoreSessionsForWorkspace`: on the headless host the boot restore and a web tab's `app:restore-sessions` can overlap on one workspace, and two runs each create the same entries. The in-flight entry clears on settle, a throw included, so a window reload restores again.
