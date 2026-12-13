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
| `--max-bytes <n>` | `200000` | how many bytes of records a thread's seed may hold; above it only records with an open clause are loaded |

## Asking

A message goes to the same topic as the previous one.

- `@clodex what is open?` asks scope `clodex` and makes it the current topic.
- `@clodex/assistant what is open?` asks only the records whose `topics:` line names `assistant`, as a thread of its own, and makes it the current topic.
- `@avh @cameras what changed?` asks each named topic, at most three, one turn each; the answers print one after another under their names. The current topic stays.
- An unknown name sends nothing and lists the scopes that have records.

After each answer a dim line gives the topic, the turn's cost, its seconds and the record tier: `all` (every record), `open` (only records with an open clause), or `none` (records did not fit in `--max-bytes`).

## Commands

| Command | What it does |
|---|---|
| `/topics` | scopes with record counts, the topic slugs under each, the current topic |
| `/cost` | today's spend, the all-time total, any unsettled turns |
| `/card` | the current topic's card |
| `/help` | the commands |
| `/quit` | leave |

## Spend

Spend is tracked, not limited. Before a turn is sent the assistant writes one line to the cost ledger, and after it the real cost; a turn that never ends (a crash mid-turn) stays as an unsettled line, which `/cost` counts. clodent runs with `--budget 25` only as a fuse against a runaway process. The process restarts when the local date changes.

The first turn of a thread costs more: it writes the thread's card and records to the prompt cache, which holds them for an hour. A record written or changed later rides once, whole, in the next turn's dispatch context under "Records written since this thread was loaded", and is not kept in the thread's history; it joins the seed when the thread is next rebuilt, after 55 idle minutes or when the history grows past its size limit.

## Files

Under `--home`:

- `log/<yyyy-mm>.jsonl`: every operator line and every answer, with topic, time and cost.
- `cost/<yyyy-mm>.jsonl`: one line when a turn is sent and one with its real cost when it ends.
- `topics/<scope>.json`, `topics/<scope>~<slug>.json`: each thread's history.
- `state.json`: the current topic.
- `clodent-home/`: clodent's own home, with no hooks; `work/`: its empty working directory.

The key is read at launch, passed to clodent in its environment, and written nowhere.

## Not yet

- Answers only: it proposes and sends nothing to a lead.
- No pane in the app and no stop file; a question about two topics gets two answers, never a joined one.
- The record store is read as it is; nothing here writes records.
