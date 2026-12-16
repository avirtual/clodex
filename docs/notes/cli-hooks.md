# cli-hooks.js

## setupClaudeHook

The Bash-console hook writes ONE FILE PER RECORD, claimed by atomic rename, and
that shape is load-bearing rather than tidy.
The CLI fires Bash hooks CONCURRENTLY — two hook pids overlapped for their entire
13ms window. The first version appended to a shared JSONL in two writes (body,
then newline) and lost records: four concurrent writers left 1/20 parseable at
400-BYTE payloads, so the CLI's 30000-char cap does not bound it. Bodies
concatenate into one unparseable line, and the loss is SILENT because the reader
skips a line failing `JSON.parse`. `printf '%s\n' "$(cat)"` as a single write is
the obvious fix and is NOT sufficient (12/40 intact — a ~35KB append is not atomic
on APFS either); spool-plus-rename measured 10/10 trials fully recoverable.

`date +%s%N` is a GNU / FreeBSD-14.1 extension, NOT POSIX: an older `date` echoes
`%N` literally, the name becomes `<secs>N-<pid>.json`, the reader's grammar
rejects it, the cursor never advances, and the pane repaints the same few calls
forever. The guard is a builtin `case` on non-digits falling back to whole seconds
padded to 19 — no interpreter, no second subprocess. It is invisible on any box
this was built on: the README floor is macOS 12 and `%N` works on every macOS
here.

The `.tmp.<pid>` sweep must be `kill -0`-GUARDED. A bare `rm -f "$D"/.tmp.*`
deletes the spool a CONCURRENT writer is still filling, between its `cat >` and
its `mv -f`: through this generated script, 12 writers x 10 trials, the bare sweep
lost 44 of 120 records and the guarded one 0 of 120 — the shared-append defect
above, reintroduced by the cleanup for it.

The prune is a record COUNT, not a byte cap: a byte cap needs a rotation, and a
rotated generation is write-only unless the reader spans both — which the first
version did not, so half the retained data was unreachable. Bash expands the glob
in sorted order and the stamps are fixed-width, so the oldest sort first and no
`sort`/`head` subprocess runs on the hot path. Paths stay quoted: an unquoted
`rm $(...)` word-splits on a space in the path.

Hooks are FAIL-OPEN: one pointing at a nonexistent script leaves the Bash call
working and the model still gets its output. `CLAUDE_CODE_SHELL_PREFIX` is the
opposite, measured FATAL — a missing prefix script failed every Bash call in the
session AND killed the SessionEnd hook. Never add one.

## pollGuardScript

A NON-Bash tool resets the count rather than being ignored: the edit-run-edit-run
loop repeats one test command indefinitely and is legitimate, so only an
UNBROKEN run of three is polling.
The signal (three identical read-only commands, no user input between)
measured 0 false positives on 440 non-hand sessions.

## bashGuardScript

Two rules, two gates: the whole-tree `git add`/`commit -a` rule fires on ticket seats only (empty `CLODEX_TICKET` skips it); the pattern-kill rule fires on EVERY Claude seat.
The kill rule is not ticket-gated because the incident it answers (2026-09-23, `pkill -f "cat" -U $(id -u) -x` SIGTERMing every /Applications binary, Clodex included) came from a non-ticket seat — a pattern kill hurts the whole login no matter which seat runs it.
A substitution frame counts `case` only at a command position: a frame push, `;` `&` `|` newline, a `(` that opens a subshell or `$(`/`<(`/`>(`, `{ `, a case-pattern `)`, the `)` of a function definition (`f ()`, `function f ()`, blanks allowed; never `a=()`, an assignment, or an extglob `@()`), a reserved word bash accepts one after (`!`, `time`, `time -p`, `time --` and `time -p --` (parse.y `special_case_tokens`: TIMEOPT is a lone `-p` straight after `time`, TIMEIGN a `--` straight after `time` or after that `-p`; any other `-word` is the command word), `if`, `then`, `else`, `elif`, `do`, `while`, `until`, `coproc`), and the word after `function`/`coproc` (parse.y `reserved_word_acceptable`; its `fi`/`done`/`esac`/`}` entries are left out, a `case` there is a syntax error). An argument `case` must never count: it holds the frame open past its real `)`, the closing `"` then reads as an opener and swallows the rest of the line, so over-counting fails open.
An unquoted `case` inside a double-quoted `$(…)` or backtick that the position rule did not count (or any unquoted `case` in a backtick frame, which has no `inCase` tracking) denies outright: each grammar edge the rule missed let the frame pop early and a real command ride inside "quoted text", so an input the tokenizer cannot place fails closed. A frame that has seen a token containing a `<<` heredoc operator (not `<<<`), glued to its command (`cat<<'EOF'`) or not, is exempt, since its body is text, not shell words — the `git commit -m "$(cat <<'EOF' … EOF)"` form a commit message takes.
An over-counted `case` is a frame that never pops: a double-quoted `$(…)` frame still open at end of input with `inCase > 0` denies too, heredoc frames included, after the kill check so a pattern kill keeps its own reason.

## writeMcpCatalog

Identical content (same `rev`) is not rewritten, because T3b's server treats any rewrite of `mcp-tools.json` as a tool-list change and would announce one.

## cacheTtl

The caller passes `1h` only for a clodent seat whose persistence record is not `ephemeral` (ticket-loop minted). Measured: 1h is −48% cost on idle standing seats, +35–42% on one-shot ones.

## messageCacheTtl

The caller passes `5m` only beside `cacheTtl: 1h` for a stream seat whose idle clear is 600000 ms or less; a PTY seat is never idle-cleared, so its long in-conversation gaps would make the 5m message cache cost more. Measured on one seat's 24 h (988 requests): 1h preamble + 5m messages 5,252 input-token-equivalents per request, 1h for both 5,781, 5m for both 5,701.

## codexHookOverride

Codex 0.177.4 keys hook trust by the hook source: a project `.codex/hooks.json` by its absolute path (a new key, and a "Hooks need review" prompt, per cwd), a `-c hooks.SessionStart=` override by `/<session-flags>/config.toml:session_start:0:0`, the same for every cwd, so one acceptance per `CODEX_HOME` covers all folders. The trusted hash covers the parsed handler, so changing a field (even adding `timeout`) asks again.
