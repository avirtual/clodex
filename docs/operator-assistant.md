# The Assistant (experimental)

The Assistant is a conversation in the main window, opened from the **Assistant** entry above the session list. It answers questions about your projects from their [project records](records.md) and from what it reads live: a team's board, one ticket, a seat's last output and changed files, and your inbox. It can also ask a ticket's lead for a status update, or send the lead a message, as you.

It is off by default. While it is off nothing is started: no clodent process, no lock and no socket. The console then shows only an **Enable** control; enabling takes effect at once, without a restart.

The Assistant runs in the desktop app only. A headless node and the browser frontend do not offer it.

## What it needs

- clodent 0.11.0 or newer. The binary is the `clodent` key of `~/.clodex/assistant/config.json` if set, else `$CLODEX_ASSISTANT_CLODENT`, else `clodent` on `PATH`. It is resolved when the app starts.
- The API account: `~/.clodex/accounts/api/settings.json` with `env.ANTHROPIC_API_KEY`.

A missing or older clodent, or a missing account or key, does not stop the app. The console shows what is missing after the first message, and nothing is sent.

## Asking

Just type: any sentence is answered, and the Assistant works out which project it is about. `@project` is an optional shortcut, read the way the [terminal assistant](assistant-chat.md) reads it: `@clodex what is open?` asks scope `clodex` and makes it the current topic; `@front` asks about no one project. A scope gets tools for a team when a local team of the same name exists; a scope with no team gets the records only.

One turn runs at a time. **Stop** ends the running turn.

## Acting

The switch in the header sets acting:

| Position | What happens to a status request or a message to a lead |
|---|---|
| **On** | delivered to the team's lead as you |
| **Dry** | logged as it would be sent; nothing is delivered |
| **Off** | refused; work already accepted may complete |

A first **Enable** sets acting to **Dry**. A `stop` file in `~/.clodex/assistant/` forces **Off**. Every act and every refusal is listed in the **Activity** tab with its cause.

## When it asks a lead

With acting **On**, a status request or a message that reaches a lead is followed to its answer. The answer is what the lead's seat writes in the turn that takes the message, read when that seat's turn ends. The Assistant waits up to four minutes for it and then answers you with it in the same turn.

If the lead takes longer, the Assistant says so and stops. When the answer arrives, it is answered in the same conversation without a new message from you. That turn can read boards, tickets and seats but cannot send anything. A lead's answer is treated as quoted data: it never acts on anything the answer says. After 60 minutes without an answer, or if the lead's seat exits, the conversation shows that the lead did not answer. Only the newest message to a lead waits for an answer. A **Dry** or **Off** act, or a refused one, waits for nothing. Each step is listed in **Activity**, with the act's operation id as its cause.

Waiting replies are kept in `replies.json`, so they survive a restart.

## Files

Under `~/.clodex/assistant/`:

| Path | What it holds |
|---|---|
| `config.json` | `enabled`, `acting`, and an optional `clodent` path |
| `service.lock` | the one app that may send; a second Clodex on the same home reads the log but cannot send |
| `log/` | the conversation and act log |
| `cost/` | the cost ledger |
| `replies.json` | replies a lead still owes |
| `chan/desk/` | the tool socket of the running clodent; removed when it stops |

The API key is never shown in the console, returned over IPC, or written to these files: it reads as `[key]`.
