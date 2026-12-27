# renderer/themes.js

## onSetTheme

On the desktop the persisted theme is reported to main at load so the menu radio
and canonical settings match what was applied pre-paint. A web page must not do
that: the node's theme wins, and each browser would overwrite it on load.

## syncNodeTheme

A theme picked while the settings read is in flight was already sent to the node
after that read, so the read's answer is stale and is not applied. The pick is
counted per page in `applyTheme`: localStorage is shared by every tab of the
browser and cannot tell a pick from another tab's sync.
