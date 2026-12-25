# attention.js

## BOOT_QUESTIONS

Wording read from the string pool of the installed Claude Code 2.1.358 binary (never started, never seen on a screen): the warning, "By proceeding…", "Yes, I accept"; "Resume from summary (instant, recommended)", "Resuming the full session uses…", "Resume full session as-is"; "Detected a custom API key in your environment", "Do you want to use this API key?", "No ("; "Allow external CLAUDE.md file imports?" and its two options. "No, exit" is from the `split-states/trust` captures; "recommended" after "No (" and the option order are assumed, so the order is not relied on.
A match needs both options near each other with one of the texts above them. It ends when a prompt box rule or more than `BOOT_TAIL_MAX` characters follow the options, or when a later dialog is drawn.
"No composer on screen" is not used as a sign of a dialog: the `/model` picker and the plan approval in `test/fixtures/split-states` are numbered lists with no composer.

## DIALOG_TYPES

Claude Code hook docs (read 2026-12-25): `elicitation_dialog` is an MCP form open for six seconds; `agent_needs_input` is a background session waiting while agent view is open, a teammate's terminal setup question, or auto mode's charge notice. `worker_permission_prompt` is in the 2.1.358 binary and not in those docs.
Limit: any operator key clears the alert and so the hold, also on a form with several fields; after the first field a waiting message can go in if the seat reads idle.

## VARIANT_OPTIONS

Strings read from the Claude Code 2.1.332 bundle, never seen on a boot screen: titles "Now in a new directory:" and "Moving to a new directory:", options "Yes, move here" and "Yes, trust it and apply them", "No" labels "No, stay put", "No, leave it out" and "No, keep them off", body "Its settings declare project permission rules". Seen on a boot screen in 2.1.326: "Adding a new directory:", "No, exit", "Yes, add it" (`test/fixtures/boot-dialogs`); "Accessing workspace:" / "Yes, I trust this folder" from the `split-states/trust` captures.

## scanCodexState

OSC 7501 is Codex's own state sequence (codex-cli 0.177.4 and 0.178.0): `state=blocked:app=codex:kind=<permission|question>:id=startup/<trust|hooks|update>`, `state=clear:id=…`, `state=idle:app=codex`, `state=working:app=codex`, terminated by `ESC \`. Codex emits it with no tui or notification config and under a stripped env.
Prompts seen (0.177.4): "Update available" (`id=startup/update`, `kind=question`), "Folder access / Trust this folder?" (`startup/trust`), "Hooks need review" (`startup/hooks`), each `kind=permission` but the update. Their pickers read typed characters as keys: a digit picks an option, `t` trusts in the hooks browser, so a spec typed into one granted hook trust or ran the self-updater. Codex turns bracketed paste on before any prompt, so mode 2004 is no readiness signal for it.
Composer signal (0.177.4): `state=idle:app=codex` is the first sequence once the composer is drawn (0.159 s after spawn in a trusted home, 21 ms after the last startup prompt's `clear`); `state=working` follows only a submitted turn. A `clear` is no readiness signal: the next startup prompt's `blocked` follows it 20 to 25 ms later (folder trust, then hook review).
The first sequence arrived 0.103 to 0.159 s after spawn in every capture. The sign-in picker of a Codex home with no login sends no sequence at all, so with no sequence a seat cannot tell an older Codex from that picker.
Session-manager bounds derived from these: `CODEX_READY_FALLBACK_MS` 5000 ms (about 30 times the slowest first sequence) before a seat that sent nothing is written to as before; `CODEX_READY_STALL_MS` 15000 ms of silence after the last sequence (gaps measured 20 to 25 ms) before a seat with queued writes is shown as not at its prompt.
Open case: a Codex home that is not signed in, started in a plain folder, sends no sequence at all, so `CODEX_READY_FALLBACK_MS` releases the seat after 5000 ms and text can still be typed into the sign-in picker; only a sequence followed by silence (folder trust, then sign-in) is caught.

## CODEX_NOT_READY_REASON

Shown when a seat that has sent a state sequence then stays silent with no composer state and no open prompt (the sign-in picker after folder trust).

## bootDialogPath

A folder question in a short window has its folder only in the `Adding:` footer, below the options, so it classifies before the folder is whole: a chunk cut there reads `/home/b/pr`, and `/home/b/projEnterto` until "Enter to confirm" is complete. An options-only repaint pushes the title out of `BOOT_FRAME_MAX` and cuts the folder from the left.
`_scanBootScreen` therefore compares with the longest folder seen, and a prefix or a suffix of it is the same dialog. Limit: a second question for a parent or child of the first folder is not told apart, and a note raised on a cut folder keeps the cut text.
