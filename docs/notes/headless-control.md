# headless-control.js

## openControl

`bind` creates the socket file with the mode the umask leaves, and Node binds a
path inside the `listen` call itself, so the umask set around that call gives the
file mode 0600 from its first moment. A `chmod` after `listen` would leave a
window. Only the error of a failed bind arrives later, on `opened`.

libuv removes the socket path when the server closes, whatever is there by then.

A stop is carried out only when its answer was written without an error: a node
that was busy may read the request after its client gave up and told the operator
that nothing was stopped.

The node never closes the connection of an accepted stop. Its end is what
`askBackgroundNode` takes as proof that this process ended; a close from the node
itself would turn that proof into a claim.

## askBackgroundNode

A node removes its record and pid file before its process ends, so `--stop`
reads the pid file before it sends the request and asks `holder` about that text;
the pid probe is used only when the holder could not name the node then.

## release

Runs after `engine.shutdown()` and before the process ends, so the record is gone
when the client sees the connection close.

## SOCKET_PATH_LIMIT

`sun_path` holds 104 bytes on macOS and 108 on Linux, one of them for the closing
zero.

## clearLeftovers

Only a start that holds the folder lock and the pid file may call it: until then
the record and the socket can belong to a running node.

## NOBODY_LISTENS

`ECONNREFUSED` is what a socket file without a process answers, on both systems.
