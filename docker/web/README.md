# Clodex in a browser — the containerized web frontend

Run Clodex as a Docker container and drive its GUI from a browser, instead of
the macOS desktop app. Same engine, same multi-agent workflow; the frontend is
a web client served over WebSocket by the headless host inside the container.

> This is the **web frontend** image. It is unrelated to [`../Dockerfile`](../Dockerfile),
> which is the peering arc's SSH/systemd peer test-box. They only share a parent
> directory.

## Quickstart

```sh
npm run docker:build   # build the image
npm run docker:up      # start (detached)
```

(These wrap `docker compose -f docker/web/compose.yaml …`; `docker:down` and
`docker:logs` exist too. Or run compose directly with `up --build`.)

Then open **http://localhost:7810**. You get the full Clodex UI: create
sessions, run Claude/Codex agents, watch their terminals, message between them.

First run has one manual step — log the agent CLIs in (see
[Agent login](#agent-login-the-macos-oauth-gotcha) below).

## Why a container

The point is blast radius. An agent you let run tools can read, write, and
execute — so what it can reach matters. In the container, an agent's world is:

- the container's own filesystem, and
- exactly the host paths you mount in (nothing else).

Everything the agent does happens on a throwaway Linux box you can stop and
delete. Your host — its home directory, its keychain, its other projects — is
not in reach unless you explicitly mount it. Give agents the checkouts they
need under `/home/clodex/work` and nothing more.

One consequence: the agents' world becomes **Linux**. Mac-native workloads stay
on the host — including this repo's own DMG build, which needs macOS codesigning
and can't run in here. Use the container for the agent work; use the host for
the things only the host can do.

## Auth (v1)

The compose file publishes the port on loopback only:

```yaml
ports:
  - "127.0.0.1:7810:8080"
```

Loopback is not a login. With no web token set, every process and account on the
machine that publishes the port, and containers on the same Docker network, can
open the page and get a terminal into every seat. (The host side is 7810; the container side is always
8080, the port the engine listens on internally. To move it, change only the
left-hand side.)

To reach it from anywhere else — another machine on your LAN, a tunnel — you
must set a token first:

```sh
CLODEX_WEB_TOKEN=$(openssl rand -hex 32) \
  docker compose -f docker/web/compose.yaml up --build
```

and widen the publish (e.g. `"0.0.0.0:7810:8080"`). The browser then loads
`http://<host>:7810/?token=<secret>`; the token gates every route and the
WebSocket upgrade. **Never widen the publish without a token.** The engine binds all
interfaces inside the container, so with no token it would refuse to serve (503); the
compose file sets `CLODEX_WEB_INSECURE=1`, which serves the page with no token.
The flag lifts only the token and the loopback-only Host rule: the Host must still be loopback or
an IP literal, so a DNS-rebound hostname is refused, and a LAN hostname (`clodex.lan`) needs
`CLODEX_WEB_TOKEN`. A browser Origin that does not match the Host is refused with or without a
token.

This is auth v1 — a shared secret, no TLS, no per-user login. For anything
serious, front it with a reverse proxy that terminates TLS and adds real
authentication (that layered arc is future work; the token predicate is the
single seam it will replace). The proxy must pass the browser's Host through
(`proxy_set_header Host $http_host;` in nginx; Caddy does by default): a present
Origin is compared to the Host even with a token (`originMismatch` in
auth-token.js), so a proxy that rewrites Host to the upstream address gets 403
on every browser request. Treat the token like a password: anyone who has
it has full control of the agents.

## Where your work lives (read this before `down`)

The container filesystem is a throwaway: `stop`/`restart` keep it, but
`down` (and any rebuild) destroys it. Everything that matters is therefore
on volumes, which survive `down`, rebuilds, and image upgrades:

| Volume | Mount | Holds |
|---|---|---|
| `clodex-data` | `/data` | `sessions.json`, stores, saved exports, the test runner's job store, cache index and ledger (`suite-runner/`) |
| `clodex-dot` | `/home/clodex/.clodex` | agent registry, inter-agent messages, log |
| `claude-auth` | `/home/clodex/.claude` | Claude login (see below) |
| `muse-auth` | `/home/clodex/.config/muse` | Muse login |
| `clodex-work` | `/home/clodex/work` | the agents' workspace |
| `clodex-suite-work` | `/var/lib/clodex-suite` | the test runner's work root: repository mirrors and the dependency cache (`mirrors/`, `deps/`) |

Only `down -v` deletes the volumes — that is the "wipe everything" switch
(sessions, login, and the work volume included).

**Recommended: bind-mount a real host folder as the workspace.** The
`clodex-work` named volume is just the safety net so nothing is lost by
default; a named volume is awkward to reach from the host. Point the
workspace at a host directory instead, in `compose.yaml`:

```yaml
      - ~/clodex-work:/home/clodex/work
```

Now everything agents create or clone lands on your disk — editable,
backed up, and still there when the container is long gone. Put existing
checkouts in that folder to hand them to the agents; it is the only host
path they can touch.

If you switch from the named volume to a bind later, copy anything you
want to keep out of the volume first (`docker compose -f
docker/web/compose.yaml cp clodex:/home/clodex/work ./rescued-work`,
while it's up).

## Agent login (the macOS OAuth gotcha)

**Mounting your Mac's `~/.claude` does NOT log the container in.** On macOS the
Claude OAuth credential lives in the **Keychain**, not in `~/.claude` — so the
directory you'd mount doesn't carry the login. Log in *inside* the container
once:

```sh
docker compose -f docker/web/compose.yaml exec clodex claude
```

Follow the OAuth flow (or use `claude setup-token` for a token-based login).
Because `/home/clodex/.claude` is the `claude-auth` named volume, the login
persists across restarts and rebuilds — you do this once. Codex logs in the
same way (`codex login`).

While you're in there, set the container's git identity so agent commits are
attributed:

```sh
docker compose -f docker/web/compose.yaml exec clodex \
  bash -lc 'git config --global user.name "You" && git config --global user.email "you@example.com"'
```

The image already sets `core.checkStat=minimal` and `core.trustctime=false` in
`/etc/gitconfig` for the virtiofs binds, so a `fatal: stash failed` on merge is
not something to fix per repo.

## Wire telemetry

The image bundles the wirescope snapshot the desktop app ships, and the
engine autostarts it inside the container (default settings point at the
managed local port). First boot builds its Python venv under `/data` —
give it ~30s and a network connection once; the data volume persists it.
Proxy charts and per-session wire telemetry then work exactly as on the
desktop. To turn it off, disable the proxy in Preferences.

The **full dashboard** links (the "Open full dashboard →" jump-outs in the
cost/bust popovers) open wirescope's own web UI, which runs on the container's
port 7800 — a *different* service from the browser frontend, not gated by
`CLODEX_WEB_TOKEN`. The compose file publishes it loopback-only on host **7811**
(`127.0.0.1:7811:7800`; every process and account on that machine, and containers
on the same Docker network, can connect) and points the web
client at it via `CLODEX_WIRESCOPE_PUBLIC_URL` (default `http://localhost:7811`),
so those links resolve from your browser instead of the container's unreachable
loopback address. If you remap 7811, change `CLODEX_WIRESCOPE_PUBLIC_URL` to
match.

That variable answers the case where your browser is on the container's own
host, and **for the direct-URL peering described below it remains the only
answer** — so keep it set. It cannot answer the other case: a `localhost:7811`
served to a viewer on a DIFFERENT machine points at that viewer's own machine.

There is now a second mechanism, but it does not apply to this deployment.
A desktop Clodex opening a box's frontend through its peer web view (↗)
forwards that box's wirescope alongside and passes the local port on the page
URL as `?wirescope=<port>`, which takes precedence over
`CLODEX_WIRESCOPE_PUBLIC_URL`. It requires a peer Clodex DIALS itself — ssh,
SSM, kubectl, GCP IAP or Azure Bastion — because there has to be a transport to
raise the forward over. A direct-URL peer, which is exactly what the section
below sets up, is reached over a network path Clodex does not own, so the web
view refuses it and neither ↗ nor `?wirescope=` ever engages here. Relevant if
you peer this container over ssh instead; see `docs/peering.md` §2a.

## Peering the container with your desktop

You can add this container to your desktop Clodex as a **peer** — see and drive
its sessions from the desktop's peer tabs, exchange agent DMs. The container
publishes the peer wire loopback-only on host **7820** (`127.0.0.1:7820:7900`;
every process and account on that machine, and containers on the same Docker
network, can connect) and brings it up automatically at first boot
(`CLODEX_REMOTE_ENABLE=1` in the image — no in-app toggle to reach).

In the desktop app: **Window ▸ Manage Peered Clodexes…**, add a peer with the
destination `http://127.0.0.1:7820` as a **direct-URL** peer. No SSH. With no
wire token (`CLODEX_REMOTE_TOKEN`; the compose file passes none) the wire inside
the container answers 503. Once it serves, the container's sessions appear under
that peer.

The compose file pins `hostname: sandbox` — that name is the peer's label on
your desktop and the origin suffix on agent DMs (`agent@sandbox`). It must be
stable: without the pin Docker assigns the random container id, which changes
on every recreate and breaks DM reply routing. Rename it to taste, but keep it
fixed once peers know it.

(This is the reverse of the browser frontend: the browser is a *frontend for the
container's engine*; peering makes the container a *peer of your desktop's
engine*. Both can be used at once.)

## Test runner user (runner mode)

The image carries what a remote test runner needs, unused until runner mode is
switched on: a `clodex-suite` system user with no sudo rights and no home, and a
root-owned helper at `/usr/local/libexec/clodex-suite-exec` with four verbs —
`prepare <job> <mirror> [<entry>]` (hand the job tree to `clodex-suite` and open
only that job's repo mirror and deps cache entry to it, read-only), `run <job> [KEY=VALUE…] --
<argv>` (drop to `clodex-suite` with `setpriv --no-new-privs` and an environment
built from empty), `seal <job> <entry> <path…>` (move a built dependency folder
into the cache, make it read-only and owned by `clodex`, and link it back) and
`reap <job> [<entry>]` (kill every `clodex-suite` process, close every mirror and
the job's deps entry, and remove the job tree). It
refuses any path outside `/var/lib/clodex-suite`, the runner's work root (owned
by `clodex`, mode 0711). A job reads its own repo's mirror and deps entry and
nothing else there: mirrors and deps entries are 0700 except the running job's. Each job works in
`jobs/<8 hex>/{tree,home,tmp}` (at most 40 bytes each), so Unix sockets a suite
creates under `TMPDIR` fit the 108-byte limit. `/data` and `/home/clodex` are mode 0700, so a test
process cannot read the engine's tokens, logins or session state.
`/etc/clodex/image.json` records the build's `CLODEX_VERSION` and
`CLODEX_GIT_SHA` build args, which `scripts/publish-image.sh` sets to the
release version and commit; a runner's info reports them as `imageVersion` and
`imageRev`, and both change its `envKey`. Set `CLODEX_IMAGE_DIGEST` when
deploying so each result names the image it ran in.

A runner needs only `CLODEX_SUITE_RUNNER=1` and `CLODEX_SUITE_TOKEN`: with no
`CLODEX_REMOTE_TOKEN` the wire serves hello and `/api/suite/*` to the suite
token and refuses everything else, so the runner holds no full-control token.

A runner keeps its state on two volumes, and a container replacement keeps its
cache only when both survive: `/data` (`clodex-data`) holds the job store,
the cache index and the ledger, and `/var/lib/clodex-suite`
(`clodex-suite-work`) holds the repository
mirrors and the dependency cache. The work root stays off `/data` because the
`clodex-suite` user must traverse it and `/data` is closed to it. Keep only
`/data` and every repo's next job uploads its full pack and reruns its setup;
keep only the work root and the finished jobs, outputs and ledger are gone, and
with no index the runner removes every cached dependency entry at start. At
every start the runner reconciles the index with the disk, dropping rows whose
entry is gone and removing dependency entries the index does not list.
The image declares no volume there: a runner started with plain `docker run`
must pass `-v <name>:/var/lib/clodex-suite` (a named volume, which Docker
seeds with the directory's `clodex` owner and 0711 mode) to keep its mirrors and
dependency cache.

**The published image is a base.** It carries the engine's own Node and git,
not any project's platform or toolchain. A team's runner runs that team's suite,
so it must carry what the suite needs — the project's Node major (the suite
runs under the engine's `node`, which `setup` cannot change), system packages,
shells, native libraries. Extend the image rather than installing at job time:

```
FROM ghcr.io/avirtual/clodex:<version>
USER root
RUN apt-get update && apt-get install -y --no-install-recommends <packages> \
 && rm -rf /var/lib/apt/lists/*
USER clodex
```

A different Node major means replacing `/usr/local/bin/node` in the derived
image, since the runner runs the suite with the engine's own executable. The
engine loads the native `node-pty` module, built for the base image's Node, so
rebuild it for the new one in the derived image, before `USER clodex`, or the engine fails at
start with a `NODE_MODULE_VERSION` mismatch:

```dockerfile
RUN cd /app && npm rebuild node-pty && chown -R clodex:clodex node_modules
```

Per-job dependency installs (`npm ci` and the like) belong in the job's `setup`,
which the runner caches by its key files.

On a headless node outside this image the operator creates the user, installs
the helper root-owned and adds one sudoers line:
`<engine user> ALL=(root) NOPASSWD: /usr/local/libexec/clodex-suite-exec`.

## Operating notes

- **Logs**: `docker compose -f docker/web/compose.yaml logs -f`.
- **clodexctl**: the image ships `clodexctl` on PATH; inside the box the box's own engine is the default with no setup (`clodexctl get sessions`), and `clodexctl create node --import` run there seeds the `local` node with the box's own wire token.
- **Health**: the container reports healthy once `/healthz` answers 200
  (unauthenticated liveness only).
- **Restart contract**: the service restarts automatically on a clean exit and
  on an in-app restart request (a deliberate exit code the supervisor relaunches).
- **Stop / wipe**: `down` keeps the volumes; add `-v` to delete them (this drops
  sessions, the agent login, AND the `clodex-work` volume — bind-mounted host
  folders are never touched).
- **Every workspace is restored**: at (re)launch the container starts the saved
  sessions of `default` and of every other workspace that has one to start, also
  a workspace you created in the browser (Window ▸ New Workspace). Archived
  sessions, and sessions that exited by themselves, stay down: archive a session
  to keep it down. Setting `CLODEX_WORKSPACES` to a comma-separated list of
  workspace ids makes that the exact list; `CLODEX_WORKSPACES=default` restores
  only the default workspace.
