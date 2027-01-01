# Recipe: a Clodex node on an EC2 instance (or any customer VM)

The simplest cloud path — a VM is just "a machine we can connect to", and
clodexctl already automates that end-to-end. Two flavors depending on what
the customer allows.

## Flavor A: ssh reachable (bastion/VPN/direct)

One command — `clodexctl deploy` drives the same idempotent installer the
desktop app's add-peer wizard uses (git clone → prod-only `npm ci` → the
headless engine as a systemd --user service on 127.0.0.1:7900), verifies the
wire answers, and registers a context:

```sh
clodexctl deploy node ec2-host --ssh ubuntu@ec2-host   # re-running IS the update path
clodexctl --ctx ec2-host create session worker --type claude --cwd /srv/work
clodexctl --ctx ec2-host exec worker "…"
```

Your ssh configuration decides how the host is reached (aliases, non-standard
ports), because clodexctl shells out to *your* ssh. A first deploy pins the
host's ssh key first. That is not possible through a jump host, through a proxy
command or with a host certificate: such a deploy stops before the install and
names `--wire-gate node-only` and `--wire-gate open`. If the installer needs root for missing OS deps
it stops and prints the exact sudo commands rather than guessing (exit 42).

Credential seeding: pass `--claude-token-file FILE` to deploy and the
Claude OAuth token lands in a 0600 file on the box that a systemd drop-in names (delivered
over ssh stdin — never on a command line). Alternatives: edit the service
env by hand (`systemctl --user edit clodex` → `[Service]
Environment=CLAUDE_CODE_OAUTH_TOKEN_FILE=/path/to/a/0600/file`), or use an instance role +
`CLAUDE_CODE_USE_BEDROCK=1` for the no-secret-on-box variant (see the
Fargate recipe §4 — identical here).

The wire token: a fresh Linux install makes one, and an installation that already
exists keeps what it had. After a first deploy of a fresh install this client
holds the token and the ssh host key pin in the context, so the commands above
work as they are. A process of another OS account on the instance is then refused
by the node's wire; processes of the node's own account can read the token file.
An existing installation without a token stays as it is: every account on the
instance can use its wire. The ssh tunnel is how you reach it, not who may.

## Flavor B: no ssh allowed — SSM-managed instance

Many customer environments close port 22 entirely and mandate Session
Manager. `clodexctl deploy node <name> --ssm` automates the whole thing over SSM RunCommand —
no ssh, nothing open inbound, and the node is the **same OS-flavor install** the
ssh flavor produces (a dedicated `clodex` host user + systemd --user service, not
a container):

```sh
clodexctl deploy node ec2ssm --ssm i-INSTANCE --region us-west-2 --profile prod
#   [--branch B] [--repo URL] [--port N] [--claude-token-file F]
#   [--no-wirescope] [--wirescope] [--no-ctx] [--force] [--dry-run] [-o json]

clodexctl --ctx ec2ssm get sessions  # ready — the deploy saved the context
```

It mints a wire token, preflights the instance (registered + `Online`), sends
one **root** `AWS-RunShellScript` that installs prereqs (incl. node ≥ 22.13), mints
the `clodex` user, runs the pinned installer as that user (`sudo -iu clodex bash
-s`), injects the token into the service env, and does an on-box hello check —
polling to completion (10 min budget) with the `::` marker trail
**pseudo-streamed** as it grows. Then it verifies from your laptop **through the
real SSM port-forward** and saves a typed `{ssm, token}` context. Re-running with `--force`
(the context exists) is the update path (every step is idempotent).

> **Token visibility.** The wire token rides inside the `send-command`
> parameters → visible in the account's SSM command history / CloudTrail to
> anyone with `ssm:GetCommandInvocation`. Acceptable **because the port never
> leaves the instance's loopback** (reaching the wire needs `ssm:StartSession`
> on the same account); **re-run the `--ssm` deploy with `--force` to rotate** the token. Model
> credentials never ride `send-command`: `--claude-token-file` delivers the
> Claude token *after* verify, over the authenticated wire, into a 0600
> service drop-in — or use the instance role (Bedrock, Fargate recipe §4).

**SSM: what works, what's limited.** Two channels, very different constraints:

| Channel | What it is | Limits |
|---|---|---|
| **Runtime tunnel** (`--ssm` transport: `get sessions`, `dm`, `exec`, `logs -f`, `attach`) | `aws ssm start-session` port-forward to the box's loopback | **None** — full wire parity, verified live; a normal Clodex peer over the tunnel |
| **Deploy channel** (`deploy node --ssm` → RunCommand) | one async `AWS-RunShellScript`, polled | no live stdin/stdout → marker trail **pseudo-streamed per poll tick** (+ full log at `/home/clodex/clodex-deploy.log`); **24 KB** output cap; **async poll** (10 min budget); wire token **visible in SSM history** → loopback-only + re-run with `--force` to rotate |

So the *limits are the deploy step's*, not the running node's — once deployed,
the `--ssm` context behaves exactly like an `--ssh` one.

<details><summary>The appliance variant (run the container yourself)</summary>

If you specifically want a **container** node instead of the OS install, run it
yourself over a Session Manager shell and point a typed context at its loopback:

```sh
aws ssm start-session --target i-INSTANCE
$ docker run -d --init --name clodex-ec2ssm --hostname ec2ssm --restart unless-stopped \
    -p 127.0.0.1:7900:7900 \
    -v clodexctl-ec2ssm-data:/data \
    -v clodexctl-ec2ssm-dot-clodex:/home/clodex/.clodex \
    -v clodexctl-ec2ssm-dot-claude:/home/clodex/.claude \
    -v clodexctl-ec2ssm-work:/home/clodex/work \
    -v clodexctl-ec2ssm-dot-codex:/home/clodex/.codex \
    -v clodexctl-ec2ssm-dot-config:/home/clodex/.config \
    -v clodexctl-ec2ssm-local-share:/home/clodex/.local/share \
    -e CLODEX_REMOTE_TOKEN=<minted> ghcr.io/avirtual/clodex:VERSION
```

A run that mounts only `/data` keeps only that folder when the container is removed.
If you ran an earlier version of this recipe, keep your old volume name on the `/data` line.
Without `--hostname` the node's wire label is the container id and changes at every recreate.

Then reach it with the typed `--ssm` transport (the same context the `--ssm` deploy
saves):

```sh
clodexctl create node ec2ssm --ssm i-INSTANCE --token <wire-token>   # [--region R] [--profile P]
clodexctl describe node ec2ssm --test
```

`--ssm i-INSTANCE` expands to `aws ssm start-session --target i-INSTANCE
--document-name AWS-StartPortForwardingSession --parameters {…}`. The typed kind
is **data** (safe to import/share); the raw `--tunnel aws ssm
start-session …` form still works if you need to customize the argv.
</details>

**ssh-flavor over SSM (the ProxyCommand bridge).** `deploy node --ssm` already gives you
the git-clone installer, so you rarely need this — but if you want plain `deploy
<user@host>` to reach an SSM-only box directly (e.g. an ssh key already exists on
it), bridge ssh through SSM: add to `~/.ssh/config` a
`ProxyCommand sh -c "aws ssm start-session --target %h --document-name
AWS-StartSSHSession --parameters portNumber=%p"` for the instance id as the
host, then run `clodexctl deploy node <name> --ssh i-INSTANCE --wire-gate node-only`,
or the same with `--wire-gate open`: the ssh host key cannot be pinned through a proxy
command, so a first deploy without the flag stops before the install. With `node-only`
a fresh node makes its token and this client holds none: the context is saved without a
token, and `patch node <name> --read-wire-token` cannot pin through a proxy command
either. With `open` the wire has no token and every local account on the instance can
use it. `deploy node --ssm` is the flavor in which this client holds the token. (SSM must
permit `AWS-StartSSHSession` and the box must run sshd on loopback.)

The instance role needs the standard `AmazonSSMManagedInstanceCore` policy;
nothing is open inbound. All auditing lands in your own CloudTrail/SSM
session logs, under your existing retention and access controls.

## Which flavor?

| Customer says | Use |
|---|---|
| "here's ssh access" | Flavor A — one `clodexctl deploy node … --ssh` |
| "SSM only, port 22 closed" | Flavor B |
| "we don't give VMs, only tasks" | the Fargate recipe |
| "we run everything in EKS/k8s" | the k8s recipe |
