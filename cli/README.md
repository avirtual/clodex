# clodexctl

A text client — kubectl-for-Clodex — for the Clodex engine's `remote.js`
HTTP+SSE wire. Wire-only, forever: it never touches ipcMain or the engine's
local stores, so it works identically against localhost, a LAN peer, a Fargate
task, or a k8s pod. Plain Node ≥20, zero runtime dependencies (built-in
`fetch` + `node:*`).

Contexts, transports, the read/write verbs, `exec` (command→result), `attach`
(a live terminal on any session), and `logs -f` (follow) are all here — the
whole client.

## kubectl users start here

Two words first, because they are the only ones that are not kubectl's:
a **node** is a running Clodex engine (the desktop app, or a headless install
on a box) — it is what a context points at; a **sandbox** is a container a node
hosts. A **session** is the agent seat you actually talk to, and it is the
thing a pod is in this analogy.

| kubectl | clodexctl |
|---|---|
| `kubectl get pods` | `clodexctl get sessions` |
| `kubectl describe pod X` | `clodexctl describe session X` |
| `kubectl logs X` | `clodexctl logs X` |
| `kubectl exec X -- cmd` | `clodexctl exec X cmd` |
| `kubectl attach X` | `clodexctl attach X` |
| `kubectl delete pod X` | `clodexctl delete session X` |
| `kubectl config use-context X` | `clodexctl use node X` |
| `kubectl config get-contexts` | `clodexctl get nodes` |
| `kubectl config current-context` | `clodexctl get nodes --current` |
| `kubectl explain X` | `clodexctl get doc <name> [--section <slug>]` |
| `kubectl api-resources` | `clodexctl api-resources` |
| `kubectl port-forward L:R` | `clodexctl port-forward L:R` |
| `-o json\|yaml\|wide\|name` | `-o json\|yaml\|wide\|name` |

The grammar is the same one kubectl trained you on — `<verb> <resource> [name]`
— and so are the habits: `get` for a table, `describe` for the full object,
`-o json` to pipe it. `describe` has no `-o json` here, exactly as kubectl's
does not — except `describe session`, whose `-o json` prints the raw
`/describe` body; elsewhere use `get <resource> <name> -o json` for machine output.

## A live terminal on a container in Fargate, from your laptop

Three commands take you from "a task is running somewhere in a customer's VPC"
to a real keyboard on the agent inside it — no ssh, no inbound ports, no VPN:

```sh
clodexctl create node cust --ssm-ecs my-cluster/clodex --token <wire-token>
clodexctl --ctx cust create session worker --type claude --cwd /home/clodex/work
clodexctl --ctx cust attach worker
```

`attach` is ssh-for-agents: it streams the session's screen (best-effort
scrollback replay, then live output) and forwards your keystrokes, over
whatever transport the context uses (SSM, kubectl, IAP, Bastion, ssh, or a
direct URL). **Ctrl-\\** detaches. Type `exec` to ask and wait; type `attach`
to *be there* — watch a build scroll, answer a permission dialog, drive a bash
shell. It reconnects itself if the tunnel hiccups (full re-replay on
reconnect). Caveats: the replay is best-effort recent scrollback, **not** exact
terminal state; `Ctrl-\` can't be typed through to the remote (it's the detach
escape); use `--read-only` to mirror without taking control (shoulder-surfing).

## Install

This is just a thin HTTP client with **zero dependencies** — there is nothing
to build, so running the file straight from a checkout is a first-class path,
not a fallback. Pick whichever fits your box:

1. **Zero-install (run it in place).** Works as-is from any checkout:

   ```
   node cli/bin/clodexctl.js get sessions
   # optional one-line alias:
   alias clodexctl='node /path/to/clodex/cli/bin/clodexctl.js'
   ```

2. **User-prefix install (no root needed).** Lands the `clodexctl` bin under a
   prefix you own — good when the global npm prefix isn't writable:

   ```
   npm i -g --prefix ~/.local ./cli    # bin → ~/.local/bin/clodexctl
   # ensure it's on PATH:  export PATH="$HOME/.local/bin:$PATH"
   ```

3. **Global install** — *if your global prefix is writable*:

   ```
   npm i -g ./cli
   ```

Inside a sandbox box (the `docker/web` image) `clodexctl` is already on PATH
and, with no node configured, talks to the box's own engine (`(local engine)`:
the wire token from the file `CLODEX_REMOTE_TOKEN_FILE` names,
`CLODEX_REMOTE_TOKEN` or the engine's `remote.env`, on its remote port) — so
`clodexctl get sessions` works as-is from a `docker exec` or `kubectl exec`
shell.

On a node the ssh installer set up, `clodexctl` is on PATH too, and in that
node's own shell it works as-is: with no node selected and no target flag, and
no token from the places above, it reads the wire token from
`~/.config/clodex/tokens/remote-token`. The file is used only when it is a
regular file (not a link) owned by you, with no group or other permissions,
holding one non-empty line; otherwise a refused call names the reason
(`missing`, `link`, `not-a-file`, `owner`, `mode`, `empty`, `lines`,
`unreadable`). A call that names a url, host, port, node or transport never
reads it, nor does one made while the contexts file exists but cannot be read,
and `create node --import` does not copy it. Any variable or flag
that points clodexctl at another data folder, host or port switches the lookup
off.

Inside a seat, or a terminal tab of the app, clodexctl does not read that file,
and neither inherits `CLODEX_REMOTE_TOKEN`: there, use a saved node that holds
the token (`create node` / `use node`), or pass `--url` and `--token` (a token
alone names no transport and is rejected). This prevents accidental use, not
deliberate same-user access.

A selected node, `CLODEX_URL`, and `--url` always override the local-engine
default.

`cli/` remains a standalone package — installable on a box that has never seen
Clodex, requiring only `node:*` builtins and its own siblings, never an app
file. That holds of the SHIPPED tree (`cli/src` and `cli/bin`, the *JS* `files`
publishes); `cli/test` does require upward into the app tree, and an
upward require added to `cli/src` would break the package. That direction of
the boundary is unchanged.

**The desktop app's packaged DMG DOES ship `cli/`** (`"cli/**/*"` in
`build.files`). This reverses an earlier position, so the reason is recorded
here rather than left to be rediscovered: the app imports
`cli/src/transport.js` so a Clodex peer can dial cloud transports (SSM,
kubectl, gcloud IAP, az bastion) **without a second implementation of the
dialing** — the whole point of clodexctl existing. An unshipped `cli/` makes
that import resolve fine from a checkout, pass the full test suite, pass
`npm start`, and throw `MODULE_NOT_FOUND` in the shipped DMG: green in dev,
fatal in release.

So the invariant is now asymmetric, and deliberately so — **`cli/` stays a leaf
(it never imports an app file), and the app MAY import it *because* it ships.**
Reading `build.files` is not sufficient to check this; the artifact is the
check:

```
npx asar list dist/mac-arm64/Clodex.app/Contents/Resources/app.asar | grep '^/cli/'
```

(Note the trailing slash: a bare `^/cli` also matches the app's own root file
`cli-hooks.js`, which is not this directory.)

## Contexts (the kubeconfig)

Stored in `~/.clodex/cli/contexts.json`, created `0600` (it holds tokens; a
loose mode warns on read). Every transport rides one mechanism — a `{port}`
tunnel spawned argv-direct — whether it's `ssh`, a typed cloud kind, or a raw
`--tunnel`:

```
clodexctl create node home --url http://127.0.0.1:7900 --token <T>
clodexctl create node work --ssh user@box --token <T>          # remotePort default 7900
clodexctl create node k8s  --token <T> --tunnel kubectl port-forward pod/clodex-0 {port}:7900
clodexctl use node home
clodexctl get nodes             # * marks the current
clodexctl get nodes --current   # the current node NAME alone (exit 5 when none)
clodexctl get nodes --versions  # adds a VERSION column (dials every node, 4 at a time)
clodexctl describe node home    # token redacted; dials once for the version and host
clodexctl create node --import  # seed nodes from THIS machine's Clodex GUI stores
clodexctl describe node --test  # open the transport + GET hello; relays child stderr verbatim
```

On the node itself no context is needed: with none selected, clodexctl talks
to the engine on this machine (`http://127.0.0.1:<remotePort>`), with its
token when one is set and without one otherwise.

### `create node --import` — seed from the local GUI

"I shouldn't have to add my own laptop from my laptop." The desktop app already
knows every connection; `create node --import` reads its userData **read-only**
and offers node entries:

- the local engine itself → `local` (`http://127.0.0.1:<remotePort>` + the
  `remote.env` token — inside a box, the box's `CLODEX_REMOTE_TOKEN`; warns if
  the wire is off in Preferences),
- each peer in the GUI's peers list → an `ssh`/`url` context by label
  (disabled peers reported as skipped; a tokenless peer imports fine),
- each managed sandbox box → a `url` context to its PUBLISHED wire port (read
  from the box's compose.yaml; the box config's `wirePort` is only the first
  port tried) + the box's `auth.env` token (a box with no wire token is skipped with a reason).

```
clodexctl create node --import [--data-dir DIR] [--dry-run] [--force]
```

`--data-dir` overrides userData discovery (else `CLODEX_DATA_DIR`, else the
platform default for `Clodex`/`clodex`). Collisions **skip** unless `--force`;
an entry whose address moved under the same token (a sandbox whose wire port
moved since the last import) is refreshed without `--force`. `current` is never touched; `--dry-run` writes nothing. Tokens flow file→file
and are never printed — report lines say `(token set)` / `(no token)`. Imported
entries only ever carry `url`/`ssh` + token, never a tunnel argv.

- **`--url`** — direct. Speak fetch straight at it. A url node on the local
  engine's loopback host:port that carries no token uses the engine's own token
  (env `CLODEX_REMOTE_TOKEN`, else `remote.env`).
- **`--ssh HOST`** — the CLI shells out to the system `ssh` binary
  (`ssh -N -o BatchMode=yes … -L <socket file>:127.0.0.1:<remotePort> HOST`); your
  `~/.ssh/config`, keys, and jump hosts all apply. The forward's local end is a
  socket file in a fresh folder only you can enter, removed when ssh ends. Cloud
  contexts, `--tunnel`, `web` and `port-forward` use a local port.
- **`--tunnel argv… {port}…`** — the cloud generalization. `{port}` is
  substituted with a free local port; the argv is spawned directly (never a
  shell), waited on until the port accepts, then the wire is spoken through it,
  and the child's **process group** is reaped on exit. Covers
  `kubectl port-forward`, `aws ssm start-session`,
  `gcloud compute start-iap-tunnel`, `cloudflared access tcp`, … — no cloud
  SDKs in our code. The `--tunnel` flag is greedy: it must be **last**, since
  it consumes the rest of the command line as its argv.

#### Cloud transports — templates over the tunnel mechanism

A raw `--tunnel` argv is **code**, which is why `--import` never shares it. The
four typed cloud kinds are **data** — safe to import, to commit to a shared
team nodes file, to paste in Slack — each a built-in `{port}`-tunnel template
around the operator's own vendor CLI (no AWS/GCP/Azure SDKs, ever; we spawn
`aws`/`kubectl`/`gcloud`/`az` argv-direct and relay their stderr):

| Flag | Stored kind | Expands to (the vendor CLI we spawn) |
|---|---|---|
| `--ssm TARGET [--region R] [--profile P]` | `ssm` | `aws … ssm start-session --target TARGET --document-name AWS-StartPortForwardingSession --parameters {…}` |
| `--ssm-ecs CLUSTER/FAMILY [--region R] [--profile P]` | `ssm` (`ecs`) | resolves the **running** task's SSM target at connect time (see below), then the same `aws ssm start-session` |
| `--kubectl POD_OR_SVC [--namespace NS] [--kube-context C]` | `kubectl` | `kubectl [--context C] [-n NS] port-forward POD_OR_SVC {port}:7900` |
| `--gcloud-iap INSTANCE [--zone Z] [--project P]` | `gcloud` | `gcloud compute start-iap-tunnel INSTANCE 7900 --local-host-port=localhost:{port} [--zone Z] [--project P]` |
| `--az-bastion NAME --az-resource-group G --az-target ID` | `az` | `az network bastion tunnel --name NAME --resource-group G --target-resource-id ID --resource-port 7900 --port {port}` |

`remotePort` is a top-level sibling (default `7900`), same as `--ssh`. `--ssm`
and `--ssm-ecs` are mutually exclusive; `az` requires all three of its fields.

#### `deploy` — which flavor built this node

Every `clodexctl deploy` stamps a `deploy` sibling onto the context it saves:

```json
"deploy": { "flavor": "helm", "release": "mynode", "namespace": "clodex", "kubeContext": "docker-desktop" }
```

`flavor` is one of `ssh` / `docker` / `ssm` / `helm` / `fargate`, plus the
identifying **names** that flavor needs (helm release + namespace, CF stack,
container name, SSM target). It exists because the **transport cannot answer
the question**: the ssh flavor and a remote `deploy node --docker` both save
`{ssh: user@host}`, byte for byte.

Same **data, not code** rule as the cloud kinds above, and it is enforced
rather than merely intended — the shape is checked on read (a non-empty string
flavor, every other field a scalar), so an argv (an array) or a blob of flags
(an object) is rejected by the shape itself. The enum is checked by the verb
that routes on it: `upgrade` and `undeploy` refuse an unknown flavor at
dispatch. This file is user-editable, and a persisted argv is a command line
the tool would later execute.

The field is **optional**: contexts written before it simply lack it, so there
is no migration, and anything that needs the flavor says what it cannot
determine rather than guessing.

`upgrade` takes no `--wire-gate`. Over ssh it leaves an existing installation's
wire as it is, and a host that has no installation makes its wire token, which
`upgrade` does not read. Over ssm an upgrade makes a new wire token on every run,
as the ssm section says.

**`--ssm-ecs` resolves at connect time.** Fargate task ids are ephemeral — a
stored `ecs:…` target goes stale on every redeploy — so a `--ssm-ecs
CLUSTER/FAMILY` context does two `aws ecs` reads when you open it (`list-tasks`
for the running task, `describe-tasks` for its container `runtimeId`), composes
the concrete `ecs:CLUSTER_<taskId>_<runtimeId>` target, and tunnels to that. No
running task → a clear connect error; `aws`'s own stderr is relayed verbatim.

> **Honesty caveat.** The `gcloud`/`az` templates follow the vendors' documented
> CLI syntax but have **not** been exercised against live GCP/Azure —
> `describe node --test --verbose` relays the vendor CLI's own stderr, which is
> the diagnosis surface. The `ssm`/`kubectl` shapes are the same tunnel
> mechanism `--ssh` uses and are verifiable in shape the same way. Missing a
> vendor binary surfaces as the usual tunnel-failed error with an "is `<cli>`
> installed?" hint.

**When an SSM tunnel fails, the error names the world.** SSM's control plane
happily starts sessions to sick instances, so a bare timeout says nothing. On
any failed open of an `--ssm` context, clodexctl asks SSM about the instance
and appends a verdict: **no registration** ("terminated, stopped, or never had
the agent — if you recreated the box, `deploy node <name> --ssm i-NEW…`"),
**agent not pinging** ("last ping 43m ago — reboot it, or redeploy if it was
replaced"), or **Online yet unreachable** ("suspect the box itself: service
down, wrong port, or a wedged agent"). Best-effort — if the describe call
itself fails, the original error stands alone.

### `patch node <name> --read-wire-token` — the wire token of an ssh, helm or fargate node

A node that made its own wire token in a `deploy node <name> --ssh user@host`
that did not read it (`--wire-gate node-only`, or no `--wire-gate` and not a
first deploy), or whose token was changed on the node, leaves the context here
without the token it needs. This action reads it back:

```
clodexctl patch node work --read-wire-token
```

A name that begins with `-` is given after `--`, as in `clodexctl patch node --read-wire-token -- <name>`.

For an ssh context it does, in order:

1. pins the ssh host key and prints which key that is, or uses the pin the
   context already holds;
2. reads `~/.config/clodex/tokens/remote-token` on the host over that pinned
   call;
3. checks that the node refuses a call without the token and answers a call
   with it;
4. saves the token and the pin in the context. When any step fails, the
   contexts file stays as it was.

Afterwards every ssh call of that context goes to
the same ssh host key and configured destination or is not made. The pin relies
on your ssh program and its configuration on this machine, and processes of the
node's own account can read the token file on the node.

A context that holds a pin keeps it, and a changed host key stops the read. To
accept a new key on purpose, `delete node`, `create node` again and run this
action.

When ssh itself fails in step 2, the message says `ssh-failed` and the exit code
is 3: the login was refused, the host or the network is down, or the host key is
not the pinned one. It says nothing about the token file. When ssh worked and the
token could not be read, the message says `token-unreadable` and the exit code is 1.

ssh setups that cannot be pinned are refused with nothing read: a host
certificate, a jump host or proxy command, `KnownHostsCommand`, DNS host keys,
host key checking switched off.

For a helm context and a fargate context the action reads the wire token the
deployment already holds, for example after the context lost its token or holds an
old one. In order, it:

1. reads the token: with `kubectl` from the secret of the helm release, or with
   `aws` from the secret `<stack>/wire-token` of the stack;
2. checks, once, that the node refuses a call without the token and answers a call
   with it, over the transport the context holds;
3. saves the token in the context and changes no other field of it. When any step
   fails, the contexts file stays as it was.

It makes no token and changes nothing in the cluster, the stack or the node. The
token value is never printed. With `-o json` or `-o yaml` it prints `name`, `token`
and `flavor`.

Helm is the recorded deploy flavor `helm`, or a kubectl context that records no
flavor: the release is then the name after `svc/` in its target, or the context's
own name for any other target, and the namespace is the transport's, or `clodex` when
it has none. `upgrade node` infers the same release and namespace, and the text output
prints the inference. Fargate is the recorded
flavor `fargate`; a record with no stack name is for the stack of the context's own name.
The helm secret is read with `kubectl`, the fargate secret with `aws` from Secrets
Manager. Neither is read unless the flavor's transport is the only one the context has:
`kubectl` for helm, `ssm` with `ecs` for fargate. A helm release that was installed with
its own secret (`secrets.existingSecret`) is read only when that secret has the name
`<release>-secrets`. A context that is not ssh, helm or fargate is refused before
anything is run.

### One-shot / CI

No file needed: `clodexctl --url … --token … get sessions`. Env sits between file
and flags (flags win): `CLODEX_URL` / `CLODEX_TOKEN`. `--ctx NAME` chooses that
context and ignores both variables. `--url` and `--ssh` are mutually exclusive per call.
(`--ssh` also works as a one-shot flag; `--tunnel` and the typed cloud kinds
are `create node`-only — they're not in the one-shot flag layer by design: a
persistent context is the product for a cloud node, and the one-shot layer
already has `--url` for the rare ad-hoc case.)

On the request path the token travels **only** as an `Authorization: Bearer`
header from in-process fetch — never in argv (ps-visible), never in a URL, never
logged. To keep it out of argv and shell history when creating a context too,
use `create node … --token-file FILE` or `--token -` (read from stdin, trimmed);
`--token T` still works but is ps-visible.

### From an agent seat

A Clodex seat does not run clodexctl itself and never sees `contexts.json`. The
operator grants it the `clodex-ctl-read` or `clodex-ctl-seats` exec entry and
lists the contexts it may name; Clodex then runs the verb in its own process
and hands the seat the output. A third entry, `clodex-ctl-admin`, lets a
granted seat `deploy`, `upgrade` or `restart node` a context the operator
pre-created and listed: the run happens in a detached worker outside the seat
(the locator comes from the context record, the seat never holds ssh/aws
credentials, progress and the result arrive as dms), and `undeploy` /
`delete session` run only after the operator adds them to that entry's verb
enum. `deploy` and `upgrade` of an ssm context are refused there, and so is
`deploy` of a fargate context (its `upgrade` runs); `restart node` works. Creating, deleting or re-pointing a context, attach, port-forward, web,
exec, input and logs --follow stay operator-only. See docs/exec-tools.md,
"clodexctl through exec".

## Resources

`get` lists, `describe` composes one object. Both take the plural or the
singular, and `<singular>/<name>` wherever `<singular> <name>` works. `-o wide`
adds the bracketed columns; `-o name` prints `<singular>/<id>` per line.

| Resource | `get` columns (`-o wide` adds) | `describe` target |
|---|---|---|
| `sessions` | NAME TYPE ACTIVITY CWD [WORKSPACE] | `describe session <name>` — `GET /api/sessions/:name/describe`: the row, every field, plus Capabilities (model, effort, io, tools, intents, prompts, plugins, exec grant names) and Activity (turns, last turn, pending mail, transcript path); `-o json` prints the raw body |
| `workspaces` | ID NAME | `describe workspace <name>` |
| `peers` | ID LABEL ONLINE HOST VERSION [URL, PLATFORM] | `describe peer <id>` — plus its sessions |
| `teams` | NAME | `describe team <name>` — root, lead, roles, activity |
| `tickets` | ID TEAM STATE TITLE [ASSIGNEE, BRANCH] | `describe ticket <id> [--team T]` — the full record |
| `sandboxes` | ID LABEL | `describe sandbox <id>` — state, ref, sha, ports |
| `agents` | NAME MODEL DESCRIPTION [TOOLS] | `describe agent <name>` — the definition verbatim |
| `docs` | NAME SECTION TITLE (`-q TERMS` searches: NAME HEADING SNIPPET) | `describe doc <name> [--section <slug>]` — the page, raw markdown |
| `worktrees` | PATH BRANCH HEAD [MAIN, DETACHED, LOCKED, PRUNABLE] | none — list only, `--repo DIR` required |
| `catalogs` | a labeled block (a singleton, no rows) | `describe catalogs` |
| `testjobs` | a slots, quiet-count and box line, then STATE TEAM TICKET KIND ISOLATION IMAGE AGE QUIET PASS/FAIL (QUIET: a running job silent over 5 minutes, else `-`): running, waiting, then recent | none — list only; one job's output: `logs testjob <id>` |

`docs` is the **help corpus** — the same pages the desktop Help window shows,
served as raw markdown. `get docs -q "park resend"` searches it; `--section
<slug>` prints one section of a page instead of the whole thing, which is the
token lever that matters to an agent (a page is 10-25k tokens, a section is
usually under 2k). `docs` is the one resource whose singular `get` composes a
page rather than pointing at `describe`: the list carries no content, so `get
doc <name>` renders the same block `describe doc <name>` does, and `get doc
<name> -o json` gives you the raw wire payload to pipe.

`get tickets` shows the **open** board unless you pass `--state`; `-o json`
sends no state and returns every one, the server's own default. A ticket id is
unique per team, so an id on two boards answers with the teams to pick from
(exit `2`) rather than guessing. `agents` is the **subagent library** — running
agents are `get sessions`.

Only `get sessions` and `get catalogs` run against a node of any version;
every other resource needs the node's resources API: an
older node, or one that simply does not have that resource (a headless node
hosts no sandboxes), answers with the upgrade line and exit `1`.

## Verbs

> **`clodexctl help <verb>` is the authoritative per-verb reference.** Help is
> contextual: `clodexctl` (or `--help`) prints a grouped index of every verb, and
> `clodexctl help <verb>` / `clodexctl <verb> --help` renders that verb's full
> usage, flags, examples, and gotchas — rendered from a single in-code registry
> that a test pins to the dispatch table (a verb can't ship without an entry).
> The tables below are the narrative tour; for the exact current flag set of any
> verb, ask `help`.

Read (all but `describe` — except `describe session` — support `-o json` — stable raw wire payload — and `-o yaml`, the same payload as YAML):

| Verb | Route |
|---|---|
| `info` | `GET /api/peer/hello` (also a connectivity test) |
| `get sessions [-n W] [-A] [-o wide\|name]` | `GET /api/sessions` (the `-n` filter is client-side) |
| `get session <name>` | `GET /api/resources` (capability check) → `GET /api/sessions/:name` |
| `get workspaces` | `GET /api/resources` → `GET /api/workspaces` |
| `get peers` | `GET /api/resources` → `GET /api/peers` |
| `get teams` | `GET /api/resources` → `GET /api/teams` |
| `get tickets [--team T] [--state S]` | `GET /api/resources` → `GET /api/tickets?team=&state=` (human default `state=open`) |
| `get sandboxes` | `GET /api/resources` → `GET /api/sandboxes` |
| `get agents` | `GET /api/resources` → `GET /api/agents` |
| `get docs [-q TERMS] [--limit N]` | `GET /api/resources` → `GET /api/docs` (with `-q`: `GET /api/docs?q=&limit=`, default limit 20, clamped 1-50) |
| `get doc <name> [--section SLUG]` / `describe doc <name>` | `GET /api/resources` → `GET /api/docs/:name[?section=]` |
| `get worktrees --repo DIR` | `GET /api/resources` → `GET /api/worktrees?repo=` (DIR is resolved to an absolute path client-side) |
| `get catalogs` | `GET /api/catalogs` |
| `get offers` | `GET /api/resources` → `GET /api/offers` (this node's own offer as `self`, then the directory rows) |
| `get testjobs` | `GET /api/resources` → `GET /api/testjobs` (operator token only; a suite token gets 403) |
| `describe <singular> <name>` / `describe catalogs` | the same routes, `/:name` for a single object, rendered as a labeled block (no `-o json`) |
| `get nodes [--current]` | none — the local nodes file; `--current` prints the current node name alone (exit `5` when none) |
| `get nodes --versions` | the local nodes file, then `GET /api/peer/hello` on every node (4 at a time, 10 s each) for the VERSION column |
| `describe node [name]` | the local nodes file (token redacted; a held ssh host key pin as its key type and fingerprint), then `GET /api/peer/hello` (10 s) for the `version` / `host` lines — `(unreachable: …)` when it fails, exit stays 0 |
| `describe node [name] --test` | opens the transport → `GET /api/peer/hello`; fails the command when the node cannot be reached |
| `create node <name> <transport flag>` / `create node --import` | none — writes the local nodes file |
| `delete node <name>` / `use node <name>` | none — writes the local nodes file |
| `api-resources` | `GET /api/resources` — what this node serves |
| `version` | `GET /api/peer/hello` — client version plus the node's |
| `logs <name> [--tail N] [-f\|--follow]` | `GET /api/resources` (capability check) → `GET /api/sessions/:name/transcript?limit=N` (+ `GET /api/events` when `-f`) |
| `logs testjob <id> [--stderr] [--tail N]` | `GET /api/resources` → `GET /api/testjobs/:id/output?stream=stdout\|stderr` (operator token only; a suite token gets 403); a one-shot tail, no follow |
| `query <name> <kind>` | `GET /api/resources` → `POST /api/sessions/:name/query` — kind ∈ `ctx report bust files filePeek fileDiff` (`--path`, `--detail`) |
| `get session <name> --subresource args` | `GET /api/resources` → `GET /api/sessions/:name/args` |
| `get session <name> --subresource skills` | `GET /api/resources` → `GET /api/sessions/:name/skills` |
| `get session <name> --subresource transcript` | the one-shot read `logs` makes |
| `get session <name> --subresource profile` | `GET /api/resources` → `GET /api/sessions/:name/memory/profile` (prints the YAML as-is) |

**`exec` — the one verb.** For "make this session do something and show me the
result", reach for `exec` — it looks up the session's type and picks the right
path for you:

| Verb | Route | Notes |
|---|---|---|
| `exec <name> <text…> [--timeout N] [--quiet-ms N] [--raw] [--pty] [-o json]` | `GET /api/sessions` (type lookup; a miss falls back to `GET /api/sessions/:name`, which answers a sleeper) → dm-and-wait **or** the PTY | **agent** (claude/codex) → send the text as a prompt, wait for the turn to end, print the reply; **bash** → run the command, print the terminal output. `--pty` forces the PTY path whatever the type. `-o json` carries `mode:"agent"\|"pty"`. Always executes (no `--no-enter`) |

Without `--pty`, `exec` adds one `GET /api/sessions` round-trip (two for a
sleeper: the miss falls back to `GET /api/sessions/:name`) to learn the type —
the engine's session list is **authoritative**, so a bash session named like an
agent (or the reverse) can't misroute. An unknown name is the usual not-found
(exit `5`), and lists the running session names to help. `--pty` skips that
lookup entirely: the mode is already chosen.

**`attach` — be there.** Where `exec` asks and waits, `attach` opens a live
terminal:

| Verb | Route | Notes |
|---|---|---|
| `attach <name> [--read-only]` | `GET /api/sessions/:name/attach` + control + `POST /api/sessions/:name/input`/`resize` | streams scrollback replay then live output; forwards keystrokes (acquires control, pushes your terminal geometry); **Ctrl-\\** detaches and is never forwarded. Needs a TTY. `--read-only` mirrors without control. Auto-reconnects with full re-replay + re-acquire |

`attach` is type-agnostic on purpose — a human at a keyboard is the right
consumer of a raw TTY for bash *and* agent sessions (no `exec`-style routing).
It requires a real terminal on both stdin and stdout (exit `2` otherwise — use
`exec`/`logs` for scripting). Replay is best-effort scrollback, **not** exact
terminal state (the client resets its screen and re-applies on every connect);
`Ctrl-\` is unavailable to the remote; and the geometry you attach with becomes
the session's (controller wins, matching the GUI's take-control). If the stream
goes silent for 60s or drops, it reconnects (1s/2s/4s, three tries) and
re-replays; exhausted → exit `3`. Keystrokes are forwarded as UTF-8 text (the
same channel the GUI's xterm and `exec` use) — arrow keys, ESC sequences, and
any ASCII control input work; raw non-UTF-8 byte streams are not guaranteed to
round-trip losslessly.

**`web` — the node's GUI in your browser.** Every deployed node except a
`--docker` one runs the web frontend on a loopback-only port (wire-port+1 on ssh
and SSM, 8080 by default on helm and Fargate; `deploy` saves it as the ctx's
`webPort`) or, on a fresh `--ssh` install, on a socket file (saved as the ctx's
`webSocket`). `web` opens a foreground tunnel to that address over the SAME transport
the context already carries — no new credentials, no published ports on the box —
prints the URL, and pops your browser. A `--docker` node publishes the wire port
alone, so `web` does not reach it:

| Verb | Mechanism | Notes |
|---|---|---|
| `web [ctx] [--port N] [--no-open]` | reuses the ctx's tunnel to the node's web-GUI port (saved ctx `webPort`, else wire-port+1) | prints `http://127.0.0.1:PORT/?via=tunnel` prominently (the mark tells the page its browser is not on the node) and **pops your browser** (`open`/`xdg-open`, best-effort — skipped under `--no-open` or a non-TTY stdout; the URL is always printed), then **holds in the foreground**; Ctrl-C exits `0`. `LOCAL` defaults to `8080` (first free of `8080..8090`); `--port` pins it. A **keep-alive probe** rides the tunnel (a cloud tunnel's data channel can die while the local child lives on): if the node stops answering, the hold ends with exit `3` and an honest message instead of serving a zombie tab. Same tunnel machinery as `port-forward` — a `url` (direct) context has no tunnel → exit `2` |

The browser-through-SSM recipe: `clodexctl deploy node mybox --ssm i-…`, then
`clodexctl web mybox` — the GUI for a node with **no ssh and no published ports**
opens in your browser, the tunnel riding the same SSM session the wire uses. The
node's web host binds `127.0.0.1` only (`CLODEX_WEB_HOST=127.0.0.1` in the unit
drop-in). The tunnel is how you reach it, not a check of who may: with no web
token, every process on the node, under any account, can open the port. A page on
a socket file is reachable by the node's own user and root only.
The address it opens ends in `/?via=tunnel`, which tells the page it is reached
through a tunnel, so links to the node's own loopback (the wirescope dashboard)
are refused with a reason instead of opening a tab that cannot load. After
forwarding the dashboard's port yourself
(`clodexctl --ctx <ctx> port-forward 7811:7800`), add `&wirescope=7811` to the
address and those links open through the forward.

**`port-forward` — reach any OTHER port on the node.** `web` is the shortcut for
the common case; `port-forward` is the general plumbing — a raw TCP tunnel to an
arbitrary remote port, over the SAME transport:

| Verb | Mechanism | Notes |
|---|---|---|
| `port-forward LOCAL:REMOTE [--probe-http]` | reuses the ctx's tunnel (`ssh -L` / `ssm start-session` / `kubectl port-forward` / `gcloud IAP` / `az bastion` / custom `{port}` argv) targeting `REMOTE` instead of the wire port | prints `forwarding 127.0.0.1:LOCAL -> <target>:REMOTE — Ctrl-C to stop`, then **holds in the foreground**; Ctrl-C exits `0`. `LOCAL` binds `127.0.0.1` only. `REMOTE` is a port number or `web` (the node's web-GUI port; the `web` verb above is the friendly shortcut). **Single-shot** — a dropped tunnel exits `3` with the child's stderr (no reconnect; the consumer retries). `--probe-http` adds the keep-alive probe when the remote speaks HTTP — any response (200/401/404) counts as alive; two missed probes end the hold with exit `3` instead of holding a dead pipe. A `url` (direct) context has no tunnel → exit `2`. Non-TTY OK |

Both generalize the tunnel machinery (`transport.js`) that every wire verb uses
to open the wire port: same `{port}`-substituted, process-group-reaped child,
but forwarding a port you name and held open in the foreground kubectl-style
rather than reaped after one request.

**`logs --since`, `--timestamps`, `logs node`.** `--since` takes a duration
(`30s`/`10m`/`2h`/`7d`) or an ISO-8601 instant and keeps only newer turns —
resolved to an absolute instant client-side and re-applied to the returned page,
so an older node that ignores the query still yields nothing older. `--timestamps`
prefixes each turn with its verbatim wire timestamp (a `-` where the entry carries
none); `-o json|yaml` already carry `ts`, so the flag is ignored there. `logs node`
takes no name and prints the node's OWN engine log (`GET /api/node/logs`, the
current file only, secret-shaped values masked before they reach the wire) so a
headless box can be checked without a shell on it — it does not follow.

**`logs -f` — follow.** Print the tail, then stream new transcript entries as
each turn lands (subscribes to `/api/events`, refetches the delta on an activity
for your session). `-o json` emits **NDJSON** (one object per new entry), so
`clodexctl logs bob -f -o json | jq` is the point. Ctrl-C exits `0` — it's a
pager, not a failure — and a non-TTY stdout is fine (pipe it into `grep`). Same
60s staleness watchdog + bounded reconnect as `attach`; a reconnect re-snapshots
silently (no duplicate lines).

Write:

| Verb | Route | Notes |
|---|---|---|
| `create session <name> --cwd DIR --type T [--model M] [--arg X …] [--env KEY=VALUE …] [--fork]` | `POST /api/sessions` | `--model`/`--arg` ride `extraArgs`; each `--env KEY=VALUE` (repeatable) rides `body.env` and sets a per-session env var on the spawned PTY (merged over the box's machine + global/workspace scopes — the session value wins). Applied **only at create** (`exec`/`dm`/`patch session` can't change env). The box re-validates every key server-side and drops invalid/deny-listed ones (`CLODEX_REMOTE_TOKEN` is reserved); the ack echoes the applied keys and `clodexctl` warns loudly if any were dropped — or if the node is too old to support env at all |
| `delete session <name> [--force]` | `DELETE /api/sessions/:name` | **HARD DELETE — no resume.** Confirms unless `--force` (required with `-o json`). When the worktree cannot be removed the reply adds `worktreeRemoved: false, kept: true, path, error` |
| `restart session <name> [--fresh]` | `POST /api/sessions/:name/restart` | |
| `patch session <name> [--arg X…] [--proxy URL] [--restart]` | `PATCH /api/sessions/:name/args` | |
| `patch testjobs --slots N` | `GET /api/resources` → `POST /api/testjobs/slots` | operator token only; sets the node's test runner slot count (1 to 4) and nothing else; refused on a node with no runner record or the runner off; prints `applied now` or how many running jobs it waits for; non-zero exit on a refusal. The ctl tab and `[agent:ctl]` run it only against the node's own engine |
| `patch testjobs --exclusive honour\|ignore` | `GET /api/resources` → `POST /api/testjobs/exclusive` | operator token only; whether the node's test runner runs a job that asks to run alone by itself (`honour`, the default) or as an ordinary job (`ignore`); same refusals, output and local-only rule as `--slots`, and one of the two per call |
| `patch testjobs --box-arg OPT… \| --no-box-args [--box-args-label NAME]` | `GET /api/resources` → `POST /api/testjobs/box-args` | operator token only; the extra `docker run` options for every test box on the node (box jobs only), one per `--box-arg` with the value attached, replacing the whole list; the runner refuses a bare word, `--` and the options Clodex sets itself, naming the element by position. Other machines see only the label and a fingerprint; same refusals, output and local-only rule as `--slots`, and one change per call |
| `patch session <name> --subresource profile -f <file.yaml\|file.json> [--replace]` | `PATCH /api/sessions/:name/memory/profile?merge=1` | assistant seats; `.json` files go as JSON, anything else as `text/yaml`; `--replace` sends `merge=0` |
| `patch node <name> --read-wire-token` | `GET /api/peer/hello` twice, after a pinned ssh read, a `kubectl` read or an `aws` read | ssh, helm and fargate contexts; reads the node's wire token back into the local nodes file, as the contexts chapter describes |
| `delete session <name> --subresource profile` | `DELETE /api/sessions/:name/memory/profile` | deletes only the profile; no confirm |
| `restart node [--force] [--wait \| --cut-jobs]` | `POST /api/restart` | relaunches the whole engine; refused (409 `runner-busy`) while the node runs suite jobs unless `--wait` (`{wait:true}`) or `--cut-jobs` (`{cutJobs:true}`) |

The resource word is **mandatory** on all five: `restart` alone carries both a
session restart and a whole-engine relaunch, so a bare `restart <name>` is a
usage error naming the word rather than a guess between them.

Plumbing (**prefer `exec`** — these are the raw paths it routes over, kept for
scripting and explicit control):

| Verb | Route | Notes |
|---|---|---|
| `dm <name> <text…>` | `POST /api/sessions/:name/dm` | **fire-and-forget** (scripting). To send and wait for the reply, use `exec` — on an agent, `exec` **is** this POST plus the turn-end wait |
| `input <name> <text…> [--no-enter]` | `POST /api/sessions/:name/input` | raw keystrokes, **no wait**; acquires + releases control; sends Enter by default (`--no-enter` posts raw). The deliberate low-level channel — **no agent guardrail** |

**`exec --pty` — exit status is about DELIVERY, not the remote command.** Screen
bytes carry no exit code, so the PTY mode exits `0` when the command was typed
and the output went quiet — it says nothing about whether the command itself
succeeded. The echoed command and re-printed prompt are part of the printed
output (honest terminal truth, not stripped). A timeout prints the partial output
and exits `1`. Pass `--` before a command containing dashes so they aren't parsed
as flags.

**Typing into an agent's TUI needs `--pty`.** Typing into a claude/codex session
paints its raw TUI screen (scary, and rarely what you want), so `exec` on an
agent sends a prompt and waits instead. `--pty` is how you choose the other
thing — legitimate (answering a permission dialog, say), but chosen rather than
stumbled into. (`input` is the explicit raw-keystroke channel and carries no
guardrail at all — that's its job.)

**`exec` on an agent — "idle", not "done".** It returns when the agent's *turn
ends* (it went idle after your message), which is not the same as the agent
declaring the work finished — a long task that parks mid-work still ends its
turn. The printed entries are the transcript rows newer than a pre-send snapshot,
from the first assistant entry on (your echoed message is excluded). The stronger
contract (task ids, completion events) is T38.

## Deploy a node

| Verb | Transport | Notes |
|---|---|---|
| `deploy node <name> --ssh user@host [--port N] [--repo URL] [--branch B] [--src DIR] [--no-ctx] [--no-wirescope] [--wirescope] [--web-page socket\|port] [--wire-gate enroll\|node-only\|open] [--force] [--ssh-opt X …] [--claude-token-file FILE] [--dry-run]` | system `ssh` → `bash -s` | drives `peering/clodex-deploy.sh` on the box (installs the claude/codex CLIs too), streams `::step`/`::ok` progress (`-o json` = NDJSON), verifies the wire through an ssh tunnel, then saves a `{ssh, remotePort}` context with the web page's address (`webSocket` or `webPort`). `--claude-token-file` rides the ssh stdin into a `0600` unit drop-in |
| `deploy node <name> --docker [--port N] [--image I] [--tag T] --env-file F [--host ssh://u@box] [--volume V …] [--no-ctx] [--no-wirescope] [--force] [--dry-run]` | system `docker run` | births a container node from the published image, verifies hello, saves a context (`{url}` local / `{ssh, remotePort}` remote) |
| `deploy node <name> --ssm i-INSTANCE [--region R] [--profile P] [--branch B] [--repo URL] [--port N] [--no-ctx] [--no-wirescope] [--wirescope] [--force] [--claude-token-file FILE] [--dry-run]` | system `aws` → SSM RunCommand | installs an **OS-flavor** node (dedicated `clodex` host user + systemd --user service) on an SSM-managed instance with **no ssh and no open ports**: one root `AWS-RunShellScript` running the pinned installer, polled to completion, then verified through the real SSM port-forward. Saves a typed `{ssm, token}` context; `--force` is required to re-run onto an existing context. `--claude-token-file` is delivered over the encrypted wire post-verify (**never** via SSM params) |
| `deploy node <name> --helm [--namespace NS] [--kube-context C] [--chart PATH] [--port N] [--set k=v …] [--values F] [--ctx NAME] [--no-ctx] [--force] [--force-conflicts] [--claude-token-file FILE] [--dry-run]` | system `helm` + `kubectl` | a **KUBERNETES** node from the packaged chart (`cli/deploy/helm/clodex`): mints a wire token, `helm upgrade --install … --set-file secrets.wireToken=<0600 tempfile> --wait`, saves a typed `{kubectl: svc/<name>, token}` context, then verifies hello **through the real `kubectl port-forward`** with the token. Re-run = `helm upgrade` in place, **reusing** the release's existing token |
| `deploy node <stack> --fargate [--cluster NAME] [--region R] [--profile P] [--image URI] [--use-bedrock] [--assign-public-ip E\|D] [--subnets IDs] [--security-group ID] [--persistent true\|false] [--param K=V …] [--token-file FILE] [--ctx NAME] [--no-ctx] [--force] [--dry-run]` | system `aws` → CloudFormation | an **AWS FARGATE** node from the packaged template (`cli/deploy/clodex-fargate.yaml`): `aws cloudformation deploy` (create OR idempotent update), populates the oauth-token secret from `--token-file` (`file://`, never argv; skipped on `--use-bedrock`), reads the stack's **self-minted** wire token into a typed `{ssm-ecs CLUSTER/<stack>-node, token}` context, then (when `--persistent`, the default on a first deploy) verifies hello **through the real SSM tunnel**. Over an existing stack, each of `--cluster`, `--persistent`, `--subnets`, `--security-group` and `--assign-public-ip` that is not typed keeps the stack's value; on a first deploy `ClusterName` defaults to the stack name; the wire token is never rotated on re-run |

`deploy` is the CLI twin of the GUI's add-peer wizard. It runs the **same
idempotent installer** the GUI uses, so **re-running `deploy` on the same host is
the update path**. Deploy params ride the remote environment (`PORT`, `REPO_URL`,
`BRANCH`, `CLODEX_SRC`); the default repo is the public Clodex repo, default
branch `master`, default port `7900`.

- **ssh-reachable boxes only** (this flavor). Fargate nodes have no box to
  script — use `--fargate` below (the manual walkthrough in
  `docs/recipes/aws-fargate.md` remains the reviewable alternative); k8s nodes
  get `--helm` below (the manual chart install in
  `docs/recipes/kubernetes.md` remains the reviewable alternative).
- The node binds loopback and is reached over an ssh tunnel.
- **The claude/codex CLIs are installed** (native installer → `~/.local/bin`,
  best-effort — a failed install never fails the deploy), and the unit's `PATH`
  carries `~/.local/bin` so a spawned agent session resolves them. A node that
  only runs bash sessions is fine without them.
- **`--claude-token-file FILE`** authenticates Claude on the box: it reads
  `CLAUDE_CODE_OAUTH_TOKEN` from a local file (a **raw token**, or a
  `CLAUDE_CODE_OAUTH_TOKEN=…` env-file line) and rides the **ssh stdin** (already
  the auth boundary, not logged) into a `0600` systemd drop-in
  (`clodex.service.d/claude-token.conf`). The token never appears in argv, `ps`,
  `-o json`, or the deploy trail. Without it, `claude` installs but is
  unauthenticated (it prompts/fails at first use — honest).
- **`--no-wirescope`** writes the off switch of the wirescope traffic-optimization
  proxy. On a Linux host (`--ssh` and `--ssm`) that is a `CLODEX_WIRESCOPE=off`
  systemd drop-in (`clodex.service.d/wirescope.conf`) — the engine-level
  kill-switch, honored over the GUI's proxy pref. **`--wirescope`** is its typed
  opposite and removes the drop-in; the two together are refused. With neither
  flag, on `deploy` and on `upgrade`, a host that holds the drop-in keeps it and a
  host that holds none gets none. A run that writes or keeps the drop-in skips the
  wirescope-only python venv/pip system packages.
  The installer makes this choice in its `preflight` step, before it installs
  anything, and changes the file only in its `service` step: a run that stops in
  between, for a sudo command say, leaves the file as it was. A `wirescope.conf`
  that is not a plain file with exactly the two lines the installer writes, or that
  the node's user may not open, stops the run in `preflight` with
  `wirescope-dropin-unrecognized`, with or without a flag. Once the choice is made,
  `clodexctl` prints a line that names it: during the run on `--ssh`, after the
  installer ends on `--ssm`. With `-o json` on `--ssh` and `--ssm` the choice is also
  one event of type `wirescope-off`, and its `state` is one of four words. `kept`: the
  host holds the drop-in and no flag was given, so it stays. `asked`: the drop-in was
  asked for with `--no-wirescope` and is to be written in the `service` step.
  `removal-asked`: its removal was asked for with `--wirescope`, and a drop-in the host
  holds is to be removed in the `service` step. `none`: the host holds none and no flag
  was given, so none is added. The event is the choice about the off switch and says
  nothing about whether the proxy runs.
  After the restart, once the node answers, `clodexctl` prints a second line: what the
  node's process was started with. With `-o json` on `--ssh` and `--ssm` it is also one
  event of type `wirescope-off-env`, and its `state` is one of six words. `off`: the
  process was started with `CLODEX_WIRESCOPE=off`, as chosen. `unset`: it was started
  without `CLODEX_WIRESCOPE`, as chosen. `off-unexpected`: it was started with
  `CLODEX_WIRESCOPE=off` although the run left no drop-in of the installer, so
  something else sets it, such as another unit file or the user manager's environment.
  `unset-unexpected`: it was started without `CLODEX_WIRESCOPE` although the drop-in is
  in place, so something else removes or overrides it. `other`: it was started with
  `CLODEX_WIRESCOPE` set to a value that is not `off`, which the installer does not
  write; the node decides what that value means. `unread`: the process's environment
  could not be read, so nothing is known about it. This is a report: the run goes on
  whatever it says, and it says nothing about whether the proxy runs. A run that stops
  before the node answers prints neither this line nor this event.
  On a macOS host there is no service and no drop-in: nothing is written, kept or
  removed, and neither of the two lines and neither of the two events is printed.
  Keeping the drop-in is a rule of the installer script, and each `clodexctl` and
  each desktop app sends the copy packaged with it: one from before this rule still
  removes the drop-in on a run without `--no-wirescope`.
  Use `--no-wirescope` for nodes on Bedrock/Vertex (their traffic bypasses the proxy
  — though a node-level `CLAUDE_CODE_USE_BEDROCK`/`VERTEX` env auto-disables
  wirescope in the engine anyway). On `--docker` it adds `-e CLODEX_WIRESCOPE=off`;
  `--docker` refuses `--wirescope`, and each deploy starts a new container that
  keeps no choice from an earlier one. `--helm` ignores both flags and names the
  chart value, `--set wirescope.enabled=false` or `--set wirescope.enabled=true`.
  `--fargate` sends the stack parameter `DisableWirescope=true` for
  `--no-wirescope` and `DisableWirescope=false` for `--wirescope`, and adds none
  when neither is given.
- **`--web-page socket|port`** (`--ssh` only, on `deploy` and `upgrade`) says where
  the node's web page listens on a Linux host. `socket`: a socket file in the node
  user's runtime folder, which only processes of that user (and root) can open.
  `port`: loopback on wire-port+1, which every account on the host can open. Without
  the flag a fresh install gets the socket file and an existing node keeps the kind its
  `clodex.service.d/web.conf` names, on `upgrade` too. A node with no `web.conf`, or
  one that names neither kind, gets the socket file. A `web.conf` the node's user
  cannot read stops the run until you pass the flag or fix the file. When you move a
  node with `deploy`, add `--force` so the saved context follows (`upgrade` always rewrites
  it). It has no effect on a Mac. Every other flavor refuses the flag.
- **`--wire-gate enroll|node-only|open`** (`deploy --ssh` only) says who can connect to the
  node's wire on that host. `node-only`: a fresh Linux node makes a wire token before its
  first start. A process of another OS account on that host is then refused by the node's
  wire; processes of the node's own account can read the token file. This client reads and
  saves no token: it checks that a call without one is refused, and does not check an
  authenticated connection. An existing node without a token stays as it is.
  `open`: records your choice to run the wire without a token, so
  every local account on that host can use it; a node that has a token is not opened. A
  macOS host makes no token. Without the flag, a first deploy works as `enroll`
  (below): the context name is new in the contexts file, or `--force` replaces a context
  that is for another ssh destination or port. It stops before the install when the key
  cannot be pinned (a jump host, a proxy command, a host certificate);
  `--wire-gate node-only` and `--wire-gate open` are then the two ways to go on. Every
  other run without the flag reads no token: with `--no-ctx`, or onto a context for the
  same destination and port, a Linux host with no installation makes its wire token and an
  existing installation is left as it is. The token is then read with
  `clodexctl patch node <name> --read-wire-token`. A run without the flag that finds a
  node with a token this client does not hold checks only that a call without a token is
  refused, saves the context without a token and names the read command, so a first run
  that stopped after the token was made is finished by running the same command again.
  Every other flavor refuses the flag. A run that stops to ask for the linger
  sudo command has not made a wire token yet, so the run after it is the one that makes it.
  When the node reports a new token, every context in the contexts file that is for the same
  ssh destination and port loses the older token it held, whatever its name, before any other
  call, also when the install then fails; a context under another name is named with its own
  read command. When the run finds that the node answers a call without a token, it says
  that this read does not work while the wire has no gate. A context left without a token
  for a gated node is told how to read it, and such a run exits 4 when the context was
  there before it and the run either made the token or had no `--wire-gate`. Except with
  `--wire-gate open`, when the node made a token, or has one this client does not hold,
  and no context here reaches it, the run says how to make one first.

  `enroll`: like `node-only`, and this client also gets the token. In order: it pins the
  host's ssh key, logs in once over that key without the `--ssh-opt` values before
  anything is installed, runs the install, reads the node's wire token back, checks that a
  call without the token is refused and a call with it is answered, and saves the token and
  the pin in the context. The install, the read of the token and the check all go over that
  key. So they reached the same ssh host key and configured destination; the pin relies on
  your `ssh` program and its configuration.
  - A line names the key and says if it was already in your known hosts or is trusted on
    first use (`-o json`: an `ssh-host-key` event). A context saved for the same
    destination and port that holds a pin keeps it, and that pin is used.
  - It refuses a setup it cannot pin: a known-hosts command, DNS host key trust, a host
    certificate, a jump host or a proxy command. It also refuses `--ssh-opt` values that
    lead to another host, user or port than the context would, and a pin the context
    already holds that cannot be used. Each time it stops before anything is installed.
    When the key could not be pinned, the message names the other two values. When the key
    was pinned in this run and the one login over it did not get through, it names
    `node-only` alone if you gave `--ssh-opt` values, and no other value if you gave none.
    When the context held a pin and that login did not get through, it names `node-only`
    only if you gave `--ssh-opt` values and ssh ended with exit code 255, and no other
    value in every other case. When that login got through but its command failed, it
    names no other value. When the context held a pin, that login went through, and your
    `--ssh-opt` values lead to another host, user or port, the message names no other
    value either: no `--wire-gate` value helps while the context holds the pin. Give that
    destination its own name in your ssh configuration, and deploy to that name without
    those values.
  - It also stops before anything is installed when that one login fails, because a saved
    context is opened without the `--ssh-opt` values. What the login needs, for example an
    identity file, belongs in your ssh configuration.
  - `--wire-gate enroll` needs a context it may write: `--no-ctx`, and an existing name
    without `--force`, are refused.
  - A node that made no new token in this run (an existing installation, a macOS host) gets
    no token read: the run goes on as with `node-only`, and a key pinned in this run is not
    saved and not used for the check after the install.
  - When the read or the check fails after the node made its token, the token stays on the
    node (`~/.config/clodex/tokens/remote-token`) and nothing is saved in the context.
    With no saved context of that name for the same destination and port, run the deploy
    again with the same flags, which saves the context without the token, then read the
    token with `clodexctl patch node <name> --read-wire-token`. If such a context exists
    (with `--force`), that command alone reads the token into it. One case is different:
    when the node answered a call without a token (`anonymous-accepted`), its wire has no
    gate, neither another deploy nor `patch node` helps, and the message names no command.
  - When a context of that name appears while the deploy runs, it is kept without the token
    this run read; the same command reads the token into it.
- On success a context is saved under the positional `<name>` (on `--fargate`,
  `--ctx NAME` overrides it); a name collision is **kept** unless `--force`.
  `--no-ctx` opts out. Deploy ends with `clodexctl --ctx <name> get sessions`,
  not just an installed service.
- **Exit 42 from the script = needs root.** The script prints the exact `sudo`
  commands it couldn't run non-interactively; run them on the box, then re-run
  `deploy`. `--dry-run` prints what would run and changes nothing.

The `cli/deploy/clodex-deploy.sh` shipped in the package is a **byte-for-byte
copy** of `peering/clodex-deploy.sh` (the source of truth); a test pins them
equal so drift fails the suite.

### `deploy node <name> --docker` — a container node

`deploy node --docker` births a node with **one `docker run`** of the published,
self-configuring image (`docker/web/Dockerfile` bakes `CLODEX_REMOTE_ENABLE=1`,
`CLODEX_REMOTE_HOST=0.0.0.0` and the headless `CMD`, so the wire comes up on
`7900` in-container with no toggle to reach). One `docker run` = one node.

```
clodexctl deploy node mybox --docker --env-file ./auth.env                 # local docker, image :latest
clodexctl deploy node edge --docker --host user@box --env-file ./auth.env  # docker on a remote box over ssh
clodexctl deploy node ci --docker --tag 3.5.2 --env-file ./auth.env
```

- **Not a GUI sandbox.** A CLI container is the *minimal* box — a plain peer
  named `clodexctl-<name>`, **not** a managed GUI sandbox (no compose, no
  registry row, no library binds). The desktop app won't list it as a sandbox;
  it's just a peer/context like any other deploy target.
- **`docker` is the operator's tool** (system binary, like `ssh`/`kubectl`) —
  spawned argv-direct, never through a shell, zero docker SDKs. Nonzero exit
  relays docker's own stderr; a missing `docker` binary is a server-side
  failure (exit `1`) with an "is docker installed?" hint.
- **Loopback publish is the trust boundary.** The wire publishes on
  `127.0.0.1:<port>:7900` — local host → only this machine reaches it; a remote
  `--host` → only that box's loopback, reached via the ssh tunnel the saved
  context opens.
- **`--host ssh://user@box`** (bare `user@box` is accepted and prefixed) sets
  `DOCKER_HOST` for the spawned `docker` — docker handles its own ssh transport.
  A non-standard ssh port for the *verify tunnel* belongs in `~/.ssh/config`.
  With `--host`, docker's own connection to that host is made by docker and is
  not checked against the context's pin; clodexctl's own check of the node is.
- **Secrets ride only `--env-file`.** clodexctl reads that file and never prints
  it. The node tokens in it go over stdin into the `clodexctl-<name>-tokens`
  volume, mounted read-only at `/run/clodex-tokens`, and the container gets the
  `_FILE` names only; the other lines reach docker's `--env-file` through a
  temporary copy. A file with no node token, or an image with no token-file
  support (with a warning), is passed to docker as it is. Seats run as the node's
  user and can still read the mounted files. `undeploy node` deletes the tokens
  volume, with `--keep-data` too. The two keys the image
  understands: `CLAUDE_CODE_OAUTH_TOKEN` (the agent's auth) and
  `CLODEX_REMOTE_TOKEN` (gates the wire). A node in a container needs
  `CLODEX_REMOTE_TOKEN`: with none, the verb starts the container, stops as soon
  as the node refuses to serve its wire, and prints the two commands that fix it.
- **Verify + context.** After `run`, hello is polled until healthy (~60s; the
  pull already happened inside `run`). A saved `CLODEX_REMOTE_TOKEN` means the
  probe gets a **401 — that counts as success**: the node is up and token-gated,
  so the context is saved, and you add your token with `clodexctl create
  node`/edit unless the context kept one (see below). The deploy makes no token
  and copies none from the env-file into the context; the saved context holds
  the transport and the deploy record. With `--force` over the saved context of
  the same container (same container name and docker host, and the same ssh
  destination and port or the same local address, and no other transport named),
  the token that context held is kept; over any other context it is not, and it
  is not kept when this run's env-file supplies a different
  `CLODEX_REMOTE_TOKEN`. Nothing in the run checks that the node accepts a kept
  token. Local → `{url}`; remote → `{ssh, remotePort}`. Collision kept unless
  `--force`; `--no-ctx` opts out. A **version-pinned `--tag`** is the
  reproducible choice.
- **Lifecycle is the operator's docker.** Stop/remove with
  `docker stop clodexctl-<name>` / `docker rm clodexctl-<name>`; the node's state
  volumes (next item) survive `rm`.
  (`clodexctl` adds no container lifecycle verbs.)
- **State volumes.** The seven folders the Helm chart keeps on its claim are each on
  a named volume: `clodexctl-<name>-data` (the settings folder, `/data`),
  `-dot-clodex`, `-dot-claude`, `-work`, `-dot-codex`, `-dot-config` and
  `-local-share`. A `--volume` mounted on one of those folders, or on a folder above
  it, replaces that default. `undeploy node` deletes the state volumes;
  `--keep-data` keeps them for the next deploy of the same name.
- **A container deployed by an older clodexctl** has only `/data` on a volume.
  `undeploy node` names the folders that exist only inside it and prints the
  commands to copy them out and to put them back after the next deploy. With
  `--keep-data` it refuses there, `--dry-run` included, unless `--drop-unmounted` is
  given too: that goes on and loses those folders.

### `deploy node <name> --ssm i-INSTANCE` — a node with no ssh, no open ports

The **OS flavor over AWS SSM RunCommand** — the *same* node the ssh flavor
installs (a dedicated `clodex` host user running the systemd --user service), not
a container. SSM has no clean stdin/stdout exec pipe (send-command is async,
output polled, 24 KB-capped), so the interactive git-clone-over-ssh path can't
ride it. But RunCommand runs as **root**, so the exit-42 "needs sudo" dance
inverts: one root wrapper installs the prereqs itself, mints the user, then runs
the pinned installer as that user and relays its `::` marker trail.

```
clodexctl deploy node mybox --ssm i-0123456789abcdef0 --region us-west-2 --profile prod
clodexctl deploy node mybox --ssm i-… --branch dev --dry-run   # print the argv + wrapper, run nothing
```

- **The sequence.** Mint a wire token locally → `describe-instance-information`
  preflight (registered + `Online`, or a pointed `EXIT.CONNECT` hint about the
  SSM agent + the `AmazonSSMManagedInstanceCore` role) → `send-command` (a root
  `AWS-RunShellScript`: prereqs incl. **node ≥ 22.13** → the pinned installer as the
  `clodex` user → the token drop-in → an on-box `curl` hello loop) →
  `get-command-invocation` poll (5 s cadence, **10 min budget**;
  `StandardOutputContent` is read partial each tick, so the marker trail
  **pseudo-streams** as it grows) → save a typed
  `{ssm:{target,region,profile}, token}` context (`remotePort` when `--port` ≠
  7900) the moment the box reports `::ok token`, since it now answers only the
  new token → verify from your laptop **through the real SSM port-forward** with the
  token. Like helm, a verify or Claude-token delivery failure keeps the saved
  context and points you at `clodexctl describe node <name> --test --verbose`.
  `Failed`/`Cancelled`/`TimedOut` each relay the invocation's output tail
  with a distinct message and exit `1`; `TimedOut` says whether the token was
  saved, or else to re-run with `--force`. The remote run is capped
  (`executionTimeout`) at the same 10-minute budget as the local poll.
- **`aws` is the operator's tool** — spawned argv-direct (the same `execFn` seam
  the `--ssm` transport uses), never a shell, **zero AWS SDKs**. A missing `aws`
  binary is the "is aws installed?" hint. A newly-registered instance can be
  eventually-consistent, so `send-command` retries a bounded few times on
  `InvalidInstanceId` and the poll waits ~2 s before its first tick.
- **A first-class node, not a container.** The `clodex` user's home holds the
  clone and the systemd --user service, the wire bound on `127.0.0.1:<port>`
  **on the box** — it never leaves the instance's loopback. Re-running with
  `--force` (or `clodexctl upgrade node <ctx>`) is the update path (the
  installer, `useradd`, and linger steps are all idempotent).
- **The installer is byte-for-byte the pinned `clodex-deploy.sh`** — the wrapper
  embeds it verbatim (a drift test gates it equal to `peering/clodex-deploy.sh`)
  and runs it under `sudo -iu clodex bash -s`, its full log parked at
  `/home/clodex/clodex-deploy.log` and surfaced as a `::log` marker.
- **Always token-gated.** A fresh `CLODEX_REMOTE_TOKEN` is minted every deploy.
  In this flavor the installer gets no wire-gate input and makes no token itself,
  so the wrapper writes the token *after* it runs, to `~/.config/clodex/tokens/remote-token`
  (mode `0600`), and names that path as `CLODEX_REMOTE_TOKEN_FILE` in a systemd --user drop-in
  (`~/.config/systemd/user/clodex.service.d/remote-token.conf`). A checkout too old to read the
  file gets the token itself in the drop-in, as `CLODEX_REMOTE_TOKEN`. The installer bytes are
  never touched.
- **Token visibility (say it out loud).** That token rides inside the
  `send-command` parameters, so it is visible in the account's **SSM command
  history / CloudTrail** to anyone with `ssm:GetCommandInvocation`. This is an
  acceptable posture **only because the port never leaves loopback** — reaching
  the wire at all requires `ssm:StartSession` on the same account. To rotate the
  token, **re-run the `--ssm` deploy with `--force`** (or `clodexctl upgrade node
  <ctx>`; it mints a new one, rewrites the drop-in and
  restarts the service, then updates the context).
  The local `aws` process is handed those parameters as a file path: a file of
  mode 0600 in a new temporary folder, removed when the send step ends or when
  the CLI is interrupted (SIGINT, SIGTERM, SIGHUP). The token is still in the
  account's SSM command history, and on the instance the install script passes
  it to `curl` as an argument.
- **`--claude-token-file FILE` never rides SSM.** The Claude OAuth token is
  **not ours to rotate** (unlike the wire token), so it must **not** land in
  CloudTrail. It is delivered **after the verify** over the **encrypted wire**
  (the SSM port-forward): a throwaway bash session is spawned over the wire, the
  drop-in is typed in (the token rides a shell **variable assignment**, never a
  process argv), written `0600` to `~/.config/clodex/tokens/claude-token`, which the unit
  drop-in `clodex.service.d/claude-token.conf` names, and the service restarted. The restart drops the wire; the engine comes back with
  `claude` authenticated. The token appears in
  **no** SSM parameter, argv, `-o json`, or trail. Same file format as the ssh
  flavor (raw token or a `CLAUDE_CODE_OAUTH_TOKEN=…` line).
- **The claude/codex CLIs are installed** by the pinned installer (best-effort,
  `~/.local/bin`, on the unit `PATH`) — same as the ssh flavor.
- **Model credentials** belong on the **instance role** (Bedrock) or seeded
  manually on the box — the same guidance as the ssh flavor.
- **ssh-reachable boxes** should prefer plain `deploy node <name> --ssh user@host`; **`--ssm`
  is for instances you reach only through SSM**.

### `deploy node <name> --helm` — a Kubernetes node in one command

Installs the **packaged chart** (`cli/deploy/helm/clodex` — a StatefulSet +
headless Service, no Ingress; the chart itself is the reviewable surface) as
helm release `<name>` and wires everything up: mint → install → context →
verify. `<name>` doubles as the helm release name **and** the ctx name, so it
must be DNS-1123 (lowercase letters/digits/hyphens, max 53 — no dots or
underscores; validated early with a clear message). `--ctx <name>` saves the
context under a different name; `upgrade node <ctx>` passes it, so upgrading a
context whose release has another name updates that context and never one
named after the release.

`undeploy node` (helm and docker) removes only the contexts that point at the
torn-down release (same release, namespace and kube context) or container
(same container and docker host); a same-named context for another node keeps
its token.

```
clodexctl deploy node mynode --helm                                   # current kubectl context, ns "clodex"
clodexctl deploy node mynode --helm --kube-context prod --namespace agents
clodexctl deploy node mynode --helm --claude-token-file ./token       # authenticate claude in the pod
clodexctl deploy node mynode --helm --set persistence.enabled=false --dry-run
```

- **The sequence.** Preflight (`helm`/`kubectl` resolve; the kube context is
  resolved and **echoed** — deploying to the wrong cluster silently is the
  scary failure; namespace created if absent) → wire token: **minted** fresh,
  or — when the release already exists (`helm status` ok) — **reused** from
  the release's `<name>-secrets` Secret, so a redeploy/upgrade never rotates
  the token under a live ctx entry → `helm upgrade --install <name> <chart>
  --set-file secrets.wireToken=<tempfile> --wait --timeout 5m` → save a typed
  `{kubectl: {target: svc/<name>, namespace, context}, token}` context →
  laptop-side hello **through the real `kubectl port-forward` transport** with
  the Bearer token (proves port-forward + token end-to-end; `--wait` had only
  proven the pod-internal readiness probe).
- **Token discipline.** Token **values never enter argv, logs, or errors** —
  only file **paths** do (`--set-file` reads client-side). The tempfiles are
  `0600` and removed in a `finally`. `--claude-token-file` takes the same file
  formats as the other flavors (raw token or a `CLAUDE_CODE_OAUTH_TOKEN=…`
  line) and rides `--set-file secrets.oauthToken=…` into the chart-managed
  Secret. Note helm also keeps release values in its own release Secret in the
  namespace (same RBAC); if that's unacceptable use the chart's
  operator-managed `secrets.existingSecret` mode via the manual recipe.
- **helm/kubectl are the operator's tools** — spawned argv-direct (the same
  `execFn` seam as `aws`), never a shell, zero k8s SDKs. A missing binary gets
  the "is helm installed?" hint.
- **Failure honesty.** A helm failure mid-`--wait` **leaves the release
  installed** in a partial state — the error says so and tells you to fix the
  cause and re-run (**the same command upgrades in place**; no auto-rollback).
  A verify failure after a green helm still keeps the saved context and points
  you at `clodexctl describe node <name> --test --verbose`.
- **Field conflicts (`Apply failed with N conflicts`) get their own error**,
  because for them "re-run" is the one hint that cannot work. It means someone
  changed a field **out of band** (`kubectl edit`/`patch`) and thereby
  permanently claimed it, and a release that applies **server-side** may not
  change a field it does not own. The error names the owning **manager** and
  the **field**, and gives you the `managedFields` command to see every owner.
  Two ways out: revert the out-of-band change (hands the field back), or re-run
  with **`--force-conflicts`** to take ownership of it. That flag is **opt-in
  by design** — forcing takes *every* conflicting field, including from
  controllers that legitimately own theirs (an HPA on `replicas`, a sidecar
  injector), so you read who you are overriding first. Whether a release
  applies server-side at all is **per release**, inherited from the helm that
  installed it (`helm get metadata <name> -n <ns>`): a release first installed
  by helm 3 applies client-side and silently overwrites the hand-edit instead.
- **Local/docker-desktop shape today.** EKS identity (IRSA service accounts)
  rides the chart's `serviceAccount` values — pass them with `--set`/`--values`
  or use the manual install in `docs/recipes/kubernetes.md`. More nodes = more
  **releases** (one release, one pod, one PVC — agents are stateful PTYs, not
  replicas).
- **Re-runs carry your values forward.** Prior `--set` / `--values` / `--port`
  choices are read back off the release (`helm get values` — the values *you*
  supplied, not the computed set) and re-applied, so an explicit pin
  **survives**: `--set image.tag=4.5.0` stays 4.5.0 even after the chart
  default moves on. Precedence is **chart defaults < carried-forward < this
  run's flags**, and the carried keys are named in the output. Tokens ride
  their own path: the wire token is re-read from the release Secret, the claude
  oauth token is carried forward when `--claude-token-file` is absent (pass it
  again to rotate, which restarts the pod), and `secrets.*` is never re-applied from values.
  Deliberately **not** `--reuse-values` — that reuses prior values *and*
  ignores new chart defaults, which would freeze the chart's own image tag
  (helm ships `--reset-then-reuse-values` because of exactly that, but it needs
  helm 3.14+ and we don't control your helm). A prior-values read that fails is
  a **hard error**, not a quiet fall-back to reverting your overrides.
- Collision on the ctx name is **kept** unless `--force`; `--no-ctx` opts out.
  `--dry-run` prints the cluster/namespace/release/chart, the exact helm argv
  (placeholder token paths), and the ctx entry to be written.

## Exit codes (contract)

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | server error (5xx, or an `ok:false` the server chose) |
| 2 | usage error — unknown verb, bad/missing args or flags |
| 3 | connect failure — couldn't reach the wire (DNS / refused / dead tunnel) |
| 4 | auth — 401/403 (missing/wrong token, or not the control holder); also `owner enrollment required`: after `installed` from an ssh deploy or `upgrade` (see `--wire-gate`), and through the admin exec command after `release installed` or `release upgraded` from a helm `deploy` or `upgrade`, `stack deployed` from a fargate `upgrade`, or `nothing was changed` from a helm or fargate `upgrade` |
| 5 | not found — 404 (unknown session/route) |

An empty or blank value for `--ctx`, `--namespace`, `--kube-context`, `--chart`, `--src`, `--region`, `--profile`, `--cluster`, `--host`, `--env-file`, `--claude-token-file`, `--token-file`, `--subnets`, `--security-group`, `--assign-public-ip` or `--target` is a usage error, raised before the command runs.
