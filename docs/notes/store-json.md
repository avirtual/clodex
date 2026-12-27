# store-json.js

## createStateFile

One small JSON file of the Assistant, over `readStoreJson` and `atomicWriteFileSync`. `save` writes nothing while the last read could not open the file; `regain` reads it again then, and returns what it holds the first time that works, so a store kept in memory adds the entries on disk before it saves. A caller that skips `regain` never writes again.
