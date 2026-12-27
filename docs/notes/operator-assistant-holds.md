# operator-assistant-holds.js

## createHolds

`highest` is asked at every start, not only after damage: a file moved aside on the last start is simply missing on the next one if nothing was saved in between, and an event with a reused number is dropped by the queue as already known.

`highest` answers null when the queue file exists but cannot be read. With no `next` from `holds.json` either, no number is given: a request is listed without one until a later `sync` can read either file.

`sync` asks `highest` again until it answers, also when `holds.json` gave `next`: a save that failed leaves that number behind the queue.
