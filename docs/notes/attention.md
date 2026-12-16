# attention.js

## VARIANT_OPTIONS

Strings read from the Claude Code 2.1.332 bundle, never seen on a boot screen: titles "Now in a new directory:" and "Moving to a new directory:", options "Yes, move here" and "Yes, trust it and apply them", "No" labels "No, stay put", "No, leave it out" and "No, keep them off", body "Its settings declare project permission rules". Seen on a boot screen in 2.1.326: "Adding a new directory:", "No, exit", "Yes, add it" (`test/fixtures/boot-dialogs`); "Accessing workspace:" / "Yes, I trust this folder" from the `split-states/trust` captures.

## scanCodexState

OSC 7501 is Codex's own state sequence (codex-cli 0.177.4 and 0.178.0): `state=blocked:app=codex:kind=<permission|question>:id=startup/<trust|hooks|update>`, `state=clear:id=…`, `state=idle:app=codex`, `state=working:app=codex`, terminated by `ESC \`. Codex emits it with no tui or notification config and under a stripped env.
Prompts seen (0.177.4): "Update available" (`id=startup/update`, `kind=question`), "Folder access / Trust this folder?" (`startup/trust`), "Hooks need review" (`startup/hooks`), each `kind=permission` but the update. Their pickers read typed characters as keys: a digit picks an option, `t` trusts in the hooks browser, so a spec typed into one granted hook trust or ran the self-updater. Codex turns bracketed paste on before any prompt, so mode 2004 is no readiness signal for it.
