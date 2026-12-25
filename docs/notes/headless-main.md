## guardConsole

An error does not destroy a process stdio stream: every later write raises `error` again, so the `consoleClosed` mark, not the stream state, stops the writes.
