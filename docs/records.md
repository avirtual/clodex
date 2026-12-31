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
- A cycle, records superseding each other whole in a loop of any length, leaves every record in it unresolved.

A clause with a quote is shown as `quoted`; one without is the writer's reading.

## Reading records

    node ~/.clodex/bin/clodex-records.js check <scope> [--topic <t>] [--root <dir>] [--json]
    node ~/.clodex/bin/clodex-records.js show <id> [--root <dir>] [--json]
    node ~/.clodex/bin/clodex-records.js show <scope> [<id>] [--root <dir>] [--json]

`check` lists rejected files with the reason and line, then per topic the live clauses and the closed ones with the record that closed each, then every conflict with the text of each position. It exits 1 when a file was rejected. `show` prints a record as written, the state of each clause, its sources, its history (what it closed, what closes it or claims to, what it depends on and what depends on it) and the conflicts it is part of; with a scope and no id it shows every record of the scope. Neither writes anything.

## Writing records

A seat writes through the `clodex-records` exec command, once the operator adds `clodex-records` to that seat's `execCommands`. Nothing ships granted.

    [agent:exec clodex-records] {"action":"add","kind":"decision","topics":["ride-xp"],"taken_by":"principal",
      "supersedes":[{"id":"avh-20261201-p7ma","clause":"all","how":"replaces"}],
      "clauses":[{"type":"statement","text":"A horse earns ride XP for at most 2 hours of riding a day.",
                  "quote":"a horse earns ride xp for at most 2 hours of riding a day"}]}

The payload may span lines: the intent scanner keeps reading lines after the head until the JSON is complete (up to 64 KB, stopping at the next intent line), and the command caps the payload at 8192 bytes. Optional fields are `at`, `owner`, `due`, `depends_on` (ids), `names` (`{term, means}`) and `sources` (`{type, ref}`). `{"action":"help"}` lists them; `{"action":"check"}` (optional `topic`) and `{"action":"show","id":…}` read the seat's own scope.

The host sets the header: `writer` is the seat (`CLODEX_SEAT`), `scope` the seat's team (`CLODEX_TEAM`) or, for a seat on no team, the seat, and `node` is this node's label, as the app names it: the app hands its wire label to the records command (the wire label rule in [peering.md](peering.md) **Invariants**); a run by hand outside the app uses `CLODEX_LABEL` or the host name. An address-shaped name is replaced by `unnamed` wherever it came from, so on such a host `node:` differs from the node's wire name; setting `CLODEX_LABEL` to a name gives the node one name for both. A value that is an address with one trailing dot counts as an address. A payload naming `writer`, `scope` or `node` is refused. The command mints the id, validates the file with the same rules `check` applies, and writes it once without overwriting anything; it replies `recorded <id>`.

Each refusal is one line, `refused <code>: <detail>`:

- `schema`: a field that is not allowed, missing, of the wrong type, or not one line;
- `not-held`: a `supersedes` or `depends_on` id that is not a record of the scope;
- `missing-clause`: a `supersedes` edge onto a clause the target does not have;
- `already-targeted`: a clause another record already closed, unless the draft also supersedes that record with `all`;
- any rule of the record format, by its code and line, such as `quote-not-principal`.

The `already-targeted` check reads the scope once before the write and holds no lock, so two seats adding at the same moment can still both close one clause; `check` then shows it `unresolved`.

From a shell, `node ~/.clodex/bin/clodex-records.js add <scope> --file <payload.json> [--root <dir>]` does the same with `writer: cli` and replies on stdout.

## The trust claim

1. A seat without `protectCredentials` gets no sandbox, so it can read and write every file under `~/.clodex`, records included. For a seat with `protectCredentials`, where the seat work folder is apart from `~/.clodex`, the measured macOS sandbox denies direct write access to the whole of `~/.clodex`, `memory/` and any name made later included: by the seat's shell, by its Edit and Write tools, and by an exec command whose definition has `runsSeatCode`. It can still read a task folder there from before the move and can no longer write it. While a seat runs, its shell and its Edit and Write tools keep the rules they were launched with; an exec command that runs seat code gets the host's current rules at its next run. Where the work folder is not apart, as in a box, or the host is Linux, the rules deny only each top-level entry of `~/.clodex` except `projects` that existed when the settings were built (in a box, to the Edit and Write tools alone), so the seat can write `memory/` if that directory was created after it launched. In every case such a seat is denied reads only of token and credential files: it can read every record. The records exec command runs as a host child outside the seat's sandbox, so it writes for both kinds of seat. `test/records-lead-access.test.js` records this fact.
2. In this first step nothing attributes a record. `writer` on a record written through the exec command is the seat the host ran it for; a file placed by hand can name any writer, and nothing checks who said the words a quote carries.
