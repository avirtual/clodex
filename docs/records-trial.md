# The records writer trial

One lead records as it works for a week; at the end an independent reader lists
what was decided in the lead's transcript, and `scripts/records-trial.js` compares
that list with the records. This page is the protocol for the operator and the
grader.

## Setup

- One lead, on a project the operator works in daily, on the node the operator
  types at, after the records commands are merged and the app restarted.
- The operator grants the lead `clodex-records` and tells it once to record as it
  works. No digest, no assistant, no reminder. One week.

## At the week's end

1. Extract the rows the reader sees (run from a source checkout):

       node scripts/records-trial.js rows <seat> --since <iso> --until <iso> > rows.jsonl

   One JSON line per row: `{ id, ts, conversation, shape, client, text }`.
   `shape` is `typed` (what the operator typed, a queued prompt included),
   `from-user` (an `[agent:from user]` delivery, with its `(via …)` client) or
   `prose` (the lead's own prose). Human rows are full length with pastes
   unwrapped. The window is `since` inclusive, `until` exclusive; a row with no
   time is left out.

   The seat's transcripts are found through `~/.clodex/sessions/<seat>/seat.json`
   (`cwd` and every session id the seat has held) under `~/.claude/projects/`.
   `--transcript <file>` (repeatable) names the files instead; `--home` and
   `--claude-projects` move the two roots. Claude transcripts only. Each tracked
   session with no transcript is named on stderr with the paths tried, and `rows`
   fails when it finds none: a seat on another account (`CLAUDE_CONFIG_DIR`) or a
   session resumed from another directory needs `--transcript`. A row id seen in
   an earlier file is kept once.

   A long `[agent:from user]` message delivered as a file is only its pointer,
   `Message (N bytes) attached: @path`, in the row: its words are neither
   readable nor matchable, so the grader counts an item there as an omission
   cause, not a writer miss.

   Every row that contains `[agent:exec clodex-records]` (the request) or
   `[agent:exec] clodex-records` (the reply line) is dropped, so the reader cannot
   see the records. Exec replies are never human or prose rows, so they are also
   dropped by shape; the text rule covers a reply that lands inside another row,
   and drops that row whole, operator text included. stderr gives the number of
   rows dropped this way.
   The reply line shape is taken from `docs/exec-tools.md` and pinned by a
   fixture; **to be confirmed on the first live run**: check that `rows.jsonl`
   carries no record text, and that a call made through the MCP `exec` tool
   leaves no trace in it either.

2. Give `rows.jsonl` to a separate seat that has never seen the records,
   preferably of another model family. It writes `list.jsonl`, one JSON line per
   item:

       { "n": 1, "row": "<row id>", "class": "ruling", "text": "…", "corrects": null }

   `class` is one of `ruling`, `decision`, `commitment`, `closure`, `correction`.
   `corrects` is the `n` of the item a `correction` corrects, or `null`. `reconcile` refuses a list whose `n` is not a unique positive integer, or whose `corrects` names no `n` in it.

3. Reconcile:

       node scripts/records-trial.js reconcile <scope> --rows rows.jsonl --list list.jsonl [--json]

   It prints:

   - items matched to a record: a clause quote of the record, in normal form, is
     contained in the normal form of the item's row;
   - **omissions**: items with no record, by class;
   - records with no item;
   - for each `correction` item: whether each matched record carries a
     `supersedes` edge, whether an edge lands on a record matched to the item it
     `corrects` (`unknown` when that item has no record or `corrects` is null),
     and the minutes from the row to the record's `recorded_at`;
   - for every clause quote, how many human-shaped rows contain it (0, 1, more);
   - the human-shaped rows whose normal form occurs more than once in one
     conversation.

   The normal form drops hook-context blocks, replaces each pasted block by its
   body, collapses whitespace runs to one space and trims. Matching is case
   sensitive and by quote only.

4. `node scripts/records-trial.js stats <scope> [--json]` prints records per day,
   per kind and per `taken_by`; clauses with and without a quote; edges by `how`;
   edges whose target clause has a quote.

## Grading

The code decides nothing about meaning. A grader matches the remaining items to
records by meaning; the operator reads the disagreements both ways: items with no
record and records with no item.

| # | Measure | Source | Proposed mark |
|---|---|---|---|
| 1 | Records written | `stats` | Reported |
| 2 | Omissions | `reconcile` omissions, by class | Rulings: at most 1 in 10 |
| 3 | Corrections captured | `reconcile` corrections | At most 1 in 10 missed |
| 4 | Correction time | `reconcile` corrections, minutes | Median under 10 minutes |
| 5 | Stale live clauses | grader | At most 1 in 20 of clauses touched |
| 6 | Over-reach | grader; `stats` quoted clauses | At most 1 in 20 |
| 7 | Quote uniqueness | `reconcile` clause quotes | Reported |
| 8 | Repeated rows | `reconcile` repeated rows | Reported |
| 9 | Reversal load | `stats` edges whose target is quoted | Reported |
| 10 | Reads | the lead's transcript; the operator's count | Reported |
| 11 | Term clashes | grader | Reported |
| 12 | Friction and cost | refusals; tokens and seconds per record | Reported |

Not measurable here: whether a quoted ruling was the operator's own words, the
binding rate, the unattested share. Other sources of human-shaped rows on the
trial node are a plugin `inject` and a message sent as `user` through the API; the
operator sees them when reading the disagreements.
