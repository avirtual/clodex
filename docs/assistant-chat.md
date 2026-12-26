# Assistant chat (experimental)

A terminal assistant that answers questions about your projects from their [project records](records.md). It is a plain script: no pane, no plugin, nothing in the running Clodex app changes.

## Run it

    node scripts/assistant-chat.js

It needs clodent 0.11.3 or newer and the API account's key. Options:

| Option | Default | What it sets |
|---|---|---|
| `--clodent <path>` | `$CLODEX_ASSISTANT_CLODENT`, else `clodent` on `PATH` | the clodent binary; an older version is refused with the version found |
| `--account-dir <dir>` | `~/.clodex/accounts/api` | where `settings.json` holds `env.ANTHROPIC_API_KEY` |
| `--home <dir>` | `~/.clodex/assistant` | where the log, ledger and topic files live |
| `--records <dir>` | `~/.clodex/memory` | the record store, `<scope>/records/<id>.md` |
| `--backend <plan\|api>` | `api` | the account the model requests run on; `plan` needs `--tools <team>` and `--home` |
| `--no-router` | off | ask no router: a message that names exactly one project goes to it when it holds a team and the name has three characters or more, one that names none goes to the member that last answered within 10 minutes, and any other goes to `front` |

## Asking

Just type. Every message except an empty one is answered: the router picks the project whose subject it is, the way the app does (see [Who answers a message](operator-assistant.md#who-answers-a-message)), and an unclear one goes to `front`, the general assistant. No syntax is needed.

- `front` takes whatever no topic owns: a message no project is chosen for, an unknown `@name` (the whole message, name included), or more than three `@` names. Each turn its dispatch context lists the projects that exist (scope, record count, team, the first lines of its card, at most 6 KB), the current topic, what is waiting when the host knows it, peers when a list is given, and whether tools are available. Its seed carries a capabilities block generated from its mandate, the commands and the acting mode.
- With tools, `front` asks a project with `consult { scope, question }`, at most three times per turn (a fourth is refused `consult limit`). A consult runs on the worker process from that scope's seed alone, with reads only, and is not added to the scope's thread; its cost is tagged kind `consult`. When a front turn consulted exactly one scope, that scope becomes the current topic.
- When you ask `front` for something to be done on a project, or state a wish, a correction or a decision about one, or take one back, it hands your message to that project with `hand_over { scope }`: the host sends your own words, unchanged, as an ordinary turn of that project's thread, with that thread's mandate (acts included when the scope has a team), and makes the project the current topic. You see one answer, labelled `<scope> via front`; the log keeps front's `handover` entry, linked from the answer by `handoverFrom`. One hop only: a second `hand_over` in one message, or one from a front turn that was itself reached by a decline, is refused `hand-over limit`, and a project reached by hand-over that answers "not mine" is shown as it is.
- `board` lists every open ticket first, then those in verify or merging, then the most recently closed until 12 KB, and ends with a line counting the closed tickets left out; its first line counts open, in verify and closed. Without a team, `front` gets one count line per team it can see.
- When a project thread answers "not mine", the same words go once to `front`; you see front's answer, and the log keeps the decline, linked from the answer by `handoverFrom`. A decline never changes the current topic.
- Shortcuts: `@clodex what is open?` asks scope `clodex` and makes it the current topic; `@clodex/assistant what is open?` asks only the records whose `topics:` line names `assistant`, as a thread of its own; `@avh @cameras what changed?` asks each named topic, at most three, one turn each, and the current topic stays; `@front words` asks the general assistant (`@front` is reserved even if a scope of that name exists); a bare `@scope` switches the current topic.
- `/challenge words` (or `/challenge @scope words`) asks the topic to argue against you. It runs from the seed alone, without the thread's history; the exchange is added to the thread afterwards.
- A message to one topic makes it current only when it is answered: an error or an abort leaves the current topic where it was.
- A turn carries, in its dispatch context only, up to three recent exchanges from other topics (at most 30 minutes old, each answer cut to 600 bytes), so "which of those" can be resolved. They are not kept in the thread.
- An optional `operator.md` under `--home`, at most 4 KB, rides at the top of every thread's seed as your standing preferences. It can shape tone and priorities; it never adds a tool or an act to any job.

After each answer a dim line names who answered (`front`, the scope, or `front via <scope>`), the turn's cost, its seconds and the record tier: `all` (every record whole in the head), `partial` (some whole, the rest listed or left to the records tool), or `none` (no record whole). When the answer cites a record id that the host did not name to it anywhere in the thread or that turn (outside the text of a record), a second dim line says `cited without reading: <ids>`, or `cited from a mention, not read: <ids>` for an id named only inside a record it read; the answer is shown as written.

## What a thread holds

A project thread never holds every record. Its first message, the head, is at most 48000 bytes: the scope's card (counts, topic slugs with record counts, open questions and commitments, at most 12000 bytes), then records whole, those with an open clause first and then the newest, until 24000 bytes of record text, then an index of the rest by metadata only (id, date, kind, topics, and open, closed or `superseded by <id>`), newest first, until the 48000 bytes, then one sentence saying what is loaded whole, what is listed and what is neither. A record is never cut; a superseded record is loaded only together with the end of its successor chain. A `@project/slug` thread fills its head from the slug's records first.

Each message (and each consult question) is ranked against the scope's records, and up to 8 of the best, at most 16000 bytes, ride whole after your words under "Host-selected records for this message"; a record already whole in the thread is not attached again. The ranking is lexical: words shared with a record, weighted by how rare they are in the scope, with a small lift for a topic slug or record id typed literally and for an open record, a small drop for a superseded one, ties to the newest. A message that shares no word with any record attaches nothing. When a record shown in the thread is superseded later, each turn's dispatch context says so and its successor rides with the next message whatever its rank.

The rest is looked up with `records`: `text` finds the records with the most of its words in any order (best 20, with the match count), `ids` returns up to 8 records whole, `topic` lists every record of a slug, `since` keeps those recorded on or after a date; a reply is at most 24000 bytes and ends with a line counting what was not shown.

## Commands

| Command | What it does |
|---|---|
| `/topics` | scopes with record counts, the topic slugs under each, the current topic |
| `/cost` | today's spend, the all-time total, any unsettled turns; turns on the Claude plan as separate list-price estimates |
| `/card` | the current topic's card |
| `/challenge words` | the current or addressed topic argues against you |
| `/help` | the commands |
| `/quit` | leave |

## Spend

Spend is tracked, not limited. Before a turn is sent the assistant writes one line to the cost ledger, and after it the real cost; a turn that never ends (a crash mid-turn) stays as an unsettled line, which `/cost` counts. clodent runs with `--budget 50` only as a fuse against a runaway process. The process restarts when the local date changes, checked before every turn.

The first turn of a thread costs more: it writes the thread's head to the prompt cache, which holds it for an hour; the head stays byte for byte the same until the thread is rebuilt. A record written or changed later is named by metadata in every turn's dispatch context until then, and rides whole when a message ranks it; it joins the head when the thread is next rebuilt, after 55 idle minutes or when the history past the head grows past 20000 tokens (60000 bytes at 3 bytes a token). A rebuild carries the last exchanges without the records attached to them, which can then be attached again.

## Files

Under `--home`:

- `log/<yyyy-mm>.jsonl`: one entry per line, id `e-<UTC date>-<sequence>`: every operator line, answer, decline, refusal, error and command, with thread, time and cost; a later `{"patch":"<id>",…}` line amends an entry. The terminal prints what it renders from these entries.
- `proc.json`: the running clodent process, while one runs.
- `log/routes.jsonl`: who answered each message and how it was chosen; no message text.
- `cost/<yyyy-mm>.jsonl`: one line when a turn is sent and one with its real cost when it ends.
- `topics/<scope>.json`, `topics/<scope>~<slug>.json`: each thread's history. One that cannot be read as a thread is moved to `<name>.bad-<time>` and the thread starts fresh, its first message opening with a host notice that names the moved file.
- `state.json`: the current topic.
- `clodent-home/`: clodent's own home, with no hooks; `work/`: its empty working directory.

The key is read at launch, passed to clodent in its environment, and written nowhere.

## With tools

    node scripts/assistant-chat.js --tools <team> [options above]

Runs the same conversation through the assistant service, with the read tools and the two acts offered to clodent. `<team>` is a team with a manifest under `~/.clodex/teams/<team>/`; a scope of the same name gets that team's tools.

- The reads come from disk: `board` and `ticket` from the team's ticket store, `team` from its manifest, `records` from `--records`. `seats`, `seat_output`, `seat_files` and `inbox` answer "nothing found".
- Acting is forced to `dry`: `request_status` and `message_lead` write a `would` entry to the log and send nothing.
- After each answer one dim line per tool call: `tool <name> · <bytes> B · ok|refused`; each act entry prints as `act <verb> <state>`.
- `/review` runs one scheduled review now (see [What it does while you are away](operator-assistant.md#what-it-does-while-you-are-away)) on the events queued under `--home`, and prints one dim line per member reviewed: `review: <member> nothing|posted|deferred|failed`.
- It takes the service lock `service.lock` under `--home`; while another assistant holds it, it refuses to start and names the holder's pid.
- `/event <name> <ticket>` queues one bench event for a ticket on the team, as the host would: `escalated`, `permission-hold`, `permission-released` or `box-hold`.

clodent finds the tools through its environment: `CLODEX_INTENT_SOCK` is the socket `chan/<hash>/tools.sock` under `--home` (`<hash>`: six hex digits of a SHA-256 of the member name), one per pool member (see [The pool](operator-assistant.md#the-pool)), `CLODEX_INTENT_CRED` the credential each call carries, and the tool catalog is `mcp-tools.json` beside the socket. clodent must report the catalog's tools as `mcp__clodex__<name>` in its init line, or the process is refused at start.

## With a bench board

    node scripts/assistant-chat.js --board <file.json> [options above]

Runs the same tool session as `--tools`, but on a board read from a file, so a scheduled check can be tried on tickets that really read as stuck. `--board` and `--tools` cannot be used together, and `--board` is refused without `--home`, so the invented events never reach the app's own queue. Nothing here is reachable from the app or the service.

- The file is JSON: `team` (the team name, which also picks the member whose scope has that name), optional `lead`, optional `seats` (`name`, `role`, `activity`), and `tickets`, a list of records in the ticket store's own shape. A file that does not parse, or has no team or no tickets list, is refused with one line and exit 1.
- At load, every time field on the tickets and their events (`at` and any `…At`, nested ones included) is moved by the same amount so that the newest event is now. The spacing is kept, and the queue's 7-day limit never drops a fixture's events.
- `board`, `ticket`, `team` and `seats` read from the file through the same local ports as the app (`createLocalPorts`), so the member sees a ticket exactly as the app would show it. The team's checkout is this repository, so `host` keeps working. `seat_output`, `seat_files` and `inbox` answer unavailable with a reason. The live ticket store and team manifests are not opened.
- At start, every event already on the file's tickets is offered once, oldest first, to the event queue under `--home`, through the same path live events take; only the kinds the queue maps are kept, and each carries ids and states only. A dim line says how many were offered. `/event` and `/review` work as with `--tools`.

Fixtures, under `test/fixtures/assistant-boards/` (team `clodex`):

| File | What is on it |
|---|---|
| `escalated.json` | t9101 done and in verify, held by the loop at `review` after an `escalated` event at `review: spawn`; t9102 open with a hand working; t9100 merged |
| `blocked.json` | t9110 open, its seat held on a permission question (`permission-hold`, no release); t9111 merged |
| `quiet.json` | t9120 to t9122 merged with ordinary events; t9123 held at the box step (`verify-hold` at `verify: box`) |

## Not yet

- Without `--tools`, answers only: it proposes and sends nothing to a lead. With `--tools`, acts stay dry.
- A question about two topics gets two answers, never a joined one.
- The record store is read as it is; nothing here writes records.

## Checking the router

    node scripts/assistant-route-check.js --clodent <path> --home <scratch home> [--account-dir <dir>] [--model <id>] [--fixture <file>]

Sends each sentence of the routing replay set (`test/fixtures/assistant-routing-replay.json`, the rows decided by the router or by the name check) to a real router process and prints one tab-separated line per sentence: the sentence, the expected member, the member chosen (with the rule when it was not the router's own choice), the router's confidence and its time in ms, then how many matched and the cost. It exits 2 when any sentence went elsewhere. It takes the home's lock, so pass a scratch `--home` while the Assistant runs. The suite does not run it against a real model.
