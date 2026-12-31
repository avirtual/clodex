# How to: run, build and drive Clodex

Task-oriented recipes for the command line and the app. The README pitches the product and
`docs/recipes/` goes deep on one platform each; this page answers "I have the
repo or the DMG — how do I do X?" Replace ALL-CAPS placeholders; every command
here is one the source actually runs.

## Run the desktop app

**From a release DMG.** The builds are ad-hoc signed and NOT notarized, so
Gatekeeper refuses a double-click the first time. Right-click the app in
`/Applications` and choose **Open**, or clear the quarantine attribute:

```sh
xattr -cr /Applications/Clodex.app
```

**To a newer version.** Choose **Clodex** ▸ **Check for Updates…**; Clodex also
looks on its own, at launch and every 6 hours. When there is one, `Update available: v<version>`
shows at the foot of the sidebar: click it to open the release page. Clodex does
not install it: download the DMG, choose **Quit Clodex**, drag the new app over the
old one in Applications, and open it as above. Your sessions come back.

**From source.** The desktop app is macOS (Apple Silicon or Intel); the
headless engine and `clodexctl` also run on Linux. `clodexctl` needs Node 20+,
its declared floor (`cli/package.json` engines). The headless engine needs Node
22.13+, the first 22.x that loads `node:sqlite` without a flag: on an older
one it starts without the folder ownership lock and the message store. The
desktop app builds with Node 22.12+, the floor Electron and `@electron/rebuild`
declare. `electron-rebuild` is not optional.

```sh
git clone https://github.com/avirtual/clodex && cd clodex && npm run setup && npm start
```

`npm run setup` checks the prerequisites, installs, rebuilds node-pty and
verifies it can spawn a shell under Electron; `npm start` and `npm run dev` run its
`--check` half first and stop with one sentence when something is missing.
`bash scripts/setup.sh --check` runs only the checks and the load probe,
installing nothing; its exit code is the answer. After a `git pull` that bumps
Electron, rerun `npm run setup` — it notices the new version and rebuilds.

By hand:

```sh
npm install            # postinstall renames dev Electron.app to Clodex
npx electron-rebuild   # rebuild node-pty against Electron's ABI
npm start              # dev mode
```

`npm run dev` is the same thing with `CLODEX_DEV=1`.

Clodex refuses to start with `--inspect` and ignores `SIGUSR1`. To debug the main
process yourself, run `CLODEX_ALLOW_INSPECTOR=1 npm start -- --inspect`.

### Desktop shortcuts

| Shortcut | Action |
|---|---|
| `⌘T` | New session |
| `⌘⇧N` | New workspace window |
| `⌘⇧/` | Clodex Help |
| `⌘,` | Preferences |
| `⌘W` | Archive active session / close dialog / hide peer tab |
| `⌘1` … `⌘9` | Switch session by index |
| `⌘⇧]` / `⌘⇧[` | Next / previous session |
| `⌘F` | Find in terminal |
| `⌘⇧B` | IPC traffic log |
| `⌘B` | Fold / unfold the sidebar |
| `⌘⇧T` | Screen |
| `⌘⇧A` | New agent type |
| `⌘⇧S` | New skill |

In the browser GUI these chords ride Alt: `⌥T`, `⌥W`, `⌥1` … `⌥9`, `⌥⇧F` (Find in the terminal), `⌥⇧]` / `⌥⇧[`, `⌥⇧/` for Help, `⌥⇧N` (New Workspace), `⌥,` (Preferences), `⌥⇧B` (IPC traffic log), `⌥⇧T` (Screen), `⌥⇧A` (New agent type) and `⌥⇧S` (New skill). The page has no chord for folding the sidebar: `⌥B` stays the shell's word-back key. A browser may keep a chord for itself, and then the page never sees it. On a Mac, Option with a digit that types a character such as `[` or `{` sends the character to the terminal instead. On a Mac, an Option+Shift chord that types a letter of your language (`Ą`, `Ă`, `Ś`, `Ș`, `Ş`, `Ń`, `Ț` or `Ţ`) types the letter and runs nothing.

**Voice**

**Requires the CLI's default renderer.** Clodex reads the recording indicator off the terminal screen, so `/tui fullscreen` (or `CLAUDE_CODE_NO_FLICKER=1`) breaks it: that renderer moves the whole Claude TUI onto the alternate screen buffer, which Clodex will not scrape — a full-screen program's cursor row is not a composer. The setting is sticky across restarts, so the effect is permanent until you change it back with `/tui`, and it is quiet: the tap script writes nothing and reports nothing, while the voice actions that never read the screen (seat select, mode off/tap, speech on/off) keep working normally. The popover is the place to check — it reads **Cannot read the screen**, and its tooltip names the cause.

The controls disable themselves on a node whose CLI cannot record (no SoX, or on Linux no capture device), and the popover names the reason.

**Hear replies from a node's web page:** **Preferences…** ▸ **Voice input** ▸ tick **Speak replies on this device** ▸ **Save**. The final reply of the session you are looking at is spoken by your browser, with a voice that runs on your device, while the page is in front. One browser at a time speaks; ticking it on another device moves speech there.

## Build the DMG

When you want an installable artifact from your own tree — an Intel build, a
patched build, or a bisect:

```sh
npm run dist:mac                      # electron-builder --mac --arm64 → dist/
npx electron-builder --mac dmg --x64  # an Intel build → dist/
```

Releases on the repo are cut by the maintainer's `scripts/release.sh` (the
`npm run release` script), which tags, builds and publishes; before tagging it
mounts the built DMG and runs `scripts/dmg-pty-probe.sh`, which spawns a shell
through the packaged node-pty under the bundle's own Electron. After publishing it
launches a detached cloud review of the release range (`scripts/cloud-review.sh`),
which leaves one GitHub issue: open with its findings, or a closed CLEAN issue
when it has none. Before a release, `scripts/pre-release-review.sh` pushes master HEAD
to the `staging` branch on origin and runs the same cloud reviewer on `<lastTag>..staging`
against the `## Unreleased` notes; its issue is titled `Pre-release review staging-<sha>: …`.
Fix what it finds, re-run until CLEAN, then release; a CLEAN pre-release review leaves
`~/.clodex/logs/prerelease-clean-<sha>` for the reviewed commit, and
`CLODEX_RELEASE_NO_REVIEW=1 scripts/release.sh …` skips the post-release review only while HEAD is that commit (set it on the one release command, not exported; the pre-release script ignores it). It also covers a resumed release (the bump commit's parent is the reviewed one) and refuses a notes-file argument, since those notes were never reviewed. That is not a user step: to run Clodex from source you want
`npm start`, and to ship it to a server you want a headless node.

## Run a headless node locally

The engine runs under plain Node with no Electron, no Xvfb and no GUI
libraries — this is what a Linux server runs. The entry point is
`headless-main.js`, launched directly; there is no npm script for it, and it
takes one of four options, `--background`, `--status`, `--stop` or `--startable`
(below); any
other `--option`, or two of these together, is refused with exit code 2.
Everything else is environment:

```sh
export CLODEX_HOME=~/clodex-a          # registry root (default ~/.clodex)
export CLODEX_DATA_DIR=~/clodex-a/data # persistence dir (sessions.json + stores)
export CLODEX_LABEL=box-a              # the name peers see
export CLODEX_WEB_PORT=8080            # unset ⇒ no browser GUI at all
export CLODEX_WEB_HOST=127.0.0.1       # unset ⇒ all interfaces; without CLODEX_WEB_TOKEN the host refuses to serve unless CLODEX_WEB_INSECURE=1
export CLODEX_WEB_TRUSTED_TRANSPORT=1  # only for a node in a container behind an ssh tunnel: accept API keys over the tunnelled (non-loopback) connection
export CLODEX_REMOTE_ENABLE=1          # bring the peer wire up
export CLODEX_REMOTE_PORT=7900         # wire port (default 7900)
export CLODEX_REMOTE_TOKEN=$(openssl rand -hex 16)
node headless-main.js
```

The node is up when it logs `startup complete — …`, a line that names the ports it listens on; `startup incomplete — …` says what is missing and why.

Its web page is at `http://127.0.0.1:<port>/`, where `<port>` is
`CLODEX_WEB_PORT`. With `CLODEX_WEB_TOKEN` set, add the token:
`http://<host>:<port>/?token=<token>`. The example above listens only on the node
itself, so from another machine run `ssh -L <port>:127.0.0.1:<port> <host>` and open
the `127.0.0.1` address there.
Listening only on the node is not a login: see
[Who can reach the web page](#who-can-reach-the-web-page).

On that page the bottom panel's shells belong to the workspace: they keep running after its last page closes, a page that opens the workspace again shows the same shells, and deleting the workspace ends them.

Its phone page, a simple chat view, is on the wire port:
`http://127.0.0.1:<port>/?token=<token>`, where `<port>` is `CLODEX_REMOTE_PORT` and
`<token>` is the value you gave `CLODEX_REMOTE_TOKEN` (run `echo $CLODEX_REMOTE_TOKEN` in
the shell where you set it, before you start the node, to see it). The first visit signs that
browser in; later ones do not need the token. Its session list shows agent sessions, not shell sessions.

- On the desktop app: **Preferences…** ▸ **Phone access** ▸ tick **Enable phone access** ▸ **Save**. Open it again to read the address, `Serving on http://127.0.0.1:<port>`.
- The desktop token is one you make up: type it in the same section ▸ **Save Token**. Keep a copy, it is never shown again.
- Both listen only on their own machine. To reach one from a phone, put both on a tailnet, run `tailscale serve <port>` there and open `https://<host>/?token=<token>`. Without a token, only a `127.0.0.1` or `localhost` address is answered.

To start it detached from the terminal, with the same environment:

```sh
node headless-main.js --background
```

The command waits until the node reports its startup complete, then prints the
pid, the data folder and what the node listens on, and exits 0. If the node does
not get there (a port in use, a web page that would answer only 503, another
Clodex on the same folders) the command says why, exits non-zero and stops the
node it started. A restore that takes more than 15 seconds is not waited for:
the command says `restore still running`. The start is also refused, with nothing
started, when the data folder's path is too long for the node's control socket
(103 bytes in all on macOS, 107 on Linux).
Its log is `clodex.log` in `CLODEX_HOME`; output that is not log lines goes to
`clodex-background.out` beside it.

To ask whether it runs, and to stop it, with the same `CLODEX_HOME` and
`CLODEX_DATA_DIR`:

```sh
node headless-main.js --status
node headless-main.js --stop
```

`--status` prints the pid, version, start time and uptime, data folder, what the
node listens on and its session count, and exits 0; it exits 1 when there is no
answer to print. `--stop` asks the node to shut down and waits up to 30 seconds:

- exit 0: this node has ended;
- exit 1: nothing was stopped, or its end could not be confirmed, with the reason;
- exit 3: `still stopping`, with the pid: the node took the request and has not
  ended yet.

Both reach the node through a socket in its data folder that only your user can
open, and only a node started with `--background` has one: a foreground node is
stopped from its own terminal or service. Neither command sends a signal.
`kill -TERM <pid>` stops a background node the same way.

`stale` means that the folder still holds the record of a node that ended without
its own shutdown (a crash, a power-off, `kill -9`). Nothing is changed; the next
start on that folder removes the record.

`node headless-main.js --startable` lists the sessions a start would bring up and
starts nothing. When `sessions.json` is missing after damage and a start would
restore it from the backup, the listing shows the backup's sessions and says so.

A background node has no supervisor: nothing starts it again after a crash or a
reboot, and it refuses a restart request even when `CLODEX_SUPERVISED` was set
where you started it. A machine policy that ends every process of a login
session at logout (systemd-logind's `KillUserProcesses=yes`) still ends it; use
a service there.

On the node itself (with the same `CLODEX_DATA_DIR` exported) `clodexctl`
needs no context: with none selected it talks to this engine on `127.0.0.1`
at the `remotePort` its `ui-settings.json` records (default 7900).

**Your Electron dev checkout.** node-pty is built on N-API, so the binary that
`electron-rebuild` made there also loads under plain Node. Measured on macOS
arm64 with Node 25.8.1 and Electron 43.0.0: `node headless-main.js --background`
in such a checkout started, answered on its web port and stopped with `--stop`.
Linux and other versions were not measured. Two hosts cannot share a data folder
or a Clodex home, so beside a running desktop app give the node its own
`CLODEX_DATA_DIR` and `CLODEX_HOME` (see
[One host per folder](recipes/two-instances.md#one-host-per-folder)). Never run
`npm rebuild` in a tree the desktop app uses; for that use a separate clone with
the installer's own recipe — `npm ci --omit=dev` for the runtime deps, then
`npm_config_build_from_source=true npm rebuild node-pty` to build it from source
for Node (node-pty ships Linux prebuilds, which a plain rebuild keeps) — and
never `npx electron-rebuild` on the headless clone.

The full environment table, including `CLODEX_WEB_TOKEN`,
`CLODEX_WORKSPACES`, `CLODEX_REMOTE_HOST` and `CLODEX_WIRESCOPE_PORT`, is in
[`docs/recipes/two-instances.md`](recipes/two-instances.md).

As a service, the shape the installer writes is
`ExecStart=/usr/bin/env node headless-main.js` with `CLODEX_SUPERVISED=1`
(see [`peering/clodex.service`](../peering/clodex.service)); `clodexctl deploy`
installs it for you.

## Who can reach the web page

Binding the page to loopback is not a login. With no web token set, every process
on that machine that can open the port is treated as the node's owner, whatever
account it runs under, and gets a terminal into every seat. Processes that run as
the node's own user are trusted in every setup.

By install type, with nothing added to what the install sets:

| Install | Where the page listens | Web token set by default | Who can reach it |
|---|---|---|---|
| Linux host, first installed with `clodexctl deploy node <name> --ssh`, or moved with `--web-page socket` | a socket file, `clodex-web/web.sock` in the node user's runtime folder (`/run/user/<uid>`); no port | no | processes that run as the node's own user or as root, and whoever can log in to the host over ssh as that user. Another account on the host cannot open it |
| Linux host, every other install: the SSM flavor, a first install from the desktop app, an ssh install that has not been moved, or `--web-page port` | `127.0.0.1` on the host, on the wire port plus one (7901 by default) | no | every process on the host, under any account, and whoever can forward a port to the host over ssh or SSM |
| Deploy script on a Mac | nowhere: the script sets no `CLODEX_WEB_PORT`, so there is no web page | no | nobody. If you set `CLODEX_WEB_PORT` yourself, `CLODEX_WEB_HOST=127.0.0.1` with no token opens it to every process on the Mac |
| `clodexctl` Docker flavor | all interfaces inside the container, port 8080; the port is not published | no | nobody: with no token the page answers 503 to everything but its health check |
| Helm | `127.0.0.1` inside the pod, port 8080 | no | every process in the pod, and whoever the cluster lets port-forward to the pod |
| Fargate | `127.0.0.1` inside the task, port 8080 | no | every process in the task, and whoever AWS lets open an SSM or ECS Exec session into the task |
| Stock compose file in `docker/web/` | all interfaces inside the container; published on the host at `127.0.0.1:7810` | no (`CLODEX_WEB_INSECURE=1` serves the page without one) | every process on the host, under any account, and other containers on the same Docker network |

To require a token, give the node `CLODEX_WEB_TOKEN=<token>`, or
`CLODEX_WEB_TOKEN_FILE` naming a file that holds it, mode `0600` (the node does
not start when it cannot use that file). The compose file passes
`CLODEX_WEB_TOKEN` through from the environment you run it in. The Docker flavor
takes it from the `--env-file`; its port stays unpublished. On Helm, add
`CLODEX_WEB_TOKEN` to the chart's `extraEnv`, from a Secret with `valueFrom` if
you do not want it in the values. The Fargate template has no setting
for it. On a Linux host, put `CLODEX_WEB_TOKEN_FILE` in a systemd drop-in of your
own under `clodex.service.d`, not in `web.conf`, which every deploy overwrites,
then run `systemctl --user daemon-reload` and restart the service.

What a token costs in use today:

- it is a `?token=<token>` part of the page address, on every visit;
- it is kept in no cookie and has no expiry;
- `clodexctl web` opens the address without the token: add `&token=<token>` by
  hand;
- the desktop app's control for opening a peer node's page does not open a
  token-gated node: it shows the address for you to complete by hand.

## Run a node in Docker

The published image is self-configuring: `ghcr.io/avirtual/clodex:latest` boots
`headless-main.js` with the peer wire on 7900, the web GUI on 8080 and the data
dir at `/data`. A plain `docker run` — the shape `clodexctl` itself generates:

```sh
docker run -d --init --name clodexctl-edge --hostname edge \
  --restart unless-stopped \
  -p 127.0.0.1:7900:7900 \
  -v clodexctl-edge-data:/data \
  -v clodexctl-edge-dot-clodex:/home/clodex/.clodex \
  -v clodexctl-edge-dot-claude:/home/clodex/.claude \
  -v clodexctl-edge-work:/home/clodex/work \
  -v clodexctl-edge-dot-codex:/home/clodex/.codex \
  -v clodexctl-edge-dot-config:/home/clodex/.config \
  -v clodexctl-edge-local-share:/home/clodex/.local/share \
  --env-file ./auth.env \
  ghcr.io/avirtual/clodex:latest
```

The wire port binds loopback only; reach it over a tunnel. Secrets
(`CLODEX_REMOTE_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`) go in the env-file, never on
the command line. `--init` matters: the image has no init of its own, and
without one `headless-main.js` runs as PID 1, which does not reap, so every
finished background process stays a zombie for the life of the container. A
container started before you added it keeps running without one until it is
removed and run again (`clodexctl upgrade` refuses docker nodes; use
`undeploy node <name> --keep-data`, then `deploy node <name> --docker`, giving
the env-file again, because the tokens volume does not survive undeploy). The
one-command form does all of the above and saves a
context; it mints no token — the wire token is whatever your env-file sets:

```sh
clodexctl deploy node edge --docker --env-file ./auth.env [--tag TAG] [--volume V]
clodexctl deploy node edge --docker --env-file ./auth.env --host ssh://user@box   # run it on a remote daemon
```

**What outlives the container.** A container made by `clodexctl deploy node --docker`
keeps the seven folders above on named volumes: the settings folder, teams, boards,
messages, memory, logins and checkouts. A hand-written `docker run` keeps what it
mounts, and the rest goes with the container. `undeploy node <name>` deletes the
volumes with the node; `--keep-data` keeps them, and the next deploy under the same
name mounts them again. Give the env-file again on that deploy: the tokens volume goes with the node. A container deployed by an older clodexctl has only `/data`
on a volume: `undeploy` names the folders that exist only inside it and prints the
commands to copy them out and to put them back after the next deploy. With
`--keep-data` it stops there unless you also give `--drop-unmounted`, which goes on
and loses those folders.

**Where seats' task files go.** The published image sets `CLODEX_IN_SANDBOX=1`, so
they stay in the data folder's `projects` folder. In the image the data folder is
`/home/clodex/.clodex`, not `/data`: `docker/web/compose.yaml` keeps it on the
`clodex-dot` volume, `clodexctl` on `clodexctl-<name>-dot-clodex`. A container from
another image that does not set the variable is a plain host: the work folder is made
beside the data folder, and when that place is not on a volume the seats' task files go
with the container. Either set `CLODEX_IN_SANDBOX=1` as the published image does, with
the data folder on a volume, or point `CLODEX_WORK_ROOT` at a path on a volume that is
outside the data folder and outside the settings folder (`CLODEX_DATA_DIR`, `/data` in
the published image). It must exist, and protected paths and another Clodex's folders
are refused too. The start log line `seat work folder layout:` names the layout in use.

## Deploy to a server, Kubernetes or Fargate

**A VM you can ssh to.** Drives the idempotent installer over ssh — git clone,
prod-only `npm ci`, the headless engine as a systemd `--user` service on
127.0.0.1:7900 — then verifies the wire and saves a context. Re-running is the
update path.

The installer decides the recipe from the target's platform. A Linux node runs
the headless engine: `npm ci --omit=dev --ignore-scripts`, then
`npm_config_build_from_source=true npm rebuild node-pty`. A macOS target is a desktop checkout started with
`npm start`, so it installs with dev dependencies, which fetches the Electron
binary (`npm ci`), then runs `npx electron-rebuild`. If the rebuild fails (a
Command Line Tools-only Mac can lack the C++ headers), it deletes the partial
`node_modules/node-pty/build` and keeps node-pty's prebuilt addon when
`scripts/setup.sh --check` shows it can spawn a shell under Electron. It fails
only if that check fails too. It installs no service on macOS and does not start
the app.

A systemd node is a plain host: seats' task files go in the work folder beside its
data folder (see [teams.md](teams.md), "Where a seat's task files are").

```sh
clodexctl deploy node ec2box --ssh ubuntu@ec2-host --claude-token-file ./token
```

**A VM with no ssh (AWS SSM).** The same OS-flavor install over SSM
RunCommand — nothing open inbound.

```sh
clodexctl deploy node ec2ssm --ssm i-INSTANCE --region us-west-2 --profile prod
```

Depth for both: [`docs/recipes/aws-ec2.md`](recipes/aws-ec2.md).

**Kubernetes.** `helm upgrade --install` of the packaged chart
(`cli/deploy/helm/clodex`), verified through a real `kubectl port-forward`. For a
custom image, set a variable such as `CLODEX_WORK_ROOT` in the chart's `extraEnv`.

```sh
clodexctl deploy node mynode --helm --namespace clodex --claude-token-file ./token
```

Depth, and the manual manifest path: [`docs/recipes/kubernetes.md`](recipes/kubernetes.md).

**AWS Fargate.** `aws cloudformation deploy` of the packaged
`cli/deploy/clodex-fargate.yaml` — cluster, roles, wire-token secret, task
definition and an optional Service, as one Delete-clean stack.

```sh
clodexctl deploy node clodex-node --fargate \
  --subnets subnet-a,subnet-b --security-group sg-x --token-file ./token
```

Depth: [`docs/recipes/aws-fargate.md`](recipes/aws-fargate.md).

**Tear down and upgrade.** Teardown is destructive and confirms by default;
both verbs route on how the context was deployed (the `deploy.flavor` the deploy
stamped). A docker node is deliberately NOT upgradable — the recreate needs run
arguments a context does not store — so it refuses and points at the two-step
`undeploy node <name> --keep-data` then redeploy path; give the env-file again
there, because the tokens volume does not survive undeploy. Undeploy removes only
the contexts that point at the torn-down release, container or stack; a
same-named context for another node keeps its token.

```sh
clodexctl undeploy node mynode [--keep-data [--drop-unmounted]] [--keep-ctx] [--force]
clodexctl upgrade node mynode [--tag TAG] [--dry-run]
```

## clodexctl, every day

`clodexctl` is a dependency-free Node client for the same wire the GUI peers
speak. Nothing to build — running it from a checkout is a first-class path:

```sh
node cli/bin/clodexctl.js get sessions
npm i -g --prefix ~/.local ./cli     # bin → ~/.local/bin/clodexctl
npm i -g ./cli                       # if your global prefix is writable
```

**Contexts.** A deploy saves one (`~/.clodex/cli/contexts.json`, 0600) and
makes it current if there was none. Contexts are the kubeconfig: which node,
and how to reach it.

```sh
clodexctl get nodes --current   # the current node NAME (exit 5 when none)
clodexctl use node mynode
clodexctl describe node --test --verbose  # open the transport, GET hello
```

**The fleet.**

```sh
clodexctl get sessions
clodexctl get sessions -n main -o wide
clodexctl describe session bob
```

**Sessions.**

```sh
clodexctl create session worker --cwd /srv/work --type claude
clodexctl exec worker "summarize docs/architecture.md"
clodexctl dm worker "status?"                 # fire-and-forget; exec waits for the reply
clodexctl logs worker --tail 20
clodexctl logs worker -f                      # follow, kubectl-style
clodexctl logs worker --since 30m             # only turns newer than a duration (or an ISO instant)
clodexctl logs worker --timestamps            # prefix each turn with its wall-clock time
clodexctl logs node --tail 200                # the NODE's own engine log — no shell on the box needed
clodexctl attach worker                       # a LIVE terminal (needs a real TTY)
clodexctl delete session worker --force
```

**The node itself.**

```sh
clodexctl restart node --force                # relaunches the engine; every session respawns
clodexctl port-forward 8080:7900              # foreground tunnel, Ctrl-C to stop
clodexctl web                                 # tunnel the web GUI and pop a browser
clodexctl api-resources                       # what this node can serve
```

**Machine output.** `-o json` is the raw wire payload, `-o yaml` the same
payload as YAML, `-o wide` extra columns, `-o name` one `<singular>/<id>` per
line:

```sh
clodexctl get sessions -o name | cut -d/ -f2 | xargs -n1 clodexctl logs
```

Per-verb detail, flags and gotchas: `clodexctl help <verb>`.

## Everyday jobs

### Choose a Codex seat's model

1. **+** (New Session) ▸ **Type** ▸ **codex**.
2. Open **Advanced** ▸ **Model** and type a model id. Codex has no short names; empty means the CLI's default. Then **Create**.
3. Later: select the seat, then **⚙ session ▾** ▸ **⚙ Edit Settings…** ▸ **Model** ▸ tick **Restart session now** ▸ **Save**.

### Send a message, and read what seats said to each other

1. To a seat: click it in the sidebar, type in the message box under the conversation and press Enter. In the **Screen** view, type in the terminal.
2. From one seat to another: ask the first seat in plain words, for example `tell <seat> the build is green`. It sends the message itself.
3. To read them: **☷ Messages** at the foot of the sidebar, or **File** ▸ **Messages…**. It opens on the last 7 days; narrow it with **Search words** and **Participant**, and click a row for the full text.
4. Other traffic between Clodex and the seats: **View** ▸ **Show IPC Traffic…**.

### See what a seat has cost and how full its context is

1. Select the seat and read the bar at the bottom: `🧠` is the context (tokens used, window size, percent; a Codex seat can show a count of messages instead) and `~$` is the estimated cost.
2. Where a figure can be clicked, a click opens its breakdown. A Claude seat's row in the sidebar shows the percent too.
3. For the totals, point at the seat's row and click **i** (Session info): `this run`, `this conversation` and `this agent, all time`.
4. A new seat shows nothing until it has had a turn or two.

### Rename a seat

1. Right-click the seat ▸ **Rename…**, or double-click its name.
2. Type the new name (letters, digits, `.`, `_`, `-`) and press Enter; Esc cancels.
3. The seat restarts under the new name and keeps its conversation. A seat with an open ticket is refused: close or reassign the ticket first. A seat made for one ticket cannot be renamed.

### File a ticket

1. With a team: select the lead seat and ask it, for example `file a ticket to fix the login page and start it`. The lead writes the ticket and starts a seat on it.
2. By hand: **▤ Tickets** at the foot of the sidebar ▸ pick the project ▸ **+ New ticket**.
3. Type the spec; its first line becomes the title. Leave `unassigned (backlog)`, or choose a running seat under **Assign to**, then press **Open ticket**. On a team's project, a ticket with a seat chosen also needs a line that names its folder, `tasks/<name>`; without it nothing is filed.
4. A ticket filed by hand goes to that seat as it is. It gets no branch of its own; for that, ask the lead.

### See what a merge is waiting for

1. **▤ Tickets** at the foot of the sidebar ▸ pick the project ▸ **Board**. A ticket that is done but not merged is under `Recently closed`.
2. Its row says what it waits on, and in brackets for how long: `accepted: waiting on <ticket>'s merge`, `accepted: waiting for the suite lock` or `accepted: testing its merge`. `accepted: runner unreachable, retry 3 of 6` means that the merge test waits for its runner and asks it again. These go on by themselves.
3. `stopped: needs the lead` and `merge not verified` do not: ask the lead seat to look at the ticket. Nor does `accepted: waiting on <ticket>'s unverified merge`: ask the lead about the ticket it names.
4. **Feed** lists what has happened so far, newest first.

### Add a second account and put a seat on it

1. **Preferences…** ▸ **Accounts**: type a **label**, choose the plan and press **Add**. Leave the config dir empty and Clodex makes one.
2. For a subscription, press **Log in** on the new row: a shell opens with `claude /login` running; finish there.
3. For an API key, choose the plan **api** and paste the key in the field that appears before you press **Add**, or press **Set key…** on the row later.
4. A new seat: **+** (New Session) ▸ **Advanced** ▸ **Environment variables** ▸ **Account**.
5. A seat you have: right-click ▸ **Edit Session…** ▸ **Environment variables** ▸ **Account** ▸ tick **Restart session now** ▸ **Save**.
6. Many at once: in **Accounts**, choose a model in **Move seats on model**, then press **Move** on the account's row and confirm. Every running Claude seat on that model restarts on that account.

### Send a message to a seat on another machine

1. Click the machine's name in the sidebar to unfold its seats, then click the seat. Its terminal opens, `read-only`.
2. Press **Take control**, type the message and press Enter. Press **Release control** when you are done.
3. From one of your own seats: ask it to message `<seat>@<peer>`, the name the row shows.

### Limit what a peer sees of this machine

1. Point at the peer's name in the sidebar and click **ⓘ** (Peer identity & version), then untick **Share my agents with this peer**. It applies at once.
2. While the peer is offline: **Window** ▸ **Manage Peered Clodexes…** ▸ the peer; the same tick is there.
3. Unticked, that peer's agents no longer see yours in their list. It hides, it does not block: an agent there that has already exchanged messages with one of yours can still message it.
4. Seats made for one ticket or one review are never shared.

### Pause a sandbox

1. **Window** ▸ **Manage Clodex Sandboxes…** ▸ **Stop** on the sandbox's row.
2. Its seats stop with it. Their sessions, tickets and login stay on disk; **Start** on the same row brings the sandbox back.
3. **Pause … (only disconnects)** in the right-click menu of the sandbox's name in the sidebar is something else: it only disconnects Clodex from the sandbox, which runs on.

### Install a plugin and find its settings

1. **Plugins** menu ▸ **Manage Plugins…** ▸ **Browse the Clodex library…** ▸ **Install** on the plugin's row (desktop only).
2. From another repo: **Install from GitHub…** ▸ paste its URL ▸ **Resolve** ▸ **Install**. From a folder on this machine: **Register Plugin…**.
3. A plugin from the library or GitHub arrives turned off: tick it in the list above.
4. A seat uses it only once it is ticked there too: select the seat, then **⚙ session ▾** ▸ **🔌 Plugins…** ▸ tick it ▸ **Apply**.
5. Its settings: **Settings** on its row in **Manage Plugins…**. A plugin with nothing to set has no such button.

### Answer a seat that is waiting for you

1. **✉ Requests** at the foot of the sidebar, with the number open, or **Library** ▸ **Requests…**.
2. Under `Permission dialogs`, click a row to go to the seat, and answer the dialog there.
3. Under `Shouts` are notes from agents: **Reply** ▸ **Send**, or **Done** to resolve one without a reply. A question also has **Handled**.

### Delete a team

1. **Teams** menu ▸ **Delete Team…** ▸ the team (desktop and web page).
2. Read the dialog `Delete team "<name>"?`: it names the folder being removed, the project that stays and any saved seats.
3. Press **Delete**, or **Cancel** to keep the team.
4. An ordinary team, deleted: the team's manifest, prompts and templates. Saved seats on the team become plain sessions.
5. An ordinary team, kept: the project, ticket history, task artifacts and every seat's session record.
6. A sandboxed team: the box goes with everything in it (its seats, their session records, messages and the ticket history) and its peer entry; only the project stays. A team moved into a box later keeps its history on this machine; the dialog says which case applies.
7. A team with live seats or tickets in flight on this machine is refused (`Team "<name>" is in use`): retire the seats, accept or cancel the tickets, then delete.
8. A manifest that does not load: seats and tickets are not checked, and the dialog says what goes.

### The Assistant (desktop only)

1. Click **Assistant** above the session list, then **Enable**. The first time, it starts with **Acting** on **Dry**.
2. Choose who pays: **Settings** ▸ **Backend** ▸ **API account** or **Claude plan** (scheduled checks are off on the plan).
3. Add a member: **Members** tab ▸ type a **new member id** ▸ **Add member**.
4. Give it a team: in that member's block, pick the team ▸ **Add team**.
5. Turn it off: **Settings** ▸ **Turn off the Assistant** ▸ **Turn off**. Conversations and settings are kept.

An assistant seat is something else: it comes from an assistant-class template
such as `clodex-assistant`, can sleep when idle and wakes on a message.

More: [operator-assistant.md](operator-assistant.md).

### Put a seat back on an earlier conversation

1. Select the seat, then **⚙ session ▾** ▸ **🕘 History…** (desktop and web page).
2. Click a conversation and confirm. The seat restarts on it; the current one stays in the list.
3. By session id instead: **+** (New Session) ▸ **Advanced** ▸ **Resume from session ID** (**Find…** helps pick one) ▸ **Create**.
4. To branch and leave the original untouched, also tick **Fork instead of resume**.

### Memories and reminders

1. Turn the plugins on: **Plugins** menu ▸ **Manage Plugins…** ▸ tick **Memory Viewer** and **Reminders** (desktop only; once on, both also show on the web page).
2. Open the Memory Viewer: **◈ Memories** at the foot of the sidebar, then pick the agent.
3. Edit: **✎** ▸ **Save**. Delete: **✕** and confirm (on the web page, only when that page may type into terminals).
4. Pin a directive: **+ directive** ▸ type it, leave **operator-pinned** ticked ▸ **Save**. **📌** pins or unpins an existing memory.
5. Reminders: **⏲ Reminders** at the foot of the sidebar; **All Seats** shows every seat's in this workspace.
6. Add: choose the seat, type when and the text, then **+ reminder**.
7. On a row, **Fire** delivers it now and **Cancel** removes it. Once delivered, a one-time reminder is gone.

## Where next

- [`docs/architecture.md`](architecture.md) — how the engine, the frontends and the wire fit together.
- [`cli/README.md`](../cli/README.md) — the full clodexctl reference, exit codes and transports.
- [`docs/recipes/`](recipes/) — EC2, Fargate, Kubernetes, and two nodes on one box.
