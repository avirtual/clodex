# cli/src/pin-file.js

## pinFile

The folder is `pins` beside the default contexts file (`contextsPath`); the file name is the first 32 hex characters of sha256 over the pin's text, plus `.pin`, and the content is that text.
A path the pin options would not take (`pin-path`) is refused before anything is made.
The folder is made with one `mkdir`, mode 0700; its parent must exist. A folder that is a link, of another user, or open to group or others is refused (`pin-folder`) and never repaired.
A pin file that is not a regular file with exactly that text is refused (`pin-file-differs`), never overwritten and never removed: a changed pin must stop the caller.

## writeNew

The text goes to a temp name with mode 0600 and then gets its final name with `link`, which fails where `rename` would replace a file another process made first.
The only removal is one `unlink` of the temp name this call made. The `fsync` before the link keeps a power loss from leaving an empty pin file, which would be refused for good.
Any other failure to write is `pin-file-unwritable`.
