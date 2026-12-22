# scripts/assistant-eval-run.js

## metered

The total is counted where a process is given its turn, not per question: a consult, a hand-over and the repeat after a declined message each run a turn of their own, and a count per question would pass the total.

## askOne

Acting is `dry`, not `off`: with `off` the act gate refuses before it writes the message down, so there would be nothing to score. In `dry` the delivery function is never called; the stub is the second lock.

## mountRecords

The set's `eval.js` reads its own copy of the item list, which can differ from the `--corpus` file, so scope names and records later than the cutoff are checked here.
