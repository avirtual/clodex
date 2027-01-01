# cli/deploy/ — the Clodex infra catalog

The infrastructure assets `clodexctl deploy` ships and applies: one file (or
chart) per target platform, each a **reviewable, self-contained deployment
definition** a client security team can read before anything touches their
account or cluster. Everything here is packaged with the `clodexctl` npm
release (`cli/package.json` `files` includes `deploy/`), so `npm i -g` installs
these assets alongside the CLI and the deploy verbs resolve them relative to
their own module (`path.join(__dirname, '..', 'deploy', …)`) — the in-repo run
and the global install find the same bytes.

None of this is generated or templated by application code: the CLI spawns the
operator's own `aws` / `helm` / `kubectl` / `ssh` against these files, never an
SDK, never a shell. What you review here is exactly what runs.

## Assets

| Asset | Deploys | Consumed by | Review posture |
|---|---|---|---|
| `clodex-fargate.yaml` | An AWS Fargate node — an ECS cluster, task IAM roles, the wire-token secret (stack-minted), a log group, the task definition, and an optional self-healing ECS Service — plus a minimal operator IAM policy. | `clodexctl deploy node <stack> --fargate` (`aws cloudformation deploy`) | A single CloudFormation template. The security posture and the exact outbound egress the task needs are documented in the comment blocks at the top of the file; every resource is `Delete`/`UpdateReplace` so a teardown leaves no footprint. The wire token is defense-in-depth — **IAM is the real access boundary** (see `OperatorPolicy`, which deliberately excludes `ecs:ExecuteCommand`). The web GUI binds loopback with no token: from outside the task it is reached through a tunnel such as `clodexctl web`, and every process inside the task can open it. |
| `helm/clodex/` | A Kubernetes node — a StatefulSet with a persistent volume, a Service, a ServiceAccount, a NetworkPolicy, and the chart-managed Secret — reachable only via `kubectl port-forward`. | `clodexctl deploy node <name> --helm` (`helm upgrade --install`) | A standard Helm chart. No Ingress, no LoadBalancer: the reviewable surface is the chart, the access path is the operator's own kubectl credentials. The pod sets `shareProcessNamespace: true` so the pause container is PID 1 and reaps finished background processes, which `headless-main.js` as PID 1 would not; an installed release gets it at its next `clodexctl upgrade node` or `deploy node --helm`, which rolls the pod. Defaults in `values.yaml`; the wirescope proxy is opt-out via `wirescope.enabled`. The web GUI binds loopback with no token: from outside the pod it is reached through a tunnel such as `clodexctl web`, and every process inside the pod can open it. |
| `clodex-deploy.sh` | A headless Clodex on any ssh-reachable Linux box — a dedicated `clodex` user running a `systemd --user` service on loopback. Idempotent: a re-run **is** the update path. Best-effort installs the claude, codex, muse and clodent agent CLIs (clodent via `npm i -g --prefix ~/.local clodent`; its API key goes in the host's own `~/.clodent/settings.json`). | `clodexctl deploy node <name> --ssh user@host` and `clodexctl deploy node <name> --ssm i-INSTANCE` (over ssh / AWS SSM RunCommand) | A single, auditable bash installer. Every step checks before it acts; progress is machine-readable `::step`/`::ok`/`::fail` markers on stdout. This is a **byte-for-byte copy** of `peering/clodex-deploy.sh` (the source of truth in the repo); a drift test pins the two equal. |

## Tokens: files, not environment variables

A process's environment is readable by every process of the same user for as long
as it runs, so these assets hand the node a path instead of a token. Each variable
names a file with the one value, mode `0600` (a file group or others can read is
refused):

| Variable | Token | Missing or refused file |
|---|---|---|
| `CLODEX_REMOTE_TOKEN_FILE` | peer wire | the node does not start |
| `CLODEX_WEB_TOKEN_FILE` | web page | the node does not start |
| `CLODEX_SUITE_TOKEN_FILE` | suite runner | the node does not start |
| `CLAUDE_CODE_OAUTH_TOKEN_FILE` | Claude login for the seats | the node starts without it |

For the peer wire only, `CLODEX_REMOTE_TOKEN` or `CLODEX_REMOTE_TOKEN_FILE` that is
set but empty or only spaces, with no token from any other source (including
`remote.env`), leaves the node running with the wire not serving, and one start-up
warning names the variable. The desktop app applies the same to both variables,
though it does not read a token file named by `_FILE`. In the container image a
plain `CLODEX_REMOTE_TOKEN` of only spaces stops the node, as an empty token file
does.

- **Helm:** an init container copies the Secret into a memory-backed volume with
  mode `0600`; the pod's containers carry no token variable. The chart needs an
  image that knows the `_FILE` form: with an older `image.tag` the wire answers 503.
- **ssh and SSM:** the token goes to `~/.config/clodex/tokens/` and the unit drop-in
  names the path. A checkout too old to read it gets the plain drop-in.
- **Fargate:** ECS can only inject a secret as a variable. The image's entrypoint
  moves it to a private file under `/dev/shm` and starts again without it, so the
  node, the setup and start hooks and every session are clean. The task's init
  process (PID 1) and each health-check process still carry the variables.

The plain variables keep working for an existing deployment; the node logs one
warning per variable at start-up, naming the `_FILE` form.

No asset here sets a web token by default. Binding the web page to loopback is
not a login: with no token, every process that can open the port gets a terminal
into every seat. See
[who can reach the web page](../../docs/how-to.md#who-can-reach-the-web-page).

On a Linux host `clodex-deploy.sh` puts the page either on that loopback port or on
a socket file that only processes of the node's own user (and root) can open. The
first match decides:

1. `CLODEX_WEB_PAGE=socket` or `port`, which `clodexctl deploy node <name> --ssh …
   --web-page socket|port` and `clodexctl upgrade node <name> --web-page …` send.
2. An existing `clodex.service.d/web.conf`: the page keeps the kind (socket or port)
   that file names. The script rewrites the file with the standard path or port, so
   a path or port edited by hand does not survive a run. A file that names neither
   kind counts as no file. A `web.conf` the node's user cannot read stops the run at
   the `service` step (`web-dropin-unreadable`) until you pass the flag or fix the file.
3. `CLODEX_WEB_PAGE_FRESH=socket`, which `clodexctl deploy --ssh` and `clodexctl
   upgrade` of an ssh node send when no `--web-page` is given: a fresh install gets
   the socket file, and an upgraded node with no `web.conf` at all moves to it.
4. The port. The SSM flavor and the desktop app send neither variable.

An older source, one without `web-socket-path.js`, cannot serve the page on a socket
file. When rule 1 or 2 asks for the socket, the `service` step fails with
`web-socket-unsupported-by-source`: deploy with `--web-page port`, or a newer source.
When only rule 3 asks for it, the page goes to the loopback port and the run logs that.

Apart from that last case the script does not fall back from the socket file to the
port: when the socket path is not usable the `service` step fails.

On a Linux host the same script owns `clodex.service.d/wirescope.conf`, the drop-in
with the wirescope off switch. It decides in the `preflight` step, before it installs
anything, from `CLODEX_NO_WIRESCOPE` (`1` writes the file, `0` removes it) and from
what the host holds: with the variable unset or empty, a host that holds the file
keeps it and a host that holds none gets none. The file changes only in the `service`
step, so a run that stops in between leaves it as it was. Once the choice is made the
script prints it as a `::log` line for a person and, after it, as the marker
`::wirescope-off <word>`: `kept` (held, the variable unset or empty, so it stays),
`asked` (to be written in the `service` step), `removal-asked` (a file the host holds
is to be removed in the `service` step) or `none` (none held, the variable unset or
empty, so none is added). On macOS it prints neither. `preflight` fails with
`wirescope-choice-invalid` when the variable holds a value other than `1`, `true`,
`yes`, `on`, `0`, `false`, `no` or `off`. It fails with
`wirescope-dropin-unrecognized`, whether the variable is set or not, when
`wirescope.conf` is not a plain file with exactly the script's two lines (`[Service]`
and `Environment=CLODEX_WIRESCOPE=off`) or the node's user may not open it. `service`
fails with `wirescope-dropin-write-failed` or `wirescope-dropin-remove-failed` when
the change itself fails. After the restart, once the node answers, the script prints on
a Linux host a second `::log` line and, after it, the marker
`::wirescope-off-env <word>`: what the node's process was started with. `off` (started
with `CLODEX_WIRESCOPE=off`) and `unset` (started without `CLODEX_WIRESCOPE`) are as
chosen. `off-unexpected` and `unset-unexpected` are the same two findings where the
choice was the opposite, `other` is the variable with a value that is not `off`, and
`unread` is an environment the script could not read. The script reads the environment
of the service's main process, not the unit's `Environment` property, because that
property does not show `UnsetEnvironment=` or `EnvironmentFile=`. The marker is a
report: no word of it stops the run, and none says whether the proxy runs.

Files do not hide a token from seats: on a containerised node every agent can read
the node's tokens, and the container is the trust boundary (see the trust model in
[`docs/peering.md`](../../docs/peering.md#1-trust-model-settled)).

## What lives elsewhere (and why)

- **Container image build — `docker/web/Dockerfile`** (+ `docker/web/compose.yaml`).
  This is the *build tooling* for the published image
  (`ghcr.io/avirtual/clodex:<version>`), not a deploy asset: it produces the
  image the Fargate template, the Helm chart, and `deploy node --docker` all *run*. It
  stays with the other Docker build files under `docker/`. Where seats' task files
  go in a container is in `docs/how-to.md`, "Run a node in Docker".
- **Tokens with `--docker`.** The four node tokens in `--env-file` are written into the `clodexctl-<name>-tokens` volume and mounted read-only at `/run/clodex-tokens`; the container gets the `_FILE` names only. An image with no token-file support gets the env-file unchanged, with a warning. Seats run as the node's user and can still read the mounted files.
- **The `--docker` flavor** ships no file here — it's one `docker run` of
  that published image, assembled as argv by the CLI. The argv carries `--init`: the image has no init of its own, and without one `headless-main.js` is PID 1 and never reaps finished background processes. `clodexctl upgrade` refuses docker nodes, so a container started before `--init` keeps running without it until `undeploy node <name> --keep-data` and a fresh `deploy node <name> --docker`, which must be given the env-file again because the tokens volume does not survive undeploy. The argv also mounts the seven folders the Helm chart keeps on its claim, each as a named volume, and `--keep-data` keeps those; a container from an older clodexctl has only `/data` on one, and `--keep-data` then stops, names the other folders and how to copy them out, unless `--drop-unmounted` is given.
- **The recipe walkthrough — `docs/recipes/aws-fargate.md`** is the prose
  companion to `clodex-fargate.yaml`: the one-command path at the top, then the
  same stack spelled out by hand as a review-posture alternative.
