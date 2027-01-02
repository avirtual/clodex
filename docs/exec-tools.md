# Clodex tools via the exec intent

A pattern (and its first instance, `clodex-monitor`) for giving agents
purpose-built capabilities through the `[agent:exec …]` intent instead of the
CLI's generic built-in tools. Companion to [messaging.md](messaging.md) (the
socket delivery path these tools reuse) and the exec dispatcher in
`session-manager.js` (`_handleExecIntent`).

## Why exec, not a built-in tool

An operator-registered exec command (`~/.clodex/library/exec/<cmd>.json`) is a
**one-shot, schema-validated, fire-and-forget control channel**: `argv` comes
wholly from the registry (the agent's JSON payload never reaches argv, so
injection is structurally impossible), the payload arrives on STDIN, stdout is
dropped, and the launcher is SIGKILLed at the entry's `timeoutMs`. Feedback to
the agent is one line via `replyStderr` — the LAST stderr line, kept from its
start however long it runs and sliced to 200 chars, which suits a digest and
destroys a listing. A command whose answer is irreducibly multi-line (a ticket
board, one error per bad file) opts into a wider reply with `replyMaxBytes`:
whole lines from the TOP of stderr up to that budget, then a `(+N more lines
dropped …)` note when it overflows (`(+N or more lines dropped — output also
outran the collector)` when the collector cut it) and, when collection was
complete, the LAST stderr line kept as a footer. Opt-in per def, because the
default is what keeps a chatty command from billing its progress log into the
caller's prompt on every call.

Every argv child inherits the app env minus the host credentials (`HOST_CREDENTIAL_KEYS`, see sessions.md), with these keys set explicitly over it:
`CLODEX_HOME`, `CLODEX_SEAT_WORK`, `CLODEX_SEAT`, `CLODEX_NODE`, `CLODEX_CTL`, `CLODEX_TEAM`,
`CLODEX_TEAM_ROOT`, `CLODEX_NODE_LABEL` (this node's wire label, output only), and `CLODEX_CLIENT_TOKEN` — the trimmed contents of the
seat's `sessions/<seat>/client-token` (set by a wire create's `client.token` or
`PUT /api/sessions/:name/client-token`, see peering.md), or `''` without one.
The token file is read-denied inside the credential sandbox and is injected only
into exec children's env; a seat without protectCredentials can read any seat's token file.

`"proposal": true` (boolean; no `argv` needed; cannot combine with `inProcess`)
makes the def a game proposal: the dispatcher checks the grant and the schema,
then spawns nothing — it emits SSE `proposal {name, cmd, id, payload}` through
the phone server, adds it to the next `turn.proposals`, and tells the seat
`proposed #<id> — the player confirms in the game`. With phone access off the
call is refused.

`wake` (`always` | `error` | `never`, default `always`) decides whether a
successful reply wakes the seat. `always` injects it as a new turn; `error`
delivers an exit-0 result passively, riding with the seat's next turn; `never`
drops it (the operator's message log still shows `ok: …`). Failures — non-zero
exit, kill, timeout, spawn error, refusal — always wake. Under a reply scope
(the MCP exec tool, a probe) the result is the call's return value, so `wake`
does not apply. An unrecognised value behaves as `always`. `error` and `never`
suit short commands: a long tracked run's success under them reaches the seat
passively or not at all, whatever its started ack says. There is no per-call override: the def is operator-authored,
and a payload field would let the seat choose its own wake policy.

The command runs in its own process group (`detached: true`), so a signal it sends to its own group never
reaches the host, and the timeout SIGKILLs that whole group — every process the command started that stayed in it.
The same group SIGKILL ends a run whose wrapper dies by a signal (its `exit` event, so a grandchild holding stderr
cannot delay it), every running tracked run of a seat that is deleted or accepted (`_dropExecRuns`), and every
recorded running tracked run when the app quits (`killAll`); a short untracked run has no record and is left to end on its own. A tracked run's ledger row carries the child's kernel start
time; at the next start `deliverLostExecRuns` SIGKILLs the group of a row whose pid is alive with that start time
(`reapDecision` from `stream-reap.js`) before the seat is told the run was lost, and leaves alone a pid that is alive
with another start time, so a recycled pid is never signalled.
A stop by the seat (`[agent:exec stop]`, below) sends SIGTERM to that group, and SIGKILL after a 10 s grace
(`EXEC_STOP_GRACE_MS`) if the leader has not exited; at the leader's exit, whatever its exit code, the group is SIGKILLed once,
so a descendant that survived it goes too.

`runsSeatCode` (boolean) declares that the def runs code the seat supplies. The app
starts every exec child outside the seat's credential sandbox (sessions.md
`protectCredentials`), so without the declaration a sandboxed seat could read a
denied file through `clodex-monitor`'s `command` or a test the seat wrote. For a
declaring def called by a seat whose record carries `protectCredentials`, the
dispatcher builds the seat's `buildCredentialSandbox` result once more
(`_execSeatWrap`) and, on macOS where that result has a `sandbox` block, hands the
child `CLODEX_SEAT_WRAP`: a JSON `{argv, env}` where `argv` is a
`/usr/bin/sandbox-exec -p <profile>` prefix denying the sandbox's `denyRead` and
`denyWrite` paths (each at its given and real spelling, a glob as a regex; a real
folder name that holds `[`, `*` or `?` is quoted literally) plus the rules below,
and `env` names the variables the sandbox unsets plus `CLODEX_CLIENT_TOKEN` and
`CLODEX_AGENT_CRED`, whose values are the contents of files the seat is denied
(`exec-seat-wrap.js`, `EXEC_SECRET_ENV`). The child, not
the dispatcher, applies it, because the launcher itself must still write under
`<data>/monitors` and read the watcher's `.cred`, both denied to the seat: the
monitor wraps its `/bin/sh -c command`, `clodex-run-tests` wraps the measured
tree's runner and its re-exec of the tree's `scripts/clodex-run-tests.js`, and each
strips `CLODEX_SEAT_WRAP` and the named variables from that child's env. The
variable is consumed, never passed on, because macOS refuses a `sandbox-exec`
inside another whose profile has any deny rule (`sandbox_apply: Operation not
permitted`): a wrapped runner cannot start a second wrapper, so a test that
starts one itself fails under a sandboxed seat's `clodex-run-tests` and under its
own sandboxed shell alike. The profile adds four rules to
those paths. The whole data folder is write-denied, so the wrapped code cannot make a
new name there or write into one the app made after the profile was built; a task
folder from before the seat work folder was apart can be read but not written. On
macOS the `sandbox` block of a role with a protect list lists the whole data folder
too, so the CLI's own sandbox denies those writes as well; on a Linux host no wrapper
is built and the CLI's list is as it was, with the data folder's `projects` writable
(docs/sessions.md). The rules are built for each run: an exec command that runs seat
code gets the host's current rules at its next run, while the seat's shell keeps the
ones it was launched with. Every folder and
link on the way to a denied path, read or write, up to `/`, cannot be moved,
removed, replaced or created, while other names inside it stay open, except where a
listed glob has a wildcard folder before further segments: there no new name matching
it can be made. A read-protected path cannot be moved or removed, nor can a file
below it, whether or not it also has a write rule. Mounting is refused. The wrapper
does not hold: a hard link to a protected file that existed before the profile was
built (a write through it reaches the file); a case-only rename of a folder on a
case-insensitive volume, which is allowed (the rules tested after it still held
under the new spelling); a mount made on the seat's behalf by a system service,
which was not measured; a Linux seat, for which no wrapper is built; or the CLI's
own shell sandbox, which is separate. If the
profile cannot be built, the exec is refused with `seat sandbox could
not be built (<reason>)` and nothing is spawned. No wrapper is built off macOS (a Linux seat's CLI
sandbox uses bubblewrap; nothing equivalent is handed down) or inside a box,
where `buildCredentialSandbox` writes no `sandbox` block. Only file and env
rules are handed down: the wrapped code keeps the open network and unix sockets
the exec child has (the seat's own shell allows only its intent socket), and
`/bin/ps` cannot be executed under any `sandbox-exec` profile (measured; `pgrep`,
`lsof`, `sample` and `launchctl` run), so the wrapped runner sets
`CLODEX_SEAT_SANDBOXED=1` on its child and the tests that need the real `ps` skip
with one named reason, which the run's digest carries and a full run never
accepts (docs/tests.md). A `clodex-run-tests`
call routed to the team's test runner executes the seat's tree on the runner
with no wrapper; the box is that run's perimeter. The declaration is read from
the def the dispatcher resolves: an operator-edited library copy (`seedRoot`
never overwrites one) or a team's `teams/<team>/exec/<cmd>.json` shadow must
carry `runsSeatCode: true` itself or the command runs unwrapped. The team check
(`teamPreflight`) warns about a team copy without the key when the library def of
that name has it and the role's template carries `protectCredentials`; a
`proposal` or `inProcess: "ctl"` copy is never wrapped and gets no warning.
For such a role that runs the Claude CLI it also notes whether the installed CLI is
the one the file sandbox was measured with (docs/sessions.md, "What was measured").
The stock `clodex-monitor` and `clodex-run-tests` declare it; the deploy and ctl
defs do not, since they run with the operator's credentials by design, and a def
without the declaration is spawned with the argv and env it had before.

That makes exec an excellent **control plane** and a useless **data plane** —
which is the exact split most "tools" want. The trick, for any tool that
produces ongoing output, is to run the real work in a **detached worker** and
have the worker deliver results back to the invoking agent as DMs over its
`run/<agent>/agent.sock` socket (`{from, body, type:'dm', cred}` — the same
"message from outside clodex to an agent inside" path wake scripts use). This
is that channel.

**The shape of a clodex tool, generalized:**

- The exec launcher is the control plane: `start` / `stop` / `list` verbs,
  validated by the entry's `schema`. The schema subset is `object` (with
  `required` / `properties` / `additionalProperties:false`), `string`
  (`minLength` / `maxLength` / `enum`), `number` / `integer` (`minimum` /
  `maximum`), `boolean`, `filename`, and `array` (`items` / `minItems` /
  `maxItems`). Message discipline: **queries reply**
  (`list`, via `replyStderr`), **command success is silent** (empty stderr +
  exit 0 → the dispatcher injects nothing, so an ack never costs a turn),
  **failures are loud** (exit 1 → the dispatcher always injects the error),
  **tracked-item state changes wake, administrative events ride passively**.
- `start` daemonizes a worker (`detached` + own session + `unref`) so it
  outlives the launcher's SIGKILL, then exits 0 immediately — fire-and-forget
  stays fire-and-forget.

**Why the worker survives (load-bearing).** The dispatcher spawns the launcher
in its own process group and, on the timeout path, SIGKILLs that group
(`killExecGroup`). clodex-monitor is the **first** exec command that leaves a
surviving grandchild, so it leans on two facts: (1) the worker is spawned
`detached:true`, which `setsid`s it into its own session/process group, so the
launcher's group kill can't reach it; (2) the launcher exits 0 in milliseconds, so
`child.on('exit')` clears the timer and the SIGKILL never fires in practice.
Verified empirically: SIGKILL the launcher mid-stream and the worker keeps
delivering DMs, reparented to launchd (`ppid=1`).
- The worker streams events back as DMs. The agent needs no new mechanism: DMs
  arrive as `[agent:from <tool>] …` exactly like peer mail. The wire envelope is
  `{from, body, type:'dm', cred}` (`cred` is read once at watcher start from `<id>.cred`, written 0600 by the launcher and deleted on read, so it never sits in the watcher's environment; without it the frame lands as `ext:<from>`), and
  verified to decode through the real `Transport` receiver into the
  `SessionManager._onIncoming` from/body/type read.
- Per-agent worker state lives under `~/.clodex/monitors/<agent>/` (a shared
  clodex-owned root, 0700), one `<id>.json` per running worker + an `<id>.log` (plus a transient `<id>.cred` between launch and the watcher's first read)
  for observability.

## clodex-monitor (first tool)

Replaces the CLI's built-in `Monitor` tool. The agent gets an exec grant
instead; the behavior is the same — run a command, and each line it emits
becomes a notification — but the notifications arrive as DMs and the whole
thing is observable in Clodex's IPC log.

Implementation: `scripts/clodex-monitor.js` (launcher + `--daemon` watcher in
one file). Registry: `~/.clodex/library/exec/clodex-monitor.json`.

**Payload (STDIN JSON):**

| field | for | notes |
|---|---|---|
| `action` | all | `start` \| `stop` \| `list` |
| `agent` | all | the invoking seat's own name (v1 — see below) |
| `command` | start | shell command; the COMMAND decides what a status change is (poll+diff, `until`, `grep --line-buffered`), the watcher only forwards its stdout |
| `ws` | start | `{url, protocols?}` — WebSocket source instead of `command`: each text frame is an event, binary frames become a placeholder, close ends the watch with the code surfaced. `protocols` is a comma-separated string; exactly one of `command`/`ws` |
| `wake` | start | `true` → every event wakes the agent (built-in Monitor behavior). Default: status events are passive |
| `description` | start | short label, shown in every event |
| `persistent` | start | run until the target exits or an explicit `stop` (no timeout) |
| `timeout_ms` | start | default 300000; ignored when `persistent` |
| `id` | stop | from the passive `monitoring started` DM, or `list` |

**Behavior — built-in Monitor parity, minus the turn cost:**

- Each event (stdout line / ws frame) → a DM to the agent, `from: monitor`,
  body `[<id> <description>] <text>`. A burst is coalesced (250ms idle /
  20-line cap, 4000-char slice) so a chatty target doesn't fire a delivery
  per line.
- **Frames arrive in order**: the watcher sends one DM at a time and waits for
  the receiver to close the connection (2s cap) before the next, so the exit
  frame follows the output. At shutdown it waits at most 10s for the backlog;
  after that, output still queued is dropped and the exit frame is still sent.
  A command monitor ends when the command itself exits, and what the command
  left in its process group (a job started with `&`, a child whose parent was
  killed) is ended with it, by SIGTERM and SIGKILL together, with no grace. A
  process that must outlive the command has to start in its own session, and
  be in it before the command exits. A child that makes its own session is not
  followed and not ended.
- **Status events are PASSIVE by default** (`delivery:'passive'` on the socket
  envelope): the core parks them to ride the agent's next organic turn (hook
  drains) instead of generating a turn each — this is where the token win over
  the built-in Monitor comes from. `wake:true` opts back into wake-per-event.
- **Administrative events are passive too**: `start` succeeds silently on the
  exec side, and the id + label arrive as a passive `monitoring started` DM;
  `stop` succeeds silently, and the watcher's `stopped` confirmation rides
  passively (the agent asked for it — confirmation, not news).
- Tracked-item STATE CHANGES wake (silence-is-not-success): target exit (with
  the last stderr line on nonzero), ws close (with code), timeout, and the
  firehose auto-stop each send a final waking DM — and that wake's hook drain
  sweeps any accumulated passive ticks along with it. If the agent is gone
  (6 straight delivery failures) the watcher kills the target and exits rather
  than orphaning itself.
- **The monitor ends with its seat**: the watcher polls for the seat folder
  (`~/.clodex/sessions/<agent>/`, every 2s) and, once it is gone, ends the
  command's process group and exits without a DM. A quiet command needs this,
  since delivery failures are only counted when there is something to deliver.
- **Firehose auto-stop** (built-in parity): more than 30 notifications in a
  rolling minute kills the monitor with a waking "too noisy — restart with a
  tighter filter" event.
- `list` reaps dead state and returns the running set on one `replyStderr` line;
  `stop` SIGTERMs the worker (which kills the target's whole process group).
- A watch dies with the host when a restart kills its watcher. On restore,
  `deliverLostMonitors` (session-manager.js) sends the seat one `reboot` DM
  naming each killed watch (`[host] since your last turn: these runs of yours were
  killed and did not finish: <id> <description|command> (started <ISO>); …
  Nothing was re-run.`) and removes their state once the DM is written or parked,
  so `list` never reports them; a failed delivery keeps the state for the next restore.
  Long exec runs a restart kills get their own `lost to a host restart` line.

**Agent usage:**

```
[agent:exec clodex-monitor] {"action":"start","agent":"<myname>","description":"dev server","command":"until grep -q 'Ready' dev.log; do sleep 0.5; done; echo READY"}
[agent:exec clodex-monitor] {"action":"list","agent":"<myname>"}
[agent:exec clodex-monitor] {"action":"stop","agent":"<myname>","id":"mrp65082gao"}
```

## clodex-team (second tool)

Teams control plane. `scripts/clodex-team.js`, registry
`~/.clodex/library/exec/clodex-team.json`.

- `roster` (query → replies): the host passes the seat's team to every exec
  child in `CLODEX_TEAM` / `CLODEX_TEAM_ROOT` (from the core resolver; both
  empty strings for a seat on no team, never inherited and never
  payload-overridable). The script reads `teams/<name>/team.json` and
  `roster.json` and answers one line: team name, roles (lead starred) + live
  seats — the roster rows that hold a `run/<seat>/agent.json` registration,
  wherever their cwd is. An unbound seat gets the "no team" reply; a malformed
  `roster.json` is one error line naming the file. Manifests live entirely
  under `~/.clodex/teams/` — zero clodex droppings in project repos.
- `retire` (command → silent success): delivers a `team-retire` envelope to
  the TARGET's own socket. The core (`_handleTeamRetire`) authorizes —
  requester running, same team, no self-retire — then disposes of the
  seat from two facts: a seat whose persistence record carries
  `ephemeral: true` (stamped at spawn by the path that knew — the ticket seat
  and the review reservation), **or whose name matches no manifest role at
  all**, is discarded (killed, record dropped, name immediately reusable); a
  seat filling a named role is archived (resumable, and the name stays taken).
  The record is the single source of ephemerality — the role schema carried a
  second copy that could disagree with it, and no longer does. A discard takes
  the seat's worktree with it, so it is gated on that tree being CLEAN: an
  uncommitted diff, an untracked file, or a tree git cannot read downgrades the
  discard to an archive and tells the requester which tree and why (commit, then
  retire again). The confirmation names what happened to the checkout; the
  flat "state lives in its task artifact" remains only for a discard with no
  worktree removed and no removal error. It
  tells the owning window either way and confirms to the requester PASSIVELY;
  refusals wake the requester as loud DMs.
- `tickets` (query → replies): the team's ticket board, `filter` one of
  `open` (default) / `done` / `cancelled` / `all`. This is the one command
  whose answer does not fit a line, so its def carries `replyMaxBytes`; a
  large enough board still comes back head-clamped with a dropped-lines note
  and its last line kept as a footer.
- `cost` (query → replies): what this team has spent, read back out of
  `~/.clodex/teams/<team>/cost.jsonl` (docs/teams.md). One line — the total,
  since the earliest row, split into tickets, review rounds and standing seats,
  with a count of the tickets whose spend could not be attributed to one seat.
  Those are EXCLUDED from the total rather than summed as zero, which is the
  same doctrine `COST.json` follows: a ticket nobody could price is unknown, not
  free. With `target:<ticketId>` it answers for one ticket instead — the hand
  figure, each review round, and their sum.
- Spawn has no verb on purpose: `[agent:spawn name:X template:Y]` already
  exists; duplicating it here would be ceremony.

## clodex-records

Project records. `scripts/clodex-records.js`, registry
`~/.clodex/library/exec/clodex-records.json`; shipped, granted to no seat. `add`
writes a record whose `writer` is `CLODEX_SEAT` and whose scope is
`CLODEX_TEAM`, or `CLODEX_SEAT` when that is empty; the schema refuses `writer`,
`scope` and `node` in the payload. `node` is `CLODEX_NODE_LABEL`; an
address-shaped name becomes `unnamed` (docs/records.md). `check` and `show` read
the seat's scope. Replies and refusals come on stderr; a refusal exits 1 with
one line. The payload may span lines. Format and refusal codes: docs/records.md.

## Granting a seat this tool

Two spawn-time grants (both ride templates / persisted config):

1. add `"exec"` to the seat's `intents` (enables the exec grammar line);
2. add `"clodex-monitor"` to the seat's `execCommands` allowlist.

MCP servers are the third spawn-time grant: `mcpServers` on the template,
operator-set like the two above (docs/sessions.md record fields;
docs/notes/mcp-plan.md).

Grant NAMES cross the peer wire in exactly one place: `capabilities.execGrants`
on `GET /api/sessions/:name/describe` (sorted names). Payloads, env and the MCP
selection never do — `/args` and describe both go through `withoutLocalOnly`.

### Who can grant

The operator grants any command, in the seat's settings or its template; that
grant is the record's `execCommands`. A team's lead can grant one more kind
(`[agent:team exec-grant <seat> <id>]`, docs/teams.md): an id defined in the
team's own `teams/<team>/exec/` folder that the lead may itself run — the id is
in `mayGrantOf(leadRecord, ownTeamExecGrants(...))` (team-prompt-dir.js), the
calculation template-save uses, so a restricted lead delegates only what the
operator gave it. The target must be on the team's roster with a record on this
host.

A lead grant is never written into `execCommands`. It lives in its own record
field, `teamExecGrants: [{id, team, by, at, gen}]` (`setTeamExecGrants` in
stores.js, mirrored to seat.json like the other fields), so the two kinds stay
apart: `exec-revoke` removes only a lead grant, and the operator's settings
show only the operator's grants.

The dispatch gate admits an id in `execCommands` exactly as before. An id that
is only lead-granted passes only while the grant still holds, rechecked on
every call (`heldLeadExecGrants`): the seat is still on that team's roster, the
grant's `by` is still the team's lead and still passes the rule above, the
team's `leadExecGrants` setting is on, `gen` equals the record's `createdAt`
(an upsert with a new `createdAt` also drops the field), and the definition is
in the team folder. Such an id is read from the team folder only; when it is
gone the call is refused, never served by a library command of the same name.
The EXEC COMMANDS prompt block lists lead-granted ids by the same rule, but is
built at spawn, so a seat sees a new grant after its next
`[agent:context reload]` or respawn; it may invoke it at once.

The coarse intent gate and the fine per-command `execCommands` gate must both
allow — a seat with `exec` but not the command id is refused, and vice versa.

Both doors that reach these grants from outside the turn text — the seat's `clodex-send`
verb and the `exec` MCP tool — are main-agent only: a subagent's socket exec answers
`not available to a subagent`, its tool call `unknown tool: "exec"` (docs/messaging.md §7b).

## clodexctl through exec

Three seeded entries run clodexctl verbs against a peer node's context. The
first two (read, seats) spawn nothing: `"inProcess": "ctl"` makes
`_handleExecIntent` validate the payload against the entry's schema and then
call `_handleCtlIntent` with `{ctx, line: verb + ' ' + args}`, so the run
happens in ctl-service inside the main process. `~/.clodex/cli/contexts.json`
and its tokens never leave the main process; the seat gets the rendered output
back, scrubbed by ctl-service and clamped to the entry's `replyMaxBytes`
(12000). The run uses the same ctl-service as the operator's drawer ctl tab: it
takes over the tab's one warm connection, and a slow run queues the tab's next
command behind it.

| Entry | `verb` enum |
|---|---|
| `clodex-ctl-read` | help, get, describe, query, logs |
| `clodex-ctl-seats` | help plus the read verbs plus create, patch, restart, dm |
| `clodex-ctl-admin` | help, deploy, upgrade, restart (node) — argv launcher + detached worker; undeploy and delete (session) when the operator adds them to the enum |

`help` is the on-demand grammar: `{"verb": "help", "args": "<verb>"}` returns clodexctl's own usage text for that verb, rendered locally without dialing the node. An operator who already edited an entry (the seeder never overwrites an edited copy) adds `"help"` to its `verb` enum by hand.

Payload: `{"ctx": "<context>", "verb": "<verb>", "args": "<rest of the line, ≤400 chars>"}`.

**The operator fills the `ctx` enum.** Every entry ships with `"enum": []`, and
an empty enum refuses every payload (`payload.ctx: the enum is empty — …`). To make a context reachable, edit
`~/.clodex/library/exec/clodex-ctl-read.json` (or the team copy) and list the
names, e.g. `"enum": ["ios"]`. An entry names what it may touch. Your edit
survives app updates (the seeder never overwrites an edited file).
Node lines (`get nodes`, `describe node …`, `create/delete/use node`) are
refused on every seat tier because they read or dial contexts outside the
enum; `help node` still answers.

**The grant is the gate.** Add the entry id to the seat's `execCommands`. The
exec path does not need `ctl` in the seat's `intents`; the `[agent:ctl]` row is
a separate privileged intent for templates that opt in, with no verb tier of its
own.
A settings or template save carries a granted id this host's exec library does
not list, so editing a seat on one host never revokes a grant minted on another.

### The admin tier (clodex-ctl-admin)

`clodex-ctl-admin` is an argv entry (`${CLODEX_BIN}/clodex-ctl-admin.js`), not
`inProcess`: the dispatcher checks the grant and the schema, then runs a short
launcher that validates the payload, takes a lock and starts a detached worker;
the worker runs clodexctl and reports by dm. The dispatcher hands the launcher
`CLODEX_SEAT` (the invoking seat), `CLODEX_NODE` (the app's interpreter) and
`CLODEX_CTL` (the CLI script); clodexctl runs as
`ELECTRON_RUN_AS_NODE=1 $CLODEX_NODE $CLODEX_CTL …`, so it works from the DMG's
`app.asar` as well as a checkout.

Pre-created contexts only. The seat names a context listed in the enum; the
locator comes from its record in `~/.clodex/cli/contexts.json` (`deploy.flavor`
and its fields when present, else inferred: `ssh` → ssh installer, `ssm.target`
→ ssm, `kubectl.target` → helm; `--docker` only when the record says
`deploy.flavor: docker`; url / tunnel / gcloud / az records are refused). The
fresh-box flow: the operator runs `clodexctl create node X --ssh user@host`,
lists `X` in the entry's enum and grants the seat; the seat runs `deploy`.
Hazard: a remote docker node saves the same `{ssh}` record as an ssh-installer
node, so a `deploy` on an unstamped record would install a second Clodex beside
the container — let one terminal deploy stamp `deploy.flavor` first, or do not
list that context. This tier refuses `deploy` and `upgrade` of an ssm context:
an ssm deploy makes a new wire token for the node on every run, so this tier
does not run one. `restart` of an ssm context stays.
It also refuses `deploy` of a fargate context: a `deploy` creates a stack it
does not find, with the network detected from the default VPC, and no network
flag is accepted here. `upgrade` runs, and sends again the cluster,
`Persistent`, subnets, security group and public-IP setting that the live stack
reports. When the stack does not report one of them, the upgrade stops before
anything changes and names the flag; that flag is not accepted here, so the
operator runs that upgrade from a terminal.

Every run is forced non-interactive: `deploy` gets `--force -o json` plus the
record's locator, `upgrade` `-o json`, `restart node` `--ctx <ctx> [--wait|--cut-jobs] --force -o json`,
`undeploy` `--force --keep-ctx -o json`. Agent flags are a per-verb allowlist —
deploy: `--set --force-conflicts --dry-run`; upgrade: `--set --param --force
--dry-run --force-conflicts --cut-jobs`; restart:
`--wait --cut-jobs`; undeploy: `--keep-data --dry-run --wait` (not `--drop-unmounted`:
when undeploy stops because state folders exist only inside a Docker container, the
operator decides). Locator and credential flags
(`--ssh --ssm --host --url --token --ctx --tunnel --region --profile --target
--src --repo --env-file --import` …) are refused by name. `--set` (helm) and `--param` (fargate)
take sizing values only, one pair per flag and each key once, and another flavor
ignores the pair: `--set` takes
`resources.requests.cpu`, `resources.limits.cpu` (`500m`, `2`, `1.5`),
`resources.requests.memory` or `resources.limits.memory` (`512Mi`, `8Gi`);
`--param` takes `Cpu` or `Memory` with 3 to 6 digits. A sizing pair alone changes
nothing on a helm or fargate node already at the target version: `upgrade` ends
`no-op: already at target` with exit 0, so add `--force`. `--force` also passes
the `downgrade-refused` stop: a node newer than the version `upgrade` would
install is downgraded. The CLI's own messages
reach the seat and may name flags this tier refuses (`--tag`,
`--subnets`, `--security-group`, `--branch`, `--no-wirescope`, `--wirescope`,
`--claude-token-file`), which are the owner's, from a terminal. When an ssh `deploy` or
`upgrade` runs the installer on a Linux host, the progress dms show the installer's
choice about the wirescope off switch, once it is made, as one line. After the
restart, once the node answers, they also show as one line what the node's process
was started with, as a `WARNING:` line when that differs from the choice.
No flag of this tier names an image, a branch, a tag, a network or an environment
variable: the owner sets those with `clodexctl` from a terminal. What a run
installs is decided per flavor:
ssh takes branch `master`; a docker `deploy` takes the `latest` tag of the CLI's
own image repository; a helm `deploy` takes the packaged chart's image under the
release's earlier values, so an image the owner set there stays, as does a tag an
earlier `upgrade` set, while a helm
`upgrade` takes the packaged chart's tag and keeps only an image repository set
there; a fargate `upgrade` takes the image the packaged template names. `--dry-run` is
the agent's own evidence step before a real run.

Runs live under `~/.clodex/ctl-runs/`: `<seq>.log` (redacted stream) and
`<seq>.json` (outcome `running|ok|failed|unknown`). The record also holds
`hostRun`, the `CLODEX_CTL_RUN_ID` UUID the launcher was given (else null;
clodexctl does not get the name), and, only after clodexctl reports
`enrollment-required` for this context on stdout, `enrollmentAt`. The result of
such a run, whatever its exit, signal or outcome, adds the line `owner enrollment
required. …`: the saved context held no wire token, or (helm, fargate) one the
node refused, another run here cannot read the token, and the owner reads it
from a terminal. One run per context at a
time; a second submit is refused naming the live seq. Progress dms from
`ctl-admin` are passive and at most one per 30 s; the result dm (exit, last
lines, log path) wakes the seat. A run's "still running" heartbeats carry one supersede key (`heartbeatKey`: run seq and start), so a seat not taking turns holds only the newest undelivered one, and the result dm drops it; milestone batches are never collapsed.
A worker that dies without a result (machine
reboot, `kill -9`) is reported `outcome UNKNOWN` by the next sweep — on the
next deploy/upgrade/restart call (help does not sweep) and once at app boot —
and nothing is ever re-run. The worker spawns clodexctl in its own process
group, so `kill -9` on the worker does not stop the run: while the worker's
clodexctl child (`childPid` in `<seq>.json`) is still running the sweep keeps
the lock and the run stays `running`. There is no cancel in v1: `kill` the
worker pid in `<ctx>.lock`, or the `childPid` in `<seq>.json` once the worker
is gone, after `ps -p <pid>` shows it is still clodexctl: the sweep's liveness
check counts EPERM as alive, so a reused pid keeps the lock too. `[agent:exec status]` does not list these runs; the launcher
exits too fast to be tracked.

**What the operator gets.** When clodexctl reports `enrollment-required` for the
context of an ssh or helm `deploy` or `upgrade`, or of a fargate `upgrade`, of this
tier, also one that failed (at the end of the run the saved context held no wire
token, or, on helm and fargate, one the node refused; the record has
`enrollmentAt`), the host writes one `enrollment` note to the inbox and asks for
one OS notification (a headless host only logs it). The note gives
the run number, the seat that asked, the context name and the command to run
from a terminal: `clodexctl patch node --read-wire-token -- <ctx>`. The host
opens a row in `ctl-admin-runs.json`, beside `notifications.json`, before it
starts the launcher, and hands the launcher the row's id as `CLODEX_CTL_RUN_ID`
(every other exec child gets the empty string). It matches rows to records at app
start, every 30 s while a row is open, and when the boot sweep ends, so the note
comes after the run has ended, or 50 minutes after its start when its record still
says `running`, also when the app restarted in between.

Nothing is written when, by the time of the note, the context was removed, or names
another destination, release or stack; when an ssh context holds a token, or a helm
or fargate one holds a token and held none when the row was opened (one that held a
token then still gets the note); when the run recorded no `enrollmentAt`;
or when no row was opened: another verb, a context that is not an ssh, helm or
fargate one, a contexts file that cannot be read, 50 rows already open. A row whose record
cannot be looked for (a run file that does not parse) is given up, 50
minutes after its start at the earliest. A reader of the rows file can test a
guess of a destination, a release or a stack, and sees the flavor of a helm or
fargate context and whether it held a token, no more.
Limits: docs/notes/ctl-admin-notes.md.

The worker runs outside every seat sandbox: the launcher is a child of the
Electron main process, not of the seat's CLI, so the worker reads
`contexts.json`, `~/.ssh`, `~/.aws`, `~/.kube` and the app's PATH while the seat
holds none of them. The seat CAN read `~/.clodex/ctl-runs/`, so every log line,
dm, recorded argv and reply is redacted: every context token of 8+ chars, any
48-hex string, `token=` / `"token":` / `CLODEX_REMOTE_TOKEN=` values and
`Authorization: Bearer` headers become `***`. `CLODEX_CLAUDE_TOKEN_FILE` in the
app's own environment is honoured by a fargate `upgrade`.

The dial: the shipped verb enum is help, deploy, upgrade, restart. To allow
`undeploy` or `delete session <name>`, the operator adds `"undeploy"` / `"delete"`
to `verb.enum` in `~/.clodex/library/exec/clodex-ctl-admin.json` (or the team
copy); the launcher already knows both spellings, and the seeder never
overwrites the edited file.

**Refused, by tier:**

| what | in-process tiers (`clodex-ctl-read/seats`, `[agent:ctl]`) | admin tier |
|---|---|---|
| create / delete / use node | `ctl: <verb> is operator-only` | refused (`create`, `use` are not tier verbs; `delete node` is operator-only) |
| delete session, restart node | deferred by ctl-service, and are the admin tier's business | `restart` shipped, `delete session` by enum edit |
| attach, port-forward, web, exec, input | operator-only | not tier verbs |
| logs --follow | operator-only | `logs` is not a tier verb |
| `--import` | operator-only | operator-only on this tier |
| `--filename`, `-f` on `patch`, `--token-file` (they read a file from this machine) | operator-only | not accepted |
| `--ctx --url --token --ssh --remote-port --tunnel` | refused: they would re-target the context | refused, with `--ssm --host --src --repo --claude-token-file --env-file --ssh-opt --profile --region --target --token-file` |
| deploy, undeploy, upgrade | operator-only | the tier's purpose |

The in-process node checks read the positionals the CLI's own parser yields, so
a flag in front of the resource word does not hide it.

## Terminal commands inside an open session

`[agent:term exec]` is the other capability an operator grants a seat, and since
t1008 it reaches INSIDE a session already open in the Terminal tab — an `ssh`, a
`sudo -i`, a `docker exec`, a nested shell. The agent types no connection of its
own: Clodex recognises the program holding the tab (`term-host.js`), types one
in-memory hook installer into the far shell, and from then on the far shell's own
marks frame the command exactly as the local ones do, so the agent gets a real
exit code and real output with the report naming the session it ran in. It is OFF
by default and switched on in Preferences ▸ Traffic optimization, separately from command
reporting (`Tell the agent what you run in the terminal`: Off, Only what the
agent asks for, Everything I run too): driving a session the operator authenticated to is its own consent,
and no upgrade grants it. A far editor or pager on the alternate screen, and any
program that is not a shell, still refuse by name with nothing typed.
Every mark carries a nonce: the local shell's is minted per shell and handed to
its rc through `__CLODEX_MARK_NONCE`, and the far layer gets a fresh one with each
install line. A mark without the right one is dropped, so a remote shell's own
prompt integration (iTerm2, VS Code, WezTerm, kitty) or a file that prints the
escapes cannot end the local `ssh`'s capture or name a command.
A closed tab no longer refuses: the shell is opened on demand in the seat's cwd
and shows in the tab, with its output, when the operator opens it.

Sent through the seat socket (the `clodex-send` CLI, or any caller inside the reply
scope), the result is the socket reply in the same turn, the same text the DM
would carry; typed in a turn it is still the `[terminal]` DM. The reply waits 130 s
against the terminal's 120 s silence notice, so for a long command the notice is
the in-turn answer and the eventual output follows as a DM. A disconnect after the
result was accepted into the reply loses it: completion and output are unknown,
so look at the terminal and do not re-run it automatically.

The same command is the `term_exec` MCP tool (`{command}`), listed in the seat's
`tools/list` only while `term` is granted; its result is the same `[terminal]`
text. It is main agent only: the PreToolUse stamp is accepted once per tool_use
the seat's wire saw on the main thread, so a subagent's or an unstamped call,
or one self-minted around a tool_use id the wire is not holding open, answers
`unknown tool: "term_exec"`. A seat running with the wire off has no privileged
socket path, and the Codex path remains unproven. The residual is a same-UID
process that reads a main-thread id from the transcript while it is still open
(until its stamp is redeemed or its `tool_result` is sent), or drives a real API
call through the seat's wire to obtain one: the boundary is that window, cost
and visibility in the shadow log, not cryptography (docs/messaging.md §7b).

`[agent:term read] [tail N | grep <regex>]` reads the seat's own terminal tab's
scrollback (the captured buffer, ANSI and `\r` stripped) and answers in the same
turn, not as a `[terminal]` DM. Bare is `tail 50`; `tail N` clamps N to 1..400;
`grep <regex>` returns the last 50 matching lines, each prefixed `L<n>:` counting
from the end of the buffer (`L1:` = most recent). The pattern is capped at 200
characters and runs under a 1 s budget; a bad one is refused with the RegExp
error. The answer is capped at 16 KB, cut from the head, and says so. A tab never
opened, or whose shell has exited, is refused `no terminal: open your terminal tab first`, and a host with
no terminal tabs `no terminal on this host`. The `term_read` MCP tool
(`{tail?, grep?}`, not both) maps to the same verb, main agent only like
`term_exec`.

## Known v1 limitations / growth path

- **Invoker identity is self-supplied for the team tool's read actions.** Those tools take
  the agent's own `agent` name. The runner passes the invoking seat as
  `CLODEX_SEAT` to every argv exec child: `clodex-monitor` and
  `clodex-team`'s `retire` refuse an `agent` that differs from it, the team
  tool's other actions take the name as given, and `clodex-ctl-admin` takes no
  `agent` field.
- **Delivery is best-effort and ungated.** Waking DMs land via `_deliverMessage`
  directly (the socket path), so monitor events aren't subject to the cost/hold
  DM gate. Fine for status pings; revisit if a tool needs to respect quiet.
- **Passive needs the new core** (`delivery:'passive'` in `_onIncoming` +
  the passive park class in pending-store). An older core ignores the field and
  wakes per event — degraded to noisy, never to dropped.
- **A long run is no longer silent.** A def whose `timeoutMs` is at least 60 000
  injects one start line naming the run number, the child pid and the ceiling,
  then a "still running" line with the elapsed time every `statusEveryMs`
  (optional def field, integer ≥ 30 000, default 3m), and stamps its result with
  the same `run #<seq>`. Shorter runs stay silent whatever the def says, so a
  10-second command pays no prompt tax to say it started.
  Each status line carries the run's supersede key (`execStatusKey`): while an
  earlier one of the same run is still undelivered to the seat, the new line
  replaces it, and the run's result, failure, timeout or lost-to-restart line
  drops it (`_dropSuperseded`), so a seat not taking turns reads one status line,
  not one per interval. A delivered line is untouched, the started ack is not a
  status line, and the operator's message log keeps every line as sent.
  A `clodex-run-tests` run that finds the suite lock held queues behind the
  holder (up to 90 min, 22 behind one run) and its status pings say so; the agent never re-emits
  or schedules a reminder for it. A local run starts `scripts/run-tests.js` on
  `CLODEX_NODE`, the host's own executable, with `ELECTRON_RUN_AS_NODE=1` — the
  binary and flag the ticket loop's merge test uses — and the digest names that
  runtime after the wall time (`green (0m 04s, Clodex as node)`); the runner is
  in its own process group, which the wrapper ends when it is signalled or exits,
  and the runner's supervisor SIGKILLs its whole process group when the
  wrapper's pid (`CLODEX_TEST_WRAPPER_PID`) is gone, so a SIGKILLed wrapper
  leaves no run even under a seat sandbox, where `ps` cannot walk the tree.
- **`clodex-run-tests` gets a Node IPC channel; no other exec child does.**
  `_handleExecIntent` spawns a bin named in `SUITE_CHANNEL_BINS` with an `ipc`
  stdio slot and answers its one `{op:'suite', measure, scope, files, flags,
  local}` request through `createChannelHost` (suite-client.js): it re-checks
  the tree against the team's worktrees and each file entry (relative, no `..`,
  no leading `-`), and `named` (present only for a payload `files` run: `true`,
  with scope `own` and a non-empty `files`, carried into the ledger rows, which record scope `files`), then answers `{run:'local'}`, `{run:'refused'}` or streams
  `{progress}` lines and ends with `{run:'remote', status, stdout, stderr,
  unknown, treeHash, note}` (plus `rerouted: {from, to}` after a reroute). The
  runner comes from the deps' `pool` (`_handRunners`), called with the deps' `box` (`_handBox`), which the run also sends with the team's `shares`; a boxed reply adds `box: {isolation, imageId}`.
  A payload `shots` (a directory, refused without `files`) is resolved against
  the measured tree and sent as an absolute `shots` in the request. The host
  refuses it unless it lies inside the measured tree or under the Clodex
  projects directory with no symlink among its existing ancestors (a folder
  below a seat work root that is apart gets a refusal that names the two
  accepted places, and only when the run goes to the runner), then submits
  the job with `shots: true`. After the job is done, pass or fail, it reads each
  manifest row of the job's poll view through verb `shot` (512 KB a call, push
  or desk connection; a failed or short answer drops the row and the rest as `fetch`, a
  cancel stops the reads as `cancelled`, and 5 minutes after the fetch began
  as `deadline`), keeps at most 64 files, 16 MB a file and 40 MB in all,
  names matching `SHOT_NAME_RE` (suite-shots.js), bytes and sha256 equal to
  the row, and publishes each without overwrite. The reply carries `shots`, one
  clause the digest appends: `shots 3 files 1.2 MB`, plus `, N dropped
  (reasons)` and `, N exists`, or `shots not returned: <why>` (expired, an
  older runner with no manifest). A local run (no host channel, or the host
  answered `{run:'local'}`) applies the same directory rule itself, with the
  seat's work folder (`CLODEX_SEAT_WORK`) in place of the projects directory, creates
  the directory, gives the tests `CLODEX_SUITE_SHOTS` naming it so they write
  into it directly, and appends `shots N files X MB` counting the files
  matching `SHOT_NAME_RE` that the run created or changed; files already there
  are neither counted nor removed. The digest's notes follow the
  result and time in this order: the shots clause, the runner (or reroute),
  the box, the output clause, then the host's `note` (pool and wait). A green line is delivered
  sliced to 200 chars, so the script cuts that last note, then the
  `SLOW(advisory)` items, then the output clause, then the HEAD-moved / output-unavailable note, at a
  word and ending with `…` (`REPLY_LINE_MAX`), instead of letting the slice
  take the shots clause or the runner.
  A payload `alone` (`true` or `false`; anything else, `null` and `"false"`
  included, is refused as `alone must be true or false` by the script and by
  the host) is sent as `alone` in the request only when the payload names it.
  The host submits the job with `exclusive: true` when `alone` is true, without
  it when false, and from the team's `testRunner.exclusive` when absent; gate
  runs ignore it. A call that names `alone` adds `exclusiveRequested` and
  `exclusiveFrom: 'call'` to the suite-runs end row, beside `exclusive`. When it
  differs from the team setting, the host's note opens with `(alone requested
  for this run)` or `(alone not requested for this run; team default is
  alone)`. A local run accepts `alone` and ignores it.
  A payload `lane` (a lane name from the team's `testRunner.lanes`, see
  docs/teams.md) runs that lane on the team's runner: it is refused together
  with `files`, `scope`, `shots` or `local`, with no host channel, and on a
  tree with uncommitted or untracked changes; it is sent as `lane` in the
  request, and an answer `local` for it is refused, never run.
  A payload `output` (a file path, local or pool run) is resolved against the
  measured tree; a path outside it, or with a symlink at the file or among its
  existing ancestors (`confineOutput`), is refused before anything runs. At the
  end of the run, pass or fail, the script writes the run's test stdout there
  through a temp file and a rename: at most the last 256 KiB
  (`OUTPUT_TAIL_MAX`), cut at a line start under a first line
  `[output tail: N earlier bytes dropped]`. The digest gains
  `(output <path>, <n> B)`, or `(output not written: <why>)` when the runner's
  output was unavailable or the result unknown. A fetch failure never resubmits
  and never changes the verdict or TOTALS. The exec timeout kill, a stop by the seat and a channel disconnect each
  cancel the in-flight runner job once. While the run waits for a runner they end
  the run with `cancelled by the caller before submit`: a run still
  waiting for a runner that is not connected stops retrying and makes no
  repick, and leaves `outboundRuns`. A stop while the submit POST itself is
  being retried keeps that POST going; once the runner accepts it the job is
  cancelled. A script with no channel (a shell, an
  older host) runs locally.
  The `own` selection happens in the wrapper before the request is sent, over
  the team's test roots (`testRoots` in team.json, default `test` and
  `cli/test`; docs/teams.md "Test roots"): the host sets
  `CLODEX_SUITE_TEST_ROOTS` (a JSON array, empty when unset) in that child's
  env, and the def's schema refuses a `testRoots` payload key, so a hand cannot
  move or widen them. The selected files reach the project's
  `scripts/run-tests.js` as positional arguments. An empty selection sends no
  request and spawns no runner: the digest reads `own: 0 test files selected
  for this branch (nothing run)`, exit 0, and the wrapper writes the ledger rows
  itself (`named: 0`, `where: "none"`).
- **`[agent:exec status] {}` is a reserved name, not a registered command.** It
  answers from the seat's run records (last 3 runs, newest first, or one via
  `{"seq":N}`) without a grant and without spawning; a registry def named
  `status` is shadowed by it and unreachable. A run in flight at a host restart
  is reported to its seat as lost; it must be re-emitted unless it was being
  stopped; the relaunch gate waits for each in-flight run up to 10 minutes, counted from the later of the
  restart request and that run's start. The run records are kept per seat
  name on the manager (`_execOwnerFor`), so a respawn (compact, clear, reload,
  restart, move) keeps them and the run's status lines and result go to whichever
  session holds the name when they are delivered; with none live they are parked
  under the name. A rename moves the records; deleting the seat drops them, and
  a run still going then has no recipient. A pty Codex or Muse seat never
  drains parked mail, so a result that lands while such a seat is down is seen only
  through `status`.
- **`[agent:exec stop] {"seq":N}` is the second reserved name.** It ends one of
  the asking seat's own running tracked runs (ceiling of 60 s or more),
  whatever the command, with no grant, also after the command's grant was
  revoked; a def named `stop` is unreachable. The payload is exactly
  `{"seq":N}` with N a whole number from 1: there is no stop-all, no stop by
  name, and the caller never names a pid, an owner or a signal. A run goes
  `running` → `stopping` → `stopped`. The host signals only through the child
  object it holds for that run (`owner.live`, dropped at the child's exit), so
  a run from before a host restart cannot be stopped. The result line and
  `status` say `run #N stopped by the seat` whatever the exit code or signal
  was. If the run had a job on a runner, the line adds
  `; runner job cancelled` when the runner confirmed the cancel, and
  `; runner cancel not confirmed` when it did not within 10 s of the leader's
  exit (`EXEC_STOP_CONFIRM_MS`). A stop of a run that ended, was lost, is
  already stopping or does not exist gets a plain answer and signals nothing.
  A stopped run is not undone: a stopped commit or deploy step may be half
  done. A stopping run holds a restart like a running one, and the time limit
  still applies to it. The seat keeps 20 run records; only ended ones are
  evicted.

## The exec MCP tool

One generic tool, `exec {command, payload?}` on the clodex MCP server, listed while the
seat's `exec` intent is enabled. It maps to the very `[agent:exec <command>] <payload JSON>`
intent (`EXEC_TOOL`, intent-registry.js) and runs through `_handleExecIntent`, so grants and
schema are the dispatcher's, rechecked on every call; the `mcp-tools.json` roster is
advisory. Main agent only, by the verified `main.` stamp, as `term_exec`. `payload`
defaults to `{}`.

What the call returns:

- an inProcess (`ctl`) entry, an untracked run's `replyStderr` line, a refusal, a failed run
  and the reserved `status` and `stop`: the `[agent:exec] …` line the intent would deliver;
- an untracked run that exits 0 with nothing to reply: `[agent:exec] <cmd>: ok (exit 0, no
  output)` — only under a live tool/socket call; the turn-text intent stays silent;
- a tracked run (ceiling ≥ 60 s): one JSON line
  `{"status":"started","runId":N,"cmd":…,"pid":…,"ceilingMin":…,"statusEvery":…,"lookup":{"command":"status","payload":{"seq":N}},"note":…}`;
  the passive started notice is not parked, and status lines and the result arrive in
  the seat's main conversation as before;
- a wait over 70 s (`EXEC_REPLY_WAIT_MS`): `outcome-unknown: …` with status `ok` — the
  command was not cancelled and its reply lands in the main conversation.

`_handleExecIntent` reads the reply scope at entry and routes every reply through that
capture first: `_injectTextPassive` parks a Claude seat's text without consulting the
scope, so only an explicit capture lets a tool call see the ack. There is no dispatcher
run lock: two parallel calls of one tracked command both start, and the suite lock is the
launcher's, contended after the ack.

A grant refusal names the seat's granted commands (`(granted: a, b)` / `(granted: none)`),
on both doors. The socket intent form `clodex-send '[agent:exec …]'` now waits for the
reply and returns it inline too, like term and ctl.


## The context_status MCP tool

`context_status {}` on the clodex MCP server, listed while the seat's `context` intent is
enabled. It maps to `[agent:context status]` (`CONTEXT_STATUS_TOOL`, intent-registry.js) and
answers in the same call with `contextStatusOf` (ctx-reminder.js) over the seat's last ctx
record: `used_tokens`, `window` (the corrected window), `window_source` (`cli`, `table`,
`unknown`; `window` and `used_percentage` are null when unknown), `used_percentage` of `window`, `model`, `measured_at`, `age_s`, and `stale: true`
past 10 minutes; `{"known": false, "reason", "stale": true}` with no record. Any caller,
main or subagent: the tool is `anyCaller`, so the socket skips the identity stamp.
