# web-socket-path.js

## prepareSocket

The folder is private from before the socket exists. That is why the time
between the listen and `finishSocket`'s chmod is not a window for another
account: the socket is born with a wider mode, but nobody else can enter its
folder to reach it. A caller that listens without an ok from here has that
window.

A socket file outlives a killed listener, so one found at the path may be left
over or may belong to another node that is running now. Only a refused connect
removes the file; a timeout, a permission error or any other answer counts as a
live listener. A refusal is not proof that the owner is dead: a socket that is
bound but not yet listening refuses too, and by its source (not measured here)
macOS also refuses when a live listener's accept queue is full.

The connect is an ordinary one: a live listener sees a connection that closes
at once without a byte.

## parentFault

A mode other than exactly 0700 is refused, never repaired. A folder that
someone else made or widened may already hold their entries, and a chmod would
make it look private with those entries still inside. 0500 is refused too: a
socket cannot be made in it.

## MAX_SOCKET_PATH

The OS keeps a socket address in a fixed field: 104 bytes on macOS, 108 on
Linux, the ending zero included. 100 fits both.

## finishSocket

`chmodSync` follows a link and Node has no link-safe form of it on Linux, so
the entry is checked to be a socket before the chmod as well as after it.

## refuse

A caller may show or log what it gets, so an answer carries a reason key and an
errno code only. An error's message holds the path, which can name a user.
