# docs/notes/seat-file-watch.md

## watchSeatFiles

Watches files, never their directory. On macOS a directory watch goes through FSEvents and its `close()` blocks the main thread until `fseventsd` answers: 0.15 to 3 s per seat measured on 2026-12-22. A file watch uses kqueue and closes in microseconds.

## settle

libuv's kqueue file watch is one-shot: it is registered only at the next loop poll after `fs.watch` returns, and re-registered only after the event callback returns. A write inside either gap raises no event, so the handler is owed one more read. Two `setImmediate` turns are needed, because a watch opened in a callback is registered in the following loop iteration. inotify queues in the kernel and has neither gap.

## arm

`rename` always re-arms, with no inode comparison: Linux filesystems reuse inode numbers at once, and libuv on macOS also reports a same-length in-place overwrite as `rename`, where re-arming the same file is harmless.
