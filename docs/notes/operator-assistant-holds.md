# operator-assistant-holds.js

## createHolds

`highest` is asked at every start, not only after damage: a file moved aside on the last start is simply missing on the next one if nothing was saved in between, and an event with a reused number is dropped by the queue as already known.
