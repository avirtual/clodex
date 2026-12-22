# operator-assistant-prompt-file.js

## promptOutsideArchive

The app reads files inside `app.asar` through Electron's patched `fs`; `claude` and `clodent` are other programs, for which that path does not exist. The copy is written again at every process start, so an updated app replaces the old text, and it lies in the Assistant's home because the Assistant is not a session and has no `run/<name>/` directory.
