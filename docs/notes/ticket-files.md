# ticket-files.js

## chainReason

Compares real paths, so a data folder that is itself reached through a link (on
macOS a temp folder is) is not refused: only what lies below `base` counts. For a
host write `base` is the project's own folder, so a link in place of that folder
is followed. For a seat's files `base` is the work root, which covers the
project's folder too.

Node has no `openat`: a folder swapped between the check and the open is not
seen.

## put

A crash between the open and the rename leaves a `.<name>.<pid>.<hex>.tmp` file.
In a report ticket's folder with the switch off, the next snapshot lists it.

## readRegular

The size cap is checked on the open file and again while reading, because a file
can grow after the `fstat`. `O_NONBLOCK` is what keeps a named pipe with no writer
from stopping the host.

## readText

For the loop's own files, which a caller can do without: every failure is `null`,
and only a missing file is silent. An error that is not a refusal is logged under
the key `unread`.

## openAppend

The tickets-viewer plugin holds a copy, because it cannot require core;
`test/board-store-links.test.js` compares the two.

## sameFolder

The part of a path that does not exist yet has no real path, so both sides are
resolved at the deepest part that does and compared as whole strings.
