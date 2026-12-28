# headless-startable.js

## restoredSessions

Repeats two rules of the persistence load in stores.js (`isSessionList`, and `copyMovedAsideAfter`: a moved-aside copy newer than `sessions.json.bak`), because importing stores.js builds stores that write. A change to either side belongs on both; test/headless-startable.test.js compares the two on one folder.
