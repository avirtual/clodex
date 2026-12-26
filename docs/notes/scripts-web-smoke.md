# scripts/web-smoke.js

## nodeExtras

A node on empty folders has `proxyEnabled` true and `proxyUrl` on port 7800, so without `CLODEX_WIRESCOPE` off it adopts or starts the operator's proxy. `CLODEX_WIRESCOPE_PORT` is still needed: `wirescope.status()`, which Preferences calls, probes the port whatever the gate says.
`CLODEX_SUITE_RUNNER` is on because the page offers Test Box Activity only while the test runner is on; the failing `docker` first on the PATH keeps the Sandbox dialog and the runner off the operator's containers.

`SHELL` is `SESSION_SHELL` in place of the stub of `scripts/scratch-host.js`, which prints the marker and exits, so a session on it ends at once. The node's whole environment is the one `headlessSpec` builds: `HOME` is the run's temp folder and `ENV` is unset, so the `/bin/sh` a session gets, interactive and no login shell, reads no start file of the operator.

## JOURNEY

It proves that the page can create a `bash` session, that keys reach the shell (the script reads `TYPED_FILE` from disk), that the shell's output is drawn (a row reads `SHOWN_PROOF` exactly) and that a delete by the row's menu ends the shell process. It does not prove an agent session, a second window, a reload or reconnect with a live session, a remote page, or a page with a token.
The rows are read from `.xterm-rows`, which only xterm's DOM renderer fills. A fresh node has the WebGL terminal off; with it on, the terminal is a canvas and `renderedRows` finds nothing.
The text goes in as one `Input.insertText`, so xterm gets it as text input and only Enter as a key press. Mouse presses are debugger events with a real hit test, so a control covered by another element fails the step.

## deleteSession

The empty list's note must be gone before the row is measured. A new row is drawn below the note (`LIST_NOTE`); up to 250 ms later the page's list redraw (`createSidebarHold`) removes the note and the row moves up by its 49 px, from y 251 to 202. A right-click aimed at the old place lands on the list itself, so the page asks for no menu.
Measured on ten traced runs: the redraw came 0.18 to 0.28 s after the click on the terminal, the right-click 0.22 to 0.26 s after it, and the one run in which the redraw fell between measuring and clicking (1 to 2 ms) failed. Without the phone steps the right-click would come at about 0.06 s, before the redraw.
The wait comes before the pointer reaches the list: while the pointer is over the list, the redraw keeps the note.

## pageLine

`press` adds it to the error for a missing target, so a failure says whether a menu was open and with which rows, or whether the page lost focus.

## PHONE

It proves that the node's phone page (`renderer/remote.html`, on the wire port) loads without a script error, that its event stream opens and that its first session list is drawn. It is read-only: the steps get no way to press or type, and the script sends no POST to the wire port. It does not prove an open chat, a send, a restart, the Assistant row, or a page with a token.
The phone steps run between `JOURNEY` and `JOURNEY_END`, so the shell session is alive: `/api/sessions` has no type filter, and an empty list proves that the page leaves `bash` sessions out.
`PHONE_ALLOWED_ERRORS` holds the one error a node without an Assistant logs; any other error on the page fails the step.

## ANSWER_BOUND_MS

It must stay above `SURFACE_BOUND_MS`, which `pickMenu` can spend inside the page before it answers. The wait for the first screen does not use it: that loop checks its `WELCOME_BOUND_MS` deadline only between answers, so a page that never answers there runs to `OVERALL_MS`.

## runWindow

Electron ends with exit code 0 when it is told to quit or its last window closes, so without the `before-quit` handler a window that ended early would read as a green check.
