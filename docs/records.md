# Project records

A project record is a plain text file stating one decision, rule, commitment, question, outcome or observation in numbered clauses, with the words it rests on. Records are written once and never rewritten; a later record supersedes an earlier one, whole or clause by clause. What is live, what was closed and by which record, and what conflicts, is worked out from the files on every read and never stored.

Every record is unattested in this first step: no host has vouched for who wrote it or whose words a quote is. A record file cannot claim that authority itself; a file that tries is rejected.

## Where records live

    ~/.clodex/memory/<scope>/records/<id>.md

A scope is a team name, or the name of a seat with no team, and follows the session name rule. `$CLODEX_HOME` moves the root to `$CLODEX_HOME/memory`; `--root <dir>` overrides both. The file name is the record's id.

## A record

    id: avh-20261212-k3fq
    scope: avh
    node: murmur
    writer: avh-lead
    recorded_at: 2026-12-12T17:59:16Z
    kind: decision
    topics: ride-xp
    taken_by: principal
    at: 2026-12-12T17:57:01Z
    supersedes: avh-20261201-p7ma all replaces
    supersedes: avh-20261209-h4tn c4 reverses
    depends_on: avh-20261209-h4tn
    name: ride xp = experience a horse earns while it is ridden

    c1 statement: A horse earns ride XP for at most 2 hours of riding a day.
    c1 quote: a horse earns ride xp for at most 2 hours of riding a day
    c2 statement: The pay formula is kept as it is.
    c3 unknown: Whether the 2 hours are moving time or time in the world.

Header lines are `key: value`, then one empty line, then the clauses. UTF-8, LF line ends, one trailing newline, every value on one line.

- `id`, `scope`, `node`, `writer`, `recorded_at` come first, in that order. The id is `<scope>-<yyyymmdd>-<4 of a-z0-9>`, its date the date of `recorded_at`.
- `kind` (decision, rule, commitment, question, outcome, observation), `topics` (one to four slugs, space-separated) and `taken_by` (`principal` or `self`) are required.
- `at`, `owner`, `due` are optional; a commitment or a question needs `owner` and `due`. Times are UTC to the second with `Z`.
- `supersedes: <id> <all|c<n>> <how>`, where how is replaces, reverses, narrows, answers, fulfils, drops or withdraws. `depends_on: <id>`, `name: <term> = <meaning>` and `source: <log|inbox|ticket|file> <ref>` may each repeat.
- A clause is `c<n> <statement|reason|rejected|unknown>: <text>`, numbered from 1 without gaps, one to eight of them, each at most 300 characters. A clause may be followed by one `c<n> quote:` of at most 25 words, only when `taken_by` is `principal`.
- Any other key or line is rejected, and so is a key that claims authority (`by`, `attest`, `authority`, …) or stores a state (`state`, `status`, `basis`, …).

## Clause states

- `live`: nothing closes it.
- `superseded` (replaces, reverses, narrows), `answered`, `fulfilled`, `dropped`, `withdrawn`: closed by the records listed.
- `pending`: the record names a record that is not held; its edges wait.
- `unresolved`: two records close the same clause in different ways. Neither wins by date or id. Only a later record that supersedes both and states its own outcome for that clause clears it.
- A cycle, two records each superseding the other whole, leaves both unresolved.

A clause with a quote is shown as `quoted`; one without is the writer's reading.

## Reading records

    node ~/.clodex/bin/clodex-records.js check <scope> [--topic <t>] [--root <dir>] [--json]
    node ~/.clodex/bin/clodex-records.js show <id> [--root <dir>] [--json]
    node ~/.clodex/bin/clodex-records.js show <scope> [<id>] [--root <dir>] [--json]

`check` lists rejected files with the reason and line, then per topic the live clauses and the closed ones with the record that closed each, then every conflict with the text of each position. It exits 1 when a file was rejected. `show` prints a record as written, the state of each clause, its sources, its history (what it closed, what closes it or claims to, what it depends on and what depends on it) and the conflicts it is part of; with a scope and no id it shows every record of the scope. Neither writes anything.
