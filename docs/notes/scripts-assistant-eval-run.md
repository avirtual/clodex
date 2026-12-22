# scripts/assistant-eval-run.js

## metered

The total is counted where a process is given its turn, not per question: a consult, a hand-over and the repeat after a declined message each run a turn of their own, and a count per question would pass the total.

## askOne

Acting is `dry`, not `off`: with `off` the act gate refuses before it writes the message down, so there would be nothing to score. In `dry` the delivery function is never called; the stub is the second lock.

## mountRecords

The set's `eval.js` reads its own copy of the item list, which can differ from the `--corpus` file, so scope names and records later than the cutoff are checked here.

## recordsOnlyNote

The line is added where a process is given its turn, in `metered`, not in the conversation: a consult and the general assistant get it too, and the prompt code of the app holds no evaluation branch. It comes last in the turn's context, after the prompt whose order to read the host it overrides.

## recordPorts

The live reads stay without a source when their tools are removed: host code that reads the board or the seats for its own text would otherwise show today's state.

## RECORDS_ONLY

`holds` is left out by name and stays out of the shared `LIVE_READS`, which also decides which replies carry the "read at" line. Without a source it does not refuse: it answers that no seat is waiting.
