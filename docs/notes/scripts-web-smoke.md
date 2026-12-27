# scripts/web-smoke.js

## nodeExtras

A node on empty folders has `proxyEnabled` true and `proxyUrl` on port 7800, so without `CLODEX_WIRESCOPE` off it adopts or starts the operator's proxy. `CLODEX_WIRESCOPE_PORT` is still needed: `wirescope.status()`, which Preferences calls, probes the port whatever the gate says.
`CLODEX_SUITE_RUNNER` is on because the page offers Test Box Activity only while the test runner is on; the failing `docker` first on the PATH keeps the Sandbox dialog and the runner off the operator's containers.

`SHELL` is `SESSION_SHELL` in place of the stub of `scripts/scratch-host.js`, which prints the marker and exits, so a session on it ends at once. The node's whole environment is the one `headlessSpec` builds: `HOME` is the run's temp folder and `ENV` is unset, so the `/bin/sh` a session gets, interactive and no login shell, reads no start file of the operator.

## JOURNEY

It proves that the page can create a `bash` session, that keys reach the shell (the script reads `TYPED_FILE` from disk), that the shell's output is drawn (a row reads `SHOWN_PROOF` exactly) and that a delete by the row's menu ends the shell process. It does not prove an agent session, a second window, a reconnect with a live session, a remote page, or a page with a token.
The rows are read from `.xterm-rows`, which only xterm's DOM renderer fills. A fresh node has the WebGL terminal off; with it on, the terminal is a canvas and `renderedRows` finds nothing.
The text goes in as one `Input.insertText`, so xterm gets it as text input and only Enter as a key press. Mouse presses are debugger events with a real hit test, so a control covered by another element fails the step.

## SPEECH

It proves in a real browser that the tick claims speech from the node, that a reply reaches `speechSynthesis.speak` with an on-device voice, and that the browser runs the utterance. The `speak` event is put on the page's own socket by `deliverEvent`: the node runs only `bash` sessions, so no turn ends on it. The host half is `test/page-speech.test.js`.
Without an on-device voice only the "not available" state is checked; the `info speech` line names which one it was.
`speakAfterReload` proves the first reply after a page load. It learns of the resume from the page's socket, and it must not open Preferences or call `getVoices`: either one asks for the voice list before the reply does. It does not pin the `getVoices()` call of `openWebSpeech`: on Electron for macOS the step stayed green without that call. `test/web-speech.test.js` pins it.

## speechWatch

It is evaluated before the page's scripts, so no utterance can reach the browser with its volume above 0. A hidden window has no focus: `deliverReply` turns `Emulation.setFocusEmulationEnabled` on for the focus that `mayspeak` asks for, and off again. Never turn it on before the page loads: a focused page on a fresh node opens the first-run setup over every other dialog.

## deleteSession

The step requires the empty list's note (`LIST_NOTE`) to be gone before the row is measured. The page removes the note when it adds a row; this wait only names the cause if that breaks.

## PHONE

It proves that the node's phone page (`renderer/remote.html`, on the wire port) loads without a script error, that its event stream opens and that its first session list is drawn. It is read-only: the steps get no way to press or type, and the script sends no POST to the wire port. It does not prove an open chat, a send, a restart, the Assistant row, or a page with a token.
The phone steps run between `JOURNEY` and `JOURNEY_END`, so the shell session is alive: `/api/sessions` has no type filter, and an empty list proves that the page leaves `bash` sessions out.
`PHONE_ALLOWED_ERRORS` holds the one error a node without an Assistant logs; any other error on the page fails the step.

## ANSWER_BOUND_MS

It must stay above `SURFACE_BOUND_MS`, which `pickMenu` can spend inside the page before it answers. The wait for the first screen does not use it: that loop checks its `WELCOME_BOUND_MS` deadline only between answers, so a page that never answers there runs to `OVERALL_MS`.

## runWindow

Electron ends with exit code 0 when it is told to quit or its last window closes, so without the `before-quit` handler a window that ended early would read as a green check.
