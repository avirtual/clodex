# Assistant chat (experimental)

A terminal assistant that answers questions about your projects from their [project records](records.md). It is a plain script: no pane, no plugin, nothing in the running Clodex app changes.

## Run it

    node scripts/assistant-chat.js

It needs clodent 0.11.0 or newer and the API account's key. Options:

| Option | Default | What it sets |
|---|---|---|
| `--clodent <path>` | `$CLODEX_ASSISTANT_CLODENT`, else `clodent` on `PATH` | the clodent binary; an older version is refused with the version found |
| `--account-dir <dir>` | `~/.clodex/accounts/api` | where `settings.json` holds `env.ANTHROPIC_API_KEY` |
| `--home <dir>` | `~/.clodex/assistant` | where the log, ledger and topic files live |
| `--records <dir>` | `~/.clodex/memory` | the record store, `<scope>/records/<id>.md` |
| `--max-bytes <n>` | `600000` | how many bytes of records a thread's seed may hold; above it the seed is filled with every record that has an open clause, then the newest of the rest |

## Asking

A message goes to the same topic as the previous one.

- `@clodex what is open?` asks scope `clodex` and makes it the current topic.
- `@clodex/assistant what is open?` asks only the records whose `topics:` line names `assistant`, as a thread of its own, and makes it the current topic.
- `@avh @cameras what changed?` asks each named topic, at most three, one turn each; the answers print one after another under their names. The current topic stays.
- `@front what is waiting on me?` asks the front thread, which is about no one project and has no records; `@front` is reserved even if a scope of that name exists.
- `/challenge words` (or `/challenge @scope words`) asks the topic to argue against you. It runs from the seed alone, without the thread's history; the exchange is added to the thread afterwards.
- A bare `@scope` switches the current topic. A message to one topic makes it current only when it is answered: an error, an abort or a "not mine" leaves the current topic where it was.
- A turn carries, in its dispatch context only, up to three recent exchanges from other topics (at most 30 minutes old, each answer cut to 600 bytes), so "which of those" can be resolved. They are not kept in the thread.
- An unknown name sends nothing and lists the scopes that have records.

After each answer a dim line gives the topic, the turn's cost, its seconds and the record tier: `all` (every record), `partial` (records with an open clause first, newest first, then the newest of the rest, each whole, until `--max-bytes` is reached; records superseded in full go last, and the seed names what is not loaded), or `none` (not even one record fits).

## Commands

| Command | What it does |
|---|---|
| `/topics` | scopes with record counts, the topic slugs under each, the current topic |
| `/cost` | today's spend, the all-time total, any unsettled turns |
| `/card` | the current topic's card |
| `/challenge words` | the current or addressed topic argues against you |
| `/help` | the commands |
| `/quit` | leave |

## Spend

Spend is tracked, not limited. Before a turn is sent the assistant writes one line to the cost ledger, and after it the real cost; a turn that never ends (a crash mid-turn) stays as an unsettled line, which `/cost` counts. clodent runs with `--budget 50` only as a fuse against a runaway process. The process restarts when the local date changes, checked before every turn.

The first turn of a thread costs more: it writes the thread's card and records to the prompt cache, which holds them for an hour. A record written or changed later rides once, whole, in the next turn's dispatch context under "Records written since this thread was loaded", and is not kept in the thread's history; it joins the seed when the thread is next rebuilt, after 55 idle minutes or when the history grows past its size limit.

## Files

Under `--home`:

- `log/<yyyy-mm>.jsonl`: one entry per line, id `e-<UTC date>-<sequence>`: every operator line, answer, decline, refusal, error and command, with thread, time and cost; a later `{"patch":"<id>",…}` line amends an entry. The terminal prints what it renders from these entries.
- `proc.json`: the running clodent process, while one runs.
- `cost/<yyyy-mm>.jsonl`: one line when a turn is sent and one with its real cost when it ends.
- `topics/<scope>.json`, `topics/<scope>~<slug>.json`: each thread's history.
- `state.json`: the current topic.
- `clodent-home/`: clodent's own home, with no hooks; `work/`: its empty working directory.

The key is read at launch, passed to clodent in its environment, and written nowhere.

## With tools

    node scripts/assistant-chat.js --tools <team> [options above]

Runs the same conversation through the assistant service, with the read tools and the two acts offered to clodent. `<team>` is a team with a manifest under `~/.clodex/teams/<team>/`; a scope of the same name gets that team's tools.

- The reads come from disk: `board` and `ticket` from the team's ticket store, `team` from its manifest, `records` from `--records`. `seats`, `seat_output`, `seat_files` and `inbox` answer "nothing found".
- Acting is forced to `dry`: `request_status` and `message_lead` write a `would` entry to the log and send nothing.
- After each answer one dim line per tool call: `tool <name> · <bytes> B · ok|refused`; each act entry prints as `act <verb> <state>`.
- It takes the service lock `service.lock` under `--home`; while another assistant holds it, it refuses to start and names the holder's pid.

clodent finds the tools through its environment: `CLODEX_INTENT_SOCK` is the socket `chan/desk/tools.sock` under `--home`, `CLODEX_INTENT_CRED` the credential each call carries, and the tool catalog is `mcp-tools.json` beside the socket. clodent must report the catalog's tools as `mcp__clodex__<name>` in its init line, or the process is refused at start.

## Not yet

- Without `--tools`, answers only: it proposes and sends nothing to a lead. With `--tools`, acts stay dry.
- No pane in the app and no stop file; a question about two topics gets two answers, never a joined one.
- The record store is read as it is; nothing here writes records.
