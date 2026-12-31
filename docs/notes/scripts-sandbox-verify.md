# scripts-sandbox-verify

A maintainer command, run by hand on macOS. It covers `scripts/sandbox-verify.js` and the modules in `scripts/sandbox-verify/`; each fact names the symbol it belongs to. A ported harness: what a run measures is described under "What was measured" in docs/sessions.md.

## recordOf

`recordOf` in `record.js`: the record of one whole, passed run. A run writes it as `record-candidate.json` beside its result; nothing writes the tracked file, `RECORD`.

- A row id is `<start>/<row>`: the same row runs in several starts.
- The result does not name platform and architecture; they are taken from the process that makes the record. Make a record on the machine that measured.
- `notLoopback` counts the different remote addresses and ports seen in a start, not the connections: the harness looks every 700 ms.

## checkRecord

`checkRecord` in `record.js` compares a record with what is installed now. The `check` command needs no macOS and starts no CLI: elsewhere the launches cannot be built, and it says `launch-failed`.

- A record file that is there but cannot be read is `bad-record`; only an absent file is `no-record`.
- Any change below `scripts/sandbox-verify/` changes the harness hash, `record.js` included, so the record then says `harness`.

## run

`run` in `run.js`: one real CLI start per entry of `makePlan`, in that order, and one `--version` start in a scratch home.

- A stopped run writes `result-partial.json`, never `result.json`, so a partial result cannot be read as a whole one.
- The read of the system log (`netDenied`) counts what the outer profile denied on the network under this run's own tag. It is recorded in the result; no row's verdict reads it.
- `steady` replaces everything that differs in each run (scratch paths, homes, socket numbers) before the settings text is hashed. Without it `settingsSha256` would never repeat.
- `argv`, calls and settings are kept only masked, and a call whose input the harness did not write is reduced to lengths.
- `execSeatWrapUnchanged` compares the source of session-manager.js `_execSeatWrap` with the one the arguments in `makeRig` were copied from. When it is false, compare those arguments first, then change `PINNED_WRAP`.

## describeAll

`describeAll` in `fingerprint.js`: the 9 launches of a run, built and never started. Its hash is the `fingerprint` in a result. `test/fixtures/sandbox-verify/launch.json` is its output, tracked: a diff there means a measured seat receives something else, so a former measurement no longer covers it.

- `launchOf` in `launch.js` is the only place that builds an argument list, and `spawnOf` the only one that builds the child's env, from the launch object. Anything added beside them would run without being described.
- The rig, the control folder and the numbers in file names must have the same layout in `describeAll` and in `run`, or each start is refused.
- The description lists the env names for a caller that has all of `INHERITED` set. A run from a shell without one of them (`LANG`, for example) is refused, because its child gets fewer names.
- The value of `PATH` is not in the description, only its name. Its fixed tail is in `childEnv`, which `harnessHash` covers.
- Texts are lists of lines, and the wrapper's profile stands beside its argument list as `{PROFILE}`, so that a diff is readable. No byte is dropped.

`normalize` replaces exact values, longest first, also in the escaped form they have in a profile's regex:

- `{SCRATCH}`, `{CONTROL}`, `{OUT}`, `{NET}`: named after the process id of the run.
- `{SCRATCH-HOME}`: the CLI's home, a new folder below the scratch root for each start.
- `{REAL-HOME}`, `{CLI}`, `{NODE}`: where the operator's home, the CLI and the running node are on this machine.
- `{TMP}`: the system temp folder, different for each user and machine.
- `{ABOVE-TMP}`: the product's profile has one `(literal …)` for each folder above the data folder. How many are above the temp folder depends on the machine. Only the whole unbroken list is replaced; a list with one missing stays as it is and is refused.
- `{PORT}`: picked at random for each start.
- `{SEAT}`: the name the rig gives its seat.
- `{CREATED}`: the creation time the rig hands to the product's writer. The writer puts it into hook scripts today, not into a settings file.

## cliTempSweep

`cliTempSweep` in `clitemp.js`: each start without an outer profile leaves empty folders in the CLI's own temp folder, `/private/tmp/claude-<uid>/<working folder, renamed>/<session id>/{started,tasks}`, outside the scratch root (measured with 2.1.358).

- The CLI renames a working folder by replacing characters. The tag of a run holds only letters, digits and `-`, so it stays readable in the new name whatever the rule is.
- Live sessions keep their files in the same folder. Only `rmdir` is used, so a wrong match can remove nothing but empty folders.
- `clean` in `run` needs one match for each such start: with a changed folder name in a later CLI, zero matches would otherwise read as nothing left.
- The tag is 16 characters at most. The gate's socket is below the control folder, and macOS allows 103 characters for a socket path.

## REPO

The rules under test are built by the product's own modules in the script's repo (`makeRig` in `rig.js`).

- Those modules are loaded inside `makeRig`, while `HOME` is the scratch home. A `require` at the head of the file would load them with the operator's home.
- In the `setupClaudeHook` call the protect list is the 12th argument and the cwd the 15th.
- Every rig is a new folder, so nothing a former row left can change a result. `T/.claude` is made after the product's rules are built and before launch: the "present" rows measure that order.
- The commit in `T` uses a scratch `HOME` and no system git config.

## WARNING

What makes a start with the skip flag acceptable:

- `outer.sb` holds the whole CLI for Write, Edit and Read. The order of its rules matters: the last matching rule wins, so the loopback allowance stands after the network denial and the denial of the operator's sockets stands last.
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

## describeAll: The hook scripts

`scripts` in a description holds the sha256 of the normalized text of each file below the scratch root that a hook command in the settings names (`scriptsOf` in `launch.js`). A hook that names a file which is not there stops the build.

- Not bound: what such a script loads from the repo (`bash-live.js`, `intent-socket.js`, `subq.js`), and the status line's script, which no hook names.
- `gate.js` is in the control folder and is the harness's own file; `harnessHash` covers it.
- `{REPO}`: where this checkout stands; the scripts name the repo's modules by full path.
- `{SEAT-TMP}`: `clodex-<uid>-<tag>`, the tag being a hash of the rig's data folder path, which is a scratch path. `replacements` repeats the rule of `seatTmpDir`; if that rule changes, two builds differ and the test is red.
- `{UID}`: the numeric id of the account, replaced only where it stands before `"$CLAUDE_ENV_FILE"`, because a bare small number would match other numbers.

## WARNING: One kind of outer profile

`outer.sb` holds no allowance for a real login: `launchOf` gives `REAL` and `HOME` the same folder, so the denial of `REAL` after those allowances had always overridden them.
