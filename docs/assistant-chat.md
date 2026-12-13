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
| `--ceiling <usd>` | `3.00` | the day ceiling |
| `--max-bytes <n>` | `400000` | how many bytes of records a thread's seed may hold |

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
| `/cost` | today's spend, the ceiling, the all-time total |
| `/card` | the current topic's card |
| `/help` | the commands |
| `/quit` | leave |

## Spend

The day ceiling is a soft limit per local day. Before a turn the assistant writes a reservation of the largest of 0.10 USD, twice the dearest of the last 50 turns, and an estimate from the bytes the turn writes to and reads from the prompt cache, and refuses the turn when today's spend plus that reservation would pass the ceiling. After the turn the reservation is replaced by the real cost. A reservation with no result (a crash mid-turn) keeps counting at the reserved amount. clodent also runs with `--budget` set to what is left of the day when it starts. The process restarts when the local date changes.

The first turn of a thread costs more: it writes the thread's card and records to the prompt cache, which holds them for an hour. A record written later is appended to the thread as a host notice, so the cached history stays as it was; a record whose bytes changed, or a batch of new records over 32768 bytes, rebuilds the thread instead. A thread also rebuilds after 55 idle minutes.

## Files

Under `--home`:

- `log/<yyyy-mm>.jsonl`: every operator line and every answer, with topic, time and cost.
- `cost/<yyyy-mm>.jsonl`: reservations and turn costs.
- `topics/<scope>.json`, `topics/<scope>~<slug>.json`: each thread's history.
- `state.json`: the current topic.
- `clodent-home/`: clodent's own home, with no hooks; `work/`: its empty working directory.

The key is read at launch, passed to clodent in its environment, and written nowhere.

## Not yet

- Answers only: it proposes and sends nothing to a lead.
- No pane in the app and no stop file; a question about two topics gets two answers, never a joined one.
- The record store is read as it is; nothing here writes records.
