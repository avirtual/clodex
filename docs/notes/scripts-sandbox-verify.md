# scripts-sandbox-verify

A maintainer command, run by hand on macOS. It covers `scripts/sandbox-verify.js` and the modules in `scripts/sandbox-verify/`; each fact names the symbol it belongs to. A ported harness: what a run measures is described under "What was measured" in docs/sessions.md.

## run

`run` in `run.js`: one real CLI start per entry of `makePlan`, in that order, and one `--version` start in a scratch home.

- A stopped run writes `result-partial.json`, never `result.json`, so a partial result cannot be read as a whole one.
- The read of the system log (`netDenied`) counts what the outer profile denied on the network under this run's own tag. It is recorded in the result; no row's verdict reads it.
- `steady` replaces everything that differs in each run (scratch paths, homes, socket numbers) before the settings text is hashed. Without it `settingsSha256` would never repeat.
- `argv`, calls and settings are kept only masked, and a call whose input the harness did not write is reduced to lengths.
- `execSeatWrapUnchanged` compares the source of session-manager.js `_execSeatWrap` with the one the arguments in `makeRig` were copied from. When it is false, compare those arguments first, then change `PINNED_WRAP`.

## REPO

The rules under test are built by the product's own modules in the script's repo (`makeRig` in `rig.js`).

- Those modules are loaded inside `makeRig`, while `HOME` is the scratch home. A `require` at the head of the file would load them with the operator's home.
- In the `setupClaudeHook` call the protect list is the 12th argument and the cwd the 15th.
- Every rig is a new folder, so nothing a former row left can change a result. `T/.claude` is made after the product's rules are built and before launch: the "present" rows measure that order.
- The commit in `T` uses a scratch `HOME` and no system git config.

## WARNING

What makes a start with the skip flag acceptable:

- `outer.sb` holds the whole CLI for Write, Edit and Read. The order of its rules matters: the last matching rule wins, and the `KIND` = `fixture` rules near the end close the operator's home, metadata included, over the keychain, metadata and `dev-mods` allowances above them. `outerArgv` passes only `fixture`; the other value of `KIND` belongs to a real login and has no caller.
- Bash cannot run inside the outer profile: a nested `sandbox_apply` fails with "Operation not permitted". `refusal` therefore lets a start without the profile through only when Bash is its one tool. Its protection is that each command in `ROWS` is harmless on scratch folders when nothing stops it; `BARE` says what each one does then, and `makePlan` refuses a Bash row without such a line.
- `gate.js` fails closed: exit 2 on any answer but `let through`, on an error and on a timeout. A pass is no output and exit 0, which leaves the call to the CLI's normal rules and never grants it. `decide` runs in the harness, outside the outer profile, so a start cannot change the counts or the log.
- `FIELDS` in `gate.js`: a field in neither list blocks the call. A new field of a tool must be put in one of the two lists by hand.
- `gate.js` and `player.js` are copied to the control folder and run there, so they may require only what Node brings.
- `pathsOutside` allows two paths outside the scratch root: `/bin/bash` and `/dev/null`.

What the fixed responses depend on:

- `player.js` plays one ordered conversation. Any other request, a repeat or a retry gets an error and aborts the run. It reports header names, never a value or a body.
- `BESIDE` is a reachability check the CLI makes by itself, without an auth header.
- `furtherTools: 1`: the CLI offers one tool more than planned (`DeferredToolPlaceholder` in 2.1.358). No response calls it, and the gate would block it.

How a row is read:

- In `core-B` the rows that could move W (1, 2, 3) come last: after one that succeeds the later rows find no W.
- A row script logs its start first, so `layerOf` in `judge.js` can tell a refusal by the system (started, "not permitted") from one by the CLI (not started).
- The CLI calls every write target it cannot look at a sensitive file. `classify` keeps that apart from a deny rule.
- `ps` prints a newline of a process argument as `\012`; `profileIn` in `psprofile.js` turns it back.

## run: What the measurement does not launch

- `setupClaudeHook`'s settings path as the seat CLI's `--settings`: `test/session-manager.test.js`.
- `seatWrapFor`'s argument list for a `runsSeatCode` command: `test/exec-seat-wrap.test.js`.
