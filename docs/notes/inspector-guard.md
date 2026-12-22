# inspector-guard.js

## installInspectorGuard

Node opens the inspector on `SIGUSR1` only while it owns that signal; any
listener on `SIGUSR1` takes the signal over. Without a listener the default action
returns once the packaged fuse is off, and the signal kills the app (measured on
Electron 43.0.0), so the no-op listener is needed there too. Removing the last
listener would restore that default action.

It must be the first statement of both hosts. A signal that lands before it runs
still reaches Node's own handler under `npm start` and plain Node; the packaged
app has the fuse for that window. The same window lets `--inspect-brk` stop an
unpackaged host before the refusal: whoever does that started the process.

`NODE_OPTIONS` with an inspect flag is refused even under `CLODEX_ALLOW_INSPECTOR`:
every seat inherits `NODE_OPTIONS`, so each agent CLI would open a debugger.

## isRemoteDebugFlag

Chromium opens its endpoint for one dash as well as two, and for an argument with a
leading space, so the flag is matched after a trim; an underscore or capital
spelling opens nothing (measured on Electron 43.0.0). Chromium starts the endpoint
only after `main.js` has loaded, so the refusal comes first. Plain Node rejects the
flag before the script, so for `headless-main.js` the guard reads what follows it.

## relaunchOptions

`app.relaunch()` repeats the original arguments, but the allow variable was
deleted from the environment at startup, so a repeated `--inspect` or
remote-debugging flag would be refused and the app would not come back.
