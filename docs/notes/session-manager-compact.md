# session-manager.js (compact end signals)

## _onCompactDone
SessionStart(compact) and the transcript summary both arrive for one compact. While the sentinel is armed (or a `JsonlWatcher` runs) the summary owns the delivery; firing here as well would send the on-compact reminders twice.

## _compactRegen
Reads only `_compactContinuation`, never `_compactKept`: after the five-minute release, mail was typed into the compacting CLI and sits in its own queue, which a respawn would lose.
