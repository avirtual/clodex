# headless-startable.js

## restoredSessions

Repeats two rules of the persistence load in stores.js (`isSessionList`, and `copyMovedAsideAfter`: a moved-aside copy newer than `sessions.json.bak`), because importing stores.js builds stores that write. A change to either side belongs on both; test/headless-startable.test.js compares the two on one folder.

Like `persistBackupAt` in stores.js, only ENOENT on the backup means nothing to restore. Any other error from that stat or the folder read is thrown: the store refuses to save in that state, so the listing must not say nothing starts.
